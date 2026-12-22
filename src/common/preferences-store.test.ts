/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_IDLE_COMPACTION_TOKENS,
  DEFAULT_MCP_CONFIGURATION,
  DEFAULT_POD_LOGS_TAIL_LINES,
  MIN_AUTO_COMPACT_WINDOW,
  MIN_IDLE_COMPACTION_TOKENS,
  normalizeAutoCompactWindow,
  normalizeIdleCompactionTokens,
  PreferencesStore,
  startsRemoteControl,
} from "./preferences-store";

describe("PreferencesStore", () => {
  it("starts with the documented defaults", () => {
    const store = new PreferencesStore();
    expect(store.podLogsRequireApproval).toBe(true);
    expect(store.podLogsTailLines).toBe(DEFAULT_POD_LOGS_TAIL_LINES);
    expect(store.basePromptEnabled).toBe(false);
    expect(store.basePrompt).toBe("");
    expect(store.customAgentRules).toBe("");
    expect(store.autoRemoteControl).toBe(false);
    expect(store.claudeCodePath).toBe("");
    expect(store.defaultModel).toBe("");
    expect(store.mcpEnabled).toBe(false);
    expect(store.mcpConfiguration).toBe(DEFAULT_MCP_CONFIGURATION);
    expect(store.subagentsEnabled).toBe(true);
    expect(store.yoloModeEnabled).toBe(false);
    expect(store.autoCompactWindow).toBe(0);
    expect(store.idleCompactionEnabled).toBe(true);
    expect(store.idleCompactionTokens).toBe(DEFAULT_IDLE_COMPACTION_TOKENS);
    expect(store.promptShortcuts).toBe("[]");
    expect(store.keepBuiltinShortcuts).toBe(true);
  });

  it("round-trips through toJSON/fromStore", () => {
    const store = new PreferencesStore();
    store.podLogsRequireApproval = false;
    store.podLogsTailLines = 250;
    store.basePromptEnabled = true;
    store.basePrompt = "You look after {clusterName}.";
    store.customAgentRules = "be concise";
    store.claudeCodePath = "/usr/local/bin/claude";
    store.defaultModel = "haiku";
    store.mcpEnabled = true;
    store.mcpConfiguration = '{ "mcpServers": { "x": { "command": "foo" } } }';
    store.subagentsEnabled = false;
    store.yoloModeEnabled = true;
    store.autoCompactWindow = 300_000;
    store.idleCompactionEnabled = false;
    store.idleCompactionTokens = 120_000;
    store.promptShortcuts = '[{ "title": "Nodes", "prompt": "List nodes" }]';
    store.keepBuiltinShortcuts = false;

    const restored = new PreferencesStore();
    restored.fromStore(store.toJSON());
    expect(restored.podLogsRequireApproval).toBe(false);
    expect(restored.podLogsTailLines).toBe(250);
    expect(restored.basePromptEnabled).toBe(true);
    expect(restored.basePrompt).toBe("You look after {clusterName}.");
    expect(restored.customAgentRules).toBe("be concise");
    expect(restored.claudeCodePath).toBe("/usr/local/bin/claude");
    expect(restored.defaultModel).toBe("haiku");
    expect(restored.mcpEnabled).toBe(true);
    expect(restored.mcpConfiguration).toBe('{ "mcpServers": { "x": { "command": "foo" } } }');
    expect(restored.subagentsEnabled).toBe(false);
    expect(restored.yoloModeEnabled).toBe(true);
    expect(restored.autoCompactWindow).toBe(300_000);
    expect(restored.idleCompactionEnabled).toBe(false);
    expect(restored.idleCompactionTokens).toBe(120_000);
    expect(restored.promptShortcuts).toBe('[{ "title": "Nodes", "prompt": "List nodes" }]');
    expect(restored.keepBuiltinShortcuts).toBe(false);
  });

  it("keeps the auto-compact window at a size Claude Code takes, or at its own", () => {
    expect(normalizeAutoCompactWindow(250_000)).toBe(250_000);
    expect(normalizeAutoCompactWindow(200)).toBe(MIN_AUTO_COMPACT_WINDOW);
    for (const value of [Number.NaN, 0, -5]) expect(normalizeAutoCompactWindow(value)).toBe(0);
  });

  it("keeps the threshold of idle compaction usable", () => {
    expect(normalizeIdleCompactionTokens(150_000.4)).toBe(150_000);
    expect(normalizeIdleCompactionTokens(1)).toBe(MIN_IDLE_COMPACTION_TOKENS);
    expect(normalizeIdleCompactionTokens(Number.NaN)).toBe(DEFAULT_IDLE_COMPACTION_TOKENS);
    const store = new PreferencesStore();
    store.fromStore({ idleCompactionTokens: 10 });
    expect(store.idleCompactionTokens).toBe(MIN_IDLE_COMPACTION_TOKENS);
  });

  it("keeps the rules of each cluster, as plain data that IPC can send", () => {
    const store = new PreferencesStore();
    store.setClusterRules("a", "Production.");
    store.setClusterRules("b", "Test.");
    store.setClusterRules("b", " \n");
    const model = structuredClone(store.toJSON());
    expect(model.clusterRules).toEqual({ a: "Production." });
    const restored = new PreferencesStore();
    restored.fromStore(model);
    expect(restored.clusterRules).toEqual({ a: "Production." });
  });

  it("keeps the Remote Control of each cluster, which wins over the one of every chat", () => {
    const store = new PreferencesStore();
    store.autoRemoteControl = true;
    store.setClusterRemoteControl("a", "off");
    store.setClusterRemoteControl("b", "on");
    store.setClusterRemoteControl("b", "default");
    const model = structuredClone(store.toJSON());
    expect(model.clusterRemoteControl).toEqual({ a: "off" });
    const restored = new PreferencesStore();
    restored.fromStore(model);
    expect(startsRemoteControl(restored, "a")).toBe(false);
    expect(startsRemoteControl(restored, "b")).toBe(true);
  });

  it("fromStore fills missing fields with defaults", () => {
    const store = new PreferencesStore();
    store.fromStore({ defaultModel: "opus" });
    expect(store.defaultModel).toBe("opus");
    expect(store.podLogsRequireApproval).toBe(true);
    expect(store.podLogsTailLines).toBe(DEFAULT_POD_LOGS_TAIL_LINES);
  });
});
