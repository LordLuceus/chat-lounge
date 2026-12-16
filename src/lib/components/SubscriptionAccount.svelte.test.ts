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
