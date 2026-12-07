import { describe, expect, it } from "vitest";

import type { DecodedLog } from "@/lib/events";
import { filterFeed, toFeed } from "@/lib/feed";

const ALICE = "0xAaaa000000000000000000000000000000000001";
const CAROL = "0xCccc000000000000000000000000000000000003";
const ZERO = "0x0000000000000000000000000000000000000000";
const AVAX = 10n ** 18n;
const DEC_2026 = 24323n;

let n = 0;
const log = (eventName: string, args: Record<string, unknown>): DecodedLog => {
  n += 1;
  return {
    eventName,
    args,
    blockNumber: BigInt(n),
    logIndex: 0,
    transactionHash: `0xtx${n}` as `0x${string}`,
  };
};

const logs: DecodedLog[] = [
  log("MemberAdded", { member: ALICE, joinPeriod: DEC_2026 }),
  log("Contributed", {
    member: ALICE,
    period: DEC_2026,
    installment: AVAX / 2n,
    lateFees: 0n,
    sharesMinted: 1n,
  }),
  log("JoinRequested", {
    requestId: 1n,
    applicant: CAROL,
    invitedBy: ALICE,
    displayName: "Carol_C",
    deadline: 0n,
    eligible: 1n,
  }),
  log("Voted", { requestId: 1n, voter: ALICE, support: true }),
  log("RequestClosed", { requestId: 1n, kind: 0, status: 2 }),
  log("Contributed", {
    member: CAROL,
    period: DEC_2026 + 1n,
    installment: AVAX / 2n,
    lateFees: AVAX / 100n,
    sharesMinted: 1n,
  }),
  log("SomethingElse", {}),
];
const names = (a: string) => (a.toLowerCase() === ALICE.toLowerCase() ? "Alice" : "0xCccc…0003");

describe("activity feed (D7)", () => {
  const feed = toFeed(logs);

  it("S-ACT-05 turns every known event into a plain sentence, newest first", () => {
    expect(feed.map((f) => f.text(names))).toEqual([
      "0xCccc…0003 paid January 2027: 0.50 AVAX plus 0.01 AVAX in late fees.",
      "Vote closed: Carol_C is in.",
      "Alice voted yes on letting Carol_C join.",
      "Carol_C asked to join, invited by Alice.",
      "Alice paid December 2026: 0.50 AVAX, on time.",
      "Alice joined the circle.",
    ]);
    expect(feed[0]!.tx).toBe("0xtx6");
  });

  it("S-ACT-05 filters by type and searches names, addresses and transactions", () => {
    expect(filterFeed(feed, "payment", "", names)).toHaveLength(2);
    expect(filterFeed(feed, "vote", "", names)).toHaveLength(3);
    expect(filterFeed(feed, "all", "alice", names)).toHaveLength(4);
    expect(filterFeed(feed, "all", "0xtx4", names)).toHaveLength(1);
    expect(filterFeed(feed, "member", "nobody", names)).toHaveLength(0);
  });

  it("S-ACT-05 a join with no inviter and a dormant vote read plainly", () => {
    const f = toFeed([
      log("JoinRequested", {
        requestId: 2n,
        applicant: CAROL,
        invitedBy: ZERO,
        displayName: "",
        deadline: 0n,
        eligible: 1n,
      }),
      log("DormantProposed", {
        requestId: 3n,
        member: CAROL,
        proposer: ALICE,
        periodsOverdue: 3n,
        deadline: 0n,
        eligible: 1n,
      }),
      log("RequestClosed", { requestId: 3n, kind: 1, status: 2 }),
    ]);
    expect(f.map((x) => x.text(names))).toEqual([
      "Vote closed: 0xCccc…0003's payments are paused.",
      "Alice asked the circle to pause 0xCccc…0003's payments (marked dormant).",
      "0xCccc…0003 asked to join.",
    ]);
  });

  it("S-WEB-60 loan events read as plain sentences and filter as Loans", () => {
    const f = toFeed([
      log("LoanRequested", {
        requestId: 1n,
        borrower: ALICE,
        guarantor: CAROL,
        amount: AVAX / 2n,
        medical: false,
        deadline: 0n,
        eligible: 2n,
      }),
      log("GuaranteeAccepted", { requestId: 1n, borrower: ALICE, guarantor: CAROL }),
      log("LoanVoted", { requestId: 1n, voter: CAROL, support: true }),
      log("LoanDisbursed", { requestId: 1n, borrower: ALICE, amount: AVAX / 2n, period: DEC_2026 }),
      log("InterestPaid", {
        borrower: ALICE,
        interest: AVAX / 200n,
        fees: AVAX / 100n,
        throughPeriod: DEC_2026,
      }),
      log("LoanRepaid", {
        borrower: ALICE,
        principal: AVAX / 4n,
        minInterest: 0n,
        remaining: AVAX / 4n,
      }),
      log("LoanDefaulted", { borrower: ALICE, guarantor: CAROL, overdueMonths: 2n }),
      log("LoanCured", { borrower: ALICE }),
      log("LoanRepaid", {
        borrower: ALICE,
        principal: AVAX / 4n,
        minInterest: AVAX / 200n,
        remaining: 0n,
      }),
      log("LoanRequested", {
        requestId: 2n,
        borrower: CAROL,
        guarantor: ZERO,
        amount: AVAX / 10n,
        medical: true,
        deadline: 0n,
        eligible: 2n,
      }),
      log("LoanRequestClosed", { requestId: 2n, kind: 0, status: 5 }),
      log("SettleProposed", {
        requestId: 3n,
        borrower: CAROL,
        proposer: ALICE,
        deadline: 0n,
        eligible: 1n,
      }),
      log("LoanVoted", { requestId: 3n, voter: ALICE, support: true }),
      log("LoanRequestClosed", { requestId: 3n, kind: 1, status: 2 }),
      log("LoanSettled", {
        borrower: CAROL,
        guarantor: ALICE,
        fromBorrower: AVAX / 10n,
        fromGuarantor: AVAX / 20n,
        writtenOff: AVAX / 100n,
      }),
    ]);
    expect(f.map((x) => x.text(names)).reverse()).toEqual([
      "Alice asked for a loan of 0.50 AVAX, with 0xCccc…0003 as guarantor.",
      "0xCccc…0003 agreed to back Alice's loan.",
      "0xCccc…0003 voted yes on Alice's loan.",
      "Alice received a loan of 0.50 AVAX.",
      "Alice paid 0.0050 AVAX of loan interest plus 0.01 AVAX in late fees.",
      "Alice repaid 0.25 AVAX of their loan. 0.25 AVAX left.",
      "Alice's loan was marked as defaulted. Alice and guarantor 0xCccc…0003 are frozen until it's paid.",
      "Alice caught up on their loan, so the default is lifted.",
      "Alice repaid their loan in full: 0.25 AVAX plus 0.0050 AVAX for the minimum month of interest.",
      "0xCccc…0003 asked for a medical loan of 0.10 AVAX.",
      "0xCccc…0003's loan request was withdrawn.",
      "Alice asked the circle to settle 0xCccc…0003's defaulted loan from their savings.",
      "Alice voted yes on settling 0xCccc…0003's loan.",
      "0xCccc…0003's defaulted loan was settled: 0.10 AVAX from their savings and 0.05 AVAX from Alice's. 0.01 AVAX couldn't be covered and is shared by everyone.",
    ]);
    expect(f.every((x) => x.kind === "loan")).toBe(true);
    expect(filterFeed(f, "loan", "", names)).toHaveLength(f.length);
    expect(filterFeed(f, "payment", "", names)).toHaveLength(0);
  });

  it("S-WEB-60 a loan that didn't go ahead says why", () => {
    const req = (id: bigint) =>
      log("LoanRequested", {
        requestId: id,
        borrower: ALICE,
        guarantor: ZERO,
        amount: AVAX,
        medical: false,
        deadline: 0n,
        eligible: 2n,
      });
    const f = toFeed([
      req(1n),
      log("LoanRequestClosed", { requestId: 1n, kind: 0, status: 3 }),
      req(2n),
      log("LoanRequestClosed", { requestId: 2n, kind: 0, status: 4 }),
      req(3n),
      log("LoanRequestClosed", { requestId: 3n, kind: 0, status: 6 }),
      log("LoanRequestClosed", { requestId: 9n, kind: 0, status: 2 }),
    ]);
    const lines = f.map((x) => x.text(names));
    expect(lines).toContain("Alice's loan request didn't pass.");
    expect(lines).toContain("Alice's loan request ran out of time before enough members voted.");
    expect(lines.some((l) => /passed but couldn't be paid out/.test(l))).toBe(true);
    // An approved close is told by LoanDisbursed instead.
    expect(f).toHaveLength(6);
  });

  it("S-ACT-06 backup wallet events read as plain sentences, and the claim vote names whose share it is", () => {
    const GINA = "0x6666000000000000000000000000000000000006";
    const who = (a: string) =>
      a.toLowerCase() === GINA.toLowerCase() ? "Gina" : a === CAROL ? "CarolK" : names(a);
    const f = toFeed([
      log("NomineeSet", { member: CAROL, nominee: GINA }),
      log("NomineeClaimRequested", {
        requestId: 7n,
        member: CAROL,
        nominee: GINA,
        deadline: 0n,
        eligible: 2n,
      }),
      log("Voted", { requestId: 7n, voter: ALICE, support: true }),
      log("RequestClosed", { requestId: 7n, kind: 2, status: 2 }),
      log("NomineeClaimApproved", {
        member: CAROL,
        nominee: GINA,
        maturesAt: 1_800_000_000n,
        feeBps: 0n,
      }),
      log("NomineePaid", { member: CAROL, nominee: GINA, payout: AVAX }),
      log("NomineeClaimCancelled", { member: CAROL, nominee: GINA }),
      log("RequestClosed", { requestId: 8n, kind: 2, status: 3 }),
      log("NomineeSet", { member: CAROL, nominee: ZERO }),
    ]);
    expect(f.map((x) => x.text(who))).toEqual([
      "CarolK removed their backup wallet.",
      "A backup wallet claim closed: rejected.",
      "CarolK cancelled the claim on their share, so it stays theirs.",
      "CarolK's share of 1.00 AVAX was paid to their backup wallet Gina.",
      "Vote closed: CarolK's share goes to Gina after the notice period, unless CarolK cancels.",
      "Alice voted yes on paying CarolK's share to their backup wallet.",
      "Gina, the backup wallet CarolK named, asked the circle for CarolK's share.",
      "CarolK named Gina as their backup wallet.",
    ]);
    // A passed claim is told once (by NomineeClaimApproved), not again by RequestClosed.
    expect(f).toHaveLength(8);
    // The backup wallet is searchable, and claim steps sit under Votes and Members.
    expect(filterFeed(f, "all", "gina", who)).toHaveLength(5);
    expect(filterFeed(f, "vote", "", who)).toHaveLength(4);
  });

  it("S-ACT-06 a claim vote that fails or runs out of time says so", () => {
    const f = toFeed([
      log("NomineeClaimRequested", {
        requestId: 4n,
        member: CAROL,
        nominee: ALICE,
        deadline: 0n,
        eligible: 2n,
      }),
      log("RequestClosed", { requestId: 4n, kind: 2, status: 3 }),
      log("NomineeClaimRequested", {
        requestId: 5n,
        member: CAROL,
        nominee: ALICE,
        deadline: 0n,
        eligible: 2n,
      }),
      log("Voted", { requestId: 5n, voter: ALICE, support: false }),
      log("RequestClosed", { requestId: 5n, kind: 2, status: 4 }),
      log("RequestClosed", { requestId: 5n, kind: 2, status: 5 }),
    ]);
    const lines = f.map((x) => x.text(names));
    expect(lines).toContain(
      "Vote closed: the circle chose not to pay 0xCccc…0003's share to their backup wallet.",
    );
    expect(lines).toContain(
      "Vote closed: time ran out before enough members voted on the claim for 0xCccc…0003's share.",
    );
    expect(lines).toContain("Alice voted no on paying 0xCccc…0003's share to their backup wallet.");
    // A cancelled claim vote is told by NomineeClaimCancelled.
    expect(f).toHaveLength(5);
  });
});
