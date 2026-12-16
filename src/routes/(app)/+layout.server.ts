import { ALL_PROVIDERS } from "$lib/helpers/api-key-utils";
import { getApiKeyProviders } from "$lib/server/api-keys-service";
import { subscriptionProviders } from "$lib/server/subscription-oauth";
import { getUser } from "$lib/server/users-service";
import { redirect } from "@sveltejs/kit";
import type { LayoutServerLoad } from "./$types";

export const load = (async ({ locals }) => {
  const { userId } = locals.auth();
  if (!userId) {
    return redirect(307, "/auth/sign-in");
  }

  const [providers, user, subscriptions] = await Promise.all([
    getApiKeyProviders(userId),
    getUser(userId),
    subscriptionProviders(userId)
  ]);
  const availableProviders = new Set<string>(providers);

  const keys = ALL_PROVIDERS.reduce(
    (acc, provider) => {
      acc[provider] = availableProviders.has(provider);
      return acc;
    },
    {} as Record<string, boolean>
  );

  return {
    keys: {
      ...keys,
      ...Object.fromEntries(subscriptions.map((provider) => [provider, true]))
    } as Record<string, boolean>,
    apiKeys: keys,
    subscriptions,
    isAdmin: user?.isAdmin ?? false
  };
}) satisfies LayoutServerLoad;
