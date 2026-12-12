import { continueSharedGroupConversation } from "$lib/server/conversations-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/**
 * Continues a shared group conversation as the signed-in user, in a new
 * group conversation with the same agents. Shared conversations with one
 * agent or none are continued in the chat itself, from their messages.
 */
export const POST = (async ({ locals, params, request }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const { modelId } = await request.json().catch(() => ({}));

  try {
    const conversation = await continueSharedGroupConversation(
      userId,
      params.id!,
      typeof modelId === "string" ? modelId : null
    );
    return json({ id: conversation.id }, { status: 201 });
  } catch (err) {
    return error(400, err instanceof Error ? err.message : "Could not continue the conversation");
  }
}) satisfies RequestHandler;
