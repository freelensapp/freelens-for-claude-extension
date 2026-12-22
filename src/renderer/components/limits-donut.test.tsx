// @vitest-environment jsdom
/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LimitsDonut } from "./limits-donut";

const limit = (utilization: number, resetsAt: string | null) => ({ utilization, resetsAt });

describe("LimitsDonut", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00Z") });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The radius of every ring, the outermost first. */
  const rings = () =>
    [...document.querySelectorAll("circle[class*=track]")].map((ring) => Number(ring.getAttribute("r")));

  it("draws the 7-day limit outside and names the limit closer to its end", () => {
    const onClick = vi.fn();
    const limits = { sevenDay: limit(41, "2026-12-25T08:00:00Z"), fiveHour: limit(62.4, "2026-12-22T12:00:00Z") };
    render(<LimitsDonut limits={limits} onClick={onClick} />);
    const button = screen.getByRole("button");
    expect(button.textContent).toBe("5h 62%");
    expect(button.title).toMatch(/^Plan limits\n7d: 41% used, resets .+\n5h: 62% used, resets .+$/);
    const [outer, inner] = rings();
    expect(outer).toBeGreaterThan(inner);
    const filled = [...document.querySelectorAll("circle[stroke-dasharray]")].map((arc) => {
      const [on, off] = String(arc.getAttribute("stroke-dasharray")).split(" ").map(Number);
      return Math.round((100 * on) / (on + off));
    });
    expect(filled).toEqual([41, 62]);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("keeps the outer ring alone for a plan without the 5-hour limit", () => {
    render(<LimitsDonut limits={{ sevenDay: limit(41, null), fiveHour: null }} onClick={() => {}} />);
    expect(screen.getByRole("button").textContent).toBe("7d 41%");
    expect(rings()).toEqual([9.5]);
  });

  it("shows nothing without limits", () => {
    render(<LimitsDonut limits={{ sevenDay: null, fiveHour: null }} onClick={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("drops the usage of a window when it ends", async () => {
    const limits = { sevenDay: limit(41, "2026-12-25T08:00:00Z"), fiveHour: limit(95, "2026-12-22T12:00:00Z") };
    render(<LimitsDonut limits={limits} onClick={() => {}} />);
    expect(screen.getByRole("button").textContent).toBe("5h 95%");
    await act(() => vi.advanceTimersByTimeAsync(2 * 3_600_000 + 2000));
    expect(screen.getByRole("button").textContent).toBe("7d 41%");
  });
});
