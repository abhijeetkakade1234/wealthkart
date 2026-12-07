import { expect, type Page, test } from "@playwright/test";
import type { Address } from "viem";

import { balanceOf, rpc, warpToNextMonth } from "./support/chain";
import { ACCOUNTS, CHAIN_ID, INDEXER_URL } from "./support/env";
import { installFakeCore } from "./support/fake-core";
import { installFakePush } from "./support/push";
import { USDT_UNIT, usdtBalanceOf } from "./support/usdt";
import { amountDue, asWallet, createCircle, payAllDue, vaultWrite } from "./support/vault";

/**
 * Fuji dress rehearsal smoke (ADR 0061), the docs/deploy.md step 7 checklist as a test. Runs only
 * from `pnpm rehearse:fuji` (playwright.rehearsal.config.ts): the factory was deployed by the
 * real forge script on a fork of Fuji, the indexer runs from a filled copy of the real
 * wrangler.toml, and the site is the Pages-style build (NEXT_PUBLIC_NETWORK=fuji). The steps
 * share one AVAX circle, so they run in order.
 */
test.describe.configure({ mode: "serial" });

const AVAX = 10n ** 18n;
const alice = ACCOUNTS.alice as Address;
const bob = ACCOUNTS.bob as Address;
const carol = ACCOUNTS.carol as Address;
let circle: Address;
let usdtCircle: Address;

interface Health {
  chainId: number;
  indexedTo: string | null;
  push: boolean;
}
async function health(): Promise<Health> {
  const res = await fetch(`${INDEXER_URL}/v1/health`);
  expect(res.ok).toBe(true);
  return (await res.json()) as Health;
}
const blockNumber = async () => BigInt(await rpc<string>("eth_blockNumber"));

/** Clicks once more only while `done` hasn't happened (a reconnect can swallow a click). */
async function clickUntil(page: Page, name: RegExp | string, done: RegExp) {
  await expect(async () => {
    const button = page.getByRole("button", { name });
    if ((await button.isVisible()) && (await button.isEnabled())) await button.click();
    await expect(page.getByText(done).first()).toBeVisible({ timeout: 8000 });
  }).toPass({ timeout: 60_000 });
}

test.describe("Fuji rehearsal @rehearsal", () => {
  test("S-REH-01 the Fuji build signs in with Core and doesn't ask to switch networks", async ({
    browser,
  }) => {
    const h = await health();
    expect(h.chainId).toBe(CHAIN_ID);
    const a = await asWallet(browser, alice);
    await expect(a.getByText(/wrong network/i)).toHaveCount(0);
    await expect(a.getByRole("button", { name: "Switch to Avalanche" })).toHaveCount(0);
    await a.context().close();
  });

  test("S-REH-02 create an AVAX circle; a second wallet accepts the invite from the circle link", async ({
    browser,
  }) => {
    const a = await asWallet(browser, alice);
    circle = await createCircle(a, {
      name: `Rehearsal ${Date.now() % 100000}`,
      founders: [bob, carol],
    });
    await expect(a.getByText(/^1 members/)).toBeVisible();

    const b = await asWallet(browser, bob);
    await b.goto(`/app/join/?id=${circle}`);
    await expect(b.getByText("You've been invited as a founder.")).toBeVisible();
    await b.getByRole("button", { name: "Accept invite" }).click();
    await expect(b.getByText(/You're a member of/)).toBeVisible();
    // The third founder accepts from the chain, so loans have two voters.
    await vaultWrite(circle, carol, "acceptInvite");

    await a.reload();
    await expect(a.getByText(/^3 members/)).toBeVisible();
    await a.context().close();
    await b.context().close();
  });

  test("S-REH-03 next month each member pays the installment", async ({ browser }) => {
    await warpToNextMonth(2);
    const a = await asWallet(browser, alice);
    await a.goto(`/app/circle/pay/?id=${circle}`);
    await clickUntil(a, /^Pay .* AVAX$/, /You're all paid up/);
    for (const who of [bob, carol]) await payAllDue(circle, who);
    await a.context().close();
  });

  test("S-REH-04 a loan request is voted through from two other wallets and the AVAX arrives", async ({
    browser,
  }) => {
    const a = await asWallet(browser, alice);
    await a.goto(`/app/circle/loans/?id=${circle}`);
    await expect(a.getByTestId("no-loan")).toBeVisible();
    await a.getByRole("button", { name: "Ask for a loan" }).click();
    const dialog = a.getByRole("dialog", { name: "Ask for a loan" });
    await dialog.getByLabel("Amount in AVAX").fill("0.5");
    await dialog.getByRole("button", { name: "Ask the circle" }).click();
    await expect(a.getByText(/Loan request sent/)).toBeVisible();

    const before = await balanceOf(alice);
    for (const who of [bob, carol]) {
      const p = await asWallet(browser, who);
      await p.goto(`/app/circle/votes/?id=${circle}`);
      const card = p.getByTestId("loan-request-card");
      await expect(card.getByRole("heading", { name: /0\.50 AVAX for/ })).toBeVisible();
      await card.getByRole("button", { name: "Vote yes" }).click();
      await expect(p.getByText("Vote counted: yes.")).toBeVisible();
      await p.context().close();
    }
    expect((await balanceOf(alice)) - before).toBe(AVAX / 2n);
    await a.reload();
    await expect(a.getByTestId("my-loan").getByTestId("loan-outstanding")).toContainText("0.50");
    await a.context().close();
  });

  test("S-REH-05 a member asks to leave and sees the notice period", async ({ browser }) => {
    const b = await asWallet(browser, bob);
    await b.goto(`/app/circle/?id=${circle}`);
    const leave = b.getByRole("region", { name: "Leaving the circle" });
    await leave.getByRole("button", { name: "Leave this circle" }).click();
    await b
      .getByRole("dialog", { name: "Leave this circle?" })
      .getByRole("button", { name: "Yes, ask to leave" })
      .click();
    await expect(b.getByText(/You asked to leave/).first()).toBeVisible();
    await expect(b.getByTestId("exit-status").getByText("Notice period")).toBeVisible();
    await b.context().close();
  });

  test("S-REH-06 a USDT circle: the faucet token from the deploy gives test USDT and the member pays in USDT", async ({
    browser,
  }) => {
    const a = await asWallet(browser, alice);
    await a.goto("/app/new/");
    await a.getByLabel("Circle name").fill(`Rehearsal USDT ${Date.now() % 100000}`);
    const usdtRadio = a.getByRole("radio", { name: "USDT" });
    await expect(usdtRadio).toBeEnabled();
    await usdtRadio.check();
    await a.getByRole("button", { name: "Create circle" }).click();
    await a.waitForURL(/\/app\/circle\/\?id=0x[0-9a-fA-F]{40}/);
    usdtCircle = new URL(a.url()).searchParams.get("id") as Address;
    await expect(a.getByTestId("asset-badge").first()).toHaveText("USDT");

    const [, , , payableNow] = await amountDue(usdtCircle, alice);
    if (!payableNow) await warpToNextMonth();
    await a.goto(`/app/circle/pay/?id=${usdtCircle}`);
    const faucet = a.getByTestId("test-usdt-faucet");
    await expect(faucet).toContainText("no value");
    const start = await usdtBalanceOf(alice);
    await expect(async () => {
      const button = faucet.getByRole("button", { name: "Get test USDT" });
      const minted = (await usdtBalanceOf(alice)) > start;
      if (!minted && (await button.isEnabled())) await button.click();
      await expect(a.getByText(/Added 1,000\.00 test USDT/)).toBeVisible({ timeout: 8000 });
    }).toPass({ timeout: 60_000 });
    await expect.poll(() => usdtBalanceOf(alice)).toBe(start + 1_000n * USDT_UNIT);

    await clickUntil(a, "Pay 50.00 USDT", /You're all paid up/);
    expect(start + 1_000n * USDT_UNIT - (await usdtBalanceOf(alice))).toBe(50n * USDT_UNIT);
    await a.context().close();
  });

  test("S-REH-07 the indexer catches up from FROM_BLOCK and the activity feed shows the history", async ({
    browser,
  }) => {
    const target = await blockNumber();
    // CONFIRMATIONS = 1 in wrangler.toml: the indexer stays one block behind the tip.
    await expect
      .poll(async () => BigInt((await health()).indexedTo ?? "0"), { timeout: 120_000 })
      .toBeGreaterThanOrEqual(target - 1n);

    const logs = await fetch(`${INDEXER_URL}/v1/circles/${circle}/logs`);
    const body = (await logs.json()) as { known: boolean; logs: unknown[] };
    expect(body.known).toBe(true);
    expect(body.logs.length).toBeGreaterThan(0);

    const a = await asWallet(browser, alice);
    await a.goto(`/app/circle/activity/?id=${circle}`);
    const items = a.getByTestId("activity-item");
    await expect(items.filter({ hasText: "joined the circle." })).toHaveCount(3);
    await expect(items.filter({ hasText: /received a loan of 0\.50 AVAX/ })).toHaveCount(1);
    await expect(items.filter({ hasText: /on time\./ })).toHaveCount(3);
    await expect(items.first().getByRole("link", { name: /Snowtrace/ })).toHaveAttribute(
      "href",
      /testnet\.snowtrace\.io\/tx\/0x/,
    );
    await a.context().close();
  });

  test("S-REH-08 reminders are offered: the VAPID key reached the build and the indexer", async ({
    browser,
  }) => {
    expect((await health()).push).toBe(true);
    // Headless Chromium has no real push service, so the browser side is mocked like S-E2E-34.
    // Without the VAPID key in the build the card would say reminders aren't set up instead.
    const context = await browser.newContext();
    const a = await context.newPage();
    await installFakeCore(a, alice);
    await installFakePush(a, { endpoint: "https://push.invalid/rehearsal" });
    await a.goto(`/app/circle/?id=${circle}`);
    await a.getByRole("button", { name: "Connect Core" }).first().click();
    const card = a.getByRole("region", { name: "Reminders for this circle" });
    await expect(card.getByRole("button", { name: "Turn on reminders" })).toBeVisible();
    await expect(card.getByText(/Reminders aren.t set up on this site/)).toHaveCount(0);
    await context.close();
  });
});
