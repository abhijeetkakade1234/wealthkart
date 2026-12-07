import type { Page } from "@playwright/test";

/**
 * A dummy Reown project id for the E2E build (ADR 0060). The E2E build reads from anvil, so
 * the "required in deployed builds" check doesn't apply; the dummy only makes the phone
 * option show. 32 characters, like a real id, and unique enough to find in the built code.
 */
export const E2E_WC_PROJECT_ID = "e2e0000000000000000000000000wc00";

/**
 * Answers WalletConnect's relay WebSocket in the page, so E2E never reaches the real relay.
 * The fake accepts every subscription and publish, which is enough for WalletConnect to
 * build a real pairing uri; no wallet ever answers it. HTTP calls to WalletConnect hosts
 * (verify, pulse) get an empty 200. Returns the list of relay methods the page called.
 */
export async function stubWalletConnect(page: Page) {
  const calls: string[] = [];
  await page.routeWebSocket(/walletconnect\.(org|com)/, (ws) => {
    ws.onMessage((raw) => {
      let req: { id?: number; method?: string; params?: { topics?: string[] } };
      try {
        req = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (req.id === undefined || !req.method) return;
      calls.push(req.method);
      const subId = (n: number) => `${req.id}${n}`.padStart(64, "0");
      let result: unknown = true;
      if (req.method.endsWith("_subscribe")) result = subId(0);
      else if (req.method.endsWith("_batchSubscribe"))
        result = (req.params?.topics ?? []).map((_, i) => subId(i));
      else if (req.method.endsWith("_batchFetchMessages"))
        result = { messages: [], hasMore: false };
      ws.send(JSON.stringify({ id: req.id, jsonrpc: "2.0", result }));
    });
  });
  await page.route(/https:\/\/[a-z.]*walletconnect\.(org|com)\//, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  );
  return calls;
}

/**
 * Serves the app's code with the dummy project id blanked out, so the page behaves like a
 * build without NEXT_PUBLIC_WC_PROJECT_ID (local dev against anvil) without a second build.
 */
export async function withoutProjectId(page: Page) {
  await page.route(/\/_next\/static\/chunks\/.*\.js$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replaceAll(`"${E2E_WC_PROJECT_ID}"`, '""');
    await route.fulfill({ response: res, body });
  });
}
