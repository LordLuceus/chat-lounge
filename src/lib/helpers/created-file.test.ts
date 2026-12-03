import { describe, expect, it } from "vitest";
import {
  applyFileEdits,
  collectFiles,
  createAttachedFilePart,
  decodeTextFile,
  formatAttachedFileForModel,
  getAttachedFile,
  getCreatedFile,
  getFileMediaType,
  isCreatingFile,
  isEditingFile,
  sanitizeFilename
} from "./created-file";

const part = (overrides: Record<string, unknown>) =>
  ({ type: "tool-createFile", toolCallId: "c1", ...overrides }) as never;

const editPart = (overrides: Record<string, unknown>) =>
  ({ type: "tool-editFile", toolCallId: "e1", ...overrides }) as never;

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
    const ready = { filename: "spec.md", content: "# Spec", status: "ready", edited: false };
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
    ).toEqual({ filename: "a.md", content: "# A", status: "writing", edited: false });
  });

  it("sanitises the filename", () => {
    expect(
      getCreatedFile(
        part({ state: "input-available", input: { filename: "../x.md", content: "x" } })
      )?.filename
    ).toBe("x.md");
  });

  it("returns the new version an edit produced", () => {
    expect(
      getCreatedFile(
        editPart({
          state: "output-available",
          input: { filename: "spec.md", edits: [{ oldText: "Spec", newText: "Plan" }] },
          output: { success: true, filename: "spec.md", content: "# Plan", replacements: 1 }
        })
      )
    ).toEqual({ filename: "spec.md", content: "# Plan", status: "ready", edited: true });
  });

  it("is null for an edit that is pending or failed", () => {
    expect(getCreatedFile(editPart({ state: "input-available", input: {} }))).toBeNull();
    expect(
      getCreatedFile(
        editPart({ state: "output-available", output: { success: false, message: "no" } })
      )
    ).toBeNull();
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

describe("isEditingFile", () => {
  it("is true until the edit has a result", () => {
    expect(isEditingFile(editPart({ state: "input-streaming" }))).toBe(true);
    expect(isEditingFile(editPart({ state: "input-available" }))).toBe(true);
    expect(isEditingFile(editPart({ state: "output-available" }))).toBe(false);
    expect(isEditingFile(part({ state: "input-streaming" }))).toBe(false);
  });
});

describe("applyFileEdits", () => {
  it("applies edits in order, each seeing the previous result", () => {
    expect(
      applyFileEdits("# Spec\n\nDraft", [
        { oldText: "Spec", newText: "Plan" },
        { oldText: "# Plan", newText: "# Plan v2" },
        { oldText: "\n\nDraft", newText: "" }
      ])
    ).toEqual({ success: true, content: "# Plan v2" });
  });

  it("inserts replacement text literally", () => {
    expect(applyFileEdits("cost: X", [{ oldText: "X", newText: "$& $1 $$" }])).toEqual({
      success: true,
      content: "cost: $& $1 $$"
    });
  });

  it("changes nothing when text is missing, and says which edit failed", () => {
    const result = applyFileEdits("one two", [
      { oldText: "one", newText: "1" },
      { oldText: "three", newText: "3" }
    ]);
    expect(result).toEqual({
      success: false,
      message: expect.stringMatching(/^Edit 2: oldText was not found/)
    });
  });

  it("rejects text that matches more than one place", () => {
    expect(applyFileEdits("a b a b a", [{ oldText: "a", newText: "c" }])).toEqual({
      success: false,
      message: expect.stringContaining("matches 3 places")
    });
  });

  it("rejects empty search text and edits that empty the file", () => {
    expect(applyFileEdits("abc", [{ oldText: "", newText: "x" }]).success).toBe(false);
    expect(applyFileEdits("abc", [{ oldText: "abc", newText: "" }]).success).toBe(false);
  });
});

describe("collectFiles", () => {
  it("keeps the latest complete version of each file", () => {
    const created = (filename: string, content: string) =>
      part({ state: "output-available", input: { filename, content }, output: { success: true } });
    const files = collectFiles([
      { parts: [{ type: "text", text: "hi" }] },
      { parts: [created("a.md", "A1"), created("b.md", "B1")] },
      {
        parts: [
          editPart({
            state: "output-available",
            output: { success: true, filename: "a.md", content: "A2" }
          }),
          editPart({ state: "output-available", output: { success: false, message: "no" } }),
          part({ state: "input-streaming", input: { filename: "b.md", content: "B partial" } })
        ]
      },
      {}
    ]);
    expect([...files]).toEqual([
      ["a.md", "A2"],
      ["b.md", "B1"]
    ]);
  });

  it("includes files the user attached, which replace earlier versions", () => {
    const files = collectFiles([
      {
        parts: [
          part({
            state: "output-available",
            input: { filename: "spec.md", content: "AI version" },
            output: { success: true }
          })
        ]
      },
      {
        parts: [
          createAttachedFilePart("spec.md", "My version"),
          createAttachedFilePart("data.csv", "a,b")
        ] as never
      }
    ]);
    expect([...files]).toEqual([
      ["spec.md", "My version"],
      ["data.csv", "a,b"]
    ]);
  });
});

describe("text attachments", () => {
  it("decodes UTF-8 text and turns binary files away", () => {
    const bytes = (...values: number[]) => new Uint8Array(values);
    expect(decodeTextFile(new TextEncoder().encode("héllo\n"))).toBe("héllo\n");
    // A leading byte order mark is dropped.
    expect(decodeTextFile(bytes(0xef, 0xbb, 0xbf, 0x68, 0x69))).toBe("hi");
    // PNG signature: not valid UTF-8.
    expect(decodeTextFile(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBeNull();
    // Valid UTF-8, but NUL bytes mean binary.
    expect(decodeTextFile(bytes(0x61, 0x00, 0x62))).toBeNull();
  });

  it("round-trips a part and sanitises its filename", () => {
    const attached = createAttachedFilePart("../my notes.md", "# Notes");
    expect(attached).toEqual({
      type: "data-attachment",
      data: { filename: "my notes.md", content: "# Notes" }
    });
    expect(getAttachedFile(attached)).toEqual({
      filename: "my notes.md",
      content: "# Notes",
      status: "ready",
      edited: false
    });
  });

  it("ignores other parts and malformed attachments", () => {
    expect(getAttachedFile({ type: "text" })).toBeNull();
    expect(getAttachedFile({ type: "data-attachment" })).toBeNull();
    expect(
      getAttachedFile({ type: "data-attachment", data: { filename: "a.md", content: 5 } } as never)
    ).toBeNull();
  });

  it("labels the file for the model", () => {
    expect(formatAttachedFileForModel({ filename: "a.md", content: "# A" })).toBe(
      '<attached_file name="a.md">\n# A\n</attached_file>'
    );
  });
});
