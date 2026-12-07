import { createConnector, type CreateConnectorFn } from "wagmi";
import { UserRejectedRequestError } from "viem";

/**
 * Core on your phone (ADR 0060): WalletConnect v2 to the Core mobile app, for members who
 * open the site in a phone's normal browser or on a laptop without the Core extension.
 *
 * Only on when `NEXT_PUBLIC_WC_PROJECT_ID` (a free Reown Cloud project id) is set at build
 * time. Without it the app has the Core extension connector only, exactly as before.
 *
 * Core only (ADR 0003): there is no wallet list. The page draws its own QR code, which only
 * Core is asked to scan, and on phones it opens Core directly with `core://wc?uri=...`.
 */

/** Read once at build time. `.trim()` keeps the minifier from folding it into a constant. */
export const WC_PROJECT_ID = (process.env.NEXT_PUBLIC_WC_PROJECT_ID ?? "").trim();

/** The connector id wagmi stores in `wagmi.recentConnectorId` after a phone sign-in. */
export const PHONE_CONNECTOR_ID = "walletConnect";

/**
 * Our own flag that a phone session exists (`wagmi.walletConnect.connected`). Until it is
 * set, the WalletConnect code is never downloaded and the relay is never contacted, so a
 * visitor who doesn't use this path sends nothing to WalletConnect.
 */
export const PHONE_SESSION_KEY = "walletConnect.connected";

/** A pairing code stops working after 5 minutes (WalletConnect's proposal expiry). */
export const PAIRING_TTL_MS = 5 * 60_000;

/** Core mobile handles both; `core://` opens the app directly (ava-labs/core-mobile). */
export function coreDeepLink(uri: string): string {
  return `core://wc?uri=${encodeURIComponent(uri)}`;
}

/** Same request as a web link: opens Core if installed, otherwise core.app. */
export function coreUniversalLink(uri: string): string {
  return `https://core.app/wc?uri=${encodeURIComponent(uri)}`;
}

/** Phones and tablets get the "Open Core" button; computers get the QR code. */
export function isPhoneDevice(userAgent: string, maxTouchPoints = 0): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile/i.test(userAgent)) return true;
  // iPadOS reports itself as a Mac; touch gives it away.
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/** "4:05" for a countdown. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Thrown into a waiting connect when the person presses Cancel or the code runs out. */
export class PhoneConnectCancelled extends UserRejectedRequestError {
  constructor(public readonly reason: "cancelled" | "expired") {
    super(new Error(reason === "expired" ? "Pairing code expired" : "Cancelled"));
  }
}

export interface PhoneConnectorOptions {
  projectId: string;
  /** Shown in Core when it asks the member to approve. Origin is read at runtime. */
  appName: string;
}

/** What the wallet sees: our name, this site's address and icon (checked by Reown Verify). */
export function phoneMetadata(appName: string, origin: string) {
  return {
    name: appName,
    description: "Savings circles for friends, on Avalanche.",
    url: origin,
    icons: [`${origin}/icon-192.png`],
  };
}

/** The settings handed to wagmi's own `walletConnect` connector. */
export function walletConnectParams(opts: PhoneConnectorOptions, origin: string) {
  return {
    projectId: opts.projectId,
    metadata: phoneMetadata(opts.appName, origin),
    // We draw the QR ourselves (Gallery look, Core only); WalletConnect's modal shows a list
    // of wallets, which ADR 0003 rules out.
    showQrModal: false,
    // No usage events to WalletConnect's analytics endpoint.
    telemetryEnabled: false,
  } as const;
}

/** The parts of wagmi's walletConnect connector we call. */
type Inner = ReturnType<ReturnType<typeof import("./phone-wallet-load").walletConnect>>;

type PhoneProperties = {
  /** Stop a pairing that is waiting for the phone. The pending connect rejects. */
  cancelPending(reason?: "cancelled" | "expired"): Promise<void>;
};

/**
 * A thin wagmi connector that loads wagmi's walletConnect connector (and with it
 * `@walletconnect/ethereum-provider`) only when it is first needed: when the member taps
 * "Use Core on your phone", or on reload when a phone session was saved. Everything else
 * is passed straight to wagmi's own connector, which shares our emitter and storage.
 */
export function corePhone(
  opts: PhoneConnectorOptions,
): CreateConnectorFn<unknown, PhoneProperties> {
  return createConnector<unknown, PhoneProperties>((config) => {
    let inner: Inner | undefined;
    let loading: Promise<Inner> | undefined;
    let abort: ((e: Error) => void) | undefined;

    const storage = config.storage as
      | {
          getItem(k: string): Promise<unknown>;
          setItem(k: string, v: unknown): Promise<void> | void;
          removeItem(k: string): Promise<void> | void;
        }
      | null
      | undefined;

    const hasSession = async () => (await storage?.getItem(PHONE_SESSION_KEY)) === true;
    const forget = async () => {
      await storage?.removeItem(PHONE_SESSION_KEY);
    };

    async function load(): Promise<Inner> {
      if (inner) return inner;
      loading ??= import("./phone-wallet-load").then(({ walletConnect }) => {
        const origin = typeof window === "undefined" ? "" : window.location.origin;
        inner = walletConnect(walletConnectParams(opts, origin))(config as never) as Inner;
        return inner;
      });
      return loading;
    }

    // The relay or the phone can end the session; forget it so the next visit stays offline.
    config.emitter.on("disconnect", () => void forget());

    return {
      id: PHONE_CONNECTOR_ID,
      name: "Core on your phone",
      type: "walletConnect",

      async setup() {
        if (await hasSession()) await (await load()).setup?.();
      },

      async connect(params) {
        const c = await load();
        const result = await new Promise<Awaited<ReturnType<Inner["connect"]>>>(
          (resolve, reject) => {
            abort = reject;
            c.connect(params as never).then(resolve, reject);
          },
        ).finally(() => {
          abort = undefined;
        });
        await storage?.setItem(PHONE_SESSION_KEY, true);
        return result as never;
      },

      async cancelPending(reason = "cancelled") {
        const reject = abort;
        abort = undefined;
        reject?.(new PhoneConnectCancelled(reason));
        // Drop the proposal so the old code can't be approved later.
        const provider = (await inner?.getProvider().catch(() => undefined)) as
          { signer?: { abortPairingAttempt?: () => void } } | undefined;
        try {
          provider?.signer?.abortPairingAttempt?.();
        } catch {
          // Nothing was waiting.
        }
      },

      async disconnect() {
        await forget();
        if (inner) await inner.disconnect();
      },

      async getAccounts() {
        return (await load()).getAccounts();
      },

      async getChainId() {
        return (await load()).getChainId();
      },

      async getProvider(params) {
        if (inner) return inner.getProvider(params);
        // wagmi asks every connector on page load; answer "none" without loading anything.
        if (!(await hasSession())) return undefined;
        return (await load()).getProvider(params);
      },

      async isAuthorized() {
        if (!(await hasSession())) return false;
        const ok = await (await load()).isAuthorized();
        if (!ok) await forget();
        return ok;
      },

      async switchChain(params) {
        return (await load()).switchChain!(params);
      },

      onAccountsChanged(accounts) {
        inner?.onAccountsChanged(accounts);
      },
      onChainChanged(chainId) {
        inner?.onChainChanged(chainId);
      },
      onDisconnect(error) {
        void forget();
        inner?.onDisconnect(error);
      },
    };
  });
}
