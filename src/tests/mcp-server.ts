import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small MCP server speaking Streamable HTTP on a local port, for testing
 * the client side against the real protocol rather than a mock of it.
 */

export interface TestMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** Returns the tool result (`{ content: [...] }`), given the call's arguments. */
  call: (args: Record<string, unknown>) => unknown;
}

export interface TestMcpServer {
  url: string;
  /** JSON-RPC methods received, in order. */
  methods: string[];
  /** The headers of the latest request. */
  lastHeaders: IncomingMessage["headers"];
  close: () => Promise<void>;
}

export async function startMcpServer(
  tools: TestMcpTool[],
  { pageSize = 100, requiredToken }: { pageSize?: number; requiredToken?: string } = {}
): Promise<TestMcpServer> {
  const state: Pick<TestMcpServer, "methods" | "lastHeaders"> = { methods: [], lastHeaders: {} };

  const respond = (method: string, params: Record<string, unknown> = {}) => {
    if (method === "initialize") {
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "test-server", version: "1.0.0" }
      };
    }
    if (method === "tools/list") {
      const start = Number(params.cursor ?? 0);
      const page = tools.slice(start, start + pageSize);
      return {
        tools: page.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema: inputSchema ?? { type: "object" }
        })),
        ...(start + pageSize < tools.length && { nextCursor: String(start + pageSize) })
      };
    }
    if (method === "tools/call") {
      const tool = tools.find((candidate) => candidate.name === params.name);
      if (!tool) throw new Error(`Unknown tool: ${params.name}`);
      return tool.call((params.arguments ?? {}) as Record<string, unknown>);
    }
    throw new Error(`Method not found: ${method}`);
  };

  const server = createServer(async (req, res) => {
    state.lastHeaders = req.headers;
    if (requiredToken && req.headers.authorization !== `Bearer ${requiredToken}`) {
      res.writeHead(401).end();
      return;
    }
    // No server-initiated stream, and nothing to do when a session ends.
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }

    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    state.methods.push(method);

    if (id === undefined) {
      res.writeHead(202).end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    try {
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: respond(method, params) }));
    } catch (error) {
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: (error as Error).message }
        })
      );
    }
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;

  return Object.assign(state, {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      })
  });
}
