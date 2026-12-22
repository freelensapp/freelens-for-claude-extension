/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isReadOnlyCliCall } from "./cli-read-only";

// Tells the calls that `auto` mode still asks about: the ones that delete, or
// that cannot be told from one that does. For kubectl and helm it is a list of
// the commands that are not destructive, not of the ones that are: a command
// can run anything in a container (`exec`), or be a plugin, so an unknown one
// has to count as destructive.

interface CliChangeRules {
  /** Commands, one or two words, that change the cluster in a way that can be undone. */
  commands: ReadonlySet<string>;
  /** Flags that delete, run a local program, or send the call past the cluster's usual access. */
  flags: RegExp;
}

const CLI_CHANGE_RULES: Record<string, CliChangeRules> = {
  freelens_kubectl: {
    commands: new Set([
      "annotate",
      "apply",
      "autoscale",
      "cordon",
      "create",
      "expose",
      "label",
      "patch",
      "rollout pause",
      "rollout restart",
      "rollout resume",
      "rollout undo",
      "scale",
      "set",
      "uncordon",
    ]),
    flags: /^(--force|--grace-period|--prune|--raw|--server|--token|--as|--user|--cluster|-s)/,
  },
  freelens_helm: {
    commands: new Set(["install", "rollback", "test", "upgrade"]),
    flags: /^(--force|--post-renderer|--kube-)/,
  },
};

/** The tools that write one resource from a manifest or a patch, which the approval card can show in full. */
const EDIT_TOOL_NAMES = new Set(["freelens_create_resource", "freelens_update_resource", "freelens_patch_resource"]);

/** Whether `acceptEdits` mode runs a call without asking, as Claude Code does with an edit of a file. */
export function isEditCall(toolName: string): boolean {
  return EDIT_TOOL_NAMES.has(toolName);
}

/** Whether a call of a mutating tool of this extension needs an approval in `auto` mode too. */
export function isDestructiveCall(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName === "freelens_delete_resource") return true;
  // An eviction respects the disruption budgets, and the pod's owner replaces it.
  if (toolName === "freelens_delete_pod") return input.mode !== "evict";

  const rules = Object.hasOwn(CLI_CHANGE_RULES, toolName) ? CLI_CHANGE_RULES[toolName] : undefined;
  if (!rules || isReadOnlyCliCall(toolName, input)) return false;
  const args = input.args;
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === "string")) return true;
  if (!rules.commands.has(args[0]) && !rules.commands.has(`${args[0]} ${args[1]}`)) return true;
  return args.some((arg) => rules.flags.test(arg));
}
