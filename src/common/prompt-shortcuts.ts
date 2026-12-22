/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Quick-prompt chips rendered above the chat input: a fixed set of built-in
// prompts plus any user-defined entries parsed from the `promptShortcuts`
// preference. Kept renderer-free so the parser can be unit-tested directly.

/** A single quick-prompt chip: a short title and the prompt it puts into the composer. */
export interface PromptShortcut {
  title: string;
  prompt: string;
}

/**
 * The built-in chips, about the whole cluster; the "Ask Claude" dialog has the
 * questions about one object. As there, a question for a cause asks for a fix
 * without applying it, and one about recent things says since when.
 */
export const BUILTIN_PROMPT_SHORTCUTS: readonly PromptShortcut[] = [
  {
    title: "Check cluster health",
    prompt:
      "Check the health of this cluster: node conditions, workloads that are not ready, and warning events of the " +
      "last hour. Summarize the problems, the most serious first.",
  },
  {
    title: "Why are pods failing?",
    prompt:
      "Find the pods that are crashing, restarting or pending. Group those with the same root cause, explain it, and " +
      "suggest a fix, without applying it.",
  },
  {
    title: "What changed recently?",
    prompt:
      "What changed in this cluster in the last 24 hours? Look for rollouts, Helm releases, and objects created or " +
      "updated, and point out what could have caused a problem.",
  },
  {
    title: "Review capacity",
    prompt:
      "Review the capacity of this cluster: CPU and memory requests and limits against what the nodes can allocate, " +
      "and workloads without requests. Start with a summary, then list only the most important findings.",
  },
  {
    title: "Review security",
    prompt:
      "Review the security of the workloads in this cluster: privileged containers, containers that run as root, " +
      "hostPath volumes, and RBAC bindings that grant too much. Do not read the values of Secrets. Start with a " +
      "summary, then list only the most important findings.",
  },
];

/**
 * Parse the `promptShortcuts` preference (a JSON array of `{ title, prompt }`).
 * Entries missing either string field are skipped; invalid JSON or a non-array
 * value yields no custom chips. Never throws.
 */
export function parsePromptShortcuts(json: string): PromptShortcut[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const shortcuts: PromptShortcut[] = [];
  for (const entry of parsed) {
    if (entry && typeof entry === "object") {
      const { title, prompt } = entry as { title?: unknown; prompt?: unknown };
      if (typeof title === "string" && typeof prompt === "string") {
        shortcuts.push({ title, prompt });
      }
    }
  }
  return shortcuts;
}
