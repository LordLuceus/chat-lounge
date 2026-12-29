import { invalidateAll } from "$app/navigation";
import { cleanup, render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import SubscriptionAccount from "./SubscriptionAccount.svelte";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["openai", "anthropic"] as const)(
  "connects %s and clears the pasted response",
  async (provider) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ url: "https://example.com/authorize" }))
      .mockResolvedValueOnce(Response.json({ connected: true }));
    vi.stubGlobal("fetch", request);
    const user = userEvent.setup();
    render(SubscriptionAccount, { provider, connected: false, hasKey: false });
    await user.click(screen.getByRole("button", { name: /^Connect / }));
    const link = await screen.findByRole("link");
    expect(link.getAttribute("href")).toBe("https://example.com/authorize");
    const field = screen.getByLabelText(
      provider === "openai" ? "Redirect URL" : "Authorization code"
    );
    await user.type(field, "approval");
    await user.click(screen.getByRole("button", { name: "Finish connecting" }));
    await waitFor(() => expect(invalidateAll).toHaveBeenCalled());
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
      action: "finish",
      provider,
      code: "approval"
    });
    expect(screen.queryByDisplayValue("approval")).toBeNull();
  }
);

it("runs Claude diagnostics only on demand", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ message: "HTTP 429" }))
    .mockResolvedValueOnce(
      Response.json({
        usage: [
          { key: "seven_day_oauth_apps", label: "Weekly OAuth apps", percent: 12, resetsAt: null }
        ]
      })
    );
  vi.stubGlobal("fetch", request);
  const user = userEvent.setup();
  render(SubscriptionAccount, {
    provider: "anthropic",
    connected: true,
    hasKey: true,
    models: [{ value: "claude-test", label: "Claude test" }]
  });
  await user.click(screen.getByText("Troubleshoot"));
  await user.selectOptions(screen.getByRole("combobox"), "claude-test");
  expect(request).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Test model" }));
  await screen.findByText("HTTP 429");
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
    provider: "anthropic",
    action: "test",
    model: "claude-test"
  });
  await user.click(screen.getByRole("button", { name: "Check usage" }));
  await screen.findByText("12% used");
  expect(screen.getByText("HTTP 429")).toBeTruthy();
});
