import {
  buildTranscript,
  getConversationMessages,
  getMessageSpeaker,
  nextInRotation,
  parseNextSpeaker,
  tidyModeratorReason,
  type NextSpeakerResult
} from "$lib/helpers";
import AIService from "$lib/server/ai-service";
import { getChatKey } from "$lib/server/api-keys-service";
import { getConversation } from "$lib/server/conversations-service";
import { getModel } from "$lib/server/models-service";
import { getUser } from "$lib/server/users-service";
import { getUtilityModelId } from "$lib/server/utility-models-service";
import { AIProvider } from "$lib/types/db";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/**
 * Chooses which agent speaks next in a group conversation, for the autonomous
 * discussion mode. A small "moderator" model reads the recent conversation and
 * names a participant, or hands the conversation back to the user
 * (`agentId: null`, reason `handed_back`), with a one-sentence reason where it
 * can give a structured answer: the utility model of the provider of the
 * conversation's model, whatever models the agents themselves use.
 *
 * Only that explicit answer ends a discussion. When the moderator can't be
 * asked (no model or key), fails, gives no usable answer or names the agent
 * who has just spoken, the next agent in speaking order goes (reason
 * `rotation`); the chat's turn limit bounds the discussion either way. With
 * `required` somebody always speaks, which is what the first turn after the
 * user's message needs.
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
  const inRotation = nextInRotation(participants, lastSpeaker?.id);

  let result: NextSpeakerResult = { agentId: inRotation?.id ?? null, reason: "rotation" };
  try {
    const model = conversation.modelId ? await getModel(conversation.modelId) : null;
    const apiKey = model && (await getChatKey(userId, model.provider as AIProvider));
    const user = await getUser(userId);

    if (model && apiKey && user) {
      const userName = user.username.charAt(0).toUpperCase() + user.username.slice(1);
      const transcript = buildTranscript(messages, userName);
      if (pending) transcript.push({ speaker: `${userName} (user)`, content: pending });

      const moderatorModel = await getUtilityModelId(apiKey.provider, model.id, apiKey.oauth);
      result.moderatorModel = moderatorModel;

      const { next, reason } = await new AIService(
        apiKey.provider as AIProvider,
        apiKey.key,
        apiKey.oauth
      ).chooseNextSpeaker(participants, transcript, moderatorModel, userName, {
        required,
        lastSpeaker: lastSpeaker?.name
      });
      const answer = parseNextSpeaker(next, participants);
      const moderatorReason = tidyModeratorReason(reason);

      if (answer.kind === "agent" && answer.agent.id !== lastSpeaker?.id) {
        result = { agentId: answer.agent.id, reason: "chosen", moderatorModel, moderatorReason };
      } else if (answer.kind === "user" && !required) {
        result = { agentId: null, reason: "handed_back", moderatorModel, moderatorReason };
      }
    }
  } catch (err) {
    console.error("Failed to choose the next speaker:", err);
  }

  return json(result);
}) satisfies RequestHandler;
