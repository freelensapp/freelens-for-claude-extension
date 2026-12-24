/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { type ApprovalTarget, isDestructiveCall, isEditCall } from "@freelensapp/agent-tools";
import {
  EXIT_PLAN_MODE_TOOL,
  type PermissionBehavior,
  type PermissionMode,
  type SessionEvent,
  type SessionEventMap,
  sessionEvent,
} from "../../common/protocol";
import { approvalTarget, approvalView } from "./secret-display";

/** Result of a `resolve` attempt, mapped to an HTTP status by the bridge. */
export type ResolveResult = "ok" | "not_found" | "already_resolved";

/** Outcome of evaluating a mutating tool call against the current mode. */
export interface PermissionDecision {
  behavior: PermissionBehavior;
  /** Denial message for the model; unset when allowed. */
  message?: string;
}

/** The exact denial string the original extension returns to the model. */
const DENIAL_MESSAGE = "The user denied the action.";

/** Denial message when the chat is in plan mode. */
const PLAN_MODE_MESSAGE =
  "This chat is in Plan mode, which runs only calls recognized as reads. Use the dedicated read tools, " +
  "or a plain kubectl or helm read command, and present a plan for the changes.";

/** What the model gets when the user does not approve its plan. */
const PLAN_DENIAL_MESSAGE =
  "The user did not approve the plan. The chat stays in Plan mode; wait for what the user says next.";

/** A mutating tool call parked while it awaits user approval. */
interface PendingPermission {
  resolve: (behavior: PermissionBehavior) => void;
}

/**
 * The title of a call that is not one of the tools of `@freelensapp/agent-tools`:
 * the plan of Claude Code, or a tool of an MCP server the user configured,
 * `mcp__<server>__<tool>`.
 */
function titleOf(toolName: string): string | undefined {
  if (toolName === EXIT_PLAN_MODE_TOOL) return "APPROVE PLAN";
  if (!toolName.startsWith("mcp__")) return undefined;
  const [server, ...tool] = toolName.slice("mcp__".length).split("__");
  return `USE MCP TOOL: ${server} / ${tool.join("__")}`;
}

/**
 * Owns the per-session permission mode and the set of mutating tool calls that
 * are awaiting user approval. Deliberately SDK-free so it can be unit-tested in
 * isolation; the session manager wires it to the SDK `canUseTool` callback.
 */
export class PermissionBroker {
  private mode: PermissionMode = "manual";
  private readonly pending = new Map<string, PendingPermission>();
  private readonly resolvedIds = new Set<string>();
  /** The requests that the remote client ended, by the signal of their call. */
  private readonly remoteRequests = new WeakMap<AbortSignal, string>();

  constructor(
    private readonly emit: (event: SessionEvent) => void,
    private readonly captureBackup: (target: ApprovalTarget) => Promise<string | undefined>,
    private readonly newId: () => string,
    /** The rest of `session_meta`: the chat replaces all of it, so a field left out here is lost there. */
    private readonly getSessionMeta: () => Omit<SessionEventMap["session_meta"], "permissionMode"> = () => ({
      resumed: false,
    }),
    /** Whether a remote client can answer too; its answer comes first as an abort of the call's signal. */
    private readonly isRemote: () => boolean = () => false,
  ) {}

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
    this.emit(sessionEvent("session_meta", { permissionMode: mode, ...this.getSessionMeta() }));
  }

  /**
   * Decide whether a mutating tool call may proceed. In the `manual` mode this
   * blocks until the user resolves the request (or a lifecycle event denies
   * it), in `acceptEdits` it does so for all but an edit, and in `auto` for a
   * destructive call.
   */
  async decideMutating(
    shortName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionDecision> {
    return this.decide(shortName, input, signal, false);
  }

  /**
   * Decide whether a gated read may proceed: pod logs, or a kubectl or helm
   * call that only reads. `manual` asks as for a mutation; every other mode
   * runs it, without an approval card, as it does the reads that are not gated.
   */
  async decideReadWithConsent(
    shortName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionDecision> {
    return this.decide(shortName, input, signal, true);
  }

  /**
   * Decide whether a call that reads the values of a Secret may proceed. What
   * Claude reads goes to the provider of the model and stays in the
   * conversation, so every mode asks but `yolo`. `changes` tells that the call
   * is a mutation too, such as a patch that prints the result.
   */
  async decideSecretRead(
    shortName: string,
    input: Record<string, unknown>,
    changes: boolean,
    signal?: AbortSignal,
  ): Promise<PermissionDecision> {
    if (changes && this.mode === "plan") return { behavior: "deny", message: PLAN_MODE_MESSAGE };
    if (!changes && this.mode === "yolo") return { behavior: "allow" };
    return this.request(shortName, input, signal, () => this.mode === "yolo", DENIAL_MESSAGE);
  }

  /** Ask the user to approve the plan that Claude presented, whatever the mode. */
  async decidePlan(signal?: AbortSignal): Promise<PermissionDecision> {
    return this.request(EXIT_PLAN_MODE_TOOL, {}, signal, () => false, PLAN_DENIAL_MESSAGE);
  }

  private async decide(
    shortName: string,
    input: Record<string, unknown>,
    signal: AbortSignal | undefined,
    isRead: boolean,
  ): Promise<PermissionDecision> {
    if (isRead && this.mode !== "manual") return { behavior: "allow" };
    if (this.mode === "plan") {
      return { behavior: "deny", message: PLAN_MODE_MESSAGE };
    }

    return this.request(shortName, input, signal, () => this.runsUnasked(shortName, input), DENIAL_MESSAGE);
  }

  /** Whether the mode runs a mutation without asking. */
  private runsUnasked(shortName: string, input: Record<string, unknown>): boolean {
    switch (this.mode) {
      case "acceptEdits":
        return isEditCall(shortName);
      case "auto":
        return !isDestructiveCall(shortName, input);
      default:
        return this.mode === "yolo";
    }
  }

  /** Show the approval card of a call, and wait for the answer unless the call runs unasked. */
  private async request(
    shortName: string,
    input: Record<string, unknown>,
    signal: AbortSignal | undefined,
    runsUnasked: () => boolean,
    denialMessage: string,
  ): Promise<PermissionDecision> {
    const requestId = this.newId();
    const target = approvalTarget(shortName, input);
    const view = approvalView(shortName, input, target ? await this.captureBackup(target) : undefined);

    this.emit(
      sessionEvent("permission_request", {
        requestId,
        toolName: shortName,
        ...view,
        actionTitle: titleOf(shortName) ?? view.actionTitle,
        // The plan is the message before the call, so the card has nothing to show.
        ...(shortName === EXIT_PLAN_MODE_TOOL ? { proposedYaml: "" } : {}),
      }),
    );

    if (runsUnasked()) {
      // Record what auto-approval did: request immediately followed by an allow.
      this.resolvedIds.add(requestId);
      this.emit(sessionEvent("permission_resolved", { requestId, behavior: "allow", automatic: true }));
      return { behavior: "allow" };
    }

    const behavior = await new Promise<PermissionBehavior>((resolve) => {
      this.pending.set(requestId, { resolve });
      if (signal) {
        // An answer from the remote client comes as an abort too, so no reason that calls it one.
        const aborted = () => {
          if (!this.isRemote()) {
            this.settle(requestId, "deny", "aborted");
          } else if (this.settle(requestId, "deny", undefined, { remote: true }) === "settled") {
            this.remoteRequests.set(signal, requestId);
          }
        };
        if (signal.aborted) aborted();
        else signal.addEventListener("abort", aborted, { once: true });
      }
    });

    return behavior === "allow" ? { behavior: "allow" } : { behavior: "deny", message: denialMessage };
  }

  /** Resolve a pending approval identified by its request id. */
  resolve(requestId: string, behavior: PermissionBehavior): ResolveResult {
    const result = this.settle(requestId, behavior);
    if (result === "settled") return "ok";
    if (result === "already") return "already_resolved";
    return "not_found";
  }

  /** The request that the remote client ended, by an answer or a stop, for the signal of its call. */
  remoteRequest(signal: AbortSignal): string | undefined {
    return this.remoteRequests.get(signal);
  }

  /** Show a request that looked answered remotely as stopped, once the result of its call tells that it was. */
  markStopped(requestId: string): void {
    this.emit(sessionEvent("permission_resolved", { requestId, behavior: "deny", stopped: true }));
  }

  /** Deny every pending request (session ended, session disposed, etc.). */
  denyAllPending(reason: string): void {
    for (const requestId of [...this.pending.keys()]) {
      this.settle(requestId, "deny", reason);
    }
  }

  /**
   * Deny every pending request because the user stopped the turn. Nobody
   * decided against them, so they are resolved as stopped, not as denied.
   */
  stopAllPending(): void {
    for (const requestId of [...this.pending.keys()]) {
      this.settle(requestId, "deny", undefined, { stopped: true });
    }
  }

  private settle(
    requestId: string,
    behavior: PermissionBehavior,
    reason?: string,
    undecided: { stopped?: true; remote?: true } = {},
  ): "settled" | "already" | "unknown" {
    const pending = this.pending.get(requestId);
    if (pending) {
      this.pending.delete(requestId);
      this.resolvedIds.add(requestId);
      this.emit(sessionEvent("permission_resolved", { requestId, behavior, reason, ...undecided }));
      pending.resolve(behavior);
      return "settled";
    }
    return this.resolvedIds.has(requestId) ? "already" : "unknown";
  }
}
