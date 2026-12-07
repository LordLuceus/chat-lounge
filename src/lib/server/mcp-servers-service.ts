import {
  checkHeader,
  MAX_MCP_HEADERS,
  MAX_MCP_NAME_LENGTH,
  MAX_MCP_SERVERS,
  MCP_TRANSPORTS,
  mcpToolPrefix,
  type McpServerSummary,
  type McpTransport
} from "$lib/helpers/mcp";
import { decryptApiKey, encryptApiKey } from "$lib/server/api-key-crypto";
import { prisma } from "$lib/server/db";
import { McpUrlError, validateMcpUrl } from "$lib/server/mcp/url-guard";
import type { McpServer } from "@prisma/client";
import { v4 as uuidv4 } from "uuid";

/**
 * Users' MCP servers. Request headers usually carry a token, so they are
 * stored encrypted like API keys (see api-key-crypto.ts), bound to the user
 * and the server row. The `encryptedHeaders` column stays inside this module:
 * the browser gets a summary with header names only, and the chat gets the
 * decrypted headers through `getEnabledMcpServers`.
 */

/** A server with everything needed to connect to it. Never sent to the browser. */
export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  headers: Record<string, string>;
  updatedAt: Date;
}

export interface McpServerInput {
  name?: unknown;
  url?: unknown;
  transport?: unknown;
  /** Omitted (undefined) keeps the saved headers; an empty object or null removes them. */
  headers?: unknown;
  enabled?: unknown;
}

/** Something wrong with what the user entered; the message is shown to them. */
export class McpServerError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
    this.name = "McpServerError";
  }
}

const context = (server: { id: string; userId: string }) => ({
  userId: server.userId,
  provider: `mcp:${server.id}`
});

function decryptHeaders(server: McpServer): Record<string, string> {
  if (!server.encryptedHeaders) return {};
  return JSON.parse(decryptApiKey(server.encryptedHeaders, context(server)));
}

function summarise(server: McpServer): McpServerSummary {
  let headerNames: string[] = [];
  try {
    headerNames = Object.keys(decryptHeaders(server));
  } catch (err) {
    console.error(`[mcp] Could not read the headers of server ${server.id}:`, err);
  }
  return {
    id: server.id,
    name: server.name,
    url: server.url,
    transport: server.transport,
    enabled: server.enabled,
    headerNames
  };
}

function toConfig(server: McpServer): McpServerConfig {
  return {
    id: server.id,
    name: server.name,
    url: server.url,
    transport: server.transport,
    headers: decryptHeaders(server),
    updatedAt: server.updatedAt
  };
}

function parseName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new McpServerError("Give the server a name");
  if (name.length > MAX_MCP_NAME_LENGTH) {
    throw new McpServerError(`The name can be at most ${MAX_MCP_NAME_LENGTH} characters`);
  }
  return name;
}

function parseUrl(value: unknown): string {
  try {
    return validateMcpUrl(typeof value === "string" ? value : "");
  } catch (err) {
    if (err instanceof McpUrlError) throw new McpServerError(err.message);
    throw err;
  }
}

function parseTransport(value: unknown): McpTransport {
  if (!MCP_TRANSPORTS.includes(value as McpTransport)) {
    throw new McpServerError("Unknown connection type");
  }
  return value as McpTransport;
}

function parseHeaders(value: unknown): Record<string, string> {
  if (value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new McpServerError("Headers must be given as name and value pairs");
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_MCP_HEADERS) {
    throw new McpServerError(`At most ${MAX_MCP_HEADERS} headers can be set`);
  }
  const headers: Record<string, string> = {};
  for (const [name, raw] of entries) {
    const headerValue = typeof raw === "string" ? raw.trim() : "";
    const problem = checkHeader(name, headerValue);
    if (problem) throw new McpServerError(problem);
    headers[name] = headerValue;
  }
  return headers;
}

/** Tool names are prefixed from the server's name, so two servers can't share a prefix. */
async function assertNameIsFree(userId: string, name: string, exceptId?: string) {
  const servers = await prisma.mcpServer.findMany({ where: { userId } });
  const prefix = mcpToolPrefix(name);
  const clash = servers.find(
    (server) => server.id !== exceptId && mcpToolPrefix(server.name) === prefix
  );
  if (clash) {
    throw new McpServerError(`You already have a server called "${clash.name}"`, 409);
  }
  return servers;
}

export const listMcpServers = async (userId: string): Promise<McpServerSummary[]> => {
  const servers = await prisma.mcpServer.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" }
  });
  return servers.map(summarise);
};

/**
 * The servers whose tools a chat request should offer, oldest first so the
 * tool list keeps a stable order. A server whose headers can't be decrypted
 * is left out rather than failing the chat.
 */
export const getEnabledMcpServers = async (userId: string): Promise<McpServerConfig[]> => {
  const servers = await prisma.mcpServer.findMany({
    where: { userId, enabled: true },
    orderBy: { createdAt: "asc" }
  });
  return servers.flatMap((server) => {
    try {
      return [toConfig(server)];
    } catch (err) {
      console.error(`[mcp] Skipping server ${server.id}: its headers could not be read:`, err);
      return [];
    }
  });
};

export const getMcpServer = async (userId: string, id: string): Promise<McpServerConfig | null> => {
  const server = await prisma.mcpServer.findFirst({ where: { id, userId } });
  return server ? toConfig(server) : null;
};

export const createMcpServer = async (
  userId: string,
  input: McpServerInput
): Promise<McpServerSummary> => {
  const name = parseName(input.name);
  const url = parseUrl(input.url);
  const transport = parseTransport(input.transport ?? "http");
  const headers = parseHeaders(input.headers ?? null);

  const existing = await assertNameIsFree(userId, name);
  if (existing.length >= MAX_MCP_SERVERS) {
    throw new McpServerError(`You can connect at most ${MAX_MCP_SERVERS} servers`);
  }

  const id = uuidv4();
  const server = await prisma.mcpServer.create({
    data: {
      id,
      userId,
      name,
      url,
      transport,
      enabled: input.enabled !== false,
      encryptedHeaders:
        Object.keys(headers).length > 0
          ? encryptApiKey(JSON.stringify(headers), context({ id, userId }))
          : null
    }
  });
  return summarise(server);
};

/** Changes the given fields of a server; returns null when the user has no such server. */
export const updateMcpServer = async (
  userId: string,
  id: string,
  input: McpServerInput
): Promise<McpServerSummary | null> => {
  const server = await prisma.mcpServer.findFirst({ where: { id, userId } });
  if (!server) return null;

  const data: Partial<Pick<McpServer, "name" | "url" | "transport" | "enabled">> & {
    encryptedHeaders?: string | null;
  } = {};

  if (input.name !== undefined) {
    data.name = parseName(input.name);
    await assertNameIsFree(userId, data.name, id);
  }
  if (input.url !== undefined) data.url = parseUrl(input.url);
  if (input.transport !== undefined) data.transport = parseTransport(input.transport);
  if (input.enabled !== undefined) data.enabled = input.enabled === true;
  if (input.headers !== undefined) {
    const headers = parseHeaders(input.headers);
    data.encryptedHeaders =
      Object.keys(headers).length > 0
        ? encryptApiKey(JSON.stringify(headers), context(server))
        : null;
  }

  // Saved headers were entered for the old address. Sending them to a new one
  // would hand a token to whoever the URL now points at, so they have to be
  // entered again (or explicitly removed) when the host changes.
  if (
    data.url &&
    input.headers === undefined &&
    server.encryptedHeaders &&
    new URL(data.url).origin !== new URL(server.url).origin
  ) {
    throw new McpServerError(
      "The saved headers were entered for the previous address. Enter them again, or remove them, to change the URL."
    );
  }

  return summarise(await prisma.mcpServer.update({ where: { id }, data }));
};

export const deleteMcpServer = async (userId: string, id: string): Promise<boolean> => {
  const { count } = await prisma.mcpServer.deleteMany({ where: { id, userId } });
  return count > 0;
};
