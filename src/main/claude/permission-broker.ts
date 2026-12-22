/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createTwoFilesPatch } from "diff";
import { type PermissionBehavior, type PermissionMode, type SessionEvent, sessionEvent } from "../../common/protocol";
import { type ApprovalTarget, describeApproval } from "../tools/approval";
import { isDestructiveCall } from "../tools/destructive";
import { toYaml } from "../tools/kube-format";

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

/** Denial message when the chat is in auto read-only mode. */
const READ_ONLY_MESSAGE =
  "This chat is in Auto read-only mode, which runs only calls recognized as reads. Use the dedicated read tools, " +
  "or a plain kubectl or helm read command, or ask the user to switch modes.";

/** A mutating tool call parked while it awaits user approval. */
interface PendingPermission {
  resolve: (behavior: PermissionBehavior) => void;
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

  constructor(
    private readonly emit: (event: SessionEvent) => void,
    private readonly captureBackup: (target: ApprovalTarget) => Promise<string | undefined>,
    private readonly newId: () => string,
    private readonly getResumed: () => boolean = () => false,
    private readonly getModelMeta: () => { model?: string; resolvedModel?: string } = () => ({}),
    /** Whether a remote client can answer too; its answer comes first as an abort of the call's signal. */
    private readonly isRemote: () => boolean = () => false,
  ) {}

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
    this.emit(
      sessionEvent("session_meta", { permissionMode: mode, resumed: this.getResumed(), ...this.getModelMeta() }),
    );
  }

  /**
   * Decide whether a mutating tool call may proceed. In the `manual` and
   * `acceptReads` modes this blocks until the user resolves the request (or a
   * lifecycle event denies it), and in `auto` it does so for a destructive call.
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

  private async decide(
    shortName: string,
    input: Record<string, unknown>,
    signal: AbortSignal | undefined,
    isRead: boolean,
  ): Promise<PermissionDecision> {
    if (isRead && this.mode !== "manual") return { behavior: "allow" };
    if (this.mode === "autoReadOnly") {
      return { behavior: "deny", message: READ_ONLY_MESSAGE };
    }

    const descriptor = describeApproval(shortName, input);
    const requestId = this.newId();
    const proposedYaml = this.safeYaml(descriptor.proposedValue);
    const currentYaml = descriptor.target ? await this.captureBackup(descriptor.target) : undefined;
    const diff =
      descriptor.wantsDiff && currentYaml != null
        ? createTwoFilesPatch("current", "proposed", currentYaml, proposedYaml, "", "")
        : undefined;

    // The wire protocol carries a single title line, so fold any subtitle
    // (e.g. an external MCP tool's `<server> / <tool>`) into the action title.
    const actionTitle = descriptor.subtitle
      ? `${descriptor.actionTitle}: ${descriptor.subtitle}`
      : descriptor.actionTitle;

    this.emit(
      sessionEvent("permission_request", {
        requestId,
        toolName: shortName,
        actionTitle,
        input,
        proposedYaml,
        currentYaml,
        diff,
      }),
    );

    if (this.mode === "yolo" || (this.mode === "auto" && !isDestructiveCall(shortName, input))) {
      // Record what auto-approval did: request immediately followed by an allow.
      this.resolvedIds.add(requestId);
      this.emit(sessionEvent("permission_resolved", { requestId, behavior: "allow", automatic: true }));
      return { behavior: "allow" };
    }

    const behavior = await new Promise<PermissionBehavior>((resolve) => {
      this.pending.set(requestId, { resolve });
      if (signal) {
        const aborted = () => this.settle(requestId, "deny", "aborted", this.isRemote() ? { remote: true } : undefined);
        if (signal.aborted) aborted();
        else signal.addEventListener("abort", aborted, { once: true });
      }
    });

    return behavior === "allow" ? { behavior: "allow" } : { behavior: "deny", message: DENIAL_MESSAGE };
  }

  /** Resolve a pending approval identified by its request id. */
  resolve(requestId: string, behavior: PermissionBehavior): ResolveResult {
    const result = this.settle(requestId, behavior);
    if (result === "settled") return "ok";
    if (result === "already") return "already_resolved";
    return "not_found";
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

  private safeYaml(value: unknown): string {
    try {
      return toYaml(value);
    } catch {
      return String(value);
    }
  }
}
