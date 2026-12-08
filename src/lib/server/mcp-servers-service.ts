import {
  checkHeader,
  MAX_MCP_HEADERS,
  MAX_MCP_NAME_LENGTH,
  MAX_MCP_OAUTH_FIELD_LENGTH,
  MAX_MCP_SERVERS,
  MCP_AUTH_TYPES,
  MCP_TRANSPORTS,
  mcpToolPrefix,
  type McpAuthType,
  type McpServerSummary,
  type McpTransport
} from "$lib/helpers/mcp";
import { decryptApiKey, encryptApiKey } from "$lib/server/api-key-crypto";
import { prisma } from "$lib/server/db";
import { McpUrlError, validateMcpUrl } from "$lib/server/mcp/url-guard";
import type {
  OAuthAuthorizationServerInformation,
  OAuthClientInformation,
  OAuthTokens
} from "@ai-sdk/mcp";
import type { McpServer } from "@prisma/client";
import { v4 as uuidv4 } from "uuid";

/**
 * Users' MCP servers. Request headers usually carry a token, and a server
 * that signs in with OAuth has tokens and possibly a client secret, so both
 * are stored encrypted like API keys (see api-key-crypto.ts), bound to the
 * user and the server row. The encrypted columns stay inside this module: the
 * browser gets a summary with header names and the sign-in status only, the
 * chat gets the decrypted headers through `getEnabledMcpServers`, and the
 * OAuth code (mcp/oauth.ts) reads and updates the OAuth state through
 * `getMcpOAuthState` and `updateMcpOAuthState`.
 */

/** A server with everything needed to connect to it. Never sent to the browser. */
export interface McpServerConfig {
  id: string;
  userId: string;
  name: string;
  url: string;
  transport: McpTransport;
  authType: McpAuthType;
  headers: Record<string, string>;
  /** For OAuth servers: whether the user has signed in. */
  oauthConnected: boolean;
  updatedAt: Date;
}

/** Everything kept for a server that signs in with OAuth. */
export interface McpOAuthState {
  /** A client the user registered with the provider themselves. */
  preset?: { clientId: string; clientSecret?: string; issuer?: string; scope?: string };
  /**
   * The client this app uses on its own: one it registered with the provider,
   * or, with `clientIsDocument`, the address of its client metadata document.
   */
  client?: OAuthClientInformation;
  clientIsDocument?: boolean;
  tokens?: OAuthTokens;
  /** The authorization server the client and tokens belong to. */
  authorizationServer?: OAuthAuthorizationServerInformation;
  /** A sign-in that was started and is waiting for the user to come back. */
  pending?: { state?: string; codeVerifier?: string; redirectUrl: string; startedAt: number };
}

export interface McpServerInput {
  name?: unknown;
  url?: unknown;
  transport?: unknown;
  authType?: unknown;
  /** Omitted (undefined) keeps the saved headers; an empty object or null removes them. */
  headers?: unknown;
  /** Omitted keeps the saved client; null removes it, so the app registers itself. */
  oauthClient?: unknown;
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

type Owned = { id: string; userId: string };

const headersContext = (server: Owned) => ({
  userId: server.userId,
  provider: `mcp:${server.id}`
});
const oauthContext = (server: Owned) => ({
  userId: server.userId,
  provider: `mcp-oauth:${server.id}`
});

function decryptHeaders(server: McpServer): Record<string, string> {
  if (!server.encryptedHeaders) return {};
  return JSON.parse(decryptApiKey(server.encryptedHeaders, headersContext(server)));
}

function decryptOAuth(server: McpServer): McpOAuthState {
  if (!server.encryptedOAuth) return {};
  return JSON.parse(decryptApiKey(server.encryptedOAuth, oauthContext(server)));
}

function encryptOAuth(state: McpOAuthState, server: Owned): string | null {
  return Object.values(state).some((value) => value !== undefined)
    ? encryptApiKey(JSON.stringify(state), oauthContext(server))
    : null;
}

function encryptHeaders(headers: Record<string, string>, server: Owned): string | null {
  return Object.keys(headers).length > 0
    ? encryptApiKey(JSON.stringify(headers), headersContext(server))
    : null;
}

function summarise(server: McpServer): McpServerSummary {
  const summary: McpServerSummary = {
    id: server.id,
    name: server.name,
    url: server.url,
    transport: server.transport,
    enabled: server.enabled,
    headerNames: [],
    authType: server.authType
  };
  try {
    if (server.authType === "oauth") {
      const { preset, tokens } = decryptOAuth(server);
      summary.oauth = {
        connected: !!tokens,
        clientId: preset?.clientId,
        hasClientSecret: !!preset?.clientSecret,
        issuer: preset?.issuer,
        scope: preset?.scope
      };
    } else {
      summary.headerNames = Object.keys(decryptHeaders(server));
    }
  } catch (err) {
    console.error(`[mcp] Could not read the credentials of server ${server.id}:`, err);
    if (server.authType === "oauth") summary.oauth = { connected: false, hasClientSecret: false };
  }
  return summary;
}

function toConfig(server: McpServer): McpServerConfig {
  const oauth = server.authType === "oauth";
  return {
    id: server.id,
    userId: server.userId,
    name: server.name,
    url: server.url,
    transport: server.transport,
    authType: server.authType,
    headers: oauth ? {} : decryptHeaders(server),
    oauthConnected: oauth && !!decryptOAuth(server).tokens,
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

function parseAuthType(value: unknown): McpAuthType {
  if (!MCP_AUTH_TYPES.includes(value as McpAuthType)) {
    throw new McpServerError("Unknown authentication type");
  }
  return value as McpAuthType;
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

// Printable ASCII without spaces, as OAuth allows in client ids and secrets.
const OAUTH_VALUE = /^[\x21-\x7e]+$/;
const OAUTH_SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/;

/**
 * The pre-registered client the user entered, or undefined for none. A secret
 * left out is taken from `saved` when the client id is unchanged.
 */
function parseOAuthClient(
  value: unknown,
  saved?: McpOAuthState["preset"]
): McpOAuthState["preset"] {
  if (value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new McpServerError("The OAuth client must be given as an object");
  }

  const field = (name: string, label: string, pattern: RegExp) => {
    const raw = (value as Record<string, unknown>)[name];
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) return undefined;
    if (text.length > MAX_MCP_OAUTH_FIELD_LENGTH) throw new McpServerError(`${label} is too long`);
    if (!pattern.test(text)) throw new McpServerError(`${label} contains unsupported characters`);
    return text;
  };

  const clientId = field("clientId", "The client ID", OAUTH_VALUE);
  const enteredSecret = field("clientSecret", "The client secret", OAUTH_VALUE);
  const scope = field("scope", "The scope", OAUTH_SCOPE);
  let issuer = field("issuer", "The issuer URL", OAUTH_VALUE);

  if (!clientId) {
    if (enteredSecret || issuer || scope) {
      throw new McpServerError("Enter the client ID, or clear the other client fields");
    }
    return undefined;
  }

  const clientSecret =
    enteredSecret ?? (saved?.clientId === clientId ? saved.clientSecret : undefined);

  if (issuer) {
    try {
      // Checked like a server URL: this is where the secret is sent.
      validateMcpUrl(issuer);
    } catch (err) {
      if (err instanceof McpUrlError) throw new McpServerError(`Issuer URL: ${err.message}`);
      throw err;
    }
    // Issuers are compared exactly, and are conventionally written without a trailing slash.
    issuer = issuer.replace(/\/+$/, "");
  } else if (clientSecret) {
    throw new McpServerError(
      "Enter the issuer URL of the service the client secret belongs to, so the secret is only ever sent there"
    );
  }

  return { clientId, clientSecret, issuer, scope };
}

/** What stays of the OAuth state when the sign-in no longer applies: only the user's own client. */
const signedOut = (state: McpOAuthState): McpOAuthState => ({ preset: state.preset });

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
 * tool list keeps a stable order. A server whose credentials can't be
 * decrypted, or that is waiting for the user to sign in, is left out rather
 * than failing the chat.
 */
export const getEnabledMcpServers = async (userId: string): Promise<McpServerConfig[]> => {
  const servers = await prisma.mcpServer.findMany({
    where: { userId, enabled: true },
    orderBy: { createdAt: "asc" }
  });
  return servers.flatMap((server) => {
    try {
      const config = toConfig(server);
      return config.authType === "oauth" && !config.oauthConnected ? [] : [config];
    } catch (err) {
      console.error(`[mcp] Skipping server ${server.id}: its credentials could not be read:`, err);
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
  const authType = parseAuthType(input.authType ?? "headers");
  const headers = authType === "headers" ? parseHeaders(input.headers ?? null) : {};
  const preset = authType === "oauth" ? parseOAuthClient(input.oauthClient ?? null) : undefined;

  const existing = await assertNameIsFree(userId, name);
  if (existing.length >= MAX_MCP_SERVERS) {
    throw new McpServerError(`You can connect at most ${MAX_MCP_SERVERS} servers`);
  }

  const owned = { id: uuidv4(), userId };
  const server = await prisma.mcpServer.create({
    data: {
      ...owned,
      name,
      url,
      transport,
      authType,
      enabled: input.enabled !== false,
      encryptedHeaders: encryptHeaders(headers, owned),
      encryptedOAuth: encryptOAuth({ preset }, owned)
    }
  });
  return summarise(server);
};

/** Changes the given fields of a server; returns null when the user has no such server. */
export const updateMcpServer = (
  userId: string,
  id: string,
  input: McpServerInput
): Promise<McpServerSummary | null> =>
  // Serialised with token refreshes, which rewrite the same encrypted column.
  exclusive(id, async () => {
    const server = await prisma.mcpServer.findFirst({ where: { id, userId } });
    if (!server) return null;

    const data: Partial<
      Pick<
        McpServer,
        | "name"
        | "url"
        | "transport"
        | "enabled"
        | "authType"
        | "encryptedHeaders"
        | "encryptedOAuth"
      >
    > = {};

    if (input.name !== undefined) {
      data.name = parseName(input.name);
      await assertNameIsFree(userId, data.name, id);
    }
    if (input.url !== undefined) data.url = parseUrl(input.url);
    if (input.transport !== undefined) data.transport = parseTransport(input.transport);
    if (input.enabled !== undefined) data.enabled = input.enabled === true;

    const authType = input.authType !== undefined ? parseAuthType(input.authType) : server.authType;
    data.authType = authType;
    const urlChanged = data.url !== undefined && data.url !== server.url;

    if (authType === "oauth") {
      data.encryptedHeaders = null;

      let state = server.authType === "oauth" ? decryptOAuth(server) : {};
      const before = JSON.stringify(state.preset);
      if (input.oauthClient !== undefined) {
        state.preset = parseOAuthClient(input.oauthClient, state.preset);
      }
      // Tokens were issued for this server through this client. At another
      // address, or with another client, the user has to sign in again.
      if (urlChanged || JSON.stringify(state.preset) !== before) state = signedOut(state);
      data.encryptedOAuth = encryptOAuth(state, server);
    } else {
      data.encryptedOAuth = null;

      if (input.headers !== undefined) {
        data.encryptedHeaders = encryptHeaders(parseHeaders(input.headers), server);
      } else if (
        // Saved headers were entered for the old address. Sending them to a new
        // one would hand a token to whoever the URL now points at, so they have
        // to be entered again (or explicitly removed) when the host changes.
        data.url &&
        server.encryptedHeaders &&
        new URL(data.url).origin !== new URL(server.url).origin
      ) {
        throw new McpServerError(
          "The saved headers were entered for the previous address. Enter them again, or remove them, to change the URL."
        );
      }
    }

    return summarise(await prisma.mcpServer.update({ where: { id }, data }));
  });

export const deleteMcpServer = async (userId: string, id: string): Promise<boolean> => {
  const { count } = await prisma.mcpServer.deleteMany({ where: { id, userId } });
  return count > 0;
};

/** The OAuth state of a user's server, or null when there is no such OAuth server. */
export const getMcpOAuthState = async (
  userId: string,
  id: string
): Promise<McpOAuthState | null> => {
  const server = await prisma.mcpServer.findFirst({ where: { id, userId, authType: "oauth" } });
  return server ? decryptOAuth(server) : null;
};

/**
 * Changes the OAuth state of a server: `change` gets the current state and
 * returns the new one. Changes to one server run one at a time, so a token
 * refresh in one request can't overwrite what another just saved.
 */
export const updateMcpOAuthState = (
  userId: string,
  id: string,
  change: (state: McpOAuthState) => McpOAuthState
): Promise<McpOAuthState | null> =>
  exclusive(id, async () => {
    const server = await prisma.mcpServer.findFirst({ where: { id, userId, authType: "oauth" } });
    if (!server) return null;
    const state = change(decryptOAuth(server));
    await prisma.mcpServer.update({
      where: { id },
      data: { encryptedOAuth: encryptOAuth(state, server) }
    });
    return state;
  });

/** Signs the user out of a server: its tokens are forgotten, the server stays. */
export const disconnectMcpOAuth = async (
  userId: string,
  id: string
): Promise<McpServerSummary | null> => {
  if (!(await updateMcpOAuthState(userId, id, signedOut))) return null;
  const server = await prisma.mcpServer.findFirst({ where: { id, userId } });
  return server ? summarise(server) : null;
};

const queues = new Map<string, Promise<unknown>>();

/** Runs `task` after any earlier task for the same server has finished. */
function exclusive<T>(id: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(id) ?? Promise.resolve()).then(task, task);
  const settled = run.catch(() => {});
  queues.set(id, settled);
  settled.then(() => {
    if (queues.get(id) === settled) queues.delete(id);
  });
  return run;
}
