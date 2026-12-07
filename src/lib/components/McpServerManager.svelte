<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import * as AlertDialog from "$lib/components/ui/alert-dialog";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Switch } from "$lib/components/ui/switch";
  import { Textarea } from "$lib/components/ui/textarea";
  import {
    MAX_MCP_NAME_LENGTH,
    MAX_MCP_SERVERS,
    mcpToolPrefix,
    parseHeaderLines,
    type McpServerSummary,
    type McpTestResult,
    type McpTransport
  } from "$lib/helpers/mcp";
  import { toast } from "svelte-sonner";

  interface Props {
    servers: McpServerSummary[];
  }

  const { servers }: Props = $props();

  // The add/edit dialog. `editing` is the server being changed, or null when adding.
  let dialogOpen = $state(false);
  let editing = $state<McpServerSummary | null>(null);
  let name = $state("");
  let url = $state("");
  let transport = $state<McpTransport>("http");
  let headerText = $state("");
  let removeHeaders = $state(false);
  let formError = $state("");
  let saving = $state(false);

  let deleting = $state<McpServerSummary | null>(null);
  let deleteDialogOpen = $state(false);

  // The outcome of the latest connection test for each server.
  let tests = $state<Record<string, McpTestResult | "running">>({});

  function openAdd() {
    editing = null;
    name = "";
    url = "";
    transport = "http";
    headerText = "";
    removeHeaders = false;
    formError = "";
    dialogOpen = true;
  }

  function openEdit(server: McpServerSummary) {
    editing = server;
    name = server.name;
    url = server.url;
    transport = server.transport;
    headerText = "";
    removeHeaders = false;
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

  async function save(event: SubmitEvent) {
    event.preventDefault();
    formError = "";

    const parsed = parseHeaderLines(headerText);
    if (!parsed.ok) {
      formError = parsed.message;
      return;
    }
    const hasNewHeaders = Object.keys(parsed.headers).length > 0;

    // When editing, leaving the field empty keeps what is saved.
    const headers = hasNewHeaders ? parsed.headers : !editing || removeHeaders ? {} : undefined;

    saving = true;
    try {
      const saved: McpServerSummary = editing
        ? await request(`/api/mcp-servers/${editing.id}`, "PATCH", {
            name,
            url,
            transport,
            headers
          })
        : await request("/api/mcp-servers", "POST", { name, url, transport, headers });
      dialogOpen = false;
      await invalidateAll();
      toast.success(editing ? `Saved ${saved.name}` : `Added ${saved.name}`);
      // Show straight away whether the server can be reached and what it offers.
      test(saved);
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
                {#if server.headerNames.length > 0}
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
