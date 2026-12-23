/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  type AppContext,
  appInfoSchema,
  type CreateResourceInput,
  clusterVersionSchema,
  createResourceSchema,
  DEFAULT_POD_LOGS_TAIL_LINES,
  type DeletePodInput,
  type DeleteResourceInput,
  deletePodSchema,
  deleteResourceSchema,
  type HelmInput,
  helmSchema,
  isKnownToolName as isKnownShortName,
  isMutatingToolName as isMutatingShortName,
  type KubeClient,
  type KubectlInput,
  kubectlSchema,
  MUTATING_TOOL_NAMES,
  type PatchResourceInput,
  type PodLogsInput,
  type PreparationReports,
  ProcessRegistry,
  patchResourceSchema,
  podLogsSchema,
  READ_ONLY_TOOL_NAMES,
  type ResourcesInput,
  type RolloutRestartInput,
  resourcesSchema,
  rolloutRestartSchema,
  runAppInfo,
  runClusterVersion,
  runCreateResource,
  runDeletePod,
  runDeleteResource,
  runHelm,
  runKubectl,
  runPatchResource,
  runPodLogs,
  runResources,
  runRolloutRestart,
  runUpdateResource,
  runWarningEvents,
  TOOL_DESCRIPTIONS,
  type UpdateResourceInput,
  updateResourceSchema,
  type WarningEventsInput,
  warningEventsSchema,
} from "@freelensapp/agent-tools";
import { RESERVED_MCP_SERVER_NAME } from "../../common/protocol";

import type { McpSdkServerConfigWithInstance, SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";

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
 * Build an in-process MCP server exposing the Kubernetes tools, bound to a
 * single cluster's kube client. `appContext` is read on each call too. `podLogsTailLines` is read lazily on each call
 * so a preference change applies without rebuilding the server. The kubectl
 * and helm tools report the preparation of their kubectl to `preparations`.
 * `onCancelled` gets the `tool_use` id of a call that Claude Code cancels, which
 * comes before the call's result.
 */
export function createKubeMcpServer(
  client: KubeClient,
  appContext: () => AppContext,
  podLogsTailLines: () => number = () => DEFAULT_POD_LOGS_TAIL_LINES,
  registry: ProcessRegistry = new ProcessRegistry(),
  preparations?: PreparationReports,
  onCancelled?: (callId: string) => void,
): McpSdkServerConfigWithInstance {
  const cli = { clusterId: client.clusterId, ensureConnected: client.ensureConnected, registry, preparations };
  const watched = (tools: SdkMcpToolDefinition<any>[]): SdkMcpToolDefinition<any>[] =>
    tools.map((definition) => ({
      ...definition,
      handler: (args, extra) => {
        const callId = toolUseIdOf(extra);
        if (callId) signalOf(extra)?.addEventListener("abort", () => onCancelled?.(callId), { once: true });
        return definition.handler(args, extra);
      },
    }));
  return createSdkMcpServer({
    name: MCP_SERVER_NAME,
    version: "0.1.0",
    tools: watched([
      tool("freelens_resources", TOOL_DESCRIPTIONS.freelens_resources, resourcesSchema, (args: ResourcesInput) =>
        guard(() => runResources(client, args)),
      ),
      tool("freelens_pod_logs", TOOL_DESCRIPTIONS.freelens_pod_logs, podLogsSchema, (args: PodLogsInput) =>
        guard(() => runPodLogs(client, args, podLogsTailLines())),
      ),
      tool(
        "freelens_warning_events",
        TOOL_DESCRIPTIONS.freelens_warning_events,
        warningEventsSchema,
        (args: WarningEventsInput) => guard(() => runWarningEvents(client, args)),
      ),
      tool("freelens_cluster_version", TOOL_DESCRIPTIONS.freelens_cluster_version, clusterVersionSchema, () =>
        guard(() => runClusterVersion(client)),
      ),
      // Claude Code puts tools behind a search and shows Claude their names only. This name does not tell
      // that the namespace filter is here, so Claude would answer that it cannot see it.
      tool(
        "freelens_app_info",
        TOOL_DESCRIPTIONS.freelens_app_info,
        appInfoSchema,
        () => guard(() => runAppInfo(client.clusterId, appContext())),
        { alwaysLoad: true },
      ),
      tool(
        "freelens_create_resource",
        TOOL_DESCRIPTIONS.freelens_create_resource,
        createResourceSchema,
        (args: CreateResourceInput) => guard(() => runCreateResource(client, args)),
      ),
      tool(
        "freelens_update_resource",
        TOOL_DESCRIPTIONS.freelens_update_resource,
        updateResourceSchema,
        (args: UpdateResourceInput) => guard(() => runUpdateResource(client, args)),
      ),
      tool(
        "freelens_patch_resource",
        TOOL_DESCRIPTIONS.freelens_patch_resource,
        patchResourceSchema,
        (args: PatchResourceInput) => guard(() => runPatchResource(client, args)),
      ),
      tool(
        "freelens_delete_resource",
        TOOL_DESCRIPTIONS.freelens_delete_resource,
        deleteResourceSchema,
        (args: DeleteResourceInput) => guard(() => runDeleteResource(client, args)),
      ),
      tool("freelens_delete_pod", TOOL_DESCRIPTIONS.freelens_delete_pod, deletePodSchema, (args: DeletePodInput) =>
        guard(() => runDeletePod(client, args)),
      ),
      tool(
        "freelens_rollout_restart",
        TOOL_DESCRIPTIONS.freelens_rollout_restart,
        rolloutRestartSchema,
        (args: RolloutRestartInput) => guard(() => runRolloutRestart(client, args)),
      ),
      tool("freelens_kubectl", TOOL_DESCRIPTIONS.freelens_kubectl, kubectlSchema, (args: KubectlInput, extra) =>
        guard(() => runKubectl(cli, args, toolUseIdOf(extra), signalOf(extra))),
      ),
      tool("freelens_helm", TOOL_DESCRIPTIONS.freelens_helm, helmSchema, (args: HelmInput, extra) =>
        guard(() => runHelm(cli, args, toolUseIdOf(extra), signalOf(extra))),
      ),
    ]),
  });
}
