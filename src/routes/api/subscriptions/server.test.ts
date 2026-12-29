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

async function connectClaude() {
  const url = await start("anthropic");
  exchange.mockResolvedValueOnce(grant());
  await post("finish", "anthropic", "approval#" + url.searchParams.get("state"));
  exchange.mockClear();
}

it("checks only the current user's Claude limits, including the independent OAuth app window", async () => {
  await connectClaude();
  await expect(post("usage", "anthropic", undefined, "bob")).rejects.toMatchObject({ status: 401 });
  expect(exchange).not.toHaveBeenCalled();
  exchange.mockResolvedValueOnce(
    Response.json({
      seven_day_oauth_apps: { utilization: 100, resets_at: "2026-12-20T00:00:00Z" },
      seven_day: { utilization: 20 },
      five_hour: null,
      extra_usage: { used_credits: 123 },
      email: "private"
    })
  );
  const response = await post("usage", "anthropic");
  expect(await response.json()).toEqual({
    usage: [
      {
        key: "seven_day_oauth_apps",
        label: "Weekly OAuth apps",
        percent: 100,
        resetsAt: "2026-12-20T00:00:00Z"
      },
      { key: "seven_day", label: "Weekly overall", percent: 20, resetsAt: null }
    ]
  });
  expect(exchange.mock.calls[0][0]).toBe("https://api.anthropic.com/api/oauth/usage");
  expect(exchange.mock.calls[0][1].headers.Authorization).toBe("Bearer private-access");
});

it("tests the selected Claude model only once without chat data or tools", async () => {
  await connectClaude();
  const testModel = (model: string) =>
    POST(
      requestEvent({
        userId: "alice",
        headers: { origin: "http://localhost" },
        body: { provider: "anthropic", action: "test", model }
      })
    );
  await expect(testModel("gpt-test")).rejects.toMatchObject({ status: 400 });
  await db.current.model.create({
    data: { id: "claude-opus-5-5", name: "Opus", provider: "anthropic", tokenLimit: 1000 }
  });
  exchange.mockResolvedValueOnce(
    Response.json(
      { type: "error", error: { type: "rate_limit_error", message: "private" } },
      { status: 429, headers: { "request-id": "req_example" } }
    )
  );
  const result = await (await testModel("claude-opus-5-5")).json();
  expect(result.message).toContain("HTTP 429");
  expect(result.message).toContain("req_example");
  expect(result.message).not.toContain("private");
  expect(exchange).toHaveBeenCalledOnce();
  const body = JSON.parse(exchange.mock.calls[0][1].body);
  expect(body).toMatchObject({ model: "claude-opus-5-5", stream: true, max_tokens: 64 });
  expect(body.tools).toBeUndefined();
  expect(body.system).toBeUndefined();
  expect(body.messages).toHaveLength(1);
  expect(JSON.stringify(body.messages)).toContain("Reply with OK.");
});

it("reports a text response from a minimal Claude stream", async () => {
  await connectClaude();
  await db.current.model.create({
    data: { id: "claude-test", name: "Test", provider: "anthropic", tokenLimit: 1000 }
  });
  const events = [
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
    { type: "content_block_stop", index: 0 }
  ];
  exchange.mockResolvedValueOnce(
    new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
      headers: { "Content-Type": "text/event-stream" }
    })
  );
  const result = await POST(
    requestEvent({
      userId: "alice",
      headers: { origin: "http://localhost" },
      body: { provider: "anthropic", action: "test", model: "claude-test" }
    })
  );
  expect((await result.json()).message).toContain("Claude answered");
});
