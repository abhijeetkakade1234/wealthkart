import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelReasonOf } from "@/components/wallet/use-phone-connect";

import {
  PHONE_CONNECTOR_ID,
  PHONE_SESSION_KEY,
  PhoneConnectCancelled,
  coreDeepLink,
  corePhone,
  coreUniversalLink,
  formatCountdown,
  isPhoneDevice,
  walletConnectParams,
} from "../phone-wallet";
import { TARGET_CHAIN, connectorsFor } from "../wagmi";

/** A fake of wagmi's walletConnect connector, so no WalletConnect code runs in tests. */
const inner = {
  setup: vi.fn(async () => {}),
  connect: vi.fn(),
  disconnect: vi.fn(async () => {}),
  getAccounts: vi.fn(async () => ["0x0000000000000000000000000000000000000001"]),
  getChainId: vi.fn(async () => TARGET_CHAIN.id),
  getProvider: vi.fn(),
  isAuthorized: vi.fn(async () => true),
  switchChain: vi.fn(),
  onAccountsChanged: vi.fn(),
  onChainChanged: vi.fn(),
  onDisconnect: vi.fn(),
};
const walletConnect = vi.fn((params: unknown) => {
  void params;
  return () => inner;
});
vi.mock("../phone-wallet-load", () => ({ walletConnect: (p: unknown) => walletConnect(p) }));

const URI = "wc:7f6e@2?relay-protocol=irn&symKey=587d";

function fakeConfig() {
  const data = new Map<string, unknown>();
  const handlers = new Map<string, Array<(arg?: unknown) => void>>();
  return {
    data,
    config: {
      chains: [TARGET_CHAIN] as const,
      emitter: {
        on: (e: string, fn: (arg?: unknown) => void) =>
          handlers.set(e, [...(handlers.get(e) ?? []), fn]),
        off: () => {},
        emit: (e: string, arg?: unknown) => handlers.get(e)?.forEach((fn) => fn(arg)),
      },
      storage: {
        getItem: async (k: string) => data.get(k) ?? null,
        setItem: async (k: string, v: unknown) => void data.set(k, v),
        removeItem: async (k: string) => void data.delete(k),
      },
    },
  };
}

function makePhone() {
  const f = fakeConfig();
  const connector = corePhone({ projectId: "test-project", appName: "WealthKart" })(
    f.config as never,
  );
  return { ...f, connector };
}

beforeEach(() => {
  vi.clearAllMocks();
  inner.getProvider.mockResolvedValue({ signer: { abortPairingAttempt: vi.fn() } });
});
afterEach(() => vi.unstubAllEnvs());

describe("S-WEB-64 Core on your phone exists only when a WalletConnect project id is set (ADR 0060)", () => {
  it("has only the Core extension connector without a project id", () => {
    expect(connectorsFor("")).toHaveLength(1);
  });

  it("adds the phone connector with a project id", () => {
    const fns = connectorsFor("abc123");
    expect(fns).toHaveLength(2);
    const { config } = fakeConfig();
    const phone = fns[1]!(config as never);
    expect(phone.id).toBe(PHONE_CONNECTOR_ID);
    expect(phone.name).toBe("Core on your phone");
  });

  it("reads NEXT_PUBLIC_WC_PROJECT_ID at build time and treats blanks as unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_WC_PROJECT_ID", "  ");
    vi.resetModules();
    expect((await import("../phone-wallet")).WC_PROJECT_ID).toBe("");
    vi.stubEnv("NEXT_PUBLIC_WC_PROJECT_ID", "abc123");
    vi.resetModules();
    expect((await import("../phone-wallet")).WC_PROJECT_ID).toBe("abc123");
  });
});

describe("S-WEB-65 the phone path offers Core only (ADR 0003, 0060)", () => {
  it("never shows WalletConnect's wallet list and sends no telemetry", () => {
    const p = walletConnectParams({ projectId: "x", appName: "WealthKart" }, "https://a.test");
    expect(p.showQrModal).toBe(false);
    expect(p.telemetryEnabled).toBe(false);
    expect(p).not.toHaveProperty("qrModalOptions");
    expect(p.metadata).toEqual({
      name: "WealthKart",
      description: expect.any(String),
      url: "https://a.test",
      icons: ["https://a.test/icon-192.png"],
    });
  });

  it("deep-links straight into Core with the pairing uri encoded", () => {
    expect(coreDeepLink(URI)).toBe(
      "core://wc?uri=wc%3A7f6e%402%3Frelay-protocol%3Dirn%26symKey%3D587d",
    );
    expect(coreUniversalLink(URI)).toBe(
      "https://core.app/wc?uri=wc%3A7f6e%402%3Frelay-protocol%3Dirn%26symKey%3D587d",
    );
    expect(new URL(coreDeepLink(URI)).searchParams.get("uri")).toBe(URI);
  });

  it("tells phones from computers, including iPads that say they are Macs", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148";
    const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131 Mobile Safari/537.36";
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15";
    const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36";
    expect(isPhoneDevice(iphone)).toBe(true);
    expect(isPhoneDevice(android)).toBe(true);
    expect(isPhoneDevice(mac, 0)).toBe(false);
    expect(isPhoneDevice(mac, 5)).toBe(true);
    expect(isPhoneDevice(windows, 10)).toBe(false);
  });

  it("shows the code's remaining time as m:ss", () => {
    expect(formatCountdown(300_000)).toBe("5:00");
    expect(formatCountdown(64_200)).toBe("1:05");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});

describe("S-WEB-66 the WalletConnect code loads only when the phone path is used (ADR 0060)", () => {
  it("answers wagmi's page-load checks without loading anything", async () => {
    const { connector } = makePhone();
    await connector.setup?.();
    expect(await connector.getProvider()).toBeUndefined();
    expect(await connector.isAuthorized()).toBe(false);
    expect(walletConnect).not.toHaveBeenCalled();
  });

  it("loads on connect, keeps the target chain, and remembers the session", async () => {
    const { connector, data } = makePhone();
    inner.connect.mockResolvedValue({ accounts: ["0x01"], chainId: TARGET_CHAIN.id });
    await connector.connect({ chainId: TARGET_CHAIN.id });
    expect(walletConnect).toHaveBeenCalledTimes(1);
    expect(walletConnect.mock.calls[0]![0]).toMatchObject({
      projectId: "test-project",
      showQrModal: false,
    });
    expect(inner.connect).toHaveBeenCalledWith({ chainId: TARGET_CHAIN.id });
    expect(data.get(PHONE_SESSION_KEY)).toBe(true);
    await connector.getProvider();
    expect(inner.getProvider).toHaveBeenCalled();
  });

  it("restores a saved session on reload and forgets it when Core no longer knows it", async () => {
    const { connector, data } = makePhone();
    data.set(PHONE_SESSION_KEY, true);
    await connector.setup?.();
    expect(inner.setup).toHaveBeenCalled();
    expect(await connector.isAuthorized()).toBe(true);
    inner.isAuthorized.mockResolvedValueOnce(false);
    expect(await connector.isAuthorized()).toBe(false);
    expect(data.has(PHONE_SESSION_KEY)).toBe(false);
  });

  it("cancel stops a waiting pairing and drops the proposal", async () => {
    const { connector } = makePhone();
    const abortPairingAttempt = vi.fn();
    inner.getProvider.mockResolvedValue({ signer: { abortPairingAttempt } });
    inner.connect.mockReturnValue(new Promise(() => {}));
    const pending = connector.connect({ chainId: TARGET_CHAIN.id });
    await vi.waitFor(() => expect(inner.connect).toHaveBeenCalled());
    await connector.cancelPending("expired");
    const err = await pending.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PhoneConnectCancelled);
    expect(cancelReasonOf(err)).toBe("expired");
    expect(cancelReasonOf(new Error("outer", { cause: err }))).toBe("expired");
    expect(cancelReasonOf(new Error("other"))).toBeUndefined();
    expect(cancelReasonOf(new Error("Proposal expired"))).toBe("expired");
    expect(abortPairingAttempt).toHaveBeenCalled();
  });

  it("disconnect ends the WalletConnect session and clears the flag; so does the phone ending it", async () => {
    const { connector, data, config } = makePhone();
    inner.connect.mockResolvedValue({ accounts: ["0x01"], chainId: TARGET_CHAIN.id });
    await connector.connect({ chainId: TARGET_CHAIN.id });
    await connector.disconnect();
    expect(inner.disconnect).toHaveBeenCalled();
    expect(data.has(PHONE_SESSION_KEY)).toBe(false);

    await connector.connect({ chainId: TARGET_CHAIN.id });
    expect(data.get(PHONE_SESSION_KEY)).toBe(true);
    config.emitter.emit("disconnect");
    await vi.waitFor(() => expect(data.has(PHONE_SESSION_KEY)).toBe(false));
  });
});

describe("S-LEGAL-04 the phone sign-in's storage is in the privacy policy (ADR 0060)", () => {
  it("names our session flag under its stored name", async () => {
    const { PRIVACY } = await import("@/content/legal");
    const { pageToMarkdown } = await import("@/lib/seo/markdown");
    expect(pageToMarkdown(PRIVACY)).toContain(`wagmi.${PHONE_SESSION_KEY}`);
  });
});
