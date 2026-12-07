"use client";

import { Loader2 } from "lucide-react";
import type * as React from "react";

import { InlineAlert, StateView } from "@/components/kit";
import { useT } from "@/i18n/react";
import { type CircleEvents, type HistoryQuery, historySavedAt, historyState } from "@/lib/events";
import { messages } from "@/lib/messages";

/**
 * One wrapper for everything built from a circle's history (activity feed, charts, loans list).
 * History comes only from the indexer (ADR 0063), so each widget shows the indexer's state
 * (ADR 0026) instead of an empty list that looks real:
 *
 * - loading: the widget's own skeleton;
 * - error: plain message and Retry (indexer down, 5xx, wrong chain);
 * - catching up: a new circle the indexer hasn't reached yet, with a loader;
 * - stale: the last good copy with "last updated" and Refresh;
 * - success: the widget.
 */
export function HistoryView({
  q,
  skeleton,
  loadingLabel,
  className,
  children,
}: {
  q: HistoryQuery & { refetch: () => unknown };
  skeleton: React.ReactNode;
  loadingLabel?: string;
  className?: string;
  children: (data: CircleEvents) => React.ReactNode;
}) {
  const { t } = useT();
  const state = historyState(q);
  return (
    <div className={className} data-testid="history" data-history-state={state}>
      {state === "loading" && (
        <StateView state="loading" label={loadingLabel ?? t("kit.loading")} skeleton={skeleton} />
      )}
      {state === "error" && (
        <StateView
          state="error"
          message={messages.historyUnavailable()}
          onRetry={() => q.refetch()}
        />
      )}
      {state === "catching-up" && (
        <StateView
          state="loading"
          label={messages.historyCatchingUp()}
          skeleton={
            <div className="grid gap-5">
              <InlineAlert tone="info" icon={Loader2}>
                {messages.historyCatchingUp()}
              </InlineAlert>
              {skeleton}
            </div>
          }
        />
      )}
      {state === "stale" && q.data && (
        <StateView state="stale" savedAt={historySavedAt(q)} onRefresh={() => q.refetch()}>
          {children(q.data)}
        </StateView>
      )}
      {state === "success" && q.data && children(q.data)}
    </div>
  );
}
