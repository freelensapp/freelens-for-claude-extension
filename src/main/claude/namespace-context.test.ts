/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { NamespaceContext } from "./namespace-context";

const view = (...selected: string[]) => ({ listed: ["a", "b"], selected });

describe("NamespaceContext", () => {
  it("adds nothing while the filter shows all namespaces or is not known", () => {
    const context = new NamespaceContext();
    expect(context.forPrompt("hi", undefined)).toBeUndefined();
    expect(context.forPrompt("hi", view())).toBeUndefined();
  });

  it("tells each change once, also the one back to all", () => {
    const context = new NamespaceContext();
    expect(context.forPrompt("hi", view("a", "b"))).toContain("to: a, b.");
    expect(context.forPrompt("hi", view("a", "b"))).toBeUndefined();
    expect(context.forPrompt("hi", view())).toContain("all namespaces");
    expect(context.forPrompt("hi", view())).toBeUndefined();
  });

  it("leaves a command alone and tells with the prompt after it", () => {
    const context = new NamespaceContext();
    expect(context.forPrompt("/compact", view("a"))).toBeUndefined();
    expect(context.forPrompt("hi", view("a"))).toContain("to: a.");
  });

  it("tells all namespaces too when the conversation may still name others", () => {
    const context = new NamespaceContext();
    context.forPrompt("hi", view("a"));
    context.forget();
    expect(context.forPrompt("hi", view())).toContain("all namespaces");
    context.reset();
    expect(context.forPrompt("hi", view())).toBeUndefined();
  });
});
