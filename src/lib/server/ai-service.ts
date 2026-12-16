import { claudeSubscriptionClient } from "./claude-subscription";
import corePrompt from "$lib/data/base_instructions.md?raw";
import charPrompt from "$lib/data/character_prompt.txt?raw";
import chessGuidelines from "$lib/data/chess_guidelines.md?raw";
import groupGuidelines from "$lib/data/group_chat_guidelines.md?raw";
import imageGuidelines from "$lib/data/image_generation_guidelines.md?raw";
import mcpGuidelines from "$lib/data/mcp_guidelines.md?raw";
import baseToolGuidelines from "$lib/data/tool_use_guidelines.md?raw";
import {
  buildGroupPrompt,
  buildNextSpeakerPrompt,
  buildSpeakerView,
  collectFiles,
  formatAttachedFileForModel,
  formatMessageContent,
  getAttachedFile,
  nextSpeakerOptions,
  type GroupParticipant,
  type TranscriptEntry
} from "$lib/helpers";
import { errorHandler } from "$lib/helpers/ai-error-handler";
import { getAgentByName, type AgentWithUsage } from "$lib/server/agents-service";
import {
  addConversationMessage,
  getConversationMessage,
  getLastSummary,
  nameConversation
} from "$lib/server/conversations-service";
import { isChessEngineAvailable } from "$lib/server/chess/engine-pool";
import type { McpServerConfig } from "$lib/server/mcp-servers-service";
import { createMcpSession, type McpSession } from "$lib/server/mcp/mcp-tools";
import { createTools, type GenerateImageToolOptions } from "$lib/server/tools";
import { getUser } from "$lib/server/users-service";
import { AgentType, AIProvider, type DBMessage } from "$lib/types/db";
import {
  createAnthropic,
  type AnthropicProvider,
  type AnthropicProviderOptions
} from "@ai-sdk/anthropic";
import {
  createGoogleGenerativeAI,
  type GoogleGenerativeAIProvider,
  type GoogleGenerativeAIProviderOptions
} from "@ai-sdk/google";
import { createMistral, type MistralProvider } from "@ai-sdk/mistral";
import {
  createOpenAI,
  type OpenAIProvider,
  type OpenAIResponsesProviderOptions
} from "@ai-sdk/openai";
import { createXai, type XaiProvider } from "@ai-sdk/xai";
import {
  createOpenRouter,
  type OpenRouterProvider,
  type OpenRouterProviderOptions
} from "@openrouter/ai-sdk-provider";
import type { Agent, Model } from "@prisma/client";
import {
  APICallError,
  convertToModelMessages,
  wrapLanguageModel,
  defaultSettingsMiddleware,
  generateText,
  Output,
  stepCountIs,
  streamText,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
  type UIDataTypes,
  type UIMessage,
  type UIMessagePart,
  type UITools
} from "ai";
import type { ChatMessage } from "gpt-tokenizer/GptEncoding";
import { isWithinTokenLimit } from "gpt-tokenizer/model/gpt-4";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";

/**
 * Text files the user attached are data parts holding the file's content,
 * which models can't read as such; they are sent as labelled text instead.
 */
function convertDataPart(part: { type: string }) {
  const file = getAttachedFile(part);
  return file ? { type: "text" as const, text: formatAttachedFileForModel(file) } : undefined;
}

/**
 * A turn in a multi-agent conversation: the `agent` passed to `run` speaks,
 * as one of these participants.
 */
export interface GroupTurn {
  participants: GroupParticipant[];
  /** Give the conversation a title once this reply is saved (its first exchange). */
  nameConversation?: boolean;
  /**
   * The user's new message as it should be saved, when what this agent's
   * model is shown differs (a video its model can't take, for instance).
   */
  newMessageParts?: UIMessagePart<UIDataTypes, UITools>[];
}

const displayName = (username: string) => username.charAt(0).toUpperCase() + username.slice(1);

class ClaudeRateLimitError extends Error {}

// A subscription limit can last much longer than the SDK's default retry window.
// Preserve provider-directed retries and errors other than an untimed 429.
async function withClaudeLimitHandling<T>(call: () => PromiseLike<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (
      !APICallError.isInstance(error) ||
      error.statusCode !== 429 ||
      error.responseHeaders?.["retry-after"] ||
      error.responseHeaders?.["retry-after-ms"]
    ) {
      throw error;
    }
    const id = error.responseHeaders?.["request-id"];
    const reference = id && /^req_[a-zA-Z0-9_-]+$/.test(id) ? ` Request ID: ${id}.` : "";
    const detail = error.message && error.message !== "Error" ? ` ${error.message}` : "";
    throw new ClaudeRateLimitError(
      `Anthropic returned a rate limit for this request (HTTP 429).${detail} Open Settings → Claude → Troubleshoot to test this model and check OAuth limits.${reference}`
    );
  }
}

class AIService {
  private client:
    | ((id: string) => ReturnType<typeof wrapLanguageModel>)
    | MistralProvider
    | OpenAIProvider
    | GoogleGenerativeAIProvider
    | AnthropicProvider
    | XaiProvider
    | OpenRouterProvider;
  private readonly LIMIT_MULTIPLIER = 0.9; // We use 90% of the token limit to give us some headroom
  private readonly GOOGLE_SETTINGS: GoogleGenerativeAIProviderOptions = {
    safetySettings: [
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" }
    ],
    thinkingConfig: { includeThoughts: true }
  };

  // Claude's newer models sign each thinking block against the conversation
  // that produced it: the system prompt, the tool set and every earlier
  // message. Ours legitimately change between turns (the date in the system
  // prompt, edited agent instructions, tools that come and go with API keys,
  // summarisation), and by default a replayed block that no longer matches
  // fails the whole request. Dropping the stale block instead only costs the
  // model its earlier reasoning; the visible conversation is unaffected.
  private readonly ANTHROPIC_BLOCK_BINDING = {
    prefixMismatchBehavior: "drop_block"
  } as const;

  constructor(
    private provider: AIProvider,
    apiKey: string,
    private readonly oauth = false
  ) {
    if (provider === "mistral") {
      this.client = createMistral({ apiKey });
    } else if (provider === "openai") {
      const openai = createOpenAI({ apiKey });
      this.client = oauth
        ? (id: string) =>
            wrapLanguageModel({
              model: openai.responses(id),
              middleware: defaultSettingsMiddleware({
                settings: { providerOptions: { openai: { store: false } } }
              })
            })
        : openai;
    } else if (provider === "google") {
      this.client = createGoogleGenerativeAI({ apiKey });
    } else if (provider === "anthropic") {
      const anthropic = oauth ? claudeSubscriptionClient(apiKey) : createAnthropic({ apiKey });
      this.client = oauth
        ? (id: string) =>
            wrapLanguageModel({
              model: anthropic(id),
              middleware: {
                specificationVersion: "v3",
                wrapStream: ({ doStream }) => withClaudeLimitHandling(doStream),
                wrapGenerate: ({ doGenerate }) => withClaudeLimitHandling(doGenerate)
              }
            })
        : anthropic;
    } else if (provider === "xai") {
      this.client = createXai({ apiKey });
    } else if (provider === "openrouter") {
      this.client = createOpenRouter({ apiKey });
    } else {
      throw new Error("Unsupported AI provider");
    }
  }

  async run(
    messages: UIMessage[],
    model: Model,
    userId: string,
    agent?: AgentWithUsage,
    conversationId?: string,
    regenerate?: boolean,
    messageId?: string,
    thinking?: boolean,
    storageParts?: Array<{ type: "file"; key: string; mediaType: string; filename: string }>,
    imageGeneration?: GenerateImageToolOptions,
    mcpServers: McpServerConfig[] = [],
    group?: GroupTurn
  ) {
    const trimmedMessages = await this.preProcess(messages, model, userId, agent, conversationId);

    // In a group conversation the model gets the conversation from the
    // speaking agent's point of view: the other agents' replies are not its own.
    const speaker = group && agent ? agent : undefined;
    const processedMessages = speaker
      ? buildSpeakerView(
          trimmedMessages,
          speaker,
          displayName((await getUser(userId))?.username ?? "User")
        )
      : trimmedMessages;

    // Tools only matter when the model can call them; the image tool is also
    // only offered when the user has a key for a provider that generates images,
    // and the chess tools when the server has a chess engine. Files are read
    // from the full conversation, so they can still be edited after the
    // messages that created them have been summarised away.
    const builtInTools = model.supportsTools
      ? createTools({
          imageGeneration,
          chess: isChessEngineAvailable(),
          files: collectFiles(messages)
        })
      : undefined;

    // Tools from the user's MCP servers join the built-in ones. The session
    // holds any connection a tool call opens and is closed when the stream ends.
    const mcp =
      builtInTools && mcpServers.length > 0
        ? await createMcpSession(mcpServers, { reservedNames: Object.keys(builtInTools) })
        : undefined;
    const tools: ToolSet | undefined = builtInTools && { ...mcp?.tools, ...builtInTools };

    let response;
    try {
      response = await this.getResponse(
        processedMessages,
        model,
        await this.prepareSystemPrompt(agent, userId, {
          imageGeneration: !!tools && "generateImage" in tools,
          chess: !!tools && "analyzePosition" in tools,
          mcpServers: mcp?.servers,
          participants: speaker && group?.participants
        }),
        thinking,
        tools,
        mcp
      );
    } catch (error) {
      await mcp?.close();
      throw error;
    }

    const stream = response.toUIMessageStreamResponse({
      onError: errorHandler,
      // With the original messages the SDK continues a trailing assistant
      // message. An agent's turn is always a new message, even straight after
      // another agent's reply.
      originalMessages: speaker ? undefined : messages,
      onFinish: async ({ responseMessage }) => {
        if (conversationId) {
          if (!regenerate && messages.at(-1)?.role === "user") {
            // Get the last user message parts
            let userParts = group?.newMessageParts ?? messages.at(-1)?.parts ?? [];

            // If storageParts provided, replace file URLs with R2 keys
            if (storageParts && storageParts.length > 0) {
              userParts = userParts.map(
                (
                  part: UIMessagePart<UIDataTypes, UITools>
                ): UIMessagePart<UIDataTypes, UITools> => {
                  if (part.type === "file" && "url" in part) {
                    // Find matching storage part by filename
                    const storagePart = storageParts.find((sp) => {
                      const filename = sp.key.split("/").pop();
                      return part.filename === filename || part.url?.includes(filename || "");
                    });
                    if (storagePart) {
                      return storagePart as unknown as UIMessagePart<UIDataTypes, UITools>;
                    }
                  }
                  return part;
                }
              );
            }

            await addConversationMessage(conversationId, userParts, "user", userId, messageId);
          }
          // An agent's turn that was stopped before it said anything leaves no message.
          if (speaker && responseMessage.parts.length === 0) return;
          await addConversationMessage(
            conversationId,
            responseMessage.parts,
            "assistant",
            undefined,
            undefined,
            false,
            regenerate,
            model.id,
            speaker?.id
          );
          if (group?.nameConversation) {
            await nameConversation(
              conversationId,
              userId,
              [...messages, { role: "assistant", parts: responseMessage.parts }],
              model.id
            );
          }
          this.postProcess(processedMessages, model, userId, agent, conversationId);
        }
      }
    });

    return stream;
  }

  private async getResponse(
    messages: UIMessage[],
    model: Model,
    system?: string,
    thinking?: boolean,
    tools?: ToolSet,
    mcp?: McpSession
  ) {
    const anthropicConfig = {
      thinking: thinking
        ? model.adaptiveThinking
          ? {
              type: "adaptive",
              display: "summarized",
              blockBinding: this.ANTHROPIC_BLOCK_BINDING
            }
          : { type: "enabled", budgetTokens: 4096 }
        : { type: "disabled" },
      effort: model.adaptiveThinking ? "high" : undefined
    } satisfies AnthropicProviderOptions;

    const result = streamText({
      model: this.client(model.id),
      // The tools are passed so their results reach the model the way each
      // tool intends (editFile sends a confirmation, not the whole file).
      messages: await convertToModelMessages(messages, { tools, convertDataPart }),
      system,
      ...(tools && { tools, stopWhen: stepCountIs(20) }),
      ...(mcp && {
        onFinish: mcp.close,
        onAbort: mcp.close,
        // Setting onError replaces the SDK's own logging of the error.
        onError: ({ error }: { error: unknown }) => {
          console.error(error);
          return mcp.close();
        }
      }),
      providerOptions: {
        google: this.GOOGLE_SETTINGS,
        openrouter: {
          reasoning: {
            effort: "medium",
            enabled: thinking ?? false
          }
        } satisfies OpenRouterProviderOptions,
        anthropic: anthropicConfig,
        openai: {
          reasoningEffort: "high"
        } satisfies OpenAIResponsesProviderOptions
      }
    });

    return result;
  }

  // Use the same Responses transport as chat for ChatGPT grants. Awaiting
  // text/output propagates failures. Suppress the SDK's default raw error log.
  private get streamBackgroundTasks() {
    return this.oauth && this.provider === AIProvider.OpenAI;
  }

  private async backgroundText(options: {
    model: LanguageModel;
    messages: ModelMessage[];
    system?: string;
    providerOptions?: Parameters<typeof generateText>[0]["providerOptions"];
  }) {
    if (this.streamBackgroundTasks) {
      return streamText({ ...options, onError: () => {} }).text;
    }
    return (await generateText(options)).text;
  }

  private async generateSummary(messages: UIMessage[], model: Model, system?: string) {
    const prompt =
      "Summarise this conversation. Keep it concise, but retain as much information as possible.";

    const text = await this.backgroundText({
      model: this.client(model.id),
      messages: await convertToModelMessages(
        [...messages.slice(0, -1), { role: "user", parts: [{ type: "text", text: prompt }] }],
        { convertDataPart }
      ),
      system,
      // The summary request replays the conversation's thinking blocks under a
      // different system prompt and without tools, so they never match.
      ...(model.adaptiveThinking && {
        providerOptions: {
          anthropic: {
            // The type is spelled out because the API rejects the binding
            // setting on its own; adaptive is what these models run anyway.
            thinking: { type: "adaptive", blockBinding: this.ANTHROPIC_BLOCK_BINDING }
          } satisfies AnthropicProviderOptions
        }
      })
    });

    return text;
  }

  private isWithinLimit(messages: ChatMessage[], limit: number): boolean {
    const isWithinLimit = isWithinTokenLimit(messages, limit);

    return !!isWithinLimit;
  }

  private async preProcess(
    messages: UIMessage[],
    model: Model,
    userId: string,
    agent?: Agent,
    conversationId?: string
  ): Promise<UIMessage[]> {
    if (!conversationId) {
      return messages;
    }

    // First, see if we fit as-is (with agent instructions if any)
    const systemPrompt = agent?.instructions
      ? [
          {
            id: uuidv4(),
            role: "system" as const,
            parts: [
              { type: "text" as const, text: (await this.prepareSystemPrompt(agent, userId)) ?? "" }
            ]
          }
        ]
      : [];
    let testFull = [...systemPrompt, ...messages];

    if (
      this.isWithinLimit(
        this.convertToChatMessages(testFull),
        model.tokenLimit * this.LIMIT_MULTIPLIER
      )
    ) {
      return messages;
    }

    // We only do the chunking logic if there's a summary
    const summary = await getLastSummary(conversationId);
    if (!summary) {
      return messages;
    }

    let parentIndex = -1;
    if (summary.parentId) {
      const parentMsg = await getConversationMessage(conversationId, summary.parentId);
      if (!parentMsg) {
        throw new Error("Parent message not found");
      }
      // Find where that parent message appears in the local messages array
      parentIndex = messages.findLastIndex(
        (message) => message.parts === parentMsg.parts && message.role === parentMsg.role
      );
      if (parentIndex === -1) {
        throw new Error("Message not found");
      }
    } else {
      // If there's a summary but no parentId, treat it as summarizing everything
      // except possibly the very last user message
      parentIndex = messages.length - 2; // i.e., up to second last message
    }

    // We'll try to keep the last up to 20 messages before the summary
    const messagesBeforeSummary = messages.slice(0, parentIndex + 1);
    const messagesAfterSummary = messages.slice(parentIndex + 1);

    let chunkSize = Math.min(20, messagesBeforeSummary.length);
    let finalMessages: UIMessage[] = [];

    // Try decreasing chunkSize by 2 until we fit
    while (chunkSize >= 0) {
      // Gather only the last `chunkSize` messages before the summary
      const contextSlice = messagesBeforeSummary.slice(messagesBeforeSummary.length - chunkSize);

      // Insert the summary as a message just after that context
      finalMessages = [
        {
          role: summary.role,
          parts: summary.parts as UIMessagePart<UIDataTypes, UITools>[],
          id: summary.id
        },
        ...contextSlice,
        ...messagesAfterSummary
      ];

      // Re-check with agent instructions
      testFull = agent?.instructions
        ? [
            {
              id: uuidv4(),
              role: "system",
              parts: [
                {
                  type: "text" as const,
                  text: (await this.prepareSystemPrompt(agent, userId)) ?? ""
                }
              ]
            },
            ...finalMessages
          ]
        : finalMessages;

      if (
        this.isWithinLimit(
          this.convertToChatMessages(testFull),
          model.tokenLimit * this.LIMIT_MULTIPLIER
        )
      ) {
        return finalMessages;
      }
      chunkSize -= 2;
    }

    // As a fallback, if we cannot get under the limit at all,
    // just return the summary plus the very last message
    return [
      {
        role: summary.role,
        parts: summary.parts as UIMessagePart<UIDataTypes, UITools>[],
        id: summary.id
      },
      messages.at(-1)!
    ];
  }

  private async postProcess(
    messages: UIMessage[],
    model: Model,
    userId: string,
    agent?: Agent,
    conversationId?: string,
    messageId?: string
  ) {
    if (!conversationId) {
      return messages;
    }

    const messagesWithSystemPrompt = agent?.instructions
      ? [
          {
            id: uuidv4(),
            role: "system" as const,
            parts: [
              { type: "text" as const, text: (await this.prepareSystemPrompt(agent, userId)) ?? "" }
            ]
          },
          ...messages
        ]
      : messages;

    if (
      this.isWithinLimit(
        this.convertToChatMessages(messagesWithSystemPrompt),
        model.tokenLimit * this.LIMIT_MULTIPLIER
      )
    ) {
      return messages;
    }

    const summary = await this.generateSummary(
      messages,
      model,
      await this.prepareSystemPrompt(agent, userId)
    );
    await addConversationMessage(
      conversationId,
      [{ type: "text", text: summary }],
      "user",
      userId,
      messageId,
      true
    );

    return messages;
  }

  public async generateConversationName(
    messages: Omit<UIMessage, "id">[],
    modelId: string,
    userId: string
  ): Promise<string> {
    if (messages.length === 0) {
      return "New Chat";
    }

    const prompt = `Generate a concise, engaging title of five words or fewer for this conversation based on the following messages. The title should capture the main theme or topic without revealing specific details or spoilers.\n\n---\n\n${messages
      .map(({ role, parts }) => `${role}: ${formatMessageContent(parts)}`)
      .join("\n")}`;

    const titleGenerator = await getAgentByName(userId, "Title Generator");

    const text = await this.backgroundText({
      model: this.client(modelId),
      messages: [
        {
          role: "user",
          content: prompt
        }
      ],
      system: titleGenerator?.instructions ?? undefined,
      providerOptions: {
        google: this.GOOGLE_SETTINGS as GoogleGenerativeAIProviderOptions
      }
    });

    return text.trim().replaceAll('"', "").replaceAll("*", "");
  }

  public async generateFollowUps(messages: DBMessage[], modelId: string): Promise<string[]> {
    const prompt =
      "Based on the following conversation, suggest three possible follow-up questions or next steps the user might say. Respond with a numbered list of exactly three items, no additional commentary. Follow the style and tone of the user's existing messages as closely as possible, especially in longer conversations. Do not enclose the suggestions in quotes.";

    const context = messages
      .map(({ role, parts }) => `${role}: ${formatMessageContent(parts)}`)
      .join("\n");

    const text = await this.backgroundText({
      model: this.client(modelId),
      messages: [
        {
          role: "user",
          content: prompt + "\n\n---\n\n" + context
        }
      ],
      providerOptions: {
        google: this.GOOGLE_SETTINGS as GoogleGenerativeAIProviderOptions
      }
    });

    // Split by lines and strip numbering and quotes
    return text
      .split("\n")
      .map((line) =>
        line
          .replace(/^\s*\d+\.\s*/, "")
          .replace(/["“”]/g, "")
          .trim()
      )
      .filter((line) => line.length > 0)
      .slice(0, 3);
  }

  /**
   * Asks a small model who should speak next in a group conversation. It is
   * asked for a structured answer: one of the names it may pick (or USER)
   * and a one-sentence reason, so the choice is constrained by the provider
   * rather than read out of prose. Models and providers that can't do that
   * are asked again for plain text, which `parseNextSpeaker` reads; `next`
   * is then whatever the model wrote.
   */
  public async chooseNextSpeaker(
    participants: GroupParticipant[],
    transcript: TranscriptEntry[],
    modelId: string,
    userName: string,
    options: { required?: boolean; lastSpeaker?: string } = {}
  ): Promise<{ next: string; reason?: string; structured: boolean }> {
    const ask = (structured: boolean) => ({
      model: this.client(modelId),
      messages: [
        {
          role: "user" as const,
          content: buildNextSpeakerPrompt(participants, transcript, displayName(userName), {
            ...options,
            structured
          })
        }
      ],
      providerOptions: {
        google: this.GOOGLE_SETTINGS as GoogleGenerativeAIProviderOptions
      }
    });

    const choices = nextSpeakerOptions(participants, options);
    if (choices.length > 0) {
      try {
        const request = {
          ...ask(true),
          output: Output.object({
            name: "next_speaker",
            schema: z.object({
              next: z.enum(choices as [string, ...string[]]).describe("Who speaks next"),
              reason: z
                .string()
                .describe("One short sentence, addressed to the user, on why this choice")
            })
          })
        };
        const output = this.streamBackgroundTasks
          ? await streamText({ ...request, onError: () => {} }).output
          : (await generateText(request)).output;
        return { next: output.next, reason: output.reason, structured: true };
      } catch (error) {
        if (error instanceof ClaudeRateLimitError) throw error;
        console.warn(
          `Structured next-speaker choice failed with ${modelId}; asking for plain text:`,
          error
        );
      }
    }

    const text = await this.backgroundText(ask(false));
    return { next: text, structured: false };
  }

  private async prepareSystemPrompt(
    agent: Agent | undefined,
    userId: string,
    {
      imageGeneration = false,
      chess = false,
      mcpServers = [],
      participants
    }: {
      imageGeneration?: boolean;
      chess?: boolean;
      mcpServers?: McpSession["servers"];
      participants?: GroupParticipant[];
    } = {}
  ): Promise<string | undefined> {
    const user = await getUser(userId);

    if (!user) return corePrompt;

    // Guidelines for optional tools only make sense when the tool is offered.
    const extraGuidelines = [
      imageGeneration && imageGuidelines,
      chess && chessGuidelines,
      mcpServers.length > 0 &&
        mcpGuidelines.replace(
          "{{servers}}",
          mcpServers
            .map(({ name, prefix }) => `- ${name}: tools named \`${prefix}_...\``)
            .join("\n")
        )
    ]
      .filter((guidelines): guidelines is string => !!guidelines)
      .map((guidelines) => guidelines.trim());
    const toolGuidelines =
      extraGuidelines.length > 0
        ? baseToolGuidelines.replace(
            "</tool_use_guidelines>",
            `${extraGuidelines.join("\n\n")}\n\n</tool_use_guidelines>`
          )
        : baseToolGuidelines;

    let baseInstructions = "";
    if (user.useBaseInstructions) {
      baseInstructions = user.customBaseInstructions || corePrompt;
    }

    let finalPrompt: string;

    if (!agent) {
      finalPrompt = baseInstructions ? baseInstructions + "\n\n" + toolGuidelines : toolGuidelines;
    } else if (agent.type === AgentType.Default) {
      finalPrompt = baseInstructions
        ? baseInstructions +
          "\n\n" +
          toolGuidelines +
          "\n\n<special_instructions>\n\n" +
          agent.instructions +
          "\n\n</special_instructions>"
        : toolGuidelines +
          "\n\n<special_instructions>\n\n" +
          agent.instructions +
          "\n\n</special_instructions>";
    } else {
      // Get verbosity instruction based on agent's verbosity setting
      const getVerbosityInstruction = (verbosity: string | null | undefined): string => {
        switch (verbosity) {
          case "concise":
            return "- Keep responses concise (no longer than ~200 words), and allow {{user}} to respond to {{char}}'s actions or statements. I.E., avoid skipping forward or having {{char}} do multiple things in one response.";
          case "verbose":
            return "- Provide detailed, comprehensive responses that fully explore {{char}}'s thoughts, emotions, and actions. Take time to describe the scene, {{char}}'s internal state, and the nuances of their interactions. Feel free to write longer responses that capture the depth of the moment.";
          case "default":
          default:
            return ""; // No specific verbosity instruction for default
        }
      };

      // The verbosity instruction uses {{char}} and {{user}} too, so it goes
      // in before those are substituted.
      const prompt = charPrompt
        .replace("{{character_definition}}", agent.instructions)
        .replace("{{verbosity}}", getVerbosityInstruction(agent.verbosity))
        .replaceAll("{{char}}", agent.name)
        .replaceAll("{{user}}", displayName(user.username));

      finalPrompt = baseInstructions
        ? baseInstructions + "\n\n" + toolGuidelines + "\n\n" + prompt
        : toolGuidelines + "\n\n" + prompt;
    }

    if (agent && participants) {
      finalPrompt +=
        "\n\n" + buildGroupPrompt(groupGuidelines, agent, participants, displayName(user.username));
    }

    const currentDate = new Date().toISOString().split("T")[0];
    const metadata = `\n\n<metadata>\nCurrent Date: ${currentDate}\nUser: ${user.username}\n</metadata>`;
    finalPrompt += metadata;

    return finalPrompt;
  }

  private convertToChatMessages(messages: UIMessage[]): ChatMessage[] {
    return messages.map((message) => ({
      role: message.role,
      content: formatMessageContent(message.parts)
    }));
  }
}

export default AIService;
