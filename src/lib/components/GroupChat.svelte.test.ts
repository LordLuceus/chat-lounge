import { conversationStore } from "$lib/stores";
import type { DBMessage } from "$lib/types/db";
import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatHarness from "../../tests/ChatHarness.svelte";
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

const ada = { id: "a1", name: "Ada", description: null };
const alan = { id: "a2", name: "Alan", description: null };
const grace = { id: "a3", name: "Grace", description: null };

type Stream = ReturnType<typeof createUIMessageStream>;
interface SentMessage {
  role: string;
  parts: Array<{ type: string; text?: string }>;
  metadata?: { agentId: string; agentName: string };
}

describe("Chat in a group conversation", () => {
  const user = userEvent.setup();
  /** One hand-driven stream per /api/chat request, in the order they were made. */
  let turns: Array<{ body: Record<string, unknown>; stream: Stream }>;
  let nextSpeakers: Array<string | null>;
  let nextSpeakerRequests: Array<Record<string, unknown>>;

  beforeEach(() => {
    turns = [];
    nextSpeakers = [];
    nextSpeakerRequests = [];
    page.data = { keys: {} };
    page.url = new URL("http://localhost/conversations/c1") as typeof page.url;
    conversationStore.set({
      id: "c1",
      messages: [],
      participants: [ada, alan, grace]
    } as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url === "/api/chat") {
          const stream = createUIMessageStream();
          turns.push({ body, stream });
          return stream.response;
        }
        if (url === "/api/conversations/c1/next-speaker") {
          nextSpeakerRequests.push(body);
          return Response.json({ agentId: nextSpeakers.shift() ?? null });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );
  });

  afterEach(() => {
    cleanup();
    conversationStore.set(null);
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function renderGroup(
    discussionMode: "roundTable" | "autonomous" = "roundTable",
    initialMessages?: DBMessage[]
  ) {
    return render(ChatHarness, {
      initialMessages,
      group: { participants: [ada, alan, grace], discussionMode, maxAutoTurns: 3 }
    });
  }

  const chatInput = () => document.querySelector("form textarea") as HTMLTextAreaElement;

  async function send(text: string) {
    await user.type(chatInput(), text);
    await user.keyboard("{Enter}");
  }

  /** Waits for the nth turn's request, then streams and finishes its reply. */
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

  const sentMessages = (index: number) => turns[index].body.messages as SentMessage[];
  const idle = () =>
    waitFor(() =>
      expect(screen.queryByRole("button", { name: "Stop generating" })).not.toBeInTheDocument()
    );

  it("gives every agent a turn in order, each seeing the replies before it", async () => {
    renderGroup();
    expect(chatInput().placeholder).toContain("Message the group");

    await send("What is a good first language?");
    await waitFor(() => expect(turns).toHaveLength(1));

    // Ada's turn: the user's message, then the empty message her reply streams into.
    expect(turns[0].body).toMatchObject({
      agentId: "a1",
      conversationId: "c1",
      modelId: "model-1",
      thinkingPreferred: false
    });
    expect(sentMessages(0).map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(sentMessages(0)[1]).toMatchObject({
      parts: [],
      metadata: { agentId: "a1", agentName: "Ada" }
    });
    expect(screen.getByText("Ada is replying…")).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "Stop generating" })).toBeInTheDocument();

    await reply(0, "Python.");
    await reply(1, "I'd say Scheme.");

    // Alan saw Ada's reply as a message of its own, labelled as hers.
    expect(turns[1].body).toMatchObject({ agentId: "a2" });
    expect(sentMessages(1).slice(0, 2)).toMatchObject([
      { role: "user", parts: [{ type: "text", text: "What is a good first language?" }] },
      {
        role: "assistant",
        parts: [{ type: "text", text: "Python." }],
        metadata: { agentId: "a1", agentName: "Ada" }
      }
    ]);

    await reply(2, "COBOL, obviously.");
    await idle();

    expect(turns.map((turn) => turn.body.agentId)).toEqual(["a1", "a2", "a3"]);
    expect(sentMessages(2).map((m) => m.metadata?.agentName)).toEqual([
      undefined,
      "Ada",
      "Alan",
      "Grace"
    ]);

    // Three separate replies, each labelled with its agent.
    expect(screen.getByRole("region", { name: "Message from Ada" })).toHaveTextContent("Python.");
    expect(screen.getByRole("region", { name: "Message from Alan" })).toHaveTextContent("Scheme");
    expect(screen.getByRole("region", { name: "Message from Grace" })).toHaveTextContent("COBOL");
    expect(nextSpeakerRequests).toHaveLength(0);
  });

  it("only gives a turn to the agents a message mentions", async () => {
    renderGroup();
    await send("@Grace and @alan, your view?");
    await reply(0, "Compilers.");
    await reply(1, "Machines.");
    await idle();

    expect(turns.map((turn) => turn.body.agentId)).toEqual(["a3", "a2"]);
  });

  it("lets one agent speak again and regenerates only the last reply", async () => {
    renderGroup();
    await send("@Ada hello");
    await reply(0, "Hello!");
    await idle();

    await user.click(screen.getByRole("button", { name: "Let Alan speak" }));
    await reply(1, "Hello from me too.");
    await idle();
    expect(turns[1].body).toMatchObject({ agentId: "a2" });
    expect(turns[1].body.regenerate).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await reply(2, "Good day.");
    await idle();

    expect(turns[2].body).toMatchObject({ agentId: "a2", regenerate: true });
    // Alan's first attempt is gone from what was sent; Ada's reply is still there.
    expect(sentMessages(2).map((m) => m.parts[0]?.text)).toEqual([
      "@Ada hello",
      "Hello!",
      undefined
    ]);
    expect(screen.queryByText("Hello from me too.")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Message from Alan" })).toHaveTextContent(
      "Good day."
    );
  });

  it("stops the round when the user stops a reply", async () => {
    renderGroup();
    await send("Go");
    await waitFor(() => expect(turns).toHaveLength(1));
    turns[0].stream.push({ type: "start" });
    turns[0].stream.push({ type: "text-start", id: "t1" });
    turns[0].stream.push({ type: "text-delta", id: "t1", delta: "Well" });
    await flush();

    await user.click(screen.getByRole("button", { name: "Stop generating" }));
    await idle();
    await flush();

    expect(turns).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Let Alan speak" })).toBeInTheDocument();
  });

  it("offers to retry from the agent whose turn failed", async () => {
    renderGroup();
    await send("Go");
    await reply(0, "First.");
    await waitFor(() => expect(turns).toHaveLength(2));
    turns[1].stream.push({ type: "error", errorText: "Rate limited" });
    turns[1].stream.close();
    await idle();

    expect(screen.getByText("Rate limited")).toBeInTheDocument();
    expect(turns).toHaveLength(2);
    // The failed turn's empty placeholder is gone.
    expect(screen.queryByRole("region", { name: "Message from Alan" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await reply(2, "Second.");
    await reply(3, "Third.");
    await idle();

    expect(turns.map((turn) => turn.body.agentId)).toEqual(["a1", "a2", "a2", "a3"]);
    expect(sentMessages(3).map((m) => m.metadata?.agentName)).toEqual([
      undefined,
      "Ada",
      "Alan",
      "Grace"
    ]);
  });

  describe("autonomous discussion", () => {
    it("lets the server pick each speaker until it hands back to the user", async () => {
      nextSpeakers = ["a2", "a1", null];
      renderGroup("autonomous");

      await send("Debate tabs versus spaces");
      await reply(0, "Tabs.");
      await reply(1, "Spaces.");
      await idle();

      expect(turns.map((turn) => turn.body.agentId)).toEqual(["a2", "a1"]);
      // Somebody has to answer the user; after that the discussion may end.
      expect(nextSpeakerRequests).toEqual([
        { required: true, newMessage: "Debate tabs versus spaces" },
        { required: false },
        { required: false }
      ]);
    });

    it("starts with mentioned agents and stops at the turn limit", async () => {
      nextSpeakers = ["a1", "a2", "a1", "a2"];
      renderGroup("autonomous");

      await send("@Grace kick us off");
      await reply(0, "One.");
      await reply(1, "Two.");
      await reply(2, "Three.");
      await idle();
      await flush();

      // maxAutoTurns is 3: Grace was mentioned, then two picked speakers.
      expect(turns.map((turn) => turn.body.agentId)).toEqual(["a3", "a1", "a2"]);
      expect(nextSpeakerRequests).toHaveLength(2);

      await user.click(screen.getByRole("button", { name: "Continue discussion" }));
      await reply(3, "Four.");
      await waitFor(() => expect(nextSpeakerRequests).toHaveLength(4));
      expect(nextSpeakerRequests[2]).toEqual({ required: true });
    });
  });
});
