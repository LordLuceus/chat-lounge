/**
 * The voice a reply is read aloud with: its agent's preferred voice when that
 * is one of the user's own ElevenLabs voices, else the voice the user has
 * selected. Agents are shared and forked between users, whose voices differ,
 * so a preference the user doesn't have is passed over.
 */
export function resolveVoiceId(
  preferredVoiceId: string | null | undefined,
  voices: Array<{ voice_id: string }> | null | undefined,
  selectedVoiceId: string | undefined
): string | undefined {
  if (preferredVoiceId && voices?.some((voice) => voice.voice_id === preferredVoiceId)) {
    return preferredVoiceId;
  }
  return selectedVoiceId;
}
