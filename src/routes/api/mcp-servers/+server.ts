import { createMcpServer, listMcpServers, McpServerError } from "$lib/server/mcp-servers-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

export const GET = (async ({ locals }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  return json(await listMcpServers(userId));
}) satisfies RequestHandler;

export const POST = (async ({ locals, request }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  try {
    return json(await createMcpServer(userId, await request.json()), { status: 201 });
  } catch (err) {
    if (err instanceof McpServerError) return error(err.status, err.message);
    throw err;
  }
}) satisfies RequestHandler;
