import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import MessageContent from "./MessageContent.svelte";

describe("MessageContent", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders markdown text", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [{ type: "text", text: "Some **bold** text\n\n- item" }]
      }
    });
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByRole("listitem")).toHaveTextContent("item");
    expect(screen.getByLabelText("assistant message")).toBeInTheDocument();
  });

  it("renders LaTeX with KaTeX", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "text",
            text: "Euler: \\(e^{i\\pi} + 1 = 0\\)\n\n\\[\n\\int_0^1 x\\,dx\n\\]\n\nCosts $5 and $10."
          }
        ]
      }
    });
    const math = document.querySelectorAll(".katex");
    expect(math).toHaveLength(2);
    expect(math[0].querySelector("annotation")).toHaveTextContent("e^{i\\pi} + 1 = 0");
    expect(document.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(screen.getByText("Costs $5 and $10.")).toBeInTheDocument();
    expect(document.querySelector("pre")).toBeNull();
  });

  it("renders inline $$ as display maths and leaves code alone", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [{ type: "text", text: "So $$a = b$$ here, and `$x$` in code:\n\n```\n$y$\n```" }]
      }
    });
    expect(document.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(document.querySelectorAll(".katex")).toHaveLength(1);
    expect(screen.getByText("$x$").tagName).toBe("CODE");
    expect(document.querySelector("pre code")).toHaveTextContent("$y$");
  });

  it("shows images with direct URLs and video attachments", () => {
    render(MessageContent, {
      message: {
        role: "user",
        parts: [
          {
            type: "file",
            url: "https://signed/cat.png",
            mediaType: "image/png",
            filename: "cat.png"
          },
          {
            type: "file",
            url: "https://signed/clip.mp4",
            mediaType: "video/mp4",
            filename: "clip.mp4"
          }
        ]
      },
      user: { username: "tester" }
    });
    expect(screen.getByAltText("cat.png")).toHaveAttribute("src", "https://signed/cat.png");
    expect(screen.getByText("Video attachment: clip.mp4")).toBeInTheDocument();
  });

  it("fetches presigned URLs for stored files and generated images", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const { key } = JSON.parse(String(init?.body));
      return Response.json({ url: `https://signed/${key}` });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "file",
            key: "u/stored.png",
            mediaType: "image/png",
            filename: "stored.png"
          } as never,
          {
            type: "tool-generateImage",
            toolCallId: "c1",
            state: "output-available",
            input: { prompt: "a lighthouse" },
            output: { success: true, key: "u/gen.png", mediaType: "image/png", filename: "gen.png" }
          } as never
        ]
      }
    });

    await waitFor(() =>
      expect(screen.getByAltText("stored.png")).toHaveAttribute(
        "src",
        "https://signed/u/stored.png"
      )
    );
    expect(screen.getByAltText("Generated image: a lighthouse")).toHaveAttribute(
      "src",
      "https://signed/u/gen.png"
    );
    expect(screen.getByRole("button", { name: /Download image/ })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shows created files with a preview and a working download", async () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:spec");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    let downloaded: { name: string; href: string } | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      downloaded = { name: this.download, href: this.href };
    });

    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "tool-createFile",
            toolCallId: "c1",
            state: "output-available",
            input: { filename: "spec.md", content: "# Spec" },
            output: { success: true, filename: "spec.md", size: 6 }
          } as never
        ]
      }
    });

    expect(screen.getByRole("group", { name: "File: spec.md" })).toHaveTextContent("6 B");
    expect(screen.getByText("# Spec").tagName).toBe("PRE");

    screen.getByRole("button", { name: "Download spec.md" }).click();
    expect(downloaded).toEqual({ name: "spec.md", href: "blob:spec" });
    const blob = createObjectURL.mock.calls[0][0];
    expect(blob.type).toBe("text/markdown;charset=utf-8");
    expect(await blob.text()).toBe("# Spec");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:spec");
    click.mockRestore();
  });

  it("shows a file as it is written, without a download until it is complete", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "tool-createFile",
            toolCallId: "c1",
            state: "input-streaming",
            input: { filename: "notes.md", content: "# No" }
          } as never,
          { type: "tool-createFile", toolCallId: "c2", state: "input-streaming" } as never
        ]
      }
    });

    expect(screen.getByRole("group", { name: "File: notes.md" })).toHaveTextContent("Writing…");
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
    expect(screen.getByText("Creating file…")).toBeInTheDocument();
  });

  it("shows the updated file after an edit, and the tool call when an edit fails", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "tool-editFile",
            toolCallId: "e1",
            state: "output-available",
            input: { filename: "spec.md", edits: [{ oldText: "Spec", newText: "Plan" }] },
            output: { success: true, filename: "spec.md", content: "# Plan", replacements: 1 }
          } as never,
          {
            type: "tool-editFile",
            toolCallId: "e2",
            state: "output-available",
            input: { filename: "spec.md", edits: [{ oldText: "nope", newText: "x" }] },
            output: { success: false, message: "oldText was not found" }
          } as never,
          { type: "tool-editFile", toolCallId: "e3", state: "input-streaming" } as never
        ]
      }
    });

    expect(screen.getByRole("group", { name: "File: spec.md" })).toHaveTextContent("6 B, updated");
    expect(screen.getByText("# Plan").tagName).toBe("PRE");
    expect(screen.getAllByRole("button", { name: "Download spec.md" })).toHaveLength(1);
    expect(screen.getByText("editFile")).toBeInTheDocument();
    expect(screen.getByText("Editing file…")).toBeInTheDocument();
  });

  it("shows text files the user attached", () => {
    render(MessageContent, {
      message: {
        role: "user",
        parts: [
          { type: "data-attachment", data: { filename: "notes.md", content: "# Notes" } } as never,
          { type: "text", text: "Tidy this up" }
        ]
      }
    });

    expect(screen.getByRole("group", { name: "File: notes.md" })).toHaveTextContent("7 B");
    expect(screen.getByText("# Notes").tagName).toBe("PRE");
    expect(screen.getByRole("button", { name: "Download notes.md" })).toBeInTheDocument();
    expect(screen.getByText("Tidy this up")).toBeInTheDocument();
  });

  it("embeds YouTube video inputs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ title: "Rocket launch" }))
    );
    render(MessageContent, {
      message: {
        role: "user",
        parts: [
          { type: "file", url: "https://www.youtube.com/watch?v=abc123", mediaType: "video/mp4" }
        ]
      }
    });
    const frame = document.querySelector("iframe")!;
    expect(frame).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/abc123");
    await waitFor(() => expect(frame).toHaveAttribute("title", "Rocket launch"));
    expect(
      screen.getByRole("link", { name: "https://www.youtube.com/watch?v=abc123" })
    ).toBeInTheDocument();
  });

  it("renders chess tool output as a board and shows progress while it runs", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "tool-makeMoves",
            toolCallId: "c1",
            state: "output-available",
            input: { moves: ["e4"] },
            output: {
              success: true,
              startFen: "",
              fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
              sideToMove: "black",
              moves: [{ ply: 1, moveNumber: 1, side: "white", san: "e4", uci: "e2e4", fen: "" }],
              board: [],
              legalMoves: [],
              status: {
                check: false,
                checkmate: false,
                stalemate: false,
                draw: false,
                gameOver: false
              },
              pgn: "1. e4",
              analysisUrl: "https://lichess.org/analysis/z"
            }
          } as never,
          {
            type: "tool-analyzePosition",
            toolCallId: "c2",
            state: "input-available",
            input: {}
          } as never
        ]
      }
    });
    expect(screen.getByRole("img", { name: /^Black to move/ })).toBeInTheDocument();
    expect(screen.getByText("1. e4")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Analysing position…");
    // The raw tool call stays available for anyone who wants the details.
    expect(screen.getAllByText("makeMoves")).not.toHaveLength(0);
  });

  it("shows reasoning in a collapsible section", () => {
    render(MessageContent, {
      message: { role: "assistant", parts: [{ type: "reasoning", text: "Let me think" }] }
    });
    expect(screen.getByText("Reasoning").tagName).toBe("SUMMARY");
    expect(screen.getByText("Let me think")).toBeInTheDocument();
  });

  it("shows calls to the user's MCP tools with their input, output and errors", () => {
    render(MessageContent, {
      message: {
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolName: "my_notes_search",
            toolCallId: "m1",
            state: "output-available",
            input: { query: "tea" },
            output: "Results for tea"
          },
          {
            type: "dynamic-tool",
            toolName: "my_notes_delete",
            toolCallId: "m2",
            state: "output-error",
            input: { id: 7 },
            errorText: "No such note"
          }
        ]
      }
    });
    expect(screen.getByText("my_notes_search")).toBeInTheDocument();
    expect(screen.getByText("Results for tea")).toBeInTheDocument();
    expect(screen.getByText("my_notes_delete")).toBeInTheDocument();
    expect(screen.getByText("No such note")).toBeInTheDocument();
  });
});
