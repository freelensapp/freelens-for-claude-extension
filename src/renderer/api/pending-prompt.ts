/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable } from "mobx";

// A tiny module-scoped handoff between the "Ask Claude" dialog and the chat
// page. Both live in the single renderer process, so a module variable is
// enough: the dialog stores a prompt and navigates to the chat page, which
// takes it once. Observable, because navigating to the chat page does not
// mount it again when it is already open.

const pending = observable.box<string | undefined>(undefined);

export const pendingPrompt = {
  /** Store a prompt to be picked up by the chat page. */
  set(prompt: string): void {
    pending.set(prompt);
  },
  /** Whether a prompt waits; tracked by mobx. */
  get isSet(): boolean {
    return pending.get() !== undefined;
  },
  /** Read and clear the pending prompt, if any. */
  consume(): string | undefined {
    const value = pending.get();
    pending.set(undefined);
    return value;
  },
};
