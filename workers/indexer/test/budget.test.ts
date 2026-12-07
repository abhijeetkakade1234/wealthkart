import { describe, expect, it } from "vitest";

import { Budget, BudgetExhausted, SUBREQUEST_LIMIT } from "../src/budget";
import { viemMonitor } from "../src/chain";
import { cronRun, MONITOR_RESERVE, PUSH_RESERVE } from "../src/cron";
import { type ChainReader, type Config, indexStep } from "../src/indexer";
import { checkCircles, type MonitorReader, openAlerts } from "../src/monitor";
import type { ReminderReader } from "../src/push/reader";
import type { CircleFacts, MemberFacts } from "../src/push/schedule";
import { addWatches, saveSub } from "../src/push/store";
import { indexedTo, saveRange } from "../src/store";
import { type FakeCircle, fakeRpc } from "./fake-rpc";
import { deviceKeys, fakePushService, vapidKeys } from "./push-helpers";
import { memoryDb } from "./sqlite-d1";

/** `n` circle addresses, sorted the way the monitor walks them. */
const circleAddr = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}`;
// Token addresses well away from the circles' (0x...0001 to 0x...00fa).
const TOKEN = "0x7000000000000000000000000000000000000001";

const cfg: Config = {
  chainId: 43113,
  factory: "0xf",
  fromBlock: 1n,
  chunk: 100n,
  confirmations: 0n,
};

async function dbWith(n: number) {
  const db = memoryDb();
  await saveRange(
    db,
    Array.from({ length: n }, (_, i) => ({ address: circleAddr(i), block: 1n })),
    [],
    1n,
  );
  return db;
}

describe("subrequest budget (ADR 0058)", () => {
  it("S-IDX-09 checks 200 circles in 4 Multicall3 reads; a failing circle is reported, not fatal", async () => {
    const circles: Record<string, FakeCircle> = {};
    const tokens: Record<string, Record<string, bigint>> = { [TOKEN]: {} };
    for (let i = 0; i < 200; i += 1) {
      const a = circleAddr(i);
      // Every fourth circle is a USDT circle holding the token, the rest hold AVAX.
      if (i % 4 === 0) {
        circles[a] = { asset: TOKEN, totalAssets: 10n, loansOutstanding: 4n, avax: 0n };
        tokens[TOKEN]![a] = 6n;
      } else {
        circles[a] = { totalAssets: 10n, loansOutstanding: 4n, avax: 6n };
      }
    }
    // Circle 1: totalAssets reverts. Circle 2: built before ADR 0046 (no asset()), still AVAX.
    // Circle 3: holds less than its cash. Circle 4: USDT circle whose balance can't be read.
    circles[circleAddr(1)]!.revert = ["totalAssets"];
    circles[circleAddr(2)]!.noAsset = true;
    circles[circleAddr(3)]!.avax = 5n;
    tokens[TOKEN]![circleAddr(4)] = 6n;
    const otherToken = "0x7000000000000000000000000000000000000002";
    circles[circleAddr(4)]!.asset = otherToken;
    tokens[otherToken] = {};
    const rpc = fakeRpc({ circles, tokens, revertTokens: [otherToken] });
    const db = await dbWith(200);
    const budget = new Budget();
    const alerts = await checkCircles(db, viemMonitor("http://rpc", budget.wrap(rpc.fetcher)), 1, {
      budget,
    });

    // 2 chunks of 100 circles, each an AVAX round and a USDT round.
    expect(rpc.counts.aggregate3).toBe(4);
    expect(budget.used).toBe(4);
    expect(rpc.counts.innerCalls).toBe(200 * 4 + 50);
    expect(alerts.map((a) => [a.address, a.kind]).sort()).toEqual(
      [
        [circleAddr(1), "unreadable"],
        [circleAddr(3), "insolvent"],
        [circleAddr(4), "unreadable"],
      ].sort(),
    );
    expect(alerts.find((a) => a.address === circleAddr(4))!.detail).toContain("token balance");
    expect(alerts.find((a) => a.address === circleAddr(1))!.detail).toContain("totalAssets");

    // Fixed next run: the alerts resolve.
    delete circles[circleAddr(1)]!.revert;
    circles[circleAddr(3)]!.avax = 6n;
    await checkCircles(db, viemMonitor("http://rpc", rpc.fetcher), 2);
    expect((await openAlerts(db)).map((a) => a.address)).toEqual([circleAddr(4)]);
  });

  it("S-IDX-09 an RPC that is down skips the batch without alerts; a short budget resumes next run", async () => {
    const circles: Record<string, FakeCircle> = {};
    for (let i = 0; i < 200; i += 1) {
      circles[circleAddr(i)] = { totalAssets: 1n, loansOutstanding: 0n, avax: 1n };
    }
    let down = true;
    const rpc = fakeRpc({ circles, down: () => down });
    const db = await dbWith(200);
    const found = await checkCircles(db, viemMonitor("http://rpc", rpc.fetcher), 1);
    expect(found).toEqual([]);
    expect(await openAlerts(db)).toEqual([]);

    // Room for one read only: the first 100 circles, then the next 100 on the next run.
    down = false;
    const seen: string[] = [];
    let budget = new Budget(3);
    const spy: MonitorReader = {
      solvencyMany: async (cs) => {
        budget.take(2);
        seen.push(...cs);
        return cs.map(() => ({ balance: 1n, totalAssets: 1n, loansOutstanding: 0n }));
      },
    };
    await checkCircles(db, spy, 2, { budget, keep: 1 });
    expect(seen).toHaveLength(100);
    budget = new Budget(3);
    await checkCircles(db, spy, 3, { budget, keep: 1 });
    expect(seen).toHaveLength(200);
    expect(new Set(seen).size).toBe(200);
  });

  it("S-IDX-10 the budget refuses the request past its limit; viem errors that wrap it are recognised", async () => {
    const b = new Budget(2);
    const f = b.wrap(async () => new Response("{}"));
    await f("http://x");
    await f("http://x");
    expect(() => b.take()).toThrow(BudgetExhausted);
    await expect(f("http://x")).rejects.toBeInstanceOf(BudgetExhausted);
    expect(b.used).toBe(2);
    expect(b.has(1)).toBe(false);
    expect(new Budget().limit).toBe(SUBREQUEST_LIMIT);
    expect(SUBREQUEST_LIMIT).toBeLessThanOrEqual(45);
  });

  it("S-IDX-10 a far-behind catch-up stops inside its share of the budget and resumes next minute", async () => {
    // 250 circles: each range costs 1 factory call + 3 getLogs calls.
    const db = await dbWith(250);
    const calls: string[] = [];
    const chain = (budget: Budget): ChainReader => ({
      latestBlock: async () => {
        budget.take();
        return 100_000n;
      },
      circlesCreated: async (from, to) => {
        budget.take();
        calls.push(`created ${from}-${to}`);
        return [];
      },
      circleLogs: async () => {
        budget.take();
        return [];
      },
    });
    const b1 = new Budget();
    const r1 = await indexStep(db, chain(b1), cfg, 50, { budget: b1, keep: 20 });
    // 45 - 20 kept = 25: latestBlock + 6 ranges of 4.
    expect(b1.used).toBe(25);
    expect(r1.chunks).toBe(6);
    expect(r1.caughtUp).toBe(false);
    // The circles were saved at block 1, so ranges start at 2.
    expect(await indexedTo(db)).toBe(601n);
    const b2 = new Budget();
    await indexStep(db, chain(b2), cfg, 50, { budget: b2, keep: 20 });
    expect(await indexedTo(db)).toBe(1201n);
    expect(calls).toContain("created 602-701");
  });

  it("S-IDX-10 one cron run with 200 circles, a long catch-up and reminders on stays under 45 subrequests", async () => {
    const db = await dbWith(200);
    // Reminders: 10 wallets with 3 devices each, all due, each wanting 2 pushes per device.
    const nowMs = Date.parse("2026-12-09T03:00:00Z");
    const now = Math.floor(nowMs / 1000);
    const device = await deviceKeys();
    for (let w = 0; w < 10; w += 1) {
      const wallet = `0x${"ab".repeat(19)}${w.toString(16).padStart(2, "0")}`;
      for (let d = 0; d < 3; d += 1) {
        await saveSub(db, {
          endpoint: `https://fcm.googleapis.com/fcm/send/w${w}d${d}`,
          address: wallet,
          p256dh: device.p256dh,
          auth: device.auth,
          token_hash: "h",
          created_at: now,
        });
      }
      await addWatches(db, wallet, [circleAddr(0)], 31, now);
    }
    const facts: CircleFacts = {
      address: circleAddr(0),
      name: "Sunday Savers",
      asset: { symbol: "AVAX", decimals: 18 },
      dueDay: 10,
      secondFeeDay: 20,
      fee1: 1n,
      fee2: 1n,
      dissolved: false,
      votes: [{ key: "m:1", deadline: now + 86_400 * 2 }],
    };
    const unpaid: MemberFacts = {
      active: true,
      dormant: false,
      due: { period: 24323, amount: 4n * 10n ** 18n, fees: 0n, payable: true },
      holiday: false,
      interest: null,
      exit: null,
      withdrawable: 0n,
      canVote: ["m:1"],
    };

    const circles: Record<string, FakeCircle> = {};
    for (let i = 0; i < 200; i += 1) {
      circles[circleAddr(i)] = { totalAssets: 1n, loansOutstanding: 0n, avax: 1n };
    }
    const rpc = fakeRpc({ circles });
    const service = fakePushService();

    const run = async (atMs: number) => {
      const budget = new Budget();
      const fetcher = budget.wrap((async (url: RequestInfo | URL, init?: RequestInit) =>
        String(url).startsWith("https://fcm")
          ? service.fetcher(String(url), init!)
          : rpc.fetcher(url, init)) as typeof fetch);
      // The catch-up and reminder reads charge the same budget as real HTTP would.
      const chain: ChainReader = {
        latestBlock: async () => {
          budget.take();
          return 1_000_000n;
        },
        circlesCreated: async () => {
          budget.take();
          return [];
        },
        circleLogs: async () => {
          budget.take();
          return [];
        },
      };
      // One JSON-RPC batch for the circle, one per 4 members (batches of 40 calls).
      let memberReads = 0;
      const reader: ReminderReader = {
        circle: async () => {
          budget.take();
          return facts;
        },
        member: async () => {
          if (memberReads++ % 4 === 0) budget.take();
          return unpaid;
        },
      };
      const report = await cronRun({
        db,
        cfg,
        chain,
        monitor: viemMonitor("http://rpc", fetcher),
        budget,
        nowMs: atMs,
        fetcher,
        webhook: "https://hook.example/alerts",
        push: { reader, vapid: await vapidKeys() },
      });
      return { report, budget };
    };

    const first = await run(nowMs);
    expect(first.report.subrequests).toBeLessThanOrEqual(45);
    expect(first.budget.used).toBe(first.report.subrequests);
    // Every step got its turn: catch-up moved, all 200 circles were checked, pushes went out.
    expect(first.report.index!.chunks).toBeGreaterThan(0);
    expect(rpc.counts.aggregate3).toBe(2);
    expect(first.report.reminders!.sent).toBeGreaterThan(0);
    // Not all 60 pushes fit: the rest go next minute, again inside the budget.
    expect(first.report.reminders!.sent).toBeLessThan(60);
    const sentFirst = service.calls.length;
    const second = await run(nowMs + 60_000);
    expect(second.report.subrequests).toBeLessThanOrEqual(45);
    expect(service.calls.length).toBeGreaterThan(sentFirst);
    expect(second.report.index!.indexedTo).toBeGreaterThan(first.report.index!.indexedTo);
    // The reserves add up to less than the budget, so catch-up always gets some.
    expect(MONITOR_RESERVE + PUSH_RESERVE + 1).toBeLessThan(SUBREQUEST_LIMIT);
  }, 60_000); // Real Web Push encryption for 60 messages: seconds when the CPU is busy.
});
