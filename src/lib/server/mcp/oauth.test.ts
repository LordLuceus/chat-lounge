import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma, type FakePrisma } from "../../../tests/fake-prisma";
import { startMcpServer, type TestMcpServer } from "../../../tests/mcp-server";

const prisma = vi.hoisted(() => ({ current: null as unknown as FakePrisma }));
vi.mock("$lib/server/db", () => ({
  get prisma() {
    return prisma.current;
  }
}));
// The test server is on localhost, which only development allows.
vi.mock("$app/environment", () => ({ dev: true }));

const service = await import("$lib/server/mcp-servers-service");
const { clearMcpToolCache, createMcpSession, testMcpServer } = await import("./mcp-tools");
const { finishMcpOAuth, McpOAuthError, serverIdFromState, startMcpOAuth } = await import("./oauth");

const CALLBACK = "http://localhost:5173/api/mcp-servers/oauth/callback";
const TOOLS = [
  {
    name: "whoami",
    call: () => ({ content: [{ type: "text", text: "alice" }] })
  }
];

let server: TestMcpServer;
const sessions: Array<{ close: () => Promise<void> }> = [];

const stored = () => prisma.current.$tables.mcpServer;
const config = async (id: string) => (await service.getMcpServer("u1", id))!;
const oauthState = async (id: string) => (await service.getMcpOAuthState("u1", id))!;

async function add(oauthClient?: Record<string, string>) {
  const { id } = await service.createMcpServer("u1", {
    name: "Tracker",
    url: server.url,
    authType: "oauth",
    oauthClient
  });
  return id;
}

/** Signs in the way a user would: start, approve at the provider, come back. */
async function signIn(id: string) {
  const url = await startMcpOAuth(await config(id), CALLBACK);
  const callback = server.oauth.approve(url!);
  await finishMcpOAuth(await config(id), callback.get("code")!, callback.get("state")!);
  return new URL(url!);
}

async function callWhoami(id: string) {
  const session = await createMcpSession(await service.getEnabledMcpServers("u1"));
  sessions.push(session);
  const tool = session.tools.tracker_whoami;
  if (!tool) throw new Error(`No tools for ${id}`);
  return tool.execute!({}, { toolCallId: "c1", messages: [] });
}

beforeEach(async () => {
  prisma.current = createFakePrisma({ users: [{ id: "u1", username: "alice" }] });
  clearMcpToolCache();
  server = await startMcpServer(TOOLS, { oauth: {} });
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
  await server.close();
});

describe("MCP OAuth sign-in", () => {
  it("registers a client, signs in and then calls tools with the token", async () => {
    const id = await add();
    expect(await service.getEnabledMcpServers("u1")).toEqual([]);
    expect(await testMcpServer(await config(id))).toEqual({
      ok: false,
      message: "Sign in to this server first"
    });

    const url = await signIn(id);

    expect(url.origin + url.pathname).toBe(new URL("/authorize", server.url).href);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("client_id")).toMatch(/^dyn-/);
    expect(serverIdFromState(url.searchParams.get("state")!)).toBe(id);
    expect(server.oauth.requests).toContain("POST /register");

    const state = await oauthState(id);
    expect(state.tokens?.access_token).toMatch(/^at-/);
    expect(state.pending).toBeUndefined();
    // Nothing readable is stored, and the browser's view has no secrets.
    expect(JSON.stringify(stored())).not.toContain(state.tokens!.access_token);
    const [summary] = await service.listMcpServers("u1");
    expect(summary.oauth).toEqual({ connected: true, hasClientSecret: false });
    expect(JSON.stringify(summary)).not.toMatch(/at-|rt-|dyn-/);

    expect(await callWhoami(id)).toBe("alice");
    expect(server.lastHeaders.authorization).toBe(`Bearer ${state.tokens!.access_token}`);
    expect(await testMcpServer(await config(id))).toMatchObject({ ok: true });
  });

  it("refreshes an expired token in the middle of a chat and keeps the new one", async () => {
    const id = await add();
    await signIn(id);
    const before = (await oauthState(id)).tokens!;

    server.oauth.expireAccessTokens();
    expect(await callWhoami(id)).toBe("alice");

    const after = (await oauthState(id)).tokens!;
    expect(after.access_token).not.toBe(before.access_token);
    expect(after.refresh_token).not.toBe(before.refresh_token);
    expect(server.oauth.tokenRequests.at(-1)).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: before.refresh_token
    });
    // No second registration: the client is reused.
    expect(server.oauth.requests.filter((r) => r === "POST /register")).toHaveLength(1);
  });

  it("asks for a new sign-in when the server no longer accepts the refresh token", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const id = await add();
    await signIn(id);

    server.oauth.expireAccessTokens();
    server.oauth.refreshTokens.clear();

    // In a chat the server is left out; nobody is redirected anywhere.
    const session = await createMcpSession(await service.getEnabledMcpServers("u1"));
    sessions.push(session);
    expect(session.tools).toEqual({});
    expect(warned.mock.calls.flat().join(" ")).toMatch(/Sign in to this server again/);
    warned.mockRestore();

    // The dead tokens are gone, so Settings shows the server as signed out.
    expect((await oauthState(id)).tokens).toBeUndefined();
    expect((await service.listMcpServers("u1"))[0].oauth?.connected).toBe(false);
    expect(await service.getEnabledMcpServers("u1")).toEqual([]);

    await signIn(id);
    expect(await callWhoami(id)).toBe("alice");
  });

  it("uses a pre-registered client instead of registering", async () => {
    await server.close();
    server = await startMcpServer(TOOLS, {
      oauth: { registration: false, client: { id: "my-client" } }
    });

    const unregistered = await add();
    await expect(startMcpOAuth(await config(unregistered), CALLBACK)).rejects.toThrow(
      /doesn't let apps register themselves/
    );

    await service.updateMcpServer("u1", unregistered, {
      oauthClient: { clientId: "my-client", scope: "read write" }
    });
    const url = await signIn(unregistered);
    expect(url.searchParams.get("client_id")).toBe("my-client");
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(server.oauth.requests).not.toContain("POST /register");
    expect(await callWhoami(unregistered)).toBe("alice");
  });

  it("identifies itself by its metadata document where the server has no registration", async () => {
    await server.close();
    server = await startMcpServer(TOOLS, {
      oauth: { registration: false, metadataDocuments: true }
    });
    const documentUrl = "http://localhost:5173/api/mcp-servers/oauth/client.json";

    const id = await add();
    const url = await signIn(id);

    expect(url.searchParams.get("client_id")).toBe(documentUrl);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(server.oauth.requests).not.toContain("POST /register");
    expect(server.oauth.tokenRequests.at(-1)).toMatchObject({ client_id: documentUrl });
    expect(await oauthState(id)).toMatchObject({
      client: { client_id: documentUrl },
      clientIsDocument: true
    });
    expect(await callWhoami(id)).toBe("alice");

    // Refreshing uses the same client.
    server.oauth.expireAccessTokens();
    clearMcpToolCache();
    expect(await callWhoami(id)).toBe("alice");
    expect(server.oauth.tokenRequests.at(-1)).toMatchObject({
      grant_type: "refresh_token",
      client_id: documentUrl
    });

    // Signing in again from another address of the app uses that address's document.
    const moved = await startMcpOAuth(
      await config(id),
      "http://chat.test/api/mcp-servers/oauth/callback"
    );
    expect(new URL(moved!).searchParams.get("client_id")).toBe(
      "http://chat.test/api/mcp-servers/oauth/client.json"
    );
  });

  it("prefers registering where the server offers both", async () => {
    await server.close();
    server = await startMcpServer(TOOLS, { oauth: { metadataDocuments: true } });
    const url = await signIn(await add());
    expect(url.searchParams.get("client_id")).toMatch(/^dyn-/);
  });

  it("publishes a document that matches what it tells the server", async () => {
    const { clientMetadataDocument } = await import("./oauth");
    expect(clientMetadataDocument("https://chat.example.com")).toEqual({
      client_id: "https://chat.example.com/api/mcp-servers/oauth/client.json",
      client_name: "ChatLounge",
      client_uri: "https://chat.example.com",
      redirect_uris: ["https://chat.example.com/api/mcp-servers/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none"
    });
  });

  it("sends a client secret only to the issuer it was entered for", async () => {
    await server.close();
    server = await startMcpServer(TOOLS, {
      oauth: { registration: false, client: { id: "my-client", secret: "s3cret" } }
    });
    const issuer = new URL(server.url).origin;

    const id = await add({ clientId: "my-client", clientSecret: "s3cret", issuer });
    await signIn(id);
    expect(server.oauth.tokenRequests.at(-1)).toMatchObject({ client_secret: "s3cret" });
    expect(JSON.stringify(stored())).not.toContain("s3cret");
    expect(JSON.stringify(await service.listMcpServers("u1"))).not.toContain("s3cret");
    expect(await callWhoami(id)).toBe("alice");

    // The same client pointed at a server whose provider is someone else.
    await service.updateMcpServer("u1", id, {
      oauthClient: { clientId: "my-client", issuer: "http://127.0.0.1:9/other" }
    });
    const requests = server.oauth.tokenRequests.length;
    await expect(startMcpOAuth(await config(id), CALLBACK)).rejects.toThrow(
      /issuer URL you entered doesn't match/
    );
    expect(server.oauth.tokenRequests).toHaveLength(requests);
  });

  it("only accepts the callback it issued, once, and in time", async () => {
    const id = await add();
    const url = await startMcpOAuth(await config(id), CALLBACK);
    const callback = server.oauth.approve(url!);
    const code = callback.get("code")!;
    const state = callback.get("state")!;

    await expect(finishMcpOAuth(await config(id), code, `${id}.forged`)).rejects.toThrow(
      /wasn't started here/
    );
    expect((await oauthState(id)).tokens).toBeUndefined();

    await finishMcpOAuth(await config(id), code, state);
    expect((await oauthState(id)).tokens).toBeDefined();
    // Replaying the same callback does nothing.
    await expect(finishMcpOAuth(await config(id), code, state)).rejects.toThrow(McpOAuthError);

    const late = await startMcpOAuth(await config(id), CALLBACK);
    const lateCallback = server.oauth.approve(late!);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    try {
      await expect(
        finishMcpOAuth(await config(id), lateCallback.get("code")!, lateCallback.get("state")!)
      ).rejects.toThrow(/expired/);
    } finally {
      vi.useRealTimers();
    }
    expect((await oauthState(id)).tokens).toBeUndefined();
  });

  it("won't send the browser to a sign-in page that isn't a web address", async () => {
    await server.close();
    server = await startMcpServer(TOOLS, {
      oauth: { metadata: { authorization_endpoint: "javascript:alert(document.cookie)//" } }
    });
    const id = await add();
    await expect(startMcpOAuth(await config(id), CALLBACK)).rejects.toThrow(McpOAuthError);
  });

  it("forgets the sign-in when the server's address or client changes, or on sign-out", async () => {
    const id = await add();
    await signIn(id);

    await service.updateMcpServer("u1", id, { name: "Tracker", enabled: true });
    expect((await oauthState(id)).tokens).toBeDefined();

    await service.updateMcpServer("u1", id, { url: `${server.url}?v=2` });
    expect(await oauthState(id)).toEqual({});

    await service.updateMcpServer("u1", id, { url: server.url });
    await signIn(id);
    await service.updateMcpServer("u1", id, { oauthClient: { clientId: "other" } });
    expect(await oauthState(id)).toEqual({ preset: { clientId: "other" } });

    await service.updateMcpServer("u1", id, { oauthClient: null });
    await signIn(id);
    expect(await service.disconnectMcpOAuth("u1", id)).toMatchObject({
      oauth: { connected: false }
    });
    expect((await oauthState(id)).tokens).toBeUndefined();

    // Switching to headers drops everything OAuth; switching back starts clean.
    await signIn(id);
    await service.updateMcpServer("u1", id, { authType: "headers", headers: { "X-Key": "k" } });
    expect(stored()[0]).toMatchObject({ authType: "headers", encryptedOAuth: null });
    await service.updateMcpServer("u1", id, { authType: "oauth" });
    expect(stored()[0]).toMatchObject({ encryptedHeaders: null, encryptedOAuth: null });
  });

  it("keeps one user's sign-in out of another's reach", async () => {
    const id = await add();
    const url = await startMcpOAuth(await config(id), CALLBACK);
    const callback = server.oauth.approve(url!);

    expect(await service.getMcpServer("u2", id)).toBeNull();
    expect(await service.getMcpOAuthState("u2", id)).toBeNull();
    expect(await service.disconnectMcpOAuth("u2", id)).toBeNull();
    // Another user completing the callback gets nowhere: the server isn't theirs.
    await expect(
      finishMcpOAuth(
        { ...(await config(id)), userId: "u2" },
        callback.get("code")!,
        callback.get("state")!
      )
    ).rejects.toThrow(/wasn't started here/);
    expect((await oauthState(id)).tokens).toBeUndefined();
  });
});
