"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Connector, useConnect } from "wagmi";

import { toFriendlyError } from "@/lib/messages";
import {
  PAIRING_TTL_MS,
  PHONE_CONNECTOR_ID,
  PhoneConnectCancelled,
  WC_PROJECT_ID,
} from "@/lib/phone-wallet";
import { TARGET_CHAIN } from "@/lib/wagmi";

/** Where "Use Core on your phone" is (ADR 0060). */
export type PhoneStep =
  | { step: "idle" }
  | { step: "preparing" }
  | { step: "waiting"; uri: string; expiresAt: number }
  | { step: "done" }
  | { step: "expired" }
  | { step: "failed"; message: string };

type PhoneConnector = Connector & {
  cancelPending?: (reason?: "cancelled" | "expired") => Promise<void>;
};

/**
 * Finds our cancel/expiry error, even if wagmi wrapped it. WalletConnect's own proposal
 * expiry (same 5 minutes, it can fire first) also counts as expired.
 */
export function cancelReasonOf(err: unknown): "cancelled" | "expired" | undefined {
  let e: unknown = err;
  for (let i = 0; i < 5 && e; i++) {
    if (e instanceof PhoneConnectCancelled) return e.reason;
    if (/expired/i.test(String((e as { message?: unknown }).message ?? ""))) return "expired";
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Drives the phone sign-in: ask WalletConnect for a pairing code, show it until Core
 * approves, the person cancels or the code runs out after 5 minutes.
 */
export function usePhoneConnect() {
  const { connectors, connectAsync } = useConnect();
  const connector = connectors.find((c) => c.id === PHONE_CONNECTOR_ID) as
    PhoneConnector | undefined;
  const available = Boolean(WC_PROJECT_ID) && Boolean(connector);
  const [state, setState] = useState<PhoneStep>({ step: "idle" });
  // Each attempt has a number, so a late answer from an old attempt changes nothing.
  const attempt = useRef(0);

  const start = useCallback(async () => {
    if (!connector) return;
    const id = ++attempt.current;
    setState({ step: "preparing" });
    const onMessage = ({ type, data }: { type: string; data?: unknown }) => {
      if (type !== "display_uri" || attempt.current !== id) return;
      setState({ step: "waiting", uri: String(data), expiresAt: Date.now() + PAIRING_TTL_MS });
    };
    connector.emitter.on("message", onMessage);
    try {
      await connectAsync({ connector, chainId: TARGET_CHAIN.id });
      if (attempt.current === id) setState({ step: "done" });
    } catch (err) {
      if (attempt.current !== id) return;
      const reason = cancelReasonOf(err);
      if (reason === "cancelled") setState({ step: "idle" });
      else if (reason === "expired") setState({ step: "expired" });
      else setState({ step: "failed", message: toFriendlyError(err).message });
    } finally {
      connector.emitter.off("message", onMessage);
    }
  }, [connector, connectAsync]);

  const cancel = useCallback(async () => {
    const waiting = state.step === "preparing" || state.step === "waiting";
    if (waiting && connector?.cancelPending) {
      await connector.cancelPending("cancelled");
    } else {
      attempt.current++;
    }
    setState({ step: "idle" });
  }, [connector, state.step]);

  // The code stops working after 5 minutes; say so instead of waiting forever.
  const expiresAt = state.step === "waiting" ? state.expiresAt : undefined;
  useEffect(() => {
    if (!expiresAt || !connector?.cancelPending) return;
    const timer = window.setTimeout(
      () => void connector.cancelPending?.("expired"),
      Math.max(0, expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt, connector]);

  // Leaving the page mid-pairing drops the pending request.
  const pending = useRef<(() => void) | undefined>(undefined);
  pending.current =
    state.step === "preparing" || state.step === "waiting"
      ? () => void connector?.cancelPending?.("cancelled")
      : undefined;
  useEffect(() => {
    const counter = attempt;
    const cancelOnLeave = pending;
    return () => {
      counter.current++;
      cancelOnLeave.current?.();
    };
  }, []);

  return { available, state, start, cancel };
}
