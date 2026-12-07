import { type Budget, isBudgetExhausted } from "./budget";
import {
  circleAddresses,
  type Db,
  indexedTo,
  isFull,
  markFull,
  type StoredLog,
  saveRange,
} from "./store";

/**
 * The catch-up loop (ADR 0036). Reads block ranges after the cursor: first the factory's
 * new circles, then every known circle's events for the same range, so a circle created and
 * used inside one range is still complete.
 */

export interface Config {
  chainId: number;
  factory: string;
  fromBlock: bigint;
  chunk: bigint;
  confirmations: bigint;
  /**
   * Soft size limit in bytes (ADR 0047). D1's free tier allows 500 MB per database; once a
   * write reports a size at or above this, the indexer stops storing new events and the app
   * shows history as stale ("last updated", ADR 0063) until the database is cleared. 0 = no limit.
   */
  sizeLimitBytes?: number;
}

/** What the indexer needs from the chain; `chain.ts` implements it with viem. */
export interface ChainReader {
  latestBlock(): Promise<bigint>;
  circlesCreated(from: bigint, to: bigint): Promise<Array<{ address: string; block: bigint }>>;
  circleLogs(addresses: string[], from: bigint, to: bigint): Promise<StoredLog[]>;
}

/** Addresses per eth_getLogs call. */
export const ADDRESS_BATCH = 100;

/** Subrequests one range costs: the factory's logs plus one getLogs per 100 circles. */
export function chunkCost(circles: number): number {
  return 1 + Math.ceil(circles / ADDRESS_BATCH);
}

export interface StepResult {
  indexedTo: bigint;
  /** True when the cursor reached the tip (minus confirmations). */
  caughtUp: boolean;
  chunks: number;
}

/**
 * Indexes up to `maxChunks` ranges. Safe to run concurrently: writes are idempotent. With a
 * budget (ADR 0058) it only starts a range whose subrequests fit while leaving `keep` for the
 * steps after it, and stops cleanly when the budget runs out: the cursor stays at the last saved
 * range and the next run goes on from there.
 */
export async function indexStep(
  db: Db,
  chain: ChainReader,
  cfg: Config,
  maxChunks: number,
  limits?: { budget: Budget; keep: number },
): Promise<StepResult> {
  const start = (await indexedTo(db)) ?? cfg.fromBlock - 1n;
  let last = start;
  let chunks = 0;
  if (await isFull(db)) return { indexedTo: last, caughtUp: false, chunks: 0 };
  const fits = (n: number) => !limits || limits.budget.has(n, limits.keep);
  if (!fits(1)) return { indexedTo: last, caughtUp: false, chunks: 0 };
  const latest = await chain.latestBlock();
  const tip = latest - cfg.confirmations;
  while (last < tip && chunks < maxChunks) {
    const from = last + 1n;
    const to = from + cfg.chunk - 1n < tip ? from + cfg.chunk - 1n : tip;
    // Known circles plus the ones created in this range (not saved yet).
    const known = await circleAddresses(db, to);
    if (!fits(chunkCost(known.length + 1))) break;
    let created: Array<{ address: string; block: bigint }>;
    const logs: StoredLog[] = [];
    try {
      created = await chain.circlesCreated(from, to);
      const addresses = [...new Set([...known, ...created.map((c) => c.address.toLowerCase())])];
      for (let i = 0; i < addresses.length; i += ADDRESS_BATCH) {
        logs.push(...(await chain.circleLogs(addresses.slice(i, i + ADDRESS_BATCH), from, to)));
      }
    } catch (e) {
      // The range is retried whole next run; nothing of it was saved.
      if (isBudgetExhausted(e)) break;
      throw e;
    }
    const size = await saveRange(db, created, logs, to);
    last = to;
    chunks += 1;
    if (cfg.sizeLimitBytes && size !== undefined && size >= cfg.sizeLimitBytes) {
      await markFull(db);
      break;
    }
  }
  return { indexedTo: last, caughtUp: last >= tip, chunks };
}
