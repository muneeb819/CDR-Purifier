"use client";

import { useEffect, useMemo, useState, type ComponentType } from "react";
import { Icon } from "./icons";
import { ErrorBox, MeCtx, Skeleton, ToastHost, useHashRoute, v1, type Me } from "./kit";
import CdrAnalytics from "./pages/CdrAnalytics";
import Compliance from "./pages/Compliance";
import Enrichment from "./pages/Enrichment";
import Exports from "./pages/Exports";
import Imports from "./pages/Imports";
import Jobs from "./pages/Jobs";
import Leads from "./pages/Leads";
import Overview from "./pages/Overview";
import Profiles from "./pages/Profiles";
import Providers from "./pages/Providers";
import Quality from "./pages/Quality";
import Reports from "./pages/Reports";
import { Audit, Integrations, Organization, Users } from "./pages/Admin";
import { Consent, Suppression } from "./pages/Lists";

export type PageProps = { segs: string[] };

type NavItem = { key: string; label: string; icon: string; perm: string | null; page: ComponentType<PageProps> };
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Operate",
    items: [
      { key: "overview", label: "Overview", icon: "overview", perm: "reports.view", page: Overview },
      { key: "leads", label: "Leads", icon: "leads", perm: "leads.read", page: Leads },
      { key: "imports", label: "Upload & scrub", icon: "upload", perm: "leads.read", page: Imports },
      { key: "jobs", label: "Processing jobs", icon: "jobs", perm: "leads.read", page: Jobs },
    ],
  },
  {
    group: "Intelligence",
    items: [
      { key: "quality", label: "Lead quality", icon: "quality", perm: "leads.read", page: Quality },
      { key: "compliance", label: "Compliance review", icon: "shield", perm: "compliance.view", page: Compliance },
      { key: "enrichment", label: "Phone intelligence", icon: "enrich", perm: "leads.read", page: Enrichment },
    ],
  },
  {
    group: "Compliance data",
    items: [
      { key: "suppression", label: "Suppression", icon: "ban", perm: "compliance.view", page: Suppression },
      { key: "consent", label: "Consent", icon: "consent", perm: "compliance.view", page: Consent },
    ],
  },
  {
    group: "Configure",
    items: [
      { key: "profiles", label: "Processing profiles", icon: "profile", perm: "leads.read", page: Profiles },
      { key: "providers", label: "Providers & lists", icon: "server", perm: "compliance.view", page: Providers },
      { key: "integrations", label: "Integrations & API", icon: "plug", perm: "integrations.manage", page: Integrations },
    ],
  },
  {
    group: "Govern",
    items: [
      { key: "exports", label: "Exports", icon: "export", perm: "leads.read", page: Exports },
      { key: "reports", label: "Reports", icon: "report", perm: "reports.view", page: Reports },
      { key: "audit", label: "Audit trail", icon: "audit", perm: "audit.view", page: Audit },
      { key: "users", label: "Users & roles", icon: "users", perm: "users.manage", page: Users },
      { key: "organization", label: "Organization", icon: "org", perm: null, page: Organization },
    ],
  },
  {
    group: "Contact center",
    items: [{ key: "cdr", label: "CDR analytics", icon: "phone", perm: null, page: CdrAnalytics }],
  },
];

export default function Shell() {
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [segs, nav] = useHashRoute();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    v1<Me>("/me")
      .then((m) => {
        if (window.localStorage.getItem("mma_org") !== m.org.id) window.localStorage.setItem("mma_org", m.org.id);
        setMe(m);
      })
      .catch((e) => {
        // a stale org selection (membership removed) falls back to the default organization
        if (window.localStorage.getItem("mma_org")) {
          window.localStorage.removeItem("mma_org");
          window.location.reload();
          return;
        }
        setErr((e as Error).message);
      });
  }, []);

  const items = useMemo(() => NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || me?.permissions.includes(i.perm)) })).filter((g) => g.items.length), [me]);
  const flat = items.flatMap((g) => g.items);
  const active = flat.find((i) => i.key === segs[0]) ?? flat[0];


  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    window.localStorage.removeItem("mma_org");
    window.location.assign(new URL("/login", window.location.origin).href);
  };
  const switchOrg = (id: string) => {
    window.localStorage.setItem("mma_org", id);
    window.location.hash = "#/overview";
    window.location.reload();
  };

  if (err) return <div className="mx-auto max-w-lg p-10"><ErrorBox msg={err} /></div>;
  if (!me) return <div className="mx-auto max-w-6xl space-y-4 p-10"><Skeleton h={60} /><Skeleton h={300} /></div>;
  const Page = active?.page;

  return (
    <MeCtx.Provider value={me}>
      <ToastHost>
        <div className="min-h-screen bg-[radial-gradient(1200px_600px_at_80%_-10%,rgba(99,102,241,0.10),transparent),radial-gradient(900px_500px_at_-10%_110%,rgba(34,211,238,0.06),transparent)]">
          {/* mobile top bar */}
          <div className="sticky top-0 z-40 flex items-center justify-between border-b border-white/[0.06] bg-slate-950/90 px-4 py-3 backdrop-blur lg:hidden">
            <button onClick={() => setOpen(!open)} className="text-slate-300"><Icon name="menu" className="h-5 w-5" /></button>
            <span className="text-sm font-semibold text-white">MMA Lead Intelligence</span>
            <span className="w-5" />
          </div>
          <div className="flex">
            <aside className={`${open ? "fixed inset-0 z-30 block" : "hidden"} w-64 shrink-0 border-r border-white/[0.06] bg-slate-950/95 lg:sticky lg:top-0 lg:block lg:h-screen`}>
              <div className="flex h-full flex-col overflow-y-auto">
                <div className="flex items-center gap-2.5 px-5 py-5">
                  <div className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-400 text-white shadow-lg shadow-indigo-900/40">
                    <Icon name="activity" className="h-5 w-5" />
                  </div>
                  <div className="leading-tight">
                    <div className="text-sm font-semibold text-white">MMA Lead Intelligence</div>
                    <div className="text-[11px] text-slate-500">Quality · Compliance · Enrichment</div>
                  </div>
                </div>
                <div className="px-3 pb-3">
                  {me.orgs.length > 1 || me.superAdmin ? (
                    <select value={me.org.id} onChange={(e) => switchOrg(e.target.value)} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-slate-200">
                      {me.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  ) : (
                    <div className="rounded-lg border border-white/[0.06] bg-slate-900/60 px-3 py-2 text-xs text-slate-300">{me.org.name}</div>
                  )}
                </div>
                <nav className="flex-1 space-y-4 px-3 pb-4">
                  {items.map((g) => (
                    <div key={g.group}>
                      <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-600">{g.group}</div>
                      {g.items.map((i) => {
                        const on = i.key === active?.key;
                        return (
                          <button key={i.key} onClick={() => { setOpen(false); nav(i.key); window.scrollTo({ top: 0 }); }}
                            className={`group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition ${on ? "bg-gradient-to-r from-indigo-500/20 to-transparent text-white ring-1 ring-inset ring-indigo-400/20" : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"}`}>
                            <Icon name={i.icon} className={`h-4 w-4 ${on ? "text-indigo-300" : "text-slate-500 group-hover:text-slate-300"}`} />
                            {i.label}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </nav>
                <div className="border-t border-white/[0.06] p-3">
                  <div className="flex items-center gap-2.5 rounded-lg px-2 py-2">
                    <div className="grid h-8 w-8 place-items-center rounded-full bg-slate-800 text-xs font-semibold uppercase text-slate-200">{me.actor.replace(/^.*:/, "").slice(0, 2)}</div>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div className="truncate text-xs text-slate-200" title={me.actor}>{me.actor.replace(/^user:/, "")}</div>
                      <div className="text-[11px] text-slate-500">{me.roleLabel}</div>
                    </div>
                    <button onClick={logout} title="Sign out" className="rounded-md p-1.5 text-slate-500 hover:bg-white/5 hover:text-slate-200"><Icon name="logout" /></button>
                  </div>
                </div>
              </div>
            </aside>
            <main className="min-w-0 flex-1 px-4 py-6 lg:px-8">
              <div className="mx-auto max-w-[1400px]">{Page ? <Page segs={segs.slice(1)} /> : null}</div>
            </main>
          </div>
        </div>
      </ToastHost>
    </MeCtx.Provider>
  );
}
