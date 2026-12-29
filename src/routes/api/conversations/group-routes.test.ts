import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestEvent } from "../../../tests/request-event";

const mocks = vi.hoisted(() => ({
  getConversation: vi.fn(),
  getConversations: vi.fn(),
  createConversation: vi.fn(),
  updateGroupSettings: vi.fn(),
  continueSharedGroupConversation: vi.fn(),
  chooseNextSpeaker: vi.fn(),
  getApiKey: vi.fn(),
  getModel: vi.fn(),
  getUser: vi.fn(),
  getUtilityModelId: vi.fn(async () => "gpt-mini")
}));

vi.mock("$lib/server/conversations-service", () => ({
  getConversation: mocks.getConversation,
  getConversations: mocks.getConversations,
  createConversation: mocks.createConversation,
  updateGroupSettings: mocks.updateGroupSettings,
  continueSharedGroupConversation: mocks.continueSharedGroupConversation
}));
vi.mock("$lib/server/ai-service", () => ({
  default: class {
    chooseNextSpeaker = mocks.chooseNextSpeaker;
  }
}));
vi.mock("$lib/server/api-keys-service", () => ({ getChatKey: mocks.getApiKey }));
vi.mock("$lib/server/models-service", () => ({ getModel: mocks.getModel }));
vi.mock("$lib/server/users-service", () => ({ getUser: mocks.getUser }));
vi.mock("$lib/server/utility-models-service", () => ({
  getUtilityModelId: mocks.getUtilityModelId
}));

const list = await import("./+server");
const groupSettings = await import("./[id]/group/+server");
const nextSpeaker = await import("./[id]/next-speaker/+server");
const continueShared = await import("./shared/[id]/continue/+server");

const ada = { id: "a1", name: "Ada", description: "Mathematician" };
const alan = { id: "a2", name: "Alan", description: null };

const text = (value: string) => [{ type: "text", text: value }];

/** A group conversation whose active branch is the given messages, in order. */
function conversation(messages: Array<{ role: string; text: string; agent?: typeof ada }>) {
  const rows = messages.map((message, index) => ({
    id: `m${index}`,
    role: message.role,
    parts: text(message.text),
    parentId: index === 0 ? null : `m${index - 1}`,
    childIds: index === messages.length - 1 ? [] : [`m${index + 1}`],
    ...(message.agent && {
      metadata: { agentId: message.agent.id, agentName: message.agent.name }
    })
  }));
  return {
    id: "c1",
    modelId: "gpt-x",
    currentNode: rows.at(-1)?.id ?? null,
    participants: [ada, alan],
    messages: rows,
    messageMap: Object.fromEntries(rows.map((row) => [row.id, row]))
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getModel.mockResolvedValue({ id: "gpt-x", provider: "openai" });
  mocks.getApiKey.mockResolvedValue({ provider: "openai", key: "sk", oauth: false });
  mocks.getUser.mockResolvedValue({ id: "user_1", username: "tess" });
});

describe("POST /api/conversations for a group", () => {
  it("creates an empty conversation with the chosen agents", async () => {
    mocks.createConversation.mockResolvedValue({ id: "c1" });
    const response = await list.POST(
      requestEvent({
        body: {
          agentIds: ["a1", "a2"],
          agentId: "ignored",
          discussionMode: "autonomous",
          messages: [{ role: "user", parts: text("smuggled") }],
          userId: "someone-else"
        }
      })
    );
    expect(response.status).toBe(201);
    expect(mocks.createConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        agentIds: ["a1", "a2"],
        agentId: null,
        discussionMode: "autonomous",
        messages: []
      })
    );
  });

  it("reports a bad choice of agents as a 400", async () => {
    mocks.createConversation.mockRejectedValue(new Error("Agent not found"));
    await expect(
      list.POST(requestEvent({ body: { agentIds: ["a1", "nope"] } }))
    ).rejects.toMatchObject({ status: 400, body: { message: "Agent not found" } });
  });
});

describe("PUT /api/conversations/[id]/group", () => {
  it("requires a signed-in user", async () => {
    await expect(
      groupSettings.PUT(requestEvent({ userId: null, params: { id: "c1" }, body: {} }))
    ).rejects.toMatchObject({ status: 401 });
  });

  it("updates the settings as the signed-in user and reports refusals", async () => {
    mocks.updateGroupSettings.mockResolvedValue({ id: "c1" });
    const body = { agentIds: ["a1", "a2"], discussionMode: "roundTable", maxAutoTurns: 4 };
    const response = await groupSettings.PUT(
      requestEvent({ params: { id: "c1" }, method: "PUT", body })
    );
    expect(await response.json()).toEqual({ id: "c1" });
    expect(mocks.updateGroupSettings).toHaveBeenCalledWith("user_1", "c1", body);

    mocks.updateGroupSettings.mockRejectedValue(new Error("Not a group conversation"));
    await expect(
      groupSettings.PUT(requestEvent({ params: { id: "c1" }, method: "PUT", body }))
    ).rejects.toMatchObject({ status: 400, body: { message: "Not a group conversation" } });
  });
});

describe("POST /api/conversations/shared/[id]/continue", () => {
  it("requires a signed-in user", async () => {
    await expect(
      continueShared.POST(requestEvent({ userId: null, params: { id: "s1" }, body: {} }))
    ).rejects.toMatchObject({ status: 401 });
    expect(mocks.continueSharedGroupConversation).not.toHaveBeenCalled();
  });

  it("continues the conversation as the signed-in user and returns the new one", async () => {
    mocks.continueSharedGroupConversation.mockResolvedValue({ id: "c2", messages: [] });
    const response = await continueShared.POST(
      requestEvent({ params: { id: "s1" }, body: { modelId: "gpt-x" } })
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "c2" });
    expect(mocks.continueSharedGroupConversation).toHaveBeenCalledWith("user_1", "s1", "gpt-x");
  });

  it("reports why a conversation can't be continued", async () => {
    mocks.continueSharedGroupConversation.mockRejectedValue(new Error("Not a group conversation"));
    await expect(
      continueShared.POST(requestEvent({ params: { id: "s1" }, body: {} }))
    ).rejects.toMatchObject({ status: 400, body: { message: "Not a group conversation" } });
    expect(mocks.continueSharedGroupConversation).toHaveBeenCalledWith("user_1", "s1", null);
  });
});

describe("POST /api/conversations/[id]/next-speaker", () => {
  const ask = (body: Record<string, unknown> = {}) =>
    nextSpeaker
      .POST(requestEvent({ params: { id: "c1" }, body }))
      .then((response) => response.json());

  it("requires a signed-in user and a group conversation", async () => {
    await expect(
      nextSpeaker.POST(requestEvent({ userId: null, params: { id: "c1" }, body: {} }))
    ).rejects.toMatchObject({ status: 401 });

    mocks.getConversation.mockResolvedValue({ ...conversation([]), participants: [] });
    await expect(
      nextSpeaker.POST(requestEvent({ params: { id: "c1" }, body: {} }))
    ).rejects.toMatchObject({ status: 400 });
  });

  const afterAda = () =>
    conversation([
      { role: "user", text: "Hello" },
      { role: "assistant", text: "Hi.", agent: ada }
    ]);

  it("asks the utility model with the recent conversation and returns its choice", async () => {
    mocks.getConversation.mockResolvedValue(
      conversation([
        { role: "user", text: "Is P equal to NP?" },
        { role: "assistant", text: "I doubt it.", agent: ada }
      ])
    );
    mocks.chooseNextSpeaker.mockResolvedValue({
      next: "Alan",
      reason: "  Alan hasn't\n spoken yet. ",
      structured: true
    });

    expect(await ask()).toEqual({
      agentId: "a2",
      reason: "chosen",
      moderatorModel: "gpt-mini",
      moderatorReason: "Alan hasn't spoken yet."
    });
    // The moderator is the utility model of the conversation's model's provider.
    expect(mocks.getApiKey).toHaveBeenCalledWith("user_1", "openai");
    expect(mocks.getUtilityModelId).toHaveBeenCalledWith("openai", "gpt-x", false);
    expect(mocks.chooseNextSpeaker).toHaveBeenCalledWith(
      [ada, alan],
      [
        { speaker: "Tess (user)", content: "Is P equal to NP?" },
        { speaker: "Ada", content: "I doubt it." }
      ],
      "gpt-mini",
      "Tess",
      { required: false, lastSpeaker: "Ada" }
    );
  });

  it("ends the discussion only when the model explicitly hands back to the user", async () => {
    mocks.getConversation.mockResolvedValue(afterAda());
    mocks.chooseNextSpeaker.mockResolvedValue({
      next: "USER",
      reason: "They are waiting for your decision.",
      structured: true
    });
    expect(await ask()).toEqual({
      agentId: null,
      reason: "handed_back",
      moderatorModel: "gpt-mini",
      moderatorReason: "They are waiting for your decision."
    });

    // Somebody has to answer a new message from the user.
    expect(await ask({ required: true })).toEqual({
      agentId: "a2",
      reason: "rotation",
      moderatorModel: "gpt-mini"
    });
  });

  it("carries on in speaking order when the answer is unclear or names the last speaker", async () => {
    mocks.getConversation.mockResolvedValue(afterAda());
    for (const answer of ["Ada", "Ada or Alan?", "I think someone should respond.", ""]) {
      // Plain-text answers, as from a model without structured output.
      mocks.chooseNextSpeaker.mockResolvedValue({ next: answer, structured: false });
      expect(await ask()).toEqual({
        agentId: "a2",
        reason: "rotation",
        moderatorModel: "gpt-mini"
      });
    }
  });

  it("includes the message the user is about to send, after which anyone may speak", async () => {
    mocks.getConversation.mockResolvedValue(afterAda());
    mocks.chooseNextSpeaker.mockResolvedValue({ next: "Ada", structured: false });

    expect(await ask({ required: true, newMessage: "Ada, say more" })).toMatchObject({
      agentId: "a1",
      reason: "chosen"
    });
    const [, transcript, , , options] = mocks.chooseNextSpeaker.mock.calls[0];
    expect(transcript.at(-1)).toEqual({ speaker: "Tess (user)", content: "Ada, say more" });
    expect(options).toEqual({ required: true, lastSpeaker: undefined });
  });

  it("carries on in speaking order when the model fails or can't be asked", async () => {
    mocks.getConversation.mockResolvedValue(afterAda());
    mocks.chooseNextSpeaker.mockRejectedValue(new Error("rate limited"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await ask()).toEqual({ agentId: "a2", reason: "rotation", moderatorModel: "gpt-mini" });
    consoleError.mockRestore();

    // No key for the conversation's model: the model is never asked.
    mocks.getApiKey.mockResolvedValue(null);
    mocks.chooseNextSpeaker.mockClear();
    expect(await ask()).toEqual({ agentId: "a2", reason: "rotation" });
    expect(mocks.chooseNextSpeaker).not.toHaveBeenCalled();
  });
});
