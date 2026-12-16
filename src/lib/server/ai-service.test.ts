import type { AgentWithUsage } from "$lib/server/agents-service";
import type { DBMessage } from "$lib/types/db";
import type { Model } from "@prisma/client";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  streamText: vi.fn(),
  generateText: vi.fn(),
  isWithinTokenLimit: vi.fn(() => true),
  getUser: vi.fn(),
  getAgentByName: vi.fn(async () => null),
  addConversationMessage: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  getConversationMessage: vi.fn(),
  getLastSummary: vi.fn(async (): Promise<unknown> => null),
  nameConversation: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  isChessEngineAvailable: vi.fn(() => false),
  createMcpSession: vi.fn()
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    streamText: mocks.streamText,
    generateText: mocks.generateText,
    convertToModelMessages: vi.fn(async (messages: UIMessage[]) => messages)
  };
});
vi.mock("gpt-tokenizer/model/gpt-4", () => ({ isWithinTokenLimit: mocks.isWithinTokenLimit }));
vi.mock("$lib/server/users-service", () => ({ getUser: mocks.getUser }));
vi.mock("$lib/server/agents-service", () => ({ getAgentByName: mocks.getAgentByName }));
vi.mock("$lib/server/conversations-service", () => ({
  addConversationMessage: mocks.addConversationMessage,
  getConversationMessage: mocks.getConversationMessage,
  getLastSummary: mocks.getLastSummary,
  nameConversation: mocks.nameConversation
}));
vi.mock("$lib/server/r2-storage", () => ({ uploadGeneratedImageToR2: vi.fn() }));
vi.mock("$lib/server/chess/engine-pool", () => ({
  isChessEngineAvailable: mocks.isChessEngineAvailable,
  getEnginePool: vi.fn(() => null)
}));

vi.mock("$lib/server/mcp/mcp-tools", () => ({ createMcpSession: mocks.createMcpSession }));

const { default: AIService } = await import("./ai-service");

const MODEL = {
  id: "claude-test",
  name: "Claude Test",
  provider: "anthropic",
  tokenLimit: 1000,
  reasoningType: "hybrid",
  supportsTools: true,
  supportsImages: true,
  supportsVideo: false,
  deprecated: false,
  adaptiveThinking: true,
  reviewStatus: "approved",
  releaseDate: null,
  createdAt: new Date(),
  updatedAt: new Date()
} as Model;

const user = (id: string, role: "user" | "assistant", text: string): UIMessage => ({
  id,
  role,
  parts: [{ type: "text", text }]
});

/** What streamText was last called with, and the response hook the service installed. */
function lastCall() {
  const options = mocks.streamText.mock.calls.at(-1)![0];
  const response = mocks.streamText.mock.results.at(-1)!.value;
  const finish = response.toUIMessageStreamResponse.mock.calls.at(-1)![0];
  return { options, finish };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isWithinTokenLimit.mockReturnValue(true);
  mocks.getLastSummary.mockResolvedValue(null);
  mocks.isChessEngineAvailable.mockReturnValue(false);
  mocks.getUser.mockResolvedValue({
    id: "user_1",
    username: "alice",
    useBaseInstructions: true,
    customBaseInstructions: null
  });
  mocks.streamText.mockImplementation(() => ({
    toUIMessageStreamResponse: vi.fn(() => new Response("stream"))
  }));
});

describe("AIService.run", () => {
  it("streams with the base instructions, tool guidelines and metadata as the system prompt", async () => {
    const service = new AIService("anthropic" as never, "key");
    const response = await service.run([user("u1", "user", "Hi")], MODEL, "user_1");

    expect(await response.text()).toBe("stream");
    const { options } = lastCall();
    expect(options.system).toContain("<tool_use_guidelines>");
    expect(options.system).toContain("User: alice");
    expect(options.system).toMatch(/Current Date: \d{4}-\d{2}-\d{2}/);
    expect(options.system).not.toContain("<special_instructions>");
    expect(Object.keys(options.tools).sort()).toEqual([
      "createFile",
      "currentTime",
      "editFile",
      "fetchWebpage",
      "webSearch"
    ]);
    expect(options.messages).toEqual([user("u1", "user", "Hi")]);
    expect(options.temperature).toBeUndefined();
  });

  it("adds the tools of the user's MCP servers and closes the session when the stream ends", async () => {
    const servers = [{ id: "s1", name: "My Notes" }] as never;
    const close = vi.fn(async () => {});
    mocks.createMcpSession.mockResolvedValue({
      tools: { my_notes_search: { type: "dynamic" }, currentTime: { type: "dynamic" } },
      servers: [{ name: "My Notes", prefix: "my_notes" }],
      close
    });

    const run = (model: Model) =>
      new AIService("anthropic" as never, "key").run(
        [user("u1", "user", "Hi")],
        model,
        "user_1",
        ...(Array(7).fill(undefined) as []),
        servers
      );
    await run(MODEL);

    expect(mocks.createMcpSession).toHaveBeenCalledWith(servers, {
      reservedNames: expect.arrayContaining(["currentTime", "webSearch"])
    });
    const { options } = lastCall();
    expect(Object.keys(options.tools)).toContain("my_notes_search");
    // A built-in tool is never replaced by a server's.
    expect(options.tools.currentTime).not.toEqual({ type: "dynamic" });
    expect(options.system).toContain("## Connected Tool Servers");
    expect(options.system).toContain("- My Notes: tools named `my_notes_...`");
    expect(options.system).not.toContain("{{servers}}");
    expect(options.system.indexOf("Connected Tool Servers")).toBeLessThan(
      options.system.indexOf("</tool_use_guidelines>")
    );

    expect(close).not.toHaveBeenCalled();
    for (const hook of ["onFinish", "onAbort"]) expect(options[hook]).toBe(close);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await options.onError({ error: new Error("provider failed") });
    expect(close).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();

    // Nothing is connected for a model that can't call tools.
    mocks.createMcpSession.mockClear();
    await run({ ...MODEL, supportsTools: false });
    expect(mocks.createMcpSession).not.toHaveBeenCalled();
    expect(lastCall().options.system).not.toContain("Connected Tool Servers");
  });

  it("closes the MCP session when the request can't be started", async () => {
    const close = vi.fn(async () => {});
    mocks.createMcpSession.mockResolvedValue({ tools: {}, servers: [], close });
    mocks.streamText.mockImplementationOnce(() => {
      throw new Error("bad request");
    });

    await expect(
      new AIService("anthropic" as never, "key").run(
        [user("u1", "user", "Hi")],
        MODEL,
        "user_1",
        ...(Array(7).fill(undefined) as []),
        [{ id: "s1" }] as never
      )
    ).rejects.toThrow("bad request");
    expect(close).toHaveBeenCalledOnce();
  });

  it("wraps agent instructions and omits tools for models without tool support", async () => {
    const agent = {
      id: "a1",
      name: "Helper",
      type: "default",
      instructions: "Always rhyme."
    } as AgentWithUsage;
    await new AIService("anthropic" as never, "key").run(
      [user("u1", "user", "Hi")],
      { ...MODEL, supportsTools: false },
      "user_1",
      agent
    );
    const { options } = lastCall();
    expect(options.system).toContain(
      "<special_instructions>\n\nAlways rhyme.\n\n</special_instructions>"
    );
    expect(options.tools).toBeUndefined();
    expect(options.stopWhen).toBeUndefined();
  });

  it("builds a character prompt with the agent's verbosity and the user's name", async () => {
    const agent = {
      id: "a1",
      name: "Captain",
      type: "character",
      verbosity: "concise",
      instructions: "A sea captain."
    } as AgentWithUsage;
    await new AIService("anthropic" as never, "key").run(
      [user("u1", "user", "Hi")],
      MODEL,
      "user_1",
      agent
    );
    const { options } = lastCall();
    expect(options.system).toContain("A sea captain.");
    expect(options.system).toContain("Captain");
    expect(options.system).toContain("Alice");
    expect(options.system).toContain("Keep responses concise");
    expect(options.system).toContain("allow Alice to respond to Captain's actions");
    expect(options.system).not.toContain("{{char}}");
    expect(options.system).not.toContain("{{user}}");
  });

  it("uses the user's own base instructions when set, or none when disabled", async () => {
    mocks.getUser.mockResolvedValue({
      id: "user_1",
      username: "alice",
      useBaseInstructions: true,
      customBaseInstructions: "Talk like a pirate."
    });
    await new AIService("openai" as never, "key").run([user("u1", "user", "Hi")], MODEL, "user_1");
    expect(lastCall().options.system.startsWith("Talk like a pirate.")).toBe(true);

    mocks.getUser.mockResolvedValue({
      id: "user_1",
      username: "alice",
      useBaseInstructions: false
    });
    await new AIService("openai" as never, "key").run([user("u1", "user", "Hi")], MODEL, "user_1");
    expect(lastCall().options.system.startsWith("<tool_use_guidelines>")).toBe(true);
  });

  it("lets the model edit files from earlier in the conversation", async () => {
    const created = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-createFile",
          toolCallId: "c1",
          state: "output-available",
          input: { filename: "spec.md", content: "# Spec" },
          output: { success: true, filename: "spec.md", size: 6 }
        }
      ]
    } as never;
    await new AIService("openai" as never, "key").run(
      [user("u1", "user", "Write a spec"), created, user("u2", "user", "Rename it")],
      MODEL,
      "user_1"
    );

    const { options } = lastCall();
    expect(
      await options.tools.editFile.execute(
        { filename: "spec.md", edits: [{ oldText: "Spec", newText: "Plan" }] },
        { toolCallId: "e1", messages: [] }
      )
    ).toMatchObject({ success: true, content: "# Plan" });
    // The same tools convert the history, so stored edits reach the model as
    // a confirmation rather than the whole file.
    const { convertToModelMessages } = await import("ai");
    expect(vi.mocked(convertToModelMessages).mock.lastCall?.[1]).toMatchObject({
      tools: options.tools
    });
  });

  it("sends attached text files to the model as text and makes them editable", async () => {
    const attached = {
      id: "u1",
      role: "user",
      parts: [
        { type: "data-attachment", data: { filename: "notes.md", content: "# Notes" } },
        { type: "text", text: "Tidy this up" }
      ]
    } as never;
    await new AIService("openai" as never, "key").run([attached], MODEL, "user_1");

    const { convertToModelMessages } = await import("ai");
    const { convertDataPart } = vi.mocked(convertToModelMessages).mock.lastCall![1]!;
    expect(
      convertDataPart!({
        type: "data-attachment",
        data: { filename: "notes.md", content: "# Notes" }
      } as never)
    ).toEqual({ type: "text", text: '<attached_file name="notes.md">\n# Notes\n</attached_file>' });
    expect(convertDataPart!({ type: "data-other", data: {} } as never)).toBeUndefined();

    expect(
      await lastCall().options.tools.editFile.execute(
        { filename: "notes.md", edits: [{ oldText: "Notes", newText: "Tidy notes" }] },
        { toolCallId: "e1", messages: [] }
      )
    ).toMatchObject({ success: true, content: "# Tidy notes" });
  });

  it("offers the image tool and its guidelines when an image model is available", async () => {
    await new AIService("openai" as never, "key").run(
      [user("u1", "user", "Hi")],
      MODEL,
      "user_1",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        userId: "user_1",
        apiKey: "k",
        model: { provider: "openai", id: "gpt-image-2", name: "GPT Image 2" } as never
      }
    );
    const { options } = lastCall();
    expect(Object.keys(options.tools)).toContain("generateImage");
    expect(options.system).toContain("generateImage");
    expect(options.system.indexOf("generateImage")).toBeLessThan(
      options.system.indexOf("</tool_use_guidelines>")
    );
  });

  it("offers the chess tools and their guidelines when an engine is configured", async () => {
    mocks.isChessEngineAvailable.mockReturnValue(true);
    await new AIService("openai" as never, "key").run([user("u1", "user", "Hi")], MODEL, "user_1");
    const { options } = lastCall();
    expect(Object.keys(options.tools)).toEqual(
      expect.arrayContaining(["analyzePosition", "analyzeGame", "makeMoves"])
    );
    expect(options.system).toContain("## Chess Analysis");
    expect(options.system).not.toContain("## Image Generation");
    expect(options.system.indexOf("## Chess Analysis")).toBeLessThan(
      options.system.indexOf("</tool_use_guidelines>")
    );
  });

  it("maps the thinking flag to each provider's options", async () => {
    const service = new AIService("anthropic" as never, "key");
    await service.run(
      [user("u1", "user", "Hi")],
      MODEL,
      "user_1",
      undefined,
      undefined,
      undefined,
      undefined,
      true
    );
    expect(lastCall().options.providerOptions.anthropic).toEqual({
      thinking: {
        type: "adaptive",
        display: "summarized",
        // A system prompt that changed since a thinking block was written
        // (the date rolls over daily) drops the block instead of failing.
        blockBinding: { prefixMismatchBehavior: "drop_block" }
      },
      effort: "high"
    });
    expect(lastCall().options.providerOptions.openrouter.reasoning.enabled).toBe(true);

    await service.run(
      [user("u1", "user", "Hi")],
      { ...MODEL, adaptiveThinking: false },
      "user_1",
      undefined,
      undefined,
      undefined,
      undefined,
      true
    );
    expect(lastCall().options.providerOptions.anthropic.thinking).toEqual({
      type: "enabled",
      budgetTokens: 4096
    });

    await service.run(
      [user("u1", "user", "Hi")],
      MODEL,
      "user_1",
      undefined,
      undefined,
      undefined,
      undefined,
      false
    );
    expect(lastCall().options.providerOptions.anthropic.thinking).toEqual({ type: "disabled" });
    expect(lastCall().options.providerOptions.openrouter.reasoning.enabled).toBe(false);
  });

  it("rejects unknown providers", () => {
    expect(() => new AIService("fax" as never, "key")).toThrow(/Unsupported AI provider/);
  });
});

describe("AIService.run persistence", () => {
  const messages = [
    user("u1", "user", "Q1"),
    user("a1", "assistant", "A1"),
    user("u2", "user", "Q2")
  ];
  const reply = { id: "a2", role: "assistant", parts: [{ type: "text", text: "A2" }] } as UIMessage;

  it("saves the user message, as a branch when editing, then the reply", async () => {
    await new AIService("anthropic" as never, "key").run(
      messages,
      MODEL,
      "user_1",
      undefined,
      "c1",
      undefined,
      "u-old"
    );
    await lastCall().finish.onFinish({ responseMessage: reply });

    expect(mocks.addConversationMessage).toHaveBeenNthCalledWith(
      1,
      "c1",
      messages[2].parts,
      "user",
      "user_1",
      "u-old"
    );
    expect(mocks.addConversationMessage).toHaveBeenNthCalledWith(
      2,
      "c1",
      reply.parts,
      "assistant",
      undefined,
      undefined,
      false,
      undefined,
      MODEL.id,
      undefined
    );
  });

  it("only saves the reply when regenerating", async () => {
    await new AIService("anthropic" as never, "key").run(
      messages,
      MODEL,
      "user_1",
      undefined,
      "c1",
      true
    );
    await lastCall().finish.onFinish({ responseMessage: reply });
    expect(mocks.addConversationMessage).toHaveBeenCalledOnce();
    expect(mocks.addConversationMessage.mock.calls[0]).toEqual([
      "c1",
      reply.parts,
      "assistant",
      undefined,
      undefined,
      false,
      true,
      MODEL.id,
      undefined
    ]);
  });

  it("stores uploaded files by their R2 key rather than the presigned URL", async () => {
    const withFile: UIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [
          { type: "text", text: "look" },
          {
            type: "file",
            url: "https://signed/user_1/cat.png?sig=1",
            mediaType: "image/png",
            filename: "cat.png"
          }
        ]
      }
    ];
    const storageParts = [
      { type: "file" as const, key: "user_1/cat.png", mediaType: "image/png", filename: "cat.png" }
    ];
    await new AIService("anthropic" as never, "key").run(
      withFile,
      MODEL,
      "user_1",
      undefined,
      "c1",
      undefined,
      undefined,
      undefined,
      storageParts
    );
    await lastCall().finish.onFinish({ responseMessage: reply });
    expect(mocks.addConversationMessage.mock.calls[0][1]).toEqual([
      { type: "text", text: "look" },
      storageParts[0]
    ]);
  });

  it("persists nothing without a conversation", async () => {
    await new AIService("anthropic" as never, "key").run(messages, MODEL, "user_1");
    await lastCall().finish.onFinish({ responseMessage: reply });
    expect(mocks.addConversationMessage).not.toHaveBeenCalled();
  });

  it("summarises the conversation after a reply when it outgrows the token limit", async () => {
    mocks.isWithinTokenLimit.mockReturnValueOnce(true).mockReturnValueOnce(false);
    mocks.generateText.mockResolvedValueOnce({ text: "They talked about Q1 and Q2." });
    await new AIService("anthropic" as never, "key").run(
      messages,
      MODEL,
      "user_1",
      undefined,
      "c1"
    );
    await lastCall().finish.onFinish({ responseMessage: reply });
    await vi.waitFor(() => expect(mocks.addConversationMessage).toHaveBeenCalledTimes(3));
    expect(mocks.addConversationMessage.mock.calls[2]).toEqual([
      "c1",
      [{ type: "text", text: "They talked about Q1 and Q2." }],
      "user",
      "user_1",
      undefined,
      true
    ]);
    // The summary request replays the thinking blocks under another prompt.
    expect(mocks.generateText.mock.calls[0][0].providerOptions.anthropic.thinking).toEqual({
      type: "adaptive",
      blockBinding: { prefixMismatchBehavior: "drop_block" }
    });
  });
});

describe("AIService.run in a group conversation", () => {
  const ada = { id: "a1", name: "Ada", instructions: "Be precise.", type: "default" };
  const group = {
    participants: [
      { id: "a1", name: "Ada", description: "Mathematician" },
      { id: "a2", name: "Alan", description: null }
    ]
  };
  const messages = [
    user("u1", "user", "Thoughts?"),
    { ...user("m1", "assistant", "Mine first."), metadata: { agentId: "a2", agentName: "Alan" } }
  ];

  function runTurn(extra: Partial<typeof group & { nameConversation: boolean }> = {}) {
    return new AIService("anthropic" as never, "key").run(
      messages,
      MODEL,
      "user_1",
      ada as unknown as AgentWithUsage,
      "c1",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      { ...group, ...extra }
    );
  }

  it("shows the model the conversation from the speaking agent's side", async () => {
    await runTurn();
    const { options, finish } = lastCall();

    // The other agent's reply and the user's message are one user turn for Ada.
    expect(options.messages).toHaveLength(1);
    expect(options.messages[0].role).toBe("user");
    const sent = options.messages[0].parts.map((part: { text: string }) => part.text).join("\n");
    expect(sent).toContain('<turn speaker="Alice" role="user">');
    expect(sent).toContain('<turn speaker="Alan">\nMine first.\n</turn>');
    expect(sent).toContain("It is now Ada's turn to speak");

    expect(options.system).toContain("<special_instructions>\n\nBe precise.");
    expect(options.system).toContain("<group_conversation>");
    expect(options.system).toContain("You are Ada, taking part in a group conversation");
    expect(options.system).toContain("- Alan");
    expect(options.system).not.toContain("- Ada: Mathematician");
    expect(options.system.indexOf("</group_conversation>")).toBeLessThan(
      options.system.indexOf("<metadata>")
    );

    // The reply is a new message, never a continuation of Alan's.
    expect(finish.originalMessages).toBeUndefined();
  });

  it("saves the reply under its agent, without the user's message it didn't follow", async () => {
    await runTurn();
    const reply = { id: "r", role: "assistant", parts: [{ type: "text", text: "Agreed." }] };
    await lastCall().finish.onFinish({ responseMessage: reply });

    expect(mocks.addConversationMessage).toHaveBeenCalledOnce();
    expect(mocks.addConversationMessage).toHaveBeenCalledWith(
      "c1",
      reply.parts,
      "assistant",
      undefined,
      undefined,
      false,
      undefined,
      MODEL.id,
      "a1"
    );
    expect(mocks.nameConversation).not.toHaveBeenCalled();
  });

  it("titles the conversation after its first exchange", async () => {
    await runTurn({ nameConversation: true });
    const reply = { id: "r", role: "assistant", parts: [{ type: "text", text: "Agreed." }] };
    await lastCall().finish.onFinish({ responseMessage: reply });

    expect(mocks.nameConversation).toHaveBeenCalledWith(
      "c1",
      "user_1",
      [...messages, { role: "assistant", parts: reply.parts }],
      MODEL.id
    );
  });

  it("saves nothing for a turn that was stopped before it said anything", async () => {
    await runTurn();
    await lastCall().finish.onFinish({
      responseMessage: { id: "r", role: "assistant", parts: [] }
    });
    expect(mocks.addConversationMessage).not.toHaveBeenCalled();
  });

  describe("choosing the next speaker", () => {
    const transcript = [{ speaker: "Alice (user)", content: "Thoughts?" }];
    const choose = (options: { required?: boolean; lastSpeaker?: string }) =>
      new AIService("openai" as never, "key").chooseNextSpeaker(
        group.participants,
        transcript,
        "gpt-mini",
        "alice",
        options
      );

    it("asks for a structured answer limited to the agents who may speak, or the user", async () => {
      mocks.generateText.mockResolvedValueOnce({
        output: { next: "Alan", reason: "He was asked directly." }
      });

      expect(await choose({ lastSpeaker: "Ada" })).toEqual({
        next: "Alan",
        reason: "He was asked directly.",
        structured: true
      });

      expect(mocks.generateText).toHaveBeenCalledOnce();
      const call = mocks.generateText.mock.calls[0][0];
      const prompt = call.messages[0].content;
      expect(prompt).toContain("a user (Alice)");
      expect(prompt).toContain("Ada has just spoken and can't be picked.");
      expect(prompt).toContain("give your reason in one short sentence");

      // The provider is handed a schema: Ada has just spoken, so it's Alan or the user.
      const { schema } = await call.output.responseFormat;
      expect(schema.properties.next.enum).toEqual(["Alan", "USER"]);
      expect(schema.required).toEqual(["next", "reason"]);
    });

    it("doesn't offer the user when somebody has to speak", async () => {
      mocks.generateText.mockResolvedValueOnce({ output: { next: "Ada", reason: "First." } });
      await choose({ required: true });
      const { schema } = await mocks.generateText.mock.calls[0][0].output.responseFormat;
      expect(schema.properties.next.enum).toEqual(["Ada", "Alan"]);
    });

    it("asks again for plain text when the model can't give a structured answer", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mocks.generateText
        .mockRejectedValueOnce(new Error("response_format is not supported"))
        .mockResolvedValueOnce({ text: "Alan" });

      expect(await choose({})).toEqual({ next: "Alan", structured: false });

      const fallback = mocks.generateText.mock.calls[1][0];
      expect(fallback.output).toBeUndefined();
      expect(fallback.messages[0].content).toContain(
        "Reply with only the exact name of one participant, or USER."
      );
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    });
  });
});

describe("AIService context trimming", () => {
  const many = Array.from({ length: 30 }, (_, i) =>
    user(`m${i}`, i % 2 ? "assistant" : "user", `msg ${i}`)
  );

  it("sends everything while it fits", async () => {
    await new AIService("anthropic" as never, "key").run(many, MODEL, "user_1", undefined, "c1");
    expect(lastCall().options.messages).toHaveLength(30);
    expect(mocks.getLastSummary).not.toHaveBeenCalled();
  });

  it("sends everything when over the limit but no summary exists yet", async () => {
    mocks.isWithinTokenLimit.mockReturnValue(false);
    await new AIService("anthropic" as never, "key").run(many, MODEL, "user_1", undefined, "c1");
    expect(lastCall().options.messages).toHaveLength(30);
  });

  it("replaces older messages with the summary and keeps recent context", async () => {
    // Over the limit on the full history, within it once trimmed.
    mocks.isWithinTokenLimit.mockReturnValueOnce(false).mockReturnValue(true);
    mocks.getLastSummary.mockResolvedValue({
      id: "s1",
      role: "user",
      parts: [{ type: "text", text: "Summary of the start" }],
      parentId: null
    });
    await new AIService("anthropic" as never, "key").run(many, MODEL, "user_1", undefined, "c1");
    const sent = lastCall().options.messages as UIMessage[];
    expect(sent[0].id).toBe("s1");
    // Up to 20 messages before the summary point, then the rest.
    expect(sent).toHaveLength(1 + 20 + 1);
    expect(sent.at(-1)!.id).toBe("m29");
  });

  it("falls back to the summary and the latest message when nothing fits", async () => {
    mocks.isWithinTokenLimit.mockReturnValue(false);
    mocks.getLastSummary.mockResolvedValue({
      id: "s1",
      role: "user",
      parts: [{ type: "text", text: "Summary" }],
      parentId: null
    });
    await new AIService("anthropic" as never, "key").run(many, MODEL, "user_1", undefined, "c1");
    const sent = lastCall().options.messages as UIMessage[];
    expect(sent.map((m) => m.id)).toEqual(["s1", "m29"]);
  });
});

describe("AIService helpers", () => {
  it("cleans up generated titles", async () => {
    mocks.generateText.mockResolvedValueOnce({ text: ' "**Trip to Rome**" \n' });
    const title = await new AIService("openai" as never, "key").generateConversationName(
      [user("u1", "user", "Plan my trip")],
      "gpt-5-mini",
      "user_1"
    );
    expect(title).toBe("Trip to Rome");
    expect(mocks.generateText.mock.calls[0][0].messages[0].content).toContain("user: Plan my trip");
  });

  it("names empty conversations without calling the model", async () => {
    expect(
      await new AIService("openai" as never, "key").generateConversationName([], "m", "user_1")
    ).toBe("New Chat");
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("parses follow-up suggestions from a numbered list", async () => {
    mocks.generateText.mockResolvedValueOnce({
      text: '1. "What about Florence?"\n2. How long is the flight?\n\n3. “Book it.”\n4. extra'
    });
    const followups = await new AIService("openai" as never, "key").generateFollowUps(
      [user("u1", "user", "Rome?") as DBMessage],
      "gpt-5-mini"
    );
    expect(followups).toEqual(["What about Florence?", "How long is the flight?", "Book it."]);
  });
});

it.each(["anthropic", "openai"] as const)(
  "sends %s subscription requests through the streaming SDK with bearer auth",
  async (provider) => {
    const fetchMock = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(
      async () => new Response("", { headers: { "Content-Type": "text/event-stream" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const service = new AIService(provider as never, "oauth-token", true);
      const id = provider === "openai" ? "gpt-5.4" : "claude-sonnet-4-6";
      await service.run([user("u", "user", "Hello")], { ...MODEL, id, provider }, "user_1");
      const { options } = lastCall();
      await options.model.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        tools: [
          { type: "function", name: "currentTime", inputSchema: { type: "object", properties: {} } }
        ],
        providerOptions: options.providerOptions
      });
      const [url, init] = fetchMock.mock.calls[0];
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer oauth-token");
      expect(headers.has("x-api-key")).toBe(false);
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ model: id, stream: true, tools: [{ name: "currentTime" }] });
      if (provider === "openai") {
        expect(String(url)).toBe("https://api.openai.com/v1/responses");
        expect(body.store).toBe(false);
        expect(body.reasoning.effort).toBe("high");
      } else {
        expect(String(url)).toBe("https://api.anthropic.com/v1/messages?beta=true");
        expect(headers.get("anthropic-beta")).toContain("claude-code-20250219");
        expect(headers.get("anthropic-beta")).toContain("oauth-2025-04-20");
      }
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

it("reports Claude OAuth throttling once without exposing the request or retrying", async () => {
  const { streamText: realStream, generateText: realGenerate } =
    await vi.importActual<typeof import("ai")>("ai");
  const fetchMock = vi.fn(async () =>
    Response.json(
      {
        type: "error",
        error: { type: "rate_limit_error", message: "Error" },
        request_id: "req_test"
      },
      { status: 429, headers: { "request-id": "req_test", "x-should-retry": "true" } }
    )
  );
  vi.stubGlobal("fetch", fetchMock);
  try {
    const service = new AIService("anthropic" as never, "oauth-token", true);
    await service.run([user("u", "user", "Hello")], { ...MODEL, id: "claude-opus-5-5" }, "user_1");
    const { options, finish } = lastCall();
    const errors: unknown[] = [];
    const request = { model: options.model, prompt: "private prompt" };
    const result = realStream({
      ...request,
      onError: ({ error }) => {
        errors.push(error);
      }
    });
    await result.consumeStream();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    const message = finish.onError(errors[0]);
    expect(message).toContain("HTTP 429");
    expect(message).toContain("req_test");
    expect(message).not.toContain("private prompt");
    expect(message).not.toContain("oauth-token");
    await expect(realGenerate(request)).rejects.toThrow("HTTP 429");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the normal Messages endpoint and authentication for Anthropic API keys", async () => {
  const fetchMock = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(
    async () => new Response("", { headers: { "Content-Type": "text/event-stream" } })
  );
  vi.stubGlobal("fetch", fetchMock);
  try {
    const service = new AIService("anthropic" as never, "api-key");
    await service.run([user("u", "user", "Hello")], MODEL, "user_1");
    const { options } = lastCall();
    await options.model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    });
    const [url, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init.headers);
    expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
    expect(headers.get("x-api-key")).toBe("api-key");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.get("anthropic-beta") ?? "").not.toContain("claude-code");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("collects a ChatGPT title through the streaming Responses API", async () => {
  const { streamText: realStream } = await vi.importActual<typeof import("ai")>("ai");
  mocks.streamText.mockImplementationOnce(realStream);
  const item = { id: "msg_test", type: "message" };
  const events = [
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.output_text.delta", item_id: item.id, delta: "Trip to " },
    { type: "response.output_text.delta", item_id: item.id, delta: "Rome" },
    { type: "response.output_item.done", output_index: 0, item }
  ];
  const fetchMock = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(
    async () =>
      new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
        headers: { "Content-Type": "text/event-stream" }
      })
  );
  vi.stubGlobal("fetch", fetchMock);
  try {
    const service = new AIService("openai" as never, "oauth-token", true);
    const title = await service.generateConversationName(
      [user("u", "user", "Plan my trip")],
      "gpt-6.2-astra",
      "user_1"
    );
    expect(title).toBe("Trip to Rome");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "gpt-6.2-astra",
      stream: true,
      store: false
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("propagates a rejected streaming title request to the naming fallback", async () => {
  const { streamText: realStream } = await vi.importActual<typeof import("ai")>("ai");
  mocks.streamText.mockImplementationOnce(realStream);
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        error: {
          message: "model unavailable",
          type: "invalid_request_error",
          code: "model_not_found"
        }
      },
      { status: 404 }
    )
  );
  try {
    const service = new AIService("openai" as never, "oauth-token", true);
    await expect(
      service.generateConversationName([user("u", "user", "hi")], "gpt-6.2-astra", "user_1")
    ).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
