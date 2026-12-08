import { mcpToolPrefix, type McpTestResult } from "$lib/helpers/mcp";
import type { McpServerConfig } from "$lib/server/mcp-servers-service";
import { createMcpOAuthProvider } from "$lib/server/mcp/oauth";
import { createMcpFetch } from "$lib/server/mcp/url-guard";
import { createMCPClient, type ListToolsResult, type MCPClient } from "@ai-sdk/mcp";
import { dynamicTool, jsonSchema, type ToolSet } from "ai";

/**
 * Turns a user's MCP servers into tools for one chat request.
 *
 * Most messages never call a tool, so servers are not connected up front.
 * Each server's tool list is cached for a few minutes; a request builds its
 * tools from that list and only connects when the model actually calls one
 * (or when the list has to be fetched). A server that is down or slow then
 * costs the first message a short wait and later ones nothing, and it never
 * fails the chat: its tools are simply left out.
 */

type ToolDefinition = ListToolsResult["tools"][number];

/** Opens a connection to a server. Replaced in tests. */
export type McpConnect = (server: McpServerConfig) => Promise<MCPClient>;

const CONNECT_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 120_000;
const DEFINITIONS_TTL_MS = 5 * 60_000;
const SESSION_MAX_AGE_MS = 15 * 60_000;
const MAX_CACHED_SERVERS = 500;

/** Providers cap how many tools a request can carry, and every tool costs tokens. */
export const MAX_TOOLS_PER_SERVER = 50;
export const MAX_MCP_TOOLS = 100;
/** Tool names must fit what every provider accepts. */
const MAX_TOOL_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 2000;
/** Results are stored with the message and resent every turn, so they are capped. */
export const MAX_RESULT_CHARS = 50_000;

const connectToServer: McpConnect = (server) =>
  createMCPClient({
    transport: {
      type: server.transport,
      url: server.url,
      headers: server.headers,
      // Sends the user's access token, refreshing it when it has expired.
      ...(server.authType === "oauth" && { authProvider: createMcpOAuthProvider(server) }),
      redirect: "error",
      fetch: createMcpFetch()
    },
    initializationOptions: { timeout: CONNECT_TIMEOUT_MS },
    clientName: "chat-lounge",
    onUncaughtError: (error) => console.warn(`[mcp] ${server.name}:`, describeError(error))
  });

const definitionsCache = new Map<
  string,
  { version: number; expires: number; tools: ToolDefinition[] }
>();

function cachedDefinitions(server: McpServerConfig): ToolDefinition[] | undefined {
  const entry = definitionsCache.get(server.id);
  if (!entry) return undefined;
  // An edited server (new URL, new headers) is a different server.
  if (entry.version !== server.updatedAt.getTime() || entry.expires < Date.now()) {
    definitionsCache.delete(server.id);
    return undefined;
  }
  return entry.tools;
}

function cacheDefinitions(server: McpServerConfig, tools: ToolDefinition[]) {
  definitionsCache.delete(server.id);
  if (definitionsCache.size >= MAX_CACHED_SERVERS) {
    definitionsCache.delete(definitionsCache.keys().next().value!);
  }
  definitionsCache.set(server.id, {
    version: server.updatedAt.getTime(),
    expires: Date.now() + DEFINITIONS_TTL_MS,
    tools
  });
}

export function clearMcpToolCache(serverId?: string) {
  if (serverId) definitionsCache.delete(serverId);
  else definitionsCache.clear();
}

async function listDefinitions(client: MCPClient): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools({
      params: cursor ? { cursor } : undefined,
      options: { timeout: LIST_TIMEOUT_MS }
    });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor && tools.length < MAX_TOOLS_PER_SERVER);
  return tools.slice(0, MAX_TOOLS_PER_SERVER);
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // The useful part of a failed fetch ("ECONNREFUSED", a refused private address) is its cause.
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  return cause && !error.message.includes(cause) ? `${error.message}: ${cause}` : error.message;
}

/**
 * The text of a tool result. Images, audio and other binary content are
 * replaced by a note: they would be stored with the message and resent to the
 * model on every turn, and not every model accepts them from a tool.
 */
export function formatMcpResult(result: unknown): string {
  const { content, structuredContent, toolResult } = (result ?? {}) as {
    content?: unknown;
    structuredContent?: unknown;
    toolResult?: unknown;
  };

  const pieces: string[] = [];
  for (const part of Array.isArray(content) ? content : []) {
    if (part?.type === "text" && typeof part.text === "string") {
      pieces.push(part.text);
    } else if (part?.type === "resource" && typeof part.resource?.text === "string") {
      pieces.push(part.resource.text);
    } else if (part?.type === "resource_link" && typeof part.uri === "string") {
      pieces.push(`[Resource: ${part.name ? `${part.name} ` : ""}${part.uri}]`);
    } else {
      const kind = [part?.type, part?.mimeType ?? part?.resource?.mimeType]
        .filter((value) => typeof value === "string")
        .join(", ");
      pieces.push(`[Content not shown: ${kind || "unknown"}]`);
    }
  }

  if (pieces.length === 0) {
    const fallback = structuredContent ?? toolResult;
    if (fallback !== undefined) pieces.push(JSON.stringify(fallback, null, 2));
  }

  const text = pieces.join("\n\n") || "The tool returned no content.";
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n\n[Result truncated: ${text.length - MAX_RESULT_CHARS} more characters]`
    : text;
}

/** One server within a request: connects at most once, and only when needed. */
class ServerConnection {
  private client?: Promise<MCPClient>;
  private callable?: Promise<ReturnType<MCPClient["toolsFromDefinitions"]>>;
  private definitions: ToolDefinition[] = [];

  constructor(
    readonly server: McpServerConfig,
    private readonly connect: McpConnect
  ) {}

  private getClient(): Promise<MCPClient> {
    return (this.client ??= this.connect(this.server));
  }

  async getDefinitions(): Promise<ToolDefinition[]> {
    const cached = cachedDefinitions(this.server);
    if (cached) return (this.definitions = cached);

    this.definitions = await listDefinitions(await this.getClient());
    cacheDefinitions(this.server, this.definitions);
    return this.definitions;
  }

  async call(name: string, input: unknown, abortSignal?: AbortSignal): Promise<string> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(CALL_TIMEOUT_MS),
      ...(abortSignal ? [abortSignal] : [])
    ]);

    this.callable ??= this.getClient().then((client) =>
      client.toolsFromDefinitions({ tools: this.definitions })
    );
    const tool = (await this.callable)[name];
    const result = await tool.execute(input, {
      toolCallId: name,
      messages: [],
      abortSignal: signal
    });

    const text = formatMcpResult(result);
    // Thrown, the failure reaches the model as a tool error rather than a result.
    if ((result as { isError?: boolean }).isError) throw new Error(text);
    return text;
  }

  async close() {
    const client = this.client;
    this.client = undefined;
    this.callable = undefined;
    if (!client) return;
    try {
      await (await client).close();
    } catch {
      // Never connected, or already gone.
    }
  }
}

function toolKey(prefix: string, name: string, taken: Set<string>): string {
  const base = `${prefix}_${name.replace(/[^a-zA-Z0-9_-]+/g, "_")}`.slice(0, MAX_TOOL_NAME_LENGTH);
  let key = base;
  for (let n = 2; taken.has(key); n++) {
    const suffix = `_${n}`;
    key = base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length) + suffix;
  }
  taken.add(key);
  return key;
}

export interface McpSession {
  /** The servers' tools, keyed by the name the model calls them by. */
  tools: ToolSet;
  /** The servers that contributed tools, for the system prompt. */
  servers: Array<{ name: string; prefix: string }>;
  /** Closes any connection the request opened. Safe to call more than once. */
  close: () => Promise<void>;
}

export interface McpSessionOptions {
  /** Names already in use by the built-in tools. */
  reservedNames?: Iterable<string>;
  connect?: McpConnect;
}

export async function createMcpSession(
  servers: McpServerConfig[],
  { reservedNames = [], connect = connectToServer }: McpSessionOptions = {}
): Promise<McpSession> {
  const connections = servers.map((server) => new ServerConnection(server, connect));

  const listed = await Promise.all(
    connections.map(async (connection) => {
      try {
        return await connection.getDefinitions();
      } catch (error) {
        console.warn(
          `[mcp] Could not list the tools of "${connection.server.name}":`,
          describeError(error)
        );
        await connection.close();
        return [];
      }
    })
  );

  const tools: ToolSet = {};
  const taken = new Set(reservedNames);
  const contributing: McpSession["servers"] = [];

  connections.forEach((connection, index) => {
    const prefix = mcpToolPrefix(connection.server.name);
    let added = 0;

    for (const definition of listed[index]) {
      if (Object.keys(tools).length >= MAX_MCP_TOOLS) break;

      const key = toolKey(prefix, definition.name, taken);
      tools[key] = dynamicTool({
        title: definition.title ?? definition.annotations?.title,
        description: definition.description?.slice(0, MAX_DESCRIPTION_LENGTH),
        inputSchema: jsonSchema({
          ...definition.inputSchema,
          properties: definition.inputSchema.properties ?? {},
          additionalProperties: false
        } as Parameters<typeof jsonSchema>[0]),
        execute: (input, { abortSignal }) => connection.call(definition.name, input, abortSignal)
      });
      added++;
    }

    if (added > 0) contributing.push({ name: connection.server.name, prefix });
  });

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    clearTimeout(backstop);
    await Promise.all(connections.map((connection) => connection.close()));
  };
  // The chat closes the session when its stream ends; this covers a stream
  // that never does.
  const backstop = setTimeout(close, SESSION_MAX_AGE_MS);
  backstop.unref();

  return { tools, servers: contributing, close };
}

/** Connects to a server afresh and reports the tools it offers, for the settings page. */
export async function testMcpServer(
  server: McpServerConfig,
  connect: McpConnect = connectToServer
): Promise<McpTestResult> {
  clearMcpToolCache(server.id);
  if (server.authType === "oauth" && !server.oauthConnected) {
    return { ok: false, message: "Sign in to this server first" };
  }
  const connection = new ServerConnection(server, connect);
  try {
    const definitions = await connection.getDefinitions();
    return {
      ok: true,
      tools: definitions.map(({ name, description }) => ({ name, description }))
    };
  } catch (error) {
    return { ok: false, message: describeError(error) };
  } finally {
    await connection.close();
  }
}
