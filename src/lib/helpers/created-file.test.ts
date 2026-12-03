import { describe, expect, it } from "vitest";
import { getCreatedFile, getFileMediaType, isCreatingFile, sanitizeFilename } from "./created-file";

const part = (overrides: Record<string, unknown>) =>
  ({ type: "tool-createFile", toolCallId: "c1", ...overrides }) as never;

describe("sanitizeFilename", () => {
  it("keeps ordinary names", () => {
    expect(sanitizeFilename("project-spec.md")).toBe("project-spec.md");
    expect(sanitizeFilename("Q3 report (final).csv")).toBe("Q3 report (final).csv");
  });

  it("drops directories and unsafe characters", () => {
    expect(sanitizeFilename("../../etc/passwd.txt")).toBe("passwd.txt");
    expect(sanitizeFilename("C:\\docs\\notes.md")).toBe("notes.md");
    expect(sanitizeFilename('a<b>:"c"|d?.md')).toBe("a_b___c__d_.md");
  });

  it("adds an extension when there is none", () => {
    expect(sanitizeFilename("README")).toBe("README.txt");
    expect(sanitizeFilename(".gitignore")).toBe("gitignore.txt");
  });

  it("falls back to a default for empty or invalid names", () => {
    expect(sanitizeFilename("")).toBe("file.txt");
    expect(sanitizeFilename("  ..  ")).toBe("file.txt");
    expect(sanitizeFilename(undefined)).toBe("file.txt");
  });

  it("truncates long names but keeps the extension", () => {
    const name = sanitizeFilename("x".repeat(200) + ".md");
    expect(name).toHaveLength(100);
    expect(name.endsWith(".md")).toBe(true);
  });
});

describe("getFileMediaType", () => {
  it("maps known extensions and defaults to plain text", () => {
    expect(getFileMediaType("spec.md")).toBe("text/markdown");
    expect(getFileMediaType("DATA.CSV")).toBe("text/csv");
    expect(getFileMediaType("config.json")).toBe("application/json");
    expect(getFileMediaType("main.py")).toBe("text/plain");
  });
});

describe("getCreatedFile", () => {
  it("returns the file once the call is complete", () => {
    const input = { filename: "spec.md", content: "# Spec" };
    const ready = { filename: "spec.md", content: "# Spec", status: "ready" };
    expect(getCreatedFile(part({ state: "input-available", input }))).toEqual(ready);
    expect(
      getCreatedFile(
        part({ state: "output-available", input, output: { success: true, filename: "spec.md" } })
      )
    ).toEqual(ready);
  });

  it("returns the partial file while it streams in", () => {
    expect(
      getCreatedFile(
        part({ state: "input-streaming", input: { filename: "a.md", content: "# A" } })
      )
    ).toEqual({ filename: "a.md", content: "# A", status: "writing" });
  });

  it("sanitises the filename", () => {
    expect(
      getCreatedFile(
        part({ state: "input-available", input: { filename: "../x.md", content: "x" } })
      )?.filename
    ).toBe("x.md");
  });

  it("is null without content, on failure, or for other parts", () => {
    expect(getCreatedFile(part({ state: "input-streaming" }))).toBeNull();
    expect(getCreatedFile(part({ state: "input-streaming", input: { filename: "a" } }))).toBeNull();
    expect(
      getCreatedFile(part({ state: "output-error", input: { filename: "a.md", content: "x" } }))
    ).toBeNull();
    expect(getCreatedFile({ type: "text", text: "hi" })).toBeNull();
  });
});

describe("isCreatingFile", () => {
  it("is true only before any content has arrived", () => {
    expect(isCreatingFile(part({ state: "input-streaming" }))).toBe(true);
    expect(isCreatingFile(part({ state: "input-streaming", input: { filename: "a.md" } }))).toBe(
      true
    );
    expect(
      isCreatingFile(part({ state: "input-streaming", input: { filename: "a.md", content: "x" } }))
    ).toBe(false);
    expect(isCreatingFile(part({ state: "output-error" }))).toBe(false);
    expect(isCreatingFile({ type: "text", text: "" })).toBe(false);
  });
});
