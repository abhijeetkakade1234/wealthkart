import { expect, test } from "@playwright/test";

import { warpToNextMonth } from "./support/chain";
import { ACCOUNTS } from "./support/env";
import { installFakeCore } from "./support/fake-core";

test.describe("create a circle and pay", () => {
  test.beforeEach(async ({ page }) => {
    await installFakeCore(page, ACCOUNTS.alice);
  });

  test("S-E2E-02 connect Core and see the portfolio", async ({ page }) => {
    await page.goto("/app/");
    await page.getByRole("button", { name: "Connect Core" }).first().click();
    await expect(page.getByRole("heading", { name: "Your circles" })).toBeVisible();
  });

  test("S-E2E-03 start a circle, first month rule, pay the installment", async ({ page }) => {
    const name = `E2E Circle ${Date.now() % 100000}`;
    await page.goto("/app/new/");
    await page.getByRole("button", { name: "Connect Core" }).first().click();
    // Signed-out visitors go through /login and come back here (S-E2E-08).
    await page.waitForURL("**/app/new/");
    await page.getByLabel("Circle name").fill(name);
    await page.getByRole("button", { name: "Create circle" }).click();

    await page.waitForURL(/\/app\/circle\/\?id=0x[0-9a-fA-F]{40}/);
    await expect(page.getByRole("heading", { name })).toBeVisible();

    await page
      .getByRole("navigation", { name: "Main" })
      .first()
      .getByRole("link", { name: "Pay" })
      .click();
    // Started after this month's due moment, so the first installment is next month (RT-09).
    // Chain time may already be past the due day; either way, next month is payable after a warp.
    await warpToNextMonth();
    await page.reload();
    // Right after a reload the wallet reconnects and React may swap the button node, which can
    // swallow one click (seen 2 in 4 runs). Retry until the payment starts; a second payment is
    // impossible because the button disappears and advance payments revert.
    await expect(async () => {
      const pay = page.getByRole("button", { name: /^Pay .* AVAX$/ });
      if (await pay.isVisible()) await pay.click();
      await expect(page.getByText(/You're all paid up/)).toBeVisible({ timeout: 4000 });
    }).toPass({ timeout: 20_000 });
  });

  test("S-E2E-14 a circle name that looks like a web address is refused before anything is sent", async ({
    page,
  }) => {
    await page.goto("/app/new/");
    await page.getByRole("button", { name: "Connect Core" }).first().click();
    await page.waitForURL("**/app/new/");
    await page.getByLabel("Circle name").fill("Claim refund: wealthkart-help.app");
    await page.getByRole("button", { name: "Create circle" }).click();
    // The message shows under the field and again in the list of fields to fix.
    await expect(page.locator("#name-msg")).toHaveText(/can't contain web addresses or dots/);
    await expect(page.getByTestId("fix-list")).toContainText("Circle name");
    await expect(page).toHaveURL(/\/app\/new\/$/);
  });

  test("S-E2E-56 the create form stars required fields, says what's missing and lines up its inputs", async ({
    page,
  }) => {
    await page.goto("/app/new/");
    await page.getByRole("button", { name: "Connect Core" }).first().click();
    await page.waitForURL("**/app/new/");

    // Inputs side by side sit at the same height and size, whatever hints sit under them.
    for (const [a, b] of [
      ["installment", "dueDay"],
      ["secondFeeDay", "holidays"],
      ["dormantAfter", "minPaidToVote"],
      ["interestPct", "kMultiplier"],
    ]) {
      const ra = await page.locator(`#${a}`).boundingBox();
      const rb = await page.locator(`#${b}`).boundingBox();
      expect(Math.abs(ra!.y - rb!.y), `${a} vs ${b} top`).toBeLessThanOrEqual(1);
      expect(Math.abs(ra!.height - rb!.height), `${a} vs ${b} height`).toBeLessThanOrEqual(1);
    }

    // Required fields are starred and announced as required; the friends list is optional.
    await expect(page.locator("#holidays")).toHaveAttribute("aria-required", "true");
    await expect(page.locator('[data-field="holidays"] label')).toContainText("*");
    await expect(page.locator("#founders")).not.toHaveAttribute("aria-required", "true");

    // Leaving a box empty shows the problem as soon as you move on, not as a silent 0.
    await page.getByLabel("Payment holidays per year").fill("");
    await page.getByLabel("Payments before a new member can vote").focus();
    await expect(page.locator("#holidays-msg")).toHaveText("Fill this in.");
    await expect(page.locator("#holidays")).toHaveAttribute("aria-invalid", "true");

    // Pressing Create with problems lists every field, takes you to the first, and sends nothing.
    await page.getByRole("button", { name: "Create circle" }).click();
    const list = page.getByTestId("fix-list");
    await expect(list).toContainText("Circle name");
    await expect(list).toContainText("Payment holidays per year");
    await expect(
      page.getByText("2 fields need fixing before the circle can be created"),
    ).toBeVisible();
    await expect(page.locator("#name")).toBeFocused();

    // Each item jumps to its field; fixing everything clears the list.
    await list.getByRole("button", { name: /Payment holidays per year/ }).click();
    await expect(page.locator("#holidays")).toBeFocused();
    await page.locator("#holidays").fill("3");
    await page.getByLabel("Circle name").fill("Tidy Form Circle");
    await expect(list).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/new\/$/);
  });
});
