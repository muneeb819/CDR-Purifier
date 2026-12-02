"use client";

import { useState } from "react";
import Health from "./Health";
import Ingest from "./Ingest";
import Overview from "./Overview";
import Predict from "./Predict";
import Realtime from "./Realtime";
import Reports from "./Reports";
import Sources from "./Sources";

const TABS = [
  ["overview", "Overview", Overview],
  ["health", "Health", Health],
  ["realtime", "Real-time", Realtime],
  ["ingest", "Scrub & Ingest", Ingest],
  ["sources", "Sources", Sources],
  ["predict", "Predict", Predict],
  ["reports", "Reports", Reports],
] as const;

export default function App() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("overview");
  const Active = TABS.find((t) => t[0] === tab)![2];
  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-white">CDR Tool</h1>
          <p className="text-sm text-slate-400">
            Scrub · track real-time &amp; historical performance · report · predict answer / success / transfer before API submission
          </p>
        </div>
        <div className="flex items-center gap-3">
        <a
          href="/cdr-tool.zip"
          download
          className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          title="Download the full project source as a zip"
        >
          ⬇ Download source (.zip)
        </a>
        <nav className="flex flex-wrap gap-1 rounded-lg bg-slate-900 p-1">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`rounded-md px-3 py-1.5 text-sm ${tab === id ? "bg-cyan-600 text-white" : "text-slate-300 hover:bg-slate-800"}`}
            >
              {label}
            </button>
          ))}
        </nav>
        </div>
      </header>
      <Active />
    </div>
  );
}
