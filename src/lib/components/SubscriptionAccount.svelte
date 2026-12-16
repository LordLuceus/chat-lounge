<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";

  const {
    provider,
    connected,
    hasKey
  }: { provider: "openai" | "anthropic"; connected: boolean; hasKey: boolean } = $props();
  const name = $derived(provider === "openai" ? "ChatGPT" : "Claude");
  let url = $state("");
  let code = $state("");
  let busy = $state(false);
  let failure = $state("");

  function clear() {
    code = "";
    url = "";
    failure = "";
  }

  async function submit(action: "start" | "finish" | "disconnect") {
    if (busy) return;
    busy = true;
    failure = "";
    try {
      const response = await fetch("/api/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          action,
          code: action === "finish" ? code.trim() : undefined
        })
      });
      const result = await response.json();
      if (!response.ok) {
        failure = result.message ?? "Could not update this account.";
        return;
      }
      clear();
      if (action === "start") url = result.url;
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
