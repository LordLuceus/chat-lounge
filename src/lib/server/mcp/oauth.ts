import {
  getMcpOAuthState,
  updateMcpOAuthState,
  type McpOAuthState,
  type McpServerConfig
} from "$lib/server/mcp-servers-service";
import { createMcpFetch, privateHostsAllowed } from "$lib/server/mcp/url-guard";
import { auth, type OAuthClientProvider, type OAuthTokens } from "@ai-sdk/mcp";
import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * OAuth sign-in for MCP servers.
 *
 * The protocol itself (discovering the authorization server, registering a
 * client, PKCE, exchanging the code, refreshing tokens) is the MCP client
 * library's. This module gives it somewhere to keep its state: the encrypted
 * OAuth column of the server row. It also decides when a browser may be
 * involved:
 *
 * - `startMcpOAuth` runs when the user presses "Sign in". It may register a
 *   client and returns the provider's authorization URL to send the user to.
 * - `finishMcpOAuth` runs when the provider sends the user back, and trades
 *   the code for tokens.
 * - `createMcpOAuthProvider` is what a chat request connects with. It can
 *   refresh an expired token, but there is no user to redirect: if the server
 *   wants a new sign-in, the connection fails with `McpSignInRequiredError`
 *   and the server shows as signed out in Settings.
 *
 * Every request the library makes for this goes through the same guarded
 * fetch as the MCP connection itself, so the endpoints a server advertises
 * are held to the same rules as the server's own address.
 */

/** A sign-in has to be completed within this long of being started. */
const SIGN_IN_WINDOW_MS = 10 * 60_000;

export class McpSignInRequiredError extends Error {
  constructor() {
    super("Sign in to this server again in Settings");
    this.name = "McpSignInRequiredError";
  }
}

/** Something went wrong with a sign-in; the message is shown to the user. */
export class McpOAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpOAuthError";
  }
}

type Server = Pick<McpServerConfig, "id" | "userId" | "url">;

interface ProviderOptions {
  /** Set while the user is signing in: where the provider should send them back to. */
  redirectUrl?: string;
  /** Receives the authorization URL the user should be sent to. */
  onAuthorizationUrl?: (url: URL) => void;
  /** The scope to ask for, when the user's own client needs a particular one. */
  scope?: string;
}

function createProvider(
  server: Server,
  { redirectUrl, onAuthorizationUrl, scope }: ProviderOptions = {}
): OAuthClientProvider {
  const interactive = !!redirectUrl;

  const read = async (): Promise<McpOAuthState> =>
    (await getMcpOAuthState(server.userId, server.id)) ?? {};
  const write = async (change: (state: McpOAuthState) => McpOAuthState) => {
    await updateMcpOAuthState(server.userId, server.id, change);
  };
  const pending = (state: McpOAuthState) => ({
    redirectUrl: redirectUrl ?? "",
    startedAt: Date.now(),
    ...state.pending
  });

  const provider: OAuthClientProvider = {
    get redirectUrl() {
      return redirectUrl ?? "";
    },

    get clientMetadata() {
      return {
        client_name: "ChatLounge",
        redirect_uris: redirectUrl ? [redirectUrl] : [],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        // A public client: PKCE protects the exchange and there is no secret to keep.
        token_endpoint_auth_method: "none",
        scope
      };
    },

    async clientInformation() {
      const { preset, client } = await read();
      if (!preset) return client;
      return {
        client_id: preset.clientId,
        client_secret: preset.clientSecret,
        issuer: preset.issuer
      };
    },

    async isClientInformationDynamicallyRegistered() {
      const { preset, client } = await read();
      return !preset && !!client;
    },

    tokens: async () => (await read()).tokens,

    saveTokens: (tokens) => write((state) => ({ ...state, tokens })),

    authorizationServerInformation: async () => (await read()).authorizationServer,

    saveAuthorizationServerInformation: (authorizationServer) =>
      write((state) => ({ ...state, authorizationServer })),

    async invalidateCredentials(what, context) {
      await write((state) => {
        const next = { ...state };
        if (what === "all" || what === "tokens") {
          // Only the tokens the caller found invalid: another request may
          // have refreshed them in the meantime.
          if (!context || sameTokens(context.tokens, state.tokens)) delete next.tokens;
        }
        if (what === "all" || what === "client") delete next.client;
        if (what === "all" || what === "verifier") delete next.pending;
        return next;
      });
    },

    // Reached only when a new sign-in is needed, which takes a user.
    state() {
      if (!interactive) throw new McpSignInRequiredError();
      return `${server.id}.${randomBytes(32).toString("base64url")}`;
    },

    saveState: (state) => write((s) => ({ ...s, pending: { ...pending(s), state } })),

    storedState: async () => (await read()).pending?.state,

    saveCodeVerifier: (codeVerifier) =>
      write((s) => ({ ...s, pending: { ...pending(s), codeVerifier } })),

    async codeVerifier() {
      const verifier = (await read()).pending?.codeVerifier;
      if (!verifier) throw new McpOAuthError("This sign-in has expired. Start it again.");
      return verifier;
    },

    redirectToAuthorization(url) {
      if (!onAuthorizationUrl) throw new McpSignInRequiredError();
      onAuthorizationUrl(url);
    }
  };

  // Registering a client is part of signing in, never of a chat request.
  if (interactive) {
    provider.saveClientInformation = (client) => write((state) => ({ ...state, client }));
  }

  return provider;
}

function sameTokens(a: OAuthTokens, b: OAuthTokens | undefined): boolean {
  return a.access_token === b?.access_token && a.refresh_token === b?.refresh_token;
}

/** The provider a connection uses: it keeps tokens fresh but never starts a sign-in. */
export const createMcpOAuthProvider = (server: Server) => createProvider(server);

/** What went wrong, in words for the user. */
function explain(error: unknown): McpOAuthError {
  if (error instanceof McpOAuthError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/issuer of the client credentials/.test(message)) {
    return new McpOAuthError(
      "The issuer URL you entered doesn't match this server's authorization server"
    );
  }
  if (/does not support dynamic client registration/.test(message)) {
    return new McpOAuthError(
      "This server doesn't let apps register themselves. Register a client with the service, then edit this server and enter its client ID."
    );
  }
  return new McpOAuthError(message || "The sign-in failed");
}

/**
 * Starts a sign-in and returns the URL to send the user to, or null when the
 * server turned out not to need one.
 */
export async function startMcpOAuth(server: Server, redirectUrl: string): Promise<string | null> {
  // A fresh start: whatever an earlier sign-in left behind no longer applies.
  const state = await updateMcpOAuthState(server.userId, server.id, (state) => ({
    preset: state.preset,
    client: state.client,
    authorizationServer: state.authorizationServer,
    pending: { redirectUrl, startedAt: Date.now() }
  }));

  let authorizationUrl: URL | undefined;
  const provider = createProvider(server, {
    redirectUrl,
    scope: state?.preset?.scope,
    onAuthorizationUrl: (url) => (authorizationUrl = url)
  });

  try {
    await auth(provider, { serverUrl: server.url, fetchFn: createMcpFetch() });
  } catch (error) {
    throw explain(error);
  }
  if (!authorizationUrl) return null;

  // The browser is sent here, and the address comes from the server's
  // metadata: it must be a web page, not a `javascript:` URL or the like.
  const allowed = privateHostsAllowed() ? ["https:", "http:"] : ["https:"];
  if (!allowed.includes(authorizationUrl.protocol)) {
    throw new McpOAuthError("This server's sign-in page isn't at an https address");
  }
  return authorizationUrl.href;
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The server a callback's `state` was issued for; the state itself is checked later. */
export function serverIdFromState(state: string): string | null {
  const id = state.split(".")[0];
  return /^[0-9a-f-]{36}$/.test(id) ? id : null;
}

/** Completes a sign-in with the code the provider sent the user back with. */
export async function finishMcpOAuth(server: Server, code: string, state: string): Promise<void> {
  const { pending } = (await getMcpOAuthState(server.userId, server.id)) ?? {};

  if (!pending?.state || !sameText(pending.state, state)) {
    throw new McpOAuthError(
      "This sign-in wasn't started here, or was already used. Start it again."
    );
  }

  try {
    if (Date.now() - pending.startedAt > SIGN_IN_WINDOW_MS) {
      throw new McpOAuthError("This sign-in has expired. Start it again.");
    }
    await auth(createProvider(server, { redirectUrl: pending.redirectUrl }), {
      serverUrl: server.url,
      authorizationCode: code,
      callbackState: state,
      fetchFn: createMcpFetch()
    });
  } catch (error) {
    throw explain(error);
  } finally {
    // A state and verifier are good for one attempt.
    await updateMcpOAuthState(server.userId, server.id, (current) => ({
      ...current,
      pending: undefined
    }));
  }
}

/** Abandons a sign-in the provider reported as failed or refused. */
export async function cancelMcpOAuth(server: Server): Promise<void> {
  await updateMcpOAuthState(server.userId, server.id, (state) => ({
    ...state,
    pending: undefined
  }));
}
