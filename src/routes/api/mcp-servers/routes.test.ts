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
    testMcpServer: vi.fn(),
    clearMcpToolCache: vi.fn()
  };
});
vi.mock("$lib/server/mcp-servers-service", () => mocks);
vi.mock("$lib/server/mcp/mcp-tools", () => ({
  testMcpServer: mocks.testMcpServer,
  clearMcpToolCache: mocks.clearMcpToolCache
}));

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
