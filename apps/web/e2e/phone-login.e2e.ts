import { devices, expect, test } from "@playwright/test";

import { ACCOUNTS } from "./support/env";
import { installFakeCore } from "./support/fake-core";
import { stubWalletConnect, withoutProjectId } from "./support/phone";

/**
 * Core on your phone (ADR 0060). The E2E build has a dummy Reown project id and the relay
 * WebSocket is answered inside the page, so these tests reach the real "waiting for Core"
 * state with a real pairing uri but never touch WalletConnect's servers.
 */
test.describe("sign in with Core on your phone", () => {
  test("S-E2E-52 a computer shows the phone option; tapping it shows a QR code for Core, the countdown and Cancel; nothing goes to WalletConnect before the tap", async ({
    page,
  }) => {
    const relay = await stubWalletConnect(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/login/");

    // No Core extension: download first, the phone option right under it.
    await expect(page.getByRole("link", { name: "Get Core wallet" })).toBeVisible();
    const option = page.getByRole("button", { name: "Use Core on your phone" });
    await expect(option).toBeVisible();
    expect(relay, "no relay traffic before the tap").toEqual([]);

    await option.click();
    const panel = page.getByTestId("phone-connect");
    await expect(panel).toHaveAttribute("data-step", "waiting");
    await expect(page.getByRole("heading", { name: "Scan with Core" })).toBeVisible();
    await expect(page.getByRole("img", { name: "Scan with Core" })).toBeVisible();
    await expect(page.getByTestId("phone-waiting")).toHaveText("Waiting for Core");
    await expect(panel).toContainText(/Code works for [45]:\d\d/);
    await expect(panel).toContainText("WalletConnect's relay");
    expect(relay.length, "pairing went through the stubbed relay").toBeGreaterThan(0);

    // Still one screen with the code showing.
    const { scroll, view } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollHeight,
      view: window.innerHeight,
    }));
    expect(scroll).toBeLessThanOrEqual(view);

    // Cancel goes back to the sign-in choices; a second try gets a fresh code.
    await page.getByTestId("phone-cancel").click();
    await expect(panel).toHaveCount(0);
    await expect(option).toBeVisible();
    await expect(page.getByRole("link", { name: "Get Core wallet" })).toBeVisible();

    await option.click();
    await expect(page.getByTestId("phone-connect")).toHaveAttribute("data-step", "waiting");
    await page.getByTestId("phone-cancel").click();
    await expect(page.getByTestId("phone-connect")).toHaveCount(0);
  });

  test("S-E2E-52 with the Core extension, the phone option sits under Connect Core", async ({
    page,
  }) => {
    await stubWalletConnect(page);
    await installFakeCore(page, ACCOUNTS.alice);
    await page.goto("/login/");
    await expect(page.getByRole("button", { name: "Connect Core" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Use Core on your phone" })).toBeVisible();
  });

  test("S-E2E-52 a code that runs out says so and offers a new one", async ({ page }) => {
    await stubWalletConnect(page);
    await page.clock.install();
    await page.goto("/login/");
    await page.getByRole("button", { name: "Use Core on your phone" }).click();
    await expect(page.getByTestId("phone-connect")).toHaveAttribute("data-step", "waiting");

    await page.clock.fastForward("05:01");
    await expect(page.getByTestId("phone-connect")).toHaveAttribute("data-step", "expired");
    await expect(page.getByText("This code has expired")).toBeVisible();

    await page.getByRole("button", { name: "Get a new code" }).click();
    await expect(page.getByTestId("phone-connect")).toHaveAttribute("data-step", "waiting");
  });

  test("S-E2E-52 a build without a project id has no phone option", async ({ page }) => {
    await withoutProjectId(page);
    await page.goto("/login/");
    await expect(page.getByRole("link", { name: "Get Core wallet" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Use Core on your phone" })).toHaveCount(0);
  });
});

test.describe("sign in with Core on your phone, on a phone", () => {
  // A phone's screen and browser; Pixel 7's settings minus the browser type, which a
  // describe block can't change.
  const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
  void _browser;
  test.use(pixel);

  test("S-E2E-53 a phone browser leads with the phone option and opens Core with a core:// link", async ({
    page,
  }) => {
    await stubWalletConnect(page);
    await page.goto("/login/");

    const option = page.getByRole("button", { name: "Use Core on your phone" });
    await expect(option).toBeVisible();
    await expect(page.getByRole("link", { name: "Get Core wallet" })).toBeInViewport();

    await option.click();
    await expect(page.getByTestId("phone-connect")).toHaveAttribute("data-step", "waiting");
    await expect(page.getByRole("heading", { name: "Open Core to connect" })).toBeVisible();
    const open = page.getByTestId("phone-open-core");
    await expect(open).toHaveAttribute("href", /^core:\/\/wc\?uri=wc%3A[0-9a-f]{64}%402%3F/);
    const href = (await open.getAttribute("href"))!;
    const uri = new URL(href.replace("core://", "https://x/")).searchParams.get("uri")!;
    expect(uri).toMatch(/^wc:[0-9a-f]{64}@2\?.*symKey=[0-9a-f]{64}/);
    // No QR on a phone: you can't scan your own screen.
    await expect(page.getByTestId("phone-qr")).toHaveCount(0);

    await page.getByTestId("phone-cancel").click();
    await expect(page.getByTestId("phone-connect")).toHaveCount(0);
    await expect(option).toBeVisible();
  });
});
