import { expect, test } from "@playwright/test";
import { type Address, toFunctionSelector } from "viem";

import { warpToNextMonth } from "./support/chain";
import { ACCOUNTS } from "./support/env";
import { installFakeCore, rejectNextTx, sentTxs } from "./support/fake-core";
import { amountDue, asWallet, createCircle, vaultWrite } from "./support/vault";
import {
  USDT_UNIT,
  approveUsdt,
  factoryUsdt,
  mintUsdt,
  payAllDueUsdt,
  usdtAllowance,
  usdtBalanceOf,
  vaultView,
} from "./support/usdt";

/**
 * Circles in USDT and the member cap (ADR 0045, 0046). The local chain's factory has the faucet
 * MockUSDT (global-setup.ts), so the create form offers USDT and payments go approve-then-pay.
 */

async function openCreateForm(page: import("@playwright/test").Page) {
  await page.goto("/app/new/");
  await page.getByRole("button", { name: "Connect Core" }).first().click();
  await page.waitForURL("**/app/new/");
  await expect(page.getByLabel("Circle name")).toBeVisible();
}

test.describe("USDT circles and the member cap", () => {
  test("S-E2E-31 start a USDT circle, see the warning, get test USDT and pay an installment in two steps", async ({
    page,
  }) => {
    const erin = ACCOUNTS.erin as Address;
    await installFakeCore(page, erin);
    await openCreateForm(page);

    const name = `Dollar Circle ${Date.now() % 100000}`;
    await page.getByLabel("Circle name").fill(name);
    const usdtRadio = page.getByRole("radio", { name: "USDT" });
    await expect(usdtRadio).toBeEnabled();
    await usdtRadio.check();
    // Plain warning about freezes and AVAX for gas, and every amount in USDT.
    await expect(page.getByTestId("usdt-warning")).toContainText("can freeze any wallet");
    await expect(page.getByTestId("usdt-warning")).toContainText("little AVAX");
    await expect(page.getByLabel("Amount each month (USDT)")).toHaveValue("50");
    await expect(page.getByText(/each pays 50\.00 USDT a month/)).toBeVisible();
    await page.getByRole("button", { name: "Create circle" }).click();

    await page.waitForURL(/\/app\/circle\/\?id=0x[0-9a-fA-F]{40}/);
    const circle = new URL(page.url()).searchParams.get("id") as Address;
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByTestId("asset-badge").first()).toHaveText("USDT");
    expect(String(await vaultView(circle, "asset")).toLowerCase()).toBe(
      (await factoryUsdt()).toLowerCase(),
    );

    // Created on or before the due day, this month is payable now; otherwise the first
    // installment is next month (RT-09). Either way she pays on time, with no late fee.
    const [, , , payableNow] = await amountDue(circle, erin);
    if (!payableNow) await warpToNextMonth();
    // Before getting any USDT the Pay page says so.
    await page.goto(`/app/circle/pay/?id=${circle}`);
    await expect(page.getByTestId("pay-amount")).toContainText("50.00");
    await expect(page.getByTestId("pay-amount")).toContainText("USDT");
    const before = await usdtBalanceOf(erin);
    if (before < 50n * USDT_UNIT) {
      await expect(page.getByText(/this payment needs 50\.00 USDT/)).toBeVisible();
      await mintUsdt(erin, 100n * USDT_UNIT);
      await page.reload();
    }
    const start = await usdtBalanceOf(erin);
    expect(start).toBeGreaterThanOrEqual(50n * USDT_UNIT);

    await expect(page.getByRole("list", { name: "Payment steps" })).toBeVisible();
    await expect(page.getByTestId("step-approve")).toHaveAttribute("data-status", "upcoming");
    // Right after a reload the wallet reconnects and may swallow one click (see S-E2E-03).
    await expect(async () => {
      const pay = page.getByRole("button", { name: "Pay 50.00 USDT" });
      if ((await pay.isVisible()) && (await pay.isEnabled())) await pay.click();
      await expect(page.getByText(/You're all paid up/)).toBeVisible({ timeout: 8000 });
    }).toPass({ timeout: 40_000 });
    await expect(page.getByText(/installment of 50\.00 USDT is in/)).toBeVisible();

    // Exactly the installment left the wallet; the approval covered installment plus both late
    // fees, so 2 USDT of allowance is left and nothing more was taken.
    expect(start - (await usdtBalanceOf(erin))).toBe(50n * USDT_UNIT);
    expect(await usdtAllowance(erin, circle)).toBe(2n * USDT_UNIT);

    // The overview shows money in USDT with the right decimals.
    await page.goto(`/app/circle/?id=${circle}`);
    await expect(page.getByText(/members · 50\.00 USDT a month/)).toBeVisible();
    await expect(page.getByText("50.00").first()).toBeVisible();
  });

  test("S-E2E-32 the member cap must be 3 to 50: 2 and 51 are refused before sending, 50 is created", async ({
    page,
  }) => {
    await installFakeCore(page, ACCOUNTS.alice);
    await openCreateForm(page);
    await page.getByLabel("Circle name").fill(`Big Circle ${Date.now() % 100000}`);
    const cap = page.getByLabel("Most members the circle can have");
    await expect(cap).toHaveValue("12");

    await cap.fill("2");
    await page.getByRole("button", { name: "Create circle" }).click();
    await expect(page.locator("#maxMembers-msg")).toHaveText(/room for at least 3 members/);
    await expect(page).toHaveURL(/\/app\/new\/$/);

    await cap.fill("51");
    await expect(page.locator("#maxMembers-msg")).toHaveText(/at most 50 members/);
    await expect(page.getByTestId("big-circle-note")).toHaveCount(0);

    await cap.fill("50");
    await expect(page.getByTestId("big-circle-note")).toContainText("slower votes");
    await page.getByRole("button", { name: "Create circle" }).click();
    await page.waitForURL(/\/app\/circle\/\?id=0x[0-9a-fA-F]{40}/);
    const circle = new URL(page.url()).searchParams.get("id") as Address;
    expect(Number(await vaultView(circle, "maxMembers"))).toBe(50);
    expect(String(await vaultView(circle, "asset"))).toBe(
      "0x0000000000000000000000000000000000000000",
    );
    await expect(page.getByTestId("asset-badge").first()).toHaveText("AVAX");
  });
});

const APPROVE = toFunctionSelector("approve(address,uint256)");
const CONTRIBUTE = toFunctionSelector("contribute()");
const PAY_INTEREST = toFunctionSelector("payInterest()");
const REPAY = toFunctionSelector("repay(uint256)");

test.describe("USDT loans and two-step retries", () => {
  test("S-E2E-27 in a USDT circle a loan is voted through and paid out in USDT, then interest and the repayment go approve-then-pay", async ({
    browser,
  }) => {
    const ivan = ACCOUNTS.ivan as Address;
    const judy = ACCOUNTS.judy as Address;
    const ken = ACCOUNTS.ken as Address;

    // Setup on the chain: a USDT circle of three founders with month one paid (150 USDT, so the
    // biggest loan is 40% = 60 USDT).
    const i = await asWallet(browser, ivan);
    const circle = await createCircle(i, {
      name: `Dollar Loans ${Date.now() % 100000}`,
      founders: [judy, ken],
      asset: "USDT",
    });
    await vaultWrite(circle, judy, "acceptInvite");
    await vaultWrite(circle, ken, "acceptInvite");
    await warpToNextMonth(2);
    for (const who of [ivan, judy, ken]) await payAllDueUsdt(circle, who);

    // Ivan asks for 50 USDT; everything in the dialog is in USDT.
    await i.goto(`/app/circle/loans/?id=${circle}`);
    await expect(i.getByTestId("no-loan")).toBeVisible();
    await i.getByRole("button", { name: "Ask for a loan" }).click();
    const ask = i.getByRole("dialog", { name: "Ask for a loan" });
    await expect(ask.getByText(/You can ask for up to \d+\.\d\d USDT right now\./)).toBeVisible();
    await ask.getByLabel("Amount in USDT").fill("50");
    await expect(ask.getByText(/0\.50 USDT a month/)).toBeVisible();
    await ask.getByRole("button", { name: "Ask the circle" }).click();
    await expect(i.getByText(/Loan request sent/)).toBeVisible();
    await expect(i.getByTestId("my-request").getByText("USDT asked for")).toBeVisible();

    const beforeLoan = await usdtBalanceOf(ivan);
    // Judy and Ken vote yes in their own browsers; the second yes pays out in USDT.
    for (const who of [judy, ken]) {
      const p = await asWallet(browser, who);
      await p.goto(`/app/circle/votes/?id=${circle}`);
      const card = p.getByTestId("loan-request-card");
      await expect(card.getByRole("heading", { name: /50\.00 USDT for/ })).toBeVisible();
      await card.getByRole("button", { name: "Vote yes" }).click();
      await expect(p.getByText("Vote counted: yes.")).toBeVisible();
      await p.context().close();
    }
    expect((await usdtBalanceOf(ivan)) - beforeLoan).toBe(50n * USDT_UNIT);

    await i.reload();
    const panel = i.getByTestId("my-loan");
    await expect(panel.getByTestId("loan-outstanding")).toContainText("50.00");
    await expect(panel.getByTestId("loan-outstanding")).toContainText("USDT");

    // A month on, 1% interest is due: approve exactly 0.50 USDT, then pay it.
    await warpToNextMonth(2);
    await i.reload();
    await expect(panel.getByTestId("interest-now")).toHaveText("0.50 USDT");
    const beforeInterest = await usdtBalanceOf(ivan);
    await expect(async () => {
      const pay = panel.getByRole("button", { name: "Pay interest 0.50 USDT" });
      if ((await pay.isVisible()) && (await pay.isEnabled())) await pay.click();
      await expect(i.getByText("Interest paid: 0.50 USDT. Thank you.")).toBeVisible({
        timeout: 8000,
      });
    }).toPass({ timeout: 40_000 });
    await expect(panel.getByTestId("step-approve")).toHaveAttribute("data-status", "done");
    await expect(panel.getByTestId("step-pay")).toHaveAttribute("data-status", "done");
    await expect(panel.getByTestId("interest-now")).toHaveText("0.00 USDT");
    expect(beforeInterest - (await usdtBalanceOf(ivan))).toBe(USDT_UNIT / 2n);
    // Interest approves the exact amount, so nothing is left approved.
    expect(await usdtAllowance(ivan, circle)).toBe(0n);

    // Repay in full. The interest came out of the loan money, so 49.50 USDT is short: the app
    // says so before asking the wallet for anything. He tops up and repays: approve 50 USDT,
    // then repay(50 USDT).
    await panel.getByRole("button", { name: "Repay", exact: true }).click();
    const repay = i.getByRole("dialog", { name: "Repay your loan" });
    const repayButton = repay.getByRole("button", { name: "Repay 50.00 USDT" });
    await repayButton.click();
    await expect(
      repay.getByText("Your wallet has 49.50 USDT, but this payment needs 50.00 USDT", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(repay.getByTestId("step-approve")).toHaveAttribute("data-status", "failed");
    await mintUsdt(ivan, 10n * USDT_UNIT);
    await repayButton.click();
    await expect(i.getByText(/Loan repaid in full/)).toBeVisible();
    await expect(i.getByTestId("no-loan")).toBeVisible();
    expect(await usdtBalanceOf(ivan)).toBe(
      beforeInterest + 10n * USDT_UNIT - 50n * USDT_UNIT - USDT_UNIT / 2n,
    );
    expect(await usdtAllowance(ivan, circle)).toBe(0n);
    // Since the last reload: two wallet prompts for the interest, two for the repayment.
    const sent = (await sentTxs(i)).map((t) => t.selector);
    expect(sent).toEqual([APPROVE, PAY_INTEREST, APPROVE, REPAY]);

    // The activity feed tells the story in USDT under the Loans filter.
    await i.goto(`/app/circle/activity/?id=${circle}`);
    await i.getByRole("button", { name: "Loans" }).click();
    await expect(i).toHaveURL(/type=loan/);
    await expect(i.getByText(/repaid their loan in full: 50\.00 USDT/)).toBeVisible();
    await expect(i.getByText(/paid 0\.50 USDT of loan interest/)).toBeVisible();
  });

  test("S-E2E-28 approve goes through but the member rejects the pay step: a plain failed state, and the retry pays without a second approve", async ({
    page,
  }) => {
    const lena = ACCOUNTS.lena as Address;
    await installFakeCore(page, lena);
    await openCreateForm(page);
    await page.getByLabel("Circle name").fill(`Retry Circle ${Date.now() % 100000}`);
    await page.getByRole("radio", { name: "USDT" }).check();
    await page.getByRole("button", { name: "Create circle" }).click();
    await page.waitForURL(/\/app\/circle\/\?id=0x[0-9a-fA-F]{40}/);
    const circle = new URL(page.url()).searchParams.get("id") as Address;

    const [, , , payableNow] = await amountDue(circle, lena);
    if (!payableNow) await warpToNextMonth();
    await mintUsdt(lena, 100n * USDT_UNIT);
    // A leftover allowance that doesn't cover the payment: the app approves the new amount
    // straight over it (no reset to 0 first; Avalanche USDt allows that, ADR 0059).
    await approveUsdt(lena, circle, USDT_UNIT);
    const start = await usdtBalanceOf(lena);

    await page.goto(`/app/circle/pay/?id=${circle}`);
    const pay = page.getByRole("button", { name: "Pay 50.00 USDT" });
    await expect(pay).toBeEnabled();
    // The wallet reconnects after load and may swallow the first click (see S-E2E-03): retry the
    // click until the approve has gone out.
    await rejectNextTx(page, CONTRIBUTE);
    await expect(async () => {
      if ((await pay.isVisible()) && (await pay.isEnabled())) await pay.click();
      await expect(page.getByTestId("step-pay")).toHaveAttribute("data-status", "failed", {
        timeout: 8000,
      });
    }).toPass({ timeout: 40_000 });

    // Plain failed state: approve done, pay failed, nothing taken, the allowance now covers it.
    await expect(page.getByTestId("step-approve")).toHaveAttribute("data-status", "done");
    await expect(page.getByText("You cancelled this in Core. Nothing was sent.")).toBeVisible();
    await expect(page.getByText(/You're all paid up/)).toHaveCount(0);
    expect(await usdtBalanceOf(lena)).toBe(start);
    expect(await usdtAllowance(lena, circle)).toBe(52n * USDT_UNIT);
    expect(await sentTxs(page)).toEqual([
      { to: (await factoryUsdt()).toLowerCase(), selector: APPROVE, rejected: false },
      { to: circle.toLowerCase(), selector: CONTRIBUTE, rejected: true },
    ]);

    // Try again: the allowance already covers it, so the wallet is asked only to pay.
    await pay.click();
    await expect(page.getByText(/You're all paid up/)).toBeVisible();
    expect(start - (await usdtBalanceOf(lena))).toBe(50n * USDT_UNIT);
    expect(await usdtAllowance(lena, circle)).toBe(2n * USDT_UNIT);
    expect((await sentTxs(page)).map((t) => t.selector)).toEqual([APPROVE, CONTRIBUTE, CONTRIBUTE]);
  });
});
