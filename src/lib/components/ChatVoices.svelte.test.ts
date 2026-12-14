import { conversationStore, selectedVoice, ttsProps, voices } from "$lib/stores";
import type { DBMessage } from "$lib/types/db";
import { cleanup, render, screen, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatHarness from "../../tests/ChatHarness.svelte";

vi.mock("svelte-clerk", async () => ({
  Show: (await import("../../tests/mocks/Show.svelte")).default
}));
vi.mock("svelte-clerk/client", () => ({
  useClerkContext: () => ({ user: { id: "user_1", username: "tester", imageUrl: "" } })
}));
vi.mock("$lib/components/EditMessage.svelte", async () => ({
  default: (await import("../../tests/mocks/EditMessageStub.svelte")).default
}));
// The voice picker itself is not under test.
vi.mock("$lib/components/TtsSettings.svelte", async () => ({
  default: (await import("../../tests/mocks/Empty.svelte")).default
}));

const { page } = await import("$app/state");

const ada = { id: "a1", name: "Ada", description: null, preferredVoiceId: "v-ada" };
const alan = { id: "a2", name: "Alan", description: null, preferredVoiceId: null };
// A voice from somebody else's ElevenLabs account.
const grace = { id: "a3", name: "Grace", description: null, preferredVoiceId: "v-foreign" };

/** A user message, or with `agent` an assistant one ({} for a reply outside a group). */
function message(id: string, text: string, agent?: { id?: string; name?: string }): DBMessage {
  return {
    id,
    role: agent ? "assistant" : "user",
    parts: [{ type: "text", text }],
    parentId: null,
    childIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...(agent?.id && { metadata: { agentId: agent.id, agentName: agent.name } })
  } as DBMessage;
}

describe("Chat reading replies aloud", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    page.data = { keys: { elevenlabs: true } };
    voices.set([
      { voice_id: "v-selected", name: "Rachel" },
      { voice_id: "v-ada", name: "Charlotte" }
    ] as never);
    selectedVoice.set({ value: "v-selected", label: "Rachel" });
    ttsProps.set(null);
  });

  afterEach(() => {
    cleanup();
    conversationStore.set(null);
    voices.set(null);
    selectedVoice.set(undefined);
    ttsProps.set(null);
  });

  async function speak(speaker: string) {
    const region = screen.getByRole("region", { name: `Message from ${speaker}` });
    // The actions follow the message's region.
    const actions = region.nextElementSibling as HTMLElement;
    await user.click(within(actions).getByRole("button", { name: "Speak" }));
    return get(ttsProps)?.voice;
  }

  it("reads each agent's reply in a group with that agent's preferred voice", async () => {
    conversationStore.set({ id: "c1", messages: [], participants: [ada, alan, grace] } as never);
    render(ChatHarness, {
      apiKeys: { elevenlabs: true },
      initialMessages: [
        message("m1", "Hello all"),
        message("m2", "Ada here.", ada),
        message("m3", "Alan here.", alan),
        message("m4", "Grace here.", grace)
      ],
      group: { participants: [ada, alan, grace], discussionMode: "roundTable", maxAutoTurns: 3 }
    });

    expect(await speak("Ada")).toBe("v-ada");
    // No preference, and a preference the user doesn't have: the selected voice.
    expect(await speak("Alan")).toBe("v-selected");
    expect(await speak("Grace")).toBe("v-selected");

    expect(
      screen.getByText(/Read aloud in their own voices:\s+Ada \(Charlotte\)\./)
    ).toHaveTextContent("The other agents use the voice selected above.");
  });

  it("reads a single agent's replies with its preferred voice", async () => {
    render(ChatHarness, {
      apiKeys: { elevenlabs: true },
      agent: ada,
      initialMessages: [message("m1", "Hi"), message("m2", "Hello.", {})]
    });

    await user.click(screen.getByRole("button", { name: "Speak" }));
    expect(get(ttsProps)?.voice).toBe("v-ada");
    expect(
      screen.getByText(/Ada's replies are read aloud in its preferred voice, Charlotte/)
    ).toBeInTheDocument();
  });

  it("uses the selected voice without an agent", async () => {
    render(ChatHarness, {
      apiKeys: { elevenlabs: true },
      initialMessages: [message("m1", "Hi"), message("m2", "Hello.", {})]
    });

    await user.click(screen.getByRole("button", { name: "Speak" }));
    expect(get(ttsProps)?.voice).toBe("v-selected");
  });
});
