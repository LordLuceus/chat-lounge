import { clearMcpToolCache } from "$lib/server/mcp/mcp-tools";
import {
  cancelMcpOAuth,
  finishMcpOAuth,
  McpOAuthError,
  serverIdFromState
} from "$lib/server/mcp/oauth";
import { getMcpServer } from "$lib/server/mcp-servers-service";
import { redirect, type RequestHandler } from "@sveltejs/kit";

/** Back to Settings, which reports the outcome and tidies the address. */
function settings(outcome: Record<string, string>): never {
  redirect(303, `/settings?${new URLSearchParams(outcome)}`);
}

/**
 * Where an OAuth provider sends the user back to after they sign in (or
 * refuse to). The `state` says which server the sign-in was for; it only
 * counts if it is the one that was issued to this user for that server.
 */
export const GET = (async ({ locals, url }) => {
  const { userId } = locals.auth();
  if (!userId) redirect(303, "/auth/sign-in");

  const state = url.searchParams.get("state") ?? "";
  const serverId = serverIdFromState(state);
  const server = serverId ? await getMcpServer(userId, serverId) : null;
  if (!server || server.authType !== "oauth") {
    settings({ mcp_error: "That sign-in doesn't belong to one of your servers." });
  }

  const refusal = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (refusal || !code) {
    await cancelMcpOAuth(server);
    const reason = url.searchParams.get("error_description") ?? refusal ?? "no code was returned";
    settings({ mcp_error: `${server.name} didn't complete the sign-in: ${reason.slice(0, 200)}` });
  }

  try {
    await finishMcpOAuth(server, code, state);
  } catch (err) {
    if (!(err instanceof McpOAuthError)) throw err;
    settings({ mcp_error: `Couldn't sign in to ${server.name}: ${err.message.slice(0, 300)}` });
  }

  clearMcpToolCache(server.id);
  settings({ mcp_connected: server.id });
}) satisfies RequestHandler;
