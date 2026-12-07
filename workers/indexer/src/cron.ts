import type { Budget } from "./budget";
import { type ChainReader, type Config, indexStep, type StepResult } from "./indexer";
import {
  type Alert,
  checkCircles,
  MONITOR_BATCH,
  type MonitorReader,
  notify,
  READ_CHUNK,
  READ_COST,
} from "./monitor";
import type { ReminderReader } from "./push/reader";
import type { Vapid } from "./push/send";
import { PUSH_READS, reminderStep, STEP_DEFAULTS, type StepReport } from "./push/step";
import { type Db, isFull } from "./store";

/**
 * One cron run (every minute, ADR 0036/0041/0052), inside one subrequest budget (ADR 0058):
 * catch-up first, then the contract monitor, the alert webhook and reminders. Each step leaves
 * a reserve for the ones after it, so a long catch-up never starves monitoring or reminders,
 * and whatever doesn't fit carries on next minute. The whole run stays under
 * `SUBREQUEST_LIMIT` (45 of the free tier's 50).
 */

/** Ranges one run may index; the budget usually stops it first. */
export const CRON_CHUNKS = 50;
/** Kept for the monitor: a full batch of circles in Multicall3 reads. */
export const MONITOR_RESERVE = Math.ceil(MONITOR_BATCH / READ_CHUNK) * READ_COST;
/** Kept for the alert webhook post. */
export const NOTIFY_RESERVE = 1;
/** Kept for reminders when they are on: their reads plus a few pushes. */
export const PUSH_RESERVE = PUSH_READS + 8;

export interface CronDeps {
  db: Db;
  cfg: Config;
  chain: ChainReader;
  monitor: MonitorReader;
  budget: Budget;
  nowMs: number;
  /** Counted fetch for the webhook and pushes: `budget.wrap()`. */
  fetcher: typeof fetch;
  webhook?: string;
  push?: { reader: ReminderReader; vapid: Vapid };
}

export interface CronReport {
  subrequests: number;
  index: StepResult | null;
  alerts: number;
  reminders: StepReport | null;
}

export async function cronRun(d: CronDeps): Promise<CronReport> {
  const pushKeep = d.push ? PUSH_RESERVE : 0;
  const report: CronReport = { subrequests: 0, index: null, alerts: 0, reminders: null };
  try {
    report.index = await indexStep(d.db, d.chain, d.cfg, CRON_CHUNKS, {
      budget: d.budget,
      keep: MONITOR_RESERVE + NOTIFY_RESERVE + pushKeep,
    });
    // Monitoring after indexing, so newly created circles are checked too.
    const alerts: Alert[] = await checkCircles(d.db, d.monitor, d.nowMs, {
      budget: d.budget,
      keep: NOTIFY_RESERVE + pushKeep,
    });
    if (await isFull(d.db)) {
      alerts.push({
        address: "indexer",
        kind: "index-full",
        detail: "D1 reached its soft size limit; new events are read from the RPC (ADR 0047).",
        firstSeen: d.nowMs,
        lastSeen: d.nowMs,
        resolved: false,
      });
    }
    report.alerts = alerts.length;
    if (d.budget.has(NOTIFY_RESERVE, pushKeep)) await notify(d.webhook, alerts, d.fetcher);
  } finally {
    // Reminders run even when indexing hit an RPC error, and never break it (ADR 0052).
    if (d.push) {
      report.reminders = await reminderStep(
        d.db,
        d.push.reader,
        d.push.vapid,
        d.nowMs,
        { ...STEP_DEFAULTS, budget: d.budget },
        d.fetcher,
      ).catch(() => null);
    }
    report.subrequests = d.budget.used;
  }
  return report;
}
