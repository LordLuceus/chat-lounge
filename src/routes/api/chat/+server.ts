import { getAgent, updateLastUsed } from "$lib/server/agents-service";
import AIService, { type GroupTurn } from "$lib/server/ai-service";
import { subscriptionProviders, subscriptionToken } from "$lib/server/subscription-oauth";
import { getApiKeys } from "$lib/server/api-keys-service";
import { getConversation, updateConversation } from "$lib/server/conversations-service";
import { isEmptyAssistantMessage } from "$lib/helpers/group-chat";
import { isYouTubeUrl } from "$lib/helpers/youtube";
import { selectImageModel } from "$lib/server/image-models";
import { getEnabledMcpServers } from "$lib/server/mcp-servers-service";
import { getModel } from "$lib/server/models-service";
import { getPresignedUrl } from "$lib/server/r2-storage";
import { getUser } from "$lib/server/users-service";
import { AIProvider, ReasoningType } from "$lib/types/db";
import { error, type RequestHandler } from "@sveltejs/kit";
import type { FileUIPart } from "ai";

export const POST = (async ({ locals, request }) => {
  const { userId } = locals.auth();
  if (!userId) {
    return error(401, { message: "Unauthorized" });
  }

  const {
    messages: sentMessages,
    modelId,
    agentId,
    conversationId,
    regenerate,
    editedMessageId: messageId,
    thinking: requestedThinking,
    thinkingPreferred,
    storageParts
  } = await request.json();

  // Before an agent's turn in a group conversation the chat adds an empty
  // assistant message for the reply to stream into; it isn't part of the
  // conversation yet.
  const messages = isEmptyAssistantMessage(sentMessages.at(-1))
    ? sentMessages.slice(0, -1)
    : sentMessages;

  // Process messages for storage and AI
  const processedMessages = await Promise.all(
    messages.map(async (msg: { role: string; parts?: unknown[] }) => {
      if (!msg.parts) return msg;

      const processedParts = await Promise.all(
        msg.parts.map(async (part: unknown) => {
          const typedPart = part as {
            type: string;
            key?: string;
            url?: string;
            mediaType?: string;
            filename?: string;
          };

          // If part has R2 key (from DB), generate fresh presigned URL
          if (typedPart.type === "file" && typedPart.key) {
            // Verify user owns this file
            if (!typedPart.key.startsWith(`${userId}/`)) {
              throw error(403, "Unauthorized access to file");
            }

            // Generate 24-hour presigned URL for AI processing
            const presignedUrl = await getPresignedUrl(typedPart.key, 86400);

            // Convert to FileUIPart format for AI
            const filePart: FileUIPart = {
              type: "file",
              url: presignedUrl,
              mediaType: typedPart.mediaType || "image/png",
              filename: typedPart.filename
            };
            return filePart;
          }

          // If part already has URL (new message with fresh presigned URL), use it as-is
          return part;
        })
      );

      return { ...msg, parts: processedParts };
    })
  );

  const user = await getUser(userId);

  if (!user) {
    return error(404, { message: "User not found" });
  }

  const requestedModel = await getModel(modelId);

  if (!requestedModel) {
    return error(404, { message: "Model not found" });
  }

  const [apiKeys, subscriptions] = await Promise.all([
    getApiKeys(user.id),
    subscriptionProviders(user.id)
  ]);
  const available = new Set<string>([...apiKeys.map((k) => k.provider), ...subscriptions]);

  if (!available.has(requestedModel.provider)) {
    return error(404, { message: "API key not found" });
  }

  let agent;

  if (agentId) {
    agent = await getAgent(userId, agentId);

    if (!agent) {
      return error(404, { message: "Agent not found" });
    }
    updateLastUsed(userId, agent.id);
  }

  let group: GroupTurn | undefined;

  if (conversationId) {
    const conversation = await getConversation(userId, conversationId);

    if (!conversation) {
      return error(404, { message: "Conversation not found" });
    }

    if (modelId !== conversation.modelId) {
      updateConversation(conversationId, { modelId }, userId);
    }

    // A group conversation: the agent named in the request takes a turn.
    const participants = conversation.participants ?? [];
    if (participants.length > 0) {
      if (!agent || !participants.some((participant) => participant.id === agent.id)) {
        return error(400, { message: "That agent isn't part of this conversation" });
      }
      group = { participants, nameConversation: conversation.messages.length === 0 };
    }
  }

  // In a group conversation each agent answers with its preferred model when
  // the user can use it (the model exists and they have a key for its
  // provider), so agents on different models can share a conversation. The
  // others use the conversation's model, as a single agent would.
  let model = requestedModel;
  if (group && agent?.preferredModelId && agent.preferredModelId !== requestedModel.id) {
    const preferred = await getModel(agent.preferredModelId).catch(() => null);
    if (preferred && available.has(preferred.provider)) {
      model = preferred;
    }
  }

  // The chat works out whether to think from the model it has selected, which
  // may not be the model this agent answers with.
  const thinking = !group
    ? requestedThinking
    : model.reasoningType === ReasoningType.Full
      ? true
      : model.reasoningType === ReasoningType.Hybrid
        ? (thinkingPreferred ?? requestedThinking ?? false)
        : false;

  const subscription = subscriptions.find((p) => p === model.provider);
  const apiKey = subscription
    ? await subscriptionToken(user.id, subscription).catch(() =>
        error(401, "Reconnect your subscription in Settings")
      )
    : apiKeys.find((key) => key.provider === model.provider)!.key;

  // Video parts only go to models that accept them, and YouTube links only to
  // Google, whose API reads them directly (other SDKs would try to download
  // the watch page). Earlier messages in a conversation that switched models
  // get a text placeholder instead; a new message with unsupported video is
  // rejected.
  const canTakePart = (part: { type: string; mediaType?: string; url?: string }) => {
    if (part.type !== "file" || !part.mediaType?.startsWith("video/")) return true;
    if (!model.supportsVideo) return false;
    return !(part.url && isYouTubeUrl(part.url)) || model.provider === AIProvider.Google;
  };

  const lastIndex = processedMessages.length - 1;
  for (const [index, msg] of processedMessages.entries()) {
    if (!msg.parts) continue;
    const parts = msg.parts as Array<{
      type: string;
      mediaType?: string;
      url?: string;
      filename?: string;
    }>;
    if (parts.every(canTakePart)) continue;

    if (index === lastIndex) {
      if (!group) {
        return error(400, { message: `${model.name} doesn't accept this video input` });
      }
      // In a group conversation the message may be meant for another agent
      // whose model does take video. This agent gets the placeholder, and
      // the message is saved as it was sent.
      group.newMessageParts = msg.parts;
    }

    processedMessages[index] = {
      ...msg,
      parts: parts.map((part) =>
        canTakePart(part)
          ? part
          : { type: "text", text: `[Video not shown to this model: ${part.filename || part.url}]` }
      )
    };
  }

  // The chat model hands off to an image model through the generateImage
  // tool, using whichever of the user's keys can generate images.
  const imageModel = selectImageModel(
    apiKeys.map((key) => key.provider as AIProvider),
    model.provider as AIProvider
  );
  const imageApiKey = imageModel && apiKeys.find((key) => key.provider === imageModel.provider);
  const imageGeneration =
    imageModel && imageApiKey ? { userId, model: imageModel, apiKey: imageApiKey.key } : undefined;

  // Tools from the MCP servers the user connected, for models that can call tools.
  const mcpServers = model.supportsTools ? await getEnabledMcpServers(userId) : [];

  const aiService = new AIService(model.provider as AIProvider, apiKey, !!subscription);

  return aiService.run(
    processedMessages,
    model,
    userId,
    agent,
    conversationId,
    regenerate,
    messageId,
    thinking,
    storageParts,
    imageGeneration,
    mcpServers,
    group
  );
}) satisfies RequestHandler;
