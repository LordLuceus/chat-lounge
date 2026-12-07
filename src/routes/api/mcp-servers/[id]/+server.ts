import { clearMcpToolCache } from "$lib/server/mcp/mcp-tools";
import { deleteMcpServer, McpServerError, updateMcpServer } from "$lib/server/mcp-servers-service";
import { error, json, type RequestHandler } from "@sveltejs/kit";

export const PATCH = (async ({ locals, params, request }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  try {
    const server = await updateMcpServer(userId, params.id!, await request.json());
    if (!server) return error(404, "Server not found");
    return json(server);
  } catch (err) {
    if (err instanceof McpServerError) return error(err.status, err.message);
    throw err;
  }
}) satisfies RequestHandler;

export const DELETE = (async ({ locals, params }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Unauthorized");

  if (!(await deleteMcpServer(userId, params.id!))) return error(404, "Server not found");
  clearMcpToolCache(params.id!);
  return new Response(null, { status: 204 });
}) satisfies RequestHandler;
