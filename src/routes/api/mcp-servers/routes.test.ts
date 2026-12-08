import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestEvent } from "../../../tests/request-event";

const mocks = vi.hoisted(() => {
  class McpServerError extends Error {
    constructor(
      message: string,
      public status = 400
    ) {
      super(message);
    }
  }
  return {
    McpServerError,
    listMcpServers: vi.fn(),
    createMcpServer: vi.fn(),
    updateMcpServer: vi.fn(),
    deleteMcpServer: vi.fn(),
    getMcpServer: vi.fn(),
    disconnectMcpOAuth: vi.fn(),
    startMcpOAuth: vi.fn(),
    finishMcpOAuth: vi.fn(),
    cancelMcpOAuth: vi.fn(),
    McpOAuthError: class McpOAuthError extends Error {},
    testMcpServer: vi.fn(),
    clearMcpToolCache: vi.fn()
  };
});
vi.mock("$lib/server/mcp-servers-service", () => mocks);
vi.mock("$lib/server/mcp/mcp-tools", () => ({
  testMcpServer: mocks.testMcpServer,
  clearMcpToolCache: mocks.clearMcpToolCache
}));

vi.mock("$lib/server/mcp/oauth", () => ({
  startMcpOAuth: mocks.startMcpOAuth,
  finishMcpOAuth: mocks.finishMcpOAuth,
  cancelMcpOAuth: mocks.cancelMcpOAuth,
  McpOAuthError: mocks.McpOAuthError,
  serverIdFromState: (state: string) => state.split(".")[0] || null,
  clientMetadataDocument: (origin: string) => ({ client_id: `${origin}/client.json` })
}));

const start = await import("./[id]/oauth/start/+server");
const disconnect = await import("./[id]/oauth/disconnect/+server");
const callback = await import("./oauth/callback/+server");
const clientDocument = await import("./oauth/client.json/+server");
const list = await import("./+server");
const byId = await import("./[id]/+server");
const test = await import("./[id]/test/+server");

const SERVER = { id: "s1", name: "Notes", url: "https://notes.example.com/mcp" };

beforeEach(() => vi.clearAllMocks());

describe("/api/mcp-servers", () => {
  it("requires authentication on every route", async () => {
    const event = requestEvent({ userId: null, params: { id: "s1" }, body: {} });
    await expect(list.GET(event)).rejects.toMatchObject({ status: 401 });
    await expect(list.POST(event)).rejects.toMatchObject({ status: 401 });
    await expect(byId.PATCH(event)).rejects.toMatchObject({ status: 401 });
    await expect(byId.DELETE(event)).rejects.toMatchObject({ status: 401 });
    await expect(test.POST(event)).rejects.toMatchObject({ status: 401 });
    await expect(start.POST(event)).rejects.toMatchObject({ status: 401 });
    await expect(disconnect.POST(event)).rejects.toMatchObject({ status: 401 });
    // The callback is a page the browser lands on: it goes to the sign-in page.
    await expect(callback.GET(event)).rejects.toMatchObject({
      status: 303,
      location: "/auth/sign-in"
    });
    for (const mock of Object.values(mocks)) {
      if (vi.isMockFunction(mock)) expect(mock).not.toHaveBeenCalled();
    }
  });

  it("lists and creates servers for the signed-in user", async () => {
    mocks.listMcpServers.mockResolvedValue([SERVER]);
    expect(await (await list.GET(requestEvent())).json()).toEqual([SERVER]);
    expect(mocks.listMcpServers).toHaveBeenCalledWith("user_1");

    mocks.createMcpServer.mockResolvedValue(SERVER);
    const body = { name: "Notes", url: SERVER.url, headers: { Authorization: "Bearer x" } };
    const response = await list.POST(requestEvent({ body }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(SERVER);
    expect(mocks.createMcpServer).toHaveBeenCalledWith("user_1", body);
  });

  it("turns a rejected server into an error the form can show", async () => {
    mocks.createMcpServer.mockRejectedValue(new mocks.McpServerError("Give the server a name"));
    await expect(list.POST(requestEvent({ body: {} }))).rejects.toMatchObject({
      status: 400,
      body: { message: "Give the server a name" }
    });

    mocks.updateMcpServer.mockRejectedValue(new mocks.McpServerError("Taken", 409));
    await expect(
      byId.PATCH(requestEvent({ params: { id: "s1" }, body: { name: "x" } }))
    ).rejects.toMatchObject({ status: 409 });

    mocks.createMcpServer.mockRejectedValue(new Error("database down"));
    await expect(list.POST(requestEvent({ body: {} }))).rejects.toThrow("database down");
  });

  it("updates and deletes a server, and 404s for someone else's", async () => {
    mocks.updateMcpServer.mockResolvedValue({ ...SERVER, enabled: false });
    const event = requestEvent({ params: { id: "s1" }, body: { enabled: false } });
    expect(await (await byId.PATCH(event)).json()).toMatchObject({ enabled: false });
    expect(mocks.updateMcpServer).toHaveBeenCalledWith("user_1", "s1", { enabled: false });

    mocks.deleteMcpServer.mockResolvedValue(true);
    expect((await byId.DELETE(requestEvent({ params: { id: "s1" } }))).status).toBe(204);
    expect(mocks.deleteMcpServer).toHaveBeenCalledWith("user_1", "s1");
    expect(mocks.clearMcpToolCache).toHaveBeenCalledWith("s1");

    mocks.updateMcpServer.mockResolvedValue(null);
    mocks.deleteMcpServer.mockResolvedValue(false);
    await expect(
      byId.PATCH(requestEvent({ params: { id: "nope" }, body: {} }))
    ).rejects.toMatchObject({ status: 404 });
    await expect(byId.DELETE(requestEvent({ params: { id: "nope" } }))).rejects.toMatchObject({
      status: 404
    });
  });

  it("tests the connection to the user's own server", async () => {
    mocks.getMcpServer.mockResolvedValue(SERVER);
    mocks.testMcpServer.mockResolvedValue({ ok: true, tools: [{ name: "search" }] });
    const event = () => requestEvent({ params: { id: "s1" }, method: "POST" });

    expect(await (await test.POST(event())).json()).toEqual({
      ok: true,
      tools: [{ name: "search" }]
    });
    expect(mocks.getMcpServer).toHaveBeenCalledWith("user_1", "s1");
    expect(mocks.testMcpServer).toHaveBeenCalledWith(SERVER);

    mocks.getMcpServer.mockResolvedValue(null);
    await expect(test.POST(event())).rejects.toMatchObject({ status: 404 });
    expect(mocks.testMcpServer).toHaveBeenCalledOnce();
  });
});

describe("MCP OAuth routes", () => {
  const OAUTH = { ...SERVER, authType: "oauth" };
  const startEvent = () =>
    requestEvent({
      params: { id: "s1" },
      method: "POST",
      url: "https://chat.example.com/api/mcp-servers/s1/oauth/start"
    });
  const callbackEvent = (query: string, userId: string | null = "user_1") =>
    requestEvent({
      userId,
      url: `https://chat.example.com/api/mcp-servers/oauth/callback?${query}`
    });
  /** Where the callback sent the browser, as [path, query]. */
  const landing = async (query: string) => {
    const redirect = await callback.GET(callbackEvent(query)).catch((thrown) => thrown);
    expect(redirect.status).toBe(303);
    const url = new URL(redirect.location, "https://chat.example.com");
    return [url.pathname, Object.fromEntries(url.searchParams)];
  };

  it("starts a sign-in with this site's callback address", async () => {
    mocks.getMcpServer.mockResolvedValue(OAUTH);
    mocks.startMcpOAuth.mockResolvedValue("https://auth.example.com/authorize?x=1");

    expect(await (await start.POST(startEvent())).json()).toEqual({
      url: "https://auth.example.com/authorize?x=1"
    });
    expect(mocks.startMcpOAuth).toHaveBeenCalledWith(
      OAUTH,
      "https://chat.example.com/api/mcp-servers/oauth/callback"
    );
  });

  it("only starts a sign-in for the user's own OAuth servers", async () => {
    mocks.getMcpServer.mockResolvedValue(null);
    await expect(start.POST(startEvent())).rejects.toMatchObject({ status: 404 });
    mocks.getMcpServer.mockResolvedValue({ ...SERVER, authType: "headers" });
    await expect(start.POST(startEvent())).rejects.toMatchObject({ status: 404 });
    expect(mocks.startMcpOAuth).not.toHaveBeenCalled();

    mocks.getMcpServer.mockResolvedValue(OAUTH);
    mocks.startMcpOAuth.mockRejectedValue(new mocks.McpOAuthError("No registration"));
    await expect(start.POST(startEvent())).rejects.toMatchObject({
      status: 502,
      body: { message: "No registration" }
    });
  });

  it("publishes the client metadata document to anyone, for this site's address", async () => {
    const response = await clientDocument.GET(
      requestEvent({
        userId: null,
        url: "https://chat.example.com/api/mcp-servers/oauth/client.json"
      })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ client_id: "https://chat.example.com/client.json" });
  });

  it("signs out", async () => {
    mocks.disconnectMcpOAuth.mockResolvedValue(OAUTH);
    const event = requestEvent({ params: { id: "s1" }, method: "POST" });
    expect(await (await disconnect.POST(event)).json()).toEqual(OAUTH);
    expect(mocks.disconnectMcpOAuth).toHaveBeenCalledWith("user_1", "s1");
    expect(mocks.clearMcpToolCache).toHaveBeenCalledWith("s1");

    mocks.disconnectMcpOAuth.mockResolvedValue(null);
    await expect(disconnect.POST(event)).rejects.toMatchObject({ status: 404 });
  });

  it("completes the sign-in on the callback and returns to Settings", async () => {
    mocks.getMcpServer.mockResolvedValue(OAUTH);
    mocks.finishMcpOAuth.mockResolvedValue(undefined);

    expect(await landing("code=abc&state=s1.random")).toEqual([
      "/settings",
      { mcp_connected: "s1" }
    ]);
    expect(mocks.getMcpServer).toHaveBeenCalledWith("user_1", "s1");
    expect(mocks.finishMcpOAuth).toHaveBeenCalledWith(OAUTH, "abc", "s1.random");
    expect(mocks.clearMcpToolCache).toHaveBeenCalledWith("s1");
  });

  it("reports a refused or failed sign-in without exchanging anything", async () => {
    mocks.getMcpServer.mockResolvedValue(OAUTH);

    expect(await landing("error=access_denied&error_description=User+said+no&state=s1.x")).toEqual([
      "/settings",
      { mcp_error: "Notes didn't complete the sign-in: User said no" }
    ]);
    expect(mocks.cancelMcpOAuth).toHaveBeenCalledWith(OAUTH);
    expect(mocks.finishMcpOAuth).not.toHaveBeenCalled();

    mocks.finishMcpOAuth.mockRejectedValue(new mocks.McpOAuthError("This sign-in has expired."));
    expect(await landing("code=abc&state=s1.x")).toEqual([
      "/settings",
      { mcp_error: "Couldn't sign in to Notes: This sign-in has expired." }
    ]);

    // A state for a server that isn't this user's.
    mocks.getMcpServer.mockResolvedValue(null);
    mocks.finishMcpOAuth.mockClear();
    const [, query] = await landing("code=abc&state=other.x");
    expect(query).toHaveProperty("mcp_error");
    expect(mocks.finishMcpOAuth).not.toHaveBeenCalled();
  });
});
