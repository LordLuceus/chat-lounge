import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  buildGroupPrompt,
  buildNextSpeakerPrompt,
  buildSpeakerView,
  buildTranscript,
  clampAutoTurns,
  findMentionedAgents,
  getMessageSpeaker,
  groupConversationName,
  isEmptyAssistantMessage,
  nextInRotation,
  nextSpeakerOptions,
  parseNextSpeaker,
  speakerMetadata,
  tidyModeratorReason
} from "./group-chat";

const ada = { id: "a1", name: "Ada Lovelace", description: "Mathematician" };
const alan = { id: "a2", name: "Alan", description: null };
const adam = { id: "a3", name: "Ada Smith" };
const group = [ada, alan];

const text = (value: string) => [{ type: "text" as const, text: value }];
const userMessage = (id: string, value: string): UIMessage => ({
  id,
  role: "user",
  parts: text(value)
});
const reply = (id: string, agent: { id: string; name: string } | null, value: string) =>
  ({
    id,
    role: "assistant",
    parts: text(value),
    ...(agent && { metadata: speakerMetadata(agent) })
  }) as UIMessage;

describe("message speakers", () => {
  it("reads the agent from a message's metadata", () => {
    expect(getMessageSpeaker(reply("m1", ada, "Hi"))).toEqual({
      agentId: "a1",
      agentName: "Ada Lovelace"
    });
    expect(getMessageSpeaker({})).toBeUndefined();
    expect(getMessageSpeaker({ metadata: { agentId: 3 } })).toBeUndefined();
    expect(getMessageSpeaker({ metadata: "Ada" })).toBeUndefined();
  });

  it("recognises the empty placeholder of a turn that hasn't started", () => {
    expect(isEmptyAssistantMessage({ role: "assistant", parts: [] })).toBe(true);
    expect(isEmptyAssistantMessage({ role: "assistant", parts: text("Hi") })).toBe(false);
    expect(isEmptyAssistantMessage({ role: "user", parts: [] })).toBe(false);
    expect(isEmptyAssistantMessage(undefined)).toBe(false);
  });
});

describe("findMentionedAgents", () => {
  it("finds agents by full name or unambiguous first name, in the order mentioned", () => {
    expect(findMentionedAgents("@alan what do you think? And @Ada Lovelace?", group)).toEqual([
      alan,
      ada
    ]);
    expect(findMentionedAgents("@ada, go on", group)).toEqual([ada]);
    expect(findMentionedAgents("@Alan @alan", group)).toEqual([alan]);
  });

  it("needs the full name when a first name is shared", () => {
    expect(findMentionedAgents("@Ada?", [ada, adam])).toEqual([]);
    expect(findMentionedAgents("@Ada Smith?", [ada, adam])).toEqual([adam]);
  });

  it("ignores email addresses, longer words and unknown names", () => {
    expect(findMentionedAgents("mail me@alan.example", group)).toEqual([]);
    expect(findMentionedAgents("@Alanis sings", group)).toEqual([]);
    expect(findMentionedAgents("@Grace hello", group)).toEqual([]);
    expect(findMentionedAgents("no mentions", group)).toEqual([]);
  });

  it("addresses everyone with @all or @everyone", () => {
    expect(findMentionedAgents("@all thoughts?", group)).toEqual(group);
    expect(findMentionedAgents("Thoughts, @everyone?", group)).toEqual(group);
  });
});

describe("nextInRotation", () => {
  it("moves on from the last speaker and wraps around", () => {
    expect(nextInRotation(group, "a1")).toBe(alan);
    expect(nextInRotation(group, "a2")).toBe(ada);
    expect(nextInRotation(group, undefined)).toBe(ada);
    expect(nextInRotation(group, "gone")).toBe(ada);
  });
});

describe("buildSpeakerView", () => {
  const conversation = [
    userMessage("u1", "Is P equal to NP?"),
    reply("m1", ada, "I doubt it."),
    reply("m2", alan, "Nobody knows."),
    userMessage("u2", "Go on.")
  ];

  it("keeps the speaker's own replies and labels everyone else's as user content", () => {
    const view = buildSpeakerView(conversation, ada, "Tess");

    expect(view.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(view[0].parts).toEqual([
      { type: "text", text: '<turn speaker="Tess" role="user">' },
      { type: "text", text: "Is P equal to NP?" },
      { type: "text", text: "</turn>" }
    ]);
    expect(view[1]).toBe(conversation[1]);
    // Alan's reply, the user's next message and the turn note merge into one user message.
    expect(view[2].parts).toEqual([
      { type: "text", text: '<turn speaker="Alan">\nNobody knows.\n</turn>' },
      { type: "text", text: '<turn speaker="Tess" role="user">' },
      { type: "text", text: "Go on." },
      { type: "text", text: "</turn>" },
      {
        type: "text",
        text: "<system_note>It is now Ada Lovelace's turn to speak. Reply as Ada Lovelace only.</system_note>"
      }
    ]);
  });

  it("always ends on a user-role turn note, even after the speaker's own reply", () => {
    const view = buildSpeakerView([reply("m1", ada, "First.")], ada, "Tess");
    expect(view.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(buildSpeakerView([], alan, "Tess")).toMatchObject([
      { role: "user", parts: [{ text: expect.stringContaining("Alan's turn") }] }
    ]);
  });

  it("reduces other agents' replies to their text and skips empty ones", () => {
    const other = {
      id: "m1",
      role: "assistant",
      metadata: speakerMetadata(alan),
      parts: [
        { type: "reasoning", text: "thinking hard" },
        { type: "text", text: "Done." }
      ]
    } as UIMessage;
    const unlabelled = reply("m2", null, "Legacy reply");
    const empty = { ...reply("m3", alan, ""), parts: [] } as UIMessage;

    const view = buildSpeakerView([other, unlabelled, empty], ada, 'Te"ss');
    expect(view).toHaveLength(1);
    expect(view[0].parts.map((part) => (part as { text: string }).text)).toEqual([
      '<turn speaker="Alan">\nDone.\n</turn>',
      '<turn speaker="Another assistant">\nLegacy reply\n</turn>',
      expect.stringContaining("<system_note>")
    ]);
  });
});

describe("buildGroupPrompt", () => {
  it("names the speaker, the user and the other participants", () => {
    const prompt = buildGroupPrompt(
      "You are {{name}} with {{user}}.\n{{participants}}\n",
      ada,
      [ada, alan, { ...adam, description: " Carpenter " }],
      "Tess"
    );
    expect(prompt).toBe("You are Ada Lovelace with Tess.\n- Alan\n- Ada Smith: Carpenter");
  });
});

describe("choosing the next speaker", () => {
  it("builds a transcript of the recent conversation with speakers", () => {
    const transcript = buildTranscript(
      [userMessage("u1", "Hello"), reply("m1", ada, "x".repeat(20)), reply("m2", null, "Hi")],
      "Tess",
      { limit: 2, maxChars: 10 }
    );
    expect(transcript).toEqual([
      { speaker: "Ada Lovelace", content: `${"x".repeat(10)}…` },
      { speaker: "Assistant", content: "Hi" }
    ]);
  });

  it("offers the user as an answer unless somebody has to speak", () => {
    const transcript = [{ speaker: "Tess (user)", content: "Hello" }];
    const optional = buildNextSpeakerPrompt(group, transcript, "Tess", { lastSpeaker: "Alan" });
    expect(optional).toContain("- Ada Lovelace: Mathematician");
    expect(optional).toContain("[Tess (user)]\nHello");
    expect(optional).toContain("Alan has just spoken and can't be picked.");
    expect(optional).toContain("or USER");
    expect(optional).toContain("Don't answer USER before the other participants");

    const required = buildNextSpeakerPrompt(group, [], "Tess", { required: true });
    expect(required).not.toContain("USER");
    expect(required).toContain("(nothing has been said yet)");
  });

  it("lists the answers a structured choice may give", () => {
    expect(nextSpeakerOptions(group)).toEqual(["Ada Lovelace", "Alan", "USER"]);
    expect(nextSpeakerOptions(group, { lastSpeaker: "Alan" })).toEqual(["Ada Lovelace", "USER"]);
    expect(nextSpeakerOptions(group, { required: true, lastSpeaker: "Alan" })).toEqual([
      "Ada Lovelace"
    ]);
    // Agents that share a name are one option.
    expect(nextSpeakerOptions([alan, { id: "a9", name: "Alan" }], { required: true })).toEqual([
      "Alan"
    ]);

    const structured = buildNextSpeakerPrompt(group, [], "Tess", { structured: true });
    expect(structured).toContain("Name the next speaker (or USER) and give your reason");
    expect(structured).not.toContain("No other text");
  });

  it("tidies the moderator's reason for display", () => {
    expect(tidyModeratorReason("  Alan was\n asked. ")).toBe("Alan was asked.");
    expect(tidyModeratorReason("x".repeat(300))).toHaveLength(240);
    expect(tidyModeratorReason("   ")).toBeUndefined();
    expect(tidyModeratorReason(undefined)).toBeUndefined();
  });

  it("reads the moderator's answer", () => {
    expect(parseNextSpeaker("Alan", group)).toEqual({ kind: "agent", agent: alan });
    expect(parseNextSpeaker(' **"ada lovelace".** ', group)).toEqual({ kind: "agent", agent: ada });
    expect(parseNextSpeaker("Next speaker: Alan", group)).toEqual({ kind: "agent", agent: alan });
    expect(parseNextSpeaker("USER", group)).toEqual({ kind: "user" });
    expect(parseNextSpeaker(" user. ", group)).toEqual({ kind: "user" });
    // Anything else is not a decision to stop.
    expect(parseNextSpeaker("", group)).toEqual({ kind: "unclear" });
    expect(parseNextSpeaker("Grace", group)).toEqual({ kind: "unclear" });
    expect(parseNextSpeaker("Alan or Ada Lovelace", group)).toEqual({ kind: "unclear" });
    expect(parseNextSpeaker("The user should weigh in", group)).toEqual({ kind: "unclear" });
  });
});

describe("settings", () => {
  it("keeps the turn limit within bounds", () => {
    expect(clampAutoTurns(4)).toBe(4);
    expect(clampAutoTurns("8")).toBe(8);
    expect(clampAutoTurns(0)).toBe(1);
    expect(clampAutoTurns(500)).toBe(20);
    expect(clampAutoTurns("lots")).toBe(6);
  });

  it("names a new group conversation after its agents", () => {
    expect(groupConversationName([ada, alan])).toBe("Ada Lovelace and Alan");
    expect(groupConversationName([ada, alan, adam])).toBe("Ada Lovelace, Alan and Ada Smith");
  });
});
