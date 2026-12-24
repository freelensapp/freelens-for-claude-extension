/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Common, Main } from "@freelensapp/extensions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreferencesStore } from "../../common/preferences-store";

import type { PreferencesState } from "../../common/preferences-store";
import type { SessionEvent } from "../../common/protocol";
import type { ChatSessionState } from "../../common/session-store";

// A controllable stand-in for the SDK `Query`: an async iterable the test feeds
// messages to, plus the no-op control methods the session manager calls. Held in
// a `vi.hoisted` block so the `vi.mock` factory can reach it.
const sdk = vi.hoisted(() => {
  // The test double captures loosely-typed SDK frames, so `any` is used freely
  // (biome's noExplicitAny is off for this repo).
  class FakeQuery {
    options: any;
    /** The turns pushed to Claude Code. */
    turns: string[] = [];
    /** The `uuid` of those turns. */
    turnIds: string[] = [];
    private readonly buffer: any[] = [];
    private waiter?: () => void;
    private done = false;

    constructor(options: any) {
      this.options = options;
    }

    emit(message: any): void {
      this.buffer.push(message);
      this.waiter?.();
      this.waiter = undefined;
    }

    finish(): void {
      this.done = true;
      this.waiter?.();
      this.waiter = undefined;
    }

    async *[Symbol.asyncIterator](): AsyncIterator<any> {
      while (true) {
        if (this.buffer.length > 0) {
          yield this.buffer.shift();
          continue;
        }
        if (this.done) return;
        await new Promise<void>((resolve) => {
          this.waiter = resolve;
        });
      }
    }

    async interrupt(): Promise<void> {}
    async return(): Promise<void> {}
    /** As in Claude Code: a level that is set stays for every model, and `null` is the default of the model. */
    applied = { model: "claude-opus-5-6", effort: "medium" };
    async setModel(model?: string): Promise<void> {
      this.applied.model = model ?? "claude-opus-5-6";
    }
    async applyFlagSettings(settings: { effortLevel: string | null }): Promise<void> {
      this.applied.effort = settings.effortLevel ?? "medium";
    }
    async getSettings(): Promise<unknown> {
      return { applied: { ...this.applied } };
    }
    /** The modes asked for; each is reported in the stream, as Claude Code does. */
    modes: string[] = [];
    async setPermissionMode(mode: string): Promise<void> {
      this.modes.push(mode);
      this.emit({ type: "system", subtype: "status", permissionMode: mode });
    }
    async mcpServerStatus(): Promise<unknown[]> {
      return [];
    }
    async supportedModels(): Promise<unknown[]> {
      return [{ value: "opus", displayName: "Opus", description: "", resolvedModel: "claude-opus" }];
    }
    enableRemoteControl(enabled: boolean): Promise<unknown> {
      return sdk.enableRemoteControl(enabled);
    }
    async getContextUsage(): Promise<unknown> {
      return { model: "claude-opus", categories: [], totalTokens: 10, maxTokens: 100, percentage: 10 };
    }
  }

  const queries: FakeQuery[] = [];
  const enableRemoteControl = async (enabled: boolean): Promise<unknown> =>
    enabled ? { session_url: "https://claude.ai/code/session_auto" } : undefined;
  return { queries, FakeQuery, enableRemoteControl };
});

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: (args: { options: unknown; prompt: AsyncIterable<{ uuid: string; message: { content: string } }> }) => {
    const q = new sdk.FakeQuery(args.options);
    void (async () => {
      for await (const turn of args.prompt) {
        q.turns.push(turn.message.content);
        q.turnIds.push(turn.uuid);
      }
    })();
    sdk.queries.push(q);
    return q;
  },
  createSdkMcpServer: (config: { name: string; tools?: unknown[] }) => ({
    type: "sdk",
    name: config.name,
    instance: {},
    tools: config.tools,
  }),
  tool: (name: string, _description: string, _schema: unknown, handler: unknown) => ({ name, handler }),
}));

vi.mock("@freelensapp/agent-tools", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@freelensapp/agent-tools")>()),
  getKubeClient: (clusterId: string) => ({
    clusterId,
    clusterName: "test-cluster",
    ensureConnected: () => {},
    read: async () => ({}),
  }),
  disposeKubeClient: () => {},
}));

// Imported after the mocks are registered.
const { DISPOSE_ALL_TIMEOUT_MS, SessionManager } = await import("./session-manager");
const { IDLE_COMPACTION_DEADLINE_MS, IDLE_COMPACTION_DELAY_MS } = await import("./idle-compaction");
const { approvalGuard } = await import("./remote-control");
const { HIDDEN_RESULT } = await import("./secret-display");

/** The settings of every session, whatever the user's file has. */
const guard = approvalGuard([]);

let baseDir: string;
/** The Claude Code configuration directory the sessions read, empty unless a test writes to it. */
let configDir: string;

function makeManager(
  prefs: Partial<PreferencesState> = {},
  resolveClaudeCodePath: () => string | undefined = () => "/usr/bin/claude",
  stored: Partial<ChatSessionState> = {},
) {
  const preferences: PreferencesState = {
    podLogsRequireApproval: false,
    podLogsTailLines: 1000,
    basePromptEnabled: false,
    basePrompt: "",
    customAgentRules: "",
    clusterRules: {},
    autoRemoteControl: false,
    clusterRemoteControl: {},
    claudeCodePath: "",
    defaultModel: "",
    mcpEnabled: false,
    mcpConfiguration: '{ "mcpServers": {} }',
    subagentsEnabled: true,
    yoloModeEnabled: false,
    autoCompactWindow: 0,
    idleCompactionEnabled: true,
    idleCompactionTokens: 200_000,
    promptShortcuts: "[]",
    keepBuiltinShortcuts: true,
    ...prefs,
  };
  const store: ChatSessionState = {
    read: () => undefined,
    writeSessionId: () => {},
    writePermissionMode: () => {},
    writeModel: () => {},
    writeEffort: () => {},
    ...stored,
  };
  return new SessionManager(resolveClaudeCodePath, baseDir, store, preferences, extensionInfo);
}

const extensionInfo = () => ({ name: "@freelensapp/for-claude-extension", version: "1.2.3" });

/** Let the background consume loop drain any buffered messages. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

beforeEach(() => {
  baseDir = mkdtempSync(join(tmpdir(), "for-claude-test-"));
  configDir = mkdtempSync(join(tmpdir(), "for-claude-config-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
  sdk.queries.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("query options", () => {
  it("asks for the default permission mode so every gated call reaches canUseTool", async () => {
    const manager = makeManager();
    await manager.sendMessage("c0", "hello");
    expect(sdk.queries.at(-1)?.options.permissionMode).toBe("default");
  });

  it("adds the base prompt and the rules of the preferences to the system prompt of Claude Code", async () => {
    const prefs = { basePrompt: "You look after {clusterName}.", customAgentRules: "Be brief." };
    await makeManager({ ...prefs, basePromptEnabled: true }).sendMessage("c1", "hello");
    expect(sdk.queries.at(-1)?.options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "You look after test-cluster.\n\nAdditional user rules:\nBe brief.",
    });

    // Turned off, the prompt is kept in the preferences but not used.
    await makeManager(prefs).sendMessage("c2", "hello");
    const { append } = sdk.queries.at(-1)?.options.systemPrompt ?? {};
    expect(append).toContain('You are operating on the Kubernetes cluster "test-cluster"');
    expect(append).not.toContain("You look after");
  });
});

describe("cluster rules", () => {
  it("reach the chat of their cluster only", async () => {
    const manager = makeManager({ clusterRules: { prod: "Never scale here." } });
    await manager.sendMessage("prod", "hello");
    expect(sdk.queries.at(-1)?.options.systemPrompt.append).toContain("Never scale here.");
    await manager.sendMessage("test", "hello");
    expect(sdk.queries.at(-1)?.options.systemPrompt.append).not.toContain("Never scale here.");
  });
});

describe("namespace filter", () => {
  it("reaches Claude with the next prompt after a change, and again after a compaction", async () => {
    const manager = makeManager();
    await manager.sendMessage("n1", "hello");
    const q = sdk.queries.at(-1);
    const [hook] = q?.options.hooks.UserPromptSubmit[0].hooks ?? [];
    const added = async (prompt: string) =>
      (await hook({ hook_event_name: "UserPromptSubmit", prompt })).hookSpecificOutput?.additionalContext;

    expect(await added("one")).toBeUndefined();
    manager.setNamespaceView("other", { listed: ["x"], selected: ["x"] });
    expect(await added("two")).toBeUndefined();
    manager.setNamespaceView("n1", { listed: ["a", "b"], selected: ["a"] });
    expect(await added("three")).toContain("to: a.");
    expect(await added("four")).toBeUndefined();

    q?.emit({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 1 } });
    await flush();
    expect(await added("five")).toContain("to: a.");
    // The new conversation of a `/clear` knows nothing, and starts with all namespaces.
    q?.emit({ type: "conversation_reset", new_conversation_id: "n", uuid: "u", session_id: "s" });
    await flush();
    expect(await added("six")).toContain("to: a.");
  });
});

describe("limits of the plan", () => {
  const usage = (utilization: number) => ({
    rate_limits_available: true,
    rate_limits: { five_hour: null, seven_day: { utilization, resets_at: null } },
  });

  it("show in every chat after a turn of one of them, and in a chat opened later", async () => {
    const manager = makeManager();
    const shown: Record<string, unknown[]> = { a: [], b: [], c: [] };
    const open = (id: string) =>
      manager.subscribe(id, (event) => {
        if (event.type === "limits") shown[id].push(event.data.sevenDay?.utilization);
      });
    open("a");
    open("b");
    await manager.sendMessage("a", "hello");
    const q = sdk.queries[0] as unknown as Record<string, unknown> & { emit(message: unknown): void };
    const read = vi.fn(async () => usage(41));
    q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = read;
    q.emit({ type: "result", subtype: "success" });
    await flush();
    expect(read).toHaveBeenCalledExactlyOnceWith({ skipBehaviors: true });
    open("c");
    expect(shown).toEqual({ a: [41], b: [41], c: [41] });

    // A failure keeps the last known limits.
    read.mockRejectedValueOnce(new Error("no"));
    q.emit({ type: "result", subtype: "success" });
    await flush();
    expect(shown.a).toEqual([41]);
  });
});

describe("effort", () => {
  const lastMeta = (events: SessionEvent[]) => {
    const event = events.findLast((entry) => entry.type === "session_meta");
    return event?.type === "session_meta"
      ? { effort: event.data.effort, applied: event.data.appliedEffort }
      : undefined;
  };

  it("shows the level that Claude Code applies, also after a remote client changed it", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("e", (event) => events.push(event));
    await manager.sendMessage("e", "go");
    await flush();
    expect(lastMeta(events)).toEqual({ effort: undefined, applied: "medium" });
    const q = sdk.queries[0] as any;
    q.applied.effort = "low";
    q.emit({ type: "result", subtype: "success" });
    await flush();
    expect(lastMeta(events)).toEqual({ effort: undefined, applied: "low" });
  });

  it("keeps the level after a change of the permission mode", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("e", (event) => events.push(event));
    await manager.sendMessage("e", "go");
    await flush();
    manager.setPermissionMode("e", "plan");
    expect(lastMeta(events)).toEqual({ effort: undefined, applied: "medium" });
    manager.setEffort("e", "max");
    await flush();
    manager.setPermissionMode("e", "manual");
    expect(lastMeta(events)).toEqual({ effort: "max", applied: "max" });
  });

  it("goes back to the level of the user's settings for the model, and not to the default of the model", async () => {
    const saved = { effortLevel: "low", modelSettings: { "claude-opus-5-6": { effortLevel: "high" } } };
    writeFileSync(join(configDir, "settings.json"), JSON.stringify(saved));
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("e", (event) => events.push(event));
    await manager.sendMessage("e", "go");
    expect(sdk.queries[0]?.options.settings).toMatchObject(saved);
    manager.setEffort("e", "max");
    await flush();
    expect(lastMeta(events)).toEqual({ effort: "max", applied: "max" });
    manager.setEffort("e", undefined);
    await flush();
    expect(lastMeta(events)).toEqual({ effort: undefined, applied: "high" });
    manager.setModel("e", "claude-haiku-5-5");
    await flush();
    expect(lastMeta(events)).toEqual({ effort: undefined, applied: "low" });
  });
});

describe("remote control", () => {
  const url = "https://claude.ai/code/session_1";

  async function connected() {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("r", (event) => events.push(event));
    await manager.sendMessage("r", "from here");
    const q = sdk.queries[0] as any;
    q.enableRemoteControl = vi.fn(async (enabled: boolean) => (enabled ? { session_url: url } : undefined));
    q.emit({ type: "result", subtype: "success" });
    await flush();
    expect(await manager.setRemoteControl("r", true)).toEqual({});
    q.emit({ type: "system", subtype: "bridge_state", state: "connected" });
    await flush();
    return { manager, events, q };
  }
  const of = (events: SessionEvent[], type: SessionEvent["type"]) =>
    events.filter((event) => event.type === type).map((event) => event.data);

  it("starts every session with the rules that keep the approvals here, and the remote prompts in the stream", async () => {
    await makeManager().sendMessage("r", "hello");
    const { settings, extraArgs } = sdk.queries[0].options;
    expect(extraArgs).toEqual({ "replay-user-messages": null });
    expect(settings.permissions.ask).toContain("mcp__freelens-kube__freelens_kubectl");
  });

  it("tells the chat its address, also one that opens later, until it is turned off", async () => {
    const { manager, events, q } = await connected();
    expect(q.enableRemoteControl).toHaveBeenCalledExactlyOnceWith(true, "Freelens: test-cluster");
    expect(of(events, "remote_control").at(-1)).toEqual({ state: "connected", url });
    const later: SessionEvent[] = [];
    manager.subscribe("r", (event) => later.push(event));
    expect(of(later, "remote_control")).toEqual([{ state: "connected", url }]);

    await manager.setRemoteControl("r", false);
    expect(of(events, "remote_control").at(-1)).toEqual({ state: "off" });
  });

  it("clears the conversation inside the session for a new chat, so that the remote client stays connected", async () => {
    const { manager, events, q } = await connected();
    const cleared = manager.dispose("r");
    await flush();
    expect(q.turns.at(-1)).toBe("/clear");
    q.emit({ type: "conversation_reset", new_conversation_id: "n", uuid: "u", session_id: "s" });
    q.emit({ type: "result", subtype: "success" });
    await cleared;
    await flush();
    expect(of(events, "conversation_reset")).toHaveLength(1);
    expect(of(events, "status").at(-1)).toEqual({ state: "idle" });
    expect(of(events, "remote_control").at(-1)).toEqual({ state: "connected", url });
    await manager.sendMessage("r", "again");
    expect(sdk.queries).toHaveLength(1);
  });

  it("starts another session for a new chat when the connected one ends instead of clearing", async () => {
    const { manager, q } = await connected();
    const cleared = manager.dispose("r");
    await flush();
    q.finish();
    await cleared;
    await manager.sendMessage("r", "again");
    expect(sdk.queries).toHaveLength(2);
  });

  it("returns the reason of a refusal", async () => {
    const { manager, events, q } = await connected();
    await manager.setRemoteControl("r", false);
    q.enableRemoteControl.mockRejectedValueOnce(new Error("Not logged in"));
    expect(await manager.setRemoteControl("r", true)).toEqual({ error: "Not logged in" });
    expect(of(events, "remote_control").at(-1)).toEqual({ state: "off" });
  });

  it("shows a remote prompt and its turn, and no prompt of its own twice", async () => {
    const { events, q } = await connected();
    events.length = 0;
    const prompt = (uuid: string, content: string) => ({
      type: "user",
      uuid,
      parent_tool_use_id: null,
      message: { content },
    });
    q.emit(prompt(q.turnIds[0], "from here"));
    await flush();
    expect(events).toEqual([]);
    q.emit(prompt("other", "from the phone"));
    q.emit({ type: "system", subtype: "init", session_id: "s" });
    await flush();
    expect(of(events, "user_message")).toEqual([expect.objectContaining({ text: "from the phone" })]);
    expect(of(events, "status")).toEqual([{ state: "working" }]);
  });

  it.each([
    [false, undefined, false],
    [true, undefined, true],
    [true, "off", false],
    [false, "on", true],
  ] as const)("is turned on at the start by the preference (%s) and the cluster (%s): %s", async (all, own, on) => {
    const enable = vi.spyOn(sdk, "enableRemoteControl");
    const manager = makeManager({ autoRemoteControl: all, clusterRemoteControl: own ? { r: own } : {} });
    const events: SessionEvent[] = [];
    manager.subscribe("r", (event) => events.push(event));
    await manager.getClusterModels("r");
    await flush();
    expect(enable).toHaveBeenCalledTimes(on ? 1 : 0);
    expect(of(events, "remote_control").at(-1)).toEqual(
      on ? { state: "connecting", url: "https://claude.ai/code/session_auto" } : undefined,
    );
    // Connecting is no turn.
    expect(of(events, "status")).toEqual([{ state: "idle" }]);
    enable.mockRestore();
  });

  it("shows why it could not be turned on at the start, also to a chat that opens later", async () => {
    const enable = vi.spyOn(sdk, "enableRemoteControl").mockRejectedValue(new Error("Not logged in"));
    const manager = makeManager({ autoRemoteControl: true });
    await manager.getClusterModels("r");
    await flush();
    const later: SessionEvent[] = [];
    manager.subscribe("r", (event) => later.push(event));
    expect(of(later, "remote_control")).toEqual([{ state: "off", error: "Not logged in" }]);
    enable.mockRestore();
  });

  it("marks an approval that was answered remotely", async () => {
    const { events, q } = await connected();
    const answered = new AbortController();
    const decision = q.options.canUseTool(
      "mcp__freelens-kube__freelens_kubectl",
      { args: ["delete", "pod", "p"] },
      { signal: answered.signal },
    );
    await flush();
    answered.abort();
    await decision;
    expect(of(events, "permission_resolved")).toEqual([expect.objectContaining({ remote: true, reason: undefined })]);
  });

  it.each([
    // What Claude Code 2.1.355 gives for each.
    [
      "denied",
      "Error: The user doesn't want to proceed with this tool use. The tool use was rejected",
      { remote: true },
    ],
    ["interrupted", "User rejected tool use", { stopped: true }],
    ["error", "Error: exit status 1", { remote: true }],
  ])("tells from the result that a remote client left the call %s", async (outcome, toolUseResult, resolution) => {
    const { events, q } = await connected();
    const name = "mcp__freelens-kube__freelens_kubectl";
    q.emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "call", name, input: {} }] } });
    const ended = new AbortController();
    const decision = q.options.canUseTool(
      name,
      { args: ["delete", "pod", "p"] },
      { signal: ended.signal, toolUseID: "call" },
    );
    await flush();
    ended.abort();
    await decision;
    q.emit({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "call", content: "text", is_error: true }] },
      tool_use_result: toolUseResult,
    });
    await flush();
    expect(of(events, "tool_result")).toEqual([expect.objectContaining({ outcome })]);
    expect(of(events, "permission_resolved").at(-1)).toEqual(expect.objectContaining(resolution));
  });

  const mode = (events: SessionEvent[]) =>
    events.findLast((event) => event.type === "session_meta")?.data as { permissionMode: string } | undefined;

  it("follows the mode that a remote client picks, but not one the chat does not have", async () => {
    const { events, q } = await connected();
    for (const picked of ["acceptEdits", "plan", "auto"]) {
      q.emit({ type: "system", subtype: "status", permissionMode: picked });
      await flush();
      expect(mode(events)?.permissionMode).toBe(picked);
    }
    expect(q.modes).toEqual([]);
    q.emit({ type: "system", subtype: "status", permissionMode: "dontAsk" });
    await flush();
    expect(mode(events)?.permissionMode).toBe("auto");
    expect(q.modes).toEqual(["auto"]);
  });

  it("brings Claude Code into the mode of the chat, and does not take its late reports for a choice", async () => {
    const { manager, events, q } = await connected();
    manager.setPermissionMode("r", "auto");
    manager.setPermissionMode("r", "manual");
    // The `init` of a turn that started before the change.
    q.emit({ type: "system", subtype: "init", session_id: "s", permissionMode: "plan" });
    const seen = events.length;
    await flush();
    expect(q.modes).toEqual(["auto", "default"]);
    expect(
      events.slice(seen).some((event) => event.type === "session_meta" && event.data.permissionMode !== "manual"),
    ).toBe(false);
    // A later change is one of the remote client again.
    q.emit({ type: "system", subtype: "status", permissionMode: "auto" });
    await flush();
    expect(mode(events)?.permissionMode).toBe("auto");
  });

  it("leaves the plan mode of Claude Code also where its auto mode is not available", async () => {
    const { manager, events, q } = await connected();
    manager.setPermissionMode("r", "plan");
    await flush();
    const take = q.setPermissionMode.bind(q);
    q.setPermissionMode = async (picked: string) => {
      if (picked === "auto") throw new Error("not available");
      await take(picked);
    };
    manager.setPermissionMode("r", "auto");
    await flush();
    expect(q.modes).toEqual(["plan", "default"]);
    expect(mode(events)?.permissionMode).toBe("auto");
  });

  it("asks for the approval of a plan, and takes the mode Claude Code goes back to", async () => {
    const { manager, events, q } = await connected();
    manager.setPermissionMode("r", "acceptEdits");
    manager.setPermissionMode("r", "plan");
    await flush();
    const present = () => q.options.canUseTool("ExitPlanMode", {}, { signal: new AbortController().signal });
    const say = (...content: unknown[]) => q.emit({ type: "assistant", message: { content } });
    // A message before the reads is no plan, and the user cannot approve one that was not shown.
    say({ type: "text", text: "Let me look." });
    say({ type: "tool_use", id: "t1", name: "mcp__freelens-kube__freelens_resources", input: {} });
    await flush();
    expect(await present()).toMatchObject({ behavior: "deny", message: expect.stringContaining("not seen a plan") });
    expect(of(events, "permission_request")).toEqual([]);

    say({ type: "text", text: "1. Scale web." });
    say({ type: "tool_use", id: "t2", name: "ToolSearch", input: {} });
    say({ type: "tool_use", id: "t3", name: "ExitPlanMode", input: {} });
    await flush();
    const decision = present();
    await flush();
    const request = of(events, "permission_request").at(-1) as { requestId: string };
    manager.resolvePermission(request.requestId, "allow");
    expect(await decision).toEqual({ behavior: "allow", updatedInput: {} });
    q.emit({ type: "system", subtype: "status", permissionMode: "acceptEdits" });
    await flush();
    expect(mode(events)?.permissionMode).toBe("acceptEdits");
  });
});

describe("session start", () => {
  it("gives two concurrent model requests on a fresh session the catalog, from one query", async () => {
    const manager = makeManager();
    const [first, second] = await Promise.all([manager.getClusterModels("r0"), manager.getClusterModels("r0")]);
    expect(first).toEqual({ models: [{ value: "opus", displayName: "Opus", resolvedModel: "claude-opus" }] });
    expect(second).toEqual(first);
    expect(sdk.queries).toHaveLength(1);
  });

  it("gives concurrent context and model requests on a fresh session their data, from one query", async () => {
    const manager = makeManager();
    const [context, models] = await Promise.all([manager.getClusterContext("r1"), manager.getClusterModels("r1")]);
    expect(context.error).toBeUndefined();
    expect(context.maxTokens).toBe(100);
    expect(models.error).toBeUndefined();
    expect(models.models).toHaveLength(1);
    expect(sdk.queries).toHaveLength(1);
  });

  it("starts once for a turn sent while a model request starts the session", async () => {
    const manager = makeManager();
    await Promise.all([manager.getClusterModels("r2"), manager.sendMessage("r2", "hello")]);
    expect(sdk.queries).toHaveLength(1);
  });

  it("can be started again after Claude Code was not found", async () => {
    let path: string | undefined;
    const manager = makeManager({}, () => path);
    const events: SessionEvent[] = [];
    manager.subscribe("r3", (event) => events.push(event));

    const [first, second] = await Promise.all([manager.getClusterModels("r3"), manager.getClusterModels("r3")]);
    expect(first.error).toBeDefined();
    expect(second.error).toBeDefined();
    expect(sdk.queries).toHaveLength(0);
    // The concurrent callers share the failed start, which reports it once.
    expect(events.filter((event) => event.type === "error" && event.data.kind === "not_found")).toHaveLength(1);

    path = "/usr/bin/claude";
    const models = await manager.getClusterModels("r3");
    expect(models.error).toBeUndefined();
    expect(models.models).toHaveLength(1);
    expect(sdk.queries).toHaveLength(1);
  });
});

describe("user settings of Claude Code", () => {
  it("loads no settings file and passes only the rules of the approvals without one", async () => {
    const manager = makeManager();
    await manager.sendMessage("u0", "hello");
    const options = sdk.queries.at(-1)?.options;
    expect(options.settingSources).toEqual([]);
    expect(options.settings).toEqual(guard);
  });

  it("passes only the provider and authentication keys, still loading no settings file", async () => {
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify({
        env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-central-1" },
        awsAuthRefresh: "aws sso login",
        permissions: { allow: ["mcp__freelens-kube__*"] },
        hooks: { PreToolUse: [] },
        mcpServers: { other: { command: "other" } },
      }),
    );
    const manager = makeManager();
    await manager.sendMessage("u1", "hello");
    const options = sdk.queries.at(-1)?.options;
    expect(options.settingSources).toEqual([]);
    expect(options.settings).toEqual({
      ...guard,
      env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-central-1" },
      awsAuthRefresh: "aws sso login",
    });
    // The settings can hold tokens, so they must not go on the command line.
    expect(options.settingsDelivery).toBe("initialize");
    expect(Object.keys(options.mcpServers)).toEqual(["freelens-kube"]);
  });

  it("adds the auto-compact window of the preferences to the settings", async () => {
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ env: { A: "1" }, autoCompactWindow: 500_000 }));
    await makeManager({ autoCompactWindow: 200_000 }).sendMessage("w0", "hello");
    expect(sdk.queries.at(-1)?.options.settings).toEqual({ ...guard, env: { A: "1" }, autoCompactWindow: 200_000 });
    await makeManager().sendMessage("w1", "hello");
    expect(sdk.queries.at(-1)?.options.settings).toEqual({ ...guard, env: { A: "1" } });
  });

  it("starts the session without the file when it is not valid JSON", async () => {
    writeFileSync(join(configDir, "settings.json"), "{ not json");
    const manager = makeManager();
    await manager.sendMessage("u2", "hello");
    const options = sdk.queries.at(-1)?.options;
    expect(options.settingSources).toEqual([]);
    expect(options.settings).toEqual(guard);
  });

  it("reads the file again at the next session start", async () => {
    const manager = makeManager();
    await manager.sendMessage("u3", "hello");
    expect(sdk.queries.at(-1)?.options.settings).toEqual(guard);

    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_USE_VERTEX: "1" } }));
    await manager.sendMessage("u4", "hello");
    expect(sdk.queries.at(-1)?.options.settings).toEqual({ ...guard, env: { CLAUDE_CODE_USE_VERTEX: "1" } });
  });
});

describe("model of the user settings of Claude Code", () => {
  const providerModel = "arn:aws:bedrock:eu-central-1:1:inference-profile/sonnet";

  beforeEach(() => {
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ model: providerModel }));
  });

  it("is the model when the chat has none selected", async () => {
    const manager = makeManager();
    await manager.sendMessage("m0", "hello");
    const options = sdk.queries.at(-1)?.options;
    expect(options.model).toBe(providerModel);
    // The model is passed as the model option, not as a setting.
    expect(options.settings).toEqual(guard);
  });

  it("gives way to the default model preference", async () => {
    const manager = makeManager({ defaultModel: "opus" });
    await manager.sendMessage("m1", "hello");
    expect(sdk.queries.at(-1)?.options.model).toBe("opus");
  });

  it("gives way to the model selected in the chat", async () => {
    const manager = makeManager({ defaultModel: "opus" });
    manager.setModel("m2", "haiku");
    await manager.sendMessage("m2", "hello");
    expect(sdk.queries.at(-1)?.options.model).toBe("haiku");
  });

  it("is what the live session goes back to when the chat selects Default", async () => {
    const manager = makeManager({ defaultModel: "opus" });
    await manager.sendMessage("m3", "hello");
    const setModel = vi.spyOn(sdk.queries.at(-1) as InstanceType<typeof sdk.FakeQuery>, "setModel");
    manager.setModel("m3", undefined);
    expect(setModel).toHaveBeenCalledWith(providerModel);
  });

  it("is ignored with the wrong type", async () => {
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ model: { id: "sonnet" } }));
    const manager = makeManager();
    await manager.sendMessage("m4", "hello");
    expect(sdk.queries.at(-1)?.options.model).toBeUndefined();
  });
});

describe("disposeAll", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns when Claude Code does not close in time", async () => {
    const manager = makeManager();
    await manager.sendMessage("d0", "hello");
    // A query that never closes, as a Claude Code that does not exit.
    sdk.queries[0].return = () => new Promise<void>(() => {});

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const disposed = manager.disposeAll();
    await vi.advanceTimersByTimeAsync(DISPOSE_ALL_TIMEOUT_MS);
    await disposed;
    expect(Common.logger.warn).toHaveBeenCalledWith(expect.stringContaining("sessions still closing"));
  });

  it("logs nothing when the sessions close in time", async () => {
    const manager = makeManager();
    await manager.sendMessage("d1", "hello");
    await manager.disposeAll();
    expect(Common.logger.warn).not.toHaveBeenCalled();
  });
});

describe("idle compaction", () => {
  const oneHour = { ephemeral_1h_input_tokens: 500, ephemeral_5m_input_tokens: 0 };
  const fiveMinutes = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 500 };
  let events: SessionEvent[];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    events = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Lets the messages through without letting time pass. */
  const settle = () => vi.advanceTimersByTimeAsync(0);

  function setContext(totalTokens: number, more: Record<string, unknown> = {}) {
    const q = sdk.queries[0];
    q.getContextUsage = async () => ({
      model: "m",
      categories: [],
      maxTokens: 1_000_000,
      percentage: 1,
      totalTokens,
      ...more,
    });
  }

  async function answer(cacheCreation: unknown = oneHour, parent: string | null = null) {
    sdk.queries[0].emit({
      type: "assistant",
      parent_tool_use_id: parent,
      message: { content: [], usage: { cache_creation: cacheCreation } },
    });
    await settle();
  }

  async function endTurn(subtype = "success") {
    sdk.queries[0].emit({ type: "result", subtype });
    await settle();
  }

  async function idleChat(prefs: Partial<PreferencesState> = {}, tokens = 250_000) {
    const manager = makeManager(prefs);
    manager.subscribe("i0", (event) => events.push(event));
    await manager.sendMessage("i0", "hello");
    setContext(tokens);
    await answer();
    await endTurn();
    return manager;
  }

  const turns = () => sdk.queries[0].turns;

  it("compacts a long conversation before its one-hour cache expires", async () => {
    await idleChat();
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS - 1);
    expect(turns()).toEqual(["hello"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(turns()).toEqual(["hello", "/compact"]);
    expect(events.at(-1)).toMatchObject({ type: "status", data: { state: "working" } });

    setContext(40_000);
    sdk.queries[0].emit({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "manual", pre_tokens: 250_000 },
    });
    await endTurn();
    expect(events.find((event) => event.type === "compaction")?.data).toEqual({ trigger: "idle", preTokens: 250_000 });
    expect(events.filter((event) => event.type === "user_message")).toHaveLength(1);
    expect(events.findLast((event) => event.type === "status")?.data).toEqual({ state: "idle" });

    // Once per pause.
    await vi.advanceTimersByTimeAsync(3 * IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toHaveLength(2);
  });

  it.each([
    ["the preference is off", { idleCompactionEnabled: false }, 250_000],
    ["the conversation is below the threshold", {}, 199_999],
    ["the threshold of the preference is not reached", { idleCompactionTokens: 300_000 }, 250_000],
  ])("does nothing when %s", async (_reason, prefs, tokens) => {
    await idleChat(prefs, tokens);
    await vi.advanceTimersByTimeAsync(2 * IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello"]);
  });

  it("does nothing when the user turned automatic compaction off", async () => {
    await idleChat();
    setContext(250_000, { isAutoCompactEnabled: false });
    await vi.advanceTimersByTimeAsync(2 * IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello"]);
  });

  it("leaves a conversation in the five-minute cache alone, whatever a subagent wrote", async () => {
    const manager = makeManager();
    await manager.sendMessage("i0", "hello");
    setContext(250_000);
    await answer(fiveMinutes);
    await answer(oneHour, "toolu_agent");
    await endTurn();
    await vi.advanceTimersByTimeAsync(2 * IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello"]);
  });

  it("counts from the last answer, and not while a turn runs", async () => {
    const manager = await idleChat();
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS / 2);
    await manager.sendMessage("i0", "more");
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello", "more"]);
    await answer();
    await endTurn();
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello", "more", "/compact"]);
  });

  it("does nothing once the cache has expired while the computer slept", async () => {
    await idleChat();
    vi.setSystemTime(Date.now() + IDLE_COMPACTION_DEADLINE_MS);
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello"]);
  });

  it("does nothing after a change of the model, which has no cache yet", async () => {
    const manager = await idleChat();
    manager.setModel("i0", "haiku");
    await vi.advanceTimersByTimeAsync(2 * IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello"]);
  });

  it("does not repeat a compaction that freed little", async () => {
    const manager = await idleChat();
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS);
    setContext(210_000);
    sdk.queries[0].emit({ type: "system", subtype: "compact_boundary", compact_metadata: {} });
    await endTurn();

    await manager.sendMessage("i0", "more");
    setContext(220_000);
    await answer();
    await endTurn();
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS);
    expect(turns()).toEqual(["hello", "/compact", "more"]);
  });

  it("keeps a failure out of the chat", async () => {
    await idleChat();
    await vi.advanceTimersByTimeAsync(IDLE_COMPACTION_DELAY_MS);
    await endTurn("error_during_execution");
    expect(events.filter((event) => event.type === "error")).toEqual([]);
    expect(Common.logger.warn).toHaveBeenCalledWith(expect.stringContaining("idle compaction failed"));
  });
});

describe("subagent wiring", () => {
  it("passes the cluster-analyzer agent and lets Agent/Task through when enabled", async () => {
    const manager = makeManager({ subagentsEnabled: true });
    await manager.sendMessage("c1", "hello");
    const options = sdk.queries.at(-1)?.options;
    expect(Object.keys(options.agents)).toContain("cluster-analyzer");
    expect(options.disallowedTools).not.toContain("Task");
    expect(options.allowedTools).toContain("Agent");
    expect(options.tools).toContain("Agent");
  });

  it("omits the agent and keeps Task disallowed when disabled", async () => {
    const manager = makeManager({ subagentsEnabled: false });
    await manager.sendMessage("c2", "hello");
    const options = sdk.queries.at(-1)?.options;
    expect(options.agents).toBeUndefined();
    expect(options.disallowedTools).toContain("Task");
    expect(options.allowedTools).not.toContain("Agent");
    // The built-in tools are the listed ones only, as Claude Code can run others by itself in its auto mode.
    expect(options.tools).toEqual([
      "ToolSearch",
      "Skill",
      "ExitPlanMode",
      "ListMcpResourcesTool",
      "ReadMcpResourceTool",
    ]);
  });

  it("tags subagent tool calls and results with the parent Agent call id", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("c3", (event) => events.push(event));
    await manager.sendMessage("c3", "investigate");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "assistant",
      parent_tool_use_id: "agent-1",
      message: {
        content: [
          { type: "tool_use", id: "call-9", name: "mcp__freelens-kube__freelens_resources", input: { kind: "Pod" } },
        ],
      },
    });
    q?.emit({
      type: "user",
      parent_tool_use_id: "agent-1",
      message: { content: [{ type: "tool_result", tool_use_id: "call-9", content: "ok" }] },
    });
    await flush();

    const call = events.find((event) => event.type === "tool_call" && event.data.callId === "call-9");
    const result = events.find((event) => event.type === "tool_result" && event.data.callId === "call-9");
    expect(call?.type === "tool_call" && call.data.parentCallId).toBe("agent-1");
    expect(result?.type === "tool_result" && result.data.parentCallId).toBe("agent-1");
  });

  it("does not forward subagent prose as assistant messages", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("c4", (event) => events.push(event));
    await manager.sendMessage("c4", "investigate");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "assistant",
      parent_tool_use_id: "agent-1",
      message: { content: [{ type: "text", text: "subagent thoughts" }] },
    });
    await flush();
    expect(events.some((event) => event.type === "assistant_message")).toBe(false);
  });
});

describe("slash commands", () => {
  it("captures init slash_commands into session_meta", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("s1", (event) => events.push(event));
    await manager.sendMessage("s1", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "system",
      subtype: "init",
      session_id: "sess-1",
      model: "claude-x",
      mcp_servers: [],
      slash_commands: ["clear", "compact", "help"],
    });
    await flush();
    const meta = events.filter((event) => event.type === "session_meta").at(-1);
    expect(meta?.type === "session_meta" && meta.data.slashCommands).toEqual(["clear", "compact", "help"]);
  });

  it("emits and persists local_command_output for replay", async () => {
    const manager = makeManager();
    manager.subscribe("s2", () => {});
    await manager.sendMessage("s2", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({ type: "system", subtype: "local_command_output", content: "compacted 3 messages" });
    await flush();

    // A late subscriber replays the persisted transcript, proving the event is
    // on the persisted-events allowlist.
    const replay: SessionEvent[] = [];
    manager.subscribe("s2", (event) => replay.push(event));
    const output = replay.find((event) => event.type === "local_command_output");
    expect(output?.type === "local_command_output" && output.data.content).toBe("compacted 3 messages");
  });

  it("forgets the conversation that a remote client cleared", async () => {
    const writeSessionId = vi.fn();
    const manager = makeManager({}, undefined, { writeSessionId });
    const events: SessionEvent[] = [];
    manager.subscribe("s3", (event) => events.push(event));
    await manager.sendMessage("s3", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({ type: "system", subtype: "init", session_id: "old" });
    q?.emit({ type: "result", subtype: "success" });
    await flush();
    q?.emit({ type: "conversation_reset", new_conversation_id: "n", uuid: "u", session_id: "old" });
    await flush();
    expect(events.some((event) => event.type === "conversation_reset")).toBe(true);
    // A restart must not resume the conversation, also before the new one has an id.
    expect(writeSessionId).toHaveBeenLastCalledWith("s3", undefined);
    expect(await manager.retry("s3")).toBe("nothing_to_retry");
    const later: SessionEvent[] = [];
    manager.subscribe("s3", (event) => later.push(event));
    expect(later.some((event) => event.type === "user_message" || event.type === "context")).toBe(false);

    q?.emit({ type: "system", subtype: "init", session_id: "new" });
    await flush();
    expect(writeSessionId).toHaveBeenLastCalledWith("s3", "new");
  });
});

describe("kubectl preparation", () => {
  /** The handler the session's built-in MCP server registered for a tool. */
  function toolHandler(name: string): (args: unknown, extra: unknown) => Promise<unknown> {
    const server = sdk.queries.at(-1)?.options.mcpServers["freelens-kube"];
    return server.tools.find((entry: { name: string }) => entry.name === name).handler;
  }

  it("sends it as tool_progress for the call, replays it to a late subscriber, and stops it on interrupt", async () => {
    // The host never finishes preparing kubectl.
    vi.mocked(Main.Shell.getKubectlPath).mockImplementationOnce((_clusterId, options) => {
      (options as Main.Shell.KubectlDownloadOptions).onPhase?.("Verifying kubectl v1.37.0 ...");
      return new Promise<string>(() => {});
    });
    vi.mocked(Main.Shell.getEnvironment).mockImplementationOnce(() => new Promise(() => {}));
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("p1", (event) => events.push(event));
    await manager.sendMessage("p1", "which kubectl?");
    void toolHandler("freelens_kubectl")({ args: ["version"] }, { _meta: { "claudecode/toolUseId": "toolu_9" } });
    await flush();

    const preparing = { callId: "toolu_9", state: "preparing", phase: "Verifying kubectl v1.37.0 ..." };
    expect(events.filter((event) => event.type === "tool_progress").map((event) => event.data)).toEqual([preparing]);

    const reopened: SessionEvent[] = [];
    manager.subscribe("p1", (event) => reopened.push(event));
    expect(reopened.filter((event) => event.type === "tool_progress").map((event) => event.data)).toEqual([preparing]);

    await manager.interrupt("p1");
    expect(events.filter((event) => event.type === "tool_progress").at(-1)?.data).toEqual({
      callId: "toolu_9",
      state: "stopped",
    });

    // The stop is in the transcript; the preparation is not running any more.
    const replay: SessionEvent[] = [];
    manager.subscribe("p1", (event) => replay.push(event));
    expect(replay.filter((event) => event.type === "tool_progress").map((event) => event.data)).toEqual([
      { callId: "toolu_9", state: "stopped" },
    ]);
  });
});

describe("tool result outcome", () => {
  const RESOURCES = "mcp__freelens-kube__freelens_resources";
  const DELETE_POD = "mcp__freelens-kube__freelens_delete_pod";

  /** A started session on `clusterId`, its events, and helpers that feed the fake query. */
  async function startSession(clusterId: string) {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe(clusterId, (event) => events.push(event));
    await manager.sendMessage(clusterId, "go");
    const q = sdk.queries.at(-1);
    return {
      manager,
      events,
      call: (id: string, name: string, parentCallId: string | null = null) =>
        q?.emit({
          type: "assistant",
          parent_tool_use_id: parentCallId,
          message: { content: [{ type: "tool_use", id, name, input: {} }] },
        }),
      result: (id: string, isError?: boolean, parentCallId: string | null = null) =>
        q?.emit({
          type: "user",
          parent_tool_use_id: parentCallId,
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: id,
                content: "text",
                ...(isError === undefined ? {} : { is_error: isError }),
              },
            ],
          },
        }),
      canUseTool: (name: string, toolUseID: string, signal = new AbortController().signal) =>
        q?.options.canUseTool(name, {}, { signal, toolUseID }),
      emit: (message: unknown) => q?.emit(message),
      outcome: (id: string) => {
        const event = events.find((entry) => entry.type === "tool_result" && entry.data.callId === id);
        return event?.type === "tool_result" ? event.data.outcome : undefined;
      },
    };
  }

  it("is success for a result without is_error, and error for one with it", async () => {
    const session = await startSession("o1");
    session.call("ok", RESOURCES);
    session.result("ok");
    session.call("failed", RESOURCES);
    session.result("failed", true);
    await flush();
    expect(session.outcome("ok")).toBe("success");
    expect(session.outcome("failed")).toBe("error");
  });

  it("is denied for a call that canUseTool refused, Plan mode included", async () => {
    const session = await startSession("o2");
    session.manager.setPermissionMode("o2", "plan");
    session.call("read-only", DELETE_POD);
    await expect(session.canUseTool(DELETE_POD, "read-only")).resolves.toMatchObject({ behavior: "deny" });
    session.call("not-permitted", "Bash");
    await expect(session.canUseTool("Bash", "not-permitted")).resolves.toMatchObject({ behavior: "deny" });
    session.result("read-only", true);
    session.result("not-permitted", true);
    await flush();
    expect(session.outcome("read-only")).toBe("denied");
    expect(session.outcome("not-permitted")).toBe("denied");
  });

  it("accepts YOLO mode only while its preference is on, and leaves it once that is turned off", () => {
    const preferences = new PreferencesStore();
    const store: ChatSessionState = {
      read: () => undefined,
      writeSessionId: () => {},
      writePermissionMode: () => {},
      writeModel: () => {},
      writeEffort: () => {},
    };
    const manager = new SessionManager(
      () => undefined,
      mkdtempSync(join(tmpdir(), "yolo-")),
      store,
      preferences,
      extensionInfo,
    );
    const modes: string[] = [];
    manager.subscribe("y1", (event) => {
      if (event.type === "session_meta") modes.push(event.data.permissionMode);
    });
    expect(manager.setPermissionMode("y1", "yolo")).toBe(false);
    preferences.yoloModeEnabled = true;
    expect(manager.setPermissionMode("y1", "yolo")).toBe(true);
    expect(modes.at(-1)).toBe("yolo");
    preferences.yoloModeEnabled = false;
    expect(modes.at(-1)).toBe("manual");
  });

  it.each([
    ["a Secret without its values", "freelens_resources", { apiVersion: "v1", kind: "Secret", name: "db" }, false],
    ["the values of a Secret", "freelens_secret_values", { namespace: "d", name: "db", keys: ["a"] }, true],
    ["a Pod", "freelens_resources", { apiVersion: "v1", kind: "Pod", namespace: "d", name: "web" }, false],
    ["a Secret with kubectl", "freelens_kubectl", { args: ["get", "secret", "db", "-o", "yaml"] }, true],
    ["a deletion", "freelens_delete_pod", { namespace: "d", name: "web", mode: "evict" }, true],
    ["a patch", "freelens_patch_resource", { apiVersion: "v1", kind: "Pod", name: "web", patch: {} }, true],
  ])("asks in manual mode for %s: %s", async (what, tool, input, asks) => {
    const session = await startSession(`secret ${what}`);
    const { allowedTools, canUseTool } = sdk.queries.at(-1)?.options ?? {};
    // Claude Code runs an allowed tool by itself, so it would not ask about it.
    if (asks) expect(allowedTools).not.toContain(`mcp__freelens-kube__${tool}`);
    const decision = canUseTool(`mcp__freelens-kube__${tool}`, input, { signal: new AbortController().signal });
    await flush();
    const request = session.events.find((event) => event.type === "permission_request");
    expect(request !== undefined).toBe(asks);
    if (request?.type === "permission_request") session.manager.resolvePermission(request.data.requestId, "deny");
    await expect(decision).resolves.toMatchObject({ behavior: asks ? "deny" : "allow" });
  });

  it.each([
    ["acceptEdits", true],
    ["auto", true],
    ["plan", true],
    ["yolo", false],
  ] as const)("in the %s mode, asks for the values of a Secret: %s", async (mode, asks) => {
    const manager = makeManager({ yoloModeEnabled: true });
    const events: SessionEvent[] = [];
    manager.subscribe(`sv-${mode}`, (event) => events.push(event));
    await manager.sendMessage(`sv-${mode}`, "go");
    expect(manager.setPermissionMode(`sv-${mode}`, mode)).toBe(true);
    const { canUseTool } = sdk.queries.at(-1)?.options ?? {};
    const calls = [
      ["freelens_secret_values", { namespace: "d", name: "db", keys: ["a"] }],
      ["freelens_kubectl", { args: ["get", "secret", "db", "-o", "yaml"] }],
    ] as const;
    for (const [tool, input] of calls) {
      events.length = 0;
      const decision = canUseTool(`mcp__freelens-kube__${tool}`, input, { signal: new AbortController().signal });
      await flush();
      const request = events.find((event) => event.type === "permission_request");
      expect(request !== undefined).toBe(asks);
      if (request?.type === "permission_request") manager.resolvePermission(request.data.requestId, "allow");
      await expect(decision).resolves.toEqual({ behavior: "allow", updatedInput: input });
    }
  });

  it("does not let a change that prints a Secret run in Plan mode, and asks for it in Auto", async () => {
    const session = await startSession("sv-print");
    const { canUseTool } = sdk.queries.at(-1)?.options ?? {};
    const input = { args: ["label", "secret", "db", "a=b", "-o", "yaml"] };
    const run = () =>
      canUseTool("mcp__freelens-kube__freelens_kubectl", input, { signal: new AbortController().signal });
    session.manager.setPermissionMode("sv-print", "plan");
    await expect(run()).resolves.toMatchObject({ behavior: "deny" });
    session.manager.setPermissionMode("sv-print", "auto");
    void run();
    await flush();
    expect(session.events.some((event) => event.type === "permission_request")).toBe(true);
  });

  it("keeps the values of a Secret out of the events and of the saved transcript", async () => {
    const session = await startSession("sv-hidden");
    const q = sdk.queries.at(-1);
    const use = (id: string, name: string, input: unknown) =>
      q?.emit({
        type: "assistant",
        parent_tool_use_id: null,
        message: { content: [{ type: "tool_use", id, name: `mcp__freelens-kube__${name}`, input }] },
      });
    const answer = (id: string, content: string, is_error = false) =>
      q?.emit({
        type: "user",
        parent_tool_use_id: null,
        message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
      });
    use("t1", "freelens_secret_values", { namespace: "d", name: "db", keys: ["password"] });
    answer("t1", "password: hunter2");
    use("t2", "freelens_secret_values", { namespace: "d", name: "db", keys: ["nope"] });
    answer("t2", 'Tool error: Secret "db" has no key "nope".', true);
    use("t3", "freelens_create_resource", { manifest: { kind: "Secret", stringData: { password: "hunter2" } } });
    answer("t3", 'Created Secret "db".');
    use("t4", "freelens_kubectl", { args: ["get", "secret", "db", "-o", "yaml"] });
    answer("t4", "data:\n  password: hunter2");
    await flush();
    const summaries = session.events.flatMap((event) => (event.type === "tool_result" ? [event.data.summary] : []));
    expect(summaries).toEqual([
      HIDDEN_RESULT,
      'Tool error: Secret "db" has no key "nope".',
      'Created Secret "db".',
      HIDDEN_RESULT,
    ]);
    expect(JSON.stringify(session.events)).not.toContain("hunter2");
    await session.manager.disposeAll();
    const file = readFileSync(join(baseDir, "clusters", "sv-hidden", "transcript.json"), "utf8");
    expect(JSON.parse(file).secretsHidden).toBe(true);
    expect(file).not.toContain("hunter2");
  });

  it("runs a kubectl read, but not a kubectl change, in Plan mode", async () => {
    const session = await startSession("o11");
    session.manager.setPermissionMode("o11", "plan");
    const canUseTool = sdk.queries.at(-1)?.options.canUseTool;
    const run = (args: string[]) =>
      canUseTool("mcp__freelens-kube__freelens_kubectl", { args }, { signal: new AbortController().signal });
    await expect(run(["get", "pods"])).resolves.toEqual({ behavior: "allow", updatedInput: { args: ["get", "pods"] } });
    await expect(run(["delete", "pod", "web"])).resolves.toMatchObject({ behavior: "deny" });
  });

  it("is denied for a call that Deny on its approval card refused, also inside a subagent", async () => {
    const session = await startSession("o3");
    session.call("agent-1", "Agent");
    session.call("nested", DELETE_POD, "agent-1");
    const decision = session.canUseTool(DELETE_POD, "nested");
    await flush();
    const request = session.events.find((event) => event.type === "permission_request");
    expect(request?.type).toBe("permission_request");
    session.manager.resolvePermission(request?.type === "permission_request" ? request.data.requestId : "", "deny");
    await expect(decision).resolves.toMatchObject({ behavior: "deny" });
    session.result("nested", true, "agent-1");
    session.result("agent-1");
    await flush();
    expect(session.outcome("nested")).toBe("denied");
    expect(session.outcome("agent-1")).toBe("success");
  });

  it("is denied for a call that Claude Code denied without asking canUseTool", async () => {
    const session = await startSession("o4");
    session.call("ruled-out", RESOURCES);
    session.emit({
      type: "system",
      subtype: "permission_denied",
      tool_name: RESOURCES,
      tool_use_id: "ruled-out",
      message: "denied by rule",
    });
    session.result("ruled-out", true);
    await flush();
    expect(session.outcome("ruled-out")).toBe("denied");
  });

  it("is interrupted for a call open when the turn was stopped, with or without is_error", async () => {
    const session = await startSession("o5");
    session.call("done", RESOURCES);
    session.result("done");
    session.call("running", RESOURCES);
    session.call("killed", "mcp__freelens-kube__freelens_kubectl");
    await flush();
    await session.manager.interrupt("o5");
    session.result("running", true);
    session.result("killed");
    // A call of the next turn is not affected by the earlier stop.
    session.call("later", RESOURCES);
    session.result("later", true);
    await flush();
    expect(session.outcome("done")).toBe("success");
    expect(session.outcome("running")).toBe("interrupted");
    expect(session.outcome("killed")).toBe("interrupted");
    expect(session.outcome("later")).toBe("error");
  });

  it("is interrupted, not denied, for a call whose approval the stop denied", async () => {
    const session = await startSession("o6");
    session.call("pending", DELETE_POD);
    const controller = new AbortController();
    const decision = session.canUseTool(DELETE_POD, "pending", controller.signal);
    await flush();
    await session.manager.interrupt("o6");
    await expect(decision).resolves.toMatchObject({ behavior: "deny" });
    session.result("pending", true);
    await flush();
    expect(session.outcome("pending")).toBe("interrupted");
    // Its approval card shows it stopped too, not denied.
    const resolved = session.events.find((event) => event.type === "permission_resolved");
    expect(resolved?.type === "permission_resolved" && resolved.data.stopped).toBe(true);
  });

  it("is not denied for a call whose approval the abort signal ended", async () => {
    const session = await startSession("o7");
    session.call("aborted", DELETE_POD);
    const controller = new AbortController();
    const decision = session.canUseTool(DELETE_POD, "aborted", controller.signal);
    await flush();
    controller.abort();
    await expect(decision).resolves.toMatchObject({ behavior: "deny" });
    session.result("aborted", true);
    await flush();
    // Nobody decided against the call; its result goes by its flag.
    expect(session.outcome("aborted")).toBe("error");
  });

  it("ends a stopped turn with turn_stopped, persisted, instead of a retryable error", async () => {
    const session = await startSession("o9");
    session.call("watching", "mcp__freelens-kube__freelens_kubectl");
    await flush();
    await session.manager.interrupt("o9");
    session.result("watching", true);
    session.emit({ type: "result", subtype: "error_during_execution" });
    await flush();
    const types = (events: SessionEvent[]) => events.map((event) => event.type);
    expect(types(session.events)).toContain("turn_stopped");
    expect(types(session.events)).not.toContain("error");
    const replay: SessionEvent[] = [];
    session.manager.subscribe("o9", (event) => replay.push(event));
    expect(types(replay)).toContain("turn_stopped");
  });

  it("ends a turn that a remote client stopped the same way", async () => {
    const session = await startSession("o11");
    for (const terminal_reason of ["aborted_streaming", "aborted_tools"]) {
      session.emit({ type: "result", subtype: "error_during_execution", terminal_reason });
    }
    session.emit({ type: "result", subtype: "error_during_execution", terminal_reason: "model_error" });
    await flush();
    const ends = session.events.filter((event) => event.type === "turn_stopped" || event.type === "error");
    expect(ends.map((event) => event.type)).toEqual(["turn_stopped", "turn_stopped", "error"]);
  });

  it("is interrupted for a call that Claude Code cancels, as a stop of a remote client does", async () => {
    const session = await startSession("o12");
    session.call("running", RESOURCES);
    await flush();
    const server = sdk.queries.at(-1)?.options.mcpServers["freelens-kube"];
    const controller = new AbortController();
    const extra = { signal: controller.signal, _meta: { "claudecode/toolUseId": "running" } };
    void server.tools.find((tool: { name: string }) => tool.name === "freelens_app_info").handler({}, extra);
    controller.abort();
    session.result("running", true);
    await flush();
    expect(session.outcome("running")).toBe("interrupted");
  });

  it("keeps the retryable error for a turn that fails without a stop, also after a stopped one", async () => {
    const session = await startSession("o10");
    await session.manager.interrupt("o10");
    session.emit({ type: "result", subtype: "error_during_execution" });
    await session.manager.sendMessage("o10", "again");
    session.emit({ type: "result", subtype: "error_during_execution" });
    await flush();
    const ends = session.events.filter((event) => event.type === "turn_stopped" || event.type === "error");
    expect(ends.map((event) => event.type)).toEqual(["turn_stopped", "error"]);
    expect(ends[1]?.type === "error" && ends[1].data.canRetry).toBe(true);
  });

  it("persists the outcome with the result, so it replays after a remount", async () => {
    const session = await startSession("o8");
    session.call("failed", RESOURCES);
    session.result("failed", true);
    await flush();
    const replay: SessionEvent[] = [];
    session.manager.subscribe("o8", (event) => replay.push(event));
    const result = replay.find((event) => event.type === "tool_result" && event.data.callId === "failed");
    expect(result?.type === "tool_result" && result.data.outcome).toBe("error");
  });
});

describe("reasoning fold", () => {
  it("emits assistant_thinking on a thinking_delta stream event", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("t1", (event) => events.push(event));
    await manager.sendMessage("t1", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "let me think" } },
    });
    await flush();
    const thinking = events.find((event) => event.type === "assistant_thinking");
    expect(thinking?.type === "assistant_thinking" && thinking.data.delta).toBe("let me think");
  });

  it("attaches accumulated reasoning to the next assistant message and resets after it", async () => {
    const manager = makeManager();
    const events: SessionEvent[] = [];
    manager.subscribe("t3", (event) => events.push(event));
    await manager.sendMessage("t3", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "step 1 " } },
    });
    q?.emit({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "step 2" } },
    });
    q?.emit({ type: "assistant", message: { content: [{ type: "text", text: "the answer" }] } });
    await flush();

    const message = events.find((event) => event.type === "assistant_message");
    expect(message?.type === "assistant_message" && message.data.text).toBe("the answer");
    expect(message?.type === "assistant_message" && message.data.reasoning).toBe("step 1 step 2");

    // A later text block in the same turn carries no leftover reasoning.
    q?.emit({ type: "assistant", message: { content: [{ type: "text", text: "second" }] } });
    await flush();
    const second = events.filter((event) => event.type === "assistant_message").at(-1);
    expect(second?.type === "assistant_message" && second.data.reasoning).toBeUndefined();
  });

  it("persists reasoning with the assistant message so it replays after a remount", async () => {
    const manager = makeManager();
    manager.subscribe("t5", () => {});
    await manager.sendMessage("t5", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "durable" } },
    });
    q?.emit({ type: "assistant", message: { content: [{ type: "text", text: "answer" }] } });
    await flush();

    const replay: SessionEvent[] = [];
    manager.subscribe("t5", (event) => replay.push(event));
    const message = replay.find((event) => event.type === "assistant_message");
    expect(message?.type === "assistant_message" && message.data.reasoning).toBe("durable");
  });

  it("does not persist assistant_thinking for replay", async () => {
    const manager = makeManager();
    manager.subscribe("t2", () => {});
    await manager.sendMessage("t2", "hello");
    const q = sdk.queries.at(-1);
    q?.emit({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "ephemeral" } },
    });
    await flush();

    // A late subscriber replays the persisted transcript; live-only thinking
    // must not appear there.
    const replay: SessionEvent[] = [];
    manager.subscribe("t2", (event) => replay.push(event));
    expect(replay.some((event) => event.type === "assistant_thinking")).toBe(false);
  });
});
