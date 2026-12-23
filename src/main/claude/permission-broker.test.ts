/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { PermissionBroker } from "./permission-broker";

import type { SessionEvent } from "../../common/protocol";

/** Build a broker plus a recorder of the events it emits and a deterministic id sequence. */
function makeBroker(captureBackup: () => Promise<string | undefined> = async () => undefined) {
  const events: SessionEvent[] = [];
  let counter = 0;
  const broker = new PermissionBroker(
    (event) => events.push(event),
    captureBackup,
    () => `req-${++counter}`,
  );
  return { broker, events };
}

const patchInput = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  namespace: "default",
  name: "nginx",
  patch: { spec: { replicas: 3 } },
  subresource: "scale",
};

describe("PermissionBroker", () => {
  it("manual mode: allow resolves the request and reports the requestId", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideMutating("freelens_patch_resource", patchInput);
    // The request is emitted synchronously before the await settles.
    await Promise.resolve();
    const request = events.find((e) => e.type === "permission_request");
    expect(request).toBeDefined();
    const requestId = (request as Extract<SessionEvent, { type: "permission_request" }>).data.requestId;

    expect(broker.resolve(requestId, "allow")).toBe("ok");
    expect(await decision).toEqual({ behavior: "allow" });
    const resolved = events.find((e) => e.type === "permission_resolved");
    expect(resolved?.data).toEqual({ requestId, behavior: "allow", reason: undefined });
  });

  it("manual mode: deny returns the exact denial message", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideMutating("freelens_delete_pod", { namespace: "default", name: "web", mode: "evict" });
    await Promise.resolve();
    const requestId = (
      events.find((e) => e.type === "permission_request") as Extract<SessionEvent, { type: "permission_request" }>
    ).data.requestId;

    broker.resolve(requestId, "deny");
    expect(await decision).toEqual({ behavior: "deny", message: "The user denied the action." });
  });

  it("plan mode denies without emitting a request", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("plan");
    const decision = await broker.decideMutating("freelens_patch_resource", patchInput);
    expect(decision.behavior).toBe("deny");
    expect(events.some((e) => e.type === "permission_request")).toBe(false);
  });

  it("auto mode emits a request+resolved pair and auto-allows", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("auto");
    const decision = await broker.decideMutating("freelens_rollout_restart", {
      kind: "Deployment",
      namespace: "default",
      name: "nginx",
    });
    expect(decision).toEqual({ behavior: "allow" });
    expect(events.filter((e) => e.type === "permission_request")).toHaveLength(1);
    const resolved = events.find((e) => e.type === "permission_resolved") as Extract<
      SessionEvent,
      { type: "permission_resolved" }
    >;
    expect(resolved.data).toMatchObject({ behavior: "allow", automatic: true });
  });

  it("captures a backup and computes a diff only for updates", async () => {
    const { broker, events } = makeBroker(async () => "kind: Service\nspec: {}\n");
    void broker.decideMutating("freelens_update_resource", {
      manifest: { apiVersion: "v1", kind: "Service", metadata: { name: "web", namespace: "default" } },
    });
    await Promise.resolve();
    const request = events.find((e) => e.type === "permission_request") as Extract<
      SessionEvent,
      { type: "permission_request" }
    >;
    expect(request.data.currentYaml).toContain("kind: Service");
    expect(request.data.diff).toContain("proposed");
  });

  it("denies all pending requests when the session ends", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideMutating("freelens_delete_resource", {
      apiVersion: "v1",
      kind: "ConfigMap",
      namespace: "default",
      name: "cfg",
    });
    await Promise.resolve();
    broker.denyAllPending("the session ended");
    expect(await decision).toEqual({ behavior: "deny", message: "The user denied the action." });
    const resolved = events.find((e) => e.type === "permission_resolved") as Extract<
      SessionEvent,
      { type: "permission_resolved" }
    >;
    expect(resolved.data).toEqual({
      requestId: resolved.data.requestId,
      behavior: "deny",
      reason: "the session ended",
    });
  });

  it("denies all pending requests as stopped when the turn is interrupted", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideMutating("freelens_kubectl", { args: ["delete", "pod", "web"] });
    await Promise.resolve();
    broker.stopAllPending();
    expect(await decision).toEqual({ behavior: "deny", message: "The user denied the action." });
    const resolved = events.find((e) => e.type === "permission_resolved") as Extract<
      SessionEvent,
      { type: "permission_resolved" }
    >;
    expect(resolved.data).toMatchObject({ behavior: "deny", stopped: true });
    expect(resolved.data.reason).toBeUndefined();
  });

  it("rejects double resolution of the same request", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideMutating("freelens_delete_pod", { namespace: "default", name: "web", mode: "evict" });
    await Promise.resolve();
    const requestId = (
      events.find((e) => e.type === "permission_request") as Extract<SessionEvent, { type: "permission_request" }>
    ).data.requestId;

    expect(broker.resolve(requestId, "allow")).toBe("ok");
    await decision;
    expect(broker.resolve(requestId, "allow")).toBe("already_resolved");
    expect(broker.resolve("nope", "allow")).toBe("not_found");
  });

  it("setMode emits session_meta with the new mode", () => {
    const { broker, events } = makeBroker();
    broker.setMode("plan");
    const meta = events.find((e) => e.type === "session_meta") as Extract<SessionEvent, { type: "session_meta" }>;
    expect(meta.data.permissionMode).toBe("plan");
  });

  const podLogsInput = { namespace: "default", name: "web" };

  it("a gated read prompts in manual mode", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideReadWithConsent("freelens_pod_logs", podLogsInput);
    await Promise.resolve();
    const request = events.find((e) => e.type === "permission_request") as Extract<
      SessionEvent,
      { type: "permission_request" }
    >;
    expect(request).toBeDefined();
    broker.resolve(request.data.requestId, "allow");
    expect(await decision).toEqual({ behavior: "allow" });
  });

  it.each(["acceptEdits", "plan", "auto", "yolo"] as const)(
    "a gated read runs without a card in %s mode",
    async (mode) => {
      const { broker, events } = makeBroker();
      broker.setMode(mode);
      const decision = await broker.decideReadWithConsent("freelens_pod_logs", podLogsInput);
      expect(decision).toEqual({ behavior: "allow" });
      expect(events.some((e) => e.type === "permission_request")).toBe(false);
    },
  );

  it.each([
    ["acceptEdits", "freelens_rollout_restart", { kind: "Deployment", namespace: "default", name: "nginx" }],
    ["acceptEdits", "freelens_kubectl", { args: ["scale", "deployment/web", "--replicas=2"] }],
    ["acceptEdits", "mcp__github__create_issue", {}],
    ["auto", "freelens_delete_resource", { apiVersion: "v1", kind: "Pod", namespace: "default", name: "web" }],
  ] as const)("%s mode asks before %s", async (mode, tool, input) => {
    const { broker, events } = makeBroker();
    broker.setMode(mode);
    const decision = broker.decideMutating(tool, input);
    await Promise.resolve();
    await Promise.resolve();
    const request = events.find((e) => e.type === "permission_request") as Extract<
      SessionEvent,
      { type: "permission_request" }
    >;
    expect(request).toBeDefined();
    broker.resolve(request.data.requestId, "deny");
    expect((await decision).behavior).toBe("deny");
  });

  it.each([
    ["freelens_helm", ["uninstall", "web"], "RUN HELM"],
    ["freelens_kubectl", ["delete", "pod", "web"], "RUN KUBECTL"],
  ])("%s is denied in plan mode and prompts in manual mode", async (tool, args, title) => {
    const { broker, events } = makeBroker();
    broker.setMode("plan");
    expect((await broker.decideMutating(tool, { args })).behavior).toBe("deny");
    expect(events.some((e) => e.type === "permission_request")).toBe(false);

    broker.setMode("manual");
    const decision = broker.decideMutating(tool, { args });
    await Promise.resolve();
    const request = events.find((e) => e.type === "permission_request") as Extract<
      SessionEvent,
      { type: "permission_request" }
    >;
    expect(request.data.actionTitle).toBe(title);
    broker.resolve(request.data.requestId, "allow");
    expect(await decision).toEqual({ behavior: "allow" });
  });

  it.each([
    ["freelens_helm", ["upgrade", "web", "repo/chart"], true],
    ["freelens_helm", ["upgrade", "web", "./chart"], false],
    ["freelens_kubectl", ["scale", "deployment/web", "--replicas=2"], true],
    ["freelens_kubectl", ["apply", "-f", "web.yaml"], false],
  ])("auto mode runs %s %j unasked: %s", async (tool, args, unasked) => {
    const { broker, events } = makeBroker();
    broker.setMode("auto");
    const decision = broker.decideMutating(tool, { args });
    await Promise.resolve();
    const resolved = events.some((e) => e.type === "permission_resolved");
    expect(resolved).toBe(unasked);
    broker.resolve("req-1", "deny");
    expect((await decision).behavior).toBe(unasked ? "allow" : "deny");
  });

  const mcpTool = "mcp__github__search_issues";
  const mcpInput = { query: "is:open" };

  it("external mcp tools prompt in manual mode with a USE MCP TOOL title", async () => {
    const { broker, events } = makeBroker();
    const decision = broker.decideMutating(mcpTool, mcpInput);
    await Promise.resolve();
    const request = events.find((e) => e.type === "permission_request") as Extract<
      SessionEvent,
      { type: "permission_request" }
    >;
    expect(request).toBeDefined();
    expect(request.data.actionTitle).toContain("USE MCP TOOL");
    expect(request.data.actionTitle).toContain("github / search_issues");
    broker.resolve(request.data.requestId, "allow");
    expect(await decision).toEqual({ behavior: "allow" });
  });

  it("acceptEdits mode patches a resource without waiting, and records it", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("acceptEdits");
    expect(await broker.decideMutating("freelens_patch_resource", patchInput)).toEqual({ behavior: "allow" });
    expect(events.at(-1)?.data).toMatchObject({ behavior: "allow", automatic: true });
  });

  it("asks for the approval of a plan, whatever the mode", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("yolo");
    const decision = broker.decidePlan();
    await Promise.resolve();
    const request = events.at(-1) as Extract<SessionEvent, { type: "permission_request" }>;
    expect(request.data).toMatchObject({ toolName: "ExitPlanMode", actionTitle: "APPROVE PLAN" });
    broker.resolve(request.data.requestId, "deny");
    expect(await decision).toMatchObject({ behavior: "deny", message: expect.stringContaining("Plan mode") });
  });

  it("yolo mode runs a destructive call without waiting, and records it", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("yolo");
    const decision = await broker.decideMutating("freelens_kubectl", { args: ["delete", "pod", "web"] });
    expect(decision).toEqual({ behavior: "allow" });
    expect(events.filter((e) => e.type === "permission_request")).toHaveLength(1);
    const resolved = events.filter((e) => e.type === "permission_resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0].data).toMatchObject({ behavior: "allow", automatic: true });
  });

  it("external mcp tools are denied in plan mode", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("plan");
    const decision = await broker.decideMutating(mcpTool, mcpInput);
    expect(decision.behavior).toBe("deny");
    expect(events.some((e) => e.type === "permission_request")).toBe(false);
  });

  it("external mcp tools are auto-approved in auto mode", async () => {
    const { broker, events } = makeBroker();
    broker.setMode("auto");
    const decision = await broker.decideMutating(mcpTool, mcpInput);
    expect(decision).toEqual({ behavior: "allow" });
    expect(events.filter((e) => e.type === "permission_request")).toHaveLength(1);
  });
});
