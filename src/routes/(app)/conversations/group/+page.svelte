<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import CheckApiKeys from "$lib/components/CheckApiKeys.svelte";
  import GroupChatFields from "$lib/components/GroupChatFields.svelte";
  import { Button } from "$lib/components/ui/button";
  import {
    clampAutoTurns,
    DEFAULT_AUTO_TURNS,
    MIN_GROUP_AGENTS,
    type DiscussionMode,
    type GroupParticipant
  } from "$lib/helpers";
  import { createMutation, useQueryClient } from "@tanstack/svelte-query";
  import { toast } from "svelte-sonner";
  import type { PageData } from "./$types";

  interface Props {
    data: PageData;
  }

  const { data }: Props = $props();

  let agents = $state<GroupParticipant[]>([]);
  let discussionMode = $state<DiscussionMode>("roundTable");
  let maxAutoTurns = $state(DEFAULT_AUTO_TURNS);

  // The conversation starts on the model the user last chose, if they can
  // still use it; the model picker in the conversation changes it.
  function startingModelId() {
    const models = data.modelGroups.flatMap((group) => [
      ...group.models,
      ...group.deprecatedModels
    ]);
    const stored = localStorage.getItem("selectedModelId");
    return models.find((model) => model.id === stored)?.id ?? data.modelGroups[0]?.models[0]?.id;
  }

  const client = useQueryClient();

  const createGroupMutation = createMutation(() => ({
    mutationFn: async () => {
      const response = await fetch("/api/conversations", {
        method: "POST",
        body: JSON.stringify({
          agentIds: agents.map((agent) => agent.id),
          discussionMode,
          maxAutoTurns: clampAutoTurns(maxAutoTurns),
          modelId: startingModelId() ?? null,
          folderId: page.url.searchParams.get("folderId") || undefined
        })
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? "Failed to start the conversation");
      }
      return response.json() as Promise<{ id: string }>;
    },
    onSuccess: async ({ id }) => {
      client.invalidateQueries({ queryKey: ["conversations"] });
      await goto(`/conversations/${id}`);
    },
    onError: (error) => toast.error(error.message)
  }));
</script>

<svelte:head>
  <title>New group conversation | ChatLounge</title>
  <meta name="description" content="Start a conversation with several agents at once." />
</svelte:head>

<h1>New group conversation</h1>

<p>
  Put several of your agents in one conversation. They see each other's replies and can respond to
  one another as well as to you.
</p>

<CheckApiKeys {data}>
  <form
    onsubmit={(event) => {
      event.preventDefault();
      createGroupMutation.mutate();
    }}
  >
    <GroupChatFields bind:agents bind:discussionMode bind:maxAutoTurns />

    <Button
      type="submit"
      disabled={agents.length < MIN_GROUP_AGENTS || createGroupMutation.isPending}
    >
      {createGroupMutation.isPending ? "Starting…" : "Start conversation"}
    </Button>
    {#if agents.length < MIN_GROUP_AGENTS}
      <p class="text-sm">Add at least {MIN_GROUP_AGENTS} agents to start.</p>
    {/if}
  </form>
</CheckApiKeys>
