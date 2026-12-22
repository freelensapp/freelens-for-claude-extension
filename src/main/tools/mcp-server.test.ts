/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Main } from "@freelensapp/extensions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessRegistry } from "./cli-exec";
import { createKubeMcpServer, toolUseIdOf } from "./mcp-server";

import type { PreparationReports } from "./cli-exec";
import type { KubeClient } from "./kube-client";

describe("toolUseIdOf", () => {
  it("takes the tool_use id from the claudecode/toolUseId key of _meta", () => {
    expect(toolUseIdOf({ _meta: { "claudecode/toolUseId": "toolu_1" } })).toBe("toolu_1");
  });

  it("is undefined without a string id", () => {
    expect(toolUseIdOf(undefined)).toBeUndefined();
    expect(toolUseIdOf({})).toBeUndefined();
    expect(toolUseIdOf({ _meta: {} })).toBeUndefined();
    expect(toolUseIdOf({ _meta: { "claudecode/toolUseId": 1 } })).toBeUndefined();
    expect(toolUseIdOf({ _meta: { "claudecode/toolUseId": "" } })).toBeUndefined();
  });
});

/** Connect to the SDK's MCP server as Claude Code does, and collect what it sends. */
async function connect(server: ReturnType<typeof createKubeMcpServer>) {
  const sent: {
    id?: number;
    result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string; _meta?: unknown }[] };
  }[] = [];
  let deliver: ((message: unknown) => void) | undefined;
  const transport = {
    start: async () => {},
    close: async () => {},
    send: async (message: (typeof sent)[number]) => {
      sent.push(message);
    },
    set onmessage(handler: (message: unknown) => void) {
      deliver = handler;
    },
  };
  await server.instance.connect(transport as unknown as Parameters<typeof server.instance.connect>[0]);
  deliver?.({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  await vi.waitFor(() => expect(sent.some((message) => message.id === 1)).toBe(true));
  return { sent, deliver: (message: unknown) => deliver?.(message) };
}

describe("createKubeMcpServer", () => {
  afterEach(() => {
    vi.mocked(Main.Shell.getKubectlPath).mockReset();
    vi.mocked(Main.Shell.getEnvironment).mockReset();
  });

  it("has only the description of the app always loaded", async () => {
    const client = { clusterId: "c1", ensureConnected: () => {} } as unknown as KubeClient;
    const { sent, deliver } = await connect(
      createKubeMcpServer(client, () => ({ extension: { name: "test", version: "1" } })),
    );
    deliver({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await vi.waitFor(() => expect(sent.some((message) => message.id === 2)).toBe(true));
    const tools = sent.find((message) => message.id === 2)?.result?.tools ?? [];
    expect(tools.length).toBeGreaterThan(1);
    const loaded = tools.filter(
      (tool) => (tool._meta as Record<string, unknown> | undefined)?.["anthropic/alwaysLoad"],
    );
    expect(loaded.map((tool) => tool.name)).toEqual(["freelens_app_info"]);
  });

  it("reports a call that Claude Code cancels, and stops its kubectl from starting", async () => {
    vi.mocked(Main.Shell.getEnvironment).mockResolvedValue({});
    let ready = (_path: string) => {};
    vi.mocked(Main.Shell.getKubectlPath).mockReturnValue(
      new Promise((resolve) => {
        ready = resolve;
      }),
    );
    const cancelled: string[] = [];
    const client = { clusterId: "c1", ensureConnected: () => {} } as unknown as KubeClient;
    const registry = new ProcessRegistry();
    const add = vi.spyOn(registry, "add");
    const { deliver } = await connect(
      createKubeMcpServer(
        client,
        () => ({ extension: { name: "test", version: "1" } }),
        undefined,
        registry,
        undefined,
        (callId) => cancelled.push(callId),
      ),
    );
    const params = { name: "freelens_kubectl", arguments: { args: ["version"] } };
    deliver({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { ...params, _meta: { "claudecode/toolUseId": "toolu_2" } },
    });
    await vi.waitFor(() => expect(Main.Shell.getKubectlPath).toHaveBeenCalled());
    deliver({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } });
    await vi.waitFor(() => expect(cancelled).toEqual(["toolu_2"]));
    ready("/nowhere/kubectl");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(add).not.toHaveBeenCalled();
  });

  // The SDK's own MCP server, sent a request as Claude Code sends it: the
  // handler of a tool gets the request's `_meta` in `extra`.
  it("reports the preparation of a kubectl call under the tool_use id of the request's _meta", async () => {
    vi.mocked(Main.Shell.getKubectlPath).mockRejectedValue(new Error("not connected"));
    vi.mocked(Main.Shell.getEnvironment).mockRejectedValue(new Error("not connected"));
    const begun: string[] = [];
    const failed: string[] = [];
    const preparations: PreparationReports = {
      begin: (callId) => {
        begun.push(callId);
        return {
          phase: () => {},
          progress: () => {},
          problem: () => {},
          done: () => {},
          failed: (message) => failed.push(message),
        };
      },
    };
    const client = { clusterId: "c1", ensureConnected: () => {} } as unknown as KubeClient;
    const server = createKubeMcpServer(
      client,
      () => ({ extension: { name: "test", version: "1" } }),
      undefined,
      new ProcessRegistry(),
      preparations,
    );

    const { sent, deliver } = await connect(server);
    deliver({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "freelens_kubectl",
        arguments: { args: ["version"] },
        _meta: { "claudecode/toolUseId": "toolu_1" },
      },
    });
    await vi.waitFor(() => expect(sent.some((message) => message.id === 2)).toBe(true));

    expect(begun).toEqual(["toolu_1"]);
    expect(failed).toEqual(["not connected"]);
    // A failed call is flagged, so Claude Code reports its result with `is_error`.
    expect(sent.find((message) => message.id === 2)?.result).toEqual({
      content: [{ type: "text", text: "Tool error: not connected" }],
      isError: true,
    });
  });
});
