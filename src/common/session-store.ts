/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Common } from "@freelensapp/extensions";
import { makeObservable, observable, toJS } from "mobx";
import { type EffortLevel, isPermissionMode, type PermissionMode } from "./protocol";

// Per-cluster chat session state persisted by the main process and synced to the
// renderer like the BridgeStore. It records the Claude Code session id (for
// `resume` across app restarts) and the permission mode, so a cluster chat comes
// back in the same mode after Freelens is restarted.
//
// `auto` and `yolo` are never persisted, so after a restart the chat always comes back in a
// mode that asks before every mutation other than an edit, or denies it.

/** The permission modes that may be persisted (`auto` and `yolo` are never stored). */
export type PersistedPermissionMode = Exclude<PermissionMode, "auto" | "yolo">;

/**
 * The mode of an entry loaded from disk. `autoReadOnly` of older versions
 * refused what `plan` refuses; any other mode this version does not have
 * becomes `manual`.
 */
function persistedMode(value: unknown): PersistedPermissionMode {
  if (value === "autoReadOnly") return "plan";
  return isPermissionMode(value) && value !== "auto" && value !== "yolo" ? value : "manual";
}

/** One cluster's persisted chat session entry. */
export interface ChatSessionEntry {
  /** Claude Code session id used to resume the conversation after a restart. */
  sessionId?: string;
  /** The last persisted permission mode for this cluster. */
  permissionMode: PersistedPermissionMode;
  /** The selected model alias; absent means the Claude Code default. */
  model?: string;
  /** The selected reasoning-effort level; absent means the Claude Code default ("high"). */
  effort?: EffortLevel;
  /** ISO timestamp of the last write. */
  updatedAt: string;
}

export interface ChatSessionStoreModel {
  sessions: Record<string, ChatSessionEntry>;
}

/**
 * The narrow view of the session store the main-process session manager depends
 * on. Declaring it here keeps `session-manager.ts` free of the host-only
 * `ExtensionStore` base class and lets tests substitute a plain object.
 */
export interface ChatSessionState {
  /** Read the persisted entry for a cluster, if any. */
  read(clusterId: string): ChatSessionEntry | undefined;
  /** Persist the Claude Code session id; `undefined` clears it (new chat). */
  writeSessionId(clusterId: string, sessionId: string | undefined): void;
  /** Persist the permission mode; `auto` and `yolo` are ignored (never persisted). */
  writePermissionMode(clusterId: string, mode: PermissionMode): void;
  /** Persist the selected model alias; `undefined` clears it (Claude Code default). */
  writeModel(clusterId: string, model: string | undefined): void;
  /** Persist the selected effort level; `undefined` clears it (Claude Code default). */
  writeEffort(clusterId: string, effort: EffortLevel | undefined): void;
}

export class ChatSessionStore extends Common.Store.ExtensionStore<ChatSessionStoreModel> implements ChatSessionState {
  sessions: Record<string, ChatSessionEntry> = {};

  constructor() {
    super({
      configName: "chat-session-store",
      defaults: { sessions: {} },
    });
    makeObservable(this, {
      sessions: observable,
    });
  }

  read(clusterId: string): ChatSessionEntry | undefined {
    return this.sessions[clusterId];
  }

  writeSessionId(clusterId: string, sessionId: string | undefined): void {
    const existing = this.sessions[clusterId];
    // Nothing to clear for a cluster we have never seen.
    if (!existing && sessionId == null) return;
    const base: ChatSessionEntry = existing ?? { permissionMode: "manual", updatedAt: this.now() };
    this.sessions = {
      ...this.sessions,
      [clusterId]: { ...base, sessionId, updatedAt: this.now() },
    };
  }

  writePermissionMode(clusterId: string, mode: PermissionMode): void {
    // Ignored, so a restart falls back to the last mode that was persisted.
    if (mode === "auto" || mode === "yolo") return;
    const existing = this.sessions[clusterId];
    const base: ChatSessionEntry = existing ?? { permissionMode: mode, updatedAt: this.now() };
    this.sessions = {
      ...this.sessions,
      [clusterId]: { ...base, permissionMode: mode, updatedAt: this.now() },
    };
  }

  writeModel(clusterId: string, model: string | undefined): void {
    const existing = this.sessions[clusterId];
    // Nothing to clear for a cluster we have never seen.
    if (!existing && model == null) return;
    const base: ChatSessionEntry = existing ?? { permissionMode: "manual", updatedAt: this.now() };
    this.sessions = {
      ...this.sessions,
      [clusterId]: { ...base, model, updatedAt: this.now() },
    };
  }

  writeEffort(clusterId: string, effort: EffortLevel | undefined): void {
    const existing = this.sessions[clusterId];
    // Nothing to clear for a cluster we have never seen.
    if (!existing && effort == null) return;
    const base: ChatSessionEntry = existing ?? { permissionMode: "manual", updatedAt: this.now() };
    this.sessions = {
      ...this.sessions,
      [clusterId]: { ...base, effort, updatedAt: this.now() },
    };
  }

  private now(): string {
    return new Date().toISOString();
  }

  fromStore({ sessions }: Partial<ChatSessionStoreModel>): void {
    this.sessions = Object.fromEntries(
      Object.entries(sessions ?? {}).map(([clusterId, entry]) => [
        clusterId,
        { ...entry, permissionMode: persistedMode(entry.permissionMode) },
      ]),
    );
  }

  // `sessions` is deeply observable, so it holds mobx proxies, which the host
  // cannot send to the frames through IPC; the model is a plain copy.
  toJSON(): ChatSessionStoreModel {
    return { sessions: toJS(this.sessions) };
  }
}
