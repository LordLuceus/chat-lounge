import { createAnthropic } from "@ai-sdk/anthropic";
import { APICallError } from "ai";
import { z } from "zod";

// OAuth apps can have a separate weekly allowance even when Claude Code works.
// Only return known usage windows, never account or billing data.
const windows = {
  seven_day_oauth_apps: "Weekly OAuth apps",
  five_hour: "Five-hour session",
  seven_day: "Weekly overall",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet"
};
const usageWindow = z.object({
  utilization: z.number().nonnegative(),
  resets_at: z.iso.datetime({ offset: true }).nullish().catch(null)
});

export async function claudeUsage(token: string) {
  const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
      Accept: "application/json"
    },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error("Claude usage unavailable");
  const data = z.record(z.string(), z.unknown()).parse(await response.json());
  return Object.entries(windows).flatMap(([key, label]) => {
    const window = usageWindow.safeParse(data[key]);
    if (!window.success) return [];
    return [
      { key, label, percent: window.data.utilization, resetsAt: window.data.resets_at ?? null }
    ];
  });
}

export function claudeSubscriptionClient(apiKey: string) {
  return createAnthropic({
    authToken: apiKey,
    // Match the beta Messages API used by Pi for Claude subscription grants.
    headers: { "anthropic-beta": "claude-code-20250219,oauth-2025-04-20" },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname !== "/v1/messages") return fetch(input, init);
      url.searchParams.set("beta", "true");
      return fetch(input instanceof Request ? new Request(url, input) : url, init);
    }
  });
}

// Use the same streaming client as chat, without tools, system prompts, history or retries.
export async function testClaudeModel(token: string, model: string) {
  try {
    const { stream } = await claudeSubscriptionClient(token)(model).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Reply with OK." }] }],
      maxOutputTokens: 64,
      abortSignal: AbortSignal.timeout(20000)
    });
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || value.type === "error") break;
        if (value.type === "text-delta" && value.delta.trim())
          return "Claude answered the minimal request. If normal chat still fails, the request content or settings may matter.";
      }
      return "Claude did not send a text reply.";
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch (error) {
    if (!APICallError.isInstance(error) || !error.statusCode)
      return "Could not reach Claude. Try again later.";
    const id = error.responseHeaders?.["request-id"];
    const reference = id && /^req_[a-zA-Z0-9_-]+$/.test(id) ? ` Request ID: ${id}.` : "";
    const hint =
      error.statusCode === 429
        ? " Anthropic also limited a request without history, tools or system instructions."
        : "";
    return `Claude returned HTTP ${error.statusCode}.${hint}${reference}`;
  }
}
