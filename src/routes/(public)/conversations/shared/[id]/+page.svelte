<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import SharedChatList from "$lib/components/SharedChatList.svelte";
  import { Button } from "$lib/components/ui/button";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import { toast } from "svelte-sonner";

  const conversationQuery = createQuery(() => {
    return {
      queryKey: ["sharedConversations", page.data?.conversation?.id],
      queryFn: async () =>
        (await fetch(`/api/conversations/shared/${page.data.conversation.id}`)).json(),
      initialData: page.data.conversation
    };
  });

  const client = useQueryClient();
  let continuing = $state(false);

  // A group conversation is continued as a group: the server makes a new
  // conversation with the same agents and these messages.
  async function continueGroup() {
    continuing = true;
    try {
      const response = await fetch(
        `/api/conversations/shared/${conversationQuery.data.id}/continue`,
        {
          method: "POST",
          body: JSON.stringify({ modelId: localStorage.getItem("selectedModelId") })
        }
      );
      if (response.status === 401) {
        await goto("/auth/sign-in");
        return;
      }
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        toast.error(body?.message ?? "Couldn't continue the conversation.");
        return;
      }
      client.invalidateQueries({ queryKey: ["conversations"] });
      await goto(`/conversations/${body.id}`);
    } finally {
      continuing = false;
    }
  }

  async function handleContinue() {
    if (conversationQuery.data.isGroup) return continueGroup();

    const url = `/${conversationQuery.data.agentId ? "agents/" + conversationQuery.data.agentId : ""}?shareId=${conversationQuery.data.id}`;
    await goto(url);
  }
</script>

<svelte:head>
  <title>{conversationQuery.data.name} | ChatLounge</title>
  <meta name="description" content={conversationQuery.data.name} />
</svelte:head>

<h1>
  {conversationQuery.data.name}
</h1>

<SharedChatList messages={conversationQuery.data.sharedMessages} />

<Button onclick={handleContinue} disabled={continuing}>
  {continuing ? "Continuing…" : "Continue conversation"}
</Button>
