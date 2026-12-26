import { expect, test } from "@playwright/test";

import { ACCOUNTS } from "./support/env";
import { installFakeCore } from "./support/fake-core";

test.describe("sign in", () => {
  test("S-E2E-08 a wallet page sends you to sign in and back to where you were", async ({
    page,
  }) => {
    await installFakeCore(page, ACCOUNTS.alice);
    await page.goto("/app/new/");
    await page.waitForURL(/\/login\/\?next=%2Fapp%2Fnew%2F/);
    await expect(page.getByRole("heading", { name: "Sign in with Core" })).toBeVisible();
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(1);

    await page.getByRole("button", { name: "Connect Core" }).click();
    await page.waitForURL(/\/app\/new\/$/);
    await expect(page.getByRole("heading", { name: "Start a circle" })).toBeVisible();
  });

  test("S-E2E-09 without Core installed, sign-in offers the download", async ({ page }) => {
    await page.goto("/login/");
    await expect(page.getByRole("link", { name: "Get Core wallet" })).toBeVisible();
  });

  test("S-E2E-10 a crafted next link can't send you off the app", async ({ page }) => {
    await installFakeCore(page, ACCOUNTS.bob);
    await page.goto("/login/?next=https%3A%2F%2Fevil.example");
    await page.getByRole("button", { name: "Connect Core" }).click();
    await page.waitForURL(/\/app\/$/);
  });

  test("S-E2E-13 the sign-in page fits one screen without scrolling, and Back goes home", async ({
    page,
  }) => {
    // A small phone, a laptop and a desktop.
    for (const size of [
      { width: 375, height: 667 },
      { width: 1366, height: 768 },
      { width: 1920, height: 1080 },
    ]) {
      await page.setViewportSize(size);
      await page.goto("/login/");
      await expect(page.getByRole("heading", { name: "Sign in with Core" })).toBeVisible();
      const { scroll, view } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollHeight,
        view: window.innerHeight,
      }));
      expect(scroll, `${size.width}x${size.height}`).toBeLessThanOrEqual(view);
      await expect(page.getByRole("link", { name: "Get Core wallet" })).toBeInViewport();
    }

    // Opened directly, Back has no page on this site to return to, so it goes home.
    await page.getByRole("button", { name: "Back" }).click();
    await page.waitForURL(/\/$/);
  });

  test("S-E2E-13b nothing on the sign-in page runs under the footer links", async ({ page }) => {
    // Heights just above the 720 px cut where the notes hide, where they used to spill
    // onto the footer, plus common laptop and phone sizes.
    for (const size of [
      { width: 1280, height: 730 },
      { width: 1366, height: 768 },
      { width: 1440, height: 800 },
      { width: 1536, height: 864 },
      { width: 800, height: 740 },
      { width: 390, height: 844 },
      { width: 375, height: 667 },
    ]) {
      await page.setViewportSize(size);
      await page.goto("/login/");
      await expect(page.getByRole("heading", { name: "Sign in with Core" })).toBeVisible();
      const clash = await page.evaluate(() => {
        const footer = document.querySelector("main footer");
        if (!footer) return "no footer";
        const top = footer.getBoundingClientRect().top;
        const items = Array.from(
          document.querySelectorAll<HTMLElement>("main > div:not(:first-child) *"),
        ).filter((el) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          const ownText = Array.from(el.childNodes).some(
            (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
          );
          return r.height > 0 && s.visibility !== "hidden" && (el.children.length === 0 || ownText);
        });
        // Text may run past the fold only inside a box that clips it, never onto the footer.
        const scroller = footer.previousElementSibling as HTMLElement | null;
        const clips = scroller ? getComputedStyle(scroller).overflowY !== "visible" : false;
        const clipBottom = clips && scroller ? scroller.getBoundingClientRect().bottom : Infinity;
        const bad = items.find((el) => {
          const r = el.getBoundingClientRect();
          const shownBottom = Math.min(r.bottom, clipBottom);
          return shownBottom > top + 1 && r.top < shownBottom;
        });
        return bad ? `${bad.tagName} "${bad.textContent?.slice(0, 40)}"` : null;
      });
      expect(clash, `${size.width}x${size.height}`).toBeNull();
      const { scroll, view } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollHeight,
        view: window.innerHeight,
      }));
      expect(scroll, `${size.width}x${size.height}`).toBeLessThanOrEqual(view);
    }
  });
});
