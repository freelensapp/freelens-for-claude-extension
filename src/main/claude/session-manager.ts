/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  type AppContext,
  type ApprovalTarget,
  disposeKubeClient,
  type ExtensionInfo,
  getKubeClient,
  isReadOnlyCliCall,
  isSensitiveRead,
  type KubeClient,
  maskSecretInput,
  ProcessRegistry,
  stripManagedFields,
  toYaml,
} from "@freelensapp/agent-tools";
import { Common } from "@freelensapp/extensions";
import { reaction } from "mobx";
import { buildPromptAppend } from "../../common/base-prompt";
import { startsRemoteControl } from "../../common/preferences-store";
import {
  type ClusterContextResponse,
  type ClusterModelsResponse,
  type ClusterUsageResponse,
  type EffortLevel,
  EXIT_PLAN_MODE_TOOL,
  isEffortLevel,
  type ModelChoice,
  type NamespaceView,
  type PermissionBehavior,
  type PermissionMode,
  type PlanLimits,
  type RemoteControlResponse,
  type RemoteControlState,
  type SessionErrorKind,
  type SessionEvent,
  type SessionEventMap,
  sessionEvent,
  type ToolOutcome,
} from "../../common/protocol";
import {
  ALLOWED_TOOL_NAMES,
  createKubeMcpServer,
  isKnownToolName,
  isMutatingToolName,
  MCP_SERVER_NAME,
  unqualifyToolName,
} from "../tools/mcp-server";
import { buildContextResponse } from "./context";
import { IdleCompactionTimer, isWorthCompacting } from "./idle-compaction";
import { parseUserMcpConfig } from "./mcp-config";
import { NamespaceContext } from "./namespace-context";
import { PermissionBroker, type ResolveResult } from "./permission-broker";
import { isPersistedToolProgress, PreparationProgress } from "./preparation-progress";
import {
  approvalGuard,
  CLAUDE_MODES,
  chatMode,
  connectionError,
  promptText,
  refusalOf,
  switchRemoteControl,
} from "./remote-control";
import { HIDDEN_RESULT, maskTranscript } from "./secret-display";
import { buildAgents } from "./subagents";
import { buildPlanLimits, buildUsageResponse } from "./usage";
import { type EffortSettings, effortOf, readUserSettings } from "./user-settings";

import type {
  HookInput,
  HookJSONOutput,
  McpServerConfig,
  ModelInfo,
  Query,
  SDKControlGetUsageResponse,
  SDKMessage,
  SDKUserMessage,
  PermissionMode as SdkPermissionMode,
  Settings,
} from "@anthropic-ai/claude-agent-sdk";

import type { PreferencesState } from "../../common/preferences-store";
import type { ChatSessionState } from "../../common/session-store";

/** The read tool that may be gated behind an approval preference. */
const POD_LOGS_TOOL = "freelens_pod_logs";

/**
 * The built-in tools of Claude Code that a chat has. In its `auto` mode Claude
 * Code can run any other without `canUseTool`, which is what refuses them, so
 * they are not offered at all.
 */
const BUILTIN_TOOLS = ["ToolSearch", "Skill", EXIT_PLAN_MODE_TOOL, "ListMcpResourcesTool", "ReadMcpResourceTool"];

/** The built-in tools that delegate to a subagent, offered while the preference is on. */
const SUBAGENT_TOOLS = ["Agent", "TaskStop"];

/** What Claude does in the plan mode, in place of the steps for a change of code, which end in a file with the plan. */
const PLAN_MODE_INSTRUCTIONS =
  "Investigate the cluster with calls that only read. Then write the whole plan in Markdown as a message, as no plan " +
  "file can be written here, and in the same turn call ExitPlanMode to ask for the approval. The user sees the " +
  "message, not your reasoning, so write it for a short plan too. When the user only asks a question, answer it " +
  "without a plan.";

/** What Claude gets when it asks to approve a plan that it did not write. */
const NO_PLAN_MESSAGE =
  "The user has not seen a plan. Write the whole plan in Markdown as a message, then call ExitPlanMode again.";

/** Claude Code built-in tools that must never run against a cluster chat. */
const DISALLOWED_BUILTIN_TOOLS = [
  "Bash",
  "Edit",
  "Write",
  "Read",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "NotebookEdit",
  "Task",
  "TodoWrite",
];

/**
 * Whether an SDK `supportedModels()` entry is the "use the default" pseudo-
 * choice (observed as value `"default"`, display name `"Default (recommended)"`)
 * rather than a selectable model/alias. Matched loosely on both fields since
 * the exact value is not documented.
 */
function isDefaultModelEntry(info: ModelInfo): boolean {
  const value = info.value.trim().toLowerCase();
  return value.length === 0 || value === "default" || /^default\b/i.test(info.displayName);
}

/** Event types kept for transcript replay when a page remounts. */
const PERSISTED_EVENTS = new Set<SessionEvent["type"]>([
  "user_message",
  "assistant_message",
  "tool_call",
  "tool_result",
  "usage",
  "compaction",
  "error",
  "turn_stopped",
  "permission_request",
  "permission_resolved",
  "local_command_output",
]);

/** Read-only tools that the SDK may run without hitting `canUseTool`; pod logs are gated separately. */
const AUTO_ALLOWED_TOOL_NAMES = ALLOWED_TOOL_NAMES.filter((name) => unqualifyToolName(name) !== POD_LOGS_TOOL);

/** How long a new chat waits for Claude Code to clear the conversation before it starts another session instead. */
export const CLEAR_TIMEOUT_MS = 10_000;

/** Delay after the last persisted event before the transcript is flushed to disk. */
const TRANSCRIPT_DEBOUNCE_MS = 500;

/**
 * How long deactivation waits for the sessions to close. The host keeps the
 * extension's IPC handler until `onDeactivate` returns, so a Claude Code that
 * does not exit would fail the next activation.
 */
export const DISPOSE_ALL_TIMEOUT_MS = 5_000;

/** Per-cluster scratch directory holding the resumable transcript. */
function clusterDir(baseDir: string, clusterId: string): string {
  return join(baseDir, "clusters", clusterId);
}

/** Path of the persisted transcript for a cluster. */
function transcriptPath(baseDir: string, clusterId: string): string {
  return join(clusterDir(baseDir, clusterId), "transcript.json");
}

type SessionListener = (event: SessionEvent) => void;

/** A minimal push-based async iterable used as the SDK streaming input. */
class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private readonly buffer: SDKUserMessage[] = [];
  private resolve?: () => void;
  private closed = false;

  push(message: SDKUserMessage): void {
    this.buffer.push(message);
    this.resolve?.();
    this.resolve = undefined;
  }

  close(): void {
    this.closed = true;
    this.resolve?.();
    this.resolve = undefined;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      if (this.buffer.length > 0) {
        yield this.buffer.shift() as SDKUserMessage;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.resolve = resolve;
      });
    }
  }
}

/** Loosely-typed view of an assistant/user message content block. */
interface ContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

/** The token counters carried on the SDK `result` message. */
interface UsageTotals {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

function classifyError(reason: string | undefined): SessionErrorKind {
  if (reason === "authentication_failed" || reason === "oauth_org_not_allowed") return "auth";
  return "other";
}

function summarizeToolResult(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && "text" in part ? String((part as ContentBlock).text) : ""))
      .join("");
  }
  return "";
}

/** One live Claude Code conversation, bound to a single cluster. */
/** The limits of the Claude plan, kept once for all the chats, as they use the same account. */
interface SharedLimits {
  latest(): SessionEvent | undefined;
  publish(limits: PlanLimits): void;
}

/** The method is in the SDK, but not in its types yet. */
interface SettingsQuery {
  getSettings?: () => Promise<{ applied?: { model?: string; effort?: unknown } } | undefined>;
}

/** The model and the effort level that Claude Code applies to the next turn. */
async function appliedSettings(handle: Query): Promise<{ model?: string; effort?: unknown } | undefined> {
  return (await (handle as unknown as SettingsQuery).getSettings?.())?.applied;
}

class ClusterSession {
  private readonly transcript: SessionEvent[] = [];
  private readonly subscribers = new Set<SessionListener>();
  private readonly input = new MessageQueue();
  private readonly abort = new AbortController();
  private readonly toolNames = new Map<string, string>();
  /** The `tool_use` ids of the calls that have no result yet. */
  private readonly openCalls = new Set<string>();
  /** The open calls that read the values of a Secret, whose results are not for the chat. */
  private readonly secretReads = new Set<string>();
  /** The calls that were refused permission and have no result yet. */
  private readonly deniedCalls = new Set<string>();
  /** The calls that were open when the user stopped the turn and have no result yet. */
  private readonly interruptedCalls = new Set<string>();
  /** The approval requests that a remote client ended, by the call, until its result tells how. */
  private readonly remoteRequests = new Map<string, string>();
  /** Whether the user stopped the turn in flight, until that turn's `result` arrives. */
  private turnStopped = false;
  /** In-flight kubectl/helm children, killed on interrupt, new chat, and dispose. */
  private readonly cliRegistry = new ProcessRegistry();
  /** The preparations of the kubectl those children run with, shown in their tool cards. */
  private readonly preparations = new PreparationProgress((event) => this.emit(event));
  private readonly broker: PermissionBroker;
  private readonly dir: string;
  private readonly transcriptFile: string;
  private client?: KubeClient;
  private claudeCodePath?: string;
  private resumed = false;
  private resumeRetried = false;
  private sessionId?: string;
  private queryHandle?: Query;
  private working = false;
  /**
   * The session start in progress or done, shared by every caller so that a
   * concurrent one waits for the same start and then finds `queryHandle`.
   * Cleared when the start fails, so the session can be started again.
   */
  private starting?: Promise<void>;
  private writeTimer?: ReturnType<typeof setTimeout>;
  /** The selected model alias; `undefined` means the settings file's model, else the Claude Code default. */
  private selectedModel?: string;
  /** The `model` of the user's Claude Code settings file at the last session start, used when none is selected. */
  private userSettingsModel?: string;
  /** The model id the SDK `init` message reported (for the Default label). */
  private resolvedModel?: string;
  /** The selected reasoning-effort level; `undefined` means that of the user's settings file, else the model's default. */
  private selectedEffort?: EffortLevel;
  /** The effort levels of the user's Claude Code settings file at the last session start, used when none is selected. */
  private userEffort: EffortSettings = {};
  /** The level that Claude Code applies, which a remote client can change too; `null` when it sends none. */
  private appliedEffort?: EffortLevel | null;
  /** External MCP servers (never the built-in one) reported by the SDK `init` message. */
  private externalMcpServers?: { name: string; status: string }[];
  /** Slash commands offered by Claude Code, reported by the SDK `init` message. */
  private slashCommands?: string[];
  /** The last user prompt, kept so a failed turn can be retried without re-adding the bubble. */
  private lastUserText?: string;
  /**
   * The latest context-window occupancy, re-sent to new subscribers and
   * persisted alongside the transcript (see {@link flushTranscript}) so a
   * session resumed after an app restart shows the donut immediately instead
   * of falling back to no occupancy data until the next turn.
   */
  private lastContextEvent?: SessionEvent;
  private remoteControl: RemoteControlState = { state: "off" };
  /** The `uuid` of the turns sent from here, to tell them from those of a remote client. */
  private readonly ownTurns = new Set<string>();
  /** Whether Claude wrote a message after its last call, which is then the plan that it asks to approve. */
  private planShown = false;
  /** The mode of Claude Code, as it was last asked for or reported. */
  private claudeMode: SdkPermissionMode = "default";
  /** The modes asked for from here that Claude Code has not reported yet. */
  private readonly requestedModes: SdkPermissionMode[] = [];
  /** Called once Claude Code dropped the conversation (`true`), or the session ended before that. */
  private clearDone?: (cleared: boolean) => void;
  private readonly namespaceContext = new NamespaceContext();
  private readonly idleTimer = new IdleCompactionTimer(() => void this.compactIdle());
  /** The idle compaction in progress, until its `result` arrives; `done` once Claude Code reported the summary. */
  private idleCompaction?: { done: boolean };
  /** The context size the last idle compaction left. */
  private idleCompactedTo?: number;
  /** Reasoning deltas accumulated for the current turn, attached to the next assistant message. */
  private thinkingText = "";

  constructor(
    private readonly clusterId: string,
    private readonly resolveClaudeCodePath: () => string | undefined,
    baseDir: string,
    private readonly store: ChatSessionState,
    private readonly preferences: PreferencesState,
    private readonly limits: SharedLimits,
    private readonly appContext: () => AppContext,
  ) {
    this.dir = clusterDir(baseDir, clusterId);
    this.transcriptFile = transcriptPath(baseDir, clusterId);
    this.broker = new PermissionBroker(
      (event) => this.emit(event),
      (target) => this.captureBackup(target),
      () => randomUUID(),
      () => this.sessionMeta(),
      () => this.remoteControl.state !== "off",
    );
    // Restore the persisted permission mode (mutating setMode directly, without
    // re-persisting) and the transcript so a reconnecting page replays history.
    const persisted = this.store.read(clusterId);
    if (persisted?.permissionMode) this.broker.setMode(persisted.permissionMode);
    // Initialize the model from the stored per-cluster choice, or the default
    // preference when the cluster has never picked one.
    this.selectedModel = persisted?.model ?? (this.preferences.defaultModel.trim() || undefined);
    this.selectedEffort = persisted?.effort;
    this.loadTranscript();
  }

  /**
   * Load the persisted transcript synchronously so the first subscriber
   * replays it. Accepts both the current `{ events, lastContext }` shape and
   * the legacy bare-array format (a transcript file written before context
   * snapshots were persisted).
   */
  private loadTranscript(): void {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.transcriptFile, "utf8"));
      if (Array.isArray(parsed)) {
        this.transcript.push(...maskTranscript(parsed as SessionEvent[]));
        this.scheduleTranscriptWrite();
        return;
      }
      if (parsed && typeof parsed === "object") {
        const { events, lastContext, secretsHidden } = parsed as {
          events?: unknown;
          lastContext?: SessionEvent;
          secretsHidden?: boolean;
        };
        if (lastContext) this.lastContextEvent = lastContext;
        if (Array.isArray(events)) {
          this.transcript.push(...(secretsHidden ? events : maskTranscript(events)));
          // The values go from the disk too, not only from the chat.
          if (!secretsHidden) this.scheduleTranscriptWrite();
        }
      }
    } catch {
      // No transcript yet (or unreadable); start with an empty history.
    }
  }

  subscribe(listener: SessionListener): () => void {
    this.subscribers.add(listener);
    listener(sessionEvent("status", { state: this.working ? "working" : "idle" }));
    listener(this.sessionMetaEvent());
    for (const event of this.transcript) listener(event);
    // Replay the latest context occupancy (loaded from disk on app restart,
    // or set in-memory since) so a reconnecting page shows it immediately,
    // without waiting for a turn.
    if (this.lastContextEvent) listener(this.lastContextEvent);
    if (this.remoteControl.state !== "off" || this.remoteControl.error) {
      listener(sessionEvent("remote_control", this.remoteControl));
    }
    const limits = this.limits.latest();
    if (limits) listener(limits);
    // The calls whose kubectl is still being prepared show how far it got.
    for (const event of this.preparations.current()) listener(event);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  /** Build a `session_meta` event carrying the current mode, resume flag, model, and effort. */
  private sessionMetaEvent(): SessionEvent {
    return sessionEvent("session_meta", { permissionMode: this.broker.getMode(), ...this.sessionMeta() });
  }

  private sessionMeta(): Omit<SessionEventMap["session_meta"], "permissionMode"> {
    return {
      resumed: this.resumed,
      model: this.selectedModel,
      resolvedModel: this.resolvedModel,
      effort: this.selectedEffort,
      appliedEffort: this.appliedEffort,
      ...(this.slashCommands ? { slashCommands: this.slashCommands } : {}),
      ...(this.externalMcpServers ? { mcpServers: this.externalMcpServers } : {}),
    };
  }

  getPermissionMode(): PermissionMode {
    return this.broker.getMode();
  }

  setPermissionMode(mode: PermissionMode): void {
    this.broker.setMode(mode);
    // `auto` and `yolo` are intentionally not persisted (the store ignores it).
    this.store.writePermissionMode(this.clusterId, mode);
    this.syncClaudeMode();
  }

  /** Bring Claude Code into the mode of the chat, which a remote client shows and `plan` needs. */
  private syncClaudeMode(): void {
    const handle = this.queryHandle;
    const mode = CLAUDE_MODES[this.broker.getMode()];
    if (!handle || mode === this.claudeMode) return;
    this.claudeMode = mode;
    this.requestedModes.push(mode);
    handle.setPermissionMode(mode).catch((error: unknown) => {
      Common.logger.warn(`[for-claude] Claude Code did not take the ${mode} mode: ${error}`);
      const index = this.requestedModes.indexOf(mode);
      if (index >= 0) this.requestedModes.splice(index, 1);
      if (this.queryHandle !== handle || this.claudeMode !== mode || mode === "default") return;
      // `auto` is not available everywhere. The broker decides all the same, but not in `plan`, which stops Claude.
      this.claudeMode = "default";
      this.requestedModes.push("default");
      handle.setPermissionMode("default").catch(() => {});
    });
  }

  /** Follow a change of the mode in Claude Code: by a remote client, or by the approval of a plan. */
  private claudeModeChanged(claudeMode: SdkPermissionMode): void {
    // The answer to a request from here; the chat may be in yet another mode by now.
    const requested = this.requestedModes.indexOf(claudeMode);
    if (requested >= 0) {
      this.requestedModes.splice(0, requested + 1);
      return;
    }
    this.claudeMode = claudeMode;
    if (CLAUDE_MODES[this.broker.getMode()] === claudeMode) return;
    const mode = chatMode(claudeMode);
    if (mode) this.setPermissionMode(mode);
    // `dontAsk` would refuse calls that the broker allows.
    else this.syncClaudeMode();
  }

  /**
   * Switch the model used for subsequent turns. Persists the choice, updates a
   * live query best-effort (never restarting the conversation), and echoes the
   * new selection through `session_meta`. `undefined` goes back to the model
   * of the user's settings file, when it has one.
   */
  setModel(model: string | undefined): void {
    this.selectedModel = model;
    this.store.writeModel(this.clusterId, model);
    // Every model has a cache of its own.
    this.idleTimer.cacheLost();
    this.emit(this.sessionMetaEvent());
    void this.applyModel();
  }

  private async applyModel(): Promise<void> {
    try {
      await this.queryHandle?.setModel(this.selectedModel ?? this.userSettingsModel);
    } catch (error) {
      this.emit(
        sessionEvent("error", {
          message: `Could not switch the model on the live session: ${error instanceof Error ? error.message : String(error)}`,
          kind: "other",
        }),
      );
    }
    // The settings file can have another level for this model.
    await this.applyEffort();
  }

  /**
   * Switch the reasoning-effort level used for subsequent turns. Persists
   * the choice and updates a live query best-effort via the SDK's flag
   * settings layer (never restarting the conversation), then echoes the new
   * selection through `session_meta`.
   */
  setEffort(effort: EffortLevel | undefined): void {
    this.selectedEffort = effort;
    this.store.writeEffort(this.clusterId, effort);
    if (effort) this.appliedEffort = effort;
    // On most models every effort level has a cache of its own too.
    this.idleTimer.cacheLost();
    this.emit(this.sessionMetaEvent());
    void this.applyEffort();
  }

  /**
   * Bring the live session to the selected level. Without one it gets that of
   * the user's settings file by name, as `null` goes to the model's default
   * whatever the settings of the session say.
   */
  private async applyEffort(): Promise<void> {
    const handle = this.queryHandle;
    if (!handle) return;
    try {
      const model = (await appliedSettings(handle))?.model;
      await handle.applyFlagSettings({ effortLevel: this.selectedEffort ?? effortOf(this.userEffort, model) ?? null });
    } catch (error) {
      this.emit(
        sessionEvent("error", {
          message: `Could not switch the effort level on the live session: ${error instanceof Error ? error.message : String(error)}`,
          kind: "other",
        }),
      );
    }
    await this.refreshEffort();
  }

  /** Ask Claude Code which level it applies and show it. No token cost; a failure leaves the last known one. */
  private async refreshEffort(): Promise<void> {
    const handle = this.queryHandle;
    if (!handle) return;
    try {
      const effort = (await appliedSettings(handle))?.effort;
      const known = effort === null || isEffortLevel(effort);
      if (!known || handle !== this.queryHandle || effort === this.appliedEffort) return;
      this.appliedEffort = effort;
      this.emit(this.sessionMetaEvent());
    } catch {
      // Best-effort; keep the last known level.
    }
  }

  /** Resolve a pending approval; reports whether it was found or already settled. */
  resolvePermission(requestId: string, behavior: PermissionBehavior): ResolveResult {
    return this.broker.resolve(requestId, behavior);
  }

  /** Tell the chat the limits of the plan, whichever session read them. */
  showLimits(event: SessionEvent): void {
    this.emit(event);
  }

  private emit(event: SessionEvent): void {
    if (PERSISTED_EVENTS.has(event.type) || (event.type === "tool_progress" && isPersistedToolProgress(event.data))) {
      this.transcript.push(event);
      this.scheduleTranscriptWrite();
    } else if (event.type === "context") {
      // Not part of the append-only history (each refresh replaces the last
      // one, see refreshContext), but its latest value is written to disk
      // alongside the transcript so a resumed session has it immediately.
      this.scheduleTranscriptWrite();
    }
    for (const listener of this.subscribers) listener(event);
  }

  /** Debounce a transcript flush so a burst of events writes disk only once. */
  private scheduleTranscriptWrite(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.writeTimer = undefined;
      void this.flushTranscript();
    }, TRANSCRIPT_DEBOUNCE_MS);
  }

  /** Write the in-memory transcript and latest context snapshot to disk; best-effort, never throws. */
  private async flushTranscript(): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(
        this.transcriptFile,
        JSON.stringify({ secretsHidden: true, events: this.transcript, lastContext: this.lastContextEvent }),
      );
    } catch {
      // A failed transcript write must not break the live chat.
    }
  }

  private setWorking(working: boolean): void {
    this.working = working;
    this.emit(sessionEvent("status", { state: working ? "working" : "idle" }));
  }

  async sendMessage(text: string): Promise<void> {
    this.lastUserText = text;
    // Start a fresh reasoning accumulator for the new turn.
    this.thinkingText = "";
    this.emit(sessionEvent("user_message", { text, timestamp: new Date().toISOString() }));
    await this.pushUserTurn(text);
  }

  /**
   * Re-run the last user turn after a failure. Refuses (so the bridge answers
   * 409) when a turn is in flight or there is nothing to retry. Deliberately
   * does not re-emit a `user_message`: the original prompt is already in the
   * transcript.
   */
  async retry(): Promise<"accepted" | "nothing_to_retry"> {
    if (this.working || this.lastUserText == null) return "nothing_to_retry";
    await this.pushUserTurn(this.lastUserText);
    return "accepted";
  }

  /** Ensure a live query exists and enqueue one user turn; emits no user_message. */
  private async pushUserTurn(text: string): Promise<void> {
    this.idleTimer.cancel();
    this.setWorking(true);
    await this.ensureStarted();
    if (!this.queryHandle) {
      // start() failed (e.g. Claude Code missing); the error was already emitted.
      return;
    }
    this.pushInput(text);
  }

  private pushInput(text: string): void {
    const uuid = randomUUID();
    this.ownTurns.add(uuid);
    this.input.push({
      uuid,
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: this.clusterId,
    } as SDKUserMessage);
  }

  /**
   * Compact the conversation the user left, when it is long enough. The turn
   * is not the user's: it adds no message to the transcript, `retry` does not
   * repeat it, and its failure goes to the log only, as the conversation then
   * just stays as it was.
   */
  private async compactIdle(): Promise<void> {
    const handle = this.queryHandle;
    if (!handle || !this.preferences.idleCompactionEnabled) return;
    try {
      const { totalTokens, isAutoCompactEnabled } = await handle.getContextUsage();
      // A turn, a new chat or a deactivation may have come meanwhile.
      if (this.working || this.abort.signal.aborted) return;
      // The user turned all automatic compaction off, with DISABLE_AUTO_COMPACT.
      if (isAutoCompactEnabled === false) return;
      if (!isWorthCompacting(totalTokens, this.preferences.idleCompactionTokens, this.idleCompactedTo)) return;
    } catch (error) {
      Common.logger.warn(`[for-claude] idle compaction skipped: ${error}`);
      return;
    }
    this.idleCompaction = { done: false };
    this.setWorking(true);
    this.pushInput("/compact");
  }

  /**
   * Start the session once. Every caller awaits the same start, so one that
   * arrives while it runs does not skip it and find no `queryHandle`. A start
   * that fails, or throws, leaves the session startable again.
   */
  private ensureStarted(): Promise<void> {
    this.starting ??= this.start().then(
      (started) => {
        if (!started) this.starting = undefined;
      },
      (error: unknown) => {
        this.starting = undefined;
        throw error;
      },
    );
    return this.starting;
  }

  /** Create the query; `false` when Claude Code is not found (the error is emitted). */
  private async start(): Promise<boolean> {
    const claudeCodePath = this.resolveClaudeCodePath();
    if (!claudeCodePath) {
      this.emit(
        sessionEvent("error", {
          message:
            'Claude Code was not found, or is too old. Install or update it, run "claude" once to log in, then try again.',
          kind: "not_found",
        }),
      );
      this.setWorking(false);
      return false;
    }

    try {
      await mkdir(this.dir, { recursive: true });
    } catch {
      // Fall back to the base dir; a missing scratch dir is not fatal.
    }

    this.client = getKubeClient(this.clusterId);
    this.claudeCodePath = claudeCodePath;

    // Resume the stored Claude Code session on the first turn after a restart.
    const resumeId = this.store.read(this.clusterId)?.sessionId;
    this.startQuery(resumeId);
    if (resumeId) {
      this.resumed = true;
      this.emit(this.sessionMetaEvent());
    }

    void this.consume();
    void this.connectRemotely();
    void this.refreshLimits();
    return true;
  }

  /** Build (or rebuild) the SDK query; `resume` continues a stored session. */
  private startQuery(resume?: string): void {
    const client = this.client;
    if (!client || !this.claudeCodePath) return;
    // With the subagent enabled, delegation itself is safe (every tool the
    // subagent calls is still individually gated), so `Task`/`Agent` are let
    // through; with it off both stay disallowed exactly as before.
    const subagentsEnabled = this.preferences.subagentsEnabled;
    const disallowedTools = subagentsEnabled
      ? DISALLOWED_BUILTIN_TOOLS.filter((name) => name !== "Task")
      : DISALLOWED_BUILTIN_TOOLS;
    const allowedTools = subagentsEnabled ? [...AUTO_ALLOWED_TOOL_NAMES, "Agent"] : AUTO_ALLOWED_TOOL_NAMES;
    const userSettings = readUserSettings();
    this.userSettingsModel = userSettings.model;
    this.userEffort = userSettings.effort;
    const { autoCompactWindow, basePromptEnabled, basePrompt, customAgentRules } = this.preferences;
    const mcpServers = this.buildMcpServers(client);
    const settings: Settings = {
      ...userSettings.settings,
      ...userSettings.effort,
      ...approvalGuard(Object.keys(mcpServers).filter((name) => name !== MCP_SERVER_NAME)),
      ...(autoCompactWindow > 0 ? { autoCompactWindow } : {}),
    };
    // The chat's model selector and the default model preference win over the
    // settings file, which a third-party provider can need for its model ids.
    const model = this.selectedModel ?? userSettings.model;
    // `auto` is not available everywhere, so it is asked for once the session runs.
    const startMode = CLAUDE_MODES[this.broker.getMode()];
    this.claudeMode = startMode === "auto" ? "default" : startMode;
    this.requestedModes.length = 0;
    if (resume) this.namespaceContext.forget();
    else this.namespaceContext.reset();
    this.queryHandle = query({
      prompt: this.input,
      options: {
        abortController: this.abort,
        pathToClaudeCodeExecutable: this.claudeCodePath,
        cwd: this.dir,
        mcpServers,
        // Only the `mcpServers` option counts; ignore any MCP config from
        // settings files, plugins, or agent frontmatter.
        strictMcpConfig: true,
        // Pod logs are omitted so `canUseTool` fires for them and the approval
        // preference can be enforced live.
        allowedTools,
        tools: subagentsEnabled ? [...BUILTIN_TOOLS, ...SUBAGENT_TOOLS] : BUILTIN_TOOLS,
        disallowedTools,
        // Without it Claude Code picks the starting mode itself and can start in
        // auto mode, whose classifier approves calls that never reach `canUseTool`.
        permissionMode: this.claudeMode,
        planModeInstructions: PLAN_MODE_INSTRUCTIONS,
        ...(subagentsEnabled ? { agents: buildAgents() } : {}),
        // No settings file is loaded: the user's permissions, hooks and plugins
        // stay out of the chat. Only the keys that select the API provider and
        // authenticate to it are taken from the user's settings file. The
        // auto-compact window is read at the start only, so it is not changed later.
        settingSources: [],
        settings,
        // `env` can hold tokens, and the SDK's default puts the settings on the
        // command line, where every user of the machine can read them.
        settingsDelivery: "initialize",
        includePartialMessages: true,
        // Without it the prompts of a remote client are not in the stream, only their answers.
        extraArgs: { "replay-user-messages": null },
        canUseTool: (toolName, input, extra) => this.canUseTool(toolName, input, extra),
        // A hook rather than text added to the message: it covers the prompts of a remote client too, and the
        // message stays as the user wrote it.
        hooks: { UserPromptSubmit: [{ hooks: [async (hook) => this.addNamespaceContext(hook)] }] },
        ...(resume ? { resume } : {}),
        ...(model ? { model } : {}),
        ...(this.selectedEffort ? { effort: this.selectedEffort } : {}),
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: buildPromptAppend({
            basePrompt: basePromptEnabled ? basePrompt : "",
            rules: customAgentRules,
            clusterRules: this.preferences.clusterRules[this.clusterId] ?? "",
            clusterName: client.clusterName,
          }),
        },
      },
    });
    this.syncClaudeMode();
    void this.refreshEffort();
  }

  /** Give Claude the namespace filter with a prompt when it changed since Claude was last told. */
  private addNamespaceContext(hook: HookInput): HookJSONOutput {
    if (hook.hook_event_name !== "UserPromptSubmit") return {};
    const additionalContext = this.namespaceContext.forPrompt(hook.prompt, this.appContext().namespaces);
    return additionalContext ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } } : {};
  }

  /**
   * The MCP servers for this session: always the built-in `freelens-kube`
   * server, plus any user-configured servers when the preference is enabled.
   * Parse errors are reported once as a non-fatal error event; a bad entry is
   * simply skipped. Config changes apply from the next session start.
   */
  private buildMcpServers(client: KubeClient): Record<string, McpServerConfig> {
    const servers: Record<string, McpServerConfig> = {
      [MCP_SERVER_NAME]: createKubeMcpServer(
        {
          client,
          appContext: this.appContext,
          podLogsTailLines: () => this.preferences.podLogsTailLines,
          registry: this.cliRegistry,
          preparations: this.preparations,
        },
        (callId) => this.callCancelled(callId),
      ),
    };
    if (!this.preferences.mcpEnabled) return servers;

    const { servers: userServers, errors } = parseUserMcpConfig(this.preferences.mcpConfiguration);
    for (const [name, config] of Object.entries(userServers)) {
      servers[name] = config;
    }
    if (errors.length > 0) {
      this.emit(
        sessionEvent("error", {
          message: `MCP configuration ignored: ${errors.join("; ")}`,
          kind: "other",
        }),
      );
    }
    return servers;
  }

  /**
   * SDK approval callback. Records a denial against the call's `tool_use` id,
   * so that its result shows as denied; a denial that the abort signal caused
   * is a stopped call, not a decision.
   */
  private async canUseTool(
    toolName: string,
    input: Record<string, unknown>,
    extra: { signal?: AbortSignal; toolUseID?: string },
  ): Promise<{ behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }> {
    const result = await this.decideToolUse(toolName, input, extra);
    if (result.behavior === "deny" && extra.toolUseID && !extra.signal?.aborted) {
      this.deniedCalls.add(extra.toolUseID);
    }
    const remoteRequest = extra.signal && this.broker.remoteRequest(extra.signal);
    if (remoteRequest && extra.toolUseID) this.remoteRequests.set(extra.toolUseID, remoteRequest);
    return result;
  }

  /** Whether a tool call may run. Read-only tools are pre-allowed; the others and pod logs reach the broker. */
  private async decideToolUse(
    toolName: string,
    input: Record<string, unknown>,
    extra: { signal?: AbortSignal },
  ): Promise<{ behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }> {
    if (toolName === EXIT_PLAN_MODE_TOOL) {
      // Claude can skip the message, and the card has no plan of its own to show.
      if (!this.planShown) return { behavior: "deny", message: NO_PLAN_MESSAGE };
      const decision = await this.broker.decidePlan(extra.signal);
      return decision.behavior === "allow"
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: decision.message ?? "The user denied the action." };
    }
    if (!isKnownToolName(toolName)) {
      // External MCP tools (from a user-configured server) cannot be classified,
      // so they are treated as mutating, whatever they declare.
      if (toolName.startsWith("mcp__")) {
        const decision = await this.broker.decideMutating(toolName, input, extra.signal);
        return decision.behavior === "allow"
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: decision.message ?? "The user denied the action." };
      }
      return { behavior: "deny", message: `Tool "${toolName}" is not permitted in this cluster chat.` };
    }
    const shortName = unqualifyToolName(toolName);

    // Pod logs are a read, but may be gated behind an approval preference.
    if (shortName === POD_LOGS_TOOL) {
      if (!this.preferences.podLogsRequireApproval) {
        return { behavior: "allow", updatedInput: input };
      }
      const decision = await this.broker.decideReadWithConsent(shortName, input, extra.signal);
      return decision.behavior === "allow"
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: decision.message ?? "The user denied the action." };
    }

    // Before the reads and the changes: a kubectl call can be one of them and print a Secret.
    if (isSensitiveRead(shortName, input)) {
      const changes = isMutatingToolName(toolName) && !isReadOnlyCliCall(shortName, input);
      const decision = await this.broker.decideSecretRead(shortName, input, changes, extra.signal);
      return decision.behavior === "allow"
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: decision.message ?? "The user denied the action." };
    }

    // Other read-only tools are in allowedTools and normally never reach here; allow, echoing input.
    if (!isMutatingToolName(toolName)) {
      return { behavior: "allow", updatedInput: input };
    }

    const decision = isReadOnlyCliCall(shortName, input)
      ? await this.broker.decideReadWithConsent(shortName, input, extra.signal)
      : await this.broker.decideMutating(shortName, input, extra.signal);
    return decision.behavior === "allow"
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: decision.message ?? "The user denied the action." };
  }

  /** Best-effort read of the target resource for the approval backup; never throws. */
  private async captureBackup(target: ApprovalTarget): Promise<string | undefined> {
    if (!this.client) return undefined;
    try {
      const current = await this.client.read({
        apiVersion: target.apiVersion,
        kind: target.kind,
        namespace: target.namespace,
        name: target.name,
      });
      return toYaml(stripManagedFields(current));
    } catch {
      return undefined;
    }
  }

  private async consume(): Promise<void> {
    if (!this.queryHandle) return;
    try {
      for await (const message of this.queryHandle) {
        this.handleMessage(message);
      }
    } catch (error) {
      if (this.abort.signal.aborted) {
        // Shutting down; the error is expected and swallowed.
      } else if (this.resumed && !this.resumeRetried) {
        // The stored session is gone: drop it and restart fresh, transparently.
        this.resumeRetried = true;
        this.resumed = false;
        this.sessionId = undefined;
        this.store.writeSessionId(this.clusterId, undefined);
        this.emit(this.sessionMetaEvent());
        this.setRemoteState({ state: "off" });
        this.startQuery(undefined);
        void this.connectRemotely();
        await this.consume();
        return;
      } else {
        this.emit(
          sessionEvent("error", {
            message: error instanceof Error ? error.message : String(error),
            kind: "other",
            canRetry: !this.idleCompaction && this.lastUserText != null,
          }),
        );
      }
    } finally {
      this.idleTimer.cacheLost();
      this.clearDone?.(false);
      this.setRemoteState({ state: "off" });
      this.idleCompaction = undefined;
      this.turnStopped = false;
      this.broker.denyAllPending("the session ended");
      this.setWorking(false);
    }
  }

  /** Emit a per-turn `usage` event from the SDK `result` message; missing usage emits nothing. */
  private emitUsage(usage: UsageTotals | undefined): void {
    if (!usage) return;
    this.emit(
      sessionEvent("usage", {
        inputTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
        cachedInputTokens: usage.cache_read_input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
      }),
    );
  }

  /**
   * Forget the conversation that Claude Code dropped, on the disk too, and
   * empty the chat. The session goes on, with its mode, model and Remote
   * Control. Its next `init` message brings the new session id.
   */
  private resetConversation(): void {
    this.transcript.length = 0;
    this.lastContextEvent = undefined;
    this.lastUserText = undefined;
    this.thinkingText = "";
    this.resumed = false;
    this.namespaceContext.reset();
    this.idleTimer.cacheLost();
    this.idleCompactedTo = undefined;
    this.sessionId = undefined;
    this.store.writeSessionId(this.clusterId, undefined);
    this.scheduleTranscriptWrite();
    this.emit(sessionEvent("conversation_reset", {}));
    this.clearDone?.(true);
  }

  /**
   * Start a new chat inside the running session while Remote Control is on, as
   * another session would disconnect the remote client. Resolves with `false`
   * when the session has to be replaced after all.
   */
  async clearConnected(): Promise<boolean> {
    if (this.remoteControl.state === "off" || !this.queryHandle) return false;
    if (this.working) await this.interrupt();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleared = new Promise<boolean>((resolve) => {
      this.clearDone = resolve;
      timer = setTimeout(() => resolve(false), CLEAR_TIMEOUT_MS);
    });
    this.idleTimer.cancel();
    this.setWorking(true);
    this.pushInput("/clear");
    try {
      return await cleared;
    } finally {
      clearTimeout(timer);
      this.clearDone = undefined;
    }
  }

  /** Persist the Claude Code session id reported by the SDK for later resume. */
  private captureSessionId(sessionId: string): void {
    if (this.sessionId === sessionId) return;
    this.sessionId = sessionId;
    this.store.writeSessionId(this.clusterId, sessionId);
  }

  private handleMessage(message: SDKMessage): void {
    switch (message.type) {
      case "system": {
        const system = message as {
          subtype?: string;
          session_id?: string;
          model?: string;
          mcp_servers?: { name?: string; status?: string }[];
          slash_commands?: string[];
          content?: string;
          compact_metadata?: { trigger?: "manual" | "auto"; pre_tokens?: number };
          tool_use_id?: string;
          permissionMode?: SdkPermissionMode;
          state?: string;
          detail?: string;
        };
        // Only a `status` tells a change; an `init` can still have the mode before it.
        if (system.subtype === "status" && system.permissionMode) this.claudeModeChanged(system.permissionMode);
        if (system.subtype === "bridge_state") {
          this.remoteControlChanged(system.state, system.detail);
        } else if (system.subtype === "init") {
          this.remoteTurnStarted();
          if (system.session_id) this.captureSessionId(system.session_id);
          let metaChanged = false;
          if (system.model && system.model !== this.resolvedModel) {
            this.resolvedModel = system.model;
            metaChanged = true;
          }
          // Capture the native slash commands so the input autocomplete can list them.
          if (Array.isArray(system.slash_commands) && system.slash_commands.length > 0) {
            this.slashCommands = system.slash_commands.map(String);
            metaChanged = true;
          }
          // Keep only external servers (never the built-in one) for the panel and
          // flag any that failed to connect.
          const external = (Array.isArray(system.mcp_servers) ? system.mcp_servers : [])
            .filter((server) => server.name && server.name !== MCP_SERVER_NAME)
            .map((server) => ({ name: String(server.name), status: String(server.status ?? "unknown") }));
          this.externalMcpServers = external;
          if (external.length > 0) metaChanged = true;
          if (metaChanged) this.emit(this.sessionMetaEvent());
          for (const server of external) {
            if (server.status !== "connected") {
              this.emit(
                sessionEvent("error", {
                  message: `MCP server "${server.name}" is ${server.status}.`,
                  kind: "other",
                }),
              );
            }
          }
        } else if (system.subtype === "local_command_output") {
          // Printable output of a native slash command (e.g. `/compact`).
          if (this.idleCompaction) break;
          this.emit(sessionEvent("local_command_output", { content: String(system.content ?? "") }));
        } else if (system.subtype === "compact_boundary") {
          if (this.idleCompaction) this.idleCompaction.done = true;
          this.namespaceContext.forget();
          this.emit(
            sessionEvent("compaction", {
              trigger: this.idleCompaction ? "idle" : (system.compact_metadata?.trigger ?? "auto"),
              preTokens: system.compact_metadata?.pre_tokens ?? 0,
            }),
          );
        } else if (system.subtype === "permission_denied") {
          // A call Claude Code denied without asking `canUseTool` (a rule or a mode).
          if (system.tool_use_id) this.deniedCalls.add(system.tool_use_id);
        }
        break;
      }
      case "conversation_reset": {
        // A `/clear` of a remote client, or an alias of it; the chat's own New chat starts a new session instead.
        // The prompt can still follow, and is no message of the new conversation.
        if (message.user_message_uuid) this.ownTurns.add(message.user_message_uuid);
        this.resetConversation();
        break;
      }
      case "stream_event": {
        const event = message.event as {
          type?: string;
          delta?: { type?: string; text?: string; thinking?: string };
        };
        if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) {
          this.emit(sessionEvent("assistant_delta", { text: event.delta.text }));
        } else if (
          event.type === "content_block_delta" &&
          event.delta?.type === "thinking_delta" &&
          event.delta.thinking
        ) {
          // Drive the live fold, and accumulate for the durable copy attached to
          // the assistant message when the turn's text arrives.
          this.thinkingText += event.delta.thinking;
          this.emit(sessionEvent("assistant_thinking", { delta: event.delta.thinking }));
        }
        break;
      }
      case "assistant": {
        if (!message.parent_tool_use_id) this.idleTimer.requestAnswered(message.message?.usage?.cache_creation);
        if (message.error && !this.idleCompaction) {
          this.emit(
            sessionEvent("error", {
              message: `Claude Code reported an error (${message.error}). If this is an authentication problem, run "claude" in a terminal to log in.`,
              kind: classifyError(message.error),
            }),
          );
        }
        // A non-null parent means this is subagent activity; its tool calls are
        // rendered indented under the `Agent` delegation card, and its prose is
        // deliberately not forwarded (the SDK default).
        const parentCallId = message.parent_tool_use_id ?? undefined;
        const blocks = (message.message?.content ?? []) as ContentBlock[];
        for (const block of blocks) {
          if (block.type === "text" && block.text) {
            if (parentCallId) continue;
            // Attach and reset the accumulated reasoning so it persists with the
            // message and replays after a remount.
            const reasoning = this.thinkingText || undefined;
            this.thinkingText = "";
            this.planShown = true;
            this.emit(sessionEvent("assistant_message", { text: block.text, ...(reasoning ? { reasoning } : {}) }));
          } else if (block.type === "tool_use") {
            if (block.id && block.name) this.toolNames.set(block.id, block.name);
            if (block.id) this.openCalls.add(block.id);
            const shortName = unqualifyToolName(block.name ?? "tool");
            if (block.id && isSensitiveRead(shortName, (block.input ?? {}) as Record<string, unknown>)) {
              this.secretReads.add(block.id);
            }
            // ToolSearch loads ExitPlanMode, so it comes between the plan and the call.
            if (!parentCallId && block.name !== EXIT_PLAN_MODE_TOOL && block.name !== "ToolSearch") {
              this.planShown = false;
            }
            this.emit(
              sessionEvent("tool_call", {
                toolName: shortName,
                input: maskSecretInput(shortName, block.input),
                callId: block.id,
                ...(parentCallId ? { parentCallId } : {}),
              }),
            );
          }
        }
        break;
      }
      case "user": {
        this.showRemotePrompt(message);
        const parentCallId = message.parent_tool_use_id ?? undefined;
        const blocks = (message.message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) break;
        for (const block of blocks) {
          if (block.type === "tool_result") {
            const toolName = (block.tool_use_id && this.toolNames.get(block.tool_use_id)) || "tool";
            const outcome = this.outcomeOf(
              block.tool_use_id,
              block.is_error === true,
              toolName,
              message.tool_use_result,
            );
            // A denial and an error of the tool have no value, and tell what went wrong.
            const readSecret = block.tool_use_id !== undefined && this.secretReads.delete(block.tool_use_id);
            const isHidden = readSecret && outcome !== "denied" && outcome !== "error";
            this.emit(
              sessionEvent("tool_result", {
                toolName: unqualifyToolName(toolName),
                summary: isHidden ? HIDDEN_RESULT : summarizeToolResult(block.content).slice(0, 2000),
                callId: block.tool_use_id,
                ...(parentCallId ? { parentCallId } : {}),
                outcome,
              }),
            );
          }
        }
        break;
      }
      case "result": {
        // A stop from a remote client does not come through `interrupt`; the result tells of it.
        const stopped = this.turnStopped || message.terminal_reason?.startsWith("aborted_") === true;
        this.turnStopped = false;
        this.planShown = false;
        const idleCompaction = this.idleCompaction;
        this.idleCompaction = undefined;
        if (idleCompaction && !stopped) {
          if (!idleCompaction.done) Common.logger.warn(`[for-claude] idle compaction failed (${message.subtype})`);
        } else if (message.subtype !== "success") {
          // A stopped turn ends as error_during_execution; the stop was the
          // user's decision, so it is not reported as a failure to retry.
          this.emit(
            stopped
              ? sessionEvent("turn_stopped", {})
              : sessionEvent("error", {
                  message: `The turn ended without completing (${message.subtype}).`,
                  kind: "other",
                  canRetry: this.lastUserText != null,
                }),
          );
        }
        this.emitUsage((message as { usage?: UsageTotals }).usage);
        this.setWorking(false);
        this.emit(sessionEvent("turn_complete", {}));
        // Refresh the donut occupancy off the critical path (control request,
        // no token cost); a failure just leaves the previous value in place.
        void this.refreshContext().then((totalTokens) => {
          if (idleCompaction?.done) this.idleCompactedTo = totalTokens;
        });
        void this.refreshLimits();
        void this.refreshEffort();
        // After an idle compaction there is nothing more to compact until the next turn.
        if (!idleCompaction) this.idleTimer.schedule();
        break;
      }
      default:
        break;
    }
  }

  /**
   * How the call with this `tool_use` id ended, and forget the call. A stop
   * comes before a denial: an approval the stop denied is a stopped call. A
   * stopped call is one whatever its flag says, as a killed kubectl returns
   * its text without it.
   */
  private outcomeOf(
    callId: string | undefined,
    isError: boolean,
    toolName: string,
    toolUseResult: unknown,
  ): ToolOutcome {
    if (callId) {
      this.openCalls.delete(callId);
      const interrupted = this.interruptedCalls.delete(callId);
      const denied = this.deniedCalls.delete(callId);
      const remoteRequest = this.remoteRequests.get(callId);
      this.remoteRequests.delete(callId);
      if (interrupted) return "interrupted";
      if (denied) return "denied";
      const refusal = remoteRequest && isError ? refusalOf(toolUseResult) : undefined;
      if (remoteRequest && refusal === "interrupted" && isKnownToolName(toolName)) {
        // Only of our own tools is it known that the call did not run before the stop.
        this.broker.markStopped(remoteRequest);
      }
      if (refusal) return refusal;
    }
    return isError ? "error" : "success";
  }

  /** Claude Code cancelled a call that runs: the turn was stopped, here or from a remote client. */
  private callCancelled(callId: string): void {
    if (this.openCalls.has(callId)) this.interruptedCalls.add(callId);
    this.preparations.stop(callId);
  }

  async interrupt(): Promise<void> {
    // Before anything settles: the turn and the calls open now end because of the stop.
    if (this.working) this.turnStopped = true;
    for (const callId of this.openCalls) this.interruptedCalls.add(callId);
    this.broker.stopAllPending();
    this.cliRegistry.killAll();
    this.preparations.stopAll();
    try {
      await this.queryHandle?.interrupt();
    } catch {
      // Interrupt is best-effort; ignore if the query is not streaming.
    }
    this.setWorking(false);
  }

  /**
   * Connect the chat to claude.ai, or disconnect it. Starts the session when
   * needed, without a turn. Resolves with an `error` when Claude Code refuses,
   * as without a claude.ai login or by a policy of the organization.
   */
  async setRemoteControl(enabled: boolean): Promise<RemoteControlResponse> {
    await this.ensureStarted();
    const handle = this.queryHandle;
    if (!handle) return { error: "Claude Code is not available." };
    if (enabled) this.setRemoteState({ state: "connecting" });
    try {
      const url = await switchRemoteControl(handle, enabled, `Freelens: ${this.client?.clusterName ?? this.clusterId}`);
      // A stored session that was gone has been replaced meanwhile.
      if (this.queryHandle !== handle) return {};
      // Claude Code can report the connection before it answers with the address.
      const { state } = this.remoteControl;
      this.setRemoteState(enabled ? { state: state === "connected" ? state : "connecting", url } : { state: "off" });
      return {};
    } catch (error) {
      if (this.queryHandle !== handle) return {};
      const message = connectionError(error instanceof Error ? error.message : String(error));
      if (enabled) this.setRemoteState({ state: "off" });
      return { error: message };
    }
  }

  /** Turn Remote Control on at the start of a session, when the preferences say so; the chat shows a refusal. */
  private async connectRemotely(): Promise<void> {
    if (!startsRemoteControl(this.preferences, this.clusterId)) return;
    const { error } = await this.setRemoteControl(true);
    if (!error || this.abort.signal.aborted) return;
    Common.logger.warn(`[for-claude] remote control was not turned on: ${error}`);
    this.setRemoteState({ state: "off", error });
  }

  private setRemoteState(state: RemoteControlState): void {
    if (state.state === "off" && !state.error && this.remoteControl.state === "off") return;
    this.remoteControl = state;
    this.emit(sessionEvent("remote_control", state));
  }

  /** Follow the connection as Claude Code reports it. */
  private remoteControlChanged(state: string | undefined, detail: string | undefined): void {
    Common.logger.info(`[for-claude] remote control: ${state}`);
    if (this.remoteControl.state === "off") return;
    const { url } = this.remoteControl;
    if (state === "failed" || state === "disconnected") {
      this.setRemoteState({
        state: "off",
        error: detail ? connectionError(detail) : `Remote Control ended (${state}).`,
      });
    } else {
      this.setRemoteState({ state: state === "connected" ? "connected" : "connecting", url });
    }
  }

  /** A turn that nobody started here was sent by a remote client. */
  private remoteTurnStarted(): void {
    if (this.remoteControl.state === "off" || this.working) return;
    this.idleTimer.cancel();
    this.thinkingText = "";
    this.setWorking(true);
  }

  /** Show a prompt that a remote client sent; the chat has the prompts sent from here already. */
  private showRemotePrompt(message: SDKUserMessage): void {
    if (this.remoteControl.state === "off" || (message.uuid && this.ownTurns.has(message.uuid))) return;
    const text = promptText(message);
    if (!text) return;
    this.lastUserText = text;
    this.emit(sessionEvent("user_message", { text, timestamp: new Date().toISOString() }));
    this.remoteTurnStarted();
  }

  /**
   * The data behind `/context`: the current context-window occupancy broken
   * down by category. Initializes the session so the SDK control channel
   * exists, but never pushes a turn (no token cost). Returns an `error` field
   * when the data cannot be fetched.
   */
  async getContext(): Promise<ClusterContextResponse> {
    const empty: ClusterContextResponse = { model: "", categories: [], totalTokens: 0, maxTokens: 0, percentage: 0 };
    await this.ensureStarted();
    const handle = this.queryHandle;
    if (!handle || typeof handle.getContextUsage !== "function") {
      return { ...empty, error: "Context usage is not available for this Claude Code session." };
    }
    try {
      return buildContextResponse(await handle.getContextUsage());
    } catch (error) {
      return { ...empty, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * The data behind the model picker: the live catalog of model choices the
   * installed Claude Code build supports, straight from the SDK, plus the
   * wire model id "Default" currently resolves to. Initializes the session
   * so the SDK control channel exists, but never pushes a turn (no token
   * cost). Returns an `error` field when the catalog cannot be fetched, so
   * the renderer can fall back to the static alias list.
   */
  async getModels(): Promise<ClusterModelsResponse> {
    await this.ensureStarted();
    const handle = this.queryHandle;
    if (!handle || typeof handle.supportedModels !== "function") {
      return { models: [], error: "Model list is not available for this Claude Code session." };
    }
    try {
      const supported = await handle.supportedModels();
      // The SDK's own catalog includes a "use the default" pseudo-entry (e.g.
      // value "default", display name "Default (recommended)"). The picker
      // already renders its own "Default" row for that (an empty selection),
      // so drop the SDK's copy to avoid showing it twice — but keep its
      // resolvedModel so the picker can show what "Default" actually means
      // before any turn has run.
      const defaultEntry = supported.find(isDefaultModelEntry);
      const models: ModelChoice[] = supported
        .filter((info) => !isDefaultModelEntry(info))
        .map((info) => ({
          value: info.value,
          displayName: info.displayName,
          resolvedModel: info.resolvedModel,
        }));
      return { models, defaultResolvedModel: defaultEntry?.resolvedModel };
    } catch (error) {
      return { models: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Refresh the cached donut occupancy from the SDK and push it to subscribers.
   * Best-effort: any failure (older Claude Code, in-flight control channel)
   * leaves the previous value untouched and emits nothing. Resolves with the
   * tokens in use, `undefined` after a failure.
   */
  private async refreshContext(): Promise<number | undefined> {
    const handle = this.queryHandle;
    if (!handle || typeof handle.getContextUsage !== "function") return undefined;
    try {
      const context = buildContextResponse(await handle.getContextUsage());
      if (context.error || context.maxTokens <= 0) return undefined;
      this.lastContextEvent = sessionEvent("context", {
        percentage: context.percentage,
        totalTokens: context.totalTokens,
        maxTokens: context.maxTokens,
        model: context.model,
      });
      this.emit(this.lastContextEvent);
      return context.totalTokens;
    } catch {
      // Best-effort; keep the last known occupancy.
      return undefined;
    }
  }

  /**
   * Read the limits of the plan again and show them in every chat. No token
   * cost, and best-effort as {@link refreshContext}.
   */
  private async refreshLimits(): Promise<void> {
    const handle = this.queryHandle;
    const usageMethod = handle?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof usageMethod !== "function") return;
    try {
      // The behaviors are for the dialog only, and take a scan of the local transcripts.
      this.publishLimits(await usageMethod.call(handle, { skipBehaviors: true }));
    } catch {
      // Best-effort; keep the last known limits.
    }
  }

  private publishLimits(usage: SDKControlGetUsageResponse | undefined): void {
    const limits = usage && buildPlanLimits(usage);
    if (limits) this.limits.publish(limits);
  }

  /**
   * The data behind `/usage`: account info plus claude.ai plan rate-limit
   * windows and the local "what's contributing" breakdown. Initializes the
   * session so the SDK control channel exists, but never pushes a turn (no
   * token cost). Returns an `error` field when the data cannot be fetched.
   */
  async getUsage(): Promise<ClusterUsageResponse> {
    const empty: ClusterUsageResponse = { account: {}, rateLimitsAvailable: false, windows: [] };
    await this.ensureStarted();
    const handle = this.queryHandle;
    if (!handle) return { ...empty, error: "Claude Code is not available." };
    try {
      const usageMethod = handle.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      const [account, usage] = await Promise.all([
        typeof handle.accountInfo === "function" ? handle.accountInfo().catch(() => undefined) : undefined,
        typeof usageMethod === "function" ? usageMethod.call(handle).catch(() => undefined) : undefined,
      ]);
      this.publishLimits(usage);
      return buildUsageResponse(account, usage);
    } catch (error) {
      return { ...empty, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Tear the session down. `persistTranscript` keeps the transcript on disk
   * (graceful shutdown / deactivate); when `false` the transcript file is
   * removed instead (a new chat starts clean).
   */
  async dispose(persistTranscript: boolean): Promise<void> {
    this.idleTimer.cancel();
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = undefined;
    }
    if (persistTranscript) {
      await this.flushTranscript();
    } else {
      try {
        await rm(this.transcriptFile, { force: true });
      } catch {
        // Best-effort; a leftover transcript is harmless.
      }
    }
    this.broker.denyAllPending("the session was disposed");
    this.cliRegistry.killAll();
    // Without an event: the transcript is already written, or removed for a new chat.
    this.preparations.clear();
    this.input.close();
    this.abort.abort();
    try {
      await this.queryHandle?.return(undefined);
    } catch {
      // ignore
    }
    disposeKubeClient(this.clusterId);
    this.subscribers.clear();
  }
}

export class SessionManager {
  private readonly sessions = new Map<string, ClusterSession>();
  private readonly namespaceViews = new Map<string, NamespaceView>();
  private readonly stopYoloReaction: () => void;
  private lastLimits?: SessionEvent;
  private readonly limits: SharedLimits = {
    latest: () => this.lastLimits,
    publish: (limits) => {
      const event = sessionEvent("limits", limits);
      this.lastLimits = event;
      for (const session of this.sessions.values()) session.showLimits(event);
    },
  };

  constructor(
    private readonly resolveClaudeCodePath: () => string | undefined,
    private readonly baseDir: string,
    private readonly store: ChatSessionState,
    private readonly preferences: PreferencesState,
    private readonly extensionInfo: () => ExtensionInfo,
  ) {
    this.stopYoloReaction = reaction(
      () => this.preferences.yoloModeEnabled,
      (enabled) => {
        if (!enabled) this.leaveYoloMode();
      },
    );
  }

  /** Bring every chat in `yolo` mode back to `manual`, once the preference no longer allows it. */
  private leaveYoloMode(): void {
    for (const session of this.sessions.values()) {
      if (session.getPermissionMode() === "yolo") session.setPermissionMode("manual");
    }
  }

  private getOrCreate(clusterId: string): ClusterSession {
    let session = this.sessions.get(clusterId);
    if (!session) {
      session = new ClusterSession(
        clusterId,
        this.resolveClaudeCodePath,
        this.baseDir,
        this.store,
        this.preferences,
        this.limits,
        () => ({ extension: this.extensionInfo(), namespaces: this.namespaceViews.get(clusterId) }),
      );
      this.sessions.set(clusterId, session);
    }
    return session;
  }

  subscribe(clusterId: string, listener: SessionListener): () => void {
    return this.getOrCreate(clusterId).subscribe(listener);
  }

  async sendMessage(clusterId: string, text: string): Promise<void> {
    try {
      await this.getOrCreate(clusterId).sendMessage(text);
    } catch (error) {
      Common.logger.error(`[for-claude] failed to send message: ${error}`);
      throw error;
    }
  }

  async interrupt(clusterId: string): Promise<void> {
    await this.sessions.get(clusterId)?.interrupt();
  }

  /**
   * Set the per-cluster permission mode, creating the session state if needed.
   * Reports whether it was accepted: `yolo` needs its preference turned on.
   */
  setPermissionMode(clusterId: string, mode: PermissionMode): boolean {
    if (mode === "yolo" && !this.preferences.yoloModeEnabled) return false;
    this.getOrCreate(clusterId).setPermissionMode(mode);
    return true;
  }

  /** Keep the namespace filter that the frame of a cluster reported. It comes without a chat, so it starts none. */
  setNamespaceView(clusterId: string, view: NamespaceView): void {
    this.namespaceViews.set(clusterId, view);
  }

  /** Set the per-cluster model, creating the session state if needed. */
  setModel(clusterId: string, model: string | undefined): void {
    this.getOrCreate(clusterId).setModel(model);
  }

  /** Set the per-cluster reasoning-effort level, creating the session state if needed. */
  setEffort(clusterId: string, effort: EffortLevel | undefined): void {
    this.getOrCreate(clusterId).setEffort(effort);
  }

  /** Re-run the last user turn after a failure; reports whether it was accepted. */
  async retry(clusterId: string): Promise<"accepted" | "nothing_to_retry"> {
    return this.getOrCreate(clusterId).retry();
  }

  /** Connect the chat of a cluster to claude.ai, or disconnect it. */
  async setRemoteControl(clusterId: string, enabled: boolean): Promise<RemoteControlResponse> {
    return this.getOrCreate(clusterId).setRemoteControl(enabled);
  }

  /** The `/usage` data for a cluster; initializes the session if needed. */
  async getClusterUsage(clusterId: string): Promise<ClusterUsageResponse> {
    return this.getOrCreate(clusterId).getUsage();
  }

  /** The `/context` breakdown for a cluster; initializes the session if needed. */
  async getClusterContext(clusterId: string): Promise<ClusterContextResponse> {
    return this.getOrCreate(clusterId).getContext();
  }

  /** The live model picker catalog for a cluster; initializes the session if needed. */
  async getClusterModels(clusterId: string): Promise<ClusterModelsResponse> {
    return this.getOrCreate(clusterId).getModels();
  }

  /** Resolve a pending approval identified only by its request id. */
  resolvePermission(requestId: string, behavior: PermissionBehavior): ResolveResult {
    let sawResolved = false;
    for (const session of this.sessions.values()) {
      const result = session.resolvePermission(requestId, behavior);
      if (result === "ok") return "ok";
      if (result === "already_resolved") sawResolved = true;
    }
    return sawResolved ? "already_resolved" : "not_found";
  }

  /**
   * Start a fresh chat for a cluster: clear the stored session id, drop the live
   * session, and delete its transcript. The persisted permission mode is kept.
   * A session connected to claude.ai stays, and only its conversation is cleared.
   */
  async dispose(clusterId: string): Promise<void> {
    const session = this.sessions.get(clusterId);
    if (await session?.clearConnected()) return;
    this.store.writeSessionId(clusterId, undefined);
    if (session) {
      this.sessions.delete(clusterId);
      await session.dispose(false);
      return;
    }
    // No live session, but a transcript may still be on disk from a past run.
    try {
      await rm(transcriptPath(this.baseDir, clusterId), { force: true });
    } catch {
      // Best-effort.
    }
  }

  /** Tear all sessions down on deactivate, preserving transcripts for resume. */
  async disposeAll(): Promise<void> {
    this.stopYoloReaction();
    const all = [...this.sessions.values()];
    this.sessions.clear();
    // A session that does not finish in time keeps closing on its own; its
    // transcript is written before the query is closed.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), DISPOSE_ALL_TIMEOUT_MS);
    });
    const disposed = Promise.all(all.map((session) => session.dispose(true))).then(() => false);
    if (await Promise.race([disposed, timedOut])) {
      Common.logger.warn(`[for-claude] sessions still closing after ${DISPOSE_ALL_TIMEOUT_MS} ms; deactivating anyway`);
    }
    clearTimeout(timer);
  }
}
