import { MAX_MCP_SERVERS } from "$lib/helpers/mcp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma, type FakePrisma } from "../../tests/fake-prisma";

const prisma = vi.hoisted(() => ({ current: null as unknown as FakePrisma }));
vi.mock("$lib/server/db", () => ({
  get prisma() {
    return prisma.current;
  }
}));
// Production rules: public https addresses only.
vi.mock("$app/environment", () => ({ dev: false }));

const {
  createMcpServer,
  deleteMcpServer,
  getEnabledMcpServers,
  getMcpServer,
  listMcpServers,
  McpServerError,
  updateMcpServer
} = await import("./mcp-servers-service");

const stored = () => prisma.current.$tables.mcpServer;
const input = (overrides = {}) => ({
  name: "Notes",
  url: "https://notes.example.com/mcp",
  headers: { Authorization: "Bearer secret-token" },
  ...overrides
});

beforeEach(() => {
  prisma.current = createFakePrisma({ users: [{ id: "u1", username: "alice" }] });
});

describe("mcp-servers-service", () => {
  it("stores headers encrypted and only ever lists their names", async () => {
    const created = await createMcpServer("u1", input());
    expect(created).toEqual({
      id: expect.any(String),
      name: "Notes",
      url: "https://notes.example.com/mcp",
      transport: "http",
      enabled: true,
      headerNames: ["Authorization"],
      authType: "headers"
    });

    expect(stored()[0].encryptedHeaders).toMatch(/^enc:v1:/);
    expect(JSON.stringify(stored())).not.toContain("secret-token");
    expect(JSON.stringify(await listMcpServers("u1"))).not.toContain("secret-token");

    expect(await getEnabledMcpServers("u1")).toMatchObject([
      { id: created.id, name: "Notes", headers: { Authorization: "Bearer secret-token" } }
    ]);
  });

  it("keeps servers to their owner", async () => {
    const { id } = await createMcpServer("u1", input());
    expect(await listMcpServers("u2")).toEqual([]);
    expect(await getEnabledMcpServers("u2")).toEqual([]);
    expect(await getMcpServer("u2", id)).toBeNull();
    expect(await updateMcpServer("u2", id, { enabled: false })).toBeNull();
    expect(await deleteMcpServer("u2", id)).toBe(false);
    expect(stored()).toHaveLength(1);
    expect(stored()[0].enabled).toBe(true);
  });

  it("binds the encrypted headers to the user and server", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await createMcpServer("u1", input());
    await createMcpServer("u1", input({ name: "Other", headers: null }));
    // Copy the ciphertext onto another row, as someone with database access might.
    stored()[1].encryptedHeaders = stored()[0].encryptedHeaders;

    const enabled = await getEnabledMcpServers("u1");
    expect(enabled.map((server) => server.id)).toEqual([first.id]);
    expect((await listMcpServers("u1"))[1].headerNames).toEqual([]);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  it.each([
    [{ name: "  " }, /name/],
    [{ name: "x".repeat(51) }, /at most 50/],
    [{ url: "http://notes.example.com/mcp" }, /https/],
    [{ url: "https://10.0.0.5/mcp" }, /private or local/],
    [{ url: "https://169.254.169.254/" }, /private or local/],
    [{ transport: "stdio" }, /connection type/],
    [{ headers: { Host: "internal" } }, /can't be set/],
    [{ headers: { "X-A": "line\nbreak" } }, /unsupported characters/],
    [{ headers: ["Authorization: x"] }, /name and value/]
  ])("rejects %j", async (overrides, message) => {
    await expect(createMcpServer("u1", input(overrides))).rejects.toThrow(McpServerError);
    await expect(createMcpServer("u1", input(overrides))).rejects.toThrow(message);
    expect(stored()).toHaveLength(0);
  });

  it("refuses a second server whose tools would get the same prefix", async () => {
    await createMcpServer("u1", input({ name: "My Notes" }));
    await expect(createMcpServer("u1", input({ name: "my-notes" }))).rejects.toMatchObject({
      status: 409
    });
    // Another user is free to use the name.
    await expect(createMcpServer("u2", input({ name: "My Notes" }))).resolves.toBeTruthy();
  });

  it("limits how many servers a user can connect", async () => {
    for (let i = 0; i < MAX_MCP_SERVERS; i++) {
      await createMcpServer("u1", input({ name: `Server ${i}` }));
    }
    await expect(createMcpServer("u1", input({ name: "One more" }))).rejects.toThrow(/at most/);
  });

  it("updates only the given fields and keeps saved headers unless told otherwise", async () => {
    const { id } = await createMcpServer("u1", input());

    expect(await updateMcpServer("u1", id, { enabled: false })).toMatchObject({
      enabled: false,
      headerNames: ["Authorization"]
    });
    expect(await getEnabledMcpServers("u1")).toEqual([]);

    expect(
      await updateMcpServer("u1", id, { name: "Notebook", transport: "sse", enabled: true })
    ).toMatchObject({ name: "Notebook", transport: "sse", headerNames: ["Authorization"] });
    expect((await getMcpServer("u1", id))?.headers).toEqual({
      Authorization: "Bearer secret-token"
    });

    await updateMcpServer("u1", id, { headers: { "X-Api-Key": "k2" } });
    expect((await getMcpServer("u1", id))?.headers).toEqual({ "X-Api-Key": "k2" });

    expect(await updateMcpServer("u1", id, { headers: {} })).toMatchObject({ headerNames: [] });
    expect(stored()[0].encryptedHeaders).toBeNull();
  });

  it("won't send saved headers to a different host", async () => {
    const { id } = await createMcpServer("u1", input());

    // Same host, new path: fine.
    await updateMcpServer("u1", id, { url: "https://notes.example.com/v2/mcp" });

    await expect(
      updateMcpServer("u1", id, { url: "https://attacker.example.net/mcp" })
    ).rejects.toThrow(/Enter them again/);
    expect(stored()[0].url).toBe("https://notes.example.com/v2/mcp");

    // Entering headers again, or removing them, allows the move.
    await updateMcpServer("u1", id, { url: "https://other.example.net/mcp", headers: null });
    expect(stored()[0]).toMatchObject({
      url: "https://other.example.net/mcp",
      encryptedHeaders: null
    });
  });

  it("refuses renaming a server onto another one", async () => {
    await createMcpServer("u1", input({ name: "A" }));
    const b = await createMcpServer("u1", input({ name: "B" }));
    await expect(updateMcpServer("u1", b.id, { name: "a" })).rejects.toMatchObject({ status: 409 });
    await expect(updateMcpServer("u1", b.id, { name: "B" })).resolves.toMatchObject({ name: "B" });
  });

  it("saves a pre-registered OAuth client without ever listing its secret", async () => {
    const created = await createMcpServer("u1", {
      name: "Tracker",
      url: "https://tracker.example.com/mcp",
      authType: "oauth",
      // Headers make no sense with OAuth and are dropped.
      headers: { Authorization: "Bearer ignored" },
      oauthClient: {
        clientId: " my-client ",
        clientSecret: "s3cret-value",
        issuer: "https://auth.example.com/",
        scope: "read write"
      }
    });

    expect(created).toMatchObject({
      authType: "oauth",
      headerNames: [],
      oauth: {
        connected: false,
        clientId: "my-client",
        hasClientSecret: true,
        issuer: "https://auth.example.com",
        scope: "read write"
      }
    });
    expect(JSON.stringify(created)).not.toContain("s3cret-value");
    expect(stored()[0].encryptedHeaders).toBeNull();
    expect(stored()[0].encryptedOAuth).toMatch(/^enc:v1:/);
    expect(JSON.stringify(stored())).not.toContain("s3cret-value");
    // Not usable in a chat until the user has signed in.
    expect(await getEnabledMcpServers("u1")).toEqual([]);

    // Editing other fields, or the client without a new secret, keeps the secret.
    const edited = await updateMcpServer("u1", created.id, {
      oauthClient: { clientId: "my-client", issuer: "https://auth.example.com", scope: "read" }
    });
    expect(edited?.oauth).toMatchObject({ hasClientSecret: true, scope: "read" });

    // A different client ID does not inherit the old client's secret.
    const swapped = await updateMcpServer("u1", created.id, {
      oauthClient: { clientId: "another-client" }
    });
    expect(swapped?.oauth).toEqual({
      connected: false,
      clientId: "another-client",
      hasClientSecret: false,
      issuer: undefined,
      scope: undefined
    });

    expect((await updateMcpServer("u1", created.id, { oauthClient: null }))?.oauth).toMatchObject({
      clientId: undefined,
      hasClientSecret: false
    });
  });

  it.each([
    [{ clientId: "id", clientSecret: "secret" }, /issuer URL/],
    [{ clientSecret: "secret" }, /Enter the client ID/],
    [{ clientId: "has space" }, /unsupported characters/],
    [{ clientId: "id", issuer: "http://auth.example.com" }, /Issuer URL: .*https/],
    [{ clientId: "id", issuer: "https://10.0.0.1" }, /Issuer URL: .*private or local/],
    [{ clientId: "id", scope: 'bad"scope' }, /scope contains unsupported/],
    [{ clientId: "x".repeat(600) }, /too long/],
    ["my-client", /as an object/]
  ])("rejects the OAuth client %j", async (oauthClient, message) => {
    const attempt = () =>
      createMcpServer("u1", {
        name: "Tracker",
        url: "https://tracker.example.com/mcp",
        authType: "oauth",
        oauthClient
      });
    await expect(attempt()).rejects.toThrow(McpServerError);
    await expect(attempt()).rejects.toThrow(message);
    expect(stored()).toHaveLength(0);
  });

  it("rejects an unknown authentication type", async () => {
    await expect(createMcpServer("u1", input({ authType: "basic" }))).rejects.toThrow(
      /authentication type/
    );
  });

  it("deletes a server", async () => {
    const { id } = await createMcpServer("u1", input());
    expect(await deleteMcpServer("u1", id)).toBe(true);
    expect(stored()).toHaveLength(0);
  });
});
