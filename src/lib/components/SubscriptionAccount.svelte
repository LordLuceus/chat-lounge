<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";

  const {
    provider,
    connected,
    hasKey,
    models = []
  }: {
    provider: "openai" | "anthropic";
    connected: boolean;
    hasKey: boolean;
    models?: { label: string; value: string }[];
  } = $props();
  const name = $derived(provider === "openai" ? "ChatGPT" : "Claude");
  let url = $state("");
  let code = $state("");
  let model = $state("");
  let report = $state("");
  let usage = $state<
    { key: string; label: string; percent: number; resetsAt: string | null }[] | null
  >(null);
  let busy = $state(false);
  let failure = $state("");

  function clear() {
    code = "";
    url = "";
    failure = "";
  }

  async function submit(action: "test" | "usage" | "start" | "finish" | "disconnect") {
    if (busy) return;
    busy = true;
    if (action !== "test") usage = null;
    if (action !== "usage") report = "";
    failure = "";
    try {
      const response = await fetch("/api/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          action,
          model: action === "test" ? model : undefined,
          code: action === "finish" ? code.trim() : undefined
        })
      });
      const result = await response.json();
      if (!response.ok) {
        failure = result.message ?? "Could not update this account.";
        return;
      }
      clear();
      if (action === "test") report = result.message;
      else if (action === "usage") usage = result.usage;
      else if (action === "start") url = result.url;
      else await invalidateAll();
    } catch {
      failure = "Could not reach Chat Lounge. Please try again.";
    } finally {
      busy = false;
    }
  }
</script>

<div class="w-full max-w-xl rounded-lg border border-border p-4">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <strong>{name}</strong>
      <span class="ml-2 text-sm text-muted-foreground"
        >{connected ? "Connected" : "Not connected"}</span
      >
    </div>
    {#if !url}
      <div class="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onclick={() => submit("start")}
          >{connected ? "Reconnect" : "Connect"} {name}</Button
        >
        {#if connected}
          <Button variant="ghost" disabled={busy} onclick={() => submit("disconnect")}
            >Disconnect</Button
          >
        {/if}
      </div>
    {/if}
  </div>
  {#if connected && provider === "anthropic" && !url}
    <details class="mt-3 text-sm">
      <summary class="cursor-pointer font-medium">Troubleshoot</summary>
      <div class="mt-3 grid gap-2">
        {#if models.length}
          <label class="grid gap-1">
            Claude model
            <select
              class="rounded-md border border-input bg-background p-2"
              bind:value={model}
              disabled={busy}
              onchange={() => (report = "")}
            >
              <option value="">Select a model</option>
              {#each models as option}
                <option value={option.value}>{option.label}</option>
              {/each}
            </select>
          </label>
          <p>
            Send “Reply with OK.” once using your subscription. This uses up to 64 output tokens and
            sends no chat history or tools.
          </p>
          <Button variant="outline" disabled={busy || !model} onclick={() => submit("test")}
            >Test model</Button
          >
          {#if report}<p role="status">{report}</p>{/if}
        {/if}
        <Button variant="outline" disabled={busy} onclick={() => submit("usage")}
          >Check usage</Button
        >
      </div>
      {#if usage}
        <div class="mt-3 grid gap-2 text-sm" role="status">
          {#each usage as item}
            <div>
              <div class="flex justify-between gap-2">
                <span>{item.label}</span>
                <strong class:text-destructive={item.percent >= 100}>{item.percent}% used</strong>
              </div>
              {#if item.resetsAt}
                <span class="text-muted-foreground"
                  >Resets {new Date(item.resetsAt).toLocaleString()}</span
                >
              {/if}
            </div>
          {:else}
            <p>Anthropic did not return any known usage limits.</p>
          {/each}
          {#if !usage.some((item) => item.key === "seven_day_oauth_apps")}
            <p>Anthropic did not report a separate OAuth app allowance.</p>
          {:else}
            <p>The OAuth app limit can apply even when Claude Code still works.</p>
          {/if}
        </div>
      {/if}
    </details>
  {/if}
  {#if connected && hasKey}
    <p class="mt-2 text-sm text-muted-foreground">
      Disconnecting switches chats back to your saved API key.
    </p>
  {/if}
  {#if url}
    <form
      class="mt-4 grid gap-3"
      onsubmit={(event) => {
        event.preventDefault();
        submit("finish");
      }}
    >
      <a class="font-medium underline" href={url} target="_blank" rel="noopener noreferrer"
        >Sign in with {name} in a new tab ↗</a
      >
      {#if provider === "openai"}
        <p>
          After approval, your browser will go to 127.0.0.1. The page may say it can’t connect. Copy
          the full URL from the address bar and paste it here.
        </p>
      {:else}
        <p>
          This unofficial connection uses the Claude Code OAuth client. Only approve it if you trust
          this Chat Lounge server. Copy the entire code shown by Claude, including the part after #.
        </p>
      {/if}
      <label class="grid gap-1 text-sm">
        {provider === "openai" ? "Redirect URL" : "Authorization code"}
        <Input type="password" autocomplete="off" required maxlength={8192} bind:value={code} />
      </label>
      <p class="text-sm text-muted-foreground">
        Finish within 10 minutes. Only use a sign-in you started here. Never paste passwords or
        access tokens.
      </p>
      <div class="flex gap-2">
        <Button type="submit" disabled={busy || !code.trim()}>Finish connecting</Button>
        <Button type="button" variant="ghost" disabled={busy} onclick={clear}>Cancel</Button>
      </div>
    </form>
  {/if}
  {#if failure}<p class="mt-2 text-destructive" role="alert">{failure}</p>{/if}
</div>
