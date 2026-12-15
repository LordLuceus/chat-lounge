import type { UIMessage } from "ai";
import { formatMessageContent } from "./conversation-helpers";

/**
 * Multi-agent ("group") conversations: several agents take part in one
 * conversation and reply to the user and to each other. Each reply is its own
 * assistant message, written by one agent, and its own request to /api/chat.
 */

/** How it is decided who speaks after the user's message. */
export const DISCUSSION_MODES = ["roundTable", "autonomous"] as const;
export type DiscussionMode = (typeof DISCUSSION_MODES)[number];

export const MIN_GROUP_AGENTS = 2;
export const MAX_GROUP_AGENTS = 6;

export const MIN_AUTO_TURNS = 1;
export const MAX_AUTO_TURNS = 20;
export const DEFAULT_AUTO_TURNS = 6;

export interface GroupParticipant {
  id: string;
  name: string;
  description?: string | null;
  /** ElevenLabs voice ID the user has chosen to have the agent's replies read aloud with. */
  preferredVoiceId?: string | null;
}

/** Who wrote an assistant message; kept in the message's metadata. */
export interface MessageSpeaker {
  agentId: string;
  agentName: string;
}

export function isDiscussionMode(value: unknown): value is DiscussionMode {
  return DISCUSSION_MODES.includes(value as DiscussionMode);
}

export function clampAutoTurns(value: unknown): number {
  const turns = Math.round(Number(value));
  if (!Number.isFinite(turns)) return DEFAULT_AUTO_TURNS;
  return Math.min(MAX_AUTO_TURNS, Math.max(MIN_AUTO_TURNS, turns));
}

export function speakerMetadata(agent: { id: string; name: string }): MessageSpeaker {
  return { agentId: agent.id, agentName: agent.name };
}

export function getMessageSpeaker(message: { metadata?: unknown }): MessageSpeaker | undefined {
  const metadata = message.metadata as Partial<MessageSpeaker> | null | undefined;
  if (!metadata || typeof metadata !== "object") return undefined;
  if (typeof metadata.agentId !== "string" || typeof metadata.agentName !== "string") {
    return undefined;
  }
  return { agentId: metadata.agentId, agentName: metadata.agentName };
}

/** The agent's reply placeholder the chat adds before asking an agent to speak. */
export function isEmptyAssistantMessage(message: { role: string; parts?: unknown[] } | undefined) {
  return message?.role === "assistant" && (message.parts?.length ?? 0) === 0;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * The agents a message addresses with `@Name`, in the order they are first
 * mentioned. The full name always works; the first word of a name works when
 * no other participant's name starts with it. `@all` and `@everyone` address
 * every participant.
 */
export function findMentionedAgents<T extends GroupParticipant>(
  text: string,
  participants: T[]
): T[] {
  const lower = text.toLowerCase();
  const handles: Array<{ handle: string; agents: T[] }> = [
    { handle: "all", agents: participants },
    { handle: "everyone", agents: participants }
  ];

  const firstWords = new Map<string, T[]>();
  for (const agent of participants) {
    const name = agent.name.trim().toLowerCase();
    if (!name) continue;
    handles.push({ handle: name, agents: [agent] });
    const first = name.split(/\s+/)[0];
    firstWords.set(first, [...(firstWords.get(first) ?? []), agent]);
  }
  for (const [first, agents] of firstWords) {
    if (agents.length === 1 && first !== agents[0].name.trim().toLowerCase()) {
      handles.push({ handle: first, agents });
    }
  }
  // Longest first, so "@Ada Lovelace" isn't read as "@Ada".
  handles.sort((a, b) => b.handle.length - a.handle.length);

  const mentioned: T[] = [];
  for (let at = lower.indexOf("@"); at !== -1; at = lower.indexOf("@", at + 1)) {
    // An @ inside a word is an email address or similar, not a mention.
    if (at > 0 && WORD_CHAR.test(lower[at - 1])) continue;
    const match = handles.find(({ handle }) => {
      if (!lower.startsWith(handle, at + 1)) return false;
      const next = lower[at + 1 + handle.length];
      return next === undefined || !WORD_CHAR.test(next);
    });
    for (const agent of match?.agents ?? []) {
      if (!mentioned.includes(agent)) mentioned.push(agent);
    }
  }
  return mentioned;
}

/** The participant after the last speaker in speaking order (the first if nobody has spoken). */
export function nextInRotation<T extends GroupParticipant>(
  participants: T[],
  lastSpeakerId?: string | null
): T | undefined {
  const index = participants.findIndex((agent) => agent.id === lastSpeakerId);
  return participants[(index + 1) % participants.length];
}

const attribute = (value: string) => value.replaceAll('"', "'").replace(/[\r\n<>]/g, " ");

/**
 * The conversation as one agent sees it. Models know two roles, so the
 * agent's own messages stay assistant messages and everything else (the user
 * and the other agents) becomes user-role content labelled with its speaker.
 * Other agents' messages are reduced to their text: their reasoning and tool
 * calls belong to them. Neighbouring user-role messages are merged, as some
 * providers want strictly alternating roles, and the result always ends with
 * a user-role note saying whose turn it is, so an agent can speak twice in a
 * row or open a conversation.
 */
export function buildSpeakerView(
  messages: UIMessage[],
  speaker: { id: string; name: string },
  userName: string
): UIMessage[] {
  const view: UIMessage[] = [];

  const pushUserParts = (id: string, parts: UIMessage["parts"]) => {
    const last = view.at(-1);
    if (last?.role === "user") {
      view[view.length - 1] = { ...last, parts: [...last.parts, ...parts] };
    } else {
      view.push({ id, role: "user", parts });
    }
  };

  for (const message of messages) {
    if (message.role === "assistant") {
      const author = getMessageSpeaker(message);
      if (author?.agentId === speaker.id) {
        if (message.parts.length > 0) view.push(message);
        continue;
      }
      const content = formatMessageContent(message.parts).trim();
      if (!content) continue;
      const name = attribute(author?.agentName ?? "Another assistant");
      pushUserParts(message.id, [
        { type: "text", text: `<turn speaker="${name}">\n${content}\n</turn>` }
      ]);
    } else if (message.role === "user") {
      pushUserParts(message.id, [
        { type: "text", text: `<turn speaker="${attribute(userName)}" role="user">` },
        ...message.parts,
        { type: "text", text: "</turn>" }
      ]);
    } else {
      view.push(message);
    }
  }

  pushUserParts(`turn-${speaker.id}`, [
    {
      type: "text",
      text: `<system_note>It is now ${speaker.name}'s turn to speak. Reply as ${speaker.name} only.</system_note>`
    }
  ]);

  return view;
}

/** Fills in the group conversation section of an agent's system prompt. */
export function buildGroupPrompt(
  template: string,
  speaker: { id: string; name: string },
  participants: GroupParticipant[],
  userName: string
): string {
  const others = participants
    .filter((agent) => agent.id !== speaker.id)
    .map((agent) =>
      agent.description?.trim() ? `- ${agent.name}: ${agent.description.trim()}` : `- ${agent.name}`
    )
    .join("\n");

  return template
    .trim()
    .replaceAll("{{participants}}", others || "- (nobody else yet)")
    .replaceAll("{{name}}", speaker.name)
    .replaceAll("{{user}}", userName);
}

export interface TranscriptEntry {
  speaker: string;
  content: string;
}

/** The tail of a conversation as speaker and text, for choosing who speaks next. */
export function buildTranscript(
  messages: Array<Pick<UIMessage, "role" | "parts" | "metadata">>,
  userName: string,
  { limit = 12, maxChars = 1500 }: { limit?: number; maxChars?: number } = {}
): TranscriptEntry[] {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .slice(-limit)
    .map((message) => {
      const content = formatMessageContent(message.parts).trim();
      return {
        speaker:
          message.role === "user"
            ? `${userName} (user)`
            : (getMessageSpeaker(message)?.agentName ?? "Assistant"),
        content: content.length > maxChars ? `${content.slice(0, maxChars)}…` : content
      };
    })
    .filter((entry) => entry.content);
}

/** The reply that hands the conversation back to the user. */
export const NEXT_SPEAKER_USER = "USER";

export function buildNextSpeakerPrompt(
  participants: GroupParticipant[],
  transcript: TranscriptEntry[],
  userName: string,
  {
    required = false,
    lastSpeaker,
    structured = false
  }: { required?: boolean; lastSpeaker?: string; structured?: boolean } = {}
): string {
  const roster = participants
    .map((agent) =>
      agent.description?.trim() ? `- ${agent.name}: ${agent.description.trim()}` : `- ${agent.name}`
    )
    .join("\n");
  const history = transcript.length
    ? transcript.map(({ speaker, content }) => `[${speaker}]\n${content}`).join("\n\n")
    : "(nothing has been said yet)";

  const rules = [
    "Pick the participant with the most reason to speak now: someone who was addressed or asked a question, whose expertise fits, who would add something new or disagree, or who hasn't spoken for a while.",
    lastSpeaker && `${lastSpeaker} has just spoken and can't be picked.`,
    !required &&
      `Answer ${NEXT_SPEAKER_USER} only when the discussion has reached a natural stopping point, the participants are waiting for ${userName} to answer or decide something, or they have started repeating themselves.`,
    !required &&
      `Don't answer ${NEXT_SPEAKER_USER} before the other participants have had a chance to respond to ${userName}'s latest message, unless it was clearly meant for one participant only.`
  ].filter(Boolean);

  return [
    `You are moderating a group conversation between a user (${userName}) and several AI participants. Decide who should speak next.`,
    `Participants:\n${roster}`,
    `Recent conversation:\n\n${history}`,
    `Rules:\n${rules.map((rule) => `- ${rule}`).join("\n")}`,
    // With structured output the schema carries the format of the answer.
    structured
      ? `Name the next speaker${required ? "" : ` (or ${NEXT_SPEAKER_USER})`} and give your reason in one short sentence.`
      : `Reply with only the exact name of one participant${required ? "" : `, or ${NEXT_SPEAKER_USER}`}. No other text.`
  ].join("\n\n");
}

/**
 * The answers the moderator may give: each participant's name, except the
 * agent who has just spoken, and USER unless somebody has to speak.
 */
export function nextSpeakerOptions(
  participants: GroupParticipant[],
  { required = false, lastSpeaker }: { required?: boolean; lastSpeaker?: string } = {}
): string[] {
  const names = participants
    .map((agent) => agent.name.trim())
    .filter((name) => name && name !== lastSpeaker?.trim());
  return [...new Set(required ? names : [...names, NEXT_SPEAKER_USER])];
}

/** The moderator's reason as one line of modest length, for showing in the chat. */
export function tidyModeratorReason(reason: unknown): string | undefined {
  if (typeof reason !== "string") return undefined;
  const line = reason.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > 240 ? `${line.slice(0, 239)}…` : line;
}

export type NextSpeakerAnswer<T extends GroupParticipant> =
  | { kind: "agent"; agent: T }
  /** The moderator handed the conversation back to the user. */
  | { kind: "user" }
  /** No usable answer: nobody named, or more than one. */
  | { kind: "unclear" };

/**
 * Reads the moderator's answer. Only an answer that is exactly USER hands the
 * conversation back; anything that doesn't name one participant is unclear,
 * which is not a decision to stop.
 */
export function parseNextSpeaker<T extends GroupParticipant>(
  answer: string,
  participants: T[]
): NextSpeakerAnswer<T> {
  const cleaned = answer
    .trim()
    .replace(/^[\s"'“”`*[\]@-]+|[\s"'“”`*[\].!-]+$/g, "")
    .toLowerCase();
  if (cleaned === NEXT_SPEAKER_USER.toLowerCase()) return { kind: "user" };

  const exact = participants.find((agent) => agent.name.trim().toLowerCase() === cleaned);
  if (exact) return { kind: "agent", agent: exact };

  // A chattier answer ("Next: Ada") still counts when it names exactly one participant.
  const named = participants.filter(
    (agent) => cleaned && cleaned.includes(agent.name.trim().toLowerCase())
  );
  return named.length === 1 ? { kind: "agent", agent: named[0] } : { kind: "unclear" };
}

/**
 * How the next speaker was arrived at: `chosen` by the moderator model,
 * `handed_back` to the user by it, or `rotation`, the next agent in speaking
 * order because the moderator couldn't be asked or gave no usable answer.
 */
export type NextSpeakerReason = "chosen" | "handed_back" | "rotation";

export interface NextSpeakerResult {
  agentId: string | null;
  reason: NextSpeakerReason;
  /** The model that was asked, when one was. */
  moderatorModel?: string;
  /** The moderator's own one-sentence reason, when it gave one. */
  moderatorReason?: string;
}

/** A default name for a new group conversation, until it gets a generated title. */
export function groupConversationName(participants: Array<{ name: string }>): string {
  const names = participants.map((agent) => agent.name);
  const name =
    names.length <= 2
      ? names.join(" and ")
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return name.length > 255 ? `${name.slice(0, 254)}…` : name || "New Chat";
}
