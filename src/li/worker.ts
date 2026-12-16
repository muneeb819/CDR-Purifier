/**
 * Spec §10.4 / §16: persistent PostgreSQL work queue (FOR UPDATE SKIP LOCKED), worker pool with a concurrency
 * limit, exponential backoff, dead-letter, pause/resume/cancel, and restart recovery. All job state lives in
 * PostgreSQL, so a worker or server restart never loses history.
 */
import { hostname } from "node:os";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, jobs, taskAttempts, tasks } from "@/db/schema-li";
import { processTask, RetryLater } from "./orchestrator";
import { notify } from "./notify";

const WORKER = `${hostname()}:${process.pid}`;
const CONCURRENCY = Math.max(1, Number(process.env.MMA_WORKER_CONCURRENCY ?? 4));
const STALE_MIN = Number(process.env.MMA_TASK_STALE_MINUTES ?? 5);

type State = { running: number; started: boolean; stopping: boolean; processed: number; failed: number; since: number; lastTick: number };
const g = globalThis as typeof globalThis & { __mmaWorker?: State };
const state: State = (g.__mmaWorker ??= { running: 0, started: false, stopping: false, processed: 0, failed: 0, since: Date.now(), lastTick: 0 });

export function workerStatus() {
  return { worker: WORKER, concurrency: CONCURRENCY, running: state.running, started: state.started, processed: state.processed, failed: state.failed, upSince: new Date(state.since).toISOString(), lastTick: state.lastTick ? new Date(state.lastTick).toISOString() : null };
}

type TaskRow = typeof tasks.$inferSelect;

async function claim(n: number): Promise<TaskRow[]> {
  const r = await db.execute(sql`
    update processing_tasks t set status = 'running', locked_by = ${WORKER}, locked_at = now(), attempts = t.attempts + 1
    where t.id in (
      select t2.id from processing_tasks t2 join processing_jobs j on j.id = t2.job_id
      where t2.status = 'queued' and t2.run_after <= now() and j.status in ('QUEUED', 'PROCESSING')
      order by t2.priority, t2.id limit ${n} for update of t2 skip locked)
    returning t.id, t.job_id, t.lead_id, t.org_id, t.attempts, t.max_attempts, t.priority`);
  return (r.rows as Record<string, unknown>[]).map((x) => ({
    id: Number(x.id), jobId: String(x.job_id), leadId: String(x.lead_id), orgId: String(x.org_id), attempts: Number(x.attempts),
    maxAttempts: Number(x.max_attempts), priority: Number(x.priority),
  })) as TaskRow[];
}

const COUNTER: Record<string, string> = { BLOCKED: "blocked", REVIEW_REQUIRED: "review", ELIGIBLE_UNDER_POLICY: "eligible", CONDITIONALLY_ELIGIBLE: "eligible" };

async function runOne(t: TaskRow) {
  const [att] = await db.insert(taskAttempts).values({ taskId: t.id, attempt: t.attempts, worker: WORKER }).returning({ id: taskAttempts.id });
  try {
    await db.execute(sql`update processing_jobs set status = 'PROCESSING', started_at = coalesce(started_at, now()) where id = ${t.jobId} and status = 'QUEUED'`);
    const { outcome } = await processTask(t, WORKER);
    const col = COUNTER[outcome];
    await db.transaction(async (tx) => {
      const upd = await tx.execute(sql`update processing_tasks set status = 'done', outcome = ${outcome}, finished_at = now(), locked_by = null, last_error = null where id = ${t.id} and status = 'running'`);
      if ((upd.rowCount ?? 0) > 0 && outcome !== "already_processed") {
        await tx.execute(sql`update processing_jobs set completed = completed + 1 ${col ? sql.raw(`, ${col} = ${col} + 1`) : sql``} where id = ${t.jobId}`);
      }
    });
    await db.update(taskAttempts).set({ finishedAt: new Date(), ok: true }).where(eq(taskAttempts.id, att.id));
    state.processed++;
  } catch (e) {
    const msg = (e as Error).message?.slice(0, 500) ?? String(e);
    await db.update(taskAttempts).set({ finishedAt: new Date(), ok: false, error: msg }).where(eq(taskAttempts.id, att.id));
    const retryable = e instanceof RetryLater || /timeout|ECONN|unavailable|rate limit/i.test(msg);
    if (retryable && t.attempts < t.maxAttempts) {
      const delay = Math.min(10 * 60_000, 2000 * 2 ** (t.attempts - 1)) * (0.75 + Math.random() * 0.5);
      await db.execute(sql`update processing_tasks set status = 'queued', run_after = now() + (${Math.round(delay)} || ' milliseconds')::interval, locked_by = null, last_error = ${msg} where id = ${t.id}`);
    } else {
      // dead-letter: kept for inspection and manual retry
      await db.execute(sql`update processing_tasks set status = 'dead', finished_at = now(), locked_by = null, last_error = ${msg} where id = ${t.id}`);
      await db.execute(sql`update processing_jobs set failed = failed + 1 where id = ${t.jobId}`);
      await db.execute(sql`update leads set decision = case when decision = 'PENDING' then 'REVIEW_REQUIRED' else decision end, decision_reason = ${"Processing failed: " + msg.slice(0, 200)}, status = 'PROCESSED' where id = ${t.leadId}`);
      state.failed++;
    }
  }
}

/** Mark jobs whose queue has drained as COMPLETED / PARTIALLY_COMPLETED and send notifications. */
export async function finalizeJobs() {
  const r = await db.execute(sql`
    update processing_jobs j set
      status = case when exists (select 1 from processing_tasks t where t.job_id = j.id and t.status = 'dead') then 'PARTIALLY_COMPLETED' else 'COMPLETED' end,
      completed_at = now()
    where j.status = 'PROCESSING' and not exists (select 1 from processing_tasks t where t.job_id = j.id and t.status in ('queued', 'running'))
    returning j.id, j.org_id, j.status, j.name, j.total, j.completed, j.failed, j.blocked, j.review, j.eligible`);
  for (const j of r.rows as Record<string, unknown>[]) {
    await db.insert(auditEvents).values({ orgId: String(j.org_id), actor: `worker:${WORKER}`, actorKind: "system", eventType: "job.completed", entityType: "job", entityId: String(j.id), after: j });
    void notify(String(j.org_id), "job.completed", j);
  }
}

/** Restart recovery: tasks left 'running' by a dead worker go back to the queue. */
export async function recover() {
  const r = await db.execute(sql`
    update processing_tasks set status = 'queued', locked_by = null, last_error = coalesce(last_error, '') || ' [recovered after worker stop]'
    where status = 'running' and locked_at < now() - (${STALE_MIN} || ' minutes')::interval returning job_id, org_id`);
  const byJob = new Map<string, { org: string; n: number }>();
  for (const x of r.rows as { job_id: string; org_id: string }[]) byJob.set(x.job_id, { org: x.org_id, n: (byJob.get(x.job_id)?.n ?? 0) + 1 });
  for (const [job, { org, n }] of byJob) {
    await db.insert(auditEvents).values({ orgId: org, actor: `worker:${WORKER}`, actorKind: "system", eventType: "job.recovered", entityType: "job", entityId: job, after: { requeued: n } });
  }
  return r.rowCount ?? 0;
}

async function tick() {
  state.lastTick = Date.now();
  const free = CONCURRENCY - state.running;
  if (free <= 0 || state.stopping) return;
  let claimed: TaskRow[] = [];
  try {
    claimed = await claim(free);
  } catch (e) {
    console.error("[worker] claim failed", (e as Error).message);
    return;
  }
  for (const t of claimed) {
    state.running++;
    void runOne(t).finally(() => {
      state.running--;
      if (!state.stopping) setImmediate(() => void tick());
    });
  }
}

export function startWorkers() {
  if (state.started || process.env.MMA_WORKERS === "0") return;
  state.started = true;
  console.log(`[worker] ${WORKER} starting with concurrency ${CONCURRENCY}`);
  void recover().then((n) => n && console.log(`[worker] recovered ${n} interrupted task(s)`)).catch(() => {});
  setInterval(() => void tick(), 1000).unref();
  setInterval(() => void finalizeJobs().catch((e) => console.error("[worker] finalize", e.message)), 3000).unref();
  setInterval(() => void recover().catch(() => {}), 60_000).unref();
  const stop = () => {
    state.stopping = true; // graceful: stop claiming; in-flight tasks finish or are recovered on next start
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

/** Process queued work synchronously until drained (tests / CLI). */
export async function drain(maxRounds = 200) {
  for (let i = 0; i < maxRounds; i++) {
    const batch = await claim(CONCURRENCY);
    if (!batch.length) break;
    await Promise.all(batch.map(runOne));
  }
  await finalizeJobs();
}

export async function setJobState(jobId: string, action: "pause" | "resume" | "cancel" | "retry") {
  if (action === "pause") await db.execute(sql`update processing_jobs set status = 'PAUSED' where id = ${jobId} and status in ('QUEUED', 'PROCESSING')`);
  if (action === "resume") await db.execute(sql`update processing_jobs set status = 'PROCESSING' where id = ${jobId} and status = 'PAUSED'`);
  if (action === "cancel") {
    await db.execute(sql`update processing_jobs set status = 'CANCELLED', completed_at = now() where id = ${jobId} and status not in ('COMPLETED', 'CANCELLED')`);
    await db.execute(sql`update processing_tasks set status = 'cancelled', finished_at = now() where job_id = ${jobId} and status = 'queued'`);
  }
  if (action === "retry") {
    const r = await db.execute(sql`update processing_tasks set status = 'queued', attempts = 0, run_after = now(), last_error = null where job_id = ${jobId} and status in ('dead', 'failed') returning id`);
    const n = r.rowCount ?? 0;
    if (n) await db.execute(sql`update processing_jobs set status = 'PROCESSING', failed = greatest(0, failed - ${n}), completed_at = null where id = ${jobId}`);
    return n;
  }
  const [j] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  return j;
}
