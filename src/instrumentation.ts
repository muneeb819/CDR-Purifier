export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootstrapAdmin } = await import("./lib/auth");
    await bootstrapAdmin().catch((e) => console.error("[auth] bootstrap failed:", e));
    const m = await import("./lib/sources");
    void m.bootSources();
    const { db } = await import("./db");
    const { sql } = await import("drizzle-orm");
    const purge = () => db.execute(sql`delete from sessions where expires_at < now()`).catch(() => {});
    void purge();
    setInterval(purge, 3600_000).unref();
    // MMA Lead Intelligence background workers (persistent PostgreSQL queue)
    const { startWorkers } = await import("./li/worker");
    startWorkers();
  }
}
