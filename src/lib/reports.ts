import fs from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { statsAll, type Filters } from "./stats";

export const REPORT_DIR = path.resolve(process.env.CDR_REPORT_DIR ?? "data/reports");

type Row = Record<string, unknown>;
const pct = (v: unknown) => (v === null || v === undefined ? "—" : `${(Number(v) * 100).toFixed(2)}%`);
const f2 = (v: unknown) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const esc = (s: unknown) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const SUMMARY_ORDER: [string, string, "n" | "p"][] = [
  ["total_calls", "Total calls", "n"],
  ["answered_rate", "Answered rate (ASR)", "p"],
  ["call_success_rate", "Call-success rate", "p"],
  ["transfer_rate", "Transfer rate", "p"],
  ["unique_src_numbers", "Unique src numbers", "n"],
  ["unique_dst_numbers", "Unique dst numbers", "n"],
  ["dst_valid_rate", "Dst-valid rate", "p"],
  ["total_duration", "Total duration (s)", "n"],
  ["avg_duration", "Avg duration (s)", "n"],
  ["total_billed_duration", "Total billed duration (s)", "n"],
  ["acd", "ACD answered (s)", "n"],
  ["total_cost", "Total cost", "n"],
  ["avg_cost", "Avg cost / call", "n"],
  ["cost_per_minute", "Cost / minute", "n"],
  ["duration_p50", "Duration p50", "n"],
  ["duration_p90", "Duration p90", "n"],
  ["duration_p95", "Duration p95", "n"],
  ["duration_p99", "Duration p99", "n"],
  ["max_duration", "Duration max", "n"],
  ["cost_p50", "Cost p50", "n"],
  ["cost_p90", "Cost p90", "n"],
  ["cost_p95", "Cost p95", "n"],
  ["cost_p99", "Cost p99", "n"],
  ["max_cost", "Cost max", "n"],
  ["first_day", "First day", "n"],
  ["last_day", "Last day", "n"],
  ["span_hours", "Span (hours)", "n"],
  ["calls_per_sec", "Calls / sec", "n"],
  ["calls_per_min", "Calls / min", "n"],
];

const BCOLS: [string, string, "n" | "p" | "s"][] = [
  ["key", "Key", "s"],
  ["calls", "Calls", "n"],
  ["answer_rate", "Answer", "p"],
  ["success_rate", "Success", "p"],
  ["transfer_rate", "Transfer", "p"],
  ["avg_duration", "Avg dur", "n"],
  ["total_duration", "Total dur", "n"],
  ["total_cost", "Cost", "n"],
];

function cell(v: unknown, t: "n" | "p" | "s") {
  return t === "p" ? pct(v) : t === "n" ? f2(v) : String(v ?? "(none)");
}

export async function buildReportData(filters: Filters) {
  const all = await statsAll(filters);
  return { generated_at: new Date().toISOString(), filters, ...all };
}

type Data = Awaited<ReturnType<typeof buildReportData>>;

function toHtml(d: Data): string {
  const s = d.summary as Row;
  const sumRows = SUMMARY_ORDER.map(([k, l, t]) => {
    const v = s[k];
    return `<tr><td>${l}</td><td>${t === "p" ? pct(v) : typeof v === "number" || typeof v === "string" ? f2(v) : "—"}</td></tr>`;
  }).join("");
  const sections = Object.entries(d.breakdowns as Record<string, Row[]>)
    .filter(([, rows]) => rows.length)
    .map(([dim, rows]) => {
      const head = BCOLS.map(([, l]) => `<th>${l}</th>`).join("");
      const body = rows
        .slice(0, 25)
        .map((r) => `<tr>${BCOLS.map(([k, , t]) => `<td>${esc(cell(r[k], t))}</td>`).join("")}</tr>`)
        .join("");
      return `<h2>By ${dim}</h2><table><tr>${head}</tr>${body}</table>`;
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>CDR report</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;margin:.5rem 0 1.5rem}td,th{border:1px solid #ddd;padding:4px 10px;text-align:right}td:first-child,th:first-child{text-align:left}th{background:#f3f4f6}</style></head>
<body><h1>CDR performance report</h1><p>Generated ${esc(d.generated_at)} · filters: <code>${esc(JSON.stringify(d.filters))}</code></p>
<h2>Summary</h2><table>${sumRows}</table>${sections}</body></html>`;
}

function toMd(d: Data): string {
  const s = d.summary as Row;
  let out = `# CDR performance report\n\nGenerated ${d.generated_at}  \nFilters: \`${JSON.stringify(d.filters)}\`\n\n## Summary\n\n| Metric | Value |\n|---|---|\n`;
  for (const [k, l, t] of SUMMARY_ORDER) {
    const v = s[k];
    out += `| ${l} | ${t === "p" ? pct(v) : typeof v === "number" || typeof v === "string" ? f2(v) : "—"} |\n`;
  }
  for (const [dim, rows] of Object.entries(d.breakdowns as Record<string, Row[]>)) {
    if (!rows.length) continue;
    out += `\n## By ${dim}\n\n| ${BCOLS.map((c) => c[1]).join(" | ")} |\n|${BCOLS.map(() => "---").join("|")}|\n`;
    for (const r of rows.slice(0, 25)) out += `| ${BCOLS.map(([k, , t]) => cell(r[k], t)).join(" | ")} |\n`;
  }
  return out;
}

function toCsv(d: Data): string {
  const rows: Row[] = [];
  const s = d.summary as Row;
  for (const [k] of SUMMARY_ORDER) rows.push({ section: "summary", dimension: "", key: k, calls: "", value: s[k] ?? "" });
  for (const [dim, list] of Object.entries(d.breakdowns as Record<string, Row[]>)) {
    for (const r of list) {
      rows.push({
        section: "breakdown", dimension: dim, key: r.key ?? "", calls: r.calls, value: "",
        answer_rate: r.answer_rate, success_rate: r.success_rate, transfer_rate: r.transfer_rate,
        avg_duration: r.avg_duration, total_duration: r.total_duration, total_cost: r.total_cost,
      });
    }
  }
  return Papa.unparse(rows);
}

export async function runReport(fmts: string[], filters: Filters) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const d = await buildReportData(filters);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const files: { file: string; fmt: string; bytes: number }[] = [];
  for (const fmt of fmts) {
    let content: string;
    let ext: string;
    switch (fmt) {
      case "json": content = JSON.stringify(d, null, 2); ext = "json"; break;
      case "csv": content = toCsv(d); ext = "csv"; break;
      case "html": content = toHtml(d); ext = "html"; break;
      case "md": case "markdown": content = toMd(d); ext = "md"; break;
      default: continue;
    }
    const file = `cdr-report-${stamp}.${ext}`;
    fs.writeFileSync(path.join(REPORT_DIR, file), content);
    files.push({ file, fmt: ext, bytes: Buffer.byteLength(content) });
  }
  return files;
}

export function listReports() {
  if (!fs.existsSync(REPORT_DIR)) return [];
  return fs
    .readdirSync(REPORT_DIR)
    .filter((f) => /^cdr-report-.*\.(json|csv|html|md)$/.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(REPORT_DIR, f));
      return { file: f, bytes: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function readReport(file: string) {
  if (!/^cdr-report-[\w\-]+\.(json|csv|html|md)$/.test(file)) return null;
  const p = path.join(REPORT_DIR, file);
  if (!fs.existsSync(p)) return null;
  const ext = file.split(".").pop()!;
  const type = { json: "application/json", csv: "text/csv", html: "text/html", md: "text/markdown" }[ext]!;
  return { body: fs.readFileSync(p), type };
}
