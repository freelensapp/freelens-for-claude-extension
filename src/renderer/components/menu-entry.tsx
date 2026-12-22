/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { askClaudeDialog } from "../api/ask-claude-dialog-state";
import { ClaudeIcon } from "../icons/claude-icon";

import type { Common } from "@freelensapp/extensions";

import type { AskTarget } from "../../common/ask-claude";

const { MenuItem } = Renderer.Component;

type KubeObject = Renderer.K8sApi.KubeObject;

/**
 * Build an "Ask Claude" kube object menu item for one kind, which opens the
 * dialog for the selected object. `targetOf` returns `undefined` when the entry
 * should not appear (e.g. an event with no message).
 */
export function createAskClaudeMenuItem<K extends KubeObject>(targetOf: (object: K) => AskTarget | undefined) {
  return function AskClaudeMenuItem({ object, toolbar }: Common.Types.KubeObjectMenuItemProps<K>) {
    const target = targetOf(object);
    if (!target) return null;
    return (
      <MenuItem onClick={() => askClaudeDialog.open(target)}>
        <ClaudeIcon interactive={toolbar} tooltip={toolbar ? "Ask Claude" : undefined} />
        <span className="title">Ask Claude</span>
      </MenuItem>
    );
  };
}
