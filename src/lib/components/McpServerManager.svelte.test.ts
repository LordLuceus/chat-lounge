import type { McpServerSummary } from "$lib/helpers/mcp";
import { goto } from "$app/navigation";
import { page } from "$app/state";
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
  headerNames: ["Authorization"],
  authType: "headers"
};

const TRACKER: McpServerSummary = {
  id: "s3",
  name: "Tracker",
  url: "https://tracker.example.com/mcp",
  transport: "http",
  enabled: true,
  headerNames: [],
  authType: "oauth",
  oauth: { connected: false, hasClientSecret: false }
};

// jsdom keeps the page inert (`pointer-events: none`) after a dialog closes.
const POINTER = { pointerEventsCheck: 0 };

// The mocked page is a plain object; its type only allows the app's own routes.
const setPageUrl = (url: string) => Object.assign(page, { url: new URL(url) });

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
  setPageUrl("http://localhost/");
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
          authType: "headers",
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
      { name: "My Notes", url: NOTES.url, transport: "http", authType: "headers" }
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

  it("adds a server that signs in with OAuth, with nothing more to fill in", async () => {
    const user = userEvent.setup(POINTER);
    fetchMock.mockResolvedValueOnce(reply(TRACKER, 201));
    render(McpServerManager, { servers: [] });

    await user.click(screen.getByRole("button", { name: "Add server" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "Tracker");
    await user.type(within(dialog).getByLabelText("URL"), TRACKER.url);
    await user.selectOptions(within(dialog).getByLabelText("Authentication"), "oauth");

    // Headers give way to the optional client, with the callback address to register.
    expect(within(dialog).queryByLabelText("Headers (optional)")).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("group", { name: "Your own OAuth client (optional)" })
    ).toHaveTextContent("http://localhost/api/mcp-servers/oauth/callback");

    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(requests()).toEqual([
      [
        "POST",
        "/api/mcp-servers",
        {
          name: "Tracker",
          url: TRACKER.url,
          transport: "http",
          authType: "oauth",
          oauthClient: null
        }
      ]
    ]);
  });

  it("saves a pre-registered client, keeping a saved secret when none is typed", async () => {
    const user = userEvent.setup(POINTER);
    const saved: McpServerSummary = {
      ...TRACKER,
      oauth: {
        connected: true,
        clientId: "my-client",
        hasClientSecret: true,
        issuer: "https://auth.example.com",
        scope: "read"
      }
    };
    fetchMock.mockImplementation(async () => reply(saved));
    render(McpServerManager, { servers: [saved] });

    await user.click(screen.getByRole("button", { name: "Edit Tracker" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Tracker" });
    expect(within(dialog).getByLabelText("Client ID")).toHaveValue("my-client");
    expect(within(dialog).getByLabelText("Client secret")).toHaveValue("");
    expect(within(dialog).getByText(/A secret is saved/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Issuer URL")).toHaveValue("https://auth.example.com");

    await user.clear(within(dialog).getByLabelText("Scopes"));
    await user.type(within(dialog).getByLabelText("Scopes"), "read write");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // JSON drops the undefined secret, which the server reads as "keep it".
    expect(requests()[0][2]).toMatchObject({
      authType: "oauth",
      oauthClient: {
        clientId: "my-client",
        issuer: "https://auth.example.com",
        scope: "read write"
      }
    });
    expect(requests()[0][2].oauthClient).not.toHaveProperty("clientSecret");
  });

  it("sends the user to the provider to sign in, and reports why if that fails", async () => {
    const user = userEvent.setup(POINTER);
    const navigate = vi.fn();
    render(McpServerManager, { servers: [TRACKER], navigate });

    expect(screen.getByText(/Not signed in yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign out of Tracker" })).not.toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(reply({ url: "https://auth.example.com/authorize?x=1" }));
    await user.click(screen.getByRole("button", { name: "Sign in to Tracker" }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("https://auth.example.com/authorize?x=1")
    );
    expect(requests()).toEqual([["POST", "/api/mcp-servers/s3/oauth/start", undefined]]);

    fetchMock.mockResolvedValueOnce(
      reply({ message: "This server doesn't let apps register themselves." }, 502)
    );
    await user.click(screen.getByRole("button", { name: "Sign in to Tracker" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't start signing in to Tracker: This server doesn't let apps register themselves."
    );
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("reports the outcome when the user comes back from signing in", async () => {
    const connected = { ...TRACKER, oauth: { connected: true, hasClientSecret: false } };
    fetchMock.mockResolvedValueOnce(reply({ ok: true, tools: [{ name: "search" }] }));
    setPageUrl("http://localhost/settings?mcp_connected=s3");
    render(McpServerManager, { servers: [connected] });

    expect(await screen.findByText("Signed in to Tracker.")).toBeInTheDocument();
    expect(screen.getByText(/Signed in with OAuth\./)).toBeInTheDocument();
    // The outcome is taken out of the address, and the tools are listed.
    expect(goto).toHaveBeenCalledWith("/settings", expect.objectContaining({ replaceState: true }));
    expect(await screen.findByText(/It offers 1 tool\./)).toBeInTheDocument();

    cleanup();
    setPageUrl("http://localhost/settings?mcp_error=Tracker+refused");
    render(McpServerManager, { servers: [TRACKER] });
    expect(await screen.findByRole("alert")).toHaveTextContent("Tracker refused");
  });

  it("signs out of a server", async () => {
    const user = userEvent.setup(POINTER);
    const connected = { ...TRACKER, oauth: { connected: true, hasClientSecret: false } };
    fetchMock.mockResolvedValueOnce(reply(TRACKER));
    render(McpServerManager, { servers: [connected] });

    expect(screen.getByRole("button", { name: "Sign in again to Tracker" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out of Tracker" }));
    expect(await screen.findByText("Signed out of Tracker.")).toBeInTheDocument();
    expect(requests()).toEqual([["POST", "/api/mcp-servers/s3/oauth/disconnect", undefined]]);
  });
});
