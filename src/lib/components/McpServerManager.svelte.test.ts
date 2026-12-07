import type { McpServerSummary } from "$lib/helpers/mcp";
import { cleanup, render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import McpServerManager from "./McpServerManager.svelte";

const NOTES: McpServerSummary = {
  id: "s1",
  name: "My Notes",
  url: "https://notes.example.com/mcp",
  transport: "http",
  enabled: true,
  headerNames: ["Authorization"]
};

// jsdom keeps the page inert (`pointer-events: none`) after a dialog closes.
const POINTER = { pointerEventsCheck: 0 };

const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), { status });
/** The requests made so far, as [method, path, body]. */
const requests = () =>
  fetchMock.mock.calls.map(([path, init]) => [
    init.method,
    path,
    init.body ? JSON.parse(init.body) : undefined
  ]);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("McpServerManager", () => {
  it("lists servers without revealing header values", () => {
    render(McpServerManager, { servers: [NOTES] });

    expect(screen.getByRole("heading", { name: "My Notes" })).toBeInTheDocument();
    expect(screen.getByText("https://notes.example.com/mcp")).toBeInTheDocument();
    expect(screen.getByText(/Sends Authorization\./)).toBeInTheDocument();
    expect(screen.getByText("my_notes_…")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Use My Notes in conversations" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("adds a server, then shows the tools it offers", async () => {
    const user = userEvent.setup(POINTER);
    fetchMock
      .mockResolvedValueOnce(reply({ ...NOTES, id: "s2", name: "Tracker" }, 201))
      .mockResolvedValueOnce(reply({ ok: true, tools: [{ name: "search", description: "Find" }] }));
    const view = render(McpServerManager, { servers: [] });
    expect(screen.getByText("You haven't connected any servers yet.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add server" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an MCP server" });
    await user.type(within(dialog).getByLabelText("Name"), "Tracker");
    await user.type(within(dialog).getByLabelText("URL"), "https://tracker.example.com/mcp");
    await user.type(
      within(dialog).getByLabelText("Headers (optional)"),
      "Authorization: Bearer abc"
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(requests()).toEqual([
      [
        "POST",
        "/api/mcp-servers",
        {
          name: "Tracker",
          url: "https://tracker.example.com/mcp",
          transport: "http",
          headers: { Authorization: "Bearer abc" }
        }
      ],
      ["POST", "/api/mcp-servers/s2/test", undefined]
    ]);

    // The page reloads its data; the test result is shown against the new server.
    await view.rerender({ servers: [{ ...NOTES, id: "s2", name: "Tracker" }] });
    expect(await screen.findByText(/Connected to Tracker\.\s+It offers 1 tool\./)).toBeVisible();
    expect(screen.getByText("search")).toBeInTheDocument();
  });

  it("shows what is wrong with the headers, or what the server rejected, in the form", async () => {
    const user = userEvent.setup(POINTER);
    render(McpServerManager, { servers: [] });

    await user.click(screen.getByRole("button", { name: "Add server" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "Tracker");
    await user.type(within(dialog).getByLabelText("URL"), "https://tracker.example.com/mcp");
    await user.type(within(dialog).getByLabelText("Headers (optional)"), "Bearer abc");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Name: value");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(reply({ message: "The URL must start with https://" }, 400));
    await user.clear(within(dialog).getByLabelText("Headers (optional)"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("must start with https://");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("keeps saved headers when editing unless they are replaced or removed", async () => {
    const user = userEvent.setup(POINTER);
    fetchMock.mockImplementation(async () => reply(NOTES));
    render(McpServerManager, { servers: [NOTES] });

    await user.click(screen.getByRole("button", { name: "Edit My Notes" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit My Notes" });
    expect(within(dialog).getByLabelText("Headers (optional)")).toHaveValue("");
    expect(within(dialog).getByText(/Saved now: Authorization/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // `headers` is left out of the request, so the saved ones stay.
    expect(requests()[0]).toEqual([
      "PATCH",
      "/api/mcp-servers/s1",
      { name: "My Notes", url: NOTES.url, transport: "http" }
    ]);
  });

  it("removes the saved headers when asked to", async () => {
    const user = userEvent.setup(POINTER);
    fetchMock.mockImplementation(async () => reply(NOTES));
    render(McpServerManager, { servers: [NOTES] });

    await user.click(screen.getByRole("button", { name: "Edit My Notes" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit My Notes" });
    await user.click(within(dialog).getByLabelText("Remove the saved headers"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(requests()[0][2]).toMatchObject({ headers: {} });
  });

  it("switches a server off, tests it and removes it", async () => {
    const user = userEvent.setup(POINTER);
    render(McpServerManager, { servers: [NOTES] });

    fetchMock.mockResolvedValueOnce(reply({ ...NOTES, enabled: false }));
    await user.click(screen.getByRole("switch", { name: "Use My Notes in conversations" }));
    await waitFor(() =>
      expect(requests()).toEqual([["PATCH", "/api/mcp-servers/s1", { enabled: false }]])
    );

    fetchMock.mockResolvedValueOnce(reply({ ok: false, message: "HTTP 401" }));
    await user.click(screen.getByRole("button", { name: "Test connection to My Notes" }));
    expect(await screen.findByText(/Couldn't connect to My Notes: HTTP 401/)).toBeVisible();

    fetchMock.mockResolvedValueOnce(reply(null, 204));
    await user.click(screen.getByRole("button", { name: "Remove My Notes" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Remove My Notes?" });
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(requests().at(-1)).toEqual(["DELETE", "/api/mcp-servers/s1", undefined])
    );
  });
});
