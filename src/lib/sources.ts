import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import dgram from "node:dgram";
import Papa from "papaparse";
import { db } from "@/db";
import { sources as sourcesTable } from "@/db/schema";
import { eq } from "drizzle-orm";
import { ingestRecords, ingestText } from "./pipeline";
import { parseText, type RawRecord } from "./scrub";
import { loadCursors, parseTables, pullBatch, saveCursors, startCursor, type TableCursors } from "./vicidial-source";
import { assertPortAllowed, assertUrlAllowed, redactConfig, resolveInbox, senderAllowed } from "./source-guard";

type Config = Record<string, unknown>;
type Stopper = () => void;

type Live = {
  name: string;
  kind: string;
  config: Config;
  startedAt: number;
  received: number;
  inserted: number;
  duplicates: number;
  errors: number;
  lastError: string | null;
  lastEventAt: number | null;
  stop: Stopper;
};

type Ctx = {
  name: string;
  config: Config;
  push: (rows: RawRecord[]) => Promise<void>;
  pushText: (text: string) => Promise<void>;
  fail: (e: unknown) => void;
};

const g = globalThis as typeof globalThis & { __cdrSources?: Map<string, Live>; __cdrBooted?: boolean };
const registry: Map<string, Live> = (g.__cdrSources ??= new Map());

export const SOURCE_KINDS: Record<string, { description: string; config: Record<string, string>; live: boolean }> = {
  folder: {
    description: "Watch an inbox folder; auto-ingest CSV/JSON/JSONL drops, then move to processed/",
    config: { path: "(folder under CDR_INBOX_ROOT, blank = root)", interval: "2 (seconds)" },
    live: true,
  },
  webhook: {
    description: "Push: POST /api/ingest/webhook with JSON/JSONL/CSV/text (always on)",
    config: {},
    live: false,
  },
  "websocket-server": {
    description:
      "Push over WebSocket. Next.js route handlers cannot upgrade sockets; use kind 'websocket' (outbound), tcp, or /api/ingest/webhook instead",
    config: {},
    live: false,
  },
  websocket: { description: "Tool connects OUT to ws(s):// and ingests every message", config: { url: "ws://host/feed" }, live: true },
  rest: { description: "Poll an HTTP(S) REST API on an interval (JSON/JSONL/CSV)", config: { url: "https://...", interval: "10", headers: "{}", token: "" }, live: true },
  webaddress: { description: "Alias of rest — poll any web address", config: { url: "https://...", interval: "10" }, live: true },
  sse: { description: "Subscribe to a Server-Sent Events stream URL", config: { url: "https://.../events", headers: "{}" }, live: true },
  vicidial: {
    description: "Read-only pull from the Vicidial MySQL database (vicidial_log / vicidial_closer_log), resumes where it left off",
    config: {
      host: "10.0.0.5", port: "3306", user: "cdr_reader", password: "(or set CDR_VICIDIAL_DB_PASSWORD)", database: "asterisk",
      tables: "outbound,inbound", interval: "30", start_from: "YYYY-MM-DD (default: last 24h)",
    },
    live: true,
  },
  dialer: { description: "Poll a dialer CDR URL (Vicidial/Asterisk HTTP); token + field tolerant", config: { url: "http://dialer/cdr", interval: "5", token: "..." }, live: true },
  dialer_url: { description: "Alias of dialer", config: { url: "http://dialer/cdr", interval: "5", token: "..." }, live: true },
  tcp: { description: "Listen on IP:port for raw records, one JSON/CSV per line", config: { port: "5060", host: "0.0.0.0" }, live: true },
  ip: { description: "Alias of tcp", config: { port: "5060", host: "0.0.0.0" }, live: true },
  udp: { description: "Listen on IP:port UDP (syslog-style or raw JSON/CSV lines)", config: { port: "514", host: "0.0.0.0" }, live: true },
  browser: { description: "Paste public/browser_source.js into a browser tab; pushes to /api/ingest/webhook", config: {}, live: false },
};

/* ---------------------------------------------------------------- helpers */

function num(v: unknown, d: number): number {
  const n = Number(v);
  return isFinite(n) && n > 0 ? n : d;
}

function parseSyslog(line: string): RawRecord | null {
  const i = line.indexOf("{");
  if (i >= 0) {
    try {
      const j = JSON.parse(line.slice(i));
      if (j && typeof j === "object") return j as RawRecord;
    } catch {
      /* fall through */
    }
  }
  const rec: RawRecord = {};
  const re = /([A-Za-z_][\w.\-]*)=("([^"]*)"|'([^']*)'|[^\s,;]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) rec[m[1]] = m[3] ?? m[4] ?? m[2];
  return Object.keys(rec).length ? rec : null;
}

/** Collect lines (JSON per line, or CSV with a header line) and ingest in small batches. */
function lineIngester(ctx: Ctx, syslog = false) {
  let header: string[] | null = null;
  let pending: RawRecord[] = [];
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    timer = null;
    const rows = pending;
    pending = [];
    if (rows.length) ctx.push(rows).catch(ctx.fail);
  };
  return {
    line(line: string) {
      const t = line.trim();
      if (!t) return;
      let rec: RawRecord | null = null;
      if (t[0] === "{") {
        try {
          rec = JSON.parse(t);
        } catch {
          rec = syslog ? parseSyslog(t) : null;
        }
      } else if (syslog && /[A-Za-z_]=/.test(t) && !/^[^=]*,[^=]*,/.test(t)) {
        rec = parseSyslog(t);
      } else {
        const cells = Papa.parse<string[]>(t, { header: false }).data[0] ?? [];
        if (!header) {
          header = cells.map((c) => String(c).trim());
          return;
        }
        rec = {};
        header.forEach((h, i) => ((rec as RawRecord)[h || `col${i}`] = cells[i]));
      }
      if (rec) {
        pending.push(rec);
        if (pending.length >= 200) flush();
        else if (!timer) timer = setTimeout(flush, 250);
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      flush();
    },
  };
}

async function fetchText(url: string, config: Config, accept?: string, signal?: AbortSignal) {
  await assertUrlAllowed(url);
  const headers: Record<string, string> = { ...(typeof config.headers === "object" && config.headers ? (config.headers as Record<string, string>) : {}) };
  if (accept) headers.Accept = accept;
  let u = url;
  if (config.token) {
    headers.Authorization ??= `Bearer ${config.token}`;
    headers["X-API-Key"] ??= String(config.token);
    if (config.token_param) {
      const x = new URL(url);
      x.searchParams.set(String(config.token_param), String(config.token));
      u = x.toString();
    }
  }
  return fetch(u, { headers, signal, redirect: "error" });
}

/* ---------------------------------------------------------------- runners */

const runners: Record<string, (ctx: Ctx) => Stopper> = {
  folder(ctx) {
    const dir = resolveInbox(ctx.config.path);
    const processed = path.join(dir, "processed");
    const failed = path.join(dir, "failed");
    fs.mkdirSync(processed, { recursive: true });
    fs.mkdirSync(failed, { recursive: true });
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        for (const f of fs.readdirSync(dir)) {
          const full = path.join(dir, f);
          if (!fs.statSync(full).isFile() || !/\.(csv|json|jsonl|ndjson|txt|tsv)$/i.test(f)) continue;
          try {
            await ctx.pushText(fs.readFileSync(full, "utf8"));
            fs.renameSync(full, path.join(processed, `${Date.now()}-${f}`));
          } catch (e) {
            ctx.fail(e);
            fs.renameSync(full, path.join(failed, `${Date.now()}-${f}`));
          }
        }
      } catch (e) {
        ctx.fail(e);
      }
      busy = false;
    };
    const h = setInterval(tick, num(ctx.config.interval, 2) * 1000);
    tick();
    return () => clearInterval(h);
  },

  rest(ctx) {
    const url = String(ctx.config.url ?? "");
    let stopped = false;
    let busy = false;
    const ac = new AbortController();
    const tick = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        const res = await fetchText(url, ctx.config, "application/json, text/csv, */*", AbortSignal.any([ac.signal, AbortSignal.timeout(20000)]));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await ctx.pushText(await res.text());
      } catch (e) {
        if (!stopped) ctx.fail(e);
      }
      busy = false;
    };
    const h = setInterval(tick, num(ctx.config.interval, 10) * 1000);
    tick();
    return () => {
      stopped = true;
      ac.abort();
      clearInterval(h);
    };
  },

  sse(ctx) {
    const url = String(ctx.config.url ?? "");
    let stopped = false;
    const ac = new AbortController();
    (async () => {
      while (!stopped) {
        try {
          const res = await fetchText(url, ctx.config, "text/event-stream", ac.signal);
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let idx: number;
            while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
              const data = block
                .split(/\r?\n/)
                .filter((l) => l.startsWith("data:"))
                .map((l) => l.slice(5).trim())
                .join("\n");
              if (data) await ctx.pushText(data).catch(ctx.fail);
            }
          }
        } catch (e) {
          if (!stopped) ctx.fail(e);
        }
        if (!stopped) await new Promise((r) => setTimeout(r, 5000));
      }
    })();
    return () => {
      stopped = true;
      ac.abort();
    };
  },

  websocket(ctx) {
    const url = String(ctx.config.url ?? "");
    let stopped = false;
    let ws: WebSocket | null = null;
    let retry: NodeJS.Timeout | null = null;
    const connect = async () => {
      try {
        await assertUrlAllowed(url, ["ws:", "wss:"]);
        if (stopped) return;
        ws = new WebSocket(url);
      } catch (e) {
        ctx.fail(e);
        if (!stopped) retry = setTimeout(connect, 15000);
        return;
      }
      ws.onmessage = (ev) => {
        const d = typeof ev.data === "string" ? ev.data : String(ev.data);
        ctx.pushText(d).catch(ctx.fail);
      };
      ws.onerror = () => ctx.fail(new Error("websocket error"));
      ws.onclose = () => {
        if (!stopped) retry = setTimeout(connect, 5000);
      };
    };
    void connect();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  },

  vicidial(ctx) {
    let stopped = false;
    let busy = false;
    const c = ctx.config;
    const tables = parseTables(c.tables);
    const batch = num(c.batch, 5000);
    let poolP: Promise<import("mysql2/promise").Pool> | null = null;
    const pool = () =>
      (poolP ??= import("mysql2/promise").then((m) =>
        m.createPool({
          host: String(c.host ?? ""),
          port: num(c.port, 3306),
          user: String(c.user ?? ""),
          password: String(c.password || process.env.CDR_VICIDIAL_DB_PASSWORD || ""),
          database: String(c.database ?? "asterisk"),
          dateStrings: true,
          connectionLimit: 2,
          connectTimeout: 10000,
        }),
      ));
    const tick = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        await assertUrlAllowed(`mysql://${c.host}:${num(c.port, 3306)}`, ["mysql:"]);
        const p = await pool();
        const query = async (q: string, params: unknown[]) => (await p.query(q, params))[0] as Record<string, unknown>[];
        const cursors: TableCursors = await loadCursors(ctx.name);
        for (const t of tables) {
          // drain in batches, saving the cursor after each one so a restart never re-reads or skips
          for (let i = 0; i < 20 && !stopped; i++) {
            const { records, next, full } = await pullBatch(query, t, cursors[t] ?? startCursor(c), batch);
            if (records.length) await ctx.push(records);
            cursors[t] = next;
            await saveCursors(ctx.name, cursors);
            if (!full) break;
          }
        }
      } catch (e) {
        if (!stopped) ctx.fail(e);
      }
      busy = false;
    };
    const h = setInterval(tick, num(c.interval, 30) * 1000);
    void tick();
    return () => {
      stopped = true;
      clearInterval(h);
      void poolP?.then((p) => p.end()).catch(() => {});
    };
  },

  tcp(ctx) {
    const port = num(ctx.config.port, 5060);
    const host = String(ctx.config.host ?? "0.0.0.0");
    const server = net.createServer((sock) => {
      if (!senderAllowed(sock.remoteAddress)) {
        sock.destroy();
        ctx.fail(new Error(`blocked ${sock.remoteAddress}`));
        return;
      }
      const li = lineIngester(ctx, true);
      let buf = "";
      sock.on("data", (d) => {
        buf += d.toString("utf8");
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        lines.forEach((l) => li.line(l));
      });
      sock.on("end", () => {
        if (buf) li.line(buf);
        li.close();
      });
      sock.on("error", ctx.fail);
    });
    server.on("error", ctx.fail);
    server.listen(port, host);
    return () => server.close();
  },

  udp(ctx) {
    const port = num(ctx.config.port, 514);
    const host = String(ctx.config.host ?? "0.0.0.0");
    const sock = dgram.createSocket("udp4");
    sock.on("message", (msg, rinfo) => {
      if (!senderAllowed(rinfo.address)) return;
      const li = lineIngester(ctx, true);
      msg.toString("utf8").split(/\r?\n/).forEach((l) => li.line(l));
      li.close();
    });
    sock.on("error", ctx.fail);
    sock.bind(port, host);
    return () => {
      try {
        sock.close();
      } catch {
        /* already closed */
      }
    };
  },
};
runners.webaddress = runners.rest;
runners.dialer = runners.rest;
runners.dialer_url = runners.rest;
runners.ip = runners.tcp;

/* ------------------------------------------------------------- management */

const URL_KINDS: Record<string, string[]> = {
  rest: ["http:", "https:"], webaddress: ["http:", "https:"], dialer: ["http:", "https:"], dialer_url: ["http:", "https:"],
  sse: ["http:", "https:"], websocket: ["ws:", "wss:"],
};

/** Reject unsafe source settings before anything starts or is saved. */
export async function validateSource(name: string, kind: string, config: Config) {
  if (!/^[\w.-]{1,64}$/.test(name)) throw new Error("source name: 1-64 letters, digits, dot, dash or underscore");
  if (URL_KINDS[kind]) await assertUrlAllowed(String(config.url ?? ""), URL_KINDS[kind]);
  if (kind === "folder") resolveInbox(config.path);
  if (kind === "vicidial") {
    if (!config.host || !config.user) throw new Error("vicidial source needs host and user");
    await assertUrlAllowed(`mysql://${config.host}:${num(config.port, 3306)}`, ["mysql:"]);
  }
  if (kind === "tcp" || kind === "ip") assertPortAllowed(num(config.port, 5060));
  if (kind === "udp") assertPortAllowed(num(config.port, 514));
}

export async function startSource(name: string, kind: string, config: Config = {}, persist = true) {
  const runner = runners[kind];
  if (!runner) {
    const info = SOURCE_KINDS[kind];
    throw new Error(
      info ? `Source kind '${kind}' is not a runnable source: ${info.description}` : `Unknown source kind '${kind}'`,
    );
  }
  await validateSource(name, kind, config);
  if (registry.has(name)) stopSourceLive(name);
  const live: Live = {
    name, kind, config, startedAt: Date.now(),
    received: 0, inserted: 0, duplicates: 0, errors: 0, lastError: null, lastEventAt: null,
    stop: () => {},
  };
  const record = (r: Awaited<ReturnType<typeof ingestRecords>>) => {
    live.received += r.stats.received;
    live.inserted += r.inserted;
    live.duplicates += r.duplicates_in_db + r.stats.duplicates_removed;
    live.lastEventAt = Date.now();
  };
  const ctx: Ctx = {
    name,
    config,
    push: async (rows) => record(await ingestRecords(rows, { source: name })),
    pushText: async (text) => record(await ingestText(text, { source: name })),
    fail: (e) => {
      live.errors++;
      live.lastError = e instanceof Error ? e.message : String(e);
    },
  };
  live.stop = runner(ctx);
  registry.set(name, live);
  if (persist) {
    await db
      .insert(sourcesTable)
      .values({ name, kind, config, desired: true })
      .onConflictDoUpdate({ target: sourcesTable.name, set: { kind, config, desired: true } });
  }
  return describe(live);
}

function stopSourceLive(name: string) {
  const s = registry.get(name);
  if (!s) return false;
  try {
    s.stop();
  } catch {
    /* ignore */
  }
  registry.delete(name);
  return true;
}

export async function stopSource(name: string) {
  const was = stopSourceLive(name);
  await db.update(sourcesTable).set({ desired: false }).where(eq(sourcesTable.name, name));
  return was;
}

function describe(s: Live) {
  return {
    name: s.name,
    kind: s.kind,
    running: true,
    config: redactConfig(s.config),
    started_at: new Date(s.startedAt).toISOString(),
    received: s.received,
    inserted: s.inserted,
    duplicates: s.duplicates,
    errors: s.errors,
    last_error: s.lastError,
    last_event_at: s.lastEventAt ? new Date(s.lastEventAt).toISOString() : null,
  };
}

export async function listSources() {
  const saved = await db.select().from(sourcesTable);
  const out = [...registry.values()].map(describe);
  for (const s of saved) {
    if (!registry.has(s.name)) {
      out.push({
        name: s.name, kind: s.kind, running: false, config: redactConfig(s.config),
        started_at: "", received: 0, inserted: 0, duplicates: 0, errors: 0, last_error: null, last_event_at: null,
      });
    }
  }
  return out;
}

/** Called once at server start: restore saved sources and start env-configured ones. */
export async function bootSources() {
  if (g.__cdrBooted) return;
  g.__cdrBooted = true;
  try {
    const saved = await db.select().from(sourcesTable);
    for (const s of saved) {
      if (s.desired) await startSource(s.name, s.kind, s.config, false).catch((e) => console.error(`[sources] could not start ${s.name}:`, e instanceof Error ? e.message : e));
    }
  } catch {
    /* table may not exist yet */
  }
  const env = process.env;
  const envSources: [string, string, Config][] = [];
  if (env.CDR_SOURCE_FOLDER) envSources.push(["env-folder", "folder", { path: env.CDR_SOURCE_FOLDER }]);
  if (env.CDR_SOURCE_REST_URL) envSources.push(["env-rest", "rest", { url: env.CDR_SOURCE_REST_URL }]);
  if (env.CDR_SOURCE_WS_URL) envSources.push(["env-ws", "websocket", { url: env.CDR_SOURCE_WS_URL }]);
  if (env.CDR_SOURCE_SSE_URL) envSources.push(["env-sse", "sse", { url: env.CDR_SOURCE_SSE_URL }]);
  if (env.CDR_SOURCE_TCP_PORT) envSources.push(["env-tcp", "tcp", { port: env.CDR_SOURCE_TCP_PORT }]);
  if (env.CDR_SOURCE_UDP_PORT) envSources.push(["env-udp", "udp", { port: env.CDR_SOURCE_UDP_PORT }]);
  if (env.CDR_SOURCE_DIALER_URL) envSources.push(["env-dialer", "dialer", { url: env.CDR_SOURCE_DIALER_URL, token: env.CDR_SOURCE_DIALER_TOKEN }]);
  for (const [n, k, c] of envSources) await startSource(n, k, c, false).catch((e) => console.error(`[sources] could not start ${n}:`, e instanceof Error ? e.message : e));
}

export { parseText };
