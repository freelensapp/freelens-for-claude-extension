/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Shared request/response and SSE event types for the local HTTP bridge
// between the main process (Claude Agent SDK) and the renderer chat UI.
//
// This module must have no runtime dependencies: it is imported by both
// processes and only declares types plus a couple of tiny pure helpers for
// encoding/decoding SSE frames.

/** Result of Claude Code detection, reported by `GET /status`. */
export interface StatusResponse {
  /** Whether the bridge server itself finished starting. */
  ready: boolean;
  claudeCode: {
    found: boolean;
    path?: string;
    /** Set with `found: false` too, when the installation is too old. */
    version?: string;
    error?: string;
  };
}

/**
 * The built-in in-process MCP server name. Also the reserved name that a
 * user-supplied MCP configuration cannot reuse; shared by the config parser,
 * the session manager, and the tests.
 */
export const RESERVED_MCP_SERVER_NAME = "freelens-kube";

/** Body of `POST /clusters/:id/messages`. */
export interface SendMessageRequest {
  text: string;
}

/** A single plan rate-limit window (5-hour, 7-day, or per-model). */
export interface UsageWindow {
  /** Display label, e.g. "Session (5hr)", "Weekly (7 day)", "Weekly Fable". */
  label: string;
  /** Percentage of the window used, 0-100, or null when unknown. */
  utilization: number | null;
  /** ISO 8601 timestamp when the window resets, or null when unknown. */
  resetsAt: string | null;
}

/** One behavioral characteristic contributing to limits usage. */
export interface UsageBehavior {
  /** Stable behavior key; the renderer maps it to a sentence and a tip. */
  key:
    | "cache_miss"
    | "long_context"
    | "subagent_heavy"
    | "high_parallel"
    | "cron"
    | "max_effort"
    | "workflow"
    | "always_on_context"
    | "large_tool_results";
  /** Share of the weighted local usage attributed to this behavior, 0-100. */
  pct: number;
}

/** "What's contributing to your limits usage?" data for one time window. */
export interface UsageContributing {
  behaviors: UsageBehavior[];
}

/**
 * Response of `GET /clusters/:id/usage`: the data behind the `/usage` command.
 * Account details plus claude.ai plan rate-limit windows and the local
 * "what's contributing" breakdown. Fetching initializes the cluster's Claude
 * Code session (without running a turn). Fields are absent when the SDK cannot
 * report them (API-key sessions have no plan limits; `contributing` is null for
 * non-subscriber sessions or when the local scan fails).
 */
export interface ClusterUsageResponse {
  account: {
    /** Human-readable auth method, e.g. "Claude AI" for a first-party login. */
    authMethod?: string;
    email?: string;
    organization?: string;
    /** Human-readable plan, e.g. "Claude Team". */
    plan?: string;
  };
  /** False for API key / Bedrock / Vertex sessions where plan limits do not apply. */
  rateLimitsAvailable: boolean;
  windows: UsageWindow[];
  contributing?: { day: UsageContributing; week: UsageContributing } | null;
  /** Present when the usage data could not be fetched at all. */
  error?: string;
}

/** One limit of the Claude plan. */
export interface PlanLimit {
  /** Percentage of the limit in use, 0-100. */
  utilization: number;
  /** ISO timestamp of the end of the window, `null` when it is not known. */
  resetsAt: string | null;
}

/** The limits of the Claude plan; `null` for one that the plan does not have, both without a plan. */
export interface PlanLimits {
  fiveHour: PlanLimit | null;
  sevenDay: PlanLimit | null;
}

/** Remote Control of a chat: whether it is connected to claude.ai, and its address there. */
export interface RemoteControlState {
  state: "off" | "connecting" | "connected";
  url?: string;
  /** Why the connection ended by itself. */
  error?: string;
}

/** Response of `POST /clusters/:id/remote-control`; `error` says why Claude Code refused. */
export interface RemoteControlResponse {
  error?: string;
}

/** One category in the context-window breakdown (mirrors Claude Code `/context`). */
export interface ContextCategory {
  /** e.g. "System prompt", "System tools", "MCP tools", "Memory files", "Skills", "Messages". */
  name: string;
  /** Tokens attributed to this category. */
  tokens: number;
  /** CSS color the SDK assigns the category, reused for the donut segments and swatches. */
  color: string;
}

/**
 * Response of `GET /clusters/:id/context`: the data behind the `/context`
 * command. The current context-window occupancy broken down by category.
 * Fetching initializes the cluster's Claude Code session (without running a
 * turn). `error` is present when the breakdown could not be fetched at all.
 */
export interface ClusterContextResponse {
  /** The model id the context was measured against, e.g. "claude-opus-5". */
  model: string;
  categories: ContextCategory[];
  /** Tokens currently occupying the context window (sum of the categories). */
  totalTokens: number;
  /** The usable context window size in tokens. */
  maxTokens: number;
  /** Percentage of the context window in use, 0-100. */
  percentage: number;
  /** Present when the context data could not be fetched. */
  error?: string;
}

/** Body of `POST /permissions/:requestId`. */
export interface ResolvePermissionRequest {
  behavior: PermissionBehavior;
}

/** Body of `POST /clusters/:id/permission-mode`. */
export interface SetPermissionModeRequest {
  mode: PermissionMode;
}

/** Body of `POST /clusters/:id/model`. `null` restores the Claude Code default. */
export interface SetModelRequest {
  model: string | null;
}

/** Reasoning-effort level, mirroring the Claude Agent SDK's `EffortLevel`. */
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

/** Every effort level, most to least reasoning. */
export const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** Whether a value is a known effort level. */
export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

/** Body of `POST /clusters/:id/effort`. `null` goes back to the user's Claude Code settings, else to the model's default. */
export interface SetEffortRequest {
  effort: EffortLevel | null;
}

/**
 * Static model aliases: the fallback of the model picker when the live
 * catalog (see {@link ClusterModelsResponse}) cannot be fetched, and the
 * choices of the Default model preference, which has no cluster session to
 * query. A `null`/absent selection means "Claude Code default".
 *
 * These are Claude Code family aliases, not pinned ids. The extension passes
 * them to Claude Code as they are, and Claude Code resolves each to the newest
 * model of its family for the installation, account and provider. Ordered
 * most-capable first.
 */
export const MODEL_CHOICES = ["fable", "opus", "sonnet", "haiku"] as const;

/** Whether a value is one of the static fallback model aliases. */
export function isModelChoice(value: unknown): value is (typeof MODEL_CHOICES)[number] {
  return typeof value === "string" && (MODEL_CHOICES as readonly string[]).includes(value);
}

/** One entry in the live model picker, sourced from the installed Claude Code build. */
export interface ModelChoice {
  /** Value to POST to `/clusters/:id/model` — an alias (e.g. "opus") or a pinned id. */
  value: string;
  /** Human-readable name, e.g. "Claude Opus 5". */
  displayName: string;
  /** The wire model id this choice resolves to, as the installed Claude Code reports it. */
  resolvedModel?: string;
}

/**
 * Response of `GET /clusters/:id/models`: the live list of model choices the
 * installed Claude Code build actually supports, sourced from the SDK's own
 * catalog so it always matches what `POST .../model` will accept (including
 * pinned versions like a specific Opus release, when the SDK exposes them).
 * Fetching initializes the cluster's Claude Code session (without running a
 * turn). `error` is present when the list could not be fetched at all, in
 * which case the renderer falls back to {@link MODEL_CHOICES}.
 */
export interface ClusterModelsResponse {
  models: ModelChoice[];
  /**
   * The wire model id the "Default" choice currently resolves to, taken
   * from the SDK catalog's own "use the default" entry. Lets the picker show
   * what "Default" means before any turn has run and set
   * {@link SessionEventMap.session_meta}'s `resolvedModel`.
   */
  defaultResolvedModel?: string;
  error?: string;
}

/** The classification attached to an `error` event. */
export type SessionErrorKind = "not_found" | "auth" | "other";

/** Session lifecycle state reflected in the status strip. */
export type SessionState = "idle" | "working";

/**
 * Per-cluster approval policy, in the order of the chat's selector, which is
 * the one of the Claude app. A gated read is a pod log read or a kubectl or
 * helm call recognized as a read; other reads run in every mode.
 * - `manual`: gated reads and mutations pause on an approval card (default).
 * - `acceptEdits`: gated reads run, and so do the dedicated tools that create,
 *   update or patch a resource; other mutations pause on an approval card.
 * - `plan`: gated reads run, everything else is denied, until the user approves
 *   the plan that Claude presents.
 * - `auto`: everything runs, except that a destructive call pauses on an
 *   approval card (never persisted).
 * - `yolo`: everything runs (never persisted, and only while a preference
 *   allows it).
 */
export const PERMISSION_MODES = ["manual", "acceptEdits", "plan", "auto", "yolo"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** The tool of Claude Code that asks the user to approve the plan and to leave the `plan` mode. */
export const EXIT_PLAN_MODE_TOOL = "ExitPlanMode";

/** Whether a value received or loaded from disk is a permission mode. */
export function isPermissionMode(value: unknown): value is PermissionMode {
  return (PERMISSION_MODES as readonly unknown[]).includes(value);
}

/** How a permission request was resolved. */
export type PermissionBehavior = "allow" | "deny";

/**
 * How a tool call ended, as main tells it apart. Claude Code marks an error,
 * a denial and a stopped call alike with `is_error`, so main decides from what
 * it knows of the call rather than from the text of its result.
 * - `success`: the tool returned a result; a non-zero exit of kubectl or helm
 *   is one, as the command ran.
 * - `error`: the call failed in the tool, or Claude Code marked its result
 *   `is_error` for a reason of its own.
 * - `denied`: the call was not permitted: Deny on its approval card, Plan
 *   mode, or a tool the chat does not allow.
 * - `interrupted`: the call was still open when the user stopped the turn.
 */
export type ToolOutcome = "success" | "error" | "denied" | "interrupted";

/**
 * SSE event payloads, keyed by event type. Each entry is serialized as one
 * `data:` line with a matching `event:` type on the wire.
 */
export interface SessionEventMap {
  status: { state: SessionState };
  /** `timestamp` is the ISO 8601 time the prompt was sent; absent on transcripts saved before it was added. */
  user_message: { text: string; timestamp?: string };
  assistant_delta: { text: string };
  /** Live-only reasoning deltas, accumulated into the streaming answer's fold; not persisted. */
  assistant_thinking: { delta: string };
  /** A completed assistant message; `reasoning` carries the turn's accumulated thinking (persisted). */
  assistant_message: { text: string; reasoning?: string };
  /** Printable output of a native Claude Code slash command (e.g. `/compact`). Persisted. */
  local_command_output: { content: string };
  /**
   * `callId` is the SDK `tool_use` block id, absent for replayed M1 transcripts.
   * `parentCallId` is set when the call happened inside a subagent: the `Agent` call's id.
   */
  tool_call: { toolName: string; input: unknown; callId?: string; parentCallId?: string };
  /**
   * `callId` is the block's `tool_use_id`, absent for replayed M1 transcripts.
   * `parentCallId` is set when the result belongs to a subagent tool call.
   * `outcome` is absent on transcripts saved before it was added.
   */
  tool_result: { toolName: string; summary: string; callId?: string; parentCallId?: string; outcome?: ToolOutcome };
  /**
   * The preparation of the kubectl a `freelens_kubectl` or `freelens_helm`
   * call runs with (download, verification, waiting for another preparation),
   * as the host reports it. `callId` is the call's `tool_use` id. Each event is
   * a full snapshot, not a delta. `preparing` events are live-only, and a new
   * subscriber gets the latest one of a call still preparing; the event that
   * ends a preparation with something to show (`failed`, `stopped`, or
   * `problems`) is persisted.
   */
  tool_progress: {
    callId: string;
    state: "preparing" | "done" | "failed" | "stopped";
    /** The host's last phase message, verbatim; absent while downloading. */
    phase?: string;
    /** Bytes received so far while kubectl downloads. */
    transferred?: number;
    /** The size of the download, when the server sent one. */
    total?: number;
    /** The problems the preparation went on from, in the order reported. */
    problems?: string[];
    /** Why the preparation failed (`failed` only). */
    error?: string;
  };
  turn_complete: Record<string, never>;
  /**
   * The turn the user stopped ended without completing. Sent instead of the
   * `error` that such an end gives otherwise, as the stop was the user's
   * decision, not a failure. Persisted.
   */
  turn_stopped: Record<string, never>;
  /** Per-turn token usage from the SDK `result` message. */
  usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number };
  /**
   * Live context-window occupancy for the composer donut, refreshed after each
   * turn. Not persisted: the session re-emits the latest value to new
   * subscribers. Absent on Claude Code builds without the context API.
   */
  context: { percentage: number; totalTokens: number; maxTokens: number; model: string };
  /**
   * The limits of the Claude plan for the composer donut, refreshed when a session
   * starts and after each turn of any cluster, as every chat uses the same account.
   * Not persisted. Absent when Claude Code cannot report them.
   */
  limits: PlanLimits;
  /** Remote Control of the chat, sent on each change and to a new subscriber. Not persisted: a new session starts with what the preferences say. */
  remote_control: RemoteControlState;
  /** Claude Code dropped the conversation, as for a `/clear` of a remote client: the chat starts empty again. */
  conversation_reset: Record<string, never>;
  /** Native Claude Code conversation compaction; `idle` is the one the extension starts while the user is away. */
  compaction: { trigger: "manual" | "auto" | "idle"; preTokens: number };
  /** `canRetry` marks errors a Retry button can re-run (a user turn exists). */
  error: { message: string; kind: SessionErrorKind; canRetry?: boolean };
  /** A mutating tool is awaiting user approval. */
  permission_request: {
    requestId: string;
    toolName: string;
    /** Short human header, e.g. `UPDATE SERVICE` or `DELETE POD (evict)`. */
    actionTitle: string;
    /** The tool input, echoed for the dialog. */
    input: unknown;
    /** The tool input rendered as YAML. */
    proposedYaml: string;
    /** Pre-change YAML of the target resource (managedFields stripped), best-effort. */
    currentYaml?: string;
    /** Unified diff from `currentYaml` to the proposed manifest (updates only). */
    diff?: string;
    /** The call has to do with a Secret, whose values are masked in all of the above. */
    hidesSecret?: true;
  };
  /**
   * A pending permission request was resolved (by the user or automatically).
   * `stopped` marks a request that nobody decided: the user stopped the turn
   * while it was pending, so it is denied to the model and shown as stopped.
   * `automatic` marks one that the permission mode allowed without asking.
   */
  permission_resolved: {
    requestId: string;
    behavior: PermissionBehavior;
    reason?: string;
    stopped?: boolean;
    automatic?: boolean;
    /** Answered from claude.ai or the Claude app; Claude Code does not say how. */
    remote?: boolean;
  };
  /** Session metadata pushed to a new subscriber before the transcript replay. */
  session_meta: {
    permissionMode: PermissionMode;
    resumed: boolean;
    /** Selected model alias; absent means the Claude Code default. */
    model?: string;
    /** The model id the SDK `init` message resolved to (for the Default label). */
    resolvedModel?: string;
    /** Selected reasoning-effort level; absent means that of the user's Claude Code settings, else the model's default. */
    effort?: EffortLevel;
    /** The level Claude Code applies to the next turn; `null` when it sends none, absent until it is known. */
    appliedEffort?: EffortLevel | null;
    /** Slash commands offered by Claude Code, from the SDK `init` message. */
    slashCommands?: string[];
    /** External MCP servers (never the built-in `freelens-kube`) and their status. */
    mcpServers?: { name: string; status: string }[];
  };
}

export type SessionEventType = keyof SessionEventMap;

/** A discriminated union over all SSE event types. */
export type SessionEvent = {
  [K in SessionEventType]: { type: K; data: SessionEventMap[K] };
}[SessionEventType];

/** Build a strongly-typed session event. */
export function sessionEvent<K extends SessionEventType>(type: K, data: SessionEventMap[K]): SessionEvent {
  return { type, data } as SessionEvent;
}

/**
 * Encode a session event as an SSE frame (`event:` + `data:` + blank line).
 * The data payload is JSON on a single line so the decoder can parse it back.
 */
export function encodeSseEvent(event: SessionEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/** An SSE heartbeat comment used to keep proxies and the socket alive. */
export const SSE_HEARTBEAT = ": heartbeat\n\n";

/**
 * Decode a single SSE frame (the text between blank-line separators) into a
 * `SessionEvent`. Returns `null` for comment-only frames (heartbeats) or
 * frames without a recognizable `event:`/`data:` pair.
 */
export function decodeSseFrame(frame: string): SessionEvent | null {
  let type: string | undefined;
  const dataLines: string[] = [];
  for (const rawLine of frame.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line.length === 0 || line.startsWith(":")) continue;
    const sep = line.indexOf(":");
    const field = sep === -1 ? line : line.slice(0, sep);
    // Per the SSE spec a single leading space after the colon is stripped.
    const value = sep === -1 ? "" : line.slice(sep + 1).replace(/^ /, "");
    if (field === "event") {
      type = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }
  if (type == null || dataLines.length === 0) return null;
  try {
    const data = JSON.parse(dataLines.join("\n"));
    return { type, data } as SessionEvent;
  } catch {
    return null;
  }
}

/** The namespace filter of a cluster in Freelens, as its frame reports it to main. */
export interface NamespaceView {
  /** The namespaces that the filter offers: those of the settings of the cluster when the user listed them there. */
  listed: string[];
  /** The selected ones; empty when all are. */
  selected: string[];
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}

export function isNamespaceView(value: unknown): value is NamespaceView {
  if (!value || typeof value !== "object") return false;
  const { listed, selected } = value as Record<string, unknown>;
  return isNames(listed) && isNames(selected);
}
