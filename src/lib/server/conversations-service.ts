import {
  clampAutoTurns,
  findLastNodeInBranch,
  formatMessageContent,
  getGeneratedImage,
  getMessageSpeaker,
  groupConversationName,
  isDiscussionMode,
  MAX_GROUP_AGENTS,
  MIN_GROUP_AGENTS,
  getConversationMessages as getMessages,
  speakerMetadata,
  type DiscussionMode,
  type GroupParticipant
} from "$lib/helpers";
import { getAgent } from "$lib/server/agents-service";
import AIService from "$lib/server/ai-service";
import { getApiKey } from "$lib/server/api-keys-service";
import { prisma } from "$lib/server/db";
import { getModel } from "$lib/server/models-service";
import { bulkDeleteFilesFromR2 } from "$lib/server/r2-storage";
import { createFullTextSearchCondition, getSearchQuery } from "$lib/server/search-helpers";
import { getUtilityModelId } from "$lib/server/utility-models-service";
import { AIProvider, type DBMessage } from "$lib/types/db";
import {
  Prisma,
  type Conversation,
  type Message,
  type Model,
  type SharedConversation
} from "@prisma/client";
import type { UIDataTypes, UIMessage, UIMessagePart, UITools } from "ai";
import { getFolder } from "./folders-service";

export interface ConversationCreateOptions {
  name?: string;
  agentId: string | null;
  modelId: string | null;
  userId: string;
  messages: Array<DBMessage>;
  currentNode?: string;
  isImporting?: boolean;
  isPinned?: boolean;
  folderId?: string;
  /** Two or more agents make a group conversation; `agentId` is then ignored. */
  agentIds?: string[];
  discussionMode?: DiscussionMode;
  maxAutoTurns?: number;
}

export interface GroupSettings {
  agentIds?: string[];
  discussionMode?: DiscussionMode;
  maxAutoTurns?: number;
}

export type ConversationWithMessageMap = Prisma.ConversationGetPayload<{
  include: {
    messages: { include: { model: true } };
    model: true;
  };
}> & {
  messageMap: Record<string, DBMessage>;
  /** The agents of a group conversation, in speaking order; empty otherwise. */
  participants: GroupParticipant[];
};

interface MessageWithModelAndChildIds extends Message {
  model: Model | null;
  childIds: string[];
}

export interface MessageImport {
  id: string;
  content: string;
  role: "user" | "assistant";
  parentId: string | null;
  senderId: string | null | undefined;
  name: string | null;
}

export type ConversationsResponse = Conversation & {
  lastUpdated: Date | null;
  sharedConversationId: string | null;
  searchScore?: number;
};

export async function getConversations(
  userId: string,
  limit: number = 10,
  offset: number = 0,
  sortBy: string = "lastUpdated",
  sortDirection: string = "DESC",
  search?: string,
  folderId?: string,
  allFolders: boolean = false
) {
  let orderBySql;
  switch (sortBy) {
    case "name":
      orderBySql = Prisma.sql`c.name ${Prisma.raw(sortDirection)}`;
      break;
    case "createdAt":
      orderBySql = Prisma.sql`c.createdAt ${Prisma.raw(sortDirection)}`;
      break;
    case "updatedAt":
      orderBySql = Prisma.sql`c.updatedAt ${Prisma.raw(sortDirection)}`;
      break;
    case "lastUpdated":
    default:
      orderBySql = Prisma.sql`lastUpdated ${Prisma.raw(sortDirection)}`;
      break;
  }

  // Create search condition
  const searchCondition = createFullTextSearchCondition(search, ["c.name", "m.content"]);

  // Create folder condition
  const folderCondition = allFolders
    ? Prisma.sql`1=1`
    : folderId
      ? Prisma.sql`c.folderId = ${folderId}`
      : Prisma.sql`c.folderId IS NULL`;

  // Add weighted score when searching (name matches weighted 2x higher than content)
  const searchScoreSelect = search
    ? Prisma.sql`,
        (MATCH(c.name) AGAINST(${getSearchQuery(search)} IN BOOLEAN MODE) * 2 +
         COALESCE(MAX(MATCH(m.content) AGAINST(${getSearchQuery(search)} IN BOOLEAN MODE)), 0)) AS searchScore`
    : Prisma.sql``;

  // Only order by score when both searching AND sortBy is "relevance", always respect pinned
  const orderBy =
    search && sortBy === "relevance"
      ? Prisma.sql`searchScore DESC, c.isPinned DESC`
      : Prisma.sql`c.isPinned DESC, ${orderBySql}`;

  const result = await prisma.$queryRaw<ConversationsResponse[]>(
    Prisma.sql`
      SELECT DISTINCT
        c.id,
        c.name,
        c.modelId,
        c.agentId,
        c.createdAt,
        c.updatedAt,
        COALESCE(MAX(m.updatedAt), c.updatedAt) AS lastUpdated,
        c.currentNode,
        c.isImporting,
        sc.id as sharedConversationId,
        c.isPinned,
        c.folderId${searchScoreSelect}
      FROM conversation c
      INNER JOIN conversationUser cu ON c.id = cu.conversationId
      LEFT JOIN sharedConversation sc ON c.id = sc.conversationId
      LEFT JOIN message m ON c.id = m.conversationId
      WHERE ${folderCondition}
        AND cu.userId = ${userId}
        AND ${searchCondition}
      GROUP BY
        c.id,
        c.name,
        c.modelId,
        c.agentId,
        c.createdAt,
        c.updatedAt,
        c.currentNode,
        c.isImporting,
        sc.id,
        c.isPinned,
        c.folderId
      ORDER BY ${orderBy}
      LIMIT ${limit} OFFSET ${offset}
    `
  );

  const countResult = await prisma.$queryRaw<[{ count: bigint }]>(
    Prisma.sql`
      SELECT COUNT(DISTINCT c.id) as count
      FROM conversation c
      INNER JOIN conversationUser cu ON c.id = cu.conversationId
      LEFT JOIN message m ON c.id = m.conversationId
      WHERE ${folderCondition}
        AND cu.userId = ${userId}
        AND ${searchCondition}
    `
  );

  const total = Number(countResult[0].count);

  return { conversations: result, total };
}

export async function getConversation(userId: string, conversationId: string) {
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId, conversationUsers: { some: { userId } } },
    include: {
      messages: {
        where: { isInternal: false },
        orderBy: { createdAt: "asc" },
        include: { model: true, agent: { select: { id: true, name: true } } }
      },
      model: true,
      conversationAgents: {
        orderBy: { position: "asc" },
        include: { agent: { select: { id: true, name: true, description: true } } }
      }
    }
  });

  const { conversationAgents, ...rest } = conversation;

  // The voice the user has chosen for each agent in a group conversation.
  const voices = await prisma.agentUser.findMany({
    where: { userId, agentId: { in: conversationAgents.map(({ agentId }) => agentId) } },
    select: { agentId: true, preferredVoiceId: true }
  });

  // The agent that wrote a message travels in its metadata, which is where
  // the chat keeps it for replies that haven't been saved yet.
  const messagesWithChildIds = rest.messages.map(({ agent, ...message }) => ({
    ...message,
    childIds: rest.messages.filter((m) => m.parentId === message.id).map((m) => m.id),
    parts: message.parts as Array<UIMessagePart<UIDataTypes, UITools>>,
    ...(agent && { metadata: speakerMetadata(agent) })
  }));

  return {
    ...rest,
    messages: messagesWithChildIds as Array<MessageWithModelAndChildIds>,
    messageMap: createMessageMap(messagesWithChildIds),
    participants: conversationAgents
      .filter(({ agent }) => !!agent)
      .map(({ agent }) => ({
        id: agent.id,
        name: agent.name,
        description: agent.description,
        preferredVoiceId:
          voices.find((voice) => voice.agentId === agent.id)?.preferredVoiceId ?? null
      }))
  } as ConversationWithMessageMap;
}

/**
 * Checks the agents chosen for a group conversation: between two and six
 * different agents, all of which the user may use.
 */
async function resolveGroupAgents(userId: string, agentIds: unknown) {
  if (!Array.isArray(agentIds) || agentIds.some((id) => typeof id !== "string")) {
    throw new Error("Agents must be a list of agent IDs");
  }
  const ids = [...new Set(agentIds as string[])];
  if (ids.length < MIN_GROUP_AGENTS || ids.length > MAX_GROUP_AGENTS) {
    throw new Error(
      `A group conversation needs between ${MIN_GROUP_AGENTS} and ${MAX_GROUP_AGENTS} agents`
    );
  }

  const agents = [];
  for (const id of ids) {
    const agent = await getAgent(userId, id);
    if (!agent) throw new Error("Agent not found");
    agents.push(agent);
  }
  return agents;
}

/**
 * Changes who takes part in a group conversation and how turns are taken.
 * Only group conversations have these settings; a conversation with one
 * agent (or none) can't be turned into a group.
 */
export async function updateGroupSettings(
  userId: string,
  conversationId: string,
  { agentIds, discussionMode, maxAutoTurns }: GroupSettings
) {
  const conversation = await getConversation(userId, conversationId);

  if (conversation.participants.length === 0) {
    throw new Error("Not a group conversation");
  }
  if (discussionMode !== undefined && !isDiscussionMode(discussionMode)) {
    throw new Error("Unknown discussion mode");
  }

  if (agentIds !== undefined) {
    const agents = await resolveGroupAgents(userId, agentIds);
    await prisma.conversationAgent.deleteMany({ where: { conversationId } });
    await prisma.conversationAgent.createMany({
      data: agents.map((agent, position) => ({ conversationId, agentId: agent.id, position }))
    });
  }

  if (discussionMode !== undefined || maxAutoTurns !== undefined) {
    await prisma.conversation.update({
      where: { id: conversationId },
      data: {
        discussionMode,
        maxAutoTurns: maxAutoTurns === undefined ? undefined : clampAutoTurns(maxAutoTurns)
      }
    });
  }

  return getConversation(userId, conversationId);
}

export async function createConversation({
  name,
  agentId,
  modelId,
  userId,
  messages,
  isImporting,
  folderId,
  agentIds,
  discussionMode,
  maxAutoTurns
}: ConversationCreateOptions) {
  const groupAgents = agentIds ? await resolveGroupAgents(userId, agentIds) : [];
  if (discussionMode !== undefined && !isDiscussionMode(discussionMode)) {
    throw new Error("Unknown discussion mode");
  }

  const conversation = await prisma.conversation.create({
    data: {
      // A group conversation is named after its agents until its first
      // exchange gives it a title (see nameConversation).
      name: name ? name : groupAgents.length ? groupConversationName(groupAgents) : "New Chat",
      agentId: groupAgents.length ? null : agentId,
      modelId,
      folderId,
      isImporting: isImporting ? true : false,
      ...(groupAgents.length && {
        discussionMode,
        maxAutoTurns: maxAutoTurns === undefined ? undefined : clampAutoTurns(maxAutoTurns)
      }),
      conversationUsers: {
        create: {
          userId
        }
      }
    }
  });

  if (groupAgents.length) {
    await prisma.conversationAgent.createMany({
      data: groupAgents.map((agent, position) => ({
        conversationId: conversation.id,
        agentId: agent.id,
        position
      }))
    });
  }

  for (const message of messages) {
    await addConversationMessage(
      conversation.id,
      message.parts,
      message.role,
      message.role === "user" ? userId : undefined,
      undefined,
      false,
      false,
      message.role === "assistant" ? modelId : undefined
    );
  }

  if (messages.length === 0) return getConversation(userId, conversation.id);
  const title = await generateConversationName(messages, modelId, userId);
  if (title) await updateConversation(conversation.id, { name: title });

  return getConversation(userId, conversation.id);
}

export async function updateConversation(
  conversationId: string,
  data: Prisma.ConversationUncheckedUpdateInput,
  userId?: string
) {
  if (userId) {
    const users = await getConversationUsers(conversationId);

    if (!users.find((user) => user.userId === userId)) {
      throw new Error("User is not a member of the conversation");
    }
  }

  if (data.currentNode) {
    // Get the conversation with its message map
    const conversation = await getConversation(userId!, conversationId);

    if (conversation) {
      // Check if the current node has children, if yes, set to the last one in the branch
      const lastNodeId = findLastNodeInBranch(conversation, data.currentNode.toString());

      // Only update if needed
      if (lastNodeId !== data.currentNode) {
        data.currentNode = lastNodeId;
      }
    }
  }

  const result = await prisma.conversation.update({
    where: { id: conversationId },
    data
  });

  return result;
}

/**
 * Extract R2 keys from message parts
 * @param messages - Array of messages with parts to extract keys from
 * @returns Array of R2 keys found in message parts
 */
function extractR2KeysFromMessages(messages: Array<{ parts: Prisma.JsonValue }>): string[] {
  const keys: string[] = [];

  for (const message of messages) {
    if (!message.parts) continue;

    const parts = message.parts as Array<UIMessagePart<UIDataTypes, UITools>>;
    for (const part of parts) {
      // Check if part has R2 key (stored format)
      if (part.type === "file" && "key" in part && typeof part.key === "string") {
        keys.push(part.key);
      }
      // Images the generateImage tool produced live in its output
      const generated = getGeneratedImage(part);
      if (generated) keys.push(generated.key);
    }
  }

  return keys;
}

export async function deleteConversation(userId: string, conversationId: string) {
  const users = await getConversationUsers(conversationId);

  if (!users.find((user) => user.userId === userId)) {
    throw new Error("User is not a member of the conversation");
  }

  // Get all messages to extract R2 keys for cleanup
  const messages = await prisma.message.findMany({
    where: { conversationId },
    select: { parts: true }
  });

  // Extract R2 keys from message parts
  const r2Keys = extractR2KeysFromMessages(messages);

  // Delete images from R2
  if (r2Keys.length > 0) {
    try {
      const deletedCount = await bulkDeleteFilesFromR2(r2Keys);
      console.log(`Deleted ${deletedCount} files from R2 for conversation ${conversationId}`);
    } catch (err) {
      console.error(`Failed to delete R2 files for conversation ${conversationId}:`, err);
      // Continue with conversation deletion even if R2 cleanup fails
    }
  }

  // Manually remove all messages first to avoid multi-path cascade issues
  await prisma.message.deleteMany({ where: { conversationId } });
  // Then delete the conversation (cascade will clean up conversationUsers and sharedConversations)
  await prisma.conversation.delete({ where: { id: conversationId } });

  return { id: conversationId, deleted: true };
}

export async function addConversationUser(conversationId: string, userId: string) {
  return prisma.conversationUser.create({ data: { conversationId, userId } });
}

export async function getConversationUsers(conversationId: string) {
  return prisma.conversationUser.findMany({ where: { conversationId } });
}

export async function addConversationMessage(
  conversationId: string,
  parts: Array<UIMessagePart<UIDataTypes, UITools>>,
  role: "user" | "assistant" | "system",
  userId?: string,
  messageId?: string,
  isInternal: boolean = false,
  regenerate: boolean = false,
  modelId?: string | null,
  agentId?: string | null
) {
  const message = await prisma.message.create({
    data: {
      conversationId,
      userId,
      parts: parts as Prisma.InputJsonArray,
      content: formatMessageContent(parts),
      role,
      isInternal,
      modelId,
      agentId
    }
  });

  const { id } = message;

  const parent = await findParent(role, messageId, conversationId, regenerate);

  if (parent) {
    await updateConversationMessage(conversationId, id, { parentId: parent.id });
  }

  if (userId) {
    const user = await prisma.conversationUser.findFirst({
      where: {
        conversationId,
        userId
      }
    });

    if (!user) {
      await addConversationUser(conversationId, userId);
    }
  }

  if (!isInternal) await updateConversation(conversationId, { currentNode: id });
}

async function findParent(
  role: string,
  messageId: string | undefined,
  conversationId: string,
  regenerate: boolean
) {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId }
  });

  if (!conversation) {
    throw new Error("Conversation not found");
  }

  if (role === "user") {
    if (messageId) {
      const currentMessage = await getConversationMessage(conversationId, messageId);

      if (currentMessage?.parentId) {
        const parent = await prisma.message.findFirstOrThrow({
          where: {
            id: currentMessage.parentId,
            conversationId
          }
        });

        return parent;
      }
      return null;
    }

    if (!conversation.currentNode) return null;

    const parent = await prisma.message.findFirst({
      where: {
        conversationId,
        id: conversation.currentNode
      }
    });
    return parent;
  }

  if (!conversation.currentNode) return null;

  const currentNode = await prisma.message.findFirst({
    where: {
      conversationId,
      id: conversation.currentNode
    }
  });

  if (currentNode) {
    if (currentNode.role === "user") {
      return currentNode;
    } else if (currentNode.parentId && regenerate) {
      const previousMessage = await prisma.message.findFirst({
        where: {
          conversationId,
          id: currentNode.parentId
        }
      });

      if (previousMessage) {
        return previousMessage;
      }
    } else if (!regenerate) {
      // A reply that follows another reply, as agents' turns do in a group
      // conversation (where an agent's reply can also be the first message).
      return currentNode;
    }
  }
  return null;
}

export async function getConversationMessages(conversationId: string) {
  return prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" }
  });
}

export async function getConversationMessage(conversationId: string, messageId: string) {
  return prisma.message.findFirst({
    where: { id: messageId, conversationId }
  });
}

export async function getInternalMessages(conversationId: string) {
  return prisma.message.findMany({
    where: { conversationId, isInternal: true },
    orderBy: { createdAt: "asc" }
  });
}

export async function getLastSummary(conversationId: string) {
  const message = await prisma.message.findFirst({
    where: { conversationId, isInternal: true },
    orderBy: { createdAt: "desc" }
  });

  return message;
}

export async function updateConversationMessage(
  conversationId: string,
  messageId: string,
  data: { parts?: UIMessagePart<UIDataTypes, UITools>[]; parentId?: string }
) {
  return prisma.message.update({
    where: { id: messageId, conversationId },
    data: {
      parts: data.parts ? (data.parts as Prisma.InputJsonArray) : undefined,
      parentId: data.parentId,
      content: data.parts ? formatMessageContent(data.parts) : undefined
    }
  });
}

export async function deleteConversationMessage(conversationId: string, messageId: string) {
  return prisma.message.delete({
    where: { id: messageId, conversationId }
  });
}

function createMessageMap(messages: DBMessage[]): Record<string, DBMessage> {
  return messages.reduce<Record<string, DBMessage>>((obj, message) => {
    obj[message.id] = message;
    return obj;
  }, {});
}

/**
 * Gives a conversation that was created empty its title, from its first
 * exchange. Failing to generate one leaves the name it has.
 */
export async function nameConversation(
  conversationId: string,
  userId: string,
  messages: Array<Omit<UIMessage, "id">>,
  modelId: string | null
) {
  try {
    const title = await generateConversationName(messages, modelId, userId);
    if (title) await updateConversation(conversationId, { name: title });
  } catch (error) {
    console.error(`Failed to name conversation ${conversationId}:`, error);
  }
}

async function generateConversationName(
  messages: Array<Omit<UIMessage, "id">>,
  modelId: string | null,
  userId: string
) {
  if (!modelId) return null;

  const model = await getModel(modelId);

  if (!model) return null;

  const apiKey = await getApiKey(userId, model.provider as AIProvider);

  if (!apiKey) return null;

  const modelIdToUse = await getUtilityModelId(apiKey.provider, model.id);

  const service = new AIService(apiKey.provider as AIProvider, apiKey.key);

  return service.generateConversationName(messages, modelIdToUse, userId);
}

export async function importChat(
  conversationId: string,
  userId: string,
  modelId: string,
  data: MessageImport[],
  updateProgress?: (progress: number) => void
) {
  const messages = data.map((m) => ({
    role: m.role,
    parts: [{ type: "text", text: m.content }] as Array<UIMessagePart<UIDataTypes, UITools>>
  }));

  for (const message of messages) {
    await addConversationMessage(
      conversationId,
      message.parts,
      message.role,
      message.role === "user" ? userId : undefined,
      undefined,
      false,
      false,
      message.role === "assistant" ? modelId : undefined
    );

    if (updateProgress)
      updateProgress(Math.round((messages.indexOf(message) / messages.length) * 100));
  }

  const title = await generateConversationName(messages, modelId, userId);
  if (title) await updateConversation(conversationId, { name: title });

  if (updateProgress) updateProgress(100);

  await updateConversation(conversationId, { isImporting: false });
}

function collectChildMessageIds(conversation: ConversationWithMessageMap): string[] {
  const { currentNode, messageMap } = conversation;

  // If the current node is not found, return an empty array
  if (!currentNode) {
    return [];
  }

  function dfs(nodeId: string): string[] {
    // Get the current message object from the message map
    const currentMessage = messageMap[nodeId];

    // If the message doesn't exist, return an empty array (edge case)
    if (!currentMessage) {
      return [];
    }

    // Collect all child ids recursively
    const allChildIds = currentMessage.childIds.flatMap((childId) => dfs(childId));

    // Return the current node and all its descendants
    return [nodeId, ...allChildIds];
  }

  // Start traversal from the current node but exclude the current node itself from the result
  return dfs(currentNode).slice(1);
}

export async function rewindConversation(
  conversationId: string,
  userId: string,
  messageId: string
) {
  const conversation = await getConversation(userId, conversationId);

  if (!conversation) {
    throw new Error("Conversation not found");
  }

  conversation.currentNode = messageId;
  const childMessageIds = collectChildMessageIds(conversation);

  await prisma.message.deleteMany({
    where: {
      conversationId,
      id: {
        in: childMessageIds
      }
    }
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { currentNode: messageId }
  });
}

export async function shareConversation(conversationId: string, userId: string) {
  const conversation = await getConversation(userId, conversationId);

  if (!conversation) {
    throw new Error("Conversation not found");
  }

  const existingConversation = await getSharedConversationByConversationId(conversationId);

  if (existingConversation) {
    return existingConversation.id;
  }

  const result = await prisma.sharedConversation.create({
    data: {
      conversationId,
      name: conversation.name,
      userId,
      sharedAt: new Date(),
      agentId: conversation.agentId
    }
  });

  const messages = getMessages(conversation);

  await prisma.sharedMessage.createMany({
    data: messages.map((message) => ({
      sharedConversationId: result.id,
      content: formatMessageContent(message.parts),
      parts: message.parts as Prisma.InputJsonArray,
      role: message.role,
      agentName: getMessageSpeaker(message)?.agentName,
      agentId: getMessageSpeaker(message)?.agentId,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt
    }))
  });

  return result.id;
}

export async function getSharedConversation(conversationId: string) {
  const conversation = await prisma.sharedConversation.findUnique({
    where: { id: conversationId },
    include: { sharedMessages: { orderBy: { createdAt: "asc" } } }
  });

  if (!conversation) return conversation;

  // A shared group conversation is continued as a group (see
  // continueSharedGroupConversation), not as a chat with one agent.
  const agents = await prisma.conversationAgent.count({
    where: { conversationId: conversation.conversationId }
  });

  return { ...conversation, isGroup: agents > 0 };
}

/**
 * Continues a shared group conversation as the given user: a new group
 * conversation with the shared messages and the agents of the conversation it
 * was shared from, in the same mode. Agents the user may not use (someone
 * else's private agents) are left out, and their replies stay in the
 * conversation without an author; with fewer than two agents left there is no
 * group to continue.
 */
export async function continueSharedGroupConversation(
  userId: string,
  sharedConversationId: string,
  modelId?: string | null
) {
  const shared = await prisma.sharedConversation.findUnique({
    where: { id: sharedConversationId },
    include: { sharedMessages: { orderBy: { createdAt: "asc" } } }
  });
  if (!shared) throw new Error("Conversation not found");

  const source = await prisma.conversation.findUnique({
    where: { id: shared.conversationId },
    include: { conversationAgents: { orderBy: { position: "asc" } } }
  });
  if (!source || source.conversationAgents.length === 0) {
    throw new Error("Not a group conversation");
  }

  const agents: Array<{ id: string; name: string }> = [];
  for (const { agentId } of source.conversationAgents) {
    const agent = await getAgent(userId, agentId);
    if (agent) agents.push(agent);
  }
  if (agents.length < MIN_GROUP_AGENTS) {
    throw new Error(
      "This group conversation can't be continued because its agents aren't available to you"
    );
  }

  const model = modelId ? await getModel(modelId).catch(() => null) : null;

  const conversation = await prisma.conversation.create({
    data: {
      name: shared.name,
      modelId: model?.id ?? null,
      discussionMode: source.discussionMode,
      maxAutoTurns: source.maxAutoTurns,
      conversationUsers: { create: { userId } }
    }
  });
  await prisma.conversationAgent.createMany({
    data: agents.map((agent, position) => ({
      conversationId: conversation.id,
      agentId: agent.id,
      position
    }))
  });

  // Conversations shared before replies recorded their agent's ID only have its name.
  const author = (message: { agentId: string | null; agentName: string | null }) =>
    (
      agents.find((agent) => agent.id === message.agentId) ??
      (message.agentId ? undefined : agents.find((agent) => agent.name === message.agentName))
    )?.id;

  for (const message of shared.sharedMessages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    await addConversationMessage(
      conversation.id,
      message.parts as Array<UIMessagePart<UIDataTypes, UITools>>,
      message.role,
      message.role === "user" ? userId : undefined,
      undefined,
      false,
      false,
      undefined,
      message.role === "assistant" ? author(message) : undefined
    );
  }

  return getConversation(userId, conversation.id);
}

async function getSharedConversationByConversationId(conversationId: string) {
  const conversation = await prisma.sharedConversation.findFirst({
    where: { conversationId }
  });

  return conversation;
}

export type SharedConversationWithScore = SharedConversation & {
  searchScore?: number;
};

export async function getSharedConversations(
  userId: string,
  limit: number = 10,
  offset: number = 0,
  sortBy: string = "updatedAt",
  sortDirection: string = "DESC",
  search?: string
) {
  let orderByClause;

  switch (sortBy) {
    case "name":
      orderByClause = Prisma.sql`sc.name ${Prisma.raw(sortDirection)}`;
      break;
    case "createdAt":
      orderByClause = Prisma.sql`sc.createdAt ${Prisma.raw(sortDirection)}`;
      break;
    case "updatedAt":
    default:
      orderByClause = Prisma.sql`sc.updatedAt ${Prisma.raw(sortDirection)}`;
      break;
  }

  const searchCondition = createFullTextSearchCondition(search, ["sc.name"]);

  // Add score when searching
  const searchScoreSelect = search
    ? Prisma.sql`, MATCH(sc.name) AGAINST(${getSearchQuery(search)} IN BOOLEAN MODE) AS searchScore`
    : Prisma.sql``;

  // Only order by score when both searching AND sortBy is "relevance"
  const orderBy = search && sortBy === "relevance" ? Prisma.sql`searchScore DESC` : orderByClause;

  const result = await prisma.$queryRaw<SharedConversationWithScore[]>(
    Prisma.sql`
      SELECT 
        sc.id,
        sc.name,
        sc.agentId,
        sc.createdAt,
        sc.updatedAt,
        sc.sharedAt${searchScoreSelect}
      FROM sharedConversation sc
      WHERE sc.userId = ${userId}
      AND ${searchCondition}
      ORDER BY ${orderBy}
      LIMIT ${limit} OFFSET ${offset}
    `
  );

  const totalResult = await prisma.$queryRaw<[{ count: bigint }]>(
    Prisma.sql`
      SELECT COUNT(DISTINCT sc.id) as count
      FROM sharedConversation sc
      WHERE sc.userId = ${userId}
      AND ${searchCondition}
    `
  );

  const total = Number(totalResult[0].count);

  return { conversations: result, total };
}

export async function deleteSharedConversation(conversationId: string, userId: string) {
  const conversation = await getSharedConversation(conversationId);

  if (!conversation) {
    throw new Error("Conversation not found");
  }

  if (conversation.userId !== userId) {
    throw new Error("You do not have permission to delete this conversation");
  }

  await prisma.sharedConversation.delete({ where: { id: conversationId } });
}

export async function addToFolder(userId: string, conversationId: string, folderId: string) {
  const folder = await getFolder(userId, folderId);

  if (!folder) {
    throw new Error("Folder not found");
  }

  return prisma.conversation.update({
    where: { id: conversationId },
    data: { folderId }
  });
}

export async function removeFromFolder(userId: string, conversationId: string, folderId: string) {
  const folder = await getFolder(userId, folderId);

  if (!folder) {
    throw new Error("Folder not found");
  }

  return prisma.conversation.update({
    where: { id: conversationId },
    data: { folderId: null }
  });
}

export async function bulkDeleteConversations(userId: string, conversationIds: string[]) {
  const conversations = await prisma.conversation.findMany({
    where: {
      id: { in: conversationIds },
      conversationUsers: { some: { userId } }
    }
  });

  if (conversations.length !== conversationIds.length) {
    throw new Error("One or more conversations not found or access denied");
  }

  // Get all messages to extract R2 keys for cleanup
  const messages = await prisma.message.findMany({
    where: { conversationId: { in: conversationIds } },
    select: { parts: true }
  });

  // Extract R2 keys from message parts
  const r2Keys = extractR2KeysFromMessages(messages);

  // Delete images from R2
  if (r2Keys.length > 0) {
    try {
      const deletedCount = await bulkDeleteFilesFromR2(r2Keys);
      console.log(
        `Deleted ${deletedCount} files from R2 for ${conversationIds.length} conversations`
      );
    } catch (err) {
      console.error(`Failed to delete R2 files for conversations:`, err);
      // Continue with conversation deletion even if R2 cleanup fails
    }
  }

  await prisma.message.deleteMany({
    where: { conversationId: { in: conversationIds } }
  });

  await prisma.conversation.deleteMany({
    where: { id: { in: conversationIds } }
  });

  return { deleted: conversations.length };
}

export async function bulkTogglePinConversations(
  userId: string,
  conversationIds: string[],
  isPinned: boolean
) {
  const conversations = await prisma.conversation.findMany({
    where: {
      id: { in: conversationIds },
      conversationUsers: { some: { userId } }
    }
  });

  if (conversations.length !== conversationIds.length) {
    throw new Error("One or more conversations not found or access denied");
  }

  const result = await prisma.conversation.updateMany({
    where: { id: { in: conversationIds } },
    data: { isPinned }
  });

  return { updated: result.count };
}

export async function bulkAddToFolder(userId: string, conversationIds: string[], folderId: string) {
  const folder = await getFolder(userId, folderId);
  if (!folder) {
    throw new Error("Folder not found");
  }

  const conversations = await prisma.conversation.findMany({
    where: {
      id: { in: conversationIds },
      conversationUsers: { some: { userId } }
    }
  });

  if (conversations.length !== conversationIds.length) {
    throw new Error("One or more conversations not found or access denied");
  }

  const result = await prisma.conversation.updateMany({
    where: { id: { in: conversationIds } },
    data: { folderId }
  });

  return { updated: result.count };
}

export async function bulkRemoveFromFolder(userId: string, conversationIds: string[]) {
  const conversations = await prisma.conversation.findMany({
    where: {
      id: { in: conversationIds },
      conversationUsers: { some: { userId } }
    }
  });

  if (conversations.length !== conversationIds.length) {
    throw new Error("One or more conversations not found or access denied");
  }

  const result = await prisma.conversation.updateMany({
    where: { id: { in: conversationIds } },
    data: { folderId: null }
  });

  return { updated: result.count };
}

export async function bulkShareConversations(userId: string, conversationIds: string[]) {
  const conversations = await prisma.conversation.findMany({
    where: {
      id: { in: conversationIds },
      conversationUsers: { some: { userId } }
    },
    include: {
      messages: {
        where: { isInternal: false },
        orderBy: { createdAt: "asc" },
        include: { agent: { select: { name: true } } }
      }
    }
  });

  if (conversations.length !== conversationIds.length) {
    throw new Error("One or more conversations not found or access denied");
  }

  const results = [];
  for (const conversation of conversations) {
    const existingShared = await getSharedConversationByConversationId(conversation.id);

    if (existingShared) {
      results.push(existingShared.id);
      continue;
    }

    const sharedConversation = await prisma.sharedConversation.create({
      data: {
        conversationId: conversation.id,
        name: conversation.name,
        userId,
        sharedAt: new Date(),
        agentId: conversation.agentId
      }
    });

    await prisma.sharedMessage.createMany({
      data: conversation.messages.map((message) => ({
        sharedConversationId: sharedConversation.id,
        content: formatMessageContent(message.parts as Array<UIMessagePart<UIDataTypes, UITools>>),
        parts: message.parts as Prisma.InputJsonArray,
        role: message.role,
        agentName: message.agent?.name,
        agentId: message.agentId,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt
      }))
    });

    results.push(sharedConversation.id);
  }

  return { updated: results.length, sharedConversationIds: results };
}

export async function bulkUnshareConversations(userId: string, conversationIds: string[]) {
  const sharedConversations = await prisma.sharedConversation.findMany({
    where: {
      conversationId: { in: conversationIds },
      userId
    }
  });

  await prisma.sharedConversation.deleteMany({
    where: {
      conversationId: { in: conversationIds },
      userId
    }
  });

  return { updated: sharedConversations.length };
}
