import { handle } from "./api";
import { Budget } from "./budget";
import { viemMonitor, viemReader } from "./chain";
import { cronRun } from "./cron";
import type { Config } from "./indexer";
import type { PushConfig } from "./push/api";
import { viemCircleRegistry, viemMembership, viemReminderReader } from "./push/reader";
import type { Vapid } from "./push/send";
import type { Db } from "./store";

/**
 * WealthKart indexer Worker (ADR 0036): a cron catches up on circle events every minute, and
 * the API serves them per circle. Only public chain data; no keys, no personal data.
 */

export interface Env {
  DB: D1Database;
  CHAIN_ID: string;
  RPC_URL: string;
  FACTORY: string;
  FROM_BLOCK: string;
  LOG_CHUNK: string;
  CONFIRMATIONS: string;
  /** Optional Slack/Discord-style webhook for contract alerts (ADR 0041). Set as a secret. */
  ALERT_WEBHOOK_URL?: string;
  /** Soft size limit for D1 in MB (ADR 0047); default 450 of the free tier's 500. */
  D1_SOFT_LIMIT_MB?: string;
  /** Web Push (ADR 0052). Public key (base64url, also NEXT_PUBLIC_VAPID_PUBLIC_KEY in the app). */
  VAPID_PUBLIC_KEY?: string;
  /** Web Push private key: a secret (`wrangler secret put VAPID_PRIVATE_KEY`), never in the repo. */
  VAPID_PRIVATE_KEY?: string;
  /** VAPID contact: the site URL, so no email address is stored anywhere. */
  VAPID_SUBJECT?: string;
  /** Comma-separated sites allowed in signed reminder messages, e.g. `wealthkart.pages.dev`. */
  APP_DOMAINS?: string;
  /** E2E only: extra push endpoint prefixes (a local fake push service). Never set in production. */
  PUSH_EXTRA_ORIGINS?: string;
}

function config(env: Env): Config {
  return {
    chainId: Number(env.CHAIN_ID),
    factory: env.FACTORY,
    fromBlock: BigInt(env.FROM_BLOCK || "0"),
    chunk: BigInt(env.LOG_CHUNK || "2048"),
    confirmations: BigInt(env.CONFIRMATIONS || "1"),
    sizeLimitBytes: Number(env.D1_SOFT_LIMIT_MB || "450") * 1024 * 1024,
  };
}

function list(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

function vapidOf(env: Env): Vapid | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return null;
  return {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT || "https://wealthkart.pages.dev",
  };
}

function pushConfig(env: Env): PushConfig {
  return {
    chainId: Number(env.CHAIN_ID),
    vapid: vapidOf(env),
    domains: list(env.APP_DOMAINS),
    extraOrigins: list(env.PUSH_EXTRA_ORIGINS).filter((o) =>
      /^http:\/\/(127\.0\.0\.1|localhost):/.test(o),
    ),
    isMember: viemMembership(env.RPC_URL),
    isCircle: viemCircleRegistry(env.RPC_URL, env.FACTORY),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cfg = config(env);
    return handle(
      request,
      env.DB as unknown as Db,
      viemReader(env.RPC_URL, cfg.factory),
      cfg,
      Date.now(),
      pushConfig(env),
    );
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    // One budget for the whole run (ADR 0058): every outgoing request goes through `fetcher`.
    const budget = new Budget();
    const fetcher = budget.wrap();
    const cfg = config(env);
    const vapid = vapidOf(env);
    const report = await cronRun({
      db: env.DB as unknown as Db,
      cfg,
      chain: viemReader(env.RPC_URL, cfg.factory, fetcher),
      monitor: viemMonitor(env.RPC_URL, fetcher),
      budget,
      nowMs: Date.now(),
      fetcher,
      webhook: env.ALERT_WEBHOOK_URL,
      push: vapid ? { reader: viemReminderReader(env.RPC_URL, fetcher), vapid } : undefined,
    });
    console.log(
      JSON.stringify({
        cron: "done",
        subrequests: report.subrequests,
        indexedTo: report.index?.indexedTo.toString() ?? null,
        caughtUp: report.index?.caughtUp ?? false,
        alerts: report.alerts,
        reminders: report.reminders,
      }),
    );
  },
} satisfies ExportedHandler<Env>;
