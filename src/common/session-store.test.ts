/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { ChatSessionStore } from "./session-store";

describe("ChatSessionStore", () => {
  it("persists a session id and permission mode and round-trips through the model", () => {
    const store = new ChatSessionStore();
    store.writePermissionMode("c1", "plan");
    store.writeSessionId("c1", "sess-123");

    const entry = store.read("c1");
    expect(entry?.sessionId).toBe("sess-123");
    expect(entry?.permissionMode).toBe("plan");
    expect(entry?.updatedAt).toBeTypeOf("string");

    // toJSON -> fromStore restores the same state on the next launch.
    const restored = new ChatSessionStore();
    restored.fromStore(store.toJSON());
    expect(restored.read("c1")?.sessionId).toBe("sess-123");
    expect(restored.read("c1")?.permissionMode).toBe("plan");
  });

  it("gives a model that IPC can send", () => {
    const store = new ChatSessionStore();
    store.writePermissionMode("c1", "plan");
    store.writeSessionId("c1", "sess-123");

    // The host sends the model to every frame through IPC, which takes only
    // what the structured clone algorithm takes: no mobx proxy.
    expect(structuredClone(store.toJSON())).toEqual(store.toJSON());
  });

  it.each(["auto", "yolo"] as const)("never persists %s", (mode) => {
    const store = new ChatSessionStore();
    store.writePermissionMode("c1", "manual");
    store.writePermissionMode("c1", mode);
    // The write is ignored; the last persisted mode stands.
    expect(store.read("c1")?.permissionMode).toBe("manual");
  });

  it.each(["readOnly", "approve", "acceptAll", "acceptReads", "auto", "yolo", undefined])(
    "loads the unknown or unsafe mode %s as manual",
    (mode) => {
      const store = new ChatSessionStore();
      const entry = { sessionId: "sess-123", permissionMode: mode, updatedAt: "2026-01-01T00:00:00.000Z" };
      store.fromStore({ sessions: { c1: entry } } as unknown as Parameters<ChatSessionStore["fromStore"]>[0]);
      expect(store.read("c1")).toEqual({ ...entry, permissionMode: "manual" });
    },
  );

  it("loads the mode that Plan replaced as plan, not as one that asks", () => {
    const store = new ChatSessionStore();
    const entry = { permissionMode: "autoReadOnly", updatedAt: "2026-01-01T00:00:00.000Z" };
    store.fromStore({ sessions: { c1: entry } } as unknown as Parameters<ChatSessionStore["fromStore"]>[0]);
    expect(store.read("c1")?.permissionMode).toBe("plan");
  });

  it("clearing the session id keeps the persisted permission mode", () => {
    const store = new ChatSessionStore();
    store.writePermissionMode("c1", "plan");
    store.writeSessionId("c1", "sess-123");

    store.writeSessionId("c1", undefined);
    const entry = store.read("c1");
    expect(entry?.sessionId).toBeUndefined();
    expect(entry?.permissionMode).toBe("plan");
  });

  it("clearing an unknown cluster does not create an entry", () => {
    const store = new ChatSessionStore();
    store.writeSessionId("ghost", undefined);
    expect(store.read("ghost")).toBeUndefined();
    expect(store.toJSON().sessions).toEqual({});
  });

  it("defaults the permission mode to manual when only a session id is written", () => {
    const store = new ChatSessionStore();
    store.writeSessionId("c1", "sess-123");
    expect(store.read("c1")?.permissionMode).toBe("manual");
  });

  it("persists and clears the per-cluster model", () => {
    const store = new ChatSessionStore();
    store.writeModel("c1", "haiku");
    expect(store.read("c1")?.model).toBe("haiku");
    // A model write on a fresh cluster defaults the permission mode.
    expect(store.read("c1")?.permissionMode).toBe("manual");

    store.writeModel("c1", undefined);
    expect(store.read("c1")?.model).toBeUndefined();
  });

  it("clearing the model on an unknown cluster does not create an entry", () => {
    const store = new ChatSessionStore();
    store.writeModel("ghost", undefined);
    expect(store.read("ghost")).toBeUndefined();
  });

  it("persists and clears the per-cluster effort", () => {
    const store = new ChatSessionStore();
    store.writeEffort("c1", "xhigh");
    expect(store.read("c1")?.effort).toBe("xhigh");
    // An effort write on a fresh cluster defaults the permission mode.
    expect(store.read("c1")?.permissionMode).toBe("manual");

    store.writeEffort("c1", undefined);
    expect(store.read("c1")?.effort).toBeUndefined();
  });

  it("clearing the effort on an unknown cluster does not create an entry", () => {
    const store = new ChatSessionStore();
    store.writeEffort("ghost", undefined);
    expect(store.read("ghost")).toBeUndefined();
  });
});
