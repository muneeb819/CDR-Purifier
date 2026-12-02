"use client";

import type { ReactNode } from "react";

export function Card({ title, right, children }: { title?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">{title}</h2>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
      <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-semibold text-slate-100">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function Btn({
  children, onClick, disabled, kind = "primary", href,
}: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; kind?: "primary" | "ghost" | "danger"; href?: string;
}) {
  const cls = `inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${
    kind === "primary"
      ? "bg-cyan-600 text-white hover:bg-cyan-500"
      : kind === "danger"
        ? "bg-rose-700 text-white hover:bg-rose-600"
        : "border border-slate-700 text-slate-200 hover:bg-slate-800"
  }`;
  if (href) return <a className={cls} href={href}>{children}</a>;
  return <button className={cls} onClick={onClick} disabled={disabled}>{children}</button>;
}

export const inputCls =
  "rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none";

export type Col<T> = { key: string; label: string; render?: (row: T) => ReactNode; align?: "left" | "right" };

export function Table<T extends Record<string, unknown>>({
  cols, rows, empty = "No data", max,
}: { cols: Col<T>[]; rows: T[]; empty?: string; max?: string }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <div className={`overflow-auto ${max ?? "max-h-96"}`}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-slate-900 text-xs uppercase text-slate-500">
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={`px-2 py-1.5 font-medium ${c.align === "left" ? "text-left" : "text-right first:text-left"}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {rows.map((r, i) => (
            <tr key={i} className="hover:bg-slate-800/40">
              {cols.map((c) => (
                <td key={c.key} className={`whitespace-nowrap px-2 py-1 ${c.align === "left" ? "text-left" : "text-right first:text-left"} text-slate-200`}>
                  {c.render ? c.render(r) : String(r[c.key] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Pt = { label: string; calls: number; rate?: number | null; rate2?: number | null };

/** Bars = calls, lines = answer rate (cyan) and success rate (amber). */
export function Chart({ points }: { points: Pt[] }) {
  if (!points.length) return <p className="py-10 text-center text-sm text-slate-500">No data</p>;
  const W = 900, H = 220, P = { l: 40, r: 40, t: 10, b: 28 };
  const iw = W - P.l - P.r, ih = H - P.t - P.b;
  const max = Math.max(1, ...points.map((p) => p.calls));
  const bw = iw / points.length;
  const x = (i: number) => P.l + i * bw + bw / 2;
  const line = (k: "rate" | "rate2") =>
    points
      .map((p, i) => (p[k] == null ? null : `${x(i)},${P.t + ih - Number(p[k]) * ih}`))
      .filter(Boolean)
      .join(" ");
  const step = Math.ceil(points.length / 10);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
      {[0, 0.5, 1].map((t) => (
        <g key={t}>
          <line x1={P.l} x2={W - P.r} y1={P.t + ih - t * ih} y2={P.t + ih - t * ih} stroke="#1e293b" />
          <text x={W - P.r + 4} y={P.t + ih - t * ih + 3} fontSize="10" fill="#64748b">{Math.round(t * 100)}%</text>
          <text x={P.l - 4} y={P.t + ih - t * ih + 3} fontSize="10" fill="#64748b" textAnchor="end">{Math.round(t * max)}</text>
        </g>
      ))}
      {points.map((p, i) => (
        <g key={i}>
          <rect x={x(i) - Math.max(1, bw * 0.35)} width={Math.max(2, bw * 0.7)} y={P.t + ih - (p.calls / max) * ih} height={(p.calls / max) * ih} fill="#334155">
            <title>{`${p.label}: ${p.calls} calls`}</title>
          </rect>
          {i % step === 0 && (
            <text x={x(i)} y={H - 10} fontSize="9" fill="#64748b" textAnchor="middle">{p.label.slice(-11)}</text>
          )}
        </g>
      ))}
      <polyline fill="none" stroke="#22d3ee" strokeWidth="2" points={line("rate")} />
      <polyline fill="none" stroke="#fbbf24" strokeWidth="2" points={line("rate2")} />
    </svg>
  );
}

export function Err({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return <div className="rounded-md border border-rose-800 bg-rose-950/60 px-3 py-2 text-sm text-rose-200">{msg}</div>;
}
