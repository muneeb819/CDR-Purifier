"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import Access from "./Access";
import Compliance from "./Compliance";
import Health from "./Health";
import Ingest from "./Ingest";
import Overview from "./Overview";
import Predict from "./Predict";
import Realtime from "./Realtime";
import Reports from "./Reports";
import Sources from "./Sources";

const TABS = [
  ["overview", "Overview", Overview, "viewer"],
  ["health", "Health", Health, "viewer"],
  ["realtime", "Real-time", Realtime, "viewer"],
  ["ingest", "Scrub & Ingest", Ingest, "operator"],
  ["sources", "Sources", Sources, "viewer"],
  ["predict", "Predict", Predict, "operator"],
  ["compliance", "Lists & DNC", Compliance, "operator"],
  ["reports", "Reports", Reports, "viewer"],
  ["access", "Access", Access, "admin"],
] as const;

const RANK: Record<string, number> = { viewer: 1, operator: 2, admin: 3 };

export default function App({ embedded = false }: { embedded?: boolean }) {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("overview");
  const [me, setMe] = useState<{ name: string; role: string } | null>(null);
  useEffect(() => {
    api("/auth/me").then(setMe).catch(() => {});
  }, []);
  const tabs = TABS.filter((t) => (RANK[me?.role ?? "viewer"] ?? 0) >= RANK[t[3]]);
  const Active = (tabs.find((t) => t[0] === tab) ?? tabs[0])[2];

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    window.location.assign(new URL("/login", window.location.origin).href);
  };

  return (
    <div className={embedded ? "" : "mx-auto max-w-7xl px-4 py-6"}>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={embedded ? "text-xl font-semibold text-white" : "text-2xl font-semibold text-white"}>{embedded ? "CDR analytics" : "CDR Purefier"}</h1>
          <p className="text-sm text-slate-400">
            Scrub · track real-time &amp; historical performance · report · predict answer / success / transfer before dialing
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <nav className="flex flex-wrap gap-1 rounded-lg bg-slate-900 p-1">
            {tabs.map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`rounded-md px-3 py-1.5 text-sm ${tab === id ? "bg-cyan-600 text-white" : "text-slate-300 hover:bg-slate-800"}`}
              >
                {label}
              </button>
            ))}
          </nav>
          {me && !embedded && (
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span title={me.role}>{me.name} · {me.role}</span>
              <button onClick={logout} className="rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:bg-slate-800">Sign out</button>
            </div>
          )}
        </div>
      </header>
      <Active />
    </div>
  );
}
