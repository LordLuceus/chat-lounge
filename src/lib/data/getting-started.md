# Getting Started with ChatLounge

Welcome to ChatLounge! Dive into a seamless chatting experience with AI language models using both text and voice interactions. Follow this comprehensive guide to get started.

## Step 1: Connect a subscription or add an API key

In **Settings → Subscription accounts**, choose **Connect ChatGPT** or **Connect Claude** and open the sign-in link. Only start this process on a Chat Lounge server you trust. It stores encrypted credentials so it can make requests on your behalf.

- **ChatGPT** redirects to a local address after approval. Even if that page fails to load, copy the full URL starting with `http://127.0.0.1:1455/auth/callback` from the address bar.
- **Claude** displays an authorization code. Copy the full value, including the part after `#`. This unofficial flow uses the Claude Code public client. Anthropic may restrict this use or reject requests.

Return to the same Settings tab, paste the result, and select **Finish connecting** within ten minutes. Never share that result with anyone. Choose an OpenAI or Anthropic model in your chat. A subscription may only cover some models. Titles, summaries, follow-ups and group moderation use the conversation’s model and count toward your subscription usage.

If sign-in expires, choose **Reconnect**. **Disconnect** deletes the stored credentials and restores use of any saved key for that provider. Image generation still uses a separate API key and can incur charges.

### API keys

You can also use any of these services with an API key:

- **OpenAI**: Powers GPT and O-series reasoning models for intelligent text conversations.
- **Anthropic**: Provides access to Claude models for advanced AI conversations.
- **Mistral AI**: Offers state-of-the-art language models through La Plateforme.
- **Google AI**: Access to Gemini models through Google AI Studio.
- **XAI**: Access to Grok models for real-time, context-aware AI conversations.
- **OpenRouter**: Gateway to open-weights models like DeepSeek and Qwen, plus 400+ other models.
- **ElevenLabs**: High-quality text-to-speech (TTS) and speech-to-text technology for voice interactions.

### Why API Keys?

API keys are unique identifiers that authenticate your requests to these services. They ensure a secure and personalised experience by:

- **Tracking Usage**: Monitor your usage to optimise your experience and manage costs effectively.
- **Enhancing Security**: Keep your interactions private and secure, safeguarding your data.
- **Customising Experiences**: Tailor your AI interactions to your preferences and needs.

**Important**: API keys are sensitive information, so keep them secure and avoid sharing them publicly.

## Step 2: Obtain Your API Keys

### 1. **OpenAI**:

- Visit [OpenAI Platform](https://platform.openai.com) and sign up or log in.
- Click "Start building" to create an organization (required for API access).
- Navigate to your profile icon → "View API Keys".
- Click "Create New Secret Key", give it a name, and save it immediately.
- **Important**: Set up billing by adding a payment method, as OpenAI no longer provides free trial credits.

### 2. **Anthropic (Claude)**:

- Go to [Anthropic Console](https://console.anthropic.com) and create an account.
- Set up billing first under Settings → Billing (required to activate API keys).
- Navigate to "API Keys" in the left sidebar.
- Click "Create API Key", name it, and copy the key immediately (shown only once).
- New accounts receive $5 in free credits after phone verification.

### 3. **Mistral AI**:

- Visit [Mistral AI](https://mistral.ai) and sign up at the console.
- **Critical**: Activate billing under the "Billing" tab to enable API keys.
- Go to "API keys" in the navigation menu.
- Click "Create new key", add optional details like nickname and expiration.
- Copy the key immediately - it will never be shown again after creation.

### 4. **Google AI (Gemini)**:

- Access [Google AI Studio](https://aistudio.google.com) and sign in with your Google account.
- Navigate to the API key section or visit directly: [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey).
- Generate your API key with a few clicks - it's free to get started.
- Optionally set up API key restrictions for enhanced security.

### 5. **XAI (Grok)**:

- Visit [XAI Console](https://console.x.ai) and sign up or log in.
- Alternatively, access the [Grok PromptIDE](https://ide.x.ai) and sign in with your X account.
- Navigate to "API Keys" (click username → API Keys in PromptIDE, or "Manage API keys" in console).
- Click "Create API Key" and set permissions:
  - **chat:write** for full Grok access
  - **sampler:write** for raw model sampling
- Copy and save your API key immediately.

### 6. **OpenRouter**:

- Go to [OpenRouter](https://openrouter.ai) and create an account.
- Navigate to the API section in your dashboard.
- Click "Create Key" to generate your unique API key.
- Copy and store the key securely for authentication.
- **Access to 400+ models**: Including open-weights models like DeepSeek R1, Qwen 3, and many others.

### 7. **ElevenLabs**:

- Create an account at [ElevenLabs](https://elevenlabs.io).
- Go to your profile settings to find your API key section.
- Generate your xi-api-key for text-to-speech and speech-to-text functionality.
- Store the key securely as it serves as your authentication token.

## Step 3: Configure ChatLounge

- Launch the ChatLounge app and navigate to the Settings section.
- Enter your API keys for the AI providers you want to use:
  - **OpenAI**: For GPT and O-series reasoning models
  - **Anthropic**: For Claude models
  - **Mistral AI**: For Mistral language models
  - **Google AI**: For Gemini models
  - **XAI**: For Grok models
  - **OpenRouter**: For open-weights models (DeepSeek, Qwen) and 400+ other models
  - **ElevenLabs**: For text-to-speech and speech-to-text functionality
- Save your settings to apply the changes.
- **Note**: You don't need all API keys to start using ChatLounge - add only the providers you want to use.

## Step 4: Security Best Practices

- **Never share your API keys** publicly or commit them to version control.
- **Set usage limits** where available (OpenAI, Anthropic) to control monthly spending.
- **Monitor your usage** regularly through each provider's dashboard.
- **Rotate keys periodically** for enhanced security.
- **Use API key restrictions** (Google AI) when possible to limit permissions.

## Step 5: Start Chatting

- **Text Chat**: Type your message in the chatbox and press Enter. The AI will respond based on your selected model. (Note: for multiline messages, press Shift + Enter to add a new line.)
- **Voice Chat**: Click the microphone icon to speak. Your speech will be transcribed using ElevenLabs's Scribe speech-to-text model, sent to your chosen AI model, and you'll hear the response through ElevenLabs' TTS technology.
- **Model Selection**: Choose from different AI models based on your needs:
  - **GPT** (OpenAI): Versatile and well-rounded performance
  - **Claude** (Anthropic): Excellent reasoning and analysis
  - **Gemini** (Google): Multimodal tasks and integration
  - **Mistral**: Efficient and fast responses
  - **Grok** (XAI): Real-time awareness and context
  - **DeepSeek/Qwen** (OpenRouter): Open-source models with competitive performance

## Troubleshooting

- **API Key Issues**: Ensure billing is set up for providers that require it (OpenAI, Anthropic, Mistral).
- **Rate Limits**: If you encounter rate limits, wait a few minutes or upgrade your plan with the provider.
- **Voice Features**: Make sure you have an ElevenLabs key configured for full voice functionality.

Enjoy your conversations with AI in ChatLounge! Whether you prefer typing or talking, our diverse range of AI providers offers engaging conversation experiences tailored to your needs, from cutting-edge proprietary models to powerful open-source alternatives.
