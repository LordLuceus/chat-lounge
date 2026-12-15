import { setPreferredVoice } from "$lib/server/agents-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/** Sets or clears the voice the signed-in user has this agent's replies read aloud with. */
export const PUT = (async ({ locals, params, request }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const body = await request.json().catch(() => null);
  const voiceId = body?.voiceId ?? null;
  if (voiceId !== null && (typeof voiceId !== "string" || !voiceId || voiceId.length > 100)) {
    return error(400, "Invalid voice");
  }

  try {
    await setPreferredVoice(userId, params.id!, voiceId);
  } catch {
    return error(404, "Agent not found");
  }

  return json({ voiceId });
}) satisfies RequestHandler;
