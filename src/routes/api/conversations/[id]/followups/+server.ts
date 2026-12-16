import { getConversationMessages } from "$lib/helpers";
import AIService from "$lib/server/ai-service";
import { getChatKey } from "$lib/server/api-keys-service";
import { getConversation } from "$lib/server/conversations-service";
import { getModel } from "$lib/server/models-service";
import { getUtilityModelId } from "$lib/server/utility-models-service";
import { AIProvider } from "$lib/types/db";
import { error, json, type RequestHandler } from "@sveltejs/kit";

export const POST = (async ({ locals, params }) => {
  const { userId } = locals.auth();
  if (!userId) {
    return error(401, "Unauthorized");
  }
  const conversationId = params.id;

  if (!conversationId) return error(400, "Conversation ID is required");

  const conversation = await getConversation(userId, conversationId);
  if (!conversation) {
    return error(404, "Conversation not found");
  }

  if (!conversation.modelId) {
    return error(400, "Conversation does not have a model associated with it");
  }

  const model = await getModel(conversation.modelId);
  if (!model) {
    return error(404, "Model not found");
  }

  const apiKey = await getChatKey(userId, model.provider as AIProvider);
  if (!apiKey) {
    return error(404, "API key not found");
  }

  const aiService = new AIService(model.provider as AIProvider, apiKey.key, apiKey.oauth);
  const context = getConversationMessages(conversation);

  const followupModelId = await getUtilityModelId(apiKey.provider, model.id, apiKey.oauth);

  const suggestions = await aiService.generateFollowUps(context, followupModelId);

  return json(suggestions);
}) satisfies RequestHandler;
