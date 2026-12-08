import { clearMcpToolCache } from "$lib/server/mcp/mcp-tools";
import { disconnectMcpOAuth } from "$lib/server/mcp-servers-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/** Signs the user out of a server: its tokens are forgotten, the server stays. */
export const POST = (async ({ locals, params }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const server = await disconnectMcpOAuth(userId, params.id!);
  if (!server) return error(404, "Server not found");

  clearMcpToolCache(server.id);
  return json(server);
}) satisfies RequestHandler;
