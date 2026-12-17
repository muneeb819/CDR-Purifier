"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

/* ------------------------------------------------------------ API client */

export class ApiErr extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

export function orgHeader(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const o = window.localStorage.getItem("mma_org");
  return o ? { "x-org-id": o } : {};
}

export async function v1<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  Object.entries(orgHeader()).forEach(([k, v]) => headers.set(k, v));
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch("/api/v1" + path, { ...init, body, headers, cache: "no-store", credentials: "same-origin" });
  if (res.status === 401 && typeof window !== "undefined") {
    window.location.assign(new URL("/login?next=" + encodeURIComponent(window.location.pathname + window.location.hash), window.location.origin).href);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiErr(data?.error?.message ?? data?.error ?? `HTTP ${res.status}`, res.status, data?.error?.code);
  return data as T;
}

export function useApi<T = any>(path: string | null, deps: unknown[] = [], pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const depKey = JSON.stringify(deps);
  const load = useCallback(async () => {
    if (!path) return;
    const my = ++seq.current;
    setLoading(true);
    try {
      const d = await v1<T>(path);
      if (my === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (my === seq.current) setError((e as Error).message);
    } finally {
      if (my === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, depKey]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    if (!pollMs) return;
    const h = setInterval(() => void load(), pollMs);
    return () => clearInterval(h);
  }, [load, pollMs]);
  return { data, error, loading, reload: load, setData };
}

/* ------------------------------------------------------------ session context */

export type Me = {
  actor: string; role: string; roleLabel: string; permissions: string[]; superAdmin: boolean; encryptionConfigured: boolean;
  org: { id: string; name: string }; orgs: { id: string; name: string; role: string }[];
};
export const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx);
export function useCan() {
  const me = useMe();
  return (p: string) => !!me?.permissions.includes(p);
}

/* ------------------------------------------------------------ toasts */

type Toast = { id: number; kind: "ok" | "err" | "info"; text: string };
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastHost({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, kind, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === "err" ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-96 max-w-[92vw] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} className={`pointer-events-auto rounded-lg border px-4 py-3 text-sm shadow-2xl backdrop-blur ${t.kind === "ok" ? "border-emerald-700/60 bg-emerald-950/90 text-emerald-100" : t.kind === "err" ? "border-rose-700/60 bg-rose-950/90 text-rose-100" : "border-sky-700/60 bg-slate-900/95 text-slate-100"}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Run an action with toast feedback. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string | ((r: T) => string)): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast("ok", typeof ok === "function" ? ok(r) : ok);
      return r;
    } catch (e) {
      toast("err", (e as Error).message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { run, busy };
}

/* ------------------------------------------------------------ formatting */

export const n = (v: unknown, d = 0) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
export const pctf = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");
export const dt = (v: unknown) => (v ? new Date(String(v)).toLocaleString(undefined, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
export const day = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "2-digit" }) : "—");
export const ago = (v: unknown) => {
  if (!v) return "—";
  const s = (Date.now() - new Date(String(v)).getTime()) / 1000;
  if (s < 60) return `${Math.max(0, Math.floor(s))}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
export const dur = (sec: unknown) => {
  if (sec === null || sec === undefined) return "—";
  const s = Math.round(Number(sec));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
export const fmtPhone = (e: unknown) => {
  const s = String(e ?? "");
  const m = s.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : s || "—";
};
export const label = (s: unknown) => String(s ?? "").replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/* ------------------------------------------------------------ colour system */

export const DECISION_STYLE: Record<string, { label: string; cls: string; hex: string }> = {
  ELIGIBLE_UNDER_POLICY: { label: "Eligible", cls: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30", hex: "#10b981" },
  CONDITIONALLY_ELIGIBLE: { label: "Conditional", cls: "bg-teal-500/15 text-teal-300 ring-teal-500/30", hex: "#2dd4bf" },
  REVIEW_REQUIRED: { label: "Review", cls: "bg-amber-500/15 text-amber-300 ring-amber-500/30", hex: "#f59e0b" },
  BLOCKED: { label: "Blocked", cls: "bg-rose-500/15 text-rose-300 ring-rose-500/30", hex: "#f43f5e" },
  PENDING: { label: "Pending", cls: "bg-sky-500/15 text-sky-300 ring-sky-500/30", hex: "#38bdf8" },
  NOT_EVALUATED: { label: "Not evaluated", cls: "bg-slate-500/15 text-slate-300 ring-slate-500/30", hex: "#64748b" },
};
export const STATUS_STYLE: Record<string, string> = {
  PASS: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  FAIL: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  WARNING: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  UNKNOWN: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
  NOT_CHECKED: "bg-slate-500/15 text-slate-300 ring-slate-500/30",
  ERROR: "bg-orange-500/15 text-orange-300 ring-orange-500/30",
  EXPIRED: "bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-500/30",
  MANUAL_REVIEW_REQUIRED: "bg-amber-500/15 text-amber-200 ring-amber-500/30",
};
export const QUALITY_STYLE: Record<string, { cls: string; hex: string }> = {
  EXCELLENT: { cls: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30", hex: "#10b981" },
  GOOD: { cls: "bg-lime-500/15 text-lime-300 ring-lime-500/30", hex: "#84cc16" },
  FAIR: { cls: "bg-amber-500/15 text-amber-300 ring-amber-500/30", hex: "#f59e0b" },
  POOR: { cls: "bg-orange-500/15 text-orange-300 ring-orange-500/30", hex: "#f97316" },
  INVALID: { cls: "bg-rose-500/15 text-rose-300 ring-rose-500/30", hex: "#f43f5e" },
  INSUFFICIENT_DATA: { cls: "bg-violet-500/15 text-violet-300 ring-violet-500/30", hex: "#8b5cf6" },
  NOT_ASSESSED: { cls: "bg-slate-500/15 text-slate-300 ring-slate-500/30", hex: "#475569" },
};
export const JOB_STYLE: Record<string, string> = {
  CREATED: "bg-slate-500/15 text-slate-300 ring-slate-500/30", VALIDATING: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
  QUEUED: "bg-sky-500/15 text-sky-300 ring-sky-500/30", PROCESSING: "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30",
  PAUSED: "bg-amber-500/15 text-amber-300 ring-amber-500/30", COMPLETED: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  PARTIALLY_COMPLETED: "bg-teal-500/15 text-teal-300 ring-teal-500/30", FAILED: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  CANCELLED: "bg-slate-500/15 text-slate-400 ring-slate-500/30",
};

export function Pill({ cls, children, title }: { cls?: string; children: ReactNode; title?: string }) {
  return <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${cls ?? "bg-slate-500/15 text-slate-300 ring-slate-500/30"}`}>{children}</span>;
}
export const DecisionPill = ({ d }: { d: string | null | undefined }) => {
  const s = DECISION_STYLE[d ?? "NOT_EVALUATED"] ?? DECISION_STYLE.NOT_EVALUATED;
  return <Pill cls={s.cls} title={d ?? ""}><span className="h-1.5 w-1.5 rounded-full" style={{ background: s.hex }} />{s.label}</Pill>;
};
export const StatusPill = ({ s }: { s: string }) => <Pill cls={STATUS_STYLE[s]}>{label(s)}</Pill>;
export const QualityPill = ({ q, score }: { q: string | null | undefined; score?: number | null }) =>
  q ? <Pill cls={QUALITY_STYLE[q]?.cls}>{label(q)}{score != null ? ` · ${score}` : ""}</Pill> : <span className="text-slate-600">—</span>;
export const JobPill = ({ s }: { s: string }) => <Pill cls={JOB_STYLE[s]}>{s === "PROCESSING" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-300" />}{label(s)}</Pill>;
export const TestBadge = () => <Pill cls="bg-fuchsia-600/20 text-fuchsia-200 ring-fuchsia-500/40">TEST DATA</Pill>;

/* ------------------------------------------------------------ layout primitives */

export function PageHead({ title, sub, icon, actions }: { title: string; sub?: ReactNode; icon?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-center gap-3">
        {icon && <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-indigo-500/30 to-cyan-500/20 text-cyan-200 ring-1 ring-white/10">{icon}</div>}
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-white">{title}</h1>
          {sub && <p className="text-sm text-slate-400">{sub}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({ title, sub, right, children, className = "", pad = true }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`rounded-2xl border border-white/[0.06] bg-gradient-to-b from-slate-900/80 to-slate-900/40 shadow-[0_1px_0_0_rgba(255,255,255,0.03)_inset] ${className}`}>
      {(title || right) && (
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.05] px-4 py-3">
          <div>
            {title && <h2 className="text-sm font-semibold text-slate-100">{title}</h2>}
            {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
          </div>
          {right}
        </div>
      )}
      <div className={pad ? "p-4" : ""}>{children}</div>
    </section>
  );
}

const ACCENTS: Record<string, string> = {
  indigo: "from-indigo-500/25 text-indigo-200", emerald: "from-emerald-500/25 text-emerald-200", rose: "from-rose-500/25 text-rose-200",
  amber: "from-amber-500/25 text-amber-200", sky: "from-sky-500/25 text-sky-200", violet: "from-violet-500/25 text-violet-200",
  slate: "from-slate-500/25 text-slate-200", teal: "from-teal-500/25 text-teal-200", cyan: "from-cyan-500/25 text-cyan-200",
};
export function Kpi({ label: l, value, sub, icon, accent = "indigo", onClick }: { label: string; value: ReactNode; sub?: ReactNode; icon?: ReactNode; accent?: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className={`group relative overflow-hidden rounded-2xl border border-white/[0.06] bg-slate-900/60 p-4 text-left transition ${onClick ? "hover:border-white/15 hover:bg-slate-900" : "cursor-default"}`}>
      <div className={`pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full bg-gradient-to-br ${ACCENTS[accent]?.split(" ")[0]} to-transparent blur-xl`} />
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">{l}</span>
        {icon && <span className={`${ACCENTS[accent]?.split(" ")[1]} opacity-80`}>{icon}</span>}
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-white">{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
    </button>
  );
}

export function Btn({ children, onClick, kind = "primary", disabled, size = "md", type = "button", title, href }: { children: ReactNode; onClick?: () => void; kind?: "primary" | "ghost" | "danger" | "subtle" | "success"; disabled?: boolean; size?: "sm" | "md"; type?: "button" | "submit"; title?: string; href?: string }) {
  const k = {
    primary: "bg-gradient-to-b from-indigo-500 to-indigo-600 text-white shadow-lg shadow-indigo-900/30 hover:from-indigo-400 hover:to-indigo-500",
    success: "bg-gradient-to-b from-emerald-500 to-emerald-600 text-white hover:from-emerald-400",
    danger: "bg-gradient-to-b from-rose-500 to-rose-600 text-white hover:from-rose-400",
    ghost: "border border-white/10 bg-white/[0.02] text-slate-200 hover:bg-white/[0.06]",
    subtle: "text-slate-300 hover:bg-white/[0.06]",
  }[kind];
  const s = size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-sm";
  const cls = `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${k} ${s}`;
  if (href) return <a className={cls} href={href} title={title}>{children}</a>;
  return <button type={type} title={title} className={cls} onClick={onClick} disabled={disabled}>{children}</button>;
}

export const inputCls = "w-full rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-400/70 focus:outline-none focus:ring-2 focus:ring-indigo-500/20";

export function Field({ label: l, hint, children, className = "" }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-slate-400">{l}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

export function Select({ value, onChange, options, className = "", placeholder }: { value: string; onChange: (v: string) => void; options: (string | { value: string; label: string })[]; className?: string; placeholder?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} ${className}`}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (typeof o === "string" ? <option key={o} value={o}>{label(o)}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
    </select>
  );
}

export function Toggle({ checked, onChange, label: l, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`inline-flex items-center gap-2 text-sm text-slate-300 ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <button type="button" disabled={disabled} onClick={() => onChange(!checked)} className={`relative h-5 w-9 shrink-0 rounded-full transition ${checked ? "bg-indigo-500" : "bg-slate-700"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${checked ? "left-[18px]" : "left-0.5"}`} />
      </button>
      {l}
    </label>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: ReactNode; count?: number }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1 border-b border-white/[0.06]">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className={`-mb-px border-b-2 px-3 py-2 text-sm transition ${value === t.id ? "border-indigo-400 text-white" : "border-transparent text-slate-400 hover:text-slate-200"}`}>
          {t.label}
          {t.count !== undefined && <span className="ml-1.5 rounded-full bg-white/5 px-1.5 text-[10px] text-slate-400">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-[8vh] backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`w-full ${wide ? "max-w-4xl" : "max-w-lg"} rounded-2xl border border-white/10 bg-slate-900 shadow-2xl`}>
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
          <h3 className="text-base font-semibold text-white">{title}</h3>
          <button onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Close">✕</button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto p-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-white/[0.06] px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Empty({ title, sub, icon, action }: { title: string; sub?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white/[0.03] text-slate-500 ring-1 ring-white/5">{icon ?? "∅"}</div>
      <div className="text-sm font-medium text-slate-300">{title}</div>
      {sub && <div className="max-w-md text-xs text-slate-500">{sub}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorBox({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return <div className="mb-3 rounded-lg border border-rose-800/60 bg-rose-950/40 px-3 py-2 text-sm text-rose-200">{msg}</div>;
}

export function Skeleton({ h = 120 }: { h?: number }) {
  return <div className="animate-pulse rounded-xl bg-white/[0.03]" style={{ height: h }} />;
}

/* ------------------------------------------------------------ table */

export type Col<T> = { key: string; label: ReactNode; render?: (r: T) => ReactNode; align?: "right" | "left" | "center"; sort?: string; className?: string };

export function DataTable<T extends Record<string, any>>({
  cols, rows, empty = "No records", onRow, selectable, selected, onSelect, sort, onSort, rowKey = "id", dense,
}: {
  cols: Col<T>[]; rows: T[]; empty?: ReactNode; onRow?: (r: T) => void; selectable?: boolean; selected?: Set<string>;
  onSelect?: (s: Set<string>) => void; sort?: { key: string; dir: "asc" | "desc" }; onSort?: (key: string) => void; rowKey?: string; dense?: boolean;
}) {
  if (!rows.length) return typeof empty === "string" ? <Empty title={empty} /> : <>{empty}</>;
  const allSel = selectable && rows.every((r) => selected?.has(String(r[rowKey])));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-white/[0.06] text-left text-[11px] uppercase tracking-wider text-slate-500">
            {selectable && (
              <th className="w-8 px-3 py-2.5">
                <input type="checkbox" checked={!!allSel} onChange={() => {
                  const s = new Set(selected);
                  rows.forEach((r) => (allSel ? s.delete(String(r[rowKey])) : s.add(String(r[rowKey]))));
                  onSelect?.(s);
                }} className="accent-indigo-500" />
              </th>
            )}
            {cols.map((c) => (
              <th key={c.key} className={`whitespace-nowrap px-3 py-2.5 font-medium ${c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : ""}`}>
                {c.sort && onSort ? (
                  <button onClick={() => onSort(c.sort!)} className="inline-flex items-center gap-1 hover:text-slate-300">
                    {c.label}
                    <span className="text-[9px]">{sort?.key === c.sort ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
                  </button>
                ) : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.04]">
          {rows.map((r, i) => {
            const id = String(r[rowKey] ?? i);
            return (
              <tr key={id} onClick={onRow ? () => onRow(r) : undefined} className={`${onRow ? "cursor-pointer" : ""} transition hover:bg-white/[0.025] ${selected?.has(id) ? "bg-indigo-500/[0.06]" : ""}`}>
                {selectable && (
                  <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={!!selected?.has(id)} onChange={() => {
                      const s = new Set(selected);
                      if (s.has(id)) s.delete(id);
                      else s.add(id);
                      onSelect?.(s);
                    }} className="accent-indigo-500" />
                  </td>
                )}
                {cols.map((c) => (
                  <td key={c.key} className={`whitespace-nowrap px-3 ${dense ? "py-1.5" : "py-2.5"} text-slate-200 ${c.align === "right" ? "text-right tabular-nums" : c.align === "center" ? "text-center" : ""} ${c.className ?? ""}`}>
                    {c.render ? c.render(r) : r[c.key] == null || r[c.key] === "" ? <span className="text-slate-600">—</span> : String(r[c.key])}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (offset: number) => void }) {
  const pageNo = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="flex items-center justify-between border-t border-white/[0.05] px-4 py-3 text-xs text-slate-400">
      <span>{total ? `${n(offset + 1)}–${n(Math.min(offset + limit, total))} of ${n(total)}` : "0 results"}</span>
      <div className="flex items-center gap-1">
        <Btn kind="ghost" size="sm" disabled={offset === 0} onClick={() => onChange(0)}>«</Btn>
        <Btn kind="ghost" size="sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>‹ Prev</Btn>
        <span className="px-2">Page {pageNo} / {pages}</span>
        <Btn kind="ghost" size="sm" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Next ›</Btn>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ charts (SVG, no dependencies) */

export function Donut({ data, size = 180, thickness = 22, center }: { data: { label: string; value: number; color: string }[]; size?: number; thickness?: number; center?: ReactNode }) {
  const total = data.reduce((a, d) => a + d.value, 0);
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let acc = 0;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth={thickness} />
        {total > 0 && data.filter((d) => d.value > 0).map((d) => {
          const len = (d.value / total) * c;
          const el = (
            <circle key={d.label} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={d.color} strokeWidth={thickness} strokeDasharray={`${Math.max(0, len - 2)} ${c}`} strokeDashoffset={-acc} strokeLinecap="butt">
              <title>{`${d.label}: ${d.value.toLocaleString()} (${((d.value / total) * 100).toFixed(1)}%)`}</title>
            </circle>
          );
          acc += len;
          return el;
        })}
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center"><div style={{ maxWidth: size - thickness * 2 - 16 }} className="leading-tight">{center}</div></div>
    </div>
  );
}

export function Legend({ items }: { items: { label: string; value?: ReactNode; color: string }[] }) {
  return (
    <ul className="space-y-1.5 text-sm">
      {items.map((i) => (
        <li key={i.label} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-2 text-slate-300"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />{i.label}</span>
          {i.value !== undefined && <span className="tabular-nums text-slate-400">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

export function HBars({ rows, color = "#6366f1", max }: { rows: { label: ReactNode; value: number; color?: string; sub?: ReactNode }[]; color?: string; max?: number }) {
  const m = max ?? Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <Empty title="No data yet" />;
  return (
    <div className="space-y-2.5">
      {rows.map((r, i) => (
        <div key={i}>
          <div className="mb-1 flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-slate-300">{r.label}</span>
            <span className="tabular-nums text-slate-400">{r.value.toLocaleString()}{r.sub ? <span className="ml-1 text-slate-600">{r.sub}</span> : null}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-white/[0.04]">
            <div className="h-full rounded-full transition-all" style={{ width: `${(r.value / m) * 100}%`, background: r.color ?? color }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Stacked columns by category over time. */
export function StackedBars({ labels, series, height = 200 }: { labels: string[]; series: { key: string; label: string; color: string; values: number[] }[]; height?: number }) {
  const W = 760, H = height, P = { l: 36, r: 8, t: 8, b: 24 };
  const iw = W - P.l - P.r, ih = H - P.t - P.b;
  const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const max = Math.max(1, ...totals);
  const bw = iw / Math.max(1, labels.length);
  const step = Math.ceil(labels.length / 10);
  if (!labels.length) return <Empty title="No decisions in this period" />;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
      {[0, 0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}>
          <line x1={P.l} x2={W - P.r} y1={P.t + ih - t * ih} y2={P.t + ih - t * ih} stroke="rgba(255,255,255,0.05)" />
          <text x={P.l - 6} y={P.t + ih - t * ih + 3} fontSize="9" fill="#64748b" textAnchor="end">{Math.round(t * max).toLocaleString()}</text>
        </g>
      ))}
      {labels.map((lb, i) => {
        let y = P.t + ih;
        return (
          <g key={lb}>
            {series.map((s) => {
              const v = s.values[i] ?? 0;
              const h = (v / max) * ih;
              y -= h;
              const w = Math.min(bw * 0.64, 56);
              return v ? <rect key={s.key} x={P.l + i * bw + (bw - w) / 2} y={y} width={w} height={h} rx={2} fill={s.color}><title>{`${lb} · ${s.label}: ${v.toLocaleString()}`}</title></rect> : null;
            })}
            {i % step === 0 && <text x={P.l + i * bw + bw / 2} y={H - 8} fontSize="9" fill="#64748b" textAnchor="middle">{lb}</text>}
          </g>
        );
      })}
    </svg>
  );
}

export function Area({ points, height = 120, color = "#22d3ee" }: { points: { label: string; value: number }[]; height?: number; color?: string }) {
  const W = 600, H = height, P = 4;
  if (points.length < 2) return <Empty title="Not enough data yet" sub="Throughput appears once jobs process records." />;
  const max = Math.max(1, ...points.map((p) => p.value));
  const x = (i: number) => P + (i / (points.length - 1)) * (W - 2 * P);
  const y = (v: number) => H - P - (v / max) * (H - 2 * P - 14);
  const line = points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ");
  const id = `g${color.replace("#", "")}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity="0.35" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <polygon points={`${x(0)},${H - P} ${line} ${x(points.length - 1)},${H - P}`} fill={`url(#${id})`} />
      <polyline points={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
      {points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.value)} r="2.5" fill={color}><title>{`${p.label}: ${p.value.toLocaleString()}`}</title></circle>)}
      <text x={W - P} y={12} fontSize="10" fill="#64748b" textAnchor="end">peak {max.toLocaleString()}</text>
    </svg>
  );
}

export function Gauge({ value, size = 120, color }: { value: number; size?: number; color?: string }) {
  const r = size / 2 - 10, c = Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  const col = color ?? (v >= 85 ? "#10b981" : v >= 70 ? "#84cc16" : v >= 50 ? "#f59e0b" : "#f43f5e");
  return (
    <svg width={size} height={size / 2 + 14} viewBox={`0 0 ${size} ${size / 2 + 14}`}>
      <path d={`M10 ${size / 2} A ${r} ${r} 0 0 1 ${size - 10} ${size / 2}`} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="10" strokeLinecap="round" />
      <path d={`M10 ${size / 2} A ${r} ${r} 0 0 1 ${size - 10} ${size / 2}`} fill="none" stroke={col} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} />
      <text x={size / 2} y={size / 2 + 2} textAnchor="middle" fontSize="22" fontWeight="600" fill="white">{Math.round(v)}</text>
      <text x={size / 2} y={size / 2 + 14} textAnchor="middle" fontSize="9" fill="#64748b">/ 100</text>
    </svg>
  );
}

export function Progress({ value, total, segments }: { value?: number; total: number; segments?: { value: number; color: string; label: string }[] }) {
  const segs = segments ?? [{ value: value ?? 0, color: "#6366f1", label: "done" }];
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/[0.05]">
      {segs.map((s) => <div key={s.label} title={`${s.label}: ${s.value.toLocaleString()}`} style={{ width: `${total ? (s.value / total) * 100 : 0}%`, background: s.color }} className="h-full transition-all" />)}
    </div>
  );
}

export function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,max-content)_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-slate-500">{k}</dt>
          <dd className="min-w-0 break-words text-slate-200">{v ?? <span className="text-slate-600">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Json({ v }: { v: unknown }) {
  return <pre className="max-h-72 overflow-auto rounded-lg bg-black/40 p-3 text-[11px] leading-relaxed text-slate-300">{JSON.stringify(v, null, 2)}</pre>;
}

/* ------------------------------------------------------------ routing */

export function useHashRoute(): [string[], (path: string) => void] {
  const parse = () => (typeof window === "undefined" ? [] : window.location.hash.replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean));
  const [segs, setSegs] = useState<string[]>([]);
  useEffect(() => {
    const on = () => setSegs(parse());
    on();
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [segs, (p: string) => (window.location.hash = p.startsWith("#") ? p : `#/${p.replace(/^\//, "")}`)];
}
export const go = (p: string) => (window.location.hash = `#/${p.replace(/^\//, "")}`);
/** Milliseconds since a timestamp (kept outside components so render stays pure for the linter). */
export const ageMs = (v: unknown) => (v ? Date.now() - new Date(String(v)).getTime() : Infinity);
export const hashQuery = () => new URLSearchParams(typeof window === "undefined" ? "" : window.location.hash.split("?")[1] ?? "");
/** Download a protected file through fetch (keeps the org header) and save it in the browser. */
export async function download(path: string, fallbackName: string) {
  const res = await fetch("/api/v1" + path, { headers: orgHeader(), credentials: "same-origin" });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new ApiErr(d?.error?.message ?? `HTTP ${res.status}`, res.status, d?.error?.code);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
