"use client";

// The dashboard authenticates with an HttpOnly session cookie; nothing secret lives in the browser.
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const res = await fetch("/api" + path, { ...init, headers, cache: "no-store", credentials: "same-origin" });
  if (res.status === 401 && typeof window !== "undefined") {
    window.location.assign(new URL("/login?next=" + encodeURIComponent(window.location.pathname), window.location.origin).href);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data as T;
}
export const pct = (v: unknown, d = 1) =>
  v === null || v === undefined || v === "" ? "—" : `${(Number(v) * 100).toFixed(d)}%`;

export const num = (v: unknown, d = 0) =>
  v === null || v === undefined || v === "" || Number.isNaN(Number(v))
    ? "—"
    : Number(v).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 });

export const money = (v: unknown) =>
  v === null || v === undefined ? "—" : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });

export const secs = (v: unknown) => {
  if (v === null || v === undefined) return "—";
  const s = Math.round(Number(v));
  if (s < 120) return `${s}s`;
  if (s < 7200) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
