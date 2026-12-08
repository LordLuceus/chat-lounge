import { clientMetadataDocument } from "$lib/server/mcp/oauth";
import { json, type RequestHandler } from "@sveltejs/kit";

/**
 * This app's OAuth client metadata document. Providers that identify clients
 * by such a document are given this address as the client ID and fetch it
 * themselves, so it is public: it says nothing that the sign-in doesn't.
 */
export const GET = (({ url }) =>
  json(clientMetadataDocument(url.origin), {
    headers: { "Cache-Control": "public, max-age=3600" }
  })) satisfies RequestHandler;
