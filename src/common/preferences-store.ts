/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Common } from "@freelensapp/extensions";
import { makeObservable, observable, observableRef } from "mobx";

// Extension-wide preferences, created by both processes like the BridgeStore and
// synced between them. The provider-neutral items (pod-logs approval, tail lines,
// custom agent rules) carry over from the original AI extension; the executable
// path override and default model are Claude-specific additions.

/** Default number of log lines read when the model does not request an amount. */
export const DEFAULT_POD_LOGS_TAIL_LINES = 1000;

/** The smallest auto-compact window. Claude Code ignores a smaller one without a word. */
export const MIN_AUTO_COMPACT_WINDOW = 100_000;

/** A window that Claude Code takes, or 0, which stands for its own (`auto`), for anything that is no size. */
export function normalizeAutoCompactWindow(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.max(MIN_AUTO_COMPACT_WINDOW, Math.round(value));
}

/** Default context size, in tokens, from which an idle conversation is compacted; the one of Claude Code. */
export const DEFAULT_IDLE_COMPACTION_TOKENS = 200_000;

/** The lowest such size. The system prompt and the tools take about 30k, which compaction cannot free. */
export const MIN_IDLE_COMPACTION_TOKENS = 50_000;

/** A usable threshold of idle compaction: a whole number, not below the lowest one; the default when it is no number. */
export function normalizeIdleCompactionTokens(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_IDLE_COMPACTION_TOKENS;
  return Math.max(MIN_IDLE_COMPACTION_TOKENS, Math.round(value));
}

/** Whether the chat of one cluster is connected to claude.ai when it starts; `default` follows the preference. */
export const CLUSTER_REMOTE_CONTROL = ["default", "on", "off"] as const;
export type ClusterRemoteControl = (typeof CLUSTER_REMOTE_CONTROL)[number];

/** Whether the chat of a cluster turns Remote Control on when it starts. */
export function startsRemoteControl(
  preferences: Pick<PreferencesState, "autoRemoteControl" | "clusterRemoteControl">,
  clusterId: string,
): boolean {
  const choice = preferences.clusterRemoteControl[clusterId];
  return choice === "on" || (choice !== "off" && preferences.autoRemoteControl);
}

export interface PreferencesStoreModel {
  /** Require a user approval before the agent reads pod logs. */
  podLogsRequireApproval: boolean;
  /** Lines read from the end of the log when the agent does not request an amount. */
  podLogsTailLines: number;
  /** Use `basePrompt` instead of the default, and show it on the preferences page. */
  basePromptEnabled: boolean;
  /** The user's own base prompt; empty means the default. Kept, but not used, while `basePromptEnabled` is off. */
  basePrompt: string;
  /** Extra rules appended to the system prompt at the start of every new session. */
  customAgentRules: string;
  /** Extra rules for the chat of one cluster, by cluster id; edited in the settings of the cluster. */
  clusterRules: Record<string, string>;
  /** Connect every chat to claude.ai when it starts. */
  autoRemoteControl: boolean;
  /** The clusters that do not follow `autoRemoteControl`, by cluster id; edited in the settings of the cluster. */
  clusterRemoteControl: Record<string, ClusterRemoteControl>;
  /** Absolute path to the claude binary; empty means auto-detect. */
  claudeCodePath: string;
  /** Default model alias for clusters that have not picked one; empty means default. */
  defaultModel: string;
  /** Start user-configured MCP servers alongside the built-in cluster tools. */
  mcpEnabled: boolean;
  /** Claude-Desktop-style MCP configuration JSON; applied at the next new session. */
  mcpConfiguration: string;
  /** Let Claude delegate deep read-only investigations to the cluster-analyzer subagent. */
  subagentsEnabled: boolean;
  /** Offer the YOLO permission mode, which never asks for an approval, in the chat. */
  yoloModeEnabled: boolean;
  /** Context size, in tokens, at which Claude Code compacts a conversation; 0 leaves it to Claude Code. */
  autoCompactWindow: number;
  /** Compact a long conversation left idle, shortly before its prompt cache expires. */
  idleCompactionEnabled: boolean;
  /** Context size, in tokens, from which an idle conversation is compacted. */
  idleCompactionTokens: number;
  /** JSON array of { "title", "prompt" } rendered as quick-prompt chips above the input. */
  promptShortcuts: string;
  /** Whether the built-in chips stay after the first message of a chat. */
  keepBuiltinShortcuts: boolean;
}

/**
 * The narrow read-only view of the preferences store the session manager and
 * detection depend on. Declaring it here keeps those modules free of the
 * host-only `ExtensionStore` base class and lets tests substitute a plain object.
 */
export interface PreferencesState {
  readonly podLogsRequireApproval: boolean;
  readonly podLogsTailLines: number;
  readonly basePromptEnabled: boolean;
  readonly basePrompt: string;
  readonly customAgentRules: string;
  readonly clusterRules: Readonly<Record<string, string>>;
  readonly autoRemoteControl: boolean;
  readonly clusterRemoteControl: Readonly<Record<string, ClusterRemoteControl>>;
  readonly claudeCodePath: string;
  readonly defaultModel: string;
  readonly mcpEnabled: boolean;
  readonly mcpConfiguration: string;
  readonly subagentsEnabled: boolean;
  readonly yoloModeEnabled: boolean;
  readonly autoCompactWindow: number;
  readonly idleCompactionEnabled: boolean;
  readonly idleCompactionTokens: number;
  readonly promptShortcuts: string;
  readonly keepBuiltinShortcuts: boolean;
}

/** Default MCP configuration: an empty Claude-Desktop-style `mcpServers` object. */
export const DEFAULT_MCP_CONFIGURATION = '{\n  "mcpServers": {}\n}';

const defaults: PreferencesStoreModel = {
  podLogsRequireApproval: true,
  podLogsTailLines: DEFAULT_POD_LOGS_TAIL_LINES,
  basePromptEnabled: false,
  basePrompt: "",
  customAgentRules: "",
  clusterRules: {},
  autoRemoteControl: false,
  clusterRemoteControl: {},
  claudeCodePath: "",
  defaultModel: "",
  mcpEnabled: false,
  mcpConfiguration: DEFAULT_MCP_CONFIGURATION,
  subagentsEnabled: true,
  yoloModeEnabled: false,
  autoCompactWindow: 0,
  idleCompactionEnabled: true,
  idleCompactionTokens: DEFAULT_IDLE_COMPACTION_TOKENS,
  promptShortcuts: "[]",
  keepBuiltinShortcuts: true,
};

export class PreferencesStore extends Common.Store.ExtensionStore<PreferencesStoreModel> implements PreferencesState {
  podLogsRequireApproval = defaults.podLogsRequireApproval;
  podLogsTailLines = defaults.podLogsTailLines;
  basePromptEnabled = defaults.basePromptEnabled;
  basePrompt = defaults.basePrompt;
  customAgentRules = defaults.customAgentRules;
  clusterRules: Record<string, string> = defaults.clusterRules;
  autoRemoteControl = defaults.autoRemoteControl;
  clusterRemoteControl: Record<string, ClusterRemoteControl> = defaults.clusterRemoteControl;
  claudeCodePath = defaults.claudeCodePath;
  defaultModel = defaults.defaultModel;
  mcpEnabled = defaults.mcpEnabled;
  mcpConfiguration = defaults.mcpConfiguration;
  subagentsEnabled = defaults.subagentsEnabled;
  yoloModeEnabled = defaults.yoloModeEnabled;
  autoCompactWindow = defaults.autoCompactWindow;
  idleCompactionEnabled = defaults.idleCompactionEnabled;
  idleCompactionTokens = defaults.idleCompactionTokens;
  promptShortcuts = defaults.promptShortcuts;
  keepBuiltinShortcuts = defaults.keepBuiltinShortcuts;

  constructor() {
    super({
      configName: "preferences-store",
      // A copy: an object type, unlike the interface, fits the index
      // signature that the store options require of `defaults`.
      defaults: { ...defaults },
    });
    makeObservable(this, {
      podLogsRequireApproval: observable,
      podLogsTailLines: observable,
      basePromptEnabled: observable,
      basePrompt: observable,
      customAgentRules: observable,
      // Plain objects that are replaced, never changed: a proxy would not go through IPC.
      clusterRules: observableRef,
      clusterRemoteControl: observableRef,
      autoRemoteControl: observable,
      claudeCodePath: observable,
      defaultModel: observable,
      mcpEnabled: observable,
      mcpConfiguration: observable,
      subagentsEnabled: observable,
      yoloModeEnabled: observable,
      autoCompactWindow: observable,
      idleCompactionEnabled: observable,
      idleCompactionTokens: observable,
      promptShortcuts: observable,
      keepBuiltinShortcuts: observable,
    });
  }

  /** Set the rules of one cluster; blank ones remove its entry. */
  setClusterRules(clusterId: string, rules: string): void {
    const { [clusterId]: _previous, ...others } = this.clusterRules;
    this.clusterRules = rules.trim() ? { ...others, [clusterId]: rules } : others;
  }

  /** Set the Remote Control of one cluster; `default` removes its entry. */
  setClusterRemoteControl(clusterId: string, choice: ClusterRemoteControl): void {
    const { [clusterId]: _previous, ...others } = this.clusterRemoteControl;
    this.clusterRemoteControl = choice === "default" ? others : { ...others, [clusterId]: choice };
  }

  fromStore(model: Partial<PreferencesStoreModel>): void {
    this.podLogsRequireApproval = model.podLogsRequireApproval ?? defaults.podLogsRequireApproval;
    this.podLogsTailLines = model.podLogsTailLines ?? defaults.podLogsTailLines;
    this.basePromptEnabled = model.basePromptEnabled ?? defaults.basePromptEnabled;
    this.basePrompt = model.basePrompt ?? defaults.basePrompt;
    this.customAgentRules = model.customAgentRules ?? defaults.customAgentRules;
    this.clusterRules = { ...(model.clusterRules ?? defaults.clusterRules) };
    this.autoRemoteControl = model.autoRemoteControl ?? defaults.autoRemoteControl;
    this.clusterRemoteControl = { ...(model.clusterRemoteControl ?? defaults.clusterRemoteControl) };
    this.claudeCodePath = model.claudeCodePath ?? defaults.claudeCodePath;
    this.defaultModel = model.defaultModel ?? defaults.defaultModel;
    this.mcpEnabled = model.mcpEnabled ?? defaults.mcpEnabled;
    this.mcpConfiguration = model.mcpConfiguration ?? defaults.mcpConfiguration;
    this.subagentsEnabled = model.subagentsEnabled ?? defaults.subagentsEnabled;
    this.yoloModeEnabled = model.yoloModeEnabled ?? defaults.yoloModeEnabled;
    this.autoCompactWindow = normalizeAutoCompactWindow(model.autoCompactWindow ?? defaults.autoCompactWindow);
    this.idleCompactionEnabled = model.idleCompactionEnabled ?? defaults.idleCompactionEnabled;
    this.idleCompactionTokens = normalizeIdleCompactionTokens(
      model.idleCompactionTokens ?? defaults.idleCompactionTokens,
    );
    this.promptShortcuts = model.promptShortcuts ?? defaults.promptShortcuts;
    this.keepBuiltinShortcuts = model.keepBuiltinShortcuts ?? defaults.keepBuiltinShortcuts;
  }

  toJSON(): PreferencesStoreModel {
    return {
      podLogsRequireApproval: this.podLogsRequireApproval,
      podLogsTailLines: this.podLogsTailLines,
      basePromptEnabled: this.basePromptEnabled,
      basePrompt: this.basePrompt,
      customAgentRules: this.customAgentRules,
      clusterRules: this.clusterRules,
      autoRemoteControl: this.autoRemoteControl,
      clusterRemoteControl: this.clusterRemoteControl,
      claudeCodePath: this.claudeCodePath,
      defaultModel: this.defaultModel,
      mcpEnabled: this.mcpEnabled,
      mcpConfiguration: this.mcpConfiguration,
      subagentsEnabled: this.subagentsEnabled,
      yoloModeEnabled: this.yoloModeEnabled,
      autoCompactWindow: this.autoCompactWindow,
      idleCompactionEnabled: this.idleCompactionEnabled,
      idleCompactionTokens: this.idleCompactionTokens,
      promptShortcuts: this.promptShortcuts,
      keepBuiltinShortcuts: this.keepBuiltinShortcuts,
    };
  }
}
