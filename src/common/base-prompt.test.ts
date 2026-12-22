/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { basePromptToStore, buildPromptAppend, DEFAULT_BASE_PROMPT } from "./base-prompt";

describe("buildPromptAppend", () => {
  const parts = { basePrompt: "", rules: "", clusterRules: "", clusterName: "prod" };

  it.each(["", " \n\t "])("takes the default for the blank prompt %j", (blank) => {
    const text = buildPromptAppend({ ...parts, basePrompt: blank, rules: blank, clusterRules: blank });
    expect(text).toBe(DEFAULT_BASE_PROMPT.replace("{clusterName}", "prod"));
    expect(text).toContain('cluster "prod"');
  });

  it("puts the name of the cluster into a changed prompt as it is", () => {
    expect(
      buildPromptAppend({ ...parts, basePrompt: "On {clusterName}, only {clusterName}.", clusterName: "a$&b" }),
    ).toBe("On a$&b, only a$&b.");
  });

  it("adds the rules of the user after the prompt, those of the cluster last", () => {
    expect(buildPromptAppend({ ...parts, basePrompt: "Base.", rules: " Be brief. " })).toBe(
      "Base.\n\nAdditional user rules:\nBe brief.",
    );
    expect(
      buildPromptAppend({ ...parts, basePrompt: "Base.", rules: "Be brief.", clusterRules: "Production.\n" }),
    ).toMatch(/^Base\.\n\nAdditional user rules:\nBe brief\.\n\nUser rules for this cluster, .*:\nProduction\.$/);
  });
});

describe("basePromptToStore", () => {
  it("stores nothing for a blank or an unchanged prompt", () => {
    expect(basePromptToStore("  \n")).toBe("");
    expect(basePromptToStore(`${DEFAULT_BASE_PROMPT}\n`)).toBe("");
    expect(basePromptToStore(" Mine. ")).toBe("Mine.");
  });
});
