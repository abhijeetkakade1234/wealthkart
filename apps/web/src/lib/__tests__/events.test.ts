import { describe, expect, it } from "vitest";

import {
  CATCH_UP_POLL_MS,
  type CircleEvents,
  IndexerWrongChain,
  POLL_MS,
  STALE_BLOCKS,
  fetchIndexed,
  historySavedAt,
  historyState,
  lagOf,
  normalise,
  pollInterval,
  reviveBigints,
} from "@/lib/events";

describe("event reading (D7)", () => {
  it("S-ACT-04 normalises vault logs and ignores ones the charts don't use", () => {
    const base = { blockNumber: 7n, logIndex: 2, transactionHash: "0xabc" as const };
    const out = normalise([
      {
        ...base,
        eventName: "Contributed",
        args: { member: "0x1", period: 24323n, installment: 5n, lateFees: 1n, sharesMinted: 5n },
      },
      { ...base, eventName: "MemberAdded", args: { member: "0x1", joinPeriod: 24323n } },
      { ...base, eventName: "Voted", args: { requestId: 1n, voter: "0x1", support: true } },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ type: "contributed", period: 24323, fees: 1n, block: 7n });
    expect(out[1]).toMatchObject({ type: "joined", joinPeriod: 24323 });
  });
});

describe("indexer client (ADR 0036)", () => {
  const page = (body: unknown) =>
    ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

  it("S-IDX-06 revives bigints and leaves look-alike strings alone", () => {
    expect(reviveBigints({ a: { $n: "5" }, b: "5n", c: [{ $n: "7" }] })).toEqual({
      a: 5n,
      b: "5n",
      c: [7n],
    });
  });

  it("S-IDX-06 pages through the indexer and stops at the first page's cursor", async () => {
    const pages = [
      {
        chainId: 43113,
        indexedTo: "20",
        logs: [
          {
            eventName: "MemberAdded",
            args: { member: "0x1", joinPeriod: { $n: "24323" } },
            blockNumber: "11",
            logIndex: 0,
            transactionHash: "0xa",
          },
        ],
        next: { fromBlock: 12, fromLogIndex: 0 },
      },
      {
        chainId: 43113,
        indexedTo: "25",
        logs: [
          {
            eventName: "Contributed",
            args: { member: "0x1", period: { $n: "24323" } },
            blockNumber: "18",
            logIndex: 2,
            transactionHash: "0xb",
          },
          {
            eventName: "Contributed",
            args: { member: "0x1", period: { $n: "24324" } },
            blockNumber: "24",
            logIndex: 0,
            transactionHash: "0xc",
          },
        ],
        next: null,
      },
    ];
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      return page(pages[urls.length - 1]);
    }) as unknown as typeof fetch;
    const r = await fetchIndexed("https://idx", "0xabc", 43113, fetcher);
    expect(r!.indexedTo).toBe(20n);
    expect(r!.logs.map((l) => l.blockNumber)).toEqual([11n, 18n]); // block 24 is past the cursor
    expect(r!.logs[0]!.args.joinPeriod).toBe(24323n);
    expect(urls[1]).toBe("https://idx/v1/circles/0xabc/logs?fromBlock=12&fromLogIndex=0");
  });

  it("S-ACT-07 an indexer serving another chain is an error, not an empty history", async () => {
    const fetcher = (async () =>
      page({
        chainId: 1,
        known: true,
        indexedTo: "5",
        logs: [],
        next: null,
      })) as unknown as typeof fetch;
    await expect(fetchIndexed("https://idx", "0xabc", 43113, fetcher)).rejects.toBeInstanceOf(
      IndexerWrongChain,
    );
  });

  it("S-ACT-07 an indexer error throws: there is no RPC to fall back to (ADR 0063)", async () => {
    const down = (async () =>
      ({
        ok: false,
        status: 500,
        json: async () => ({}),
      }) as unknown as Response) as unknown as typeof fetch;
    await expect(fetchIndexed("https://idx", "0xabc", 43113, down)).rejects.toThrow(/500/);
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(fetchIndexed("https://idx", "0xabc", 43113, offline)).rejects.toThrow();
    await expect(fetchIndexed("", "0xabc", 43113, offline)).rejects.toThrow(/No indexer URL/);
  });

  it("S-ACT-08 a circle the indexer hasn't reached yet comes back as catching up", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      return page({ chainId: 43113, known: false, indexedTo: "40", logs: [], next: null });
    }) as unknown as typeof fetch;
    expect(await fetchIndexed("https://idx", "0xabc", 43113, fetcher)).toEqual({
      logs: [],
      indexedTo: 40n,
      known: false,
    });
    expect(urls).toHaveLength(1);
    const empty = (async () =>
      page({
        chainId: 43113,
        known: false,
        indexedTo: null,
        logs: [],
        next: null,
      })) as unknown as typeof fetch;
    expect((await fetchIndexed("https://idx", "0xabc", 43113, empty)).known).toBe(false);
  });
});

function history(over: Partial<CircleEvents> = {}): CircleEvents {
  return {
    events: [],
    logs: [],
    indexedTo: 100n,
    latest: 100n,
    catchingUp: false,
    lag: 0n,
    asOf: null,
    ...over,
  };
}

describe("history widget states (ADR 0026, 0063)", () => {
  it("S-ACT-09 loading until the first answer, error if the indexer fails before any data", () => {
    expect(historyState({ data: undefined, isError: false, dataUpdatedAt: 0 })).toBe("loading");
    expect(historyState({ data: undefined, isError: true, dataUpdatedAt: 0 })).toBe("error");
  });

  it("S-ACT-09 a failed refresh keeps the last good copy, marked stale with its time", () => {
    const q = { data: history({ asOf: 5 }), isError: true, dataUpdatedAt: 1_000 };
    expect(historyState(q)).toBe("stale");
    // A failed refresh says when the shown copy was fetched, not the block time.
    expect(historySavedAt(q)).toBe(1_000);
  });

  it("S-ACT-09 an indexer far behind the chain is stale, dated by its newest block", () => {
    const behind = history({ lag: STALE_BLOCKS + 1n, asOf: 7_000 });
    const q = { data: behind, isError: false, dataUpdatedAt: 9_000 };
    expect(historyState(q)).toBe("stale");
    expect(historySavedAt(q)).toBe(7_000);
    expect(historySavedAt({ ...q, data: history({ lag: STALE_BLOCKS + 1n }) })).toBe(9_000);
    expect(historyState({ ...q, data: history({ lag: STALE_BLOCKS }) })).toBe("success");
  });

  it("S-ACT-09 a new circle shows catching up, then success once indexed", () => {
    const q = { data: history({ catchingUp: true }), isError: false, dataUpdatedAt: 1 };
    expect(historyState(q)).toBe("catching-up");
    expect(historyState({ ...q, data: history() })).toBe("success");
  });

  it("S-ACT-09 polls fast while catching up or behind, slowly when level", () => {
    expect(pollInterval(undefined)).toBe(POLL_MS);
    expect(pollInterval(history())).toBe(POLL_MS);
    expect(pollInterval(history({ catchingUp: true }))).toBe(CATCH_UP_POLL_MS);
    expect(pollInterval(history({ lag: 1n }))).toBe(CATCH_UP_POLL_MS);
  });

  it("S-ACT-09 lag is how far the indexer trails the tip, 0 when unknown", () => {
    expect(lagOf(90n, 100n)).toBe(10n);
    expect(lagOf(100n, 100n)).toBe(0n);
    expect(lagOf(101n, 100n)).toBe(0n);
    expect(lagOf(null, 100n)).toBe(0n);
    expect(lagOf(90n, null)).toBe(0n);
  });
});
