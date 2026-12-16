# Chat Lounge

A full-featured AI chat application built with SvelteKit, supporting multiple AI providers, conversation management, and advanced features like TTS and voice recording.

## Features

### 🤖 AI Integration

- **Multiple AI Providers**: OpenAI, Anthropic, Mistral, Google
- **Streaming Responses**: Real-time chat with proper error handling
- **Custom Agents**: Create AI personalities with custom instructions
- **Per-user API Keys**: Secure API key management

### 💬 Conversation Management

- **Branching/Threading**: Parent-child message relationships
- **Message Editing**: Edit and regenerate messages
- **Organization**: Pin conversations and organize with folders
- **Sharing**: Public conversation sharing
- **Search**: Full-text search across conversations and messages

### 🔊 Audio Features

- **Text-to-Speech**: ElevenLabs integration with voice selection
- **Voice Recording**: Built-in voice recording capabilities
- **Audio Controls**: Playback controls with audio stores

### 🏗️ Architecture

- **Frontend**: SvelteKit with TypeScript
- **UI**: Shadcn-svelte components with TailwindCSS
- **Backend**: SvelteKit with adapter-node
- **Database**: MySQL/MariaDB with Prisma ORM
- **Queue**: Redis/Valkey with BullMQ for async processing
- **Auth**: Clerk authentication
- **Real-time**: Socket.io for live updates

## Subscription OAuth

Settings lets each user connect ChatGPT or Claude independently of their Clerk login. Apply the Prisma migrations, regenerate the client and configure the existing `API_KEY_ENCRYPTION_KEY`. Serve the app over HTTPS and configure SvelteKit's public origin correctly behind a proxy. No local CLI or bridge is required.

The [sign-in instructions](src/lib/data/getting-started.md) cover the manual return step. ChatGPT uses dynamic client registration and the direct Responses API scope. Claude uses an unofficial public-client flow with profile and inference scopes. Provider policies, supported models and plan limits apply. The model picker uses the normal provider catalog and cannot verify each plan's entitlements.

Chat Lounge stores per-user credentials encrypted, refreshes them on demand and uses subscriptions before saved keys for chat and background requests. Failed subscription requests never retry with a paid key. Image generation uses separate API keys. Disconnecting removes local credentials. To revoke access at the provider, use the provider's account settings.

## Quick Start

### Prerequisites

- Node.js 18+
- pnpm
- MySQL/MariaDB
- Redis/Valkey

### Installation

1. Clone the repository:

```bash
git clone https://github.com/lordluceus/chat-lounge.git
cd chat-lounge
```

2. Install dependencies:

```bash
pnpm install
```

3. Set up environment variables:

```bash
cp .env.example .env
# Edit .env with your configuration
```

4. Run database migrations:

```bash
pnpm migrate-dev
```

5. Start development server:

```bash
pnpm dev
```

## Development Commands

### Core Development

```bash
pnpm dev          # Start development server
pnpm build        # Build for production
pnpm preview      # Preview production build
```

### Code Quality

```bash
pnpm lint         # Run Prettier and ESLint checks
pnpm format       # Auto-format code
pnpm check        # Run SvelteKit sync and TypeScript checks
pnpm check:watch  # Run checks in watch mode
```

### Database

```bash
pnpm migrate-dev     # Run migrations in development
pnpm migrate-prod    # Run migrations in production
pnpm migrate-create  # Create new migration
pnpm studio         # Open Prisma Studio
pnpm prisma-generate # Generate Prisma client
```

## Docker Deployment

The project includes Docker Compose setup with MariaDB and Valkey services:

```bash
docker-compose up -d
```

For production deployment, use the included `run.sh` script which handles migrations and server startup.

## Project Structure

```
src/
├── lib/
│   ├── components/        # Svelte components
│   ├── server/           # Server-side services
│   │   ├── agents-service.ts
│   │   ├── conversations-service.ts
│   │   ├── ai-service.ts
│   │   └── ...
│   ├── stores/           # Svelte stores
│   ├── types/            # TypeScript definitions
│   └── utils.ts
├── routes/
│   ├── (app)/           # Main application routes
│   ├── api/             # API endpoints
│   └── auth/            # Authentication pages
└── ...
```

### Key Services

- **AI Service**: Handles multiple AI provider integration
- **Conversations Service**: Manages conversations and messages
- **Agents Service**: CRUD operations for AI agents
- **Queue Service**: Background job processing with BullMQ
- **TTS Service**: Text-to-speech functionality

## Environment Variables

Required environment variables (see `.env.example`):

- `DATABASE_URL`: MySQL/MariaDB connection string
- `REDIS_URL`: Redis/Valkey connection string
- `CLERK_SECRET_KEY`: Clerk authentication key
- `API_KEY_ENCRYPTION_KEY`: 32 random bytes (base64 or hex) used to encrypt users' provider API keys at rest with AES-256-GCM. Generate one with `openssl rand -base64 32`. The server refuses to start in production without it. Keep it with your backups: if it is lost, every stored API key becomes unreadable and users have to enter their keys again
- API keys for AI providers are entered by each user in Settings and stored encrypted in the database
- `CHESS_ENGINE_PATH` (optional): path to a Stockfish binary for the chess analysis tools; when unset, `stockfish` on the PATH is used if present, otherwise the tools are not offered. The Docker image installs it
- `MCP_ALLOW_PRIVATE_HOSTS` (optional): users can connect their own MCP servers in Settings. By default the app only connects to public `https` addresses, so that a user cannot point it at your database, your internal network or a cloud metadata endpoint. Set this to `true` only if every user of your deployment is trusted and you want MCP servers on your own network (or plain `http`) to work
- `ORIGIN` (recommended in production): the public address of the app, e.g. `https://chat.example.com`. MCP servers that sign in with OAuth send users back to `<origin>/api/mcp-servers/oauth/callback`, some fetch the app's description from `<origin>/api/mcp-servers/oauth/client.json` (which must be reachable from the internet without signing in), and the app works out its origin from the incoming request; behind a reverse proxy that changes the host or protocol, set `ORIGIN` so that address is right

## Contributing

1. Follow the existing code style and conventions
2. Run `pnpm lint` and `pnpm check` before committing
3. Write meaningful commit messages
4. Test your changes thoroughly

## Tech Stack

- **Framework**: SvelteKit
- **Language**: TypeScript
- **Styling**: TailwindCSS + PostCSS
- **UI Components**: Shadcn-svelte
- **Database**: Prisma ORM with MySQL/MariaDB
- **Queue**: BullMQ with Redis/Valkey
- **Authentication**: Clerk
- **Real-time**: Socket.io
- **AI SDKs**: Vercel AI SDK with multiple providers
- **Audio**: ElevenLabs for TTS
