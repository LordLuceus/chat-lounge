import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  createMcpFetch,
  isPublicAddress,
  McpUrlError,
  publicLookup,
  validateMcpUrl
} from "./url-guard";

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "255.255.255.255",
    "224.0.0.1",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a00:1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "not-an-address"
  ])("treats %s as not public", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "treats %s as public",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    }
  );
});

describe("validateMcpUrl", () => {
  it("accepts and normalises a public https URL", () => {
    expect(validateMcpUrl("  https://mcp.example.com/mcp?x=1#frag ", false)).toBe(
      "https://mcp.example.com/mcp?x=1"
    );
  });

  it.each([
    ["", /Enter the server's URL/],
    ["mcp.example.com", /doesn't look like a URL/],
    ["http://mcp.example.com/mcp", /https/],
    ["file:///etc/passwd", /https/],
    ["https://user:pass@mcp.example.com", /credentials/],
    ["https://127.0.0.1/mcp", /private or local/],
    ["https://2130706433/mcp", /private or local/],
    ["https://[::1]/mcp", /private or local/],
    ["https://[::ffff:10.0.0.1]/mcp", /private or local/],
    ["https://169.254.169.254/latest/meta-data", /private or local/],
    [`https://mcp.example.com/${"a".repeat(2100)}`, /too long/]
  ])("rejects %j", (url, message) => {
    expect(() => validateMcpUrl(url, false)).toThrow(McpUrlError);
    expect(() => validateMcpUrl(url, false)).toThrow(message);
  });

  it("allows http and local addresses when private hosts are allowed", () => {
    expect(validateMcpUrl("http://localhost:3000/mcp", true)).toBe("http://localhost:3000/mcp");
    expect(validateMcpUrl("http://192.168.1.5/mcp", true)).toBe("http://192.168.1.5/mcp");
    expect(() => validateMcpUrl("ftp://localhost/mcp", true)).toThrow(/https/);
  });
});

describe("publicLookup", () => {
  const resolve = (hostname: string, all: boolean) =>
    new Promise((done, fail) =>
      publicLookup(hostname, { all }, (err, address) => (err ? fail(err) : done(address)))
    );

  it("refuses a name that resolves to a local address", async () => {
    await expect(resolve("localhost", true)).rejects.toThrow(/private or local/);
    await expect(resolve("localhost", false)).rejects.toThrow(McpUrlError);
  });
});

describe("createMcpFetch", () => {
  it("refuses local addresses and plain http unless private hosts are allowed", async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end("ok");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;

    try {
      const guarded = createMcpFetch(false);
      await expect(guarded(`http://127.0.0.1:${port}/`)).rejects.toThrow(/private or local/);
      await expect(guarded(`https://127.0.0.1:${port}/`)).rejects.toThrow(/private or local/);
      await expect(guarded(`http://example.com/`)).rejects.toThrow(/https/);
      // A name is checked when it is resolved, at connection time.
      await expect(guarded(`https://localhost:${port}/`)).rejects.toMatchObject({
        cause: expect.objectContaining({ message: expect.stringMatching(/private or local/) })
      });
      expect(hits).toBe(0);

      const open = createMcpFetch(true);
      const response = await open(`http://127.0.0.1:${port}/`, {
        headers: new Headers({ a: "b" })
      });
      expect(await response.text()).toBe("ok");
      expect(hits).toBe(1);
    } finally {
      server.close();
    }
  });

  it("does not follow redirects", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(302, { location: "http://169.254.169.254/" }).end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(createMcpFetch(true)(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    } finally {
      server.close();
    }
  });
});
