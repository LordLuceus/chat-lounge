import { updateGroupSettings } from "$lib/server/conversations-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/** Changes a group conversation's agents, discussion mode or turn limit. */
export const PUT = (async ({ locals, params, request }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const { agentIds, discussionMode, maxAutoTurns } = await request.json();

  try {
    return json(
      await updateGroupSettings(userId, params.id!, { agentIds, discussionMode, maxAutoTurns })
    );
  } catch (err) {
    return error(400, err instanceof Error ? err.message : "Could not update the conversation");
  }
}) satisfies RequestHandler;
