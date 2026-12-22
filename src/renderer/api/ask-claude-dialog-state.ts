/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable } from "mobx";

import type { AskTarget } from "../../common/ask-claude";

// What the "Ask Claude" dialog is open for. The menu item that opens it is
// unmounted with its menu, so the dialog is a component of the cluster frame
// and the two share this module's state, as both are in the frame's bundle.

const target = observable.box<AskTarget | undefined>(undefined, { deep: false });

export const askClaudeDialog = {
  open(value: AskTarget): void {
    target.set(value);
  },
  close(): void {
    target.set(undefined);
  },
  get target(): AskTarget | undefined {
    return target.get();
  },
};
