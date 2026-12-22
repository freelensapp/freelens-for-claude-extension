/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// What the extension adds to the system prompt of Claude Code in every chat.
// Used by main, which builds the prompt, and by the preferences page, which
// shows the default to edit.

/** Stands for the name of the cluster in the base prompt. */
export const CLUSTER_NAME_PLACEHOLDER = "{clusterName}";

export const DEFAULT_BASE_PROMPT = [
  `You are operating on the Kubernetes cluster "${CLUSTER_NAME_PLACEHOLDER}" through freelens_ tools. ` +
    "Read-only tools (list/get resources, pod logs, warning events, cluster version, details of the Freelens app and its namespace filter) run freely.",
  "Mutating tools (create, update, patch/scale, delete, delete pod, rollout restart) exist, but the chat's " +
    "permission mode, which the user can change at any time, decides whether a mutation asks the user, runs " +
    "or is denied. Prefer reads to discover current state before proposing any mutation, and never retry a denied " +
    "action unless the user asks you to.",
  "The freelens_kubectl and freelens_helm escape-hatch tools can run kubectl or helm directly for anything the " +
    "dedicated tools do not cover, but always prefer the dedicated freelens_ tools; they are the fallback. " +
    "A plain read command, such as kubectl get or helm list with the command first and common flags, is " +
    "recognized as a read; any other call counts as a mutation.",
].join("\n");

/**
 * The base prompt as it is stored: empty for the default, so that a user who
 * did not change it gets the default of a later version.
 */
export function basePromptToStore(text: string): string {
  const trimmed = text.trim();
  return trimmed === DEFAULT_BASE_PROMPT ? "" : trimmed;
}

interface PromptParts {
  /** The base prompt; the default when it is blank. */
  basePrompt: string;
  /** The user's rules for every cluster. */
  rules: string;
  /** The user's rules for this cluster. */
  clusterRules: string;
  clusterName: string;
}

/** The text added to the system prompt. The rules of the cluster come last, as they win over the others. */
export function buildPromptAppend({ basePrompt, rules, clusterRules, clusterName }: PromptParts): string {
  // A function, as a name in a replacement string could hold `$` patterns.
  const base = (basePrompt.trim() || DEFAULT_BASE_PROMPT).replaceAll(CLUSTER_NAME_PLACEHOLDER, () => clusterName);
  const parts = [base];
  if (rules.trim()) parts.push(`Additional user rules:\n${rules.trim()}`);
  if (clusterRules.trim()) {
    parts.push(
      `User rules for this cluster, which take precedence over any rule above that they contradict:\n${clusterRules.trim()}`,
    );
  }
  return parts.join("\n\n");
}
