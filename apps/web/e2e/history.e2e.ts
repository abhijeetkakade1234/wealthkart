import { expect, type Page, test } from "@playwright/test";
import type { Address } from "viem";

import { rpc } from "./support/chain";
import { ACCOUNTS } from "./support/env";
import { asWallet, createCircle } from "./support/vault";

/**
 * Circle history comes only from the indexer (ADR 0063). When it fails, is unreachable, is
 * behind the chain or hasn't reached a new circle yet, the activity feed and the charts say so
 * in plain words, with a way to try again, and recover once the indexer is back.
 */
test.describe.configure({ mode: "serial" });

const LOGS = /\/v1\/circles\/0x[0-9a-fA-F]{40}\/logs/;
const UNAVAILABLE = "We can't load this circle's history right now.";
const CATCHING_UP = "Reading this circle's history.";

let circle = "" as Address;

async function openActivity(page: Page) {
  await page.goto(`/app/circle/activity/?id=${circle}`);
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
}

test("S-E2E-54 the indexer answering 500: activity and charts show the plain error with Retry, then recover", async ({
  browser,
}) => {
  const carol = await asWallet(browser, ACCOUNTS.carol);
  circle = await createCircle(carol, { name: `History E2E ${Date.now() % 100000}` });

  // The indexer breaks.
  await carol.route(LOGS, (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' }),
  );

  await openActivity(carol);
  const history = carol.getByTestId("history");
  await expect(history).toHaveAttribute("data-history-state", "error");
  await expect(history.getByRole("alert")).toContainText(UNAVAILABLE);
  // Never an empty feed that looks real.
  await expect(
    carol.getByText("Nothing has happened in this circle yet", { exact: false }),
  ).toHaveCount(0);
  await expect(carol.getByTestId("activity-item")).toHaveCount(0);

  // Overview charts: the same plain error, the rest of the page still works.
  await carol.goto(`/app/circle/?id=${circle}`);
  await expect(carol.getByRole("heading", { name: "How the circle is doing" })).toBeVisible();
  await expect(carol.getByTestId("history")).toHaveAttribute("data-history-state", "error");
  await expect(carol.getByTestId("history").getByRole("alert")).toContainText(UNAVAILABLE);

  // The indexer is back: Retry brings the history in.
  await carol.unroute(LOGS);
  await carol.getByTestId("history").getByRole("button", { name: "Retry" }).click();
  await expect(carol.getByTestId("history")).toHaveAttribute("data-history-state", "success");
  await expect(carol.getByTestId("analytics-summary")).toBeVisible();

  await openActivity(carol);
  await expect(carol.getByTestId("history")).toHaveAttribute("data-history-state", "success");
  await expect(
    carol.getByTestId("activity-item").filter({ hasText: "joined the circle." }),
  ).toHaveCount(1);
});

test("S-E2E-55 unreachable, behind or catching up: plain states, last updated, and recovery", async ({
  browser,
}) => {
  const carol = await asWallet(browser, ACCOUNTS.carol);
  const history = carol.getByTestId("history");

  // Unreachable (connection refused): the same plain error with Retry.
  await carol.route(LOGS, (route) => route.abort("connectionrefused"));
  await openActivity(carol);
  await expect(history).toHaveAttribute("data-history-state", "error");
  await expect(history.getByRole("alert")).toContainText(UNAVAILABLE);
  await carol.unroute(LOGS);
  await history.getByRole("button", { name: "Retry" }).click();
  await expect(history).toHaveAttribute("data-history-state", "success");

  // Far behind the chain: the indexer reports a cursor 200 blocks back. The feed stays, with
  // "Showing saved data from ..." and Refresh.
  await rpc("anvil_mine", ["0xd2"]); // 210 empty blocks, all after the circle's events
  await carol.route(LOGS, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { indexedTo: string | null };
    if (body.indexedTo) body.indexedTo = String(BigInt(body.indexedTo) - 200n);
    await route.fulfill({ response: res, json: body });
  });
  await openActivity(carol);
  await expect(history).toHaveAttribute("data-history-state", "stale");
  await expect(history.getByText(/Showing saved data from/)).toBeVisible();
  await expect(
    carol.getByTestId("activity-item").filter({ hasText: "joined the circle." }),
  ).toHaveCount(1);
  await carol.unroute(LOGS);
  await history.getByRole("button", { name: "Refresh" }).click();
  await expect(history).toHaveAttribute("data-history-state", "success");
  await expect(history.getByText(/Showing saved data from/)).toHaveCount(0);

  // A circle the indexer hasn't reached yet (known: false): "catching up", not an error, and it
  // fills in by itself once the indexer has it.
  await carol.route(LOGS, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      json: { chainId: 43113, known: false, indexedTo: null, logs: [], next: null },
    }),
  );
  await carol.goto(`/app/circle/?id=${circle}`);
  await expect(history).toHaveAttribute("data-history-state", "catching-up");
  await expect(history.getByText(CATCHING_UP).first()).toBeVisible();
  await expect(history.getByRole("alert")).toHaveCount(0);
  await carol.unroute(LOGS);
  // No click: the page polls every few seconds while catching up.
  await expect(history).toHaveAttribute("data-history-state", "success", { timeout: 20_000 });
  await expect(carol.getByTestId("analytics-summary")).toBeVisible();
});
