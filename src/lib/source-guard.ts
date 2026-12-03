import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

/**
 * Guards for configurable sources, so a source cannot be used to reach internal
 * services (SSRF), read arbitrary server folders, or open arbitrary ports.
 *
 *   CDR_SOURCE_ALLOW_HOSTS  hosts/IPs/CIDRs outbound sources may reach, e.g. "10.0.0.5,dialer.example.com".
 *                           Hosts listed here may be private (a LAN Vicidial box). Public hosts are allowed
 *                           unless CDR_SOURCE_PUBLIC_HOSTS=false. Link-local / metadata is always blocked.
 *   CDR_INBOX_ROOT          the only folder tree the folder source may watch (default data/inbox)
 *   CDR_LISTEN_PORTS        ports tcp/udp sources may bind, e.g. "5060,5514,6000-6010". Empty = disabled.
 *   CDR_ALLOW_IPS           senders allowed on tcp/udp listeners. Empty = nobody.
 */

const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

function ipv4ToInt(ip: string) {
  return ip.split(".").reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
}

export function inCidr(ip: string, cidr: string): boolean {
  const [base, bitsS] = cidr.split("/");
  if (!net.isIPv4(ip) || !net.isIPv4(base)) return false;
  const bits = Number(bitsS ?? 32);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

const PRIVATE_V4 = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "100.64.0.0/10", "0.0.0.0/8"];
const ALWAYS_BLOCKED_V4 = ["169.254.0.0/16"]; // link-local incl. cloud metadata 169.254.169.254

function classify(ip: string): "blocked" | "private" | "public" {
  const v4 = ip.replace(/^::ffff:/i, "");
  if (net.isIPv4(v4)) {
    if (ALWAYS_BLOCKED_V4.some((c) => inCidr(v4, c))) return "blocked";
    if (PRIVATE_V4.some((c) => inCidr(v4, c))) return "private";
    return "public";
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("fe80:") || v6 === "fd00:ec2::254") return "blocked";
  if (v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd")) return "private";
  return "public";
}

function hostAllowListed(host: string, ips: string[]): boolean {
  const allow = list(process.env.CDR_SOURCE_ALLOW_HOSTS);
  const h = host.toLowerCase();
  return allow.some((a) => a === h || (a.includes("/") ? ips.some((ip) => inCidr(ip.replace(/^::ffff:/i, ""), a)) : ips.includes(a)));
}

/** Throws unless the URL may be fetched by a source. Re-checked on every request (DNS can change). */
export async function assertUrlAllowed(raw: string, protocols = ["http:", "https:"]) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("source url is not a valid URL");
  }
  if (!protocols.includes(u.protocol)) throw new Error(`source url must use ${protocols.join(" or ")}`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!ips.length) throw new Error(`cannot resolve ${host}`);
  const classes = ips.map(classify);
  if (classes.includes("blocked")) throw new Error(`source url ${host} points at a blocked address`);
  if (hostAllowListed(host, ips)) return;
  if (classes.includes("private")) {
    throw new Error(`source url ${host} is a private address; add it to CDR_SOURCE_ALLOW_HOSTS to permit it`);
  }
  if (process.env.CDR_SOURCE_PUBLIC_HOSTS === "false") {
    throw new Error(`source url ${host} is not in CDR_SOURCE_ALLOW_HOSTS`);
  }
}

export function inboxRoot(): string {
  return path.resolve(process.env.CDR_INBOX_ROOT ?? "data/inbox");
}

/** Resolve a folder-source path; it must stay inside the inbox root. */
export function resolveInbox(p: unknown): string {
  const root = inboxRoot();
  fs.mkdirSync(root, { recursive: true });
  const rel = String(p ?? "").trim();
  const target = path.resolve(root, rel || ".");
  fs.mkdirSync(target, { recursive: true });
  const real = fs.realpathSync(target);
  const realRoot = fs.realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
    throw new Error(`folder source must be inside ${realRoot}`);
  }
  return real;
}

export function assertPortAllowed(port: number) {
  const spec = list(process.env.CDR_LISTEN_PORTS);
  if (!spec.length) throw new Error("tcp/udp listeners are disabled; set CDR_LISTEN_PORTS to enable them");
  const ok = spec.some((s) => {
    const [a, b] = s.split("-").map(Number);
    return b ? port >= a && port <= b : port === a;
  });
  if (!ok) throw new Error(`port ${port} is not in CDR_LISTEN_PORTS (${spec.join(",")})`);
  if (!list(process.env.CDR_ALLOW_IPS).length) throw new Error("set CDR_ALLOW_IPS before opening a tcp/udp listener");
}

/** Sender IP allow-list for tcp/udp. Empty list = nobody. */
export function senderAllowed(ip: string | undefined): boolean {
  const allow = list(process.env.CDR_ALLOW_IPS);
  const addr = (ip ?? "").replace(/^::ffff:/i, "");
  return allow.some((e) => e === addr || (e.includes("/") && inCidr(addr, e)));
}

const SECRET_KEYS = /token|secret|password|authorization|api[-_]?key|headers/i;

/** Hide credentials before a source config is returned by the API. */
export function redactConfig(c: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(c)) out[k] = SECRET_KEYS.test(k) && v ? "••••••" : v;
  return out;
}
