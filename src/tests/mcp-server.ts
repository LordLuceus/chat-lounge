import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small MCP server speaking Streamable HTTP on a local port, for testing
 * the client side against the real protocol rather than a mock of it.
 */

export interface TestMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** Returns the tool result (`{ content: [...] }`), given the call's arguments. */
  call: (args: Record<string, unknown>) => unknown;
}

/** Makes the test server an OAuth provider too, and its MCP endpoint require a token. */
export interface TestOAuthOptions {
  /** Whether clients can register themselves. Default true. */
  registration?: boolean;
  /** A pre-registered client, the only one accepted when registration is off. */
  client?: { id: string; secret?: string };
  /** Whether clients can identify themselves by the address of a metadata document. Default false. */
  metadataDocuments?: boolean;
  /** Overrides for the authorization server metadata. */
  metadata?: Record<string, unknown>;
}

export interface TestOAuth {
  /** Requests to the OAuth endpoints, as "METHOD /path". */
  requests: string[];
  /** The form fields of each token request. */
  tokenRequests: Array<Record<string, string>>;
  /** Access tokens the MCP endpoint accepts right now. */
  accessTokens: Set<string>;
  /** Refresh tokens that can still be used. */
  refreshTokens: Set<string>;
  /** Plays the user: opens the authorization URL, approves, and returns the callback's query. */
  approve: (authorizationUrl: string) => URLSearchParams;
  /** Expires every access token, so the next MCP request has to refresh. */
  expireAccessTokens: () => void;
}

export interface TestMcpServer {
  url: string;
  /** Present when the server was started with `oauth`. */
  oauth: TestOAuth;
  /** JSON-RPC methods received, in order. */
  methods: string[];
  /** The headers of the latest request. */
  lastHeaders: IncomingMessage["headers"];
  close: () => Promise<void>;
}

export async function startMcpServer(
  tools: TestMcpTool[],
  {
    pageSize = 100,
    requiredToken,
    oauth: oauthOptions
  }: { pageSize?: number; requiredToken?: string; oauth?: TestOAuthOptions } = {}
): Promise<TestMcpServer> {
  const state: Pick<TestMcpServer, "methods" | "lastHeaders"> = { methods: [], lastHeaders: {} };
  let origin = "";

  const oauth: TestOAuth = {
    requests: [],
    tokenRequests: [],
    accessTokens: new Set(),
    refreshTokens: new Set(),
    approve: (authorizationUrl) => {
      const query = new URL(authorizationUrl).searchParams;
      const code = randomBytes(8).toString("hex");
      codes.set(code, {
        clientId: query.get("client_id")!,
        challenge: query.get("code_challenge")!,
        redirectUri: query.get("redirect_uri")!
      });
      return new URLSearchParams({ code, state: query.get("state") ?? "" });
    },
    expireAccessTokens: () => oauth.accessTokens.clear()
  };
  const codes = new Map<string, { clientId: string; challenge: string; redirectUri: string }>();
  const clients = new Map<string, string | undefined>();
  if (oauthOptions?.client) clients.set(oauthOptions.client.id, oauthOptions.client.secret);

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const issueTokens = () => {
    const tokens = {
      access_token: `at-${randomBytes(8).toString("hex")}`,
      refresh_token: `rt-${randomBytes(8).toString("hex")}`,
      token_type: "Bearer",
      expires_in: 3600
    };
    oauth.accessTokens.add(tokens.access_token);
    oauth.refreshTokens.add(tokens.refresh_token);
    return tokens;
  };

  /** Serves the OAuth endpoints; returns false for anything else. */
  const serveOAuth = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = new URL(req.url!, origin).pathname;
    if (path === "/mcp") return false;
    oauth.requests.push(`${req.method} ${path}`);

    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      send(res, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
    } else if (path.startsWith("/.well-known/oauth-authorization-server")) {
      send(res, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        ...(oauthOptions?.registration !== false && {
          registration_endpoint: `${origin}/register`
        }),
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        ...(oauthOptions?.metadataDocuments && { client_id_metadata_document_supported: true }),
        ...oauthOptions?.metadata
      });
    } else if (path === "/register" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const clientId = `dyn-${randomBytes(4).toString("hex")}`;
      clients.set(clientId, undefined);
      send(res, 201, { ...JSON.parse(body), client_id: clientId });
    } else if (path === "/token" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = Object.fromEntries(new URLSearchParams(body));
      oauth.tokenRequests.push(form);

      // A client known by its metadata document is public: an address, no secret.
      const known =
        oauthOptions?.metadataDocuments && /^https?:/.test(form.client_id ?? "")
          ? form.client_secret === undefined
          : clients.has(form.client_id) && clients.get(form.client_id) === form.client_secret;
      if (!known) {
        send(res, 401, { error: "invalid_client" });
      } else if (form.grant_type === "authorization_code") {
        const issued = codes.get(form.code);
        codes.delete(form.code);
        const challenge = createHash("sha256")
          .update(form.code_verifier ?? "")
          .digest("base64url");
        if (
          issued?.clientId === form.client_id &&
          issued.challenge === challenge &&
          issued.redirectUri === form.redirect_uri
        ) {
          send(res, 200, issueTokens());
        } else {
          send(res, 400, { error: "invalid_grant" });
        }
      } else if (
        form.grant_type === "refresh_token" &&
        oauth.refreshTokens.delete(form.refresh_token)
      ) {
        // Refresh tokens rotate: each can be used once.
        send(res, 200, issueTokens());
      } else {
        send(res, 400, { error: "invalid_grant" });
      }
    } else {
      res.writeHead(404).end();
    }
    return true;
  };

  const respond = (method: string, params: Record<string, unknown> = {}) => {
    if (method === "initialize") {
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "test-server", version: "1.0.0" }
      };
    }
    if (method === "tools/list") {
      const start = Number(params.cursor ?? 0);
      const page = tools.slice(start, start + pageSize);
      return {
        tools: page.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema: inputSchema ?? { type: "object" }
        })),
        ...(start + pageSize < tools.length && { nextCursor: String(start + pageSize) })
      };
    }
    if (method === "tools/call") {
      const tool = tools.find((candidate) => candidate.name === params.name);
      if (!tool) throw new Error(`Unknown tool: ${params.name}`);
      return tool.call((params.arguments ?? {}) as Record<string, unknown>);
    }
    throw new Error(`Method not found: ${method}`);
  };

  const server = createServer(async (req, res) => {
    if (oauthOptions) {
      if (await serveOAuth(req, res)) return;
      const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
      if (!oauth.accessTokens.has(token)) {
        res
          .writeHead(401, {
            "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`
          })
          .end();
        return;
      }
    }
    state.lastHeaders = req.headers;
    if (requiredToken && req.headers.authorization !== `Bearer ${requiredToken}`) {
      res.writeHead(401).end();
      return;
    }
    // No server-initiated stream, and nothing to do when a session ends.
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }

    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    state.methods.push(method);

    if (id === undefined) {
      res.writeHead(202).end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    try {
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: respond(method, params) }));
    } catch (error) {
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: (error as Error).message }
        })
      );
    }
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;

  origin = `http://127.0.0.1:${port}`;

  return Object.assign(state, {
    oauth,
    url: `${origin}/mcp`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      })
  });
}
