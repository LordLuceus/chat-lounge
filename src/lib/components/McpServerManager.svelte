<script lang="ts">
  import { goto, invalidateAll } from "$app/navigation";
  import { page } from "$app/state";
  import * as AlertDialog from "$lib/components/ui/alert-dialog";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Switch } from "$lib/components/ui/switch";
  import { Textarea } from "$lib/components/ui/textarea";
  import {
    MAX_MCP_NAME_LENGTH,
    MAX_MCP_OAUTH_FIELD_LENGTH,
    MAX_MCP_SERVERS,
    MCP_OAUTH_CALLBACK_PATH,
    mcpToolPrefix,
    parseHeaderLines,
    type McpAuthType,
    type McpServerSummary,
    type McpTestResult,
    type McpTransport
  } from "$lib/helpers/mcp";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface Props {
    servers: McpServerSummary[];
    /** Sends the browser to an OAuth provider's sign-in page. */
    navigate?: (url: string) => void;
  }

  const { servers, navigate = (url) => window.location.assign(url) }: Props = $props();

  // The add/edit dialog. `editing` is the server being changed, or null when adding.
  let dialogOpen = $state(false);
  let editing = $state<McpServerSummary | null>(null);
  let name = $state("");
  let url = $state("");
  let transport = $state<McpTransport>("http");
  let authType = $state<McpAuthType>("headers");
  let headerText = $state("");
  let removeHeaders = $state(false);
  let clientId = $state("");
  let clientSecret = $state("");
  let issuer = $state("");
  let scope = $state("");
  let formError = $state("");
  let saving = $state(false);

  let deleting = $state<McpServerSummary | null>(null);
  let deleteDialogOpen = $state(false);

  // The outcome of the latest connection test for each server.
  let tests = $state<Record<string, McpTestResult | "running">>({});
  // The server a sign-in is being started for, while the provider is contacted.
  let signingIn = $state<string | null>(null);
  // How the sign-in the user just came back from went.
  let notice = $state<{ ok: boolean; message: string } | null>(null);

  const callbackUrl = $derived(page.url.origin + MCP_OAUTH_CALLBACK_PATH);
  const savedSecret = $derived(
    !!editing?.oauth?.hasClientSecret && clientId.trim() === editing.oauth.clientId
  );

  // An OAuth provider sends the user back to Settings with the outcome in the address.
  onMount(() => {
    const params = page.url.searchParams;
    const connected = params.get("mcp_connected");
    const failure = params.get("mcp_error");
    if (!connected && !failure) return;

    const server = servers.find((candidate) => candidate.id === connected);
    if (failure) {
      notice = { ok: false, message: failure };
    } else if (server) {
      notice = { ok: true, message: `Signed in to ${server.name}.` };
      test(server);
    }
    goto(page.url.pathname, { replaceState: true, noScroll: true, keepFocus: true });
  });

  function openAdd() {
    editing = null;
    name = "";
    url = "";
    transport = "http";
    authType = "headers";
    headerText = "";
    removeHeaders = false;
    clientId = "";
    clientSecret = "";
    issuer = "";
    scope = "";
    formError = "";
    dialogOpen = true;
  }

  function openEdit(server: McpServerSummary) {
    editing = server;
    name = server.name;
    url = server.url;
    transport = server.transport;
    authType = server.authType;
    headerText = "";
    removeHeaders = false;
    clientId = server.oauth?.clientId ?? "";
    clientSecret = "";
    issuer = server.oauth?.issuer ?? "";
    scope = server.oauth?.scope ?? "";
    formError = "";
    dialogOpen = true;
  }

  async function request(path: string, method: string, body?: unknown) {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) {
      const { message } = await response.json().catch(() => ({ message: "" }));
      throw new Error(message || "Something went wrong");
    }
    return response.status === 204 ? null : response.json();
  }

  /** The authentication part of what is saved, or a message about what is wrong with it. */
  function credentials(): Record<string, unknown> | string {
    if (authType === "oauth") {
      // Without a client ID the app registers itself with the provider.
      const oauthClient = clientId.trim()
        ? {
            clientId: clientId.trim(),
            // Left out, the saved secret is kept.
            clientSecret: clientSecret.trim() || undefined,
            issuer: issuer.trim() || undefined,
            scope: scope.trim() || undefined
          }
        : null;
      return { authType, oauthClient };
    }

    const parsed = parseHeaderLines(headerText);
    if (!parsed.ok) return parsed.message;
    const hasNewHeaders = Object.keys(parsed.headers).length > 0;
    // When editing, leaving the field empty keeps what is saved.
    const keepSaved = !!editing && editing.authType === "headers" && !removeHeaders;
    return { authType, headers: hasNewHeaders ? parsed.headers : keepSaved ? undefined : {} };
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    formError = "";

    const auth = credentials();
    if (typeof auth === "string") {
      formError = auth;
      return;
    }

    saving = true;
    try {
      const body = { name, url, transport, ...auth };
      const saved: McpServerSummary = editing
        ? await request(`/api/mcp-servers/${editing.id}`, "PATCH", body)
        : await request("/api/mcp-servers", "POST", body);
      dialogOpen = false;
      delete tests[saved.id];
      await invalidateAll();
      if (saved.oauth && !saved.oauth.connected) {
        toast.success(`Saved ${saved.name}. Sign in to start using it.`);
      } else {
        toast.success(editing ? `Saved ${saved.name}` : `Added ${saved.name}`);
        // Show straight away whether the server can be reached and what it offers.
        test(saved);
      }
    } catch (err) {
      formError = err instanceof Error ? err.message : "Something went wrong";
    } finally {
      saving = false;
    }
  }

  async function test(server: McpServerSummary) {
    tests[server.id] = "running";
    try {
      tests[server.id] = await request(`/api/mcp-servers/${server.id}/test`, "POST");
    } catch (err) {
      tests[server.id] = {
        ok: false,
        message: err instanceof Error ? err.message : "Something went wrong"
      };
    }
  }

  /** Leaves for the provider's sign-in page; the provider sends the user back here. */
  async function signIn(server: McpServerSummary) {
    signingIn = server.id;
    notice = null;
    try {
      const { url } = await request(`/api/mcp-servers/${server.id}/oauth/start`, "POST");
      if (url) {
        navigate(url);
        return;
      }
      // The server accepted the sign-in it already had.
      await invalidateAll();
      notice = { ok: true, message: `Signed in to ${server.name}.` };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Something went wrong";
      notice = { ok: false, message: `Couldn't start signing in to ${server.name}: ${reason}` };
    } finally {
      signingIn = null;
    }
  }

  async function signOut(server: McpServerSummary) {
    try {
      await request(`/api/mcp-servers/${server.id}/oauth/disconnect`, "POST");
      delete tests[server.id];
      await invalidateAll();
      notice = { ok: true, message: `Signed out of ${server.name}.` };
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  async function setEnabled(server: McpServerSummary, enabled: boolean) {
    try {
      await request(`/api/mcp-servers/${server.id}`, "PATCH", { enabled });
      await invalidateAll();
      toast.success(`${server.name} ${enabled ? "enabled" : "disabled"}`);
    } catch (err) {
      await invalidateAll();
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  function confirmDelete(server: McpServerSummary) {
    deleting = server;
    deleteDialogOpen = true;
  }

  async function remove() {
    if (!deleting) return;
    const server = deleting;
    try {
      await request(`/api/mcp-servers/${server.id}`, "DELETE");
      delete tests[server.id];
      await invalidateAll();
      toast.success(`Removed ${server.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    }
  }
</script>

<div class="w-full max-w-[600px] space-y-4">
  {#if notice}
    <p
      role={notice.ok ? "status" : "alert"}
      class={notice.ok ? "text-sm" : "text-sm text-destructive"}
    >
      {notice.message}
    </p>
  {/if}

  {#if servers.length === 0}
    <p class="text-sm text-muted-foreground">You haven't connected any servers yet.</p>
  {:else}
    <ul class="space-y-4">
      {#each servers as server (server.id)}
        {@const result = tests[server.id]}
        <li class="space-y-3 rounded-lg border p-4">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <h3 class="text-lg font-semibold">{server.name}</h3>
              <p class="break-all text-sm text-muted-foreground">{server.url}</p>
              <p class="text-sm text-muted-foreground">
                {#if server.oauth?.connected}
                  Signed in with OAuth.
                {:else if server.oauth}
                  Uses OAuth. Not signed in yet, so its tools aren't available.
                {:else if server.headerNames.length > 0}
                  Sends {server.headerNames.join(", ")}.
                {:else}
                  No headers set.
                {/if}
                Tools appear to the AI as <code>{mcpToolPrefix(server.name)}_…</code>
              </p>
            </div>
            <Switch
              checked={server.enabled}
              onCheckedChange={(checked) => setEnabled(server, checked)}
              aria-label="Use {server.name} in conversations"
            />
          </div>

          <div class="flex flex-wrap gap-2">
            {#if server.oauth}
              <Button
                variant={server.oauth.connected ? "outline" : "default"}
                size="sm"
                disabled={signingIn === server.id}
                aria-label="{server.oauth.connected ? 'Sign in again' : 'Sign in'} to {server.name}"
                onclick={() => signIn(server)}
              >
                {server.oauth.connected ? "Sign in again" : "Sign in"}
              </Button>
              {#if server.oauth.connected}
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Sign out of {server.name}"
                  onclick={() => signOut(server)}
                >
                  Sign out
                </Button>
              {/if}
            {/if}
            <Button
              variant="outline"
              size="sm"
              disabled={result === "running"}
              aria-label="Test connection to {server.name}"
              onclick={() => test(server)}
            >
              Test connection
            </Button>
            <Button
              variant="outline"
              size="sm"
              aria-label="Edit {server.name}"
              onclick={() => openEdit(server)}
            >
              Edit
            </Button>
            <Button
              variant="outline"
              size="sm"
              aria-label="Remove {server.name}"
              onclick={() => confirmDelete(server)}
            >
              Remove
            </Button>
          </div>

          <div role="status">
            {#if result === "running"}
              <p class="text-sm">Connecting to {server.name}…</p>
            {:else if result?.ok}
              <p class="text-sm">
                Connected to {server.name}.
                {result.tools.length === 0
                  ? "It offers no tools."
                  : `It offers ${result.tools.length} ${result.tools.length === 1 ? "tool" : "tools"}.`}
              </p>
              {#if result.tools.length > 0}
                <details class="text-sm">
                  <summary class="cursor-pointer">Show tools</summary>
                  <ul class="mt-2 list-disc space-y-1 pl-5">
                    {#each result.tools as tool (tool.name)}
                      <li>
                        <code>{tool.name}</code>{#if tool.description}: {tool.description}{/if}
                      </li>
                    {/each}
                  </ul>
                </details>
              {/if}
            {:else if result}
              <p class="text-sm text-destructive">
                Couldn't connect to {server.name}: {result.message}
              </p>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if servers.length < MAX_MCP_SERVERS}
    <Button variant="outline" onclick={openAdd}>Add server</Button>
  {:else}
    <p class="text-sm text-muted-foreground">
      You've reached the limit of {MAX_MCP_SERVERS} servers.
    </p>
  {/if}
</div>

<Dialog.Root bind:open={dialogOpen}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>{editing ? `Edit ${editing.name}` : "Add an MCP server"}</Dialog.Title>
      <Dialog.Description>
        The server must be reachable over the internet at an https address.
      </Dialog.Description>
    </Dialog.Header>
    <form class="space-y-4" onsubmit={save}>
      <div class="space-y-1">
        <Label for="mcp-name">Name</Label>
        <Input id="mcp-name" bind:value={name} maxlength={MAX_MCP_NAME_LENGTH} required />
      </div>
      <div class="space-y-1">
        <Label for="mcp-url">URL</Label>
        <Input
          id="mcp-url"
          type="url"
          bind:value={url}
          placeholder="https://example.com/mcp"
          required
        />
      </div>
      <div class="space-y-1">
        <Label for="mcp-transport">Connection type</Label>
        <select
          id="mcp-transport"
          bind:value={transport}
          class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="http">Streamable HTTP (most servers)</option>
          <option value="sse">SSE (older servers)</option>
        </select>
      </div>
      <div class="space-y-1">
        <Label for="mcp-auth">Authentication</Label>
        <select
          id="mcp-auth"
          bind:value={authType}
          class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="headers">None, or a key sent in a header</option>
          <option value="oauth">Sign in with OAuth</option>
        </select>
      </div>

      {#if authType === "headers"}
        <div class="space-y-1">
          <Label for="mcp-headers">Headers (optional)</Label>
          <Textarea
            id="mcp-headers"
            bind:value={headerText}
            rows={3}
            autocomplete="off"
            spellcheck={false}
            placeholder="Authorization: Bearer your-token"
            aria-describedby="mcp-headers-help"
          />
          <p id="mcp-headers-help" class="text-sm text-muted-foreground">
            One per line, as <code>Name: value</code>. Most servers that need a key take it as
            <code>Authorization: Bearer your-token</code>. Headers are stored encrypted and never
            shown again.
            {#if editing && editing.headerNames.length > 0}
              Saved now: {editing.headerNames.join(", ")}. Leave this empty to keep them.
            {/if}
          </p>
        </div>
        {#if editing && editing.headerNames.length > 0}
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={removeHeaders} />
            Remove the saved headers
          </label>
        {/if}
      {:else}
        <p class="text-sm text-muted-foreground">
          After saving, choose Sign in on the server to approve access on the service's own page.
          Most servers need nothing more.
        </p>
        <fieldset class="space-y-3 rounded-md border p-3">
          <legend class="px-1 text-sm font-medium">Your own OAuth client (optional)</legend>
          <p id="mcp-client-help" class="text-sm text-muted-foreground">
            Only for services that make you register an app with them first. Register this address
            as the redirect or callback URL: <code class="break-all">{callbackUrl}</code>
          </p>
          <div class="space-y-1">
            <Label for="mcp-client-id">Client ID</Label>
            <Input
              id="mcp-client-id"
              bind:value={clientId}
              maxlength={MAX_MCP_OAUTH_FIELD_LENGTH}
              autocomplete="off"
              spellcheck={false}
              aria-describedby="mcp-client-help"
            />
          </div>
          <div class="space-y-1">
            <Label for="mcp-client-secret">Client secret</Label>
            <Input
              id="mcp-client-secret"
              type="password"
              bind:value={clientSecret}
              maxlength={MAX_MCP_OAUTH_FIELD_LENGTH}
              autocomplete="off"
              aria-describedby="mcp-client-secret-help"
            />
            <p id="mcp-client-secret-help" class="text-sm text-muted-foreground">
              Leave empty if the service didn't give you one. It is stored encrypted and never shown
              again.
              {#if savedSecret}
                A secret is saved; leave this empty to keep it.
              {/if}
            </p>
          </div>
          <div class="space-y-1">
            <Label for="mcp-issuer">Issuer URL</Label>
            <Input
              id="mcp-issuer"
              type="url"
              bind:value={issuer}
              placeholder="https://auth.example.com"
              aria-describedby="mcp-issuer-help"
            />
            <p id="mcp-issuer-help" class="text-sm text-muted-foreground">
              The address of the service that issued the client. Needed with a client secret, which
              is only ever sent there.
            </p>
          </div>
          <div class="space-y-1">
            <Label for="mcp-scope">Scopes</Label>
            <Input
              id="mcp-scope"
              bind:value={scope}
              autocomplete="off"
              spellcheck={false}
              aria-describedby="mcp-scope-help"
            />
            <p id="mcp-scope-help" class="text-sm text-muted-foreground">
              Separated by spaces. Leave empty to use what the server asks for.
            </p>
          </div>
        </fieldset>
      {/if}
      {#if formError}
        <p role="alert" class="text-sm text-destructive">{formError}</p>
      {/if}
      <Dialog.Footer>
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={deleteDialogOpen}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Remove {deleting?.name}?</AlertDialog.Title>
      <AlertDialog.Description>
        The AI will no longer be able to use its tools. Earlier conversations keep the results they
        already have.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <AlertDialog.Action onclick={remove}>Remove</AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
