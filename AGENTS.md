# AGENTS.md

Guidance for AI coding agents working in this repository.

## Commands

### Development

- `pnpm dev` - Start development server with Vite
- `pnpm build` - Build production version
- `pnpm preview` - Preview production build

### Code Quality

- `pnpm lint` - Run Prettier and ESLint checks (also runs as a Husky pre-commit hook)
- `pnpm format` - Auto-format code with Prettier
- `pnpm check` - Run SvelteKit sync and TypeScript checks
- `pnpm check:watch` - Run checks in watch mode

Prettier config: double quotes, no trailing commas, 100-char print width, Tailwind class sorting.

### Tests

- `pnpm test` - Run the Vitest suite once (`pnpm test:watch` for watch mode, `pnpm test:coverage` for coverage)
- Two Vitest projects (`vitest.config.ts`): `server` runs `*.test.ts` under Node; `client` runs `*.svelte.test.ts` under jsdom with Testing Library
- Shared test helpers live in `src/tests/`: an in-memory Prisma stand-in (`fake-prisma.ts`), a minimal SvelteKit request event (`request-event.ts`), a small local MCP server that can also act as an OAuth provider (`mcp-server.ts`), a hand-driven UI message stream for chat tests (`ui-message-stream.ts`), component harnesses, and mocks for svelte-clerk and the edit dialog
- Services are tested against the fake Prisma client; API handlers are called directly with mocked services; the chat components are rendered for real with a fake `/api/chat` stream

### Database

- `pnpm migrate-dev` - Run Prisma migrations in development
- `pnpm migrate-prod` - Run Prisma migrations in production
- `pnpm migrate-create` - Create new Prisma migration without applying it
- `pnpm studio` - Open Prisma Studio for database management
- `pnpm prisma-generate` - Generate Prisma client (also runs on `postinstall`)

### Scripts

- `pnpm report:models` - Generate an HTML model-usage report (see `scripts/README.md`)
- `scripts/` also holds DB backup and conversation extraction helpers

## Architecture

### Tech Stack

- **Frontend**: SvelteKit with TypeScript (Svelte 5 with runes)
- **UI Components**: Shadcn-svelte components in `src/lib/components/ui/` (bits-ui, formsnap, sveltekit-superforms)
- **Styling**: TailwindCSS with PostCSS
- **Backend**: SvelteKit with adapter-node
- **Database**: MySQL/MariaDB with Prisma ORM
- **Queue**: Redis/Valkey with BullMQ for async job processing
- **Auth**: Clerk for user authentication (svelte-clerk)
- **Real-time**: Socket.io (port 4001, `SOCKET_PORT`) for import progress updates
- **AI SDK**: Vercel AI SDK v6 with provider-specific packages (@ai-sdk/\*, @openrouter/ai-sdk-provider)
- **Validation**: Zod v4
- **Data fetching (client)**: TanStack Svelte Query
- **Audio**: ElevenLabs SDK for TTS and transcription
- **Storage**: Cloudflare R2 via AWS S3 SDK
- **Email**: Resend (contact form)

### Key Systems

**AI Integration** (`src/lib/server/ai-service.ts`)

- `AIService` class handles all AI provider interactions
- Providers: OpenAI, Anthropic, Mistral, Google, xAI, OpenRouter
- Uses Vercel AI SDK's `streamText` for streaming responses with tool support (`stopWhen: stepCountIs(20)`)
- Temperature is not sent to any provider
- Thinking/reasoning is opt-in per request; Anthropic uses adaptive thinking with summarized display, Google includes thoughts via `thinkingConfig`
- Token management with automatic conversation summarization when 90% of the model's token limit is approached (`gpt-tokenizer` for counting)
- Also generates conversation titles and follow-up suggestions
- Two agent types: `default` (instruction-based) and `character` (roleplay with verbosity settings)
- System prompt built from `src/lib/data/` (base instructions, character prompt, tool use guidelines); users can override base instructions
- AI tools defined in `src/lib/server/tools/` (currentTime, webSearch, fetchWebpage, createFile, editFile, generateImage); web tools use the Exa API (`EXA_API_KEY`). Tools are built per request with `createTools()`
- File creation: `createFile` and `editFile` (`createFileTools` in `src/lib/server/tools/create-file.ts`) are always offered. `createFile` takes a `filename` and the full text `content`; the file is the tool call's input, stored in the message `parts` like any tool call, and nothing is uploaded. `editFile` takes a `filename` and exact-match `edits` (`oldText`/`newText`, each matching once, all or nothing; `applyFileEdits`); its output carries the full new content for the UI, while `toModelOutput` sends the model only a confirmation, which is why `convertToModelMessages` is given the tools. The file an edit applies to comes from `collectFiles(messages)`, the latest version of each file in the conversation, passed to `createTools` per request. `getCreatedFile` in `src/lib/helpers/created-file.ts` reads a file back from either tool's part (partially while a new file streams) and sanitises the filename; `CreatedFile.svelte` shows the card with a preview and a client-side Blob download, and `formatMessageContent` includes the file's content. Text formats only
- Text attachments: text files the user attaches are read in the browser (`decodeTextFile`; UTF-8 only, at most `MAX_TEXT_ATTACHMENT_BYTES`) and sent inside the message as a `data-attachment` part (`createAttachedFilePart`, `getAttachedFile` in `src/lib/helpers/created-file.ts`), not uploaded to R2. `convertDataPart` in `ai-service.ts` turns them into `<attached_file name="...">` text for the model, so every model takes them. They render with `CreatedFile.svelte`, count in `formatMessageContent`, and are part of `collectFiles`, so `editFile` can change them and a user's own revision of a created file becomes the current version
- Chess analysis: `analyzePosition`, `analyzeGame` and `makeMoves` (`src/lib/server/tools/chess.ts`) sit on `src/lib/server/chess/`: a UCI client (`uci-engine.ts`), a small pool of engine processes (`engine-pool.ts`) and the analysis logic on top of `chess.js` (`analysis.ts`). The tools are offered only when a Stockfish binary resolves (`CHESS_ENGINE_PATH`, else `stockfish` on the PATH); the Docker image installs Debian's `stockfish`. Guidelines in `src/lib/data/chess_guidelines.md` are spliced into the tool-use guidelines in that case. Evaluations are normalised to White's point of view and lines are returned in SAN. The output types live in `src/lib/types/chess.ts`; the chat renders them with `ChessAnalysis.svelte` (board, evaluation bar, lines or critical moments) and `ChessBoard.svelte` (an SVG board from a FEN, with a spoken description), using the client-side helpers in `src/lib/helpers/chess.ts`
- MCP servers: users connect their own remote MCP servers in Settings (`McpServerManager.svelte`, `/api/mcp-servers`); `mcp-servers-service.ts` stores them in the `McpServer` table with the request headers encrypted like API keys (bound to user and server row; the browser only ever gets header names). Remote transports only (Streamable HTTP, SSE): no stdio. `/api/chat` passes the enabled servers to `AIService.run`, which builds an `McpSession` (`src/lib/server/mcp/mcp-tools.ts`, on `@ai-sdk/mcp`) and merges its tools under the built-in ones. Tools are named `<server prefix>_<tool>` (`mcpToolPrefix` in `src/lib/helpers/mcp.ts`), are dynamic tools (parts of type `dynamic-tool`, rendered by `ToolCallDisplay.svelte`), return plain text (`formatMcpResult`; binary content becomes a note, long results are truncated) and throw on `isError`. Tool lists are cached in memory for five minutes and a server is only connected when a tool is called or its list is needed; a server that fails is left out, never failing the chat. The session is closed when the stream finishes, errors or aborts. `src/lib/server/mcp/url-guard.ts` guards against SSRF: https only, connections only to public addresses (checked on the resolved addresses at connect time, via an undici agent), no redirects; `dev` or `MCP_ALLOW_PRIVATE_HOSTS=true` lifts this. Guidelines in `src/lib/data/mcp_guidelines.md` are spliced into the tool-use guidelines when a server contributes tools
- MCP OAuth: a server's `authType` is `headers` or `oauth`. For OAuth the protocol (discovery, dynamic client registration, PKCE, code exchange, refresh) is `@ai-sdk/mcp`'s; `src/lib/server/mcp/oauth.ts` gives it an `OAuthClientProvider` backed by the row's encrypted `encryptedOAuth` column (`McpOAuthState`: the user's pre-registered client if any, the dynamically registered client, tokens, the authorization server they belong to, and a pending sign-in), read and written only through `getMcpOAuthState`/`updateMcpOAuthState`, which serialise writes per server. `POST /api/mcp-servers/[id]/oauth/start` (`startMcpOAuth`) returns the provider's authorization URL for the browser (https only); the provider returns the user to `GET /api/mcp-servers/oauth/callback` (`MCP_OAUTH_CALLBACK_PATH`, built from the request origin), whose `state` names the server and must match the one issued, once, within ten minutes (`finishMcpOAuth`); it redirects to `/settings?mcp_connected=` or `?mcp_error=`, which `McpServerManager.svelte` reports. Connections get a provider that can refresh tokens but never starts a sign-in or registers a client: when a server wants a new sign-in the connection fails with `McpSignInRequiredError`, the dead tokens are dropped and the server shows as signed out. OAuth servers the user has not signed in to are left out of `getEnabledMcpServers`. Client identity, in order: the user's pre-registered client; dynamic registration; and, where the provider's metadata has no registration endpoint but `client_id_metadata_document_supported`, the app's client metadata document (`clientMetadataDocument`, served publicly at `GET /api/mcp-servers/oauth/client.json`, `MCP_OAUTH_CLIENT_PATH`), whose address is then the client ID (`clientIsDocument` in the state); the provider fetches it, so that needs a public https origin. A client secret requires an issuer URL and is only sent to that issuer. Changing a server's URL or client, or switching `authType`, forgets the sign-in. All OAuth requests use the guarded fetch, which returns standard `Response` objects (the library checks `instanceof Response`)
- Group conversations: a conversation with rows in `ConversationAgent` has several agents (two to six, in speaking order `position`); its `agentId` is null and it lives at `/conversations/[id]`. It is created empty at `/conversations/group` (`POST /api/conversations` with `agentIds`), changed with `PUT /api/conversations/[id]/group` (`updateGroupSettings`; `GroupChatSettings.svelte`, `GroupChatFields.svelte`), and `getConversation` returns its `participants`. Every reply is one agent's turn and one request to `/api/chat` with that agent's `agentId`; `Message.agentId` records who wrote it and reaches the client as the message's `metadata` (`MessageSpeaker`, `getMessageSpeaker`). The helpers are in `src/lib/helpers/group-chat.ts`. The chat page drives the turns (`runRound` in `Chat.svelte`): before each turn it adds an empty assistant message carrying the agent's metadata, which the reply streams into (the AI SDK would otherwise continue the previous assistant message), and `/api/chat` strips it. `Conversation.discussionMode` decides who speaks: `roundTable` gives every agent a turn in order, or only those @mentioned (`findMentionedAgents`); `autonomous` asks `POST /api/conversations/[id]/next-speaker` after each reply, where a moderator (the utility model of the provider of the conversation's model, not of the agents' models) names the next agent or hands back to the user (`AIService.chooseNextSpeaker`, `parseNextSpeaker`), up to `maxAutoTurns` replies. The moderator is asked for a structured answer (`generateText` with `Output.object`: `next`, an enum of the names it may pick from `nextSpeakerOptions`, and a one-sentence `reason`); if that call fails, as with a model without structured output, it is asked again for plain text. The endpoint answers with a `NextSpeakerResult`: `chosen`, `handed_back` (only an explicit `USER` answer, and never for the first turn after a user message) or `rotation` (the next agent in speaking order, when the moderator fails, can't be asked, is unclear or names the last speaker), plus the moderator's model and reason. `Chat.svelte` shows the round's progress and, when it ends, why (`roundStatus`, `roundOutcome`). On the server, `AIService.run` gets a `GroupTurn`: the model sees the conversation from the speaking agent's side (`buildSpeakerView`: its own replies stay assistant messages, the user's and the other agents' become user-role `<turn speaker="...">` text, and the last message is always a user-role note saying whose turn it is), `src/lib/data/group_chat_guidelines.md` is appended to the system prompt, and `originalMessages` is not passed so the reply is a new message. An agent's `preferredModelId` is used when the user has a key for it, else the request's model; thinking is then decided on the server for that model. The conversation is titled after its first reply (`nameConversation`). `addConversationMessage` chains an assistant message after another assistant message. A shared group conversation (`isGroup` from `getSharedConversation`) is continued with `POST /api/conversations/shared/[id]/continue` (`continueSharedGroupConversation`): a new group conversation for the signed-in user with the shared messages and the source conversation's agents and mode, leaving out agents the user may not use; other shared conversations are continued in the chat via `?shareId=`
- Preferred voice: each user can choose an ElevenLabs voice per agent, for any agent they can use; it is `AgentUser.preferredVoiceId`, not a property of the agent. `AgentVoiceSettings.svelte` (in the chat, under the voice picker; one select per agent) saves it with `PUT /api/agents/[id]/voice` (`setPreferredVoice`, which creates the `AgentUser` row for a non-owner if needed). `getAgent` returns the signed-in user's choice as `preferredVoiceId`, and `getConversation` does the same for each participant of a group conversation. It is applied in the browser only: `Chat.svelte`'s `voiceFor(message)` picks the voice a reply is read aloud with, through `resolveVoiceId` (`src/lib/helpers/voice.ts`): the chosen voice when it is still one of the user's voices, else the `selectedVoice` store. In a group conversation the agent is the one that wrote the message (`getMessageSpeaker`). The voice is passed to `Message.svelte` and `TTS.svelte`, and used when a reply to a voice message is spoken
- Image generation: the chat model hands off to an image model via the `generateImage` tool. `src/lib/server/image-models.ts` holds the per-provider image model (OpenAI, Google, xAI, OpenRouter) and `selectImageModel` picks one from the user's API keys (chat model's provider first). The tool is only offered when a suitable key exists; its guidelines (`src/lib/data/image_generation_guidelines.md`) are spliced into the tool-use guidelines in that case. Generated images are uploaded to R2 and the tool output carries the R2 `key`, which the UI, R2 cleanup, and `formatMessageContent` read via `getGeneratedImage` in `src/lib/helpers/generated-image.ts`

**Model Registry and Sync** (`src/lib/server/models-service.ts`, `src/lib/server/model-sync.ts`)

- `Model` table holds capabilities: `tokenLimit`, `reasoningType`, `supportsTools`, `supportsImages`, `supportsVideo`, `adaptiveThinking`, `deprecated`, `releaseDate`
- Daily sync from models.dev (BullMQ cron job at 04:00 UTC, scheduled in `hooks.server.ts` in production only) adds new models with `reviewStatus: pending`
- Admins approve or reject pending models on the admin models page; "Sync now" triggers a manual sync in development
- Model picker sorts by `releaseDate`, newest first
- Titles and follow-up suggestions use one small "utility" model per provider: `getUtilityModelId` (`utility-models-service.ts`) returns the admin's choice from the `UtilityModel` table (set on the admin models page), else the default in `src/lib/helpers/set-model-id.ts`

**Conversation Management**

- Branching/threading via `parentId` on messages - supports tree-like conversation structures
- `currentNode` on Conversation tracks the active branch position
- Message parts stored as JSON (supports text, files, tool calls via AI SDK UIMessage format)
- Internal messages (`isInternal: true`) used for summaries, not shown in UI
- Image and video attachments stored in R2 (text attachments live in the message, see above); `parts` keep the R2 `key`, and `/api/chat` swaps in fresh presigned URLs before calling the model. Keys are prefixed with the user ID for ownership checks
- Video uploads (`/api/upload/video`) and YouTube links are sent to video-capable models (e.g. Gemini)
- Conversation import via BullMQ queue with Socket.io progress updates
- Sharing creates `SharedConversation`/`SharedMessage` snapshots served from public routes
- Folders, pinning, rewind, follow-up suggestions, group settings and the next speaker are exposed via sub-routes of `/api/conversations/[id]/`

**Search** (`src/lib/server/search-helpers.ts`)

- `createFullTextSearchCondition` builds MariaDB `MATCH ... AGAINST` fragments for raw Prisma queries
- Unquoted terms require all words (AND) with partial matching; quoted terms are exact phrase matches
- Results carry a relevance score; conversation name matches outrank message content matches

**Admin Area** (`src/routes/(app)/admin/`, `src/lib/server/admin.ts`, `src/lib/server/admin-service.ts`)

- Gated by `User.isAdmin`; `requireAdmin` throws 404 (not 403) so the area is not advertised
- Pages: dashboard/analytics, users, models (review pending syncs), conversations

**Service Architecture** (`src/lib/server/`)

- `agents-service.ts` - Agent CRUD, visibility (public/private/hidden), forking
- `conversations-service.ts` - Conversation/message management, branching logic
- `ai-service.ts` - AI provider integration, streaming, summarization
- `models-service.ts` - Model registry queries, per-user model lists, review actions
- `utility-models-service.ts` - Per-provider model for titles and follow-up suggestions, with admin overrides
- `image-models.ts` - Per-provider image generation models and selection from the user's API keys
- `model-sync.ts` - models.dev sync logic
- `admin-service.ts` / `admin.ts` - Admin data queries and the `requireAdmin` guard
- `users-service.ts` - User CRUD, synced from Clerk webhooks
- `api-keys-service.ts` - Per-user API key storage (including ElevenLabs). Keys are encrypted at rest with AES-256-GCM by `api-key-crypto.ts` under `API_KEY_ENCRYPTION_KEY`, bound to their user and provider; the `encryptedKey` column stays inside the service, callers get the decrypted `key`, and `getApiKeyProviders` answers "which providers has this user set up" without decrypting. Rows stored in plaintext before encryption are sealed at startup (`hooks.server.ts`) or on first read
- `mcp-servers-service.ts` - Per-user MCP servers, with encrypted request headers and OAuth state
- `mcp/` - MCP tool sessions (`mcp-tools.ts`), OAuth sign-in (`oauth.ts`) and the outbound URL guard (`url-guard.ts`)
- `folders-service.ts` - Folder organization for conversations
- `search-helpers.ts` - Full-text search SQL helpers
- `r2-storage.ts` - Cloudflare R2 uploads and presigned URLs
- `chess/` - Stockfish UCI client, engine pool and chess analysis (position evaluation, game review, move validation)
- `queue.ts` - BullMQ queues and workers (conversation import, model sync)
- `socket.ts` - Standalone Socket.io server for import progress
- `db/` - Prisma client singleton

**State Management** (`src/lib/stores/`)

- Svelte stores for client-side state
- `conversation-store.ts` - Active conversation state
- `audio-stores.ts`, `tts-*.ts`, `selected-voice.ts`, `selected-tts-model.ts`, `voices-store.ts` - TTS playback, selection, and persistence
- `search-params.ts` - URL search/sort parameter state
- `version-store.ts` - App version and update checks (`PUBLIC_APP_VERSION`)

### Routes

- `src/routes/(app)/` - Authenticated app: conversations, agents, folders, voices, TTS, settings, profile, admin
- `src/routes/(public)/` - Public pages: changelog, contact, getting-started, shared conversations
- `src/routes/auth/` - Clerk sign-in/sign-up
- `src/hooks.server.ts` - Clerk handler and production model-sync scheduling

### API Routes Pattern

- REST endpoints in `src/routes/api/`
- Chat streaming at `POST /api/chat`
- CRUD follows pattern: `/api/[resource]/` and `/api/[resource]/[id]/`; bulk operations at `/api/[resource]/bulk`
- Audio: `/api/tts`, `/api/tts-history`, `/api/tts-models`, `/api/voices`, `/api/transcribe` (ElevenLabs, user-supplied API key)
- Uploads: `/api/upload`, `/api/upload/video`, `/api/presigned-url`
- Clerk webhook at `/api/webhooks` for user sync (`WEBHOOK_SECRET`)

### Database Schema Highlights

- UUID-based IDs (CHAR(36)) for all entities; `User.id` and `Model.id` are external string IDs
- Full-text indexes on searchable fields (name, content, description)
- Enums: `AIProvider` (includes `elevenlabs`), `MessageRole`, `AgentType`, `AgentVerbosity`, `AgentVisibility`, `ReasoningType`, `ModelReviewStatus`, `McpTransport`, `McpAuthType`, `DiscussionMode`
- Message-to-Message self-relation enables conversation branching
- `ConversationAgent` lists the agents of a group conversation; `Message.agentId` is the agent that wrote a reply there, and `SharedMessage.agentName` and `agentId` (no foreign key) keep its name and ID in a shared snapshot
- Schema changes go through Prisma migrations (`pnpm migrate-create`, then `pnpm migrate-dev`)

### Environment

- Configuration via `.env`, read with `$env/dynamic/private` and `$env/dynamic/public`
- Key variables: `DATABASE_URL`, `API_KEY_ENCRYPTION_KEY` (32 bytes, base64 or hex; required in production), `REDIS_PASSWORD`, `SOCKET_PORT`, `WEBHOOK_SECRET`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `EXA_API_KEY`, `CHESS_ENGINE_PATH` (optional; `CHESS_ENGINE_INSTANCES` and `CHESS_ENGINE_THREADS` tune the engine pool, default 2 and 1), `MCP_ALLOW_PRIVATE_HOSTS` (optional; lets users' MCP servers be on private or local addresses), `RESEND_API_KEY`, `CONTACT_EMAIL`, `PUBLIC_APP_VERSION`, `PUBLIC_ELEVENLABS_BASE_URL`, plus Clerk keys
- AI provider API keys are per-user (stored encrypted, see `api-keys-service.ts`), not environment variables

### Deployment

- GitHub Actions (`.github/workflows/deploy.yml`) on push to `master`: the test job runs `pnpm test` first, and the Docker build and deploy only run if it passes
- Docker Compose setup with MariaDB 11.4 and Valkey services
- Production startup script `run.sh` runs migrations then starts the Node server
- Multi-stage Docker build (Node 24, pinned pnpm) for optimized images
- `.dockerignore` excludes `*.md`, so this file is not shipped in the image

## Conventions

- User-facing changes get an entry in `src/lib/data/changelog.md` (rendered at `/changelog`); dated headings, newest first
- Use conventional commit prefixes (`feat(scope):`, `fix:`, `docs:`, `chore(deps):`, `build(docker):`)
- Run `pnpm lint` and `pnpm check` before committing
