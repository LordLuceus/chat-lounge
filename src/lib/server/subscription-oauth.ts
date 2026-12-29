import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { encryptApiKey, decryptApiKey } from "./api-key-crypto";
import { prisma } from "./db";
import { AIProvider } from "$lib/types/db";

// Public-client flows used by Pi. Neither redirect requires a listener on the web server.
const chatGPT = {
  authorize: "https://auth.openai.com/api/accounts/authorize",
  token: "https://auth.openai.com/api/accounts/oauth/token",
  redirect: "http://127.0.0.1:1455/auth/callback",
  client: "dynamic_agent_client",
  resource: "https://api.openai.com/v1",
  scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
};
const claude = {
  authorize: "https://claude.ai/oauth/authorize",
  token: "https://platform.claude.com/v1/oauth/token",
  redirect: "https://platform.claude.com/oauth/code/callback",
  client: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
  scope: "user:profile user:inference"
};

export type SubscriptionProvider = AIProvider.OpenAI | AIProvider.Anthropic;
export function isSubscriptionProvider(value: unknown): value is SubscriptionProvider {
  return value === AIProvider.OpenAI || value === AIProvider.Anthropic;
}

const context = (userId: string, provider: SubscriptionProvider, kind: "grant" | "login") => ({
  userId,
  provider: `subscription:${provider}:${kind}`
});
const random = () => randomBytes(32).toString("base64url");
const loginSchema = z.object({ state: z.string(), verifier: z.string(), expires: z.number() });
const grantSchema = z.object({
  access: z.string().min(1),
  refresh: z.string().min(1),
  clientId: z.string().min(1),
  expires: z.number()
});
type Grant = z.infer<typeof grantSchema>;

export async function beginSubscription(userId: string, provider: SubscriptionProvider) {
  const login = { verifier: random(), state: random(), expires: Date.now() + 600000 };
  const encryptedLogin = encryptApiKey(JSON.stringify(login), context(userId, provider, "login"));
  const { id } = await prisma.subscription.upsert({
    where: { userId_provider: { userId, provider } },
    create: { userId, provider, encryptedLogin },
    update: { encryptedLogin },
    select: { id: true }
  });
  const account = provider === AIProvider.OpenAI ? chatGPT : claude;
  const url = new URL(account.authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: account.client,
    redirect_uri: account.redirect,
    scope: account.scope,
    state: login.state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(login.verifier).digest("base64url"),
    ...(provider === AIProvider.OpenAI
      ? {
          agent_name_hint: "Chat Lounge",
          ext_agent_host_id: "urn:uuid:" + id,
          resource: chatGPT.resource,
          nonce: random()
        }
      : { code: "true" })
  }).toString();
  return url.href;
}

async function requestGrant(
  provider: SubscriptionProvider,
  clientId: string,
  fields: Record<string, string>
): Promise<Grant> {
  const openai = provider === AIProvider.OpenAI;
  const params = { client_id: clientId, ...fields };
  const response = await fetch(openai ? chatGPT.token : claude.token, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "Content-Type": openai ? "application/x-www-form-urlencoded" : "application/json",
      Accept: "application/json"
    },
    body: openai
      ? new URLSearchParams({ ...params, resource: chatGPT.resource })
      : JSON.stringify(params)
  });
  if (!response.ok) throw new Error("OAuth grant rejected");
  const token = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.number().positive(),
      scope: z.string().optional()
    })
    .parse(await response.json());
  const scopes = token.scope?.split(/\s+/);
  if (
    openai
      ? !scopes?.includes("chatgpt.tokens.use.direct")
      : scopes && !scopes.includes("user:inference")
  )
    throw new Error("Missing inference scope");
  return grantSchema.parse({
    access: token.access_token,
    refresh: token.refresh_token ?? fields.refresh_token,
    expires: Date.now() + token.expires_in * 1000,
    clientId
  });
}

export async function finishSubscription(
  userId: string,
  provider: SubscriptionProvider,
  input: string
) {
  const row = await prisma.subscription.findUnique({
    where: { userId_provider: { userId, provider } }
  });
  if (!row?.encryptedLogin) throw new Error("No pending sign-in");
  const login = loginSchema.parse(
    JSON.parse(decryptApiKey(row.encryptedLogin, context(userId, provider, "login")))
  );
  let code, state, clientId;
  if (provider === AIProvider.OpenAI) {
    const url = new URL(input.trim());
    if (url.origin + url.pathname !== chatGPT.redirect || url.searchParams.has("error"))
      throw new Error("Invalid callback");
    code = url.searchParams.get("code");
    state = url.searchParams.get("state");
    clientId = url.searchParams.get("client_id");
  } else {
    [code, state] = input.trim().split("#");
    clientId = claude.client;
  }
  if (!code || !clientId || state !== login.state || login.expires <= Date.now())
    throw new Error("Invalid or expired sign-in");
  const grant = await requestGrant(provider, clientId, {
    grant_type: "authorization_code",
    code,
    code_verifier: login.verifier,
    ...(provider === AIProvider.OpenAI
      ? { redirect_uri: chatGPT.redirect }
      : { redirect_uri: claude.redirect, state: login.state })
  });
  // A later start or disconnect must win, even if the exchange was in flight.
  const result = await prisma.subscription.updateMany({
    where: { id: row.id, encryptedLogin: row.encryptedLogin },
    data: {
      encryptedLogin: null,
      encryptedGrant: encryptApiKey(JSON.stringify(grant), context(userId, provider, "grant"))
    }
  });
  if (!result.count) throw new Error("Sign-in superseded");
}

export async function subscriptionProviders(userId: string) {
  const rows = await prisma.subscription.findMany({
    where: { userId, encryptedGrant: { not: null } },
    select: { provider: true }
  });
  return rows.map((row) => row.provider).filter(isSubscriptionProvider);
}

export async function disconnectSubscription(userId: string, provider: SubscriptionProvider) {
  await prisma.subscription.deleteMany({ where: { userId, provider } });
}

// Coalesce chat, title and follow-up refreshes. Compare the original ciphertext
// on write so a late refresh cannot replace a new grant or restore a deleted one.
const refreshing = new Map<string, Promise<string>>();
export async function subscriptionToken(userId: string, provider: SubscriptionProvider) {
  const row = await prisma.subscription.findUnique({
    where: { userId_provider: { userId, provider } }
  });
  if (!row?.encryptedGrant) throw new Error("Reconnect this subscription in Settings");
  const binding = context(userId, provider, "grant");
  const grant = grantSchema.parse(JSON.parse(decryptApiKey(row.encryptedGrant, binding)));
  if (grant.expires > Date.now() + 90000) return grant.access;
  const previous = row.encryptedGrant;
  const pending = refreshing.get(previous);
  if (pending) return pending;
  const refresh = requestGrant(provider, grant.clientId, {
    grant_type: "refresh_token",
    refresh_token: grant.refresh
  })
    .then(async (next) => {
      const result = await prisma.subscription.updateMany({
        where: { id: row.id, encryptedGrant: previous },
        data: { encryptedGrant: encryptApiKey(JSON.stringify(next), binding) }
      });
      if (!result.count) throw new Error("Subscription changed");
      return next.access;
    })
    .catch(() => {
      throw new Error("Reconnect this subscription in Settings");
    })
    .finally(() => refreshing.delete(previous));
  refreshing.set(previous, refresh);
  return refresh;
}
