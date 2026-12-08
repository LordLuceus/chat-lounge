import { MCP_OAUTH_CALLBACK_PATH } from "$lib/helpers/mcp";
import { clearMcpToolCache } from "$lib/server/mcp/mcp-tools";
import { McpOAuthError, startMcpOAuth } from "$lib/server/mcp/oauth";
import { getMcpServer } from "$lib/server/mcp-servers-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/**
 * Starts an OAuth sign-in for a server and returns the address of the
 * provider's sign-in page, for the browser to go to. The provider sends the
 * user back to the callback route.
 */
export const POST = (async ({ locals, params, url }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const server = await getMcpServer(userId, params.id!);
  if (!server || server.authType !== "oauth") return error(404, "Server not found");

  clearMcpToolCache(server.id);
  try {
    const redirectUrl = new URL(MCP_OAUTH_CALLBACK_PATH, url.origin).href;
    return json({ url: await startMcpOAuth(server, redirectUrl) });
  } catch (err) {
    if (err instanceof McpOAuthError) return error(502, err.message.slice(0, 300));
    throw err;
  }
}) satisfies RequestHandler;
