import type { McpServerConfig } from "$lib/server/mcp-servers-service";
import { createMCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startMcpServer, type TestMcpServer } from "../../../tests/mcp-server";
import {
  clearMcpToolCache,
  createMcpSession,
  formatMcpResult,
  MAX_RESULT_CHARS,
  MAX_TOOLS_PER_SERVER,
  testMcpServer,
  type McpConnect
} from "./mcp-tools";
import { createMcpFetch } from "./url-guard";

// Production rules for the default connection: public https addresses only.
vi.mock("$app/environment", () => ({ dev: false }));

// The test server is on localhost, which the default connection refuses.
const connect: McpConnect = (server) =>
  createMCPClient({
    transport: {
      type: server.transport,
      url: server.url,
      headers: server.headers,
      redirect: "error",
      fetch: createMcpFetch(true)
    }
  });

const config = (server: TestMcpServer, overrides: Partial<McpServerConfig> = {}) => ({
  id: "s1",
  userId: "u1",
  authType: "headers" as const,
  oauthConnected: false,
  name: "My Notes",
  url: server.url,
  transport: "http" as const,
  headers: {},
  updatedAt: new Date(0),
  ...overrides
});

const call = (tools: ToolSet, name: string, input: unknown) =>
  tools[name].execute!(input, { toolCallId: "call-1", messages: [] });

let server: TestMcpServer;
const sessions: Array<{ close: () => Promise<void> }> = [];

async function session(...args: Parameters<typeof createMcpSession>) {
  const created = await createMcpSession(args[0], { connect, ...args[1] });
  sessions.push(created);
  return created;
}

beforeEach(async () => {
  clearMcpToolCache();
  server = await startMcpServer([
    {
      name: "search-notes",
      description: "Search the user's notes",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      call: ({ query }) => ({ content: [{ type: "text", text: `Results for ${query}` }] })
    },
    {
      name: "delete_note",
      call: () => ({ content: [{ type: "text", text: "No such note" }], isError: true })
    }
  ]);
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((created) => created.close()));
  await server.close();
});

describe("createMcpSession", () => {
  it("offers a server's tools under its prefix and calls them", async () => {
    const { tools, servers } = await session([config(server)]);

    expect(Object.keys(tools)).toEqual(["my_notes_search-notes", "my_notes_delete_note"]);
    expect(servers).toEqual([{ name: "My Notes", prefix: "my_notes" }]);
    expect(tools["my_notes_search-notes"]).toMatchObject({
      type: "dynamic",
      description: "Search the user's notes"
    });

    expect(await call(tools, "my_notes_search-notes", { query: "tea" })).toBe("Results for tea");
    expect(server.methods.filter((method) => method === "initialize")).toHaveLength(1);
  });

  it("reports a tool's own failure as an error", async () => {
    const { tools } = await session([config(server)]);
    await expect(call(tools, "my_notes_delete_note", {})).rejects.toThrow("No such note");
  });

  it("sends the saved headers", async () => {
    await server.close();
    server = await startMcpServer(
      [{ name: "ping", call: () => ({ content: [{ type: "text", text: "pong" }] }) }],
      { requiredToken: "t0ken" }
    );

    const denied = await session([config(server)]);
    expect(denied.tools).toEqual({});
    expect(denied.servers).toEqual([]);

    clearMcpToolCache();
    const allowed = await session([config(server, { headers: { Authorization: "Bearer t0ken" } })]);
    expect(await call(allowed.tools, "my_notes_ping", {})).toBe("pong");
  });

  it("lists tools once, then connects only when a tool is called", async () => {
    await session([config(server)]);
    expect(server.methods).toEqual(["initialize", "notifications/initialized", "tools/list"]);

    server.methods.length = 0;
    const second = await session([config(server)]);
    expect(Object.keys(second.tools)).toHaveLength(2);
    expect(server.methods).toEqual([]);

    await call(second.tools, "my_notes_search-notes", { query: "x" });
    await call(second.tools, "my_notes_search-notes", { query: "y" });
    expect(server.methods).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "tools/call"
    ]);
  });

  it("lists the tools again after the server is edited", async () => {
    await session([config(server)]);
    server.methods.length = 0;
    await session([config(server, { updatedAt: new Date(1) })]);
    expect(server.methods).toContain("tools/list");
  });

  it("leaves out a server that can't be reached without failing the others", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = { ...config(server), id: "s2", name: "Down", url: "http://127.0.0.1:1/mcp" };

    const { tools, servers } = await session([down, config(server)]);

    expect(Object.keys(tools)).toEqual(["my_notes_search-notes", "my_notes_delete_note"]);
    expect(servers.map(({ name }) => name)).toEqual(["My Notes"]);
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });

  it("keeps tool names unique and clear of the built-in tools", async () => {
    const twin = { ...config(server), id: "s2", name: "my notes!" };
    const { tools } = await session([config(server), twin], {
      reservedNames: ["my_notes_delete_note"]
    });

    expect(Object.keys(tools)).toEqual([
      "my_notes_search-notes",
      "my_notes_delete_note_2",
      "my_notes_search-notes_2",
      "my_notes_delete_note_3"
    ]);
  });

  it("follows pagination, caps the tools taken from one server and keeps names short", async () => {
    await server.close();
    server = await startMcpServer(
      Array.from({ length: MAX_TOOLS_PER_SERVER + 20 }, (_, i) => ({
        name: `tool with spaces ${i} ${"x".repeat(80)}`,
        call: () => ({ content: [] })
      })),
      { pageSize: 30 }
    );

    const { tools } = await session([config(server)]);
    const names = Object.keys(tools);
    expect(names).toHaveLength(MAX_TOOLS_PER_SERVER);
    expect(names.every((name) => /^[a-zA-Z0-9_-]{1,64}$/.test(name))).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  it("closes the connections it opened, once", async () => {
    const close = vi.fn(async () => {});
    const counting: McpConnect = async (target) => {
      const client = await connect(target);
      return Object.assign(client, { close: () => close().then(() => undefined) });
    };

    const created = await createMcpSession([config(server)], { connect: counting });
    await created.close();
    await created.close();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("testMcpServer", () => {
  it("reports the tools a server offers", async () => {
    expect(await testMcpServer(config(server), connect)).toEqual({
      ok: true,
      tools: [
        { name: "search-notes", description: "Search the user's notes" },
        { name: "delete_note", description: undefined }
      ]
    });
  });

  it("reports why a server couldn't be reached", async () => {
    const result = await testMcpServer(
      { ...config(server), url: "http://127.0.0.1:1/mcp" },
      connect
    );
    expect(result).toMatchObject({ ok: false, message: expect.any(String) });
  });

  it("refuses local addresses with the default connection", async () => {
    const result = await testMcpServer(
      config(server, { url: server.url.replace("http:", "https:") })
    );
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/private or local/) });
    expect(server.methods).toEqual([]);
  });
});

describe("formatMcpResult", () => {
  it("joins text and describes what it leaves out", () => {
    expect(
      formatMcpResult({
        content: [
          { type: "text", text: "one" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "resource", resource: { uri: "file:///a.txt", text: "two" } },
          { type: "resource", resource: { uri: "file:///a.bin", blob: "AA", mimeType: "x/y" } },
          { type: "resource_link", uri: "https://example.com/doc", name: "Doc" }
        ]
      })
    ).toBe(
      "one\n\n[Content not shown: image, image/png]\n\ntwo\n\n[Content not shown: resource, x/y]\n\n[Resource: Doc https://example.com/doc]"
    );
  });

  it("falls back to structured content, then to a note", () => {
    expect(formatMcpResult({ content: [], structuredContent: { total: 2 } })).toBe(
      '{\n  "total": 2\n}'
    );
    expect(formatMcpResult({ toolResult: "legacy" })).toBe('"legacy"');
    expect(formatMcpResult({ content: [] })).toBe("The tool returned no content.");
  });

  it("truncates very long results", () => {
    const text = formatMcpResult({
      content: [{ type: "text", text: "a".repeat(MAX_RESULT_CHARS + 5) }]
    });
    expect(text).toMatch(/\[Result truncated: 5 more characters\]$/);
    expect(text.length).toBeLessThan(MAX_RESULT_CHARS + 100);
  });
});
