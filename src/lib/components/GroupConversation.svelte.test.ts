import type { ConversationWithMessageMap } from "$lib/server/conversations-service";
import { conversationStore } from "$lib/stores";
import type { DBMessage } from "$lib/types/db";
import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConversationHarness from "../../tests/ConversationHarness.svelte";
import { createUIMessageStream, flush } from "../../tests/ui-message-stream";

vi.mock("svelte-clerk", async () => ({
  Show: (await import("../../tests/mocks/Show.svelte")).default
}));
vi.mock("svelte-clerk/client", () => ({
  useClerkContext: () => ({ user: { id: "user_1", username: "tester", imageUrl: "" } })
}));
vi.mock("$lib/components/EditMessage.svelte", async () => ({
  default: (await import("../../tests/mocks/EditMessageStub.svelte")).default
}));

const { page } = await import("$app/state");

const MODEL = { id: "model-1", name: "Test Model", provider: "openai" };
const ada = { id: "a1", name: "Ada", description: null };
const alan = { id: "a2", name: "Alan", description: null };

type Stream = ReturnType<typeof createUIMessageStream>;

/**
 * The conversation page with a group conversation, where the server's copy
 * changes underneath a running discussion: the first reply saves the first
 * messages and gives the conversation its title, and the page refetches it.
 */
describe("Conversation: an autonomous discussion in a new group conversation", () => {
  const user = userEvent.setup();
  let conversation: ConversationWithMessageMap;
  let turns: Array<{ body: Record<string, unknown>; stream: Stream }>;
  let conversationFetches: number;

  function saved(id: string, role: "user" | "assistant", text: string, agent?: typeof ada) {
    const previous = conversation.messages.at(-1) as unknown as DBMessage | undefined;
    const message = {
      id,
      role,
      parts: [{ type: "text", text }],
      parentId: previous?.id ?? null,
      childIds: [],
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      ...(agent && { metadata: { agentId: agent.id, agentName: agent.name } })
    } as DBMessage;
    if (previous) previous.childIds = [id];
    conversation.messages = [...conversation.messages, message] as never;
    conversation.messageMap = { ...conversation.messageMap, [id]: message };
    conversation.currentNode = id;
  }

  beforeEach(() => {
    turns = [];
    conversationFetches = 0;
    conversation = {
      id: "c1",
      name: "Ada and Alan",
      agentId: null,
      modelId: MODEL.id,
      currentNode: null,
      isImporting: false,
      discussionMode: "autonomous",
      maxAutoTurns: 4,
      participants: [ada, alan],
      model: MODEL,
      messages: [],
      messageMap: {}
    } as unknown as ConversationWithMessageMap;

    page.data = {
      conversation,
      keys: {},
      modelGroups: [
        {
          provider: "openai",
          models: [
            {
              ...MODEL,
              reasoningType: "none",
              deprecated: false,
              supportsImages: true,
              supportsVideo: false
            }
          ],
          deprecatedModels: []
        }
      ]
    };
    page.url = new URL("http://localhost/conversations/c1") as typeof page.url;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/chat") {
          const stream = createUIMessageStream();
          turns.push({ body: JSON.parse(String(init?.body)), stream });
          return stream.response;
        }
        if (url === "/api/conversations/c1") {
          conversationFetches++;
          return Response.json(conversation);
        }
        if (url === "/api/conversations/c1/next-speaker") {
          // Whoever didn't speak last, for as long as the chat keeps asking.
          const last = conversation.messages.at(-1) as unknown as DBMessage | undefined;
          const lastAgent = (last?.metadata as { agentId?: string } | undefined)?.agentId;
          return Response.json({
            agentId: lastAgent === "a1" ? "a2" : "a1",
            reason: "chosen",
            moderatorModel: "gpt-mini"
          });
        }
        if (url.startsWith("/api/agents")) return Response.json({ data: [], meta: {} });
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );
  });

  afterEach(() => {
    cleanup();
    conversationStore.set(null);
    vi.unstubAllGlobals();
  });

  async function reply(index: number, text: string) {
    await waitFor(() => expect(turns.length).toBeGreaterThan(index));
    const { stream } = turns[index];
    stream.push({ type: "start" });
    stream.push({ type: "text-start", id: "t1" });
    stream.push({ type: "text-delta", id: "t1", delta: text });
    stream.push({ type: "text-end", id: "t1" });
    stream.push({ type: "finish" });
    stream.close();
    await flush();
  }

  it("carries on when the first reply names the conversation and it is refetched", async () => {
    render(ConversationHarness);
    await waitFor(() => expect(conversationFetches).toBe(1));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Ada and Alan");

    await user.type(document.querySelector("form textarea")!, "Tabs or spaces?");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].body.agentId).toBe("a1");

    // By the time Ada's reply has streamed, the server has saved the first
    // exchange and titled the conversation.
    saved("db-u1", "user", "Tabs or spaces?");
    saved("db-m1", "assistant", "Tabs.", ada);
    conversation.name = "Tabs Versus Spaces";
    await reply(0, "Tabs.");

    // The page picks up the title, and the discussion goes on regardless.
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Tabs Versus Spaces")
    );
    await waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].body).toMatchObject({ agentId: "a2", conversationId: "c1" });
    const sent = turns[1].body.messages as Array<{ role: string; parts: unknown[] }>;
    expect(sent.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(sent[1].parts).toEqual([expect.objectContaining({ type: "text", text: "Tabs." })]);

    saved("db-m2", "assistant", "Spaces.", alan);
    await reply(1, "Spaces.");
    await waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2].body.agentId).toBe("a1");
    expect(screen.getByText("Tabs.")).toBeInTheDocument();
    expect(screen.getByText("Spaces.")).toBeInTheDocument();
  });
});
