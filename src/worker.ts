// Worker entry point (dist/worker.js in the image). Registers schedules and processes jobs.
import { Worker } from "bullmq";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { JOB_NAMES, SCHEDULES, configuredSources, runJob, startupJobs, type JobData, type JobName } from "@/server/jobs/handlers";
import { queue, redis } from "@/server/jobs/queue";
import { rawStoreFromEnv } from "@/server/ingest/raw-store";
import { reprocessNoPredicted } from "@/server/ingest/adspyglass/ingest";
import { seedReference } from "@/server/seed/reference";
import { evaluateAlerts } from "@/server/domain/alerts/rules";
import { revshareCosts } from "@/server/services/costs";
import { REFORECAST_DAYS, closeRenewedDeals, forecastDeals } from "@/server/services/deals";
import { readBackfill } from "@/server/jobs/backfill";
import { generateHypotheses } from "@/server/services/hypotheses";
import { matchZonesToPlacements } from "@/server/services/inventory";

const cfg = config();
const raw = rawStoreFromEnv();
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

await seedReference(db);
// Catch-up: every start (each deploy) re-applies the rules that otherwise wait for the night —
// fix-deal forecast (92 days), revshare cost from the current source shares (62 days) and the
// alert evaluation, so a rule change or a migration never leaves stale numbers until 04:45.
try {
  const today = new Date().toISOString().slice(0, 10);
  const daysAgo = (n: number) => new Date(Date.now() - (n - 1) * 86_400_000).toISOString().slice(0, 10);
  const renewed = await closeRenewedDeals(db, today); // last month's copies of renewed deals
  const deals = await forecastDeals(db, daysAgo(REFORECAST_DAYS), today);
  const costs = await revshareCosts(db, daysAgo(62), today);
  const alerts = await evaluateAlerts({ db, asOf: today, configuredSources: await configuredSources(db, cfg) });
  const zones = await matchZonesToPlacements(db); // zone names → places (ADR 0010)
  const hyp = await generateHypotheses(db, today); // proposals from the rules and the alerts (ADR 0013)
  log("startup catch-up", { renewed, deals, costs, alerts: alerts.active, zones, hypotheses: hyp });
} catch (e) { log("startup catch-up failed", { error: (e as Error).message }); }
// One-off (ADR 0028): days ingested after ADOK dropped predicted_income get their formats, devices, hours and platforms from the stored responses.
try {
  const fixed = await reprocessNoPredicted(db, raw, new Date().toISOString().slice(0, 10));
  if (fixed != null) log("cuts respread without predicted_income", { rows: fixed });
} catch (e) { log("respread without predicted_income failed", { error: (e as Error).message }); }
for (const s of SCHEDULES) {
  await queue(s.queue).upsertJobScheduler(s.name, { pattern: s.pattern, tz: "UTC" }, { name: s.name, data: {} });
}
log("schedules registered", { schedules: SCHEDULES.map((s) => `${s.name} ${s.pattern}`) });
// After downtime (ADR 0031) the schedules alone leave holes: a tick that fell into it is not run later. So the start
// itself queues the site totals through today, the catch-up of the days that are missing or were never read on their
// last night (within the request budget), and the account copy back to its first missed day — in that order.
try {
  const jobs = await startupJobs({ db, cfg, raw }, (what, e) => log(what, { error: e.message }));
  for (const j of jobs) await queue("asg").add(j.name, j.data);
  if (jobs.length) log("startup jobs queued", { jobs: jobs.map((j) => (j.data.from ? `${j.name} ${j.data.from}…${j.data.to}` : j.name)) });
  const catchUp = jobs.some((j) => j.name === "asg:backfill") ? await readBackfill(db) : null;
  if (catchUp) log("catch-up backfill queued", { mode: catchUp.mode, stage: catchUp.stage ?? null, origin: catchUp.origin ?? null, days: [...catchUp.pending].sort() });
} catch (e) { log("startup jobs failed", { error: (e as Error).message }); }

const handle = async (job: { id?: string; name: string; data: JobData }) => {
  if (!JOB_NAMES.includes(job.name as JobName)) throw new Error(`unknown job ${job.name}`);
  const res = await runJob(job.name as JobName, { db, cfg, raw }, job.data);
  log("job done", { jobId: job.id, job: job.name, ...res });
  return res;
};

const workers = [
  new Worker("asg", handle, { connection: redis(), concurrency: 1 }),
  new Worker("main", handle, { connection: redis(), concurrency: 2 }),
];
for (const w of workers) w.on("failed", (job, err) => log("job failed", { jobId: job?.id, job: job?.name, error: err.message }));

const stop = async () => {
  log("shutting down");
  await Promise.all(workers.map((w) => w.close()));
  await db.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
log("worker started");
