/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeServer, isAuthorized } from "./server";
import type { IncomingMessage } from "node:http";

import type { StatusResponse } from "../../common/protocol";
import type { SessionManager } from "../claude/session-manager";

const TOKEN = "test-token";

const status: StatusResponse = {
  ready: true,
  claudeCode: { found: true, path: "/usr/bin/claude", version: "1.0.0" },
};

const resolvePermission = vi.fn((requestId: string) => {
  if (requestId === "known") return "ok" as const;
  if (requestId === "done") return "already_resolved" as const;
  return "not_found" as const;
});

const retry = vi.fn(async (clusterId: string) =>
  clusterId === "busy" ? ("nothing_to_retry" as const) : ("accepted" as const),
);

const getClusterUsage = vi.fn(async (_clusterId: string) => ({
  account: { authMethod: "Claude AI", email: "user@example.com", plan: "Claude Team" },
  rateLimitsAvailable: true,
  windows: [{ label: "Session (5hr)", utilization: 10, resetsAt: null }],
  contributing: null,
}));

const getClusterModels = vi.fn(async (_clusterId: string) => ({
  models: [{ value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5" }],
}));

const sessionManager = {
  subscribe: vi.fn(() => () => {}),
  sendMessage: vi.fn(async () => {}),
  interrupt: vi.fn(async () => {}),
  dispose: vi.fn(async () => {}),
  disposeAll: vi.fn(async () => {}),
  setPermissionMode: vi.fn(() => true),
  setModel: vi.fn(() => {}),
  setEffort: vi.fn(() => {}),
  setRemoteControl: vi.fn(async () => ({})),
  setNamespaceView: vi.fn(),
  retry,
  getClusterUsage,
  getClusterModels,
  resolvePermission,
} as unknown as SessionManager;

let server: BridgeServer;
let baseUrl: string;

beforeAll(async () => {
  server = new BridgeServer({
    token: TOKEN,
    sessionManager,
    getStatus: async () => status,
  });
  const port = await server.start();
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await server.stop();
});

/** A GET through node:http, which sends the Host header it is given (fetch does not). */
function rawGet(path: string, headers: Record<string, string>): Promise<{ status: number }> {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on("error", reject);
    req.end();
  });
}

describe("isAuthorized", () => {
  const request = (authorization?: string) => ({ headers: { authorization } }) as IncomingMessage;

  it("accepts the expected bearer token", () => {
    expect(isAuthorized(request(`Bearer ${TOKEN}`), TOKEN)).toBe(true);
  });

  it("rejects a missing header", () => {
    expect(isAuthorized(request(), TOKEN)).toBe(false);
  });

  it("rejects a token of another length", () => {
    expect(isAuthorized(request(`Bearer ${TOKEN}x`), TOKEN)).toBe(false);
    expect(isAuthorized(request("Bearer "), TOKEN)).toBe(false);
  });

  it("rejects a wrong token of the same length", () => {
    expect(isAuthorized(request(`Bearer ${"x".repeat(TOKEN.length)}`), TOKEN)).toBe(false);
  });

  it("rejects the token without the Bearer scheme", () => {
    expect(isAuthorized(request(TOKEN), TOKEN)).toBe(false);
  });

  it("rejects everything while the expected token is empty", () => {
    expect(isAuthorized(request("Bearer "), "")).toBe(false);
  });
});

describe("bridge auth", () => {
  it("rejects requests without a token", async () => {
    const response = await fetch(`${baseUrl}/status`);
    expect(response.status).toBe(401);
  });

  it("rejects requests with the wrong token", async () => {
    const response = await fetch(`${baseUrl}/status`, {
      headers: { Authorization: "Bearer nope" },
    });
    expect(response.status).toBe(401);
  });

  it("accepts requests with the correct token", async () => {
    const response = await fetch(`${baseUrl}/status`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(status);
  });

  it("returns 404 for unknown routes", async () => {
    const response = await fetch(`${baseUrl}/nope`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(404);
  });

  it("rejects a request under another Host, even with the token", async () => {
    const response = await rawGet("/status", { Host: "attacker.example:80", Authorization: `Bearer ${TOKEN}` });
    expect(response.status).toBe(403);
  });
});

describe("bridge CORS", () => {
  const CLUSTER_FRAME = "https://0123abcd.renderer.freelens.app:9443";

  it("answers the preflight of a cluster frame without a token", async () => {
    const response = await fetch(`${baseUrl}/status`, {
      method: "OPTIONS",
      headers: { Origin: CLUSTER_FRAME },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(CLUSTER_FRAME);
    expect(response.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("allows a cluster frame's request with the token", async () => {
    const response = await fetch(`${baseUrl}/status`, {
      headers: { Origin: CLUSTER_FRAME, Authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(CLUSTER_FRAME);
  });

  it.each([
    "https://evil.example",
    "https://renderer.freelens.app:9443",
    "http://0123abcd.renderer.freelens.app:9443",
    "https://0123abcd.renderer.freelens.app.evil.example",
    "null",
  ])("refuses the preflight of %s with no CORS header", async (origin) => {
    const response = await fetch(`${baseUrl}/status`, { method: "OPTIONS", headers: { Origin: origin } });
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses a foreign origin's request even with the token", async () => {
    const response = await fetch(`${baseUrl}/status`, {
      headers: { Origin: "https://evil.example", Authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses a preflight without an Origin", async () => {
    const response = await fetch(`${baseUrl}/status`, { method: "OPTIONS" });
    expect(response.status).toBe(403);
  });
});

const authedPost = (path: string, body: unknown) =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("permission routes", () => {
  it("resolves a known permission request", async () => {
    const response = await authedPost("/permissions/known", { behavior: "allow" });
    expect(response.status).toBe(200);
    expect(resolvePermission).toHaveBeenCalledWith("known", "allow");
  });

  it("returns 404 for an unknown permission request", async () => {
    const response = await authedPost("/permissions/missing", { behavior: "deny" });
    expect(response.status).toBe(404);
  });

  it("returns 409 for an already-resolved permission request", async () => {
    const response = await authedPost("/permissions/done", { behavior: "allow" });
    expect(response.status).toBe(409);
  });

  it("rejects an invalid behavior", async () => {
    const response = await authedPost("/permissions/known", { behavior: "maybe" });
    expect(response.status).toBe(400);
  });

  it("accepts a valid permission mode", async () => {
    const response = await authedPost("/clusters/c1/permission-mode", { mode: "auto" });
    expect(response.status).toBe(200);
    expect(sessionManager.setPermissionMode).toHaveBeenCalledWith("c1", "auto");
  });

  it("refuses a permission mode that the session manager does not accept", async () => {
    vi.mocked(sessionManager.setPermissionMode).mockReturnValueOnce(false);
    const response = await authedPost("/clusters/c1/permission-mode", { mode: "yolo" });
    expect(response.status).toBe(403);
  });

  it("rejects an invalid permission mode", async () => {
    const response = await authedPost("/clusters/c1/permission-mode", { mode: "bogus" });
    expect(response.status).toBe(400);
  });
});

describe("model route", () => {
  it("accepts a known model alias", async () => {
    const response = await authedPost("/clusters/c1/model", { model: "haiku" });
    expect(response.status).toBe(200);
    expect(sessionManager.setModel).toHaveBeenCalledWith("c1", "haiku");
  });

  it("accepts null to restore the default", async () => {
    const response = await authedPost("/clusters/c1/model", { model: null });
    expect(response.status).toBe(200);
    expect(sessionManager.setModel).toHaveBeenCalledWith("c1", undefined);
  });

  it("accepts a model string outside the static alias list (e.g. a pinned version from the live catalog)", async () => {
    const response = await authedPost("/clusters/c1/model", { model: "claude-opus-4-8" });
    expect(response.status).toBe(200);
    expect(sessionManager.setModel).toHaveBeenCalledWith("c1", "claude-opus-4-8");
  });

  it("rejects an empty or blank string", async () => {
    const response = await authedPost("/clusters/c1/model", { model: "   " });
    expect(response.status).toBe(400);
  });

  it("rejects a non-string, non-null value", async () => {
    const response = await authedPost("/clusters/c1/model", { model: 42 });
    expect(response.status).toBe(400);
  });
});

describe("effort route", () => {
  it("accepts a known effort level", async () => {
    const response = await authedPost("/clusters/c1/effort", { effort: "xhigh" });
    expect(response.status).toBe(200);
    expect(sessionManager.setEffort).toHaveBeenCalledWith("c1", "xhigh");
  });

  it("accepts null to restore the default", async () => {
    const response = await authedPost("/clusters/c1/effort", { effort: null });
    expect(response.status).toBe(200);
    expect(sessionManager.setEffort).toHaveBeenCalledWith("c1", undefined);
  });

  it("rejects an unknown level", async () => {
    const response = await authedPost("/clusters/c1/effort", { effort: "extreme" });
    expect(response.status).toBe(400);
  });
});

describe("remote control route", () => {
  it("takes a boolean only", async () => {
    expect((await authedPost("/clusters/c1/remote-control", { enabled: true })).status).toBe(200);
    expect(sessionManager.setRemoteControl).toHaveBeenCalledExactlyOnceWith("c1", true);
    expect((await authedPost("/clusters/c1/remote-control", { enabled: "yes" })).status).toBe(400);
  });
});

describe("namespaces route", () => {
  it("takes lists of names only", async () => {
    const view = { listed: ["a", "b"], selected: ["a"] };
    expect((await authedPost("/clusters/c1/namespaces", view)).status).toBe(200);
    expect(sessionManager.setNamespaceView).toHaveBeenCalledExactlyOnceWith("c1", view);
    expect((await authedPost("/clusters/c1/namespaces", { listed: ["a"], selected: [1] })).status).toBe(400);
    expect((await authedPost("/clusters/c1/namespaces", { listed: ["a"] })).status).toBe(400);
  });
});

describe("models route", () => {
  it("returns the live model catalog", async () => {
    const response = await fetch(`${baseUrl}/clusters/c1/models`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.models).toEqual([{ value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5" }]);
    expect(getClusterModels).toHaveBeenCalledWith("c1");
  });
});

describe("retry route", () => {
  it("returns 202 when a turn is queued", async () => {
    const response = await authedPost("/clusters/c1/retry", {});
    expect(response.status).toBe(202);
    expect(retry).toHaveBeenCalledWith("c1");
  });

  it("returns 409 when there is nothing to retry", async () => {
    const response = await authedPost("/clusters/busy/retry", {});
    expect(response.status).toBe(409);
  });
});

describe("usage route", () => {
  it("returns the cluster usage data", async () => {
    const response = await fetch(`${baseUrl}/clusters/c1/usage`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.account.email).toBe("user@example.com");
    expect(body.windows).toEqual([{ label: "Session (5hr)", utilization: 10, resetsAt: null }]);
    expect(getClusterUsage).toHaveBeenCalledWith("c1");
  });
});

describe("stop", () => {
  it("returns while an event stream is open", async () => {
    const bridge = new BridgeServer({ token: TOKEN, sessionManager, getStatus: async () => status });
    const port = await bridge.start();

    // The stream stays open until the client goes away, as a chat page's does.
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/clusters/c1/events",
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      req.on("response", resolve);
      req.on("error", reject);
      req.end();
    });
    expect(response.statusCode).toBe(200);
    const ended = new Promise<void>((resolve) => response.on("close", () => resolve()));

    await bridge.stop();
    await ended;
  });
});
