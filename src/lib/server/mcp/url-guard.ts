import { dev } from "$app/environment";
import { env } from "$env/dynamic/private";
import { MAX_MCP_URL_LENGTH } from "$lib/helpers/mcp";
import { lookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

/**
 * MCP server URLs come from users and are fetched by this server, so left
 * unchecked they would let anyone reach whatever the server can: the
 * database, Redis, cloud metadata endpoints, other machines on the network.
 * Connections are therefore only made to public addresses, over HTTPS.
 *
 * The check happens where the connection is made, on the addresses DNS
 * actually returned for it, so a hostname that resolves to a public address
 * when saved and a private one later gets no further than one that was
 * private all along. Redirects are never followed automatically.
 *
 * Development, and deployments that set `MCP_ALLOW_PRIVATE_HOSTS=true`
 * (self-hosters running MCP servers on their own network, where every user
 * is trusted), skip the restriction.
 */

export class McpUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpUrlError";
  }
}

export function privateHostsAllowed(): boolean {
  return dev || env.MCP_ALLOW_PRIVATE_HOSTS === "true";
}

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata endpoints
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4] // reserved, including broadcast
] as const) {
  nonPublic.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64, which reaches IPv4 addresses
  ["64:ff9b:1::", 48], // local-use NAT64
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, which embeds IPv4 addresses
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8] // multicast
] as const) {
  nonPublic.addSubnet(network, prefix, "ipv6");
}

const MAPPED_IPV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

/** Whether an IP address is one on the public internet. */
export function isPublicAddress(address: string): boolean {
  const mapped = MAPPED_IPV4.exec(address);
  if (mapped) return isPublicAddress(mapped[1]);

  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, "ipv4");
  if (family === 6) {
    // An IPv4-mapped address written in hex (::ffff:7f00:1) is matched
    // against the IPv4 rules by the block list itself.
    return !nonPublic.check(address, "ipv6");
  }
  return false;
}

/** The host of a URL as an IP address, or null when it is a name. */
function literalAddress(url: URL): string | null {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return isIP(host) ? host : null;
}

/**
 * Checks the shape of a URL a user wants to save and returns it normalised.
 * Names are resolved, and checked, only when a connection is made.
 */
export function validateMcpUrl(input: string, allowPrivate = privateHostsAllowed()): string {
  const value = input.trim();
  if (!value) throw new McpUrlError("Enter the server's URL");
  if (value.length > MAX_MCP_URL_LENGTH) throw new McpUrlError("That URL is too long");

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpUrlError("That doesn't look like a URL");
  }

  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) {
    throw new McpUrlError("The URL must start with https://");
  }
  if (url.username || url.password) {
    throw new McpUrlError("Put credentials in a header rather than in the URL");
  }

  const address = literalAddress(url);
  if (!allowPrivate && address && !isPublicAddress(address)) {
    throw new McpUrlError("That address isn't reachable from here: it is private or local");
  }

  url.hash = "";
  return url.href;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/** `dns.lookup` that fails when a name resolves to anything but public addresses. */
export function publicLookup(
  hostname: string,
  options: { all?: boolean; family?: number; hints?: number },
  callback: LookupCallback
) {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
      return callback(
        new McpUrlError(`${hostname} isn't reachable from here: it is private or local`),
        []
      );
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

const CONNECT_TIMEOUT_MS = 10_000;
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

let publicAgent: Agent | undefined;
let openAgent: Agent | undefined;

function agent(allowPrivate: boolean): Agent {
  if (allowPrivate) {
    return (openAgent ??= new Agent({ connect: { timeout: CONNECT_TIMEOUT_MS } }));
  }
  return (publicAgent ??= new Agent({
    connect: { timeout: CONNECT_TIMEOUT_MS, lookup: publicLookup as never }
  }));
}

/**
 * A `fetch` for talking to MCP servers. Unless private hosts are allowed, it
 * only connects to public addresses and never follows a redirect.
 */
export function createMcpFetch(allowPrivate = privateHostsAllowed()): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);

    if (!allowPrivate) {
      // Names are checked by the agent's lookup; IP addresses never get one.
      const address = literalAddress(url);
      if (address && !isPublicAddress(address)) {
        throw new McpUrlError(`${url.hostname} isn't reachable from here: it is private or local`);
      }
      if (url.protocol !== "https:") {
        throw new McpUrlError("MCP servers must be reached over https");
      }
    }

    const response = await undiciFetch(
      input as never,
      {
        ...init,
        // "manual" hands a redirect back to the caller, whose next request
        // comes through here again; nothing is ever followed unseen.
        redirect: init?.redirect === "manual" ? "manual" : "error",
        dispatcher: agent(allowPrivate)
      } as never
    );

    // undici has its own Response class. Callers check `instanceof Response`
    // against the global one, so hand the same response back as that.
    const hasBody = response.body !== null && !NULL_BODY_STATUS.has(response.status);
    return new Response(hasBody ? (response.body as unknown as BodyInit) : null, {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers] as [string, string][]
    });
  }) as typeof fetch;
}
