<script lang="ts">
  import GroupChatFields from "$lib/components/GroupChatFields.svelte";
  import { Button } from "$lib/components/ui/button";
  import * as Dialog from "$lib/components/ui/dialog";
  import {
    clampAutoTurns,
    MIN_GROUP_AGENTS,
    type DiscussionMode,
    type GroupParticipant
  } from "$lib/helpers";
  import { createMutation, useQueryClient } from "@tanstack/svelte-query";
  import { toast } from "svelte-sonner";

  /** Shows who is in a multi-agent conversation and lets the user change it. */
  interface Props {
    conversationId: string;
    participants: GroupParticipant[];
    discussionMode: DiscussionMode;
    maxAutoTurns: number;
  }

  const { conversationId, participants, discussionMode, maxAutoTurns }: Props = $props();

  let open = $state(false);
  let agents = $state<GroupParticipant[]>([]);
  let mode = $state<DiscussionMode>("roundTable");
  let turns = $state(0);

  // The dialog edits a copy, taken each time it opens.
  function openSettings() {
    agents = [...participants];
    mode = discussionMode;
    turns = maxAutoTurns;
    open = true;
  }

  const client = useQueryClient();

  const saveMutation = createMutation(() => ({
    mutationFn: async () => {
      const response = await fetch(`/api/conversations/${conversationId}/group`, {
        method: "PUT",
        body: JSON.stringify({
          agentIds: agents.map((agent) => agent.id),
          discussionMode: mode,
          maxAutoTurns: clampAutoTurns(turns)
        })
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? "Failed to save");
      }
      return response.json();
    },
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["conversations"] });
      open = false;
      toast.success("Group settings saved.");
    },
    onError: (error) => toast.error(error.message)
  }));
</script>

<section class="group-summary" aria-label="Group conversation">
  <p>
    Group conversation with {participants.map((agent) => agent.name).join(", ")}.
    {discussionMode === "autonomous"
      ? `Autonomous discussion, up to ${maxAutoTurns} replies in a row.`
      : "Round table."}
  </p>
  <Button variant="outline" onclick={openSettings}>Group settings</Button>
</section>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-[640px]">
    <Dialog.Header>
      <Dialog.Title>Group settings</Dialog.Title>
      <Dialog.Description>
        Change which agents take part and how they take turns. Earlier messages stay as they are.
      </Dialog.Description>
    </Dialog.Header>

    <form
      onsubmit={(event) => {
        event.preventDefault();
        saveMutation.mutate();
      }}
    >
      <GroupChatFields bind:agents bind:discussionMode={mode} bind:maxAutoTurns={turns} />

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" disabled={agents.length < MIN_GROUP_AGENTS || saveMutation.isPending}>
          {saveMutation.isPending ? "Saving…" : "Save"}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<style>
  .group-summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }
</style>
