/*
 * CDR Tool — browser-tab source.
 * Paste into a browser console / userscript on the page that shows your CDRs.
 * Set ENDPOINT and API_KEY (create an "ingest" key under Access; add this page origin to CDR_CORS_ORIGINS), then call
 *   cdrPush([{ date: "...", duration: 12, dst: "2125551212" }, ...])
 * or start scraping a table with cdrScrapeTable("table#cdrs").
 */
(function () {
  const ENDPOINT = "http://localhost:3000/api/ingest/webhook";
  const API_KEY = "";

  async function cdrPush(records) {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, API_KEY ? { "X-API-Key": API_KEY } : {}),
      body: JSON.stringify({ source: "browser", records: Array.isArray(records) ? records : [records] }),
    });
    const out = await res.json();
    console.log("[cdr-tool]", out);
    return out;
  }

  function cdrScrapeTable(selector, everyMs) {
    const run = () => {
      const t = document.querySelector(selector);
      if (!t) return console.warn("[cdr-tool] table not found", selector);
      const heads = [...t.querySelectorAll("thead th, tr:first-child th")].map((h) => h.textContent.trim());
      const rows = [...t.querySelectorAll("tbody tr")].map((tr) => {
        const o = {};
        [...tr.children].forEach((td, i) => (o[heads[i] || "col" + i] = td.textContent.trim()));
        return o;
      });
      if (rows.length) cdrPush(rows);
    };
    run();
    return everyMs ? setInterval(run, everyMs) : null;
  }

  window.cdrPush = cdrPush;
  window.cdrScrapeTable = cdrScrapeTable;
  console.log("[cdr-tool] ready: cdrPush(records) / cdrScrapeTable(selector, everyMs)");
})();
