/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Remote Control: Claude Code connects the running session to claude.ai, where
// the user follows the chat and answers it from a browser or a phone.

import { MUTATING_QUALIFIED_TOOL_NAMES, qualifyToolName } from "../tools/mcp-server";

import type {
  Query,
  SDKUserMessage,
  PermissionMode as SdkPermissionMode,
  Settings,
} from "@anthropic-ai/claude-agent-sdk";

import type { PermissionMode } from "../../common/protocol";

/** The mode of Claude Code for each mode of the chat, so that a remote client shows it. It has none like `yolo`. */
export const CLAUDE_MODES: Record<PermissionMode, SdkPermissionMode> = {
  manual: "default",
  acceptEdits: "acceptEdits",
  plan: "plan",
  auto: "auto",
  yolo: "auto",
};

/** The mode of the chat for one that Claude Code reports; `undefined` for a mode the chat does not have. */
export function chatMode(claudeMode: string): PermissionMode | undefined {
  return (["manual", "acceptEdits", "plan", "auto"] as const).find((mode) => CLAUDE_MODES[mode] === claudeMode);
}

const POD_LOGS_TOOL = qualifyToolName("freelens_pod_logs");

/**
 * Settings that keep every gated call going through `canUseTool`, and so the
 * decision with the permission mode of the chat. A remote client can answer an
 * approval with "always allow", which adds an allow rule to the session, and in
 * its `auto` mode Claude Code lets a model approve calls. An `ask` rule wins over
 * both; only `bypassPermissions` skips it, and is turned off.
 */
export function approvalGuard(externalServers: string[]): Pick<Settings, "permissions" | "useAutoModeDuringPlan"> {
  return {
    permissions: {
      ask: [
        ...MUTATING_QUALIFIED_TOOL_NAMES,
        POD_LOGS_TOOL,
        // The rule matches the name as Claude Code writes it in the names of the tools.
        ...externalServers.map((name) => `mcp__${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`),
      ],
      disableBypassPermissionsMode: "disable",
    },
    useAutoModeDuringPlan: false,
  };
}

/** The method is in the SDK, but not in its types yet. */
interface RemoteControlQuery {
  enableRemoteControl?: (enabled: boolean, name?: string) => Promise<{ session_url?: unknown } | undefined>;
}

/** Turn Remote Control of a session on or off; resolves with the address of the session at claude.ai once on. */
export async function switchRemoteControl(handle: Query, enabled: boolean, name?: string): Promise<string | undefined> {
  const remote = handle as unknown as RemoteControlQuery;
  if (typeof remote.enableRemoteControl !== "function") {
    throw new Error("This version of the Claude Agent SDK has no Remote Control.");
  }
  const url = (await remote.enableRemoteControl(enabled, name))?.session_url;
  // It becomes a link in the chat.
  return typeof url === "string" && url.startsWith("https://claude.ai/") ? url : undefined;
}

/** What Claude Code writes into the conversation by itself: a local command, the summary of a compaction, a stop. */
const OWN_TEXT =
  /^(<(command-|local-command-|system-reminder)|This session is being continued from|\[Request interrupted by user)/;

/** The text of a prompt in a `user` message of the stream; `undefined` for a tool result and for Claude Code's own text. */
export function promptText(message: Pick<SDKUserMessage, "message" | "isSynthetic" | "parent_tool_use_id">) {
  if (message.isSynthetic || message.parent_tool_use_id) return undefined;
  const { content } = message.message;
  const text =
    typeof content === "string"
      ? content
      : content
          .map((block) => (block.type === "text" ? block.text : ""))
          .filter(Boolean)
          .join("\n\n");
  const trimmed = text.trim();
  return trimmed && !OWN_TEXT.test(trimmed) ? trimmed : undefined;
}
