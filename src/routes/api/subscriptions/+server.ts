import {
  beginSubscription,
  disconnectSubscription,
  finishSubscription,
  isSubscriptionProvider
} from "$lib/server/subscription-oauth";
import { error, json, type RequestHandler } from "@sveltejs/kit";

export const POST = (async ({ locals, request, url }) => {
  const { userId } = locals.auth();
  if (!userId) return error(401, "Sign in to Chat Lounge first.");
  if (request.headers.get("origin") !== url.origin) return error(403, "Invalid origin");
  const { provider, action, code } = (await request.json().catch(() => null)) ?? {};
  if (!isSubscriptionProvider(provider)) return error(400, "Unknown provider");
  const headers = { "Cache-Control": "no-store" };
  if (action === "disconnect") {
    await disconnectSubscription(userId, provider);
    return json({ connected: false }, { headers });
  }
  if (action === "start") {
    try {
      return json({ url: await beginSubscription(userId, provider) }, { headers });
    } catch {
      return error(
        500,
        "Could not start sign-in. Check the server encryption and database configuration."
      );
    }
  }
  if (action !== "finish" || typeof code !== "string" || !code || code.length > 8192)
    return error(400, "Invalid sign-in request");
  try {
    await finishSubscription(userId, provider, code);
    return json({ connected: true }, { headers });
  } catch {
    return error(
      400,
      "Sign-in failed. Check that you copied the whole response from the latest sign-in, or start again."
    );
  }
}) satisfies RequestHandler;
