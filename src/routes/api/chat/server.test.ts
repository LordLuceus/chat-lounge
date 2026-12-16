import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestEvent } from "../../../tests/request-event";

const mocks = vi.hoisted(() => ({
  run: vi.fn<(...args: unknown[]) => Promise<Response>>(async () => new Response("stream")),
  getAgent: vi.fn(),
  updateLastUsed: vi.fn(),
  getApiKeys: vi.fn(),
  subscriptionProviders: vi.fn(async (): Promise<string[]> => []),
  subscriptionToken: vi.fn(async () => "subscription-token"),
  getEnabledMcpServers: vi.fn(),
  getConversation: vi.fn(),
  updateConversation: vi.fn(),
  getModel: vi.fn(),
  getPresignedUrl: vi.fn(async (key: string) => `https://signed/${key}`),
  getUser: vi.fn()
}));

vi.mock("$lib/server/ai-service", () => ({
  default: class {
    constructor(
      public provider: string,
      public apiKey: string
    ) {}
    run = mocks.run;
  }
}));
vi.mock("$lib/server/agents-service", () => ({
  getAgent: mocks.getAgent,
  updateLastUsed: mocks.updateLastUsed
}));
vi.mock("$lib/server/subscription-oauth", () => ({
  subscriptionProviders: mocks.subscriptionProviders,
  subscriptionToken: mocks.subscriptionToken
}));
vi.mock("$lib/server/api-keys-service", () => ({ getApiKeys: mocks.getApiKeys }));
vi.mock("$lib/server/conversations-service", () => ({
  getConversation: mocks.getConversation,
  updateConversation: mocks.updateConversation
}));
vi.mock("$lib/server/models-service", () => ({ getModel: mocks.getModel }));
vi.mock("$lib/server/mcp-servers-service", () => ({
  getEnabledMcpServers: mocks.getEnabledMcpServers
}));
vi.mock("$lib/server/r2-storage", () => ({ getPresignedUrl: mocks.getPresignedUrl }));
vi.mock("$lib/server/users-service", () => ({ getUser: mocks.getUser }));

const { POST } = await import("./+server");

const MODEL = {
  id: "gpt-x",
  name: "GPT X",
  provider: "openai",
  supportsTools: true,
  supportsVideo: false
};

const text = (t: string) => [{ type: "text", text: t }];

function post(body: Record<string, unknown>, userId: string | null = "user_1") {
  return POST(
    requestEvent({
      userId,
      url: "http://localhost/api/chat",
      body: { messages: [{ role: "user", parts: text("hi") }], modelId: MODEL.id, ...body }
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ id: "user_1", username: "alice" });
  mocks.getModel.mockResolvedValue(MODEL);
  mocks.getApiKeys.mockResolvedValue([
    { provider: "openai", key: "sk-openai" },
    { provider: "google", key: "g-key" }
  ]);
  mocks.getEnabledMcpServers.mockResolvedValue([]);
  mocks.getConversation.mockResolvedValue({ id: "c1", modelId: MODEL.id });
  mocks.getAgent.mockResolvedValue({ id: "a1", name: "Agent" });
});

describe("POST /api/chat", () => {
  it("requires a signed-in user", async () => {
    await expect(post({}, null)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects unknown users, models, and missing API keys", async () => {
    mocks.getUser.mockResolvedValueOnce(null);
    await expect(post({})).rejects.toMatchObject({
      status: 404,
      body: { message: "User not found" }
    });

    mocks.getModel.mockResolvedValueOnce(null);
    await expect(post({})).rejects.toMatchObject({
      status: 404,
      body: { message: "Model not found" }
    });

    mocks.getApiKeys.mockResolvedValueOnce([{ provider: "anthropic", key: "x" }]);
    await expect(post({})).rejects.toMatchObject({
      status: 404,
      body: { message: "API key not found" }
    });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("streams a reply with the user's key and the request options", async () => {
    const response = await post({
      conversationId: "c1",
      editedMessageId: "m-old",
      thinking: true,
      storageParts: [{ type: "file", key: "user_1/a.png" }]
    });

    expect(await response.text()).toBe("stream");
    expect(mocks.run).toHaveBeenCalledOnce();
    const [
      messages,
      model,
      userId,
      agent,
      conversationId,
      regenerate,
      messageId,
      thinking,
      storageParts,
      imageGeneration,
      mcpServers
    ] = mocks.run.mock.calls[0] as unknown[];
    expect(mcpServers).toEqual([]);
    expect(messages).toEqual([{ role: "user", parts: text("hi") }]);
    expect(model).toBe(MODEL);
    expect(userId).toBe("user_1");
    expect(agent).toBeUndefined();
    expect(conversationId).toBe("c1");
    expect(regenerate).toBeUndefined();
    expect(messageId).toBe("m-old");
    expect(thinking).toBe(true);
    expect(storageParts).toEqual([{ type: "file", key: "user_1/a.png" }]);
    // OpenAI can generate images, so the image tool is set up with that key.
    expect(imageGeneration).toMatchObject({
      userId: "user_1",
      apiKey: "sk-openai",
      model: { provider: "openai" }
    });
    expect(mocks.updateConversation).not.toHaveBeenCalled();
  });

  it("records a model change on the conversation and agent usage", async () => {
    mocks.getConversation.mockResolvedValueOnce({ id: "c1", modelId: "other" });
    await post({ conversationId: "c1", agentId: "a1" });
    expect(mocks.updateConversation).toHaveBeenCalledWith("c1", { modelId: MODEL.id }, "user_1");
    expect(mocks.updateLastUsed).toHaveBeenCalledWith("user_1", "a1");
    expect(mocks.run.mock.calls[0][3]).toMatchObject({ id: "a1" });
  });

  it("passes the user's enabled MCP servers on, for models that can call tools", async () => {
    const servers = [{ id: "s1", name: "Notes", url: "https://notes.example.com/mcp" }];
    mocks.getEnabledMcpServers.mockResolvedValue(servers);

    await post({});
    expect(mocks.getEnabledMcpServers).toHaveBeenCalledWith("user_1");
    expect(mocks.run.mock.calls[0][10]).toBe(servers);

    mocks.getModel.mockResolvedValueOnce({ ...MODEL, supportsTools: false });
    await post({});
    expect(mocks.getEnabledMcpServers).toHaveBeenCalledOnce();
    expect(mocks.run.mock.calls[1][10]).toEqual([]);
  });

  it("404s for an unknown agent or conversation", async () => {
    mocks.getAgent.mockResolvedValueOnce(null);
    await expect(post({ agentId: "nope" })).rejects.toMatchObject({ status: 404 });
    mocks.getConversation.mockResolvedValueOnce(null);
    await expect(post({ conversationId: "nope" })).rejects.toMatchObject({ status: 404 });
  });

  it("swaps stored file keys for fresh presigned URLs the user owns", async () => {
    await post({
      messages: [
        {
          role: "user",
          parts: [
            { type: "file", key: "user_1/pic.png", mediaType: "image/png", filename: "pic.png" }
          ]
        }
      ]
    });
    const [messages] = mocks.run.mock.calls[0] as unknown[];
    expect(messages).toEqual([
      {
        role: "user",
        parts: [
          {
            type: "file",
            url: "https://signed/user_1/pic.png",
            mediaType: "image/png",
            filename: "pic.png"
          }
        ]
      }
    ]);
  });

  it("refuses files belonging to another user", async () => {
    await expect(
      post({ messages: [{ role: "user", parts: [{ type: "file", key: "user_2/pic.png" }] }] })
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects new video input the model cannot take, and hides older video from it", async () => {
    const video = {
      type: "file",
      url: "https://x/clip.mp4",
      mediaType: "video/mp4",
      filename: "clip.mp4"
    };
    await expect(post({ messages: [{ role: "user", parts: [video] }] })).rejects.toMatchObject({
      status: 400,
      body: { message: "GPT X doesn't accept this video input" }
    });

    await post({
      messages: [
        { role: "user", parts: [video] },
        { role: "assistant", parts: text("ok") },
        { role: "user", parts: text("more") }
      ]
    });
    const [messages] = mocks.run.mock.calls[0] as unknown[];
    expect((messages as { parts: unknown[] }[])[0].parts).toEqual([
      { type: "text", text: "[Video not shown to this model: clip.mp4]" }
    ]);
  });

  it("sends YouTube links only to Google models", async () => {
    const youtube = {
      type: "file",
      url: "https://www.youtube.com/watch?v=abc",
      mediaType: "video/mp4"
    };
    mocks.getModel.mockResolvedValue({ ...MODEL, supportsVideo: true });
    await expect(post({ messages: [{ role: "user", parts: [youtube] }] })).rejects.toMatchObject({
      status: 400
    });

    mocks.getModel.mockResolvedValue({ ...MODEL, provider: "google", supportsVideo: true });
    await post({ messages: [{ role: "user", parts: [youtube] }] });
    const [messages] = mocks.run.mock.calls[0] as unknown[];
    expect((messages as { parts: unknown[] }[])[0].parts).toEqual([youtube]);
  });

  describe("in a group conversation", () => {
    const participants = [
      { id: "a1", name: "Ada", description: null },
      { id: "a2", name: "Alan", description: null }
    ];
    const reply = {
      role: "assistant",
      parts: text("Mine first."),
      metadata: { agentId: "a2", agentName: "Alan" }
    };
    const placeholder = {
      role: "assistant",
      parts: [],
      metadata: { agentId: "a1", agentName: "Ada" }
    };

    beforeEach(() => {
      mocks.getConversation.mockResolvedValue({
        id: "c1",
        modelId: MODEL.id,
        participants,
        messages: [{ id: "m0" }]
      });
      mocks.getAgent.mockResolvedValue({ id: "a1", name: "Ada", preferredModelId: null });
    });

    it("gives the named agent a turn, without the placeholder its reply streams into", async () => {
      const sent = [{ role: "user", parts: text("hi") }, reply];
      await post({ conversationId: "c1", agentId: "a1", messages: [...sent, placeholder] });

      const call = mocks.run.mock.calls[0] as unknown[];
      expect(call[0]).toEqual(sent);
      expect(call[3]).toMatchObject({ id: "a1" });
      expect(call[11]).toEqual({ participants, nameConversation: false });
    });

    it("titles the conversation on its first turn", async () => {
      mocks.getConversation.mockResolvedValue({
        id: "c1",
        modelId: MODEL.id,
        participants,
        messages: []
      });
      await post({ conversationId: "c1", agentId: "a1" });
      expect(mocks.run.mock.calls[0][11]).toMatchObject({ nameConversation: true });
    });

    it("refuses agents that aren't part of the conversation", async () => {
      await expect(post({ conversationId: "c1" })).rejects.toMatchObject({ status: 400 });
      mocks.getAgent.mockResolvedValue({ id: "a9", name: "Stranger" });
      await expect(post({ conversationId: "c1", agentId: "a9" })).rejects.toMatchObject({
        status: 400,
        body: { message: "That agent isn't part of this conversation" }
      });
      expect(mocks.run).not.toHaveBeenCalled();
    });

    it("answers with the agent's preferred model when the user has a key for it", async () => {
      const gemini = { ...MODEL, id: "gemini-x", provider: "google", reasoningType: "hybrid" };
      mocks.getAgent.mockResolvedValue({ id: "a1", name: "Ada", preferredModelId: "gemini-x" });
      mocks.getModel.mockImplementation(async (id: string) => (id === "gemini-x" ? gemini : MODEL));

      await post({ conversationId: "c1", agentId: "a1", thinking: false, thinkingPreferred: true });

      const call = mocks.run.mock.calls[0] as unknown[];
      expect(call[1]).toBe(gemini);
      // Thinking follows the agent's model, not the one selected in the chat.
      expect(call[7]).toBe(true);
      // The conversation keeps the model the user selected.
      expect(mocks.updateConversation).not.toHaveBeenCalled();
    });

    it("falls back to the conversation's model without a key or when the model is gone", async () => {
      mocks.getAgent.mockResolvedValue({ id: "a1", name: "Ada", preferredModelId: "claude-x" });
      mocks.getModel.mockImplementation(async (id: string) =>
        id === "claude-x" ? { ...MODEL, id, provider: "anthropic" } : MODEL
      );
      await post({ conversationId: "c1", agentId: "a1", thinking: true });
      expect(mocks.run.mock.calls[0][1]).toBe(MODEL);
      // MODEL has no reasoning type, so it doesn't think whatever the chat asked.
      expect(mocks.run.mock.calls[0][7]).toBe(false);

      mocks.getModel.mockImplementation(async (id: string) => {
        if (id === "claude-x") throw new Error("Model not found");
        return MODEL;
      });
      await post({ conversationId: "c1", agentId: "a1" });
      expect(mocks.run.mock.calls[1][1]).toBe(MODEL);
    });

    it("hides a new video from an agent whose model can't take it, but saves it", async () => {
      const video = {
        type: "file",
        url: "https://x/clip.mp4",
        mediaType: "video/mp4",
        filename: "clip.mp4"
      };
      await post({
        conversationId: "c1",
        agentId: "a1",
        messages: [{ role: "user", parts: [video] }]
      });

      const call = mocks.run.mock.calls[0] as unknown[];
      expect((call[0] as { parts: unknown[] }[])[0].parts).toEqual([
        { type: "text", text: "[Video not shown to this model: clip.mp4]" }
      ]);
      expect(call[11]).toMatchObject({ newMessageParts: [video] });
    });
  });
});

it("streams subscription chat with the existing model, without passing OAuth to image generation", async () => {
  mocks.getApiKeys.mockResolvedValueOnce([]);
  mocks.subscriptionProviders.mockResolvedValueOnce(["openai"]);
  expect(await (await post({ thinking: true })).text()).toBe("stream");
  expect(mocks.subscriptionToken).toHaveBeenCalledWith("user_1", "openai");
  const args = mocks.run.mock.calls[0];
  expect(args[1]).toBe(MODEL);
  expect(args[7]).toBe(true);
  expect(args[9]).toBeUndefined();
});
it("does not fall back to a billable key on refresh failure", async () => {
  mocks.subscriptionProviders.mockResolvedValueOnce(["openai"]);
  mocks.subscriptionToken.mockRejectedValueOnce(new Error("expired"));
  await expect(post({})).rejects.toMatchObject({ status: 401 });
  expect(mocks.run).not.toHaveBeenCalled();
});
