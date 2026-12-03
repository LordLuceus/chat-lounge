import { beforeEach, describe, expect, it, vi } from "vitest";

const exa = vi.hoisted(() => ({
  searchAndContents: vi.fn(),
  getContents: vi.fn()
}));
vi.mock("exa-js", () => ({
  default: class {
    searchAndContents = exa.searchAndContents;
    getContents = exa.getContents;
  }
}));
vi.mock("$lib/server/r2-storage", () => ({ uploadGeneratedImageToR2: vi.fn() }));

const { env } = await import("$env/dynamic/private");
const { createTools } = await import("./index");
const { createFileTools } = await import("./create-file");
const { currentTime } = await import("./current-time");
const { webSearch } = await import("./web-search");
const { fetchWebpage } = await import("./fetch-webpage");

const callOptions = { toolCallId: "call", messages: [] };

/** Runs a tool and returns its (non-streaming) output. */
async function run<T>(
  tool: { execute?: (input: never, options: typeof callOptions) => unknown },
  input: unknown
): Promise<T> {
  return (await tool.execute!(input as never, callOptions)) as T;
}

type TimeOutput = { timezone: string; time: string; date: string; timestamp: string };

beforeEach(() => {
  env.EXA_API_KEY = "exa-key";
  exa.searchAndContents.mockReset();
  exa.getContents.mockReset();
});

describe("createTools", () => {
  it("offers the image tool only when an image model is available", () => {
    expect(Object.keys(createTools()).sort()).toEqual([
      "createFile",
      "currentTime",
      "editFile",
      "fetchWebpage",
      "webSearch"
    ]);
    const withImage = createTools({
      imageGeneration: {
        userId: "u1",
        apiKey: "k",
        model: { provider: "openai", id: "gpt-image-2", name: "GPT Image 2" } as never
      }
    });
    expect(Object.keys(withImage)).toContain("generateImage");
    expect(withImage.generateImage?.description).toContain("GPT Image 2");
  });
});

describe("createFile", () => {
  const { createFile } = createFileTools();

  it("confirms the file with a safe name and its size in bytes", async () => {
    expect(await run(createFile, { filename: "docs/spéc.md", content: "héllo" })).toEqual({
      success: true,
      filename: "spéc.md",
      size: 6
    });
  });

  it("requires a filename and content", () => {
    const schema = createFile.inputSchema as unknown as {
      safeParse(value: unknown): { success: boolean };
    };
    expect(schema.safeParse({ filename: "a.md", content: "" }).success).toBe(false);
    expect(schema.safeParse({ filename: "", content: "x" }).success).toBe(false);
    expect(schema.safeParse({ filename: "a.md", content: "x" }).success).toBe(true);
  });
});

describe("editFile", () => {
  const edit = (oldText: string, newText: string) => ({ oldText, newText });

  it("edits a file from the conversation and returns the new version", async () => {
    const files = new Map([["spec.md", "# Spec\n\nDraft"]]);
    const { editFile } = createFileTools(files);

    expect(
      await run(editFile, {
        filename: "spec.md",
        edits: [edit("Spec", "Plan"), edit("Draft", "Final")]
      })
    ).toEqual({ success: true, filename: "spec.md", content: "# Plan\n\nFinal", replacements: 2 });
    expect(files.get("spec.md")).toBe("# Plan\n\nFinal");
  });

  it("builds on files created and edited earlier in the same response", async () => {
    const { createFile, editFile } = createFileTools();
    await run(createFile, { filename: "a.md", content: "one" });
    await run(editFile, { filename: "a.md", edits: [edit("one", "two")] });
    expect(await run(editFile, { filename: "a.md", edits: [edit("two", "three")] })).toMatchObject({
      success: true,
      content: "three"
    });

    // Creating the file again replaces what edits apply to.
    await run(createFile, { filename: "a.md", content: "fresh" });
    expect(await run(editFile, { filename: "a.md", edits: [edit("fresh", "new")] })).toMatchObject({
      content: "new"
    });
  });

  it("explains unknown files and failed edits without changing anything", async () => {
    const files = new Map([["spec.md", "# Spec"]]);
    const { editFile } = createFileTools(files);

    expect(await run(editFile, { filename: "other.md", edits: [edit("a", "b")] })).toEqual({
      success: false,
      message: 'There is no file named "other.md" in this conversation. The files are: spec.md.'
    });
    expect(
      await run(createFileTools().editFile, { filename: "x.md", edits: [edit("a", "b")] })
    ).toMatchObject({ success: false, message: expect.stringContaining("createFile first") });

    expect(
      await run(editFile, { filename: "spec.md", edits: [edit("Spec", "Plan"), edit("nope", "x")] })
    ).toMatchObject({ success: false, message: expect.stringContaining("Edit 2") });
    expect(files.get("spec.md")).toBe("# Spec");
  });

  it("tells the model the edit was applied without repeating the file", async () => {
    const { editFile } = createFileTools();
    const toModelOutput = editFile.toModelOutput as (options: {
      toolCallId: string;
      input: unknown;
      output: unknown;
    }) => unknown;

    expect(
      await toModelOutput({
        toolCallId: "c",
        input: {},
        output: { success: true, filename: "a.md", content: "héllo", replacements: 1 }
      })
    ).toEqual({
      type: "json",
      value: { success: true, filename: "a.md", replacements: 1, size: 6 }
    });

    const failure = { success: false, message: "oldText was not found" };
    expect(await toModelOutput({ toolCallId: "c", input: {}, output: failure })).toEqual({
      type: "json",
      value: failure
    });
  });
});

describe("currentTime", () => {
  it("reports the time in UTC by default and in a given zone", async () => {
    const utc = await run<TimeOutput>(currentTime, {});
    expect(utc).toMatchObject({ timezone: "UTC" });
    expect(utc.time).toMatch(/UTC$/);
    expect(new Date(utc.timestamp).toString()).not.toBe("Invalid Date");

    const tokyo = await run<TimeOutput>(currentTime, { timezone: "Asia/Tokyo" });
    expect(tokyo.timezone).toBe("Asia/Tokyo");
    expect(tokyo.time).toMatch(/[AP]M$/);
  });

  it("rejects unknown time zones", async () => {
    await expect(run(currentTime, { timezone: "Mars/Olympus" })).rejects.toThrow(
      /Invalid timezone/
    );
  });
});

describe("webSearch", () => {
  it("returns trimmed results from Exa", async () => {
    exa.searchAndContents.mockResolvedValueOnce({
      results: [
        {
          title: "T",
          url: "https://a",
          summary: "S",
          highlights: ["h"],
          publishedDate: "2026-01-01",
          text: "ignored"
        }
      ]
    });
    const result = await run(webSearch, { query: "news" });
    expect(result).toEqual({
      success: true,
      results: [
        {
          title: "T",
          url: "https://a",
          summary: "S",
          highlights: ["h"],
          publishedDate: "2026-01-01"
        }
      ]
    });
    expect(exa.searchAndContents).toHaveBeenCalledWith(
      "news",
      expect.objectContaining({ numResults: 5 })
    );
  });

  it("explains missing configuration, empty results and failures", async () => {
    env.EXA_API_KEY = "";
    expect(await run(webSearch, { query: "x" })).toMatchObject({
      success: false,
      message: expect.stringContaining("EXA_API_KEY")
    });

    env.EXA_API_KEY = "k";
    exa.searchAndContents.mockResolvedValueOnce({ results: [] });
    expect(await run(webSearch, { query: "x" })).toMatchObject({
      success: false,
      message: expect.stringContaining("No results")
    });

    exa.searchAndContents.mockRejectedValueOnce(new Error("quota"));
    expect(await run(webSearch, { query: "x" })).toEqual({
      success: false,
      message: "Search failed: quota"
    });
  });
});

describe("fetchWebpage", () => {
  it("returns the page content from Exa", async () => {
    exa.getContents.mockResolvedValueOnce({
      results: [{ title: "Page", url: "https://p", summary: "sum", text: "body", author: "me" }]
    });
    expect(await run(fetchWebpage, { url: "https://p" })).toMatchObject({
      success: true,
      title: "Page",
      content: "body",
      author: "me"
    });
    expect(exa.getContents).toHaveBeenCalledWith(["https://p"], { text: true, summary: true });
  });

  it("reports failures without throwing", async () => {
    exa.getContents.mockResolvedValueOnce({ results: [] });
    expect(await run(fetchWebpage, { url: "https://p" })).toMatchObject({ success: false });
    exa.getContents.mockRejectedValueOnce(new Error("blocked"));
    expect(await run(fetchWebpage, { url: "https://p" })).toEqual({
      success: false,
      message: "Fetch failed: blocked"
    });
  });

  it("only accepts URLs", () => {
    const schema = fetchWebpage.inputSchema as unknown as {
      safeParse(value: unknown): { success: boolean };
    };
    expect(schema.safeParse({ url: "not a url" }).success).toBe(false);
    expect(schema.safeParse({ url: "https://ok" }).success).toBe(true);
  });
});
