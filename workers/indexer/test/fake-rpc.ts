import { circleVaultAbi } from "@wealthkart/sdk";
import {
  type Abi,
  type Address,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  erc20Abi,
  type Hex,
  parseAbi,
} from "viem";

import { MULTICALL3 } from "../src/chain";

/**
 * A fake JSON-RPC node behind `fetch`, for the real viem readers (ADR 0058). It answers
 * `eth_blockNumber`, `eth_getLogs` and `eth_call` to Multicall3's `aggregate3`, running each
 * inner call against an in-memory state where any call can be made to revert. Every HTTP request
 * is counted, so tests can check subrequests.
 */

export interface FakeCircle {
  /** Token address for USDT circles; omitted = AVAX. */
  asset?: Address;
  /** True for a circle built before ADR 0046 (no `asset()`). */
  noAsset?: boolean;
  totalAssets: bigint;
  loansOutstanding: bigint;
  avax: bigint;
  /** Function names that revert for this circle. */
  revert?: string[];
}

export interface FakeLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

const multicallAbi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
]);
const assetAbi = parseAbi(["function asset() view returns (address)"]);
const vault = circleVaultAbi as Abi;

const hex = (n: bigint | number) => `0x${n.toString(16)}`;

export function fakeRpc(opts: {
  circles?: Record<string, FakeCircle>;
  /** Token balances: token -> holder -> amount. A token in `revertTokens` reverts. */
  tokens?: Record<string, Record<string, bigint>>;
  revertTokens?: string[];
  logs?: FakeLog[];
  tip?: bigint;
  /** Throw for every request (RPC down). */
  down?: () => boolean;
}) {
  const circles = Object.fromEntries(
    Object.entries(opts.circles ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const counts = { http: 0, aggregate3: 0, innerCalls: 0, getLogs: 0 };

  function inner(target: Address, data: Hex): { success: boolean; returnData: Hex } {
    counts.innerCalls += 1;
    const fail = { success: false, returnData: "0x" as Hex };
    const t = target.toLowerCase();
    if (t === MULTICALL3.toLowerCase()) {
      const { args } = decodeFunctionData({ abi: multicallAbi, data });
      const c = circles[String(args![0]).toLowerCase()];
      if (!c || c.revert?.includes("getEthBalance")) return fail;
      return {
        success: true,
        returnData: encodeFunctionResult({
          abi: multicallAbi,
          functionName: "getEthBalance",
          result: c.avax,
        }),
      };
    }
    const c = circles[t];
    if (c) {
      const { functionName } = (() => {
        try {
          return decodeFunctionData({ abi: assetAbi, data });
        } catch {
          return decodeFunctionData({ abi: vault, data });
        }
      })();
      if (c.revert?.includes(functionName)) return fail;
      if (functionName === "asset") {
        if (c.noAsset) return fail;
        return {
          success: true,
          returnData: encodeAbiParameters(
            [{ type: "address" }],
            [c.asset ?? "0x0000000000000000000000000000000000000000"],
          ),
        };
      }
      const value = functionName === "totalAssets" ? c.totalAssets : c.loansOutstanding;
      return { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [value]) };
    }
    const token = opts.tokens?.[t];
    if (token) {
      if (opts.revertTokens?.includes(t)) return fail;
      const { args } = decodeFunctionData({ abi: erc20Abi, data });
      const holder = String(args![0]).toLowerCase();
      return {
        success: true,
        returnData: encodeAbiParameters([{ type: "uint256" }], [token[holder] ?? 0n]),
      };
    }
    return fail;
  }

  function answer(req: { id: number; method: string; params: unknown[] }) {
    switch (req.method) {
      case "eth_blockNumber":
        return hex(opts.tip ?? 0n);
      case "eth_chainId":
        return hex(43113);
      case "eth_getLogs": {
        counts.getLogs += 1;
        const f = req.params[0] as { address?: string | string[]; fromBlock: Hex; toBlock: Hex };
        const want = ([] as string[]).concat(f.address ?? []).map((a) => a.toLowerCase());
        const from = BigInt(f.fromBlock);
        const to = BigInt(f.toBlock);
        return (opts.logs ?? [])
          .filter(
            (l) =>
              (want.length === 0 || want.includes(l.address.toLowerCase())) &&
              l.blockNumber >= from &&
              l.blockNumber <= to,
          )
          .map((l) => ({
            address: l.address,
            topics: l.topics,
            data: l.data,
            blockNumber: hex(l.blockNumber),
            logIndex: hex(l.logIndex),
            transactionHash: l.transactionHash,
            blockHash: `0x${"11".repeat(32)}`,
            transactionIndex: "0x0",
            removed: false,
          }));
      }
      case "eth_call": {
        const call = req.params[0] as { to: Address; data: Hex };
        if (call.to.toLowerCase() !== MULTICALL3.toLowerCase()) {
          throw new Error(`unexpected eth_call to ${call.to}`);
        }
        counts.aggregate3 += 1;
        const { args } = decodeFunctionData({ abi: multicallAbi, data: call.data });
        const calls = args![0] as ReadonlyArray<{ target: Address; callData: Hex }>;
        return encodeFunctionResult({
          abi: multicallAbi,
          functionName: "aggregate3",
          result: calls.map((c) => inner(c.target, c.callData)),
        });
      }
      default:
        throw new Error(`unexpected method ${req.method}`);
    }
  }

  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    counts.http += 1;
    if (opts.down?.()) throw new Error("rpc down");
    const body = JSON.parse(String(init?.body));
    const one = (r: { id: number; method: string; params: unknown[] }) => {
      try {
        return { jsonrpc: "2.0", id: r.id, result: answer(r) };
      } catch (e) {
        return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: String(e) } };
      }
    };
    const out = Array.isArray(body) ? body.map(one) : one(body);
    return new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  return { fetcher, counts };
}
