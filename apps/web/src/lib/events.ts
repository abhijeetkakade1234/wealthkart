"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";

import type { CircleEvent } from "@/lib/analytics";

/**
 * Blocks the indexer may trail the chain before its history counts as out of date: about five
 * minutes of Avalanche blocks. Past this the widget shows "last updated" (ADR 0063).
 */
export const STALE_BLOCKS = 150n;
/** Poll fast while a new circle is being indexed or the indexer is behind the tip. */
export const CATCH_UP_POLL_MS = 5_000;
export const POLL_MS = 30_000;

export interface CircleEvents {
  events: CircleEvent[];
  /** Every decoded log, oldest first, for the activity feed. */
  logs: DecodedLog[];
  /** Last block the indexer has read; null when it hasn't read any yet. */
  indexedTo: bigint | null;
  /** Chain tip when this was read (live RPC read); null if the RPC didn't answer. */
  latest: bigint | null;
  /**
   * The indexer hasn't reached this circle yet (`known: false`): a circle created a moment ago,
   * or a fresh indexer. The history isn't wrong, just not there yet.
   */
  catchingUp: boolean;
  /** Blocks the history trails the chain by (0 when level or unknown). */
  lag: bigint;
  /** When the newest indexed block was made (ms), read only when the indexer is behind. */
  asOf: number | null;
}

export type DecodedLog = {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint | null;
  logIndex: number | null;
  transactionHash: `0x${string}` | null;
};

/** Turns decoded vault logs into the analytics event shape; ignores events charts don't use. */
export function normalise(logs: readonly DecodedLog[]): CircleEvent[] {
  const out: CircleEvent[] = [];
  for (const l of logs) {
    const base = {
      block: l.blockNumber ?? 0n,
      logIndex: l.logIndex ?? 0,
      tx: l.transactionHash ?? "",
    };
    const a = l.args;
    switch (l.eventName) {
      case "Contributed":
        out.push({
          type: "contributed",
          member: a.member as string,
          period: Number(a.period as bigint),
          installment: a.installment as bigint,
          fees: a.lateFees as bigint,
          shares: a.sharesMinted as bigint,
          ...base,
        });
        break;
      case "HolidayDeclared":
        out.push({
          type: "holiday",
          member: a.member as string,
          period: Number(a.period as bigint),
          ...base,
        });
        break;
      case "MemberAdded":
        out.push({
          type: "joined",
          member: a.member as string,
          joinPeriod: Number(a.joinPeriod as bigint),
          ...base,
        });
        break;
      case "MemberDormant":
        out.push({
          type: "dormant",
          member: a.member as string,
          period: Number(a.period as bigint),
          ...base,
        });
        break;
      case "MemberWoke":
        out.push({
          type: "woke",
          member: a.member as string,
          nextPeriod: Number(a.nextPeriod as bigint),
          ...base,
        });
        break;
    }
  }
  return out;
}

/**
 * Indexer base URL (ADR 0036). Required at build time (next.config.ts, ADR 0063): circle history
 * comes only from here. `.trim()` keeps the minifier from folding it into a constant.
 */
export const INDEXER_URL = (process.env.NEXT_PUBLIC_INDEXER_URL ?? "").trim().replace(/\/$/, "");

/** Turns the indexer's bigint encoding ({"$n":"123"}) back into bigints. */
export function reviveBigints<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reviveBigints) as T;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1 && keys[0] === "$n" && typeof o.$n === "string") {
      return BigInt(o.$n) as T;
    }
    return Object.fromEntries(keys.map((k) => [k, reviveBigints(o[k])])) as T;
  }
  return value;
}

type IndexerPage = {
  chainId: number;
  known?: boolean;
  indexedTo: string | null;
  logs: Array<{
    eventName: string;
    args: unknown;
    blockNumber: string;
    logIndex: number;
    transactionHash: `0x${string}`;
  }>;
  next: { fromBlock: number; fromLogIndex: number } | null;
};

/** The indexer answered, but for another chain: a misconfigured build or Worker. */
export class IndexerWrongChain extends Error {
  constructor(
    public readonly served: number,
    public readonly wanted: number,
  ) {
    super(`The indexer serves chain ${served}, not ${wanted}`);
    this.name = "IndexerWrongChain";
  }
}

export interface IndexedHistory {
  logs: DecodedLog[];
  indexedTo: bigint | null;
  /** False until the indexer has seen the circle's creation. */
  known: boolean;
}

/**
 * Pages through the indexer's logs for one circle. Throws on any HTTP error, bad answer or
 * wrong chain: there's nowhere else to read history from (ADR 0063).
 */
export async function fetchIndexed(
  base: string,
  circle: string,
  chainId: number,
  fetcher: typeof fetch = fetch,
): Promise<IndexedHistory> {
  if (!base) throw new Error("No indexer URL in this build");
  const logs: DecodedLog[] = [];
  let cursor = { fromBlock: 0, fromLogIndex: 0 };
  let indexedTo: bigint | null = null;
  let known = true;
  for (let page = 0; page < 100; page++) {
    const url = `${base}/v1/circles/${circle}/logs?fromBlock=${cursor.fromBlock}&fromLogIndex=${cursor.fromLogIndex}`;
    const res = await fetcher(url);
    if (!res.ok) throw new Error(`Indexer answered ${res.status}`);
    const body = (await res.json()) as IndexerPage;
    if (body.chainId !== chainId) throw new IndexerWrongChain(body.chainId, chainId);
    if (page === 0) {
      known = body.known !== false && body.indexedTo !== null;
      if (!known)
        return { logs: [], indexedTo: body.indexedTo ? BigInt(body.indexedTo) : null, known };
      // The first page's cursor is the safe one: later pages may include newer blocks.
      indexedTo = BigInt(body.indexedTo!);
    }
    for (const l of body.logs) {
      const block = BigInt(l.blockNumber);
      if (block > indexedTo!) continue;
      logs.push({
        eventName: l.eventName,
        args: reviveBigints(l.args) as Record<string, unknown>,
        blockNumber: block,
        logIndex: l.logIndex,
        transactionHash: l.transactionHash,
      });
    }
    if (!body.next) break;
    cursor = body.next;
  }
  return { logs, indexedTo, known };
}

/** Blocks `indexedTo` trails `latest` by; 0 when either is unknown. */
export function lagOf(indexedTo: bigint | null, latest: bigint | null): bigint {
  if (indexedTo === null || latest === null || latest <= indexedTo) return 0n;
  return latest - indexedTo;
}

/** How often to ask again: fast while catching up or behind, else every 30 s. */
export function pollInterval(data: CircleEvents | undefined): number {
  if (data && (data.catchingUp || data.lag > 0n)) return CATCH_UP_POLL_MS;
  return POLL_MS;
}

/** What a history widget shows (ADR 0026 states, ADR 0063). */
export type HistoryState = "loading" | "error" | "catching-up" | "stale" | "success";

export interface HistoryQuery {
  data: CircleEvents | undefined;
  isError: boolean;
  /** When the shown data was fetched (TanStack Query's `dataUpdatedAt`). */
  dataUpdatedAt: number;
}

/**
 * - nothing loaded: loading, or error once the indexer has failed;
 * - a refresh failed: keep the last good copy, marked stale;
 * - the indexer hasn't reached the circle: catching up;
 * - the indexer is more than STALE_BLOCKS behind: stale;
 * - otherwise success.
 */
export function historyState(q: HistoryQuery): HistoryState {
  if (!q.data) return q.isError ? "error" : "loading";
  if (q.isError) return "stale";
  if (q.data.catchingUp) return "catching-up";
  if (q.data.lag > STALE_BLOCKS) return "stale";
  return "success";
}

/** "Last updated" time for a stale history: the newest indexed block, else the last fetch. */
export function historySavedAt(q: HistoryQuery): number {
  if (!q.isError && q.data?.asOf) return q.data.asOf;
  return q.dataUpdatedAt;
}

/**
 * Every event of one circle, from the indexer only (ADR 0063), refreshed every 30 s (every 5 s
 * while the indexer catches up). The RPC is asked only for the tip, to tell how far behind the
 * indexer is; it never serves history.
 */
export function useCircleEvents(id: Address | null) {
  const client = usePublicClient();

  return useQuery({
    queryKey: ["circle-events", id, client?.chain.id],
    enabled: Boolean(id && client),
    refetchInterval: (query) => pollInterval(query.state.data),
    staleTime: 15_000,
    queryFn: async (): Promise<CircleEvents> => {
      const [indexed, latest] = await Promise.all([
        fetchIndexed(INDEXER_URL, id!, client!.chain.id),
        // No cache: a refetch right after a transaction must see the block it landed in.
        client!.getBlockNumber({ cacheTime: 0 }).catch(() => null),
      ]);
      const lag = indexed.known ? lagOf(indexed.indexedTo, latest) : 0n;
      let asOf: number | null = null;
      if (lag > STALE_BLOCKS && indexed.indexedTo !== null) {
        const block = await client!.getBlock({ blockNumber: indexed.indexedTo }).catch(() => null);
        asOf = block ? Number(block.timestamp) * 1000 : null;
      }
      return {
        events: normalise(indexed.logs),
        logs: indexed.logs,
        indexedTo: indexed.indexedTo,
        latest,
        catchingUp: !indexed.known,
        lag,
        asOf,
      };
    },
  });
}
