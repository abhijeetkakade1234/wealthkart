import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { type CircleEvents, STALE_BLOCKS } from "@/lib/events";
import { messages } from "@/lib/messages";

import { HistoryView } from "../history-view";

function history(over: Partial<CircleEvents> = {}): CircleEvents {
  return {
    events: [],
    logs: [],
    indexedTo: 10n,
    latest: 10n,
    catchingUp: false,
    lag: 0n,
    asOf: null,
    ...over,
  };
}

function renderView(q: { data?: CircleEvents; isError?: boolean; dataUpdatedAt?: number }) {
  const refetch = vi.fn();
  render(
    <HistoryView
      q={{
        data: q.data,
        isError: q.isError ?? false,
        dataUpdatedAt: q.dataUpdatedAt ?? 0,
        refetch,
      }}
      skeleton={<div data-testid="skeleton" />}
    >
      {() => <p>Feed rows</p>}
    </HistoryView>,
  );
  return refetch;
}

describe("HistoryView: history only from the indexer (ADR 0063)", () => {
  it("S-ACT-09 shows the skeleton while the first answer is on its way", () => {
    renderView({});
    expect(screen.getByTestId("history")).toHaveAttribute("data-history-state", "loading");
    expect(screen.getByTestId("skeleton")).toBeInTheDocument();
  });

  it("S-ACT-09 indexer down before any data: plain message and a Retry that refetches", async () => {
    const refetch = renderView({ isError: true });
    expect(screen.getByRole("alert")).toHaveTextContent(messages.historyUnavailable());
    expect(screen.queryByText("Feed rows")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /try again|retry/i }));
    expect(refetch).toHaveBeenCalled();
  });

  it("S-ACT-09 a failed refresh keeps the rows with a last-updated note and Refresh", () => {
    renderView({ data: history(), isError: true, dataUpdatedAt: Date.now() - 5 * 60_000 });
    expect(screen.getByTestId("history")).toHaveAttribute("data-history-state", "stale");
    expect(screen.getByText("Feed rows")).toBeInTheDocument();
    expect(screen.getByText(messages.staleNote(5))).toBeInTheDocument();
  });

  it("S-ACT-09 an indexer far behind is stale too", () => {
    renderView({ data: history({ lag: STALE_BLOCKS + 10n, asOf: Date.now() - 60 * 60_000 }) });
    expect(screen.getByTestId("history")).toHaveAttribute("data-history-state", "stale");
    expect(screen.getByText(messages.staleNote(60))).toBeInTheDocument();
  });

  it("S-ACT-09 a brand-new circle says it is catching up, not empty and not an error", () => {
    renderView({ data: history({ catchingUp: true, indexedTo: null }) });
    expect(screen.getByTestId("history")).toHaveAttribute("data-history-state", "catching-up");
    expect(screen.getAllByText(messages.historyCatchingUp()).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Feed rows")).not.toBeInTheDocument();
  });

  it("S-ACT-09 shows the widget once the history is in", () => {
    renderView({ data: history() });
    expect(screen.getByTestId("history")).toHaveAttribute("data-history-state", "success");
    expect(screen.getByText("Feed rows")).toBeInTheDocument();
  });
});
