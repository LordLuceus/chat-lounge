/**
 * Shared between the settings page and the server: what a connected MCP
 * server looks like to the browser, the limits on what can be saved, and the
 * parsing of the "one header per line" field.
 */

export const MCP_TRANSPORTS = ["http", "sse"] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

export const MCP_AUTH_TYPES = ["headers", "oauth"] as const;
/** How a server is authenticated: saved request headers (or nothing), or an OAuth sign-in. */
export type McpAuthType = (typeof MCP_AUTH_TYPES)[number];

/** Where OAuth providers send the user back to after they sign in. */
export const MCP_OAUTH_CALLBACK_PATH = "/api/mcp-servers/oauth/callback";

/**
 * Where this app publishes its client metadata document. For OAuth providers
 * that identify clients this way, the document's address is the client ID.
 */
export const MCP_OAUTH_CLIENT_PATH = "/api/mcp-servers/oauth/client.json";

export const MAX_MCP_SERVERS = 10;
export const MAX_MCP_NAME_LENGTH = 50;
export const MAX_MCP_URL_LENGTH = 2048;
export const MAX_MCP_HEADERS = 10;
export const MAX_MCP_HEADER_VALUE_LENGTH = 2048;
export const MAX_MCP_OAUTH_FIELD_LENGTH = 512;

/** A user's MCP server as the browser sees it: header values never leave the server. */
export interface McpServerSummary {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  enabled: boolean;
  /** Names of the saved request headers, e.g. `["Authorization"]`. */
  headerNames: string[];
  authType: McpAuthType;
  /** Set for servers that use OAuth. Tokens and the client secret never leave the server. */
  oauth?: McpOAuthSummary;
}

export interface McpOAuthSummary {
  /** Whether the user has signed in and the server can be used. */
  connected: boolean;
  /** The pre-registered client, when the user entered one. */
  clientId?: string;
  hasClientSecret: boolean;
  issuer?: string;
  scope?: string;
}

/**
 * A client the user registered with the OAuth provider themselves, for
 * servers that don't let apps register on their own.
 */
export interface McpOAuthClientInput {
  clientId: string;
  /** Left out when editing to keep the saved secret. */
  clientSecret?: string;
  /** The provider's issuer URL. Required with a secret, which is only ever sent there. */
  issuer?: string;
  scope?: string;
}

export interface McpToolSummary {
  name: string;
  description?: string;
}

export type McpTestResult = { ok: true; tools: McpToolSummary[] } | { ok: false; message: string };

/** Headers that belong to the HTTP client or the MCP transport, not to the user. */
const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "keep-alive",
  "mcp-protocol-version",
  "mcp-session-id",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
// Printable ASCII and tabs; in particular no CR or LF, which would let a value add headers.
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;

export type ParsedHeaders = { ok: true; headers: Record<string, string> } | HeaderError;
type HeaderError = { ok: false; message: string };

/** Checks one header, returning what is wrong with it or null. */
export function checkHeader(name: string, value: string): string | null {
  if (!HEADER_NAME.test(name)) return `"${name}" is not a valid header name`;
  if (RESERVED_HEADERS.has(name.toLowerCase())) return `The ${name} header can't be set`;
  if (!value) return `The ${name} header has no value`;
  if (value.length > MAX_MCP_HEADER_VALUE_LENGTH) return `The ${name} header is too long`;
  if (!HEADER_VALUE.test(value)) return `The ${name} header contains unsupported characters`;
  return null;
}

/**
 * Parses request headers written one per line as `Name: value`, e.g.
 * `Authorization: Bearer abc123`. Blank lines are ignored.
 */
export function parseHeaderLines(text: string): ParsedHeaders {
  const headers: Record<string, string> = {};
  const seen = new Set<string>();

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) {
      return { ok: false, message: "Write each header on its own line as Name: value" };
    }
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    const problem = checkHeader(name, value);
    if (problem) return { ok: false, message: problem };
    if (seen.has(name.toLowerCase())) {
      return { ok: false, message: `The ${name} header is listed twice` };
    }
    seen.add(name.toLowerCase());
    headers[name] = value;
  }

  if (seen.size > MAX_MCP_HEADERS) {
    return { ok: false, message: `At most ${MAX_MCP_HEADERS} headers can be set` };
  }
  return { ok: true, headers };
}

/**
 * The prefix a server's tools get, from its name: "My GitHub" gives
 * `my_github`, so its `create_issue` tool reaches the model as
 * `my_github_create_issue`. Two servers can't share a prefix.
 */
export function mcpToolPrefix(serverName: string): string {
  const slug = serverName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24)
    .replace(/_+$/, "");
  return slug || "mcp";
}
