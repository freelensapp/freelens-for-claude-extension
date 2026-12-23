/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { joinNames } from "@freelensapp/agent-tools";

import type { NamespaceView } from "../../common/protocol";

/** What stands for the filter that shows all namespaces. */
const ALL = "";

/**
 * Tells Claude the namespace filter along with a prompt, when it does not know
 * it yet. A new conversation starts with all namespaces, so nothing is added
 * for a user who does not use the filter.
 */
export class NamespaceContext {
  /** The filter as the conversation has it; undefined when that is not known. */
  private told: string | undefined = ALL;

  /** A new conversation, in which nothing was told. */
  reset(): void {
    this.told = ALL;
  }

  /** The conversation goes on, but what it still says about the filter is not known: it was resumed or compacted. */
  forget(): void {
    this.told = undefined;
  }

  /** The text to add to a prompt, if any. A command is not a question, and `/compact` would summarize the text away. */
  forPrompt(prompt: string, view: NamespaceView | undefined): string | undefined {
    if (!view || prompt.trimStart().startsWith("/")) return undefined;
    const current = joinNames(view.selected);
    if (current === this.told) return undefined;
    this.told = current;
    if (current === ALL) return "The namespace filter of Freelens is set to all namespaces.";
    return (
      `The user has set the namespace filter of Freelens, which this chat shows too, to: ${current}. ` +
      "Take a question that names no namespace to be about these. Look at others when the user asks for them or for " +
      "the whole cluster, or when the cause of a problem leads there."
    );
  }
}
