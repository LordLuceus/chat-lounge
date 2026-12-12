import {
  buildTranscript,
  getConversationMessages,
  getMessageSpeaker,
  nextInRotation,
  parseNextSpeaker
} from "$lib/helpers";
import AIService from "$lib/server/ai-service";
import { getApiKey } from "$lib/server/api-keys-service";
import { getConversation } from "$lib/server/conversations-service";
import { getModel } from "$lib/server/models-service";
import { getUser } from "$lib/server/users-service";
import { getUtilityModelId } from "$lib/server/utility-models-service";
import { AIProvider } from "$lib/types/db";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/**
 * Chooses which agent speaks next in a group conversation, for the autonomous
 * discussion mode: a small model reads the recent conversation and names a
 * participant, or hands the conversation back to the user (`agentId: null`).
 * With `required` somebody always speaks, which is what the first turn after
 * the user's message needs. The agent who spoke last is never chosen, and if
 * the model can't be asked or gives no usable answer the discussion stops,
 * or, when somebody must speak, the next agent in speaking order does.
 */
export const POST = (async ({ locals, params, request }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const conversation = await getConversation(userId, params.id!);
  if (!conversation) return error(404, "Conversation not found");

  const { participants } = conversation;
  if (participants.length < 2) return error(400, "Not a group conversation");

  // `newMessage` is the user's message the chat is about to send with the
  // first agent's turn, which is when it gets saved.
  const { required = false, newMessage } = await request.json().catch(() => ({}));
  const pending = typeof newMessage === "string" && newMessage.trim() ? newMessage.trim() : null;

  const messages = getConversationMessages(conversation);
  const last = messages.at(-1);
  const lastSpeaker =
    !pending && last?.role === "assistant"
      ? participants.find((agent) => agent.id === getMessageSpeaker(last)?.agentId)
      : undefined;
  const fallback = required ? (nextInRotation(participants, lastSpeaker?.id) ?? null) : null;

  let chosen = null;
  try {
    const model = conversation.modelId ? await getModel(conversation.modelId) : null;
    const apiKey = model && (await getApiKey(userId, model.provider as AIProvider));
    const user = await getUser(userId);

    if (model && apiKey && user) {
      const userName = user.username.charAt(0).toUpperCase() + user.username.slice(1);
      const transcript = buildTranscript(messages, userName);
      if (pending) transcript.push({ speaker: `${userName} (user)`, content: pending });

      const answer = await new AIService(
        apiKey.provider as AIProvider,
        apiKey.key
      ).chooseNextSpeaker(
        participants,
        transcript,
        await getUtilityModelId(apiKey.provider, model.id),
        userName,
        { required, lastSpeaker: lastSpeaker?.name }
      );
      chosen = parseNextSpeaker(answer, participants);
    }
  } catch (err) {
    console.error("Failed to choose the next speaker:", err);
  }

  if (chosen && chosen.id === lastSpeaker?.id) chosen = null;

  return json({ agentId: (chosen ?? fallback)?.id ?? null });
}) satisfies RequestHandler;
