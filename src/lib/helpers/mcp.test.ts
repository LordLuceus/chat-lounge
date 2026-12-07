import { describe, expect, it } from "vitest";
import { MAX_MCP_HEADERS, mcpToolPrefix, parseHeaderLines } from "./mcp";

describe("parseHeaderLines", () => {
  it("reads one header per line and ignores blank lines", () => {
    expect(parseHeaderLines("Authorization: Bearer abc:123\n\n  X-Api-Key:  k1  \r\n")).toEqual({
      ok: true,
      headers: { Authorization: "Bearer abc:123", "X-Api-Key": "k1" }
    });
    expect(parseHeaderLines("  \n")).toEqual({ ok: true, headers: {} });
  });

  it.each([
    ["Bearer abc", /Name: value/],
    [": value", /Name: value/],
    ["Bad Name: x", /not a valid header name/],
    ["Authorization:", /no value/],
    ["Host: internal", /can't be set/],
    ["content-length: 3", /can't be set/],
    ["X-A: café", /unsupported characters/],
    ["X-A: 1\nx-a: 2", /listed twice/],
    [`X-A: ${"v".repeat(3000)}`, /too long/]
  ])("rejects %j", (text, message) => {
    const result = parseHeaderLines(text);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(message);
  });

  it("limits how many headers can be set", () => {
    const lines = Array.from({ length: MAX_MCP_HEADERS + 1 }, (_, i) => `X-H${i}: v`).join("\n");
    expect(parseHeaderLines(lines)).toMatchObject({ ok: false });
  });
});

describe("mcpToolPrefix", () => {
  it("makes a tool-name prefix from the server's name", () => {
    expect(mcpToolPrefix("My GitHub")).toBe("my_github");
    expect(mcpToolPrefix("  Notes & Docs!  ")).toBe("notes_docs");
    expect(mcpToolPrefix("日本語")).toBe("mcp");
    expect(mcpToolPrefix("a".repeat(23) + " b c")).toBe("a".repeat(23));
  });
});
