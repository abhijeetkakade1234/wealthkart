import { LoaderCircle } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * The one loading spinner (ADR 0026, docs/ui.md §9).
 *
 * The rotation runs on a plain wrapper span on its own GPU layer, not on the svg. When the svg
 * itself spins, the browser redraws the arc every frame, snapped to the pixel grid, so at
 * fractional positions (most buttons and text rows) it shimmers by half a pixel, and it
 * stutters whenever the page is busy, which is exactly while a transaction is going through.
 * A composited span is drawn once and only turned, so it stays smooth.
 *
 * Sizes are even so the centre sits on a whole pixel. The svg gets an explicit size class so
 * the shadcn button rule (`[&_svg:not([class*='size-'])]:size-4`) can't resize it.
 */
export type SpinnerSize = 12 | 14 | 16 | 18;

const SIZE_CLASS: Record<SpinnerSize, string> = {
  12: "size-3",
  14: "size-3.5",
  16: "size-4",
  18: "size-[18px]",
};

export interface SpinnerProps {
  size?: SpinnerSize;
  strokeWidth?: number;
  className?: string;
  "data-testid"?: string;
}

export function Spinner({
  size = 16,
  strokeWidth = 1.75,
  className,
  "data-testid": testId,
}: SpinnerProps) {
  const box = SIZE_CLASS[size];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center will-change-transform animate-spin motion-reduce:animate-none",
        box,
        className,
      )}
      data-testid={testId}
      aria-hidden
    >
      <LoaderCircle className={box} strokeWidth={strokeWidth} />
    </span>
  );
}
