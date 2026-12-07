/**
 * Subrequest budget for one Worker invocation (ADR 0058). The Workers free tier allows 50
 * outgoing requests per invocation; one cron run shares them between catch-up, the contract
 * monitor, the alert webhook and reminders. Every outgoing `fetch` of a run goes through
 * `budget.fetch`, which counts it and refuses once the limit is reached, so a run never goes over
 * even if an estimate was wrong. Steps check `has(n)` before starting work they can't finish and
 * leave the rest for the next minute.
 */

/** Our ceiling: 5 under the free tier's 50, for retries and anything we forgot to count. */
export const SUBREQUEST_LIMIT = 45;

export class BudgetExhausted extends Error {
  constructor() {
    super("Subrequest budget for this run is used up; the rest waits for the next run.");
    this.name = "BudgetExhausted";
  }
}

export class Budget {
  used = 0;

  constructor(readonly limit = SUBREQUEST_LIMIT) {}

  left(): number {
    return Math.max(0, this.limit - this.used);
  }

  /** True when `n` more subrequests fit and `keep` stay free for the steps after this one. */
  has(n = 1, keep = 0): boolean {
    return this.left() - keep >= n;
  }

  /** Counts `n` subrequests; throws `BudgetExhausted` instead of going over. */
  take(n = 1): void {
    if (!this.has(n)) throw new BudgetExhausted();
    this.used += n;
  }

  /** A `fetch` that counts every call against this budget. */
  wrap(inner?: typeof fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      this.take(1);
      // Called through globalThis: Workers refuse a detached `fetch`.
      return inner ? inner(input, init) : fetch(input, init);
    }) as typeof fetch;
  }
}

/** True when `e`, or an error it wraps (viem wraps fetch errors), is `BudgetExhausted`. */
export function isBudgetExhausted(e: unknown): boolean {
  for (let x = e, depth = 0; x && depth < 8; depth += 1) {
    if (x instanceof BudgetExhausted) return true;
    x = (x as { cause?: unknown }).cause;
  }
  return false;
}
