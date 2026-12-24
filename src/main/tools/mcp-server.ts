/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  createTools,
  isKnownToolName as isKnownShortName,
  isMutatingToolName as isMutatingShortName,
  MUTATING_TOOL_NAMES,
  READ_ONLY_TOOL_NAMES,
  type ToolName,
  type ToolsConfig,
} from "@freelensapp/agent-tools";
import { RESERVED_MCP_SERVER_NAME } from "../../common/protocol";

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";

/** MCP server name; combined with tool names to form `mcp__<server>__<tool>`. */
export const MCP_SERVER_NAME = RESERVED_MCP_SERVER_NAME;

/** Qualify a short tool name to its `mcp__<server>__<tool>` form. */
export function qualifyToolName(name: string): string {
  return `mcp__${MCP_SERVER_NAME}__${name}`;
}

/** The short tool name from a fully-qualified `mcp__<server>__<tool>`, or the input unchanged. */
export function unqualifyToolName(name: string): string {
  const prefix = `mcp__${MCP_SERVER_NAME}__`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/** Fully-qualified read-only tool names for the SDK `allowedTools` option. */
export const ALLOWED_TOOL_NAMES = READ_ONLY_TOOL_NAMES.map(qualifyToolName);

/** Fully-qualified mutating tool names (never in `allowedTools`). */
export const MUTATING_QUALIFIED_TOOL_NAMES = MUTATING_TOOL_NAMES.map(qualifyToolName);

/** Whether a fully-qualified or short tool name is one of ours. */
export function isKnownToolName(name: string): boolean {
  return isKnownShortName(unqualifyToolName(name));
}

/** Whether a fully-qualified or short tool name is a mutating tool. */
export function isMutatingToolName(name: string): boolean {
  return isMutatingShortName(unqualifyToolName(name));
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

/**
 * Run a tool body, converting any thrown error into an explanatory result
 * flagged `isError`, which Claude Code passes on as the `is_error` of the
 * call's `tool_result`.
 */
async function guard(run: () => Promise<string>) {
  try {
    return textResult(await run());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...textResult(`Tool error: ${message}`), isError: true };
  }
}

/** The `_meta` key under which Claude Code sends the `tool_use` id of an MCP tool call. */
const TOOL_USE_ID_META_KEY = "claudecode/toolUseId";

/**
 * The `tool_use` id of the call a tool handler runs for, from the `_meta` of
 * the MCP request, which the SDK passes to the handler in `extra`. Undefined
 * when Claude Code does not send it.
 */
export function toolUseIdOf(extra: unknown): string | undefined {
  if (!extra || typeof extra !== "object") return undefined;
  const meta = (extra as { _meta?: unknown })._meta;
  if (!meta || typeof meta !== "object") return undefined;
  const id = (meta as Record<string, unknown>)[TOOL_USE_ID_META_KEY];
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/** The signal of the MCP request, which the SDK aborts when Claude Code cancels the call. */
function signalOf(extra: unknown): AbortSignal | undefined {
  const signal = (extra as { signal?: unknown } | undefined)?.signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

/**
 * Claude Code puts tools behind a search and shows Claude their names only.
 * These names do not tell what is there: Claude would answer that it cannot see
 * the namespace filter.
 */
const ALWAYS_LOADED: readonly ToolName[] = ["freelens_app_info"];

/**
 * Build an in-process MCP server exposing the Kubernetes tools, bound to the
 * cluster of the client in `config`. `onCancelled` gets the `tool_use` id of a
 * call that Claude Code cancels, which comes before the call's result.
 */
export function createKubeMcpServer(
  config: ToolsConfig,
  onCancelled?: (callId: string) => void,
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: MCP_SERVER_NAME,
    version: "0.1.0",
    tools: createTools(config).map(({ name, description, schema, run }) =>
      tool(
        name,
        description,
        schema,
        (args, extra) => {
          const id = toolUseIdOf(extra);
          const signal = signalOf(extra);
          if (id) signal?.addEventListener("abort", () => onCancelled?.(id), { once: true });
          return guard(() => run(args, { id, signal }));
        },
        { alwaysLoad: ALWAYS_LOADED.includes(name) },
      ),
    ),
  });
}
