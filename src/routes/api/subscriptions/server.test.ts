import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakePrisma, type FakePrisma } from "../../../tests/fake-prisma";
import { requestEvent } from "../../../tests/request-event";
import { AIProvider } from "$lib/types/db";

const db = vi.hoisted(() => ({ current: null as unknown as FakePrisma }));
vi.mock("$lib/server/db", () => ({
  get prisma() {
    return db.current;
  }
}));
const { POST } = await import("./+server");
const { getChatKey, getChatProviders, saveApiKey } = await import("$lib/server/api-keys-service");
const { getUserModels } = await import("$lib/server/models-service");
const exchange = vi.fn();

beforeEach(() => {
  db.current = createFakePrisma({
    models: [{ id: "gpt-test", name: "GPT", provider: "openai", tokenLimit: 1000 }]
  });
  exchange.mockReset();
  vi.stubGlobal("fetch", exchange);
});
afterEach(() => vi.unstubAllGlobals());

function post(
  action: string,
  provider = "openai",
  code?: string,
  userId: string | null = "alice",
  origin = "http://localhost"
) {
  return POST(requestEvent({ userId, headers: { origin }, body: { action, provider, code } }));
}
async function start(provider = "openai") {
  const response = await post("start", provider);
  return new URL((await response.json()).url);
}
function redirect(url: URL, state = url.searchParams.get("state")) {
  return url.searchParams.get("redirect_uri") + "?code=auth-code&client_id=issued&state=" + state;
}
function grant(expires_in = 3600) {
  return Response.json({
    access_token: "private-access",
    refresh_token: "private-refresh",
    expires_in,
    scope: "chatgpt.tokens.use.direct user:inference"
  });
}
it("requires a signed-in user and same-origin requests", async () => {
  await expect(post("start", "openai", undefined, null)).rejects.toMatchObject({ status: 401 });
  await expect(
    post("start", "openai", undefined, "alice", "https://example.org")
  ).rejects.toMatchObject({ status: 403 });
  await expect(post("start", "google")).rejects.toMatchObject({ status: 400 });
});
it("binds PKCE to the latest login, the provider and the user, and consumes it once", async () => {
  const stale = await start();
  const url = await start();
  expect(url.hostname).toBe("auth.openai.com");
  expect(url.searchParams.get("agent_name_hint")).toBe("Chat Lounge");
  for (const bad of [
    redirect(stale),
    redirect(url, "wrong"),
    redirect(url).replace("127.0.0.1", "example.org")
  ]) {
    await expect(post("finish", "openai", bad)).rejects.toMatchObject({ status: 400 });
  }
  await expect(post("finish", "openai", redirect(url), "bob")).rejects.toMatchObject({
    status: 400
  });
  expect(exchange).not.toHaveBeenCalled();
  exchange.mockResolvedValueOnce(grant());
  expect(await (await post("finish", "openai", redirect(url))).json()).toEqual({ connected: true });
  const body = exchange.mock.calls[0][1].body as URLSearchParams;
  expect(body.get("client_id")).toBe("issued");
  expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url")).toBe(
    url.searchParams.get("code_challenge")
  );
  expect(JSON.stringify(db.current.$tables.subscription)).not.toContain("private-");
  await expect(post("finish", "openai", redirect(url))).rejects.toMatchObject({ status: 400 });
  expect(exchange).toHaveBeenCalledOnce();
  expect(await getChatProviders("bob")).toEqual([]);
  expect(await getUserModels("alice")).toMatchObject([{ value: "gpt-test" }]);
});
it("accepts Claude's copy code and restores the saved API key on disconnect", async () => {
  await saveApiKey("saved", "alice", AIProvider.Anthropic);
  const url = await start("anthropic");
  expect(url.hostname).toBe("claude.ai");
  const state = url.searchParams.get("state");
  await expect(post("finish", "anthropic", "only-code")).rejects.toMatchObject({ status: 400 });
  exchange.mockResolvedValueOnce(grant());
  await post("finish", "anthropic", "approval#" + state);
  expect(JSON.parse(exchange.mock.calls[0][1].body)).toMatchObject({ code: "approval", state });
  expect(await getChatKey("alice", AIProvider.Anthropic)).toMatchObject({
    key: "private-access",
    oauth: true
  });
  expect(await getChatProviders("alice")).toEqual(["anthropic"]);
  await post("disconnect", "anthropic");
  expect(await getChatKey("alice", AIProvider.Anthropic)).toMatchObject({
    key: "saved",
    oauth: false
  });
});
it("coalesces concurrent token refreshes and persists rotated tokens", async () => {
  const url = await start();
  exchange.mockResolvedValueOnce(grant(1)).mockResolvedValueOnce(
    Response.json({
      access_token: "rotated",
      refresh_token: "new",
      scope: "chatgpt.tokens.use.direct",
      expires_in: 3600
    })
  );
  await post("finish", "openai", redirect(url));
  const get = () => getChatKey("alice", AIProvider.OpenAI);
  expect((await Promise.all([get(), get()])).map((k) => k?.key)).toEqual(["rotated", "rotated"]);
  expect((await get())?.key).toBe("rotated");
  expect(exchange).toHaveBeenCalledTimes(2);
  expect(exchange.mock.calls[1][1].body.get("refresh_token")).toBe("private-refresh");
});
it("does not accept an identity-only grant", async () => {
  const url = await start();
  exchange.mockResolvedValueOnce(
    Response.json({
      access_token: "token",
      refresh_token: "refresh",
      expires_in: 3600,
      scope: "openid"
    })
  );
  await expect(post("finish", "openai", redirect(url))).rejects.toMatchObject({ status: 400 });
  expect(await getChatProviders("alice")).toEqual([]);
});
