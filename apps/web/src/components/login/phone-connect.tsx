"use client";

import { Check, Clock, LoaderCircle, RefreshCw, Smartphone, X } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/kit";
import type { PhoneStep } from "@/components/wallet/use-phone-connect";
import { useT } from "@/i18n/react";
import { coreDeepLink, formatCountdown, isPhoneDevice } from "@/lib/phone-wallet";
import { CORE_DOWNLOAD_URL } from "@/lib/wagmi";

import "@/i18n/en/login";

const linkCls =
  "font-medium text-brand underline-offset-4 transition-colors hover:underline focus-visible:underline";

const neverChanges = () => () => {};

/**
 * True on phones and tablets, false on computers. False in the static HTML and during
 * hydration, then read on the client (the device doesn't change while the page is open).
 */
export function useIsPhone() {
  return useSyncExternalStore(
    neverChanges,
    () => isPhoneDevice(navigator.userAgent, navigator.maxTouchPoints),
    () => false,
  );
}

/** The entry button: primary on a phone without the extension, quiet everywhere else. */
export function PhoneOption({ onStart, primary }: { onStart: () => void; primary: boolean }) {
  const { t } = useT();
  return (
    <Button
      size="lg"
      variant={primary ? "primary" : "secondary"}
      icon={Smartphone}
      iconAnimation="lift"
      onClick={onStart}
      data-testid="phone-option"
    >
      {t("login.phoneOption")}
    </Button>
  );
}

/**
 * The phone sign-in, once started (ADR 0060). A computer shows a QR code framed like a
 * print in a gallery mount; a phone gets an "Open Core" button that deep-links to the app.
 * Every wait has a loader, every end has a way out (ADR 0026).
 */
export function PhoneConnectPanel({
  state,
  phone,
  onCancel,
  onRetry,
}: {
  state: Exclude<PhoneStep, { step: "idle" }>;
  phone: boolean;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const { t } = useT();

  return (
    <section
      data-testid="phone-connect"
      data-step={state.step}
      aria-live="polite"
      className="login-rise grid gap-6"
    >
      {state.step === "preparing" || state.step === "waiting" ? (
        phone ? (
          <OpenOnPhone uri={state.step === "waiting" ? state.uri : undefined} />
        ) : (
          <ScanFromComputer uri={state.step === "waiting" ? state.uri : undefined} />
        )
      ) : null}

      {state.step === "waiting" ? <Waiting expiresAt={state.expiresAt} /> : null}
      {state.step === "preparing" ? (
        <p className="flex items-center gap-2.5 text-[13.5px] text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin text-brand" strokeWidth={1.75} aria-hidden />
          {t("login.phonePreparing")}
        </p>
      ) : null}

      {state.step === "done" ? (
        <p className="flex items-center gap-3 text-[15px] text-foreground">
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-good-soft text-good">
            <Check className="size-4" strokeWidth={2} aria-hidden />
          </span>
          {t("login.phoneDone")}
        </p>
      ) : null}

      {state.step === "expired" || state.step === "failed" ? (
        <div className="grid gap-3">
          <p className="flex items-center gap-3 font-display text-[26px] leading-tight tracking-tight">
            {state.step === "expired" ? (
              <Clock className="size-5 shrink-0 text-warn" strokeWidth={1.5} aria-hidden />
            ) : (
              <X className="size-5 shrink-0 text-bad" strokeWidth={1.5} aria-hidden />
            )}
            {state.step === "expired" ? t("login.phoneExpiredTitle") : t("login.phoneFailedTitle")}
          </p>
          <p className="text-[14px] leading-relaxed text-muted-foreground">
            {state.step === "expired" ? t("login.phoneExpired") : state.message}
          </p>
        </div>
      ) : null}

      {state.step !== "done" ? (
        <div className="flex flex-wrap items-center gap-3">
          {state.step === "expired" || state.step === "failed" ? (
            <Button size="lg" icon={RefreshCw} iconAnimation="spin" onClick={onRetry}>
              {state.step === "expired" ? t("login.phoneNewCode") : t("login.phoneTryAgain")}
            </Button>
          ) : null}
          <Button size="lg" variant="ghost" icon={X} onClick={onCancel} data-testid="phone-cancel">
            {t("login.phoneCancel")}
          </Button>
        </div>
      ) : null}

      <p className="text-[12.5px] leading-relaxed text-faint">{t("login.phoneRelay")}</p>
    </section>
  );
}

function ScanFromComputer({ uri }: { uri: string | undefined }) {
  const { t } = useT();
  return (
    <div className="grid gap-6 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
      {/* The mount: a paper mat with a hairline frame, the code printed on white. */}
      <figure className="w-fit rounded-[14px] border border-line-soft bg-[#f3eedf] p-3 shadow-[0_1px_0_rgba(21,22,26,0.04),0_18px_40px_-24px_rgba(21,22,26,0.35)]">
        <div className="rounded-[8px] bg-white p-3">
          <QrCode uri={uri} label={t("login.phoneScanTitle")} />
        </div>
      </figure>
      <div className="grid gap-2.5">
        <h2 className="font-display text-[28px] leading-[1.1] tracking-tight">
          {t("login.phoneScanTitle")}
        </h2>
        <p className="text-[13.5px] leading-relaxed text-muted-foreground">
          {t("login.phoneScanHint")}
        </p>
      </div>
    </div>
  );
}

function OpenOnPhone({ uri }: { uri: string | undefined }) {
  const { t } = useT();
  return (
    <div className="grid gap-4">
      <h2 className="font-display text-[28px] leading-[1.1] tracking-tight">
        {t("login.phoneOpenTitle")}
      </h2>
      <p className="text-[13.5px] leading-relaxed text-muted-foreground">
        {t("login.phoneOpenHint")}
      </p>
      {uri ? (
        <a
          href={coreDeepLink(uri)}
          data-testid="phone-open-core"
          className="inline-flex h-12 items-center justify-center gap-2.5 rounded-[12px] bg-primary px-6 text-[15px] font-medium text-primary-foreground transition-transform active:scale-[0.97]"
        >
          <Smartphone className="size-4" strokeWidth={1.75} aria-hidden />
          {t("login.phoneOpen")}
        </a>
      ) : (
        <span className="inline-flex h-12 items-center justify-center gap-2.5 rounded-[12px] bg-primary/80 px-6 text-[15px] font-medium text-primary-foreground">
          <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} aria-hidden />
          {t("login.phoneOpen")}
        </span>
      )}
      <p className="text-[13px] text-muted-foreground">
        {t("login.phoneNoApp")}{" "}
        <a href={CORE_DOWNLOAD_URL} target="_blank" rel="noreferrer" className={linkCls}>
          {t("login.phoneGetApp")}
        </a>
      </p>
    </div>
  );
}

function Waiting({ expiresAt }: { expiresAt: number }) {
  const { t } = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-muted-foreground">
      <span className="inline-flex items-center gap-2.5" data-testid="phone-waiting">
        <LoaderCircle className="size-4 animate-spin text-brand" strokeWidth={1.75} aria-hidden />
        {t("login.phoneWaiting")}
      </span>
      <span className="font-mono text-[12.5px] text-faint">
        {t("login.phoneExpiresIn", { time: formatCountdown(expiresAt - now) })}
      </span>
    </p>
  );
}

const QR_PX = 176;

/** Draws the pairing code as crisp SVG squares; the encoder loads only when a code exists. */
function QrCode({ uri, label }: { uri: string | undefined; label: string }) {
  const [cells, setCells] = useState<boolean[][] | undefined>();
  useEffect(() => {
    if (!uri) return;
    let live = true;
    void import("@paulmillr/qr").then(({ default: encodeQR }) => {
      if (live) setCells(encodeQR(uri, "raw", { ecc: "medium", border: 0 }));
    });
    return () => {
      live = false;
    };
  }, [uri]);

  const path = useMemo(() => {
    if (!cells) return "";
    let d = "";
    cells.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return d;
  }, [cells]);

  if (!uri || !cells) {
    return (
      <div
        data-testid="phone-qr-loading"
        className="animate-pulse rounded-[4px] bg-secondary"
        style={{ width: QR_PX, height: QR_PX }}
        aria-hidden
      />
    );
  }
  const n = cells.length;
  return (
    <svg
      data-testid="phone-qr"
      role="img"
      aria-label={label}
      width={QR_PX}
      height={QR_PX}
      viewBox={`0 0 ${n} ${n}`}
      shapeRendering="crispEdges"
    >
      <path d={path} fill="#15161a" />
    </svg>
  );
}
