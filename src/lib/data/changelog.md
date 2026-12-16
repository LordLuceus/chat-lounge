# ChatLounge Changelog

## 16 Dec 2026

- **Fixed**: Subscription chats use the conversation’s model for titles, follow-ups and group moderation. A failed title request leaves the existing name in place and no longer interrupts saving or importing a conversation.

- Under **Settings → Claude → Troubleshoot**, test a model with a short message or select **Check usage** to see reported limits and reset times, including the separate weekly allowance for OAuth apps when available. Claude subscription chats now use the beta Messages endpoint. If Anthropic rate limits a request without giving a retry time, Chat Lounge shows the request ID when available and skips the two automatic retries.

- **New**: Connect a ChatGPT or Claude subscription under Settings and use the usual model picker. Chats and background tasks use the connected account first. Disconnect to return to a saved API key. The Claude connection is unofficial, and model availability depends on your plan.

## 13 Dec 2026

- **Fixed**: "Continue conversation" on a shared group conversation now opens a group conversation with the same agents, the same way of taking turns and every reply still under its agent's name, instead of a normal conversation with no agent. Agents that are private to someone else are left out; if fewer than two remain, the conversation can't be continued as a group and the page says so.

## 12 Dec 2026

- **New**: group conversations. You can now put several of your agents in one conversation, where they see each other's replies and respond to one another as well as to you. Choose "New group chat" in the navigation, pick between two and six agents (your own, or public ones) and the order they speak in, and start talking. Each reply is labelled with the agent that wrote it, and copying, exporting and sharing the conversation keep those names.
- **Two ways to take turns**: in a _round table_, every agent replies to each message you send, in order, or only the ones you address with @name (@all addresses everyone). In an _autonomous discussion_, the agents carry on between themselves after your message: the app picks who speaks next, and hands the conversation back to you when the discussion winds down or after a number of replies you set. In either mode there is a button for each agent to let it speak again, "Continue discussion" keeps an autonomous discussion going without a new message from you, and "Stop generating" ends the round. You can change the agents, their order and the mode at any time under "Group settings" in the conversation.
- **Seeing what the discussion is doing**: while the agents talk, the chat says who is replying and when the next speaker is being chosen. When an autonomous discussion ends it says why: the moderator judged it was your turn (with which model that was and its reason in a sentence), the limit on replies in a row was reached, you stopped it, or the next speaker couldn't be chosen. The moderator is the small model used for conversation titles, from the provider of the model selected in the conversation, whichever models the agents themselves use. Only its explicit decision ends a discussion; if it gives no clear answer or can't be reached, the next agent in speaking order goes instead.
- **Each agent can use its own model**: an agent with a preferred model answers with it, as long as you have an API key for that provider, so a Claude agent and a Gemini agent can talk to each other. Agents without one use the model selected in the conversation. An autonomous discussion makes a small extra request between replies to choose the next speaker, and every reply is a request to its agent's model, so long discussions use more of your API credit than a normal chat.

## 8 Dec 2026

- **New**: you can now connect your own tools to the AI with MCP (Model Context Protocol) servers. Under Settings, in the new "Tool Servers (MCP)" section, add the address of a remote MCP server, for example one for your issue tracker, your notes or a database. Its tools are then available in every conversation with a model that supports tools, alongside web search and the other built-in tools, and each call shows in the reply with its input and result. "Test connection" shows whether a server can be reached and which tools it offers, and each server has a switch to turn it off without removing it.
- **Signing in to a server**: servers that use OAuth, as most hosted services do, are connected by choosing "Sign in with OAuth" when adding them and then pressing Sign in, which takes you to the service's own page to approve access and brings you back. ChatLounge keeps the sign-in fresh in the background; if a service ever asks you to sign in again, the server shows as signed out in Settings until you do. ChatLounge introduces itself to the service automatically, whichever way the service supports. For services that make you register an app with them first, you can enter that app's client ID (and secret, if it has one). Servers that take an access key instead can be given it as a header. Keys, secrets and sign-ins are stored encrypted and never shown again.
- Servers must be reachable over the internet at an https address; servers that run as a program on your own computer are not supported. Only connect servers you trust, since the AI can call their tools on your behalf.

## 3 Dec 2026

- **New**: you can now attach text files to a message, not just images and videos. Markdown, plain text, CSV, JSON, source code and other text files up to 256KB are sent to the AI as text, so they work with every model, and you can also paste a file copied from your file manager. Attached files show in the conversation with a preview and a download button. If you download a file the AI created, change it yourself and attach it again, the AI carries on from your version and can edit it in place.
- **New**: the AI can now create files for you to download. Ask for a spec, a report, a CSV, a config file or a script "as a file" and the reply includes a file card with a preview and a download button, instead of a long block of text to copy out. The file appears as it is being written. Ask for a change afterwards and the AI edits the file in place rather than writing it all out again, then shows the updated version. It works with any model that supports tools and covers text formats such as Markdown, plain text, CSV, JSON, HTML and source code; Word, Excel and PDF files are not supported yet. Copying, reading aloud or searching a message includes the file's content.
- **Fixed**: continuing an older conversation with one of the newer Claude models with thinking switched on no longer fails with an "Invalid signature in thinking block" error. These models tie their reasoning to the exact conversation that produced it, including details that change from day to day; when it no longer matches, the earlier reasoning is now set aside and the conversation carries on.

## 11 Nov 2026

- **New for admins**: the model used to generate conversation titles and follow-up suggestions can now be set per provider on the admin models page, instead of being fixed in the code. Each provider keeps its previous model until it is changed, and can be reset to that default.

## 9 Nov 2026

- **Fixed**: cancelling speech playback, for example by leaving a conversation while it is still being generated, no longer leaves the Speak button stuck on "Generating...". Starting a new piece of speech now fully detaches the previous one, so an older clip can no longer take over the player or the download link, and the downloaded file is built correctly from the streamed audio.

## 25 Oct 2026

- **New**: chess analysis now comes with a board. When the AI analyses a position, the reply shows a diagram with the engine's suggested move drawn on it, an evaluation bar, the top lines, and a link to open the position in Lichess. Playing out a line shows the resulting position with the last move highlighted, and a game review shows the position before the worst mistake with a table of the critical moments. Boards describe the pieces and who is to move for screen readers, and copying a message includes a one-line summary of each analysis.

## 21 Oct 2026

The AI can now analyse chess with a real engine. Paste a game or describe a position in a normal conversation, and the chat model consults Stockfish rather than guessing.

- **Position analysis**: ask "what's the best move here?" or "who's better?" and the AI reports the engine's evaluation and top lines, from White's point of view, in standard notation.
- **Game review**: paste a PGN and ask for a review. The AI gets every move's evaluation, the mistakes and blunders, each side's accuracy, and the critical moments to talk you through.
- **Reliable moves**: the AI checks that the moves it discusses are legal before suggesting them, and can play out a line to show you the resulting position.
- **Works with any model**: the engine runs on the ChatLounge server, so no extra API key is needed. Every model that supports tools can use it.

## 18 Oct 2026

- **New**: maths in chat replies is now typeset properly. When a model writes LaTeX, whether as `$...$`, `$$...$$`, `\(...\)` or `\[...\]`, it is rendered with KaTeX instead of appearing as raw markup. This applies to shared conversations too. Rendered maths includes MathML, so screen readers announce the expression rather than the TeX source. Dollar amounts such as "$5 and $10" are left alone.

## 11 Oct 2026

- **Fixed**: editing a message and sending it while switching away from the tab no longer shows the previous branch of the conversation with the new reply tacked on the end. The chat now keeps the branch you are on until the reply has finished.
- **Fixed**: character agents set to concise or verbose replies were told to address "{{user}}" and "{{char}}" literally instead of by name.

## 8 Oct 2026

The AI can now generate images. Just ask for a picture in a normal conversation, such as "draw me a lighthouse at dusk in watercolour", and the chat model hands the request to an image model, then shows the result right in the chat. Generated images are saved with the conversation and can be opened full size.

- **Works with your existing keys**: image generation uses whichever of your API keys can produce images. If the chat model's own provider has an image model (OpenAI, Google, xAI, or OpenRouter), that one is used; otherwise the first of those you have a key for. Anthropic and Mistral chat models can generate images this way too, as long as you also have one of those keys.
- **Models used**: GPT Image 2 (OpenAI), Nano Banana 2 (Google, also via OpenRouter), and Grok Imagine Image (xAI).
- **Refinements**: ask for changes and the AI generates a new image with an updated prompt. You can also ask for a landscape, portrait, or square image.
- **Download**: each generated image has a "Download image" button that saves it to your device.
- **Alt text**: generated images carry the prompt they were made from as their alt text, so screen readers describe them, and the prompt is included when you copy a message or search conversations.

## 30 Sep 2026

New AI models now arrive much faster. ChatLounge checks for newly released models every day, so the latest models from OpenAI, Anthropic, Google, Mistral, xAI, and OpenRouter will appear in the model selector soon after launch, once they've been reviewed. The model selector now lists each provider's models from newest to oldest, so the latest ones are always at the top.

You can also now send videos to models that understand them, such as Gemini:

- **Video uploads**: attach or paste a video of up to 100MB, and the model can watch it and answer questions about it.
- **YouTube links**: with a Gemini model selected, any YouTube link in your message is sent as a video. A note above the message box tells you before you send, and the conversation shows an embedded player.

## 1 Apr 2026

Added a new "search in all folders" toggle on the conversations page, so you can search through your entire conversation history in one place.

## 16 Feb, 2026

Major improvements to the full-text search functionality across conversations, agents, and folders:

- **Smarter search matching**: Search terms now require ALL words to be present (AND logic) instead of matching any word (OR logic). For example, searching "letta code" now finds results containing both "letta" AND "code", not just one or the other. Partial word matching still works, so "prof" will find "professor".
- **Relevance scoring**: Search results are now ranked by relevance. For conversations, matches in the conversation name are weighted higher than matches in message content, so you'll see the most relevant results first.
- **Relevance sort option**: When searching, a "Relevance" option appears in the sort dropdown and is automatically selected. Results are sorted by relevance score by default, but you can still manually choose to sort by name or date if preferred.
- **Improved search UX**: The sort dropdown now clearly shows when results are sorted by relevance, and automatically restores your previous sort selection when you clear the search.

## 16 Jan, 2026

Improved the tool calling feature with several enhancements:

- **Optimised web search**: Search results now return AI-generated summaries and query-relevant highlights instead of full page content. This significantly reduces token usage while still providing useful context.
- **New fetch webpage tool**: Added a dedicated tool for fetching the full content of specific URLs. Use this when you need more detail from a page discovered via search or provided directly.
- **Tool use guidelines**: Added guidelines to the system prompt to help the AI use tools more effectively, including best practices for crafting search queries.

## 19 Nov, 2025

Google's new Gemini 3 Pro Preview model is now available! You can set your Google API key in the settings page and start chatting with Gemini 3 Pro Preview right away. Enjoy the new capabilities and improvements that come with this latest model from Google!

## 27 Oct, 2025

Fixed a bug where editing a message with an image attachment would remove the attachment from the message.

## 20 Oct, 2025

Added image upload support to ChatLounge! 🎉 You can now send images in your conversations with AI models that support vision capabilities.

**Key Features:**

- **Multiple upload methods**: Attach images using the upload button or simply paste them directly into the chat input
- **Supported formats**: PNG, JPEG, JPG, GIF, and WebP (up to 5MB per image)
- **Image preview**: See thumbnails of your uploaded images before sending
- **Secure storage**: Images are stored in Cloudflare R2 with presigned URLs for security
- **Automatic cleanup**: When you delete a conversation, associated images are automatically removed from storage
- **Model filtering**: The upload button is only available for models that support image inputs

Simply look for the image upload button next to the chat input when using a vision-capable model like Claude, GPT-4O, or Gemini. Click to select files or paste an image directly into the input field!

## 19 Oct, 2025

We've completely redesigned the model selector to make it easier to find and choose models:

- **Provider-based organization**: Models are now grouped by provider (Anthropic, Google, Mistral, OpenAI, etc.) in alphabetical order, making it much easier to find the model you're looking for.
- **Searchable dropdown**: Added a search bar at the top of the model selector that filters models in real-time, perfect for quickly finding a specific model.
- **Deprecated model support**: Introduced a new deprecation system for models. When a model is deprecated:
  - It appears in a "Deprecated" submenu within its provider group
  - It's visually indicated with reduced opacity, strikethrough text, and a "(Deprecated)" label
  - It cannot be selected for new conversations, but existing conversations using deprecated models will continue to work
  - Agents with deprecated preferred models will automatically have their preference cleared

This update ensures a smoother experience as the model landscape evolves, while preserving access to your existing conversations.

## 15 Oct, 2025

Added a [contact form](https://chatlounge.app/contact) so you can easily get in touch with us. Whether you have questions, feedback, or need support, we're here to help! You can find the link to the contact form in the footer of any page.

## 3 Oct, 2025

Added experimental support for tool calling for models that support this functionality. The tools currently available are a web search tool using the [Exa.ai](https://exa.ai/) API and a simple tool for fetching the current time. You don't need to take any special action to use the tools; if the model decides to use a tool, it will do so automatically, and you can of course prompt the model directly, e.g. "use the web search tool". Note that tool usage is still experimental and may not work perfectly in all cases.

## 27 Sep, 2025

Added a new section to the settings page for managing base instructions (custom system prompt). You can enable or disable the use of base instructions, view a summary of the default ones, and add your own custom instructions if desired. This allows you to set a consistent tone and style for all your AI interactions.

We also took the opportunity to revamp the API keys section, turning the repetitive sections for each provider into a more compact and user-friendly component. This should make it easier to manage your API keys and see which providers are configured.

## 16 Sep, 2025

Introduced a new core system prompt that defines the AI's writing style as direct and avoids the "not X, but Y" rhetorical cliché. This change aims to enhance the sophistication of the AI's communication by eliminating weak, formulaic phrasing. The core instructions are now included in all agent prompts to ensure consistent adherence to this style across conversations.

## 4 Sep, 2025

Added a "New Conversation" option to the folder page, allowing you to start a new conversation directly within a folder. This will automatically add the new conversation to the current folder, making it easier to organize your chats from the outset. Likewise, added a "New Conversation in Folder" option to the agent actions menu, enabling you to start a new conversation with a specific agent and have it placed in the desired folder right away.

## 24 Aug, 2025

Added a "thinking" toggle to the chat input for supported models. This is available for hybrid reasoning models that support both a thinking mode and a direct response mode, such as Claude Sonnet 4, Opus 4, and DeepSeek V3.1. When enabled, the model will first "think" (i.e., generate reasoning content) before providing a final answer.

## 22 Aug, 2025

Added a feature to fork agents. You can now create a private copy of an existing public agent, allowing you to modify the agent without affecting the original. This is useful for experimenting with different configurations or creating variations of an agent.

## 21 Aug, 2025

Added bulk actions. You can now select multiple conversations, agents, or folders, and perform actions on them, such as deleting, pinning, or moving to a folder.

## 20 Aug, 2025

Major infrastructure update migrating to AI SDK v5 with several improvements and fixes:

- **AI SDK v5 Migration**: Upgraded the entire AI system to use AI SDK v5, bringing improved performance and better support for modern AI features including structured message handling with content parts.
- **Enhanced Reasoning Display**: Improved how reasoning/thinking content is displayed for models that support it, with better formatting and conditional visibility.
- **OpenRouter Integration**: Switched to using the dedicated OpenRouter provider package instead of the OpenAI SDK for better compatibility and features.

This update includes significant under-the-hood changes that improve the overall stability and future-proofing of the application. Please report any issues you encounter after this update.

## 12 Aug, 2025

Added a verbosity option to characters to control how much they say in response to user messages. This allows you to create characters that are more concise or more verbose, depending on your needs. The verbosity option can be set when creating or editing a character.

## 9 Aug, 2025

Added preferred model to agents. If you have an agent that works best with a specific model, you can now set that model as the preferred one. This will make it easier to use the agent without having to manually select the model each time. The preferred model will be used by default when starting a new conversation with the agent.

## 7 Aug, 2025

We've made several minor user experience and technical improvements in this update:

- Switched from OpenAI Whisper to ElevenLabs Scribe for speech-to-text transcription. This should improve transcription accuracy and performance. It also means that you no longer need an OpenAI key to use voice input, only an ElevenLabs key and your chosen LLM provider.
- Updated the getting started guide to include the providers we've added since the last update, making it easier for new users to set up their API keys and start chatting.
- Added agent type indicators and explanations to the agents page. This will help you understand the different types of agents available and how to use them effectively. Also added type explanations to the agent create dialog to help you choose the right type for your use case.

## 31 Jul, 2025

Added a model indicator to the message component. This shows which model generated the message, making it easier to identify the source of each response, especially when using multiple models in a conversation. The model indicator will appear next to the message if it was generated by a different model than the one currently selected for the conversation.

## 17 Jul, 2025

Improved full-text search across conversations, agents, and folders. The search now better handles multi-word queries by using a hybrid approach that prioritizes exact phrase matches while still supporting partial word matching. For example, searching for "professor higgins" will now find conversations containing that exact phrase first, while still finding conversations with both "professor" and "higgins" separately. Additionally, partial searches like "prof" will now match "professor" and other words starting with "prof".

## 16 Jul, 2025

Added support for OpenRouter. This gives us access to the vast library of models available on OpenRouter. For now, we've enabled [DeepSeek V3 03-24](https://openrouter.ai/deepseek/deepseek-chat-v3-0324) and [Venice Uncensored](https://openrouter.ai/cognitivecomputations/dolphin-mistral-24b-venice-edition), but we expect to add more in the future. Feel free to suggest new models. As usual, you can set your OpenRouter API key on the settings page and start chatting with the new models right away!

## 7 Jul, 2025

Added support for XAI's Grok 3 and Grok 3 Mini models. As usual, you can set your API key on the settings page and start chatting with Grok right away!

## 20 Jun, 2025

This is a big update with many changes across the app. Highlights include:

- Migrated to Svelte 5, bringing erformance improvements and future-proofing the app.
- Vastly improved TTS playback experience, fixing a long-standing issue where playback would stop and the UI state would be stuck on "generating" if the file was too long.
- Added a new title generator agent for better, more relevant, and spoiler-free conversation titles (especially for story-writing agents).
- Redesigned the voices page.

**Known issues:**

- The edit agent dialog will sometimes not receive focus automatically. When this happens, you can find the dialog manually at the bottom of the page and click on it.

Please let us know if you encounter any other issues or have any feedback on the new features. Enjoy! 🚀

## 11 Jun, 2025

A small update replacing the soon-to-be-deprecated Gemini 2.5 Pro Preview model with the newer June version. Also added a sound effect when the AI response starts streaming in, useful for reasoning models that can take some time to "think" before responding.

## 29 May, 2025

Added support for the new Claude 4 family of models from Anthropic.

## 21 May, 2025

Added a follow-up suggestions feature. If you're not sure where to take the conversation next, you can now ask the AI for three possible follow-up questions or next steps. Clicking on one of the suggestions will insert it into the chat input, ready for you to edit it or just send it as-is. Enjoy!

## 16 May, 2025

Fixed a long-standing bug where the chat input would sometimes be unresponsive when switching between conversations or agents.

## 30 Apr, 2025

Added voice settings to the advanced TTS settings dialog. You can now adjust the speed, stability, and other ElevenLabs settings for the selected voice.

Also added a sorting panel to the conversations, agents, and folders pages.

## 29 Apr, 2025

The conversation import eature is now out of beta. Also added a load all messages button alongside the load more button.

## 16 Mar, 2025pr 2026

Added folders. You can now organize your conversations into folders, making it easier to find and manage them. Start by creating a new folder on the folders page. You can then add conversations to the folder by clicking the "Add to folder" button in the conversation menu. Hope you enjoy the new feature! 🚀

## 6 Feb, 2025

Added support for Google's new Gemini 2.0 Flash model. You can set your Google API key in the settings page and start chatting with Gemini 2.0 Flash right away!

## 2 Feb, 2025

Added the ability to pin conversations to the top of the list, making them easier to find. You can pin a conversation by clicking the "Pin to top" option in the conversation menu. Also added support for OpenAI's reasoning models: O3 Mini, O1, and O1 Mini. Enjoy! 🚀

## 25 Jan, 2025

Added the ability to edit a message without regenerating the AI's response. This is useful for fixing typos and other minor edits.

## 17 Jan, 2025

Fixed public pages, like shared conversations, so they're actually, you know, public. Whoops. 😅

## 1 Jan, 2025

Added support for Anthropic's Claude 3.5 family of models. You can set your API key in the settings page and start chatting with Anthropic models right away! Happy New Year!

## 29 Dec, 2024

We now only load the most recent 20 messages when you navigate to a conversation. This will improve performance for long threads. You can load older messages by clicking the "load more" button at the top of the chat list. We've also fixed a bug where the search query for conversations was not working correctly.

## 24 Dec, 2024

Shared conversations are here! 🎉 You can now share conversations with other users. Just click the Share button in the conversation menu, and the share link will be copied to your clipboard. You can then share the link with anyone you want. Anyone with the link will be able to continue the conversation from where you left off (each user will have their own, separate copy of the conversation). Note that shared conversations do not update as you add new messages to the original conversation, i.e. they are fixed at the point of creation. This will be addressed in a future update, but for now you can unshare and reshare the conversation to update it.

You can view conversations you've shared in the new My shared conversations page, which you can access from the user dropdown menu.

We hope you enjoy the new updates. Let us know if you have any feedback or suggestions! Merry Christmas! 🎅

## 12 Dec, 2024

Fixed a bug where the greeting message remained even if deleted.

## 1 Dec, 2024

We've added a rewind conversation feature. This allows you to rewind the conversation to a specific message, deleting all messages beyond that point. Also, you can now send an empty message and the AI will continue the conversation from that point.

## 25 Nov, 2024

This release brings some major, though mostly under-the-hood, changes to the app.

- Migrated the app to a self-hosted server and a local database. In practice, this should make the app feel much snappier in many cases. As this is a major change, please let us know if you encounter any issues.
- Added a feature to import a chat. This requires a JSON file structured like the one exported by the app. The import will be queued and processed in the background, though in most cases it will take only a few seconds to complete. You can check the progress of the import in the conversations page. This feature is still in beta and may have some issues, so please report any problems you encounter.
- The language model is no longer locked in once you start a conversation. You can now switch between models at any time, and the conversation will continue using the new model. This should make it easier to experiment with different models and see how they perform.
- Updated GPT 4O to the latest snapshot, 2024-11-20.

## 7 Nov, 2024

Added an option to export a chat as JSON and fixed an issue with model selection.

## 4 Nov, 2024

Added basic support for characters. Characters are another type of agent optimised for chatting with characters, real or fictional. You can create a character just like a standard agent, but with a few additional features. The greeting field allows you to add an initial message that will be used as the first message in any new chat with the character. Also, you can use the {{user}} and {{char}} placeholders in your instructions to refer to the user and the character, respectively. These will automatically be replaced with the appropriate names when the character is used in a chat. We expect to add more features to characters in the future, so don't hesitate to let us know if you have any suggestions!

In addition, we've added a feature to export chats as plain text, allowing you to easily share your conversations with others. Simply click the "Export chat" button in the chat window to download a text file containing all the messages in the conversation. Enjoy! 🚀

## 4 Sep, 2024

Per user request, we now remove any code blocks from the text before generating TTS.

## 15 Aug, 2024

Fixed a bug where editing a message other than the last one in a conversation would result in strange behaviour, such as the new message being appended to the end of the conversation instead of replacing the old message.

## 13 Aug, 2024

We've added a new page where you can freely generate speech with your own text using ElevenLabs without being tied to a conversation with a language model.

## 11 Aug, 2024

We've added an advanced TTS settings dialog. For now, you can select the ElevenLabs model you wish to use. Turbo V2 is still the default if you don't select a different model, but when you do, your selection is remembered until you change it. More options coming soon. Happy chatting!

## 10 Aug, 2024

We've rolled out a potential fix for the issue where the Google provider occasionally does not generate a conversation title.

## 7 Aug, 2024

We've added a TTS history page. You can now play, download, and delete TTS history items. You can find the page in the new TTS section of the navigation menu. Enjoy!

## 1 Aug, 2024

We removed the soon-to-be-deprecated Mistral AI models, mistral-small and mistral-medium, and added the new gpt-4o-mini model. We also fixed a few bugs related to deleting conversations and agents. In addition, we added a popup that notifies you when the app has been updated.

On a side note, ElevenLabs recently released their new Turbo v2.5 model. However, after careful evaluation, we've decided not to switch to it by default as it actually makes some voices sound worse. We'll keep the Turbo v2 model for now, but we'll add a setting to switch between models in the future.

## 12 Jun, 2024

We've added support for Google's Gemini models, specifically Gemini 1.5 Flash and Gemini 1.5 Pro. You can set your Google API key in the settings page just like the other providers. Note that, if you're in Europe, you'll need to have a paid account to use the Gemini models. Happy chatting! 🚀

## 2 Jun, 2024

We've added agent sharing to ChatLounge. You can now share agents with other users, allowing them to use your agent in their conversations. You can make your agents visible to all users or shareable by a link. We've also fixed some bugs around creating new conversations and TTS. Enjoy!

## 1 May, 2024

This release brings the long-awaited conversation history feature. You can now view and search your past conversations with the AI. The agents page has also received a facelift, making it easier to manage your agents. We've also added a new keyboard shortcut, Shift + Escape, to focus the chat input. In addition, we've made several improvements and bug fixes to enhance your ChatLounge experience, including a general performance boost. Happy chatting! 🚀

## 7 Apr, 2024

- Added agents. You can now create custom AI agents with specific personalities and characteristics. Support for agent sharing is coming soon.

## 3 Apr, 2024

- OpenAI support is in. You can now chat with OpenAI's GPT-3.5 Turbo, GPT-4, and GPT-4 Turbo models.

## 2 Apr, 2024

- Added a getting started guide to help new users set up their API keys and start chatting with the AI.
- Added a button to reset the conversation.

## 24 Mar, 2024

- Added a hotkey to toggle recording: `Ctrl + Shift + S`.
- Fixed audio transcription issue.

## 23 Mar, 2024

- Added the ability to have voice conversations with the AI. This completes the original vision of the project.

## 21 Mar, 2024

- Migrated to a different database system for better performance.

## 19 Mar, 2024

- Improved the default filename of generated audio files. We now use the AI-generated text as the basis for the filename.
- Fixed a bug where TTS would not work on Firefox. We fall back to non-streaming TTS in this case, which will be slower but still functional.
- Fixed a bug where pressing enter in the chat input would not send the message in Firefox.

## 16 Mar, 2024

- Added the ability to select a model and voice for the AI to use. This allows for customisation of the AI's voice and behaviour.
- We now show a loading spinner when TTS is being generated.
- We now show toast notifications for TTS-related errors.

## 15 Mar, 2024

- Added a button to copy code blocks to the clipboard.
- Added a confirmation dialog when deleting a voice.
- Added an error message when the chat API fails to respond.

## 12 Mar, 2024

- Added the ability to download generated audio files.
- Added settings page where you can set your API keys.
- Added voices page where you can manage your ElevenLabs voices.
- Added the ability to copy messages to the clipboard.

## 25 Feb, 2024

- Initial, rough version of ChatLounge. This version only supports text input and output.
