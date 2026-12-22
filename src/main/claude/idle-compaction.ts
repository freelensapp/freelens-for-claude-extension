/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Compaction reads the whole conversation once more. That is cheap only while
// the conversation is in the prompt cache, so an idle one is compacted shortly
// before its cache expires, and never after.

/**
 * How long after the last request an idle conversation is compacted. The
 * request is dated by its answer, which can come minutes after the API renewed
 * the cache, so this leaves a margin to the hour.
 */
export const IDLE_COMPACTION_DELAY_MS = 54 * 60_000;

/** Later than this the cache is taken as expired: the computer slept past the moment. */
export const IDLE_COMPACTION_DEADLINE_MS = 58 * 60_000;

/** The cache writes of one API request, by the lifetime they asked for. */
export interface CacheCreation {
  ephemeral_1h_input_tokens?: number | null;
  ephemeral_5m_input_tokens?: number | null;
}

/**
 * Tells when an idle conversation is due for compaction. Only a conversation
 * in the one-hour cache gets there: the five-minute one is gone before it can
 * be told whether the user is away.
 */
export class IdleCompactionTimer {
  private timer?: ReturnType<typeof setTimeout>;
  private lastRequestAt?: number;
  private oneHourCache = false;

  constructor(private readonly onDue: () => void) {}

  /** A request of the main conversation was answered. One that wrote nothing to the cache says nothing about its lifetime. */
  requestAnswered(cache: CacheCreation | null | undefined): void {
    this.lastRequestAt = Date.now();
    if (cache?.ephemeral_1h_input_tokens) this.oneHourCache = true;
    else if (cache?.ephemeral_5m_input_tokens) this.oneHourCache = false;
  }

  /** The conversation is idle from now on. */
  schedule(): void {
    this.cancel();
    if (!this.oneHourCache || this.lastRequestAt === undefined) return;
    const lastRequestAt = this.lastRequestAt;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        if (Date.now() - lastRequestAt < IDLE_COMPACTION_DEADLINE_MS) this.onDue();
      },
      Math.max(0, lastRequestAt + IDLE_COMPACTION_DELAY_MS - Date.now()),
    );
  }

  /** The conversation is not idle any more. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The cache does not hold the conversation any more, such as after a change of the model. */
  cacheLost(): void {
    this.cancel();
    this.lastRequestAt = undefined;
  }
}

/**
 * Whether compaction is worth it. `compactedTo` is the size that the last idle
 * compaction left: where the system prompt and the tools alone reach the
 * threshold, the conversation would otherwise be compacted after every pause,
 * freeing almost nothing.
 */
export function isWorthCompacting(totalTokens: number, threshold: number, compactedTo: number | undefined): boolean {
  return totalTokens >= threshold && totalTokens - (compactedTo ?? 0) >= threshold / 2;
}
