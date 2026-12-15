/**
 * The voice a reply is read aloud with: the voice the user has chosen for its
 * agent when that is still one of their ElevenLabs voices, else the voice
 * selected in the chat. A chosen voice can go missing when it is deleted from
 * the ElevenLabs account or the API key changes.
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
