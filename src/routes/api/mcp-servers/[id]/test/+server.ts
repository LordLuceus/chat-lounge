import { testMcpServer } from "$lib/server/mcp/mcp-tools";
import { getMcpServer } from "$lib/server/mcp-servers-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

/** Connects to the server and reports the tools it offers, or why it couldn't. */
export const POST = (async ({ locals, params }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  const server = await getMcpServer(userId, params.id!);
  if (!server) return error(404, "Server not found");

  return json(await testMcpServer(server));
}) satisfies RequestHandler;
