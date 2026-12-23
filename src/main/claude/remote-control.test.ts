/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { approvalGuard, connectionError, promptText, switchRemoteControl } from "./remote-control";

import type { Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

describe("approvalGuard", () => {
  it("asks for every gated tool, and names an external server as Claude Code does", () => {
    const { permissions } = approvalGuard(["my server.x"]);
    expect(permissions?.ask).toEqual(
      expect.arrayContaining([
        "mcp__freelens-kube__freelens_kubectl",
        "mcp__freelens-kube__freelens_helm",
        "mcp__freelens-kube__freelens_pod_logs",
        "mcp__my_server_x",
      ]),
    );
    // One tool reads a Secret and everything else, so `canUseTool` tells them apart.
    expect(permissions?.ask).toContain("mcp__freelens-kube__freelens_resources");
    // The other reads are allowed without a question.
    expect(permissions?.ask).not.toContain("mcp__freelens-kube__freelens_warning_events");
    expect(permissions?.disableBypassPermissionsMode).toBe("disable");
  });
});

describe("switchRemoteControl", () => {
  const handle = (answer: unknown) => ({ enableRemoteControl: vi.fn(async () => answer) }) as unknown as Query;

  it("resolves with the address at claude.ai only", async () => {
    const url = "https://claude.ai/code/session_1";
    expect(await switchRemoteControl(handle({ session_url: url }), true, "n")).toBe(url);
    expect(
      await switchRemoteControl(handle({ session_url: "https://claude.ai.example.com/" }), true, "n"),
    ).toBeUndefined();
    expect(await switchRemoteControl(handle(undefined), false)).toBeUndefined();
  });

  it("says so when the SDK has no Remote Control", async () => {
    await expect(switchRemoteControl({} as Query, true)).rejects.toThrow("no Remote Control");
  });
});

describe("promptText", () => {
  const text = (content: unknown, more: Partial<SDKUserMessage> = {}) =>
    promptText({ message: { role: "user", content }, parent_tool_use_id: null, ...more } as SDKUserMessage);

  it("takes the text of a prompt", () => {
    expect(text(" hello ")).toBe("hello");
    expect(text([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }])).toBe("a\n\nb");
  });

  it("leaves out tool results, subagents and what Claude Code writes itself", () => {
    expect(text([{ type: "tool_result", tool_use_id: "t", content: "x" }])).toBeUndefined();
    expect(text("prompt of a subagent", { parent_tool_use_id: "t" })).toBeUndefined();
    expect(text("a skill", { isSynthetic: true })).toBeUndefined();
    expect(text("<local-command-stdout>done</local-command-stdout>")).toBeUndefined();
    expect(text("This session is being continued from a previous conversation.")).toBeUndefined();
    expect(text([{ type: "text", text: "[Request interrupted by user for tool use]" }])).toBeUndefined();
  });
});

describe("connectionError", () => {
  it("replaces the hint at a log that the user does not have, and keeps any other error", () => {
    expect(connectionError("Session creation failed \u2014 see debug log")).toBe(
      "Could not connect to claude.ai (Session creation failed). Check the internet connection and try again.",
    );
    expect(connectionError("Not logged in")).toBe("Not logged in");
  });
});
