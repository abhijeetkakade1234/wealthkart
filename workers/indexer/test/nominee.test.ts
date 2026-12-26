import { circleFactoryAbi, circleVaultAbi } from "@wealthkart/sdk";
import { type Abi, type Address, encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { handle } from "../src/api";
import { viemReader } from "../src/chain";
import { type Config, indexStep } from "../src/indexer";
import { type FakeLog, fakeRpc } from "./fake-rpc";
import { memoryDb } from "./sqlite-d1";

const FACTORY = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const CIRCLE = "0x1111111111111111111111111111111111111111";
const CAROL = "0x3333333333333333333333333333333333333333";
const GINA = "0x6666666666666666666666666666666666666666";
const ZERO = "0x0000000000000000000000000000000000000000";

const cfg: Config = {
  chainId: 43113,
  factory: FACTORY,
  fromBlock: 1n,
  chunk: 50n,
  confirmations: 0n,
};

/** Encodes one event the way the chain would log it. */
function eventLog(
  abi: Abi,
  address: Address,
  eventName: string,
  args: Record<string, unknown>,
  blockNumber: bigint,
): FakeLog {
  const item = abi.find((x) => x.type === "event" && x.name === eventName) as unknown as {
    inputs: Array<{ name: string; type: string; indexed?: boolean }>;
  };
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const plain = item.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    plain.map((i) => ({ type: i.type })),
    plain.map((i) => args[i.name]),
  );
  return {
    address,
    topics,
    data,
    blockNumber,
    logIndex: 0,
    transactionHash: `0x${blockNumber.toString(16).padStart(64, "0")}`,
  };
}

const vault = circleVaultAbi as Abi;

describe("nominee events (ADR 0056, 0058)", () => {
  it("S-IDX-08 every backup wallet event is decoded, stored and served with its arguments", async () => {
    const logs: FakeLog[] = [
      eventLog(
        circleFactoryAbi as Abi,
        FACTORY,
        "CircleCreated",
        { circle: CIRCLE, creator: CAROL, invitedFounders: 0n },
        2n,
      ),
      eventLog(vault, CIRCLE, "NomineeSet", { member: CAROL, nominee: GINA }, 3n),
      eventLog(
        vault,
        CIRCLE,
        "NomineeClaimRequested",
        { requestId: 4n, member: CAROL, nominee: GINA, deadline: 1_800_000_000n, eligible: 2n },
        4n,
      ),
      eventLog(
        vault,
        CIRCLE,
        "NomineeClaimApproved",
        { member: CAROL, nominee: GINA, maturesAt: 1_802_592_000n, feeBps: 0n },
        5n,
      ),
      eventLog(vault, CIRCLE, "NomineeClaimCancelled", { member: CAROL, nominee: GINA }, 6n),
      eventLog(
        vault,
        CIRCLE,
        "NomineePaid",
        { member: CAROL, nominee: GINA, payout: 10n ** 18n },
        7n,
      ),
      eventLog(vault, CIRCLE, "NomineeSet", { member: CAROL, nominee: ZERO }, 8n),
    ];
    const rpc = fakeRpc({ logs, tip: 10n });
    const chain = viemReader("http://rpc", FACTORY, rpc.fetcher);
    const db = memoryDb();
    await indexStep(db, chain, cfg, 5);

    const res = await handle(new Request(`https://x/v1/circles/${CIRCLE}/logs`), db, chain, cfg, 0);
    const body = (await res.json()) as {
      logs: Array<{ eventName: string; args: Record<string, unknown> }>;
    };
    expect(body.logs.map((l) => l.eventName)).toEqual([
      "NomineeSet",
      "NomineeClaimRequested",
      "NomineeClaimApproved",
      "NomineeClaimCancelled",
      "NomineePaid",
      "NomineeSet",
    ]);
    const [set, asked, approved, , paid, cleared] = body.logs;
    expect(String(set!.args.nominee).toLowerCase()).toBe(GINA);
    expect(asked!.args).toMatchObject({ requestId: { $n: "4" }, eligible: { $n: "2" } });
    expect(approved!.args).toMatchObject({ maturesAt: { $n: "1802592000" } });
    expect(paid!.args).toMatchObject({ payout: { $n: String(10n ** 18n) } });
    expect(cleared!.args.nominee).toBe(ZERO);
  });
});
