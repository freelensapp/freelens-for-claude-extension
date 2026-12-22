/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { useEffect, useState } from "react";
import { Donut } from "./donut";

import type { PlanLimit, PlanLimits } from "../../common/protocol";

interface LimitsDonutProps {
  limits: PlanLimits;
  onClick: () => void;
}

/** The limit as it is now: once its window has ended, the usage reported for it no longer counts. */
function currentLimit(limit: PlanLimit | null): PlanLimit | null {
  if (!limit?.resetsAt || Date.parse(limit.resetsAt) > Date.now()) return limit;
  return { utilization: 0, resetsAt: null };
}

function describe(name: string, { utilization, resetsAt }: PlanLimit): string {
  const used = `${name}: ${Math.round(utilization)}% used`;
  if (!resetsAt) return used;
  const reset = new Date(resetsAt);
  const today = reset.toDateString() === new Date().toDateString();
  const time = reset.toLocaleString(undefined, {
    ...(today ? {} : { weekday: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${used}, resets ${time}`;
}

/**
 * The limits of the Claude plan: the 7-day one is the outer ring, the 5-hour one
 * the inner, as it is the one a plan may not have. The label names the limit
 * closer to its end. Without any limit, as with an API key, it shows nothing.
 */
export function LimitsDonut({ limits, onClick }: LimitsDonutProps) {
  const [, rerender] = useState(0);
  const sevenDay = currentLimit(limits.sevenDay);
  const fiveHour = currentLimit(limits.fiveHour);

  // An idle chat gets no new limits, so it follows the end of a window by itself.
  const nextReset = Math.min(
    ...[sevenDay, fiveHour].map((limit) => (limit?.resetsAt ? Date.parse(limit.resetsAt) : Number.POSITIVE_INFINITY)),
  );
  useEffect(() => {
    if (!Number.isFinite(nextReset)) return undefined;
    const timer = setTimeout(() => rerender((count) => count + 1), Math.max(0, nextReset - Date.now()) + 1000);
    return () => clearTimeout(timer);
  }, [nextReset]);

  const shown = [
    ...(sevenDay ? [{ name: "7d", limit: sevenDay }] : []),
    ...(fiveHour ? [{ name: "5h", limit: fiveHour }] : []),
  ];
  if (shown.length === 0) return null;
  const closest = shown.reduce((a, b) => (b.limit.utilization > a.limit.utilization ? b : a));
  const descriptions = shown.map(({ name, limit }) => describe(name, limit));
  return (
    <Donut
      rings={[sevenDay?.utilization ?? null, fiveHour?.utilization ?? null]}
      label={`${closest.name} ${Math.round(closest.limit.utilization)}%`}
      ariaLabel={`Plan limits: ${descriptions.join("; ")}. Open account and usage.`}
      title={`Plan limits\n${descriptions.join("\n")}`}
      onClick={onClick}
    />
  );
}
