import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "../button";
import { Spinner } from "../spinner";

describe("Spinner", () => {
  it("S-UX-13 the spinner turns a composited wrapper, never the svg, at an even size", () => {
    render(<Spinner size={14} data-testid="spin" />);
    const wrapper = screen.getByTestId("spin");
    const svg = wrapper.querySelector("svg");

    expect(wrapper.tagName).toBe("SPAN");
    expect(wrapper).toHaveClass("animate-spin", "will-change-transform", "size-3.5");
    expect(wrapper).toHaveClass("motion-reduce:animate-none");
    expect(svg).not.toBeNull();
    // The svg has its own size class so the shadcn button rule can't stretch it,
    // and it must not spin itself (that redraws the arc each frame and shimmers).
    expect(svg).toHaveClass("size-3.5");
    expect(svg).not.toHaveClass("animate-spin");
  });

  it("S-UX-13 a small working button uses an even 14 px spinner", () => {
    render(
      <Button size="sm" state="working" workingLabel="Paying…">
        Pay
      </Button>,
    );
    const wrapper = screen.getByTestId("button-spinner");
    expect(wrapper).toHaveClass("size-3.5", "animate-spin");
    expect(wrapper.querySelector("svg")).not.toHaveClass("animate-spin");
  });
});
