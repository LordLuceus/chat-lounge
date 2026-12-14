<script lang="ts">
  import { browser } from "$app/environment";
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import Message from "$lib/components/Message.svelte";
  import ModelSelector from "$lib/components/ModelSelector.svelte";
  import Recorder from "$lib/components/Recorder.svelte";
  import TtsSettings from "$lib/components/TtsSettings.svelte";
  import { Button } from "$lib/components/ui/button";
  import { Textarea } from "$lib/components/ui/textarea";
  import { Toggle } from "$lib/components/ui/toggle";
  import {
    createAttachedFilePart,
    decodeTextFile,
    findMentionedAgents,
    formatMessageContent,
    getMessageSiblings,
    getMessageSpeaker,
    isEmptyAssistantMessage,
    MAX_TEXT_ATTACHMENT_BYTES,
    resolveVoiceId,
    sanitizeFilename,
    speakerMetadata,
    TEXT_FILE_ACCEPT,
    type DiscussionMode,
    type GroupParticipant,
    type NextSpeakerResult
  } from "$lib/helpers";
  import type { ApiKeyMap } from "$lib/helpers/api-key-utils";
  import type { ConversationWithMessageMap } from "$lib/server/conversations-service";
  import {
    audioFilename,
    conversationStore,
    currentAudioUrl,
    downloadUrl,
    newConversation,
    selectedTtsModel,
    selectedVoice,
    ttsProps,
    voices
  } from "$lib/stores";
  import { extractYouTubeUrls } from "$lib/helpers/youtube";
  import { type DBMessage, ReasoningType } from "$lib/types/db";
  import { ModelID } from "$lib/types/elevenlabs";
  import { Chat } from "@ai-sdk/svelte";
  import type { AIProvider } from "@prisma/client";
  import { createMutation, useQueryClient } from "@tanstack/svelte-query";
  import {
    DefaultChatTransport,
    type FileUIPart,
    type UIDataTypes,
    type UIMessagePart,
    type UITools
  } from "ai";
  import { PersistedState } from "runed";
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { v4 as uuidv4 } from "uuid";

  interface ModelData {
    id: string;
    name: string;
    reasoningType: ReasoningType;
    deprecated: boolean;
    supportsImages: boolean;
    supportsVideo: boolean;
  }

  interface ProviderGroup {
    provider: AIProvider;
    models: ModelData[];
    deprecatedModels: ModelData[];
  }

  interface Props {
    agent?: { id: string; name: string; preferredVoiceId?: string | null } | undefined;
    apiKeys: ApiKeyMap | undefined;
    modelGroups: ProviderGroup[] | undefined;
    selectedModelId?: string | undefined;
    initialMessages?: DBMessage[] | undefined;
    folderId?: string | undefined;
    /** Set for a multi-agent conversation: its agents and how they take turns. */
    group?:
      | { participants: GroupParticipant[]; discussionMode: DiscussionMode; maxAutoTurns: number }
      | undefined;
  }

  let {
    agent = undefined,
    apiKeys,
    modelGroups,
    selectedModelId = $bindable(undefined),
    initialMessages = undefined,
    folderId = undefined,
    group = undefined
  }: Props = $props();

  let chatForm: HTMLFormElement | null = $state(null);
  let startSound: HTMLAudioElement;
  let finishSound: HTMLAudioElement;
  let voiceMessage: string | null = $state(null);

  // The thinking parameter we send to the API
  let thinking = $state(false);

  // Persisted thinking mode setting for hybrid models
  const thinkingMode = new PersistedState<boolean>("thinkingMode", false);

  // Find selected model details
  const selectedModel = $derived(() => {
    if (!selectedModelId || !modelGroups) return null;
    for (const group of modelGroups) {
      const model = [...group.models, ...group.deprecatedModels].find(
        (m) => m.id === selectedModelId
      );
      if (model) return { ...model, provider: group.provider };
    }
    return null;
  });

  // Only Google's API takes YouTube links as video input directly; other
  // providers would try to download the watch page as a file.
  const acceptsYouTube = $derived(
    selectedModel()?.provider === "google" && selectedModel()?.supportsVideo === true
  );

  $effect(() => {
    const model = selectedModel();
    switch (model?.reasoningType) {
      case ReasoningType.None:
        thinking = false;
        break;
      case ReasoningType.Full:
        thinking = true;
        break;
      case ReasoningType.Hybrid:
        thinking = thinkingMode.current;
        break;
      default:
        thinking = false;
        break;
    }
  });

  let controller: AbortController;
  let signal: AbortSignal;

  const initialMessageCount = 20;
  let visibleMessageCount = $state(initialMessageCount);
  let chatInput = $state("");

  // File upload state
  interface AttachedFile {
    id: string;
    mediaType: string;
    dataUrl: string; // Temporary preview only
    key: string; // R2 key - what gets stored in DB
    url: string; // 24h presigned URL for AI
    filename: string;
    uploading?: boolean;
    /** Set for text files, which are sent inside the message, not uploaded. */
    content?: string;
  }
  let attachedFiles = $state<AttachedFile[]>([]);
  let fileInputRef: HTMLInputElement | null = $state(null);

  // Track storage parts for each message (for conversation creation)
  let messageStorageParts = $state<
    Map<string, Array<{ type: "file"; key: string; mediaType: string; filename: string }>>
  >(new Map());

  const client = useQueryClient();

  const createConversationMutation = createMutation<ConversationWithMessageMap>(() => ({
    mutationFn: async () => {
      // Process messages to replace file URLs with R2 keys
      const processedMessages = chat.messages.map((msg, index) => {
        const storageParts = messageStorageParts.get(index.toString());

        if (!storageParts || !msg.parts) return msg;

        // Replace file URLs with R2 keys in message parts
        const updatedParts = msg.parts.map((part) => {
          if (part.type === "file" && "url" in part) {
            // Find matching storage part by filename
            const storagePart = storageParts.find((sp) => {
              const filename = sp.key.split("/").pop();
              return part.filename === filename || part.url?.includes(filename || "");
            });
            if (storagePart) {
              return storagePart;
            }
          }
          return part;
        });

        return { ...msg, parts: updatedParts };
      });

      const response = await fetch("/api/conversations", {
        method: "POST",
        body: JSON.stringify({
          agentId: agent?.id,
          modelId: selectedModelId,
          messages: processedMessages,
          folderId: folderId
        })
      });

      // Clear tracked storage parts after conversation is created
      messageStorageParts.clear();

      return response.json();
    },
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["conversations"] });
      client.invalidateQueries({ queryKey: ["agents"] });
    }
  }));

  const chat = new Chat({
    onFinish: async ({ message }) => {
      if (voiceMessage) {
        ttsProps.set({
          text: formatMessageContent(message.parts),
          voice: voiceFor(message),
          signal,
          modelId: $selectedTtsModel?.value || ModelID.ElevenTurboV2
        });
        setVoiceMessage("");
      } else {
        finishSound.play();
      }

      if (!$conversationStore && chat.status !== "error") {
        createConversationMutation.mutate(undefined, {
          onSuccess: async (data) => {
            if (data.id) {
              newConversation.set(true);
              await goto(`${agent?.id ? "/agents/" + agent.id : ""}/conversations/${data.id}`, {
                keepFocus: true,
                noScroll: true
              });
              newConversation.set(false);
            }
          }
        });
      } else if ($conversationStore && chat.status !== "error")
        client.invalidateQueries({ queryKey: ["conversations"] });
    },
    messages: untrack(() => initialMessages),
    transport: new DefaultChatTransport({ api: "/api/chat" })
  });

  const visibleMessages = $derived(chat.messages.slice(-visibleMessageCount));

  // Multi-agent conversations. Each agent's reply is a request of its own:
  // the chat adds an empty assistant message carrying the agent's name, and
  // the reply streams into it. A round is a series of such turns: in a round
  // table, every agent (or the ones the message @mentions) in order; in an
  // autonomous discussion, whoever the server picks after each reply, until
  // it hands back to the user or the turn limit is reached.
  const participants = $derived(group?.participants ?? []);
  const isGroup = $derived(participants.length > 0);

  let roundActive = $state(false);
  // What is happening during a round, and afterwards why it ended.
  let roundStatus = $state("");
  let roundOutcome = $state("");
  let stopRequested = false;
  // The turns a failed round still had to take, for "Try again".
  let failedRound: {
    queue: GroupParticipant[];
    extra: Record<string, unknown>;
    autonomous: boolean;
    newMessage?: string;
  } | null = $state(null);

  const busy = $derived(roundActive || chat.status === "streaming" || chat.status === "submitted");

  const lastSpeaker = $derived.by(() => {
    const last = chat.messages.at(-1);
    if (last?.role !== "assistant") return undefined;
    const speaker = getMessageSpeaker(last);
    return participants.find((agent) => agent.id === speaker?.agentId);
  });

  // Reading aloud: an agent's replies use its preferred voice when the user
  // has that voice, and the selected voice otherwise. In a group conversation
  // that is decided per reply, by the agent that wrote it.
  function voiceFor(message: { metadata?: unknown }) {
    const speaker = isGroup
      ? participants.find((participant) => participant.id === getMessageSpeaker(message)?.agentId)
      : agent;
    return resolveVoiceId(speaker?.preferredVoiceId, $voices, $selectedVoice?.value);
  }

  /** The agents that speak in a voice of their own, for the note under the voice picker. */
  const agentVoices = $derived(
    (isGroup ? participants : agent ? [agent] : []).flatMap((speaker) => {
      const voice = $voices?.find((voice) => voice.voice_id === speaker.preferredVoiceId);
      return voice ? [{ id: speaker.id, agent: speaker.name, voice: voice.name }] : [];
    })
  );

  function requestBody(extra: Record<string, unknown> = {}) {
    return {
      modelId: selectedModelId,
      agentId: agent?.id,
      conversationId: $conversationStore?.id,
      thinking,
      ...extra
    };
  }

  /** One agent's turn. Resolves to whether the round can carry on. */
  async function speak(speaker: GroupParticipant, extra: Record<string, unknown>, note = "") {
    roundStatus = `${speaker.name} is replying…${note}`;
    await chat.sendMessage(
      {
        role: "assistant",
        parts: [],
        metadata: speakerMetadata(speaker)
      } as unknown as Parameters<typeof chat.sendMessage>[0],
      {
        body: requestBody({
          ...extra,
          agentId: speaker.id,
          // The agent may answer with its own model, so the server decides
          // whether to think; this is the user's preference for hybrid models.
          thinkingPreferred: thinkingMode.current
        })
      }
    );

    // A turn that failed or was stopped before any output leaves its
    // placeholder behind.
    if (isEmptyAssistantMessage(chat.messages.at(-1))) {
      chat.messages = chat.messages.slice(0, -1);
    }
    return chat.status !== "error" && !stopRequested;
  }

  /** Asks the server who speaks next; undefined when it couldn't be asked. */
  async function chooseNextSpeaker(
    required: boolean,
    newMessage?: string
  ): Promise<NextSpeakerResult | undefined> {
    roundStatus = "Choosing who speaks next…";
    try {
      const response = await fetch(`/api/conversations/${$conversationStore?.id}/next-speaker`, {
        method: "POST",
        body: JSON.stringify({ required, newMessage })
      });
      return response.ok ? await response.json() : undefined;
    } catch {
      return undefined;
    }
  }

  const moderatorName = (choice: NextSpeakerResult) =>
    choice.moderatorModel ? `the moderator model (${choice.moderatorModel})` : "the moderator";

  /**
   * Runs a round: the queued agents speak in order and, in an autonomous
   * discussion, the server then picks further speakers. `extra` goes with the
   * first turn's request, which is the one that saves the user's message.
   */
  async function runRound(
    queue: GroupParticipant[],
    {
      extra = {},
      autonomous = false,
      newMessage
    }: { extra?: Record<string, unknown>; autonomous?: boolean; newMessage?: string } = {}
  ) {
    if (!group || roundActive) return;
    roundActive = true;
    stopRequested = false;
    failedRound = null;
    followups = [];
    roundOutcome = "";

    const pending = [...queue];
    const limit = autonomous ? group.maxAutoTurns : pending.length;
    let turns = 0;
    // Why the round ended, when that isn't plain from the conversation.
    let outcome = "";

    try {
      while (turns < limit && !stopRequested) {
        let speaker = pending.shift();
        let note = "";
        if (!speaker && autonomous) {
          const choice = await chooseNextSpeaker(turns === 0, turns === 0 ? newMessage : undefined);
          if (stopRequested) break;
          if (!choice) {
            outcome = "The discussion stopped: the next speaker couldn't be chosen.";
            break;
          }
          const because = choice.moderatorReason ? ` Its reason: “${choice.moderatorReason}”` : "";
          if (choice.reason === "handed_back") {
            outcome = `The discussion ended after ${turns} ${turns === 1 ? "reply" : "replies"}: ${moderatorName(choice)} judged it's your turn.${because}`;
            break;
          }
          speaker = participants.find((agent) => agent.id === choice.agentId);
          if (choice.reason === "rotation") {
            note = choice.moderatorModel
              ? ` Next in speaking order: ${moderatorName(choice)} gave no clear answer.`
              : " Next in speaking order: no model was available to choose.";
          } else if (because) {
            note = ` Chosen by ${moderatorName(choice)}.${because}`;
          }
        }
        if (!speaker) break;

        const turnExtra = turns === 0 ? extra : {};
        const carryOn = await speak(speaker, turnExtra, note);
        if (chat.status === "error") {
          failedRound = {
            queue: [speaker, ...pending],
            extra: turnExtra,
            autonomous,
            newMessage: turns === 0 ? newMessage : undefined
          };
        }
        if (!carryOn) break;
        turns++;
      }

      if (stopRequested) {
        outcome = autonomous ? "You stopped the discussion." : "You stopped the round.";
      } else if (autonomous && turns >= limit && chat.status !== "error") {
        outcome = `The discussion paused after ${turns} ${turns === 1 ? "reply" : "replies"} in a row, the limit for this conversation. Choose "Continue discussion" to carry on.`;
      }
    } finally {
      roundActive = false;
      roundStatus = "";
      roundOutcome = outcome;
      // The conversation isn't synced from the server mid-round (see below).
      client.invalidateQueries({ queryKey: ["conversations"] });
    }
  }

  /** Starts the round that answers a message the user just sent or edited. */
  function answerUserMessage(text: string, extra: Record<string, unknown> = {}) {
    if (!group) return;
    const mentioned = findMentionedAgents(text, participants);
    if (group.discussionMode === "autonomous") {
      return runRound(mentioned, { extra, autonomous: true, newMessage: text });
    }
    return runRound(mentioned.length > 0 ? mentioned : participants, { extra });
  }

  function stopGenerating() {
    stopRequested = true;
    chat.stop();
  }

  function regenerateLast() {
    followups = [];
    if (!isGroup) {
      chat.regenerate({ body: requestBody({ regenerate: true }) });
      return;
    }
    if (!lastSpeaker) return;
    const speaker = lastSpeaker;
    chat.messages = chat.messages.slice(0, -1);
    runRound([speaker], { extra: { regenerate: true } });
  }

  function retry() {
    if (!isGroup) {
      chat.regenerate({ body: requestBody() });
    } else if (failedRound) {
      const { queue, ...options } = failedRound;
      runRound(queue, options);
    }
  }

  /** Sends a new user message, to the model or, in a group, to the agents. */
  function sendUserMessage(
    parts: UIMessagePart<UIDataTypes, UITools>[],
    extra: Record<string, unknown> = {}
  ) {
    if (isGroup) {
      if (roundActive) return;
      // Like any unsaved message, it has none of the stored message's fields yet.
      chat.messages = [
        ...chat.messages,
        { id: uuidv4(), role: "user", parts } as unknown as DBMessage
      ];
      answerUserMessage(formatMessageContent(parts.filter((part) => part.type === "text")), extra);
      return;
    }

    // The cast is because a new message has none of the stored message's
    // fields yet, which the text/files form of this call doesn't ask for.
    chat.sendMessage({ parts } as unknown as Parameters<typeof chat.sendMessage>[0], {
      body: requestBody(extra)
    });
  }

  let followups: string[] = $state([]);
  const followupsMutation = createMutation<string[]>(() => ({
    mutationFn: async () =>
      (
        await fetch(`/api/conversations/${$conversationStore?.id}/followups`, {
          method: "POST"
        })
      ).json(),
    onSuccess: (data) => (followups = data),
    onError: () => toast.error("Failed to load follow-up suggestions.")
  }));

  function loadMoreMessages() {
    const newVisibleCount = visibleMessageCount + 20;
    visibleMessageCount = Math.min(newVisibleCount, chat.messages.length);
  }

  function loadAllMessages() {
    visibleMessageCount = chat.messages.length;
  }

  function handleMessageSubmit(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!chatForm) return;
      chatForm.requestSubmit();
    }
  }

  function handleFocusChatInput(event: KeyboardEvent) {
    if (event.key === "Escape" && event.shiftKey) {
      event.preventDefault();
      focusChatInput();
    }
  }

  function focusChatInput() {
    if ($newConversation) return;
    if (!chatForm) return;
    const chatInput = chatForm.querySelector("textarea") as HTMLTextAreaElement;
    if (!chatInput) return;
    setTimeout(() => {
      chatInput.focus();
    }, 0);
  }

  async function copyLastMessage() {
    if (!chat.messages) return;
    const lastMessage = chat.messages.at(-1);
    if (lastMessage?.role !== "assistant") return;
    await navigator.clipboard.writeText(formatMessageContent(lastMessage.parts));
    toast.success("Last message copied to clipboard.");
  }

  function handleCopyLastMessage(event: KeyboardEvent) {
    if (event.ctrlKey && event.shiftKey && event.key === "C") {
      event.preventDefault();
      copyLastMessage();
    }
  }

  const IMAGE_TYPES = "image/png,image/jpeg,image/jpg,image/gif,image/webp";
  const VIDEO_TYPES =
    "video/mp4,video/mpeg,video/quicktime,video/webm,video/x-flv,video/3gpp,video/avi,video/wmv";
  const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

  let uploadStatus = $state("");

  // YouTube links in the draft that will be sent as video input.
  const youtubeUrls = $derived(acceptsYouTube ? extractYouTubeUrls(chatInput) : []);

  // Announce when links are first detected (or the count changes), not on every keystroke.
  let announcedYouTubeCount = 0;
  $effect(() => {
    const count = youtubeUrls.length;
    if (count === announcedYouTubeCount) return;
    announcedYouTubeCount = count;
    if (count > 0) {
      uploadStatus =
        count === 1
          ? "YouTube link detected. It will be sent as a video."
          : `${count} YouTube links detected. They will be sent as videos.`;
    }
  });

  // Text files are sent as text, so every model takes them; images and
  // videos depend on the model.
  const acceptsImages = $derived(selectedModel()?.supportsImages !== false);
  const acceptsVideo = $derived(selectedModel()?.supportsVideo === true);

  const acceptedFileTypes = $derived(
    [acceptsImages && IMAGE_TYPES, acceptsVideo && VIDEO_TYPES, TEXT_FILE_ACCEPT]
      .filter(Boolean)
      .join(",")
  );

  const attachLabel = $derived(
    acceptsImages && acceptsVideo
      ? "Attach images, videos or text files"
      : acceptsVideo
        ? "Attach videos or text files"
        : acceptsImages
          ? "Attach images or text files"
          : "Attach text files"
  );

  // Text files are read here and sent inside the message, so there is no
  // upload; anything that isn't valid text is turned away.
  async function attachTextFile(file: File) {
    if (file.size > MAX_TEXT_ATTACHMENT_BYTES) {
      toast.error(`${file.name} exceeds the ${MAX_TEXT_ATTACHMENT_BYTES / 1024}KB text file limit`);
      return;
    }

    const content = decodeTextFile(await file.arrayBuffer());
    if (content === null) {
      toast.error(`${file.name} isn't an image, video or text file`);
      return;
    }
    if (!content.trim()) {
      toast.error(`${file.name} is empty`);
      return;
    }

    attachedFiles.push({
      id: crypto.randomUUID(),
      mediaType: "text/plain",
      dataUrl: "",
      key: "",
      url: "",
      filename: sanitizeFilename(file.name),
      content
    });
    uploadStatus = `${file.name} attached`;
  }

  // Videos upload straight to R2 via a presigned PUT URL, bypassing the app
  // server's body size limit. Images keep the base64 path through /api/upload.
  async function uploadVideo(file: File) {
    if (file.size > MAX_VIDEO_BYTES) {
      toast.error(`${file.name} exceeds the 100MB video limit`);
      return;
    }

    const id = crypto.randomUUID();
    attachedFiles.push({
      id,
      mediaType: file.type,
      dataUrl: "",
      key: "",
      url: "",
      filename: file.name,
      uploading: true
    });
    uploadStatus = `Uploading ${file.name}`;

    try {
      const response = await fetch("/api/upload/video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, mimeType: file.type, size: file.size })
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? "Could not start upload");
      }

      const { key, uploadUrl, url } = await response.json();

      const put = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file
      });

      if (!put.ok) throw new Error(`Storage rejected the upload (${put.status})`);

      attachedFiles = attachedFiles.map((f) =>
        f.id === id ? { ...f, key, url, uploading: false } : f
      );
      uploadStatus = `${file.name} uploaded`;
    } catch (err) {
      uploadStatus = "";
      toast.error(
        `Failed to upload ${file.name}: ${err instanceof Error ? err.message : "unknown error"}`
      );
      removeFile(id);
    }
  }

  // File upload handlers
  async function handleFileSelect(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files || []);

    for (const file of files) {
      if (file.type.startsWith("video/")) {
        if (!selectedModel()?.supportsVideo) {
          toast.error(`${selectedModel()?.name ?? "This model"} doesn't accept video`);
          continue;
        }
        uploadVideo(file);
        continue;
      }

      if (!file.type.startsWith("image/")) {
        attachTextFile(file);
        continue;
      }

      if (!acceptsImages) {
        toast.error(`${selectedModel()?.name ?? "This model"} doesn't accept images`);
        continue;
      }

      // Validate size
      if (file.size > 5 * 1024 * 1024) {
        toast.error(`${file.name} exceeds 5MB limit`);
        continue;
      }

      // Create preview
      const reader = new FileReader();
      reader.onload = (e) => {
        const id = crypto.randomUUID();
        const dataUrl = e.target?.result as string;
        attachedFiles.push({
          id,
          mediaType: file.type,
          dataUrl, // For preview only
          key: "", // Will be filled after upload
          url: "", // Will be filled after upload
          filename: file.name,
          uploading: true
        });

        // Upload to R2 for storage
        uploadFile(id, dataUrl, file.name);
      };
      reader.readAsDataURL(file);
    }

    // Reset input
    if (input) input.value = "";
  }

  async function uploadFile(fileId: string, dataUrl: string, filename: string) {
    try {
      const response = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataUrl, filename })
      });

      if (!response.ok) throw new Error("Upload failed");

      const { key, url } = await response.json();

      // Update file with R2 key and presigned URL
      attachedFiles = attachedFiles.map((f) =>
        f.id === fileId ? { ...f, key, url, uploading: false } : f
      );
    } catch (err) {
      toast.error(`Failed to upload ${filename}`);
      removeFile(fileId);
    }
  }

  function removeFile(fileId: string) {
    attachedFiles = attachedFiles.filter((f) => f.id !== fileId);
  }

  async function handlePaste(event: ClipboardEvent) {
    const items = event.clipboardData?.items;
    if (!items) return;

    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("video/")) {
        event.preventDefault();
        const file = item.getAsFile();
        if (!file) continue;
        if (!selectedModel()?.supportsVideo) {
          toast.error(`${selectedModel()?.name ?? "This model"} doesn't accept video`);
          continue;
        }
        uploadVideo(file);
      } else if (item.type.startsWith("image/")) {
        event.preventDefault();
        const file = item.getAsFile();
        if (file) {
          // Reuse file select logic
          const reader = new FileReader();
          reader.onload = (e) => {
            const id = crypto.randomUUID();
            const dataUrl = e.target?.result as string;
            const filename = `pasted-${Date.now()}.png`;
            attachedFiles.push({
              id,
              mediaType: file.type,
              dataUrl,
              key: "",
              url: "",
              filename,
              uploading: true
            });
            uploadFile(id, dataUrl, filename);
          };
          reader.readAsDataURL(file);
        }
      } else if (item.kind === "file") {
        // A file copied from the file manager; plain text pastes as usual.
        const file = item.getAsFile();
        if (!file) continue;
        event.preventDefault();
        attachTextFile(file);
      }
    }
  }

  onMount(() => {
    focusChatInput();
    startSound = new Audio("/assets/begin.mp3");
    finishSound = new Audio("/assets/typing.wav");

    handleModelSelection();

    controller = new AbortController();
    signal = controller.signal;
  });

  onDestroy(() => {
    // Leaving the conversation ends a round of agents' turns; the next turn
    // would otherwise be sent on behalf of a chat that is no longer shown.
    if (roundActive) stopGenerating();

    if (browser) {
      if (startSound) {
        startSound.pause();
        startSound.remove();
      }
      if (finishSound) {
        finishSound.pause();
        finishSound.remove();
      }

      if (!$newConversation) resetAudio();
      conversationStore.set(null);
    }
  });

  function handleModelSelection() {
    if (!selectedModelId && modelGroups) {
      const storedModelId = localStorage.getItem("selectedModelId");
      if (storedModelId) {
        // Check if stored model exists in current modelGroups
        const modelExists = modelGroups.some((group) =>
          [...group.models, ...group.deprecatedModels].some((m) => m.id === storedModelId)
        );
        if (modelExists) {
          selectedModelId = storedModelId;
        } else {
          // Default to first model
          selectedModelId = modelGroups[0]?.models[0]?.id;
        }
      } else {
        // Default to first model
        selectedModelId = modelGroups[0]?.models[0]?.id;
      }
    }
  }

  function handleModelSelect(modelId: string) {
    selectedModelId = modelId;
    localStorage.setItem("selectedModelId", modelId);
  }

  function setVoiceMessage(message: string) {
    voiceMessage = message;
  }

  function resetAudio() {
    ttsProps.set(null);
    currentAudioUrl.set(null);
    downloadUrl.set("");
    audioFilename.set("");
    controller?.abort();

    controller = new AbortController();
    signal = controller.signal;
  }

  $effect(() => {
    if (voiceMessage) {
      if (untrack(() => isGroup)) {
        const text = voiceMessage;
        untrack(() => sendUserMessage([{ type: "text", text }]));
        return;
      }
      chat.sendMessage(
        { text: voiceMessage },
        {
          body: {
            modelId: selectedModelId,
            agentId: agent?.id,
            conversationId: $conversationStore?.id,
            thinking
          }
        }
      );
    }
  });

  function resetConversation() {
    chat.messages = initialMessages || [];
    resetAudio();
    handleModelSelection();

    if (page.url.pathname === "/") {
      conversationStore.set(null);
    }
  }

  afterNavigate(async () => {
    if (!$newConversation) resetConversation();
    followups = [];
    await tick();
    focusChatInput();
  });

  // Keep the chat in step with the conversation as loaded from the server,
  // except while a reply is in flight. The server only persists a new branch
  // (an edited message and its reply) when the stream finishes, so a refetch
  // in the meantime (TanStack Query refetches on window focus, and other
  // actions invalidate the conversation) still describes the previous branch;
  // applying it would show that branch with the streaming reply appended.
  // onFinish refetches the conversation, which brings in the final state.
  // The same goes for a whole round of agents' turns in a group conversation,
  // which refetches when it ends.
  $effect(() => {
    if (!initialMessages) return;
    const status = untrack(() => chat.status);
    if (status === "streaming" || status === "submitted" || untrack(() => roundActive)) return;
    chat.messages = initialMessages;
  });

  async function handleEdit(
    id: string,
    parts: UIMessagePart<UIDataTypes, UITools>[],
    regenerate: boolean = true
  ) {
    const messageIndex = chat.messages.findIndex((message) => message.id === id);

    if (messageIndex === -1) return;

    const message = chat.messages[messageIndex];

    const updatedMessages = chat.messages.slice(0, messageIndex);

    const editedMessage = {
      ...message,
      parts,
      id: regenerate ? uuidv4() : id
    };
    updatedMessages.push(editedMessage);

    chat.messages = updatedMessages;

    await tick();

    if (regenerate && isGroup) {
      // The agents answer the edited message the way they would a new one.
      answerUserMessage(formatMessageContent(parts.filter((part) => part.type === "text")), {
        editedMessageId: id
      });
    } else if (regenerate) {
      chat.regenerate({
        body: {
          modelId: selectedModelId,
          agentId: agent?.id,
          conversationId: $conversationStore?.id,
          editedMessageId: id,
          thinking
        }
      });
    } else {
      const res = await fetch(`/api/conversations/${$conversationStore?.id}/messages/${id}`, {
        method: "PUT",
        body: JSON.stringify({ parts })
      });

      if (!res.ok) {
        toast.error("Failed to update message.");
      }

      client.invalidateQueries({ queryKey: ["conversations"] });
    }
  }

  function importConversation() {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.style.display = "none"; // Optionally hide the input element
    fileInput.accept = "application/json";

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];

      if (!file) return;

      const reader = new FileReader();

      reader.onload = async (event) => {
        const json = event.target?.result as string;
        const data = JSON.parse(json);
        const modelId = selectedModelId;

        if (!modelId || !json) return;

        try {
          const response = await fetch(`/api/conversations/import`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ data, modelId })
          });

          if (response.ok) {
            const conversation = await response.json();
            client.invalidateQueries({ queryKey: ["conversations"] });
            await goto(
              `${conversation.agentId ? "/agents/" + conversation.agentId : ""}/conversations/${conversation.id}`
            );
          } else {
            toast.error("Failed to import conversation.");
          }
        } catch (error) {
          console.error("Error importing conversation:", error);
        }
      };

      reader.readAsText(file); // Start reading the file once it's selected
    });

    fileInput.click();
  }

  $effect(() => {
    if (chat.status === "streaming" && !voiceMessage) {
      startSound.play();
    }
  });

  const messagePlaceholder = $derived(
    isGroup
      ? "Message the group (@name addresses one agent):"
      : agent
        ? `Message ${agent.name}:`
        : "Type your message:"
  );
</script>

<svelte:window
  onkeydown={(e) => {
    handleFocusChatInput(e);
    handleCopyLastMessage(e);
  }}
/>

<ModelSelector modelGroups={modelGroups || []} bind:selectedModelId onSelect={handleModelSelect} />

{#if apiKeys?.elevenlabs && $voices}
  <TtsSettings />
  {#if agentVoices.length > 0}
    <p class="text-sm text-muted-foreground">
      {#if isGroup}
        Read aloud in their own voices:
        {agentVoices.map(({ agent, voice }) => `${agent} (${voice})`).join(", ")}.
        {#if agentVoices.length < participants.length}
          The other agents use the voice selected above.
        {/if}
      {:else}
        {agentVoices[0].agent}'s replies are read aloud in its preferred voice, {agentVoices[0]
          .voice}, not the voice selected above.
      {/if}
    </p>
  {/if}
{/if}

<section>
  <div class="chat-list">
    {#if visibleMessageCount < chat.messages.length}
      <div class="load-buttons mb-2 flex space-x-2">
        <Button
          class="load-more-button"
          onclick={loadMoreMessages}
          aria-label="Load previous messages"
        >
          Load More Messages
        </Button>
        <Button class="load-all-button" onclick={loadAllMessages} aria-label="Load all messages">
          Load All Messages
        </Button>
      </div>
    {/if}

    {#each visibleMessages as message (message.id)}
      <Message
        {message}
        siblings={getMessageSiblings($conversationStore?.messages, message.id)}
        onEdit={handleEdit}
        isLoading={busy}
        isLastMessage={message.id === chat.messages.at(-1)?.id}
        voice={voiceFor(message)}
      />
    {/each}
  </div>
  <div class="chat-actions flex space-x-2">
    {#if busy}
      <Button onclick={stopGenerating}>Stop generating</Button>
    {/if}
    {#if chat.messages.length > 1 && chat.messages.at(-1)?.role === "assistant" && !busy}
      {#if !isGroup || lastSpeaker}
        <Button onclick={regenerateLast}>Regenerate</Button>
      {/if}
      <Button
        class="ml-2"
        onclick={() => followupsMutation.mutate()}
        disabled={followupsMutation.isPending}
      >
        {#if followupsMutation.isPending}
          Loading suggestions...
        {:else}
          Suggest Follow-ups
        {/if}
      </Button>
    {/if}
    {#if chat.status === "error"}
      <p class="error">There was an error while getting a response from the AI.</p>
      <p>{chat.error?.message}</p>
      {#if !isGroup || (failedRound && !roundActive)}
        <Button onclick={retry}>Try again</Button>
      {/if}
    {/if}
  </div>

  {#if isGroup}
    <!-- Announces whose turn it is while the agents reply to each other, and
         afterwards why the round ended -->
    <p class="round-status" role="status" aria-live="polite">{roundStatus || roundOutcome}</p>
    {#if !busy}
      <div class="group-actions mb-2 flex flex-wrap gap-2" role="group" aria-label="Agents">
        {#if group?.discussionMode === "autonomous" && chat.messages.length > 0}
          <Button variant="outline" onclick={() => runRound([], { autonomous: true })}>
            Continue discussion
          </Button>
        {/if}
        {#each participants as participant (participant.id)}
          <Button variant="outline" onclick={() => runRound([participant])}>
            Let {participant.name} speak
          </Button>
        {/each}
      </div>
    {/if}
  {/if}

  {#if followups.length}
    <div class="sr-only" role="alert">
      <p>
        {followups.length} follow-up suggestion{followups.length > 1 ? "s" : ""} loaded.
      </p>
    </div>
    <div class="followup-suggestions mb-2 flex space-x-2">
      {#each followups as suggestion (suggestion)}
        <Button
          variant="outline"
          onclick={() => {
            chatInput = suggestion;
            focusChatInput();
          }}
        >
          {suggestion}
        </Button>
      {/each}
    </div>
  {/if}

  <form
    onsubmit={(e) => {
      e.preventDefault();

      // Check if any files are still uploading
      if (attachedFiles.some((f) => f.uploading)) {
        toast.error("Please wait for uploads to complete");
        return;
      }

      // In a group conversation the agents finish their round first.
      if (roundActive) {
        toast.error("Please wait for the agents to finish, or stop them first");
        return;
      }

      followups = [];

      // Build file parts for AI (using presigned URLs)
      const textFiles = attachedFiles.filter((file) => file.content !== undefined);
      const mediaFiles = attachedFiles.filter((file) => file.content === undefined);

      const fileParts: FileUIPart[] = mediaFiles.map((file) => ({
        type: "file" as const,
        url: file.url, // 24h presigned URL for AI
        mediaType: file.mediaType,
        filename: file.filename
      }));

      // YouTube links in the message become video inputs. The link stays in
      // the text too, and the part is a plain URL (no R2 key), so it's stored
      // and re-sent as-is.
      for (const url of youtubeUrls) {
        fileParts.push({ type: "file", url, mediaType: "video/mp4", filename: url });
      }

      // Build file parts for storage (R2 keys)
      const storageParts: Array<{
        type: "file";
        key: string;
        mediaType: string;
        filename: string;
      }> = mediaFiles.map((file) => ({
        type: "file" as const,
        key: file.key, // Store R2 key in DB
        mediaType: file.mediaType,
        filename: file.filename
      }));

      // Text files ride in the message itself as data parts, ahead of the
      // text, so the model reads them before the request about them.
      sendUserMessage(
        [
          ...fileParts,
          ...textFiles.map((file) => createAttachedFilePart(file.filename, file.content ?? "")),
          { type: "text", text: chatInput }
        ] as UIMessagePart<UIDataTypes, UITools>[],
        // Pass storage parts so server can save R2 keys to DB
        { storageParts: storageParts.length > 0 ? storageParts : undefined }
      );

      // Track storage parts for this message (for new conversation creation)
      if (!$conversationStore && storageParts.length > 0) {
        // The message will be added to chat.messages, we need to track its storage parts
        // We'll use the message index as a temporary key
        const messageIndex = chat.messages.length - 1;
        messageStorageParts.set(messageIndex.toString(), storageParts);
      }

      chatInput = "";
      attachedFiles = [];
    }}
    bind:this={chatForm}
  >
    <!-- Announces upload progress; videos can take a while -->
    <div class="sr-only" role="status" aria-live="polite">{uploadStatus}</div>

    <!-- Hidden file input -->
    <input
      bind:this={fileInputRef}
      type="file"
      accept={acceptedFileTypes}
      multiple
      style="display: none;"
      onchange={handleFileSelect}
    />

    {#if youtubeUrls.length > 0}
      <p class="mb-2 text-sm">
        {youtubeUrls.length === 1
          ? "The YouTube link in your message will be sent as a video."
          : `The ${youtubeUrls.length} YouTube links in your message will be sent as videos.`}
      </p>
    {/if}

    <!-- Image preview section -->
    {#if attachedFiles.length > 0}
      <div class="attached-files mb-2 flex flex-wrap gap-2">
        {#each attachedFiles as file (file.id)}
          <div class="relative">
            {#if file.content !== undefined}
              <div
                class="flex h-20 w-32 items-center justify-center break-all rounded border p-1 text-center text-xs"
              >
                File: {file.filename}
              </div>
            {:else if file.mediaType.startsWith("video/")}
              <div
                class="flex h-20 w-32 items-center justify-center break-all rounded border p-1 text-center text-xs"
              >
                Video: {file.filename}
              </div>
            {:else}
              <img src={file.dataUrl} alt={file.filename} class="h-20 w-20 rounded object-cover" />
            {/if}
            {#if file.uploading}
              <div
                class="absolute inset-0 flex items-center justify-center rounded bg-black bg-opacity-50"
              >
                <span class="text-xs text-white">Uploading...</span>
              </div>
            {/if}
            <button
              type="button"
              onclick={() => removeFile(file.id)}
              class="absolute -right-2 -top-2 rounded-full bg-red-500 p-1 text-white hover:bg-red-600"
              aria-label="Remove {file.filename}"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-4 w-4"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path
                  fill-rule="evenodd"
                  d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                  clip-rule="evenodd"
                />
              </svg>
            </button>
          </div>
        {/each}
      </div>
    {/if}

    <div class="chat-input-container flex gap-2">
      <Button
        type="button"
        variant="outline"
        onclick={() => fileInputRef?.click()}
        disabled={busy}
        aria-label={attachLabel}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="h-5 w-5"
          viewBox="0 0 20 20"
          fill="currentColor"
        >
          <path
            fill-rule="evenodd"
            d="M8 4a3 3 0 00-3 3v4a5 5 0 0010 0V7a1 1 0 112 0v4a7 7 0 11-14 0V7a5 5 0 0110 0v4a3 3 0 11-6 0V7a1 1 0 012 0v4a1 1 0 102 0V7a3 3 0 00-3-3z"
            clip-rule="evenodd"
          />
        </svg>
      </Button>
      <Textarea
        bind:value={chatInput}
        onkeydown={handleMessageSubmit}
        onpaste={handlePaste}
        placeholder={messagePlaceholder}
        class="chat-input flex-1"
        rows={1}
        cols={200}
      />
    </div>
  </form>

  {#if selectedModel()?.reasoningType === ReasoningType.Hybrid}
    <div class="text-sm text-gray-500">
      <Toggle bind:pressed={thinkingMode.current}>Think</Toggle>
    </div>
  {/if}
  {#if apiKeys?.elevenlabs && !busy}
    <Recorder {setVoiceMessage} />
  {/if}

  {#if !$conversationStore}
    <div class="import-conversation">
      <Button onclick={importConversation}>Import conversation</Button>
    </div>
  {/if}
</section>

<style>
  .chat-list {
    display: flex;
    flex-direction: column;
    max-height: 500px;
    overflow-y: auto;
    padding: 1rem;
  }
</style>
