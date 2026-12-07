import { circleFactoryAbi, circleVaultAbi } from "@wealthkart/sdk";
import {
  type Abi,
  type Address,
  createPublicClient,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  type Hex,
  http,
  parseAbi,
  zeroAddress,
} from "viem";

import { encode } from "./codec";
import type { ChainReader } from "./indexer";
import type { MonitorReader } from "./monitor";
import type { StoredLog } from "./store";

/** `asset()` (ADR 0046): zero for AVAX circles, else the token. Inline so old ABIs still build. */
const assetAbi = parseAbi(["function asset() view returns (address)"]);

/** Multicall3, at the same address on Fuji, mainnet and the local E2E anvil chain. */
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

const multicallAbi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
]);

type Call = { target: Address; callData: Hex };
type Result = { success: boolean; returnData: Hex };

/**
 * An HTTP transport whose requests go through `fetchFn` (the run's budget, ADR 0058). Budgeted
 * clients retry once, not viem's default three times, so a flaky RPC can't eat the run's budget.
 */
function transport(rpcUrl: string, fetchFn?: typeof fetch) {
  return http(rpcUrl, fetchFn ? { fetchFn, retryCount: 1 } : undefined);
}

/**
 * Solvency reads for monitoring (ADR 0041), batched with Multicall3 (ADR 0058). One
 * `aggregate3` call reads, for every circle, `asset()`, `totalAssets()`, `loansOutstanding()`
 * and the AVAX balance (`getEthBalance`); a second one reads the token balance of USDT circles
 * (ADR 0046). So a batch costs at most 2 subrequests however many circles it holds. Every call
 * may fail on its own: a circle whose reads revert is reported, the others are still checked.
 * A circle without `asset()` (built before ADR 0046) is an AVAX circle.
 */
export function viemMonitor(rpcUrl: string, fetchFn?: typeof fetch): MonitorReader {
  const client = createPublicClient({ transport: transport(rpcUrl, fetchFn) });

  async function aggregate(calls: Call[]): Promise<Result[]> {
    const data = encodeFunctionData({
      abi: multicallAbi,
      functionName: "aggregate3",
      args: [calls.map((c) => ({ ...c, allowFailure: true }))],
    });
    const res = await client.call({ to: MULTICALL3, data });
    return decodeFunctionResult({
      abi: multicallAbi,
      functionName: "aggregate3",
      data: res.data ?? "0x",
    }) as Result[];
  }

  /** Decodes one call's result, or undefined when it failed or returned nothing usable. */
  function value<T>(r: Result | undefined, abi: Abi, functionName: string): T | undefined {
    if (!r?.success || r.returnData === "0x") return undefined;
    try {
      return decodeFunctionResult({ abi, functionName, data: r.returnData } as never) as T;
    } catch {
      return undefined;
    }
  }

  return {
    async solvencyMany(circles) {
      if (circles.length === 0) return [];
      const vault = circleVaultAbi as Abi;
      const first = await aggregate(
        circles.flatMap((c) => {
          const address = c as Address;
          return [
            {
              target: address,
              callData: encodeFunctionData({ abi: assetAbi, functionName: "asset" }),
            },
            {
              target: address,
              callData: encodeFunctionData({ abi: vault, functionName: "totalAssets" }),
            },
            {
              target: address,
              callData: encodeFunctionData({ abi: vault, functionName: "loansOutstanding" }),
            },
            {
              target: MULTICALL3,
              callData: encodeFunctionData({
                abi: multicallAbi,
                functionName: "getEthBalance",
                args: [address],
              }),
            },
          ];
        }),
      );
      const rows = circles.map((c, i) => {
        const r = first.slice(i * 4, i * 4 + 4);
        return {
          circle: c as Address,
          asset: value<Address>(r[0], assetAbi, "asset") ?? zeroAddress,
          totalAssets: value<bigint>(r[1], vault, "totalAssets"),
          loansOutstanding: value<bigint>(r[2], vault, "loansOutstanding"),
          balance: value<bigint>(r[3], multicallAbi, "getEthBalance"),
        };
      });
      // USDT circles hold the token, not AVAX: one more aggregate for their balances.
      const tokens = rows.filter((r) => r.asset !== zeroAddress);
      if (tokens.length > 0) {
        const second = await aggregate(
          tokens.map((r) => ({
            target: r.asset,
            callData: encodeFunctionData({
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [r.circle],
            }),
          })),
        );
        tokens.forEach((r, i) => {
          r.balance = value<bigint>(second[i], erc20Abi, "balanceOf");
        });
      }
      return rows.map((r) => {
        const failed = [
          r.totalAssets === undefined && "totalAssets",
          r.loansOutstanding === undefined && "loansOutstanding",
          r.balance === undefined && (r.asset === zeroAddress ? "balance" : "token balance"),
        ].filter(Boolean);
        if (failed.length > 0) return { error: `could not read ${failed.join(", ")}` };
        return {
          balance: r.balance!,
          totalAssets: r.totalAssets!,
          loansOutstanding: r.loansOutstanding!,
        };
      });
    },
  };
}

/** viem-backed chain reader for the indexer. Unknown logs are skipped, never stored raw. */
export function viemReader(rpcUrl: string, factory: string, fetchFn?: typeof fetch): ChainReader {
  const client = createPublicClient({ transport: transport(rpcUrl, fetchFn) });

  return {
    latestBlock: () => client.getBlockNumber(),

    async circlesCreated(from, to) {
      const events = await client.getContractEvents({
        address: factory as Address,
        abi: circleFactoryAbi,
        eventName: "CircleCreated",
        fromBlock: from,
        toBlock: to,
      });
      return events.map((e) => ({
        address: (e.args as { circle: string }).circle.toLowerCase(),
        block: e.blockNumber ?? to,
      }));
    },

    async circleLogs(addresses, from, to) {
      if (addresses.length === 0) return [];
      const raw = await client.getLogs({
        address: addresses as Address[],
        fromBlock: from,
        toBlock: to,
      });
      const out: StoredLog[] = [];
      for (const log of raw) {
        try {
          const decoded = decodeEventLog({
            abi: circleVaultAbi,
            data: log.data,
            topics: log.topics,
          });
          out.push({
            address: log.address.toLowerCase(),
            block: log.blockNumber ?? to,
            logIndex: log.logIndex ?? 0,
            tx: log.transactionHash ?? "",
            event: decoded.eventName,
            args: encode(decoded.args),
          });
        } catch {
          // Not a vault event we know (e.g. a future version); skip it.
        }
      }
      return out;
    },
  };
}
