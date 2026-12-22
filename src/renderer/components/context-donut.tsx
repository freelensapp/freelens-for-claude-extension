/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Donut } from "./donut";

interface ContextDonutProps {
  /** Percentage of the context window in use, 0-100. */
  percentage: number;
  onClick: () => void;
}

/** How full the context window of the chat is; clicking opens the detailed breakdown modal. */
export function ContextDonut({ percentage, onClick }: ContextDonutProps) {
  const rounded = Math.round(Math.max(0, Math.min(100, percentage)));
  return (
    <Donut
      rings={[percentage]}
      label={`${rounded}%`}
      ariaLabel={`Context ${rounded}% used. Open context details.`}
      onClick={onClick}
    />
  );
}
