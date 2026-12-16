<script lang="ts">
  import SubscriptionAccount from "$lib/components/SubscriptionAccount.svelte";
  import ApiKeyManager from "$lib/components/ApiKeyManager.svelte";
  import McpServerManager from "$lib/components/McpServerManager.svelte";
  import BaseInstructionsManager from "$lib/components/BaseInstructionsManager.svelte";
  import { Show } from "svelte-clerk";
  import { useClerkContext } from "svelte-clerk/client";
  import type { ActionData, PageData } from "./$types";

  interface Props {
    data: PageData;
    form: ActionData;
  }

  const { data, form }: Props = $props();

  const ctx = useClerkContext();
  const user = $derived(ctx.user);
</script>

<svelte:head>
  <title>Settings | ChatLounge</title>
  <meta name="description" content="User settings page for ChatLounge" />
</svelte:head>

<section>
  <Show when="signed-in">
    <h1>Settings</h1>
    <p>Welcome, {user?.username}!</p>
    <h2>Subscription accounts</h2>
    <div class="grid w-full max-w-xl gap-3">
      <p>
        Connect an account to use its models in chat. Your subscription takes priority over a saved
        API key for chats, titles and follow-ups. Model access and usage limits depend on your plan.
      </p>
      <SubscriptionAccount
        provider="openai"
        connected={data.subscriptions.some((p) => p === "openai")}
        hasKey={data.apiKeys.openai}
      />
      <SubscriptionAccount
        provider="anthropic"
        models={data.claudeModels}
        connected={data.subscriptions.some((p) => p === "anthropic")}
        hasKey={data.apiKeys.anthropic}
      />
    </div>
    <h2>API Keys</h2>
    <p>
      Saved keys can also be used for chat. Image generation requires a separate API key and may
      incur charges. Voice conversations require ElevenLabs.
    </p>
    <ApiKeyManager keys={data.apiKeys} {form} />

    <h2>Tool Servers (MCP)</h2>
    <p>
      Connect your own tools to the AI with the Model Context Protocol. Add the address of a remote
      MCP server, such as one for your issue tracker, notes or database, and its tools become
      available in your conversations with any model that supports tools. Servers can be
      authenticated with a key or by signing in with OAuth. Only connect servers you trust: the AI
      can call their tools on your behalf, and what they return is sent to the model.
    </p>

    <McpServerManager servers={data?.mcpServers ?? []} />

    <h2>Base Instructions</h2>
    <p>
      Configure how AI agents respond by managing the core behavioral guidelines. Base instructions
      define communication style, objectivity standards, and interaction patterns.
    </p>

    <BaseInstructionsManager
      useBaseInstructions={data?.useBaseInstructions}
      customBaseInstructions={data?.customBaseInstructions}
      {form}
    />

    <h2>Account</h2>
    <p>
      You can manage your account settings, such as your username and email, directly in the
      <a href="/profile">profile page</a>.
    </p>
  </Show>
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 0.6;
  }
</style>
