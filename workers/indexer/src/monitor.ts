import { type Budget, isBudgetExhausted } from "./budget";
import type { Db } from "./store";

/**
 * Contract monitoring (Phase 3, ADR 0041). Every cron run checks a batch of circles, round
 * robin, for the one invariant that must never break: the vault holds at least its cash
 * (total assets minus loans out), in the circle's asset: AVAX balance, or the USDT token
 * balance for USDT circles (ADR 0046). Refused payouts waiting in `withdrawable` only add to the
 * balance, so `balance < cash` always means money is missing. Problems are stored as alerts,
 * served by the API, and optionally posted to a webhook.
 *
 * Reads are batched with Multicall3 (ADR 0058): `READ_CHUNK` circles per read, at most
 * `READ_COST` subrequests each, so 200 circles cost 4. A circle whose own calls fail is reported
 * (`unreadable`); a read that fails as a whole (RPC down) is skipped and tried next run.
 */

export interface Solvency {
  balance: bigint;
  totalAssets: bigint;
  loansOutstanding: bigint;
}

export interface MonitorReader {
  /**
   * Reads up to `READ_CHUNK` circles in at most `READ_COST` subrequests. One entry per circle,
   * in order: its numbers, or why its calls failed. Throws when the read failed as a whole.
   */
  solvencyMany(circles: string[]): Promise<Array<Solvency | { error: string }>>;
}

export interface Alert {
  address: string;
  kind: string;
  detail: string;
  firstSeen: number;
  lastSeen: number;
  resolved: boolean;
}

const CURSOR = "monitor_cursor";
/** Circles looked at per run. */
export const MONITOR_BATCH = 200;
/** Circles per Multicall3 read. */
export const READ_CHUNK = 100;
/** Subrequests one read may cost: the AVAX round plus the USDT token round. */
export const READ_COST = 2;

export interface CheckOptions {
  batch?: number;
  /** The run's subrequest budget (ADR 0058); none = unlimited (tests, scripts). */
  budget?: Budget;
  /** Subrequests to leave for the steps after monitoring. */
  keep?: number;
}

/** Checks the next batch of circles; returns new or still-open alerts found in this run. */
export async function checkCircles(
  db: Db,
  reader: MonitorReader,
  nowMs: number,
  opts: CheckOptions = {},
): Promise<Alert[]> {
  const batch = opts.batch ?? MONITOR_BATCH;
  const { results: circles } = await db
    .prepare("SELECT address FROM circles ORDER BY address")
    .all<{ address: string }>();
  if (circles.length === 0) return [];
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(CURSOR).first<{
    value: string;
  }>();
  const start = row ? Number(row.value) % circles.length : 0;
  const picked = Array.from(
    { length: Math.min(batch, circles.length) },
    (_, i) => circles[(start + i) % circles.length]!.address,
  );

  const found: Alert[] = [];
  let done = 0;
  for (let i = 0; i < picked.length; i += READ_CHUNK) {
    // Out of budget: the cursor stops here and the next run carries on from this circle.
    if (opts.budget && !opts.budget.has(READ_COST, opts.keep ?? 0)) break;
    const chunk = picked.slice(i, i + READ_CHUNK);
    let read: Array<Solvency | { error: string }>;
    try {
      read = await reader.solvencyMany(chunk);
    } catch (e) {
      if (isBudgetExhausted(e)) break;
      // An RPC hiccup isn't a contract problem; these circles come round again next time.
      done += chunk.length;
      continue;
    }
    done += chunk.length;
    for (let j = 0; j < chunk.length; j += 1) {
      const address = chunk[j]!;
      const s = read[j];
      let problem: { kind: string; detail: string } | null = null;
      if (!s || "error" in s) {
        problem = { kind: "unreadable", detail: s ? s.error : "no result" };
      } else {
        const cash = s.totalAssets - s.loansOutstanding;
        if (s.balance < cash) {
          problem = {
            kind: "insolvent",
            detail: `balance ${s.balance} is below cash ${cash} (assets ${s.totalAssets}, lent ${s.loansOutstanding})`,
          };
        }
      }
      if (problem) {
        await db
          .prepare(
            `INSERT INTO alerts (address, kind, detail, first_seen, last_seen, resolved)
             VALUES (?, ?, ?, ?, ?, 0)
             ON CONFLICT(address, kind) DO UPDATE SET detail = excluded.detail,
               last_seen = excluded.last_seen, resolved = 0`,
          )
          .bind(address, problem.kind, problem.detail, nowMs, nowMs)
          .run();
        // Any other open alert for this circle no longer holds (e.g. readable again).
        await db
          .prepare(
            "UPDATE alerts SET resolved = 1, last_seen = ? WHERE address = ? AND kind != ? AND resolved = 0",
          )
          .bind(nowMs, address, problem.kind)
          .run();
        found.push({
          address,
          ...problem,
          firstSeen: nowMs,
          lastSeen: nowMs,
          resolved: false,
        });
      } else {
        await db
          .prepare(
            "UPDATE alerts SET resolved = 1, last_seen = ? WHERE address = ? AND resolved = 0",
          )
          .bind(nowMs, address)
          .run();
      }
    }
  }

  await db
    .prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(CURSOR, String((start + done) % circles.length))
    .run();
  return found;
}

export async function openAlerts(db: Db): Promise<Alert[]> {
  const { results } = await db
    .prepare(
      "SELECT address, kind, detail, first_seen, last_seen, resolved FROM alerts WHERE resolved = 0 ORDER BY first_seen",
    )
    .all<{
      address: string;
      kind: string;
      detail: string;
      first_seen: number;
      last_seen: number;
      resolved: number;
    }>();
  return results.map((r) => ({
    address: r.address,
    kind: r.kind,
    detail: r.detail,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    resolved: r.resolved === 1,
  }));
}

/** Posts alerts to a webhook (Slack/Discord-style JSON with a `text` field). Never throws. */
export async function notify(webhook: string | undefined, alerts: Alert[], fetcher = fetch) {
  if (!webhook || alerts.length === 0) return;
  const text = alerts
    .map((a) => `WealthKart alert: ${a.kind} at circle ${a.address}. ${a.detail}`)
    .join("\n");
  try {
    await fetcher(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, content: text }),
    });
  } catch {
    // Alerting must never break indexing.
  }
}
