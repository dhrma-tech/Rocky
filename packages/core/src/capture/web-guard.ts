import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Which addresses a web capture may load (roadmap A11, D-069). A capture runs a real browser,
 * so a page could point it at this computer (the daemon on 127.0.0.1, Ollama), the home network,
 * or the tailnet. Every request the browser makes, not just the first, passes through
 * `checkRequest`: public http(s) only, no credentials in the address, nothing the user blocked.
 */

export type GuardRefusal =
  | "scheme"
  | "credentials"
  | "private_address"
  | "local_name"
  | "blocked_site"
  | "unresolvable";

export class WebGuardError extends Error {
  readonly code = "WEB_ADDRESS_REFUSED";
  readonly reason: GuardRefusal;
  constructor(reason: GuardRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT; Tailscale addresses live here
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata endpoints
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
  ["2001:db8::", 32], // documentation
  ["fd7a:115c:a1e0::", 48], // Tailscale's IPv6 range (inside fc00::/7, listed to be explicit)
] as const)
  PRIVATE.addSubnet(net, bits, "ipv6");

/** An IPv4 address carried inside an IPv6 one (::ffff:a.b.c.d, 64:ff9b::/96, ::a.b.c.d). */
function embeddedV4(v6: string): string | null {
  const lower = v6.toLowerCase();
  const dotted = /^(?:::ffff:|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted?.[1]) return dotted[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] && hex[2]) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True for loopback, private, link-local, CGNAT/tailnet, multicast and reserved addresses. */
export function isPrivateAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const family = isIP(bare);
  if (family === 4) return PRIVATE.check(bare, "ipv4");
  if (family === 6) {
    const v4 = embeddedV4(bare);
    if (v4) return PRIVATE.check(v4, "ipv4");
    return PRIVATE.check(bare, "ipv6");
  }
  return true; // not an address at all: refuse rather than guess
}

const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".ts.net"];

/** example.com blocks example.com and every name under it. */
export function isBlockedHost(host: string, blocked: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return blocked.some((b) => h === b || h.endsWith(`.${b}`));
}

export type Resolve = (host: string) => Promise<string[]>;

const systemResolve: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

export interface GuardOptions {
  blockedHosts: readonly string[];
  resolve?: Resolve;
  /** Test seam: skip the private-address and local-name checks (the blocklist still applies). */
  allowPrivate?: boolean;
}

/**
 * Throws WebGuardError unless the address is a public http(s) page the user hasn't blocked.
 * DNS is checked here; the browser resolves again on its own, so a name that changes its answer
 * between the two (DNS rebinding) is a known limit (D-069).
 */
export async function checkUrl(raw: string, opts: GuardOptions): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebGuardError("scheme", "That isn't a web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new WebGuardError("scheme", "Only http and https pages can be saved.");
  if (url.username || url.password)
    throw new WebGuardError("credentials", "Addresses with a user name or password aren't saved.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isBlockedHost(host, opts.blockedHosts))
    throw new WebGuardError("blocked_site", `You blocked ${host}.`);
  if (opts.allowPrivate) return url;
  if (isIP(host)) {
    if (isPrivateAddress(host))
      throw new WebGuardError(
        "private_address",
        "Rocky saves public pages only, not this network.",
      );
    return url;
  }
  if (host === "localhost" || !host.includes(".") || LOCAL_SUFFIXES.some((s) => host.endsWith(s)))
    throw new WebGuardError("local_name", "Rocky saves public pages only, not this network.");
  let addrs: string[];
  try {
    addrs = await (opts.resolve ?? systemResolve)(host);
  } catch {
    throw new WebGuardError("unresolvable", `Couldn't find ${host}.`);
  }
  if (addrs.length === 0) throw new WebGuardError("unresolvable", `Couldn't find ${host}.`);
  if (addrs.some(isPrivateAddress))
    throw new WebGuardError("private_address", "Rocky saves public pages only, not this network.");
  return url;
}

/**
 * The per-request check the browser worker uses: like `checkUrl`, with resolved hosts cached for
 * the capture, and data/blob/about URLs (no network) let through.
 */
export function requestGuard(opts: GuardOptions): (raw: string) => Promise<boolean> {
  const cache = new Map<string, Promise<boolean>>();
  return async (raw) => {
    if (/^(data|blob|about):/i.test(raw)) return true;
    let key: string;
    try {
      const u = new URL(raw);
      key = `${u.protocol}//${u.username}:${u.password}@${u.host}`;
    } catch {
      return false;
    }
    let hit = cache.get(key);
    if (!hit) {
      hit = checkUrl(raw, opts).then(
        () => true,
        () => false,
      );
      cache.set(key, hit);
    }
    return hit;
  };
}
