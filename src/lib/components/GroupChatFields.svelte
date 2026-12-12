<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import {
    DEFAULT_AUTO_TURNS,
    MAX_AUTO_TURNS,
    MAX_GROUP_AGENTS,
    MIN_AUTO_TURNS,
    MIN_GROUP_AGENTS,
    type DiscussionMode,
    type GroupParticipant
  } from "$lib/helpers";
  import type { PagedResponse } from "$lib/types/api";
  import { createQuery } from "@tanstack/svelte-query";

  /**
   * The settings of a multi-agent conversation: which agents take part, in
   * which order, and how turns are taken. Used when starting one and when
   * changing an existing one.
   */
  interface Props {
    agents: GroupParticipant[];
    discussionMode: DiscussionMode;
    maxAutoTurns: number;
  }

  let {
    agents = $bindable([]),
    discussionMode = $bindable("roundTable"),
    maxAutoTurns = $bindable(DEFAULT_AUTO_TURNS)
  }: Props = $props();

  const uid = $props.id();

  let search = $state("");
  let searchTerm = $state("");
  let includePublic = $state(false);
  let status = $state("");

  // Search as the user types, but not on every keystroke.
  $effect(() => {
    const value = search.trim();
    const timer = setTimeout(() => (searchTerm = value), 300);
    return () => clearTimeout(timer);
  });

  const agentsQuery = createQuery<PagedResponse<GroupParticipant>>(() => ({
    queryKey: ["agents", "group-picker", searchTerm, includePublic],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: "20" });
      if (searchTerm) params.set("search", searchTerm);
      if (includePublic) params.set("visibility", "public");
      const response = await fetch(`/api/agents?${params}`);
      if (!response.ok) throw new Error("Failed to load agents");
      return response.json();
    }
  }));

  const available = $derived(
    (agentsQuery.data?.data ?? []).filter((agent) => !agents.some((a) => a.id === agent.id))
  );
  const full = $derived(agents.length >= MAX_GROUP_AGENTS);

  function add(agent: GroupParticipant) {
    if (full) return;
    agents = [...agents, { id: agent.id, name: agent.name, description: agent.description }];
    status = `${agent.name} added. ${agents.length} agents selected.`;
  }

  function remove(agent: GroupParticipant) {
    agents = agents.filter((a) => a.id !== agent.id);
    status = `${agent.name} removed. ${agents.length} agents selected.`;
  }

  function move(index: number, by: number) {
    const target = index + by;
    if (target < 0 || target >= agents.length) return;
    const reordered = [...agents];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    agents = reordered;
    status = `${reordered[target].name} now speaks ${target + 1} of ${reordered.length}.`;
  }
</script>

<div class="sr-only" role="status" aria-live="polite">{status}</div>

<fieldset class="mb-4">
  <legend>Agents in this conversation</legend>
  <p class="text-sm">
    Choose between {MIN_GROUP_AGENTS} and {MAX_GROUP_AGENTS} agents. They speak in this order. An agent
    with a preferred model uses it if you have an API key for it; the others use the model selected in
    the conversation.
  </p>

  {#if agents.length === 0}
    <p>No agents selected yet.</p>
  {:else}
    <ol class="selected-agents">
      {#each agents as agent, index (agent.id)}
        <li class="flex flex-wrap items-center gap-2">
          <span>{agent.name}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={index === 0}
            aria-label="Move {agent.name} earlier"
            onclick={() => move(index, -1)}>Earlier</Button
          >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={index === agents.length - 1}
            aria-label="Move {agent.name} later"
            onclick={() => move(index, 1)}>Later</Button
          >
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Remove {agent.name}"
            onclick={() => remove(agent)}>Remove</Button
          >
        </li>
      {/each}
    </ol>
  {/if}

  <div class="mt-2 space-y-2">
    <Label for="{uid}-search">Find an agent to add</Label>
    <Input id="{uid}-search" type="search" bind:value={search} autocomplete="off" />
    <label class="flex items-center gap-2">
      <input type="checkbox" bind:checked={includePublic} />
      Search public agents instead of mine
    </label>

    {#if agentsQuery.isPending}
      <p>Loading agents…</p>
    {:else if agentsQuery.isError}
      <p>Couldn't load agents.</p>
    {:else if available.length === 0}
      <p>
        {searchTerm ? "No more agents match." : "No more agents to add."}
        {#if !includePublic}<a href="/agents">Create an agent</a>{/if}
      </p>
    {:else}
      <ul class="list-none" aria-label="Agents you can add">
        {#each available as agent (agent.id)}
          <li class="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={full}
              aria-label="Add {agent.name}"
              onclick={() => add(agent)}>Add</Button
            >
            <span>{agent.name}</span>
            {#if agent.description}<span class="text-sm">{agent.description}</span>{/if}
          </li>
        {/each}
      </ul>
      {#if full}<p>That's the most agents a conversation can have.</p>{/if}
    {/if}
  </div>
</fieldset>

<fieldset class="mb-4">
  <legend>How the agents take turns</legend>
  <label class="flex items-start gap-2">
    <input type="radio" name="{uid}-mode" value="roundTable" bind:group={discussionMode} />
    <span>
      <strong>Round table</strong>: every agent replies to each message you send, in order, or only
      the ones you mention with @name. You can ask any agent to speak again.
    </span>
  </label>
  <label class="flex items-start gap-2">
    <input type="radio" name="{uid}-mode" value="autonomous" bind:group={discussionMode} />
    <span>
      <strong>Autonomous discussion</strong>: after your message the agents carry on between
      themselves. After each reply a small moderator model picks who speaks next, or ends the
      discussion when it has run its course; it is the model used for conversation titles, from the
      provider of the model selected in the conversation. The discussion also pauses at the limit
      below. Uses more of your API credit per message.
    </span>
  </label>

  {#if discussionMode === "autonomous"}
    <div class="mt-2 space-y-2">
      <Label for="{uid}-turns">Most replies in a row before it's your turn again</Label>
      <Input
        id="{uid}-turns"
        type="number"
        min={MIN_AUTO_TURNS}
        max={MAX_AUTO_TURNS}
        bind:value={maxAutoTurns}
      />
    </div>
  {/if}
</fieldset>

<style>
  fieldset {
    border: 1px solid currentColor;
    border-radius: 0.5rem;
    padding: 0.75rem;
  }

  legend {
    padding: 0 0.25rem;
    font-weight: 600;
  }

  .selected-agents {
    list-style: decimal;
    padding-left: 1.5rem;
  }
</style>
