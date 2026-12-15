<script lang="ts">
  // The voice each agent in a chat is read aloud with. The choice is the
  // signed-in user's own, for any agent they can use, and is saved as made.
  import { voices } from "$lib/stores";
  import { toast } from "svelte-sonner";

  interface Props {
    agents: Array<{ id: string; name: string; preferredVoiceId: string | null }>;
    onChange: (agentId: string, voiceId: string | null) => void;
  }

  const { agents, onChange }: Props = $props();

  const voiceOptions = $derived(
    ($voices ?? []).map((voice) => ({
      value: voice.voice_id,
      label: `${voice.name} (${voice.category})`
    }))
  );

  // A chosen voice that is no longer among the user's voices isn't used.
  const currentVoice = (voiceId: string | null) =>
    voiceOptions.some((voice) => voice.value === voiceId) ? voiceId : null;

  async function save(agent: { id: string; name: string }, voiceId: string | null) {
    const response = await fetch(`/api/agents/${agent.id}/voice`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voiceId })
    }).catch(() => null);

    if (!response?.ok) {
      toast.error(`Failed to save the voice for ${agent.name}.`);
      return;
    }
    onChange(agent.id, voiceId);
  }
</script>

<div class="flex flex-wrap gap-4" role="group" aria-label="Agent voices">
  {#each agents as agent (agent.id)}
    <label class="flex flex-col text-sm">
      Voice for {agent.name}
      <select
        class="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
        value={currentVoice(agent.preferredVoiceId) ?? ""}
        onchange={(event) => save(agent, event.currentTarget.value || null)}
      >
        <option value="">Selected voice</option>
        {#each voiceOptions as voice (voice.value)}
          <option value={voice.value}>{voice.label}</option>
        {/each}
      </select>
    </label>
  {/each}
</div>
