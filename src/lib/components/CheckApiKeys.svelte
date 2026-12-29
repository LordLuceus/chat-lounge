<script lang="ts">
  import { Show } from "svelte-clerk";
  import { hasAnyLLMKey } from "$lib/helpers/api-key-utils";

  const { data, children } = $props();
</script>

<Show when="signed-in">
  {#if !hasAnyLLMKey(data.keys)}
    <p><a href="/settings">Connect ChatGPT or Claude, or add an API key</a> to start chatting.</p>
    <p><a href="/getting-started">Read the getting started guide</a>.</p>
  {:else}
    {@render children?.()}
  {/if}
</Show>
