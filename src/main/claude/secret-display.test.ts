/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { toYaml } from "@freelensapp/agent-tools";
import { describe, expect, it } from "vitest";
import { sessionEvent } from "../../common/protocol";
import { approvalView, HIDDEN_RESULT, maskTranscript } from "./secret-display";

const base64 = (text: string) => Buffer.from(text).toString("base64");

const live = {
  apiVersion: "v1",
  kind: "Secret",
  metadata: { name: "db", namespace: "d" },
  data: { user: base64("admin"), password: base64("hunter2") },
};

describe("approvalView", () => {
  it("shows which values of a Secret an update changes, and no value", () => {
    const manifest = { ...live, data: { user: base64("admin"), password: base64("hunter3"), extra: base64("x") } };
    const view = approvalView("freelens_update_resource", { manifest }, toYaml(live));
    expect(view.actionTitle).toBe("UPDATE SECRET");
    expect(view.hidesSecret).toBe(true);
    expect(view.diff).toContain('-  password: "********"\n');
    expect(view.diff).toContain('+  password: "******** (changed)"\n');
    expect(view.diff).toContain('+  extra: "******** (new)"\n');
    expect(view.diff).toMatch(/^ {3}user: "\*{8}"$/m);
    for (const value of ["admin", "hunter2", "hunter3", "x"]) {
      expect(JSON.stringify(view)).not.toContain(base64(value));
    }
  });

  it("compares the text of stringData, and keeps the null that removes a key in a patch", () => {
    const patch = { stringData: { user: "admin", password: "hunter3" }, data: { old: null } };
    const input = { apiVersion: "v1", kind: "Secret", namespace: "d", name: "db", patch };
    const view = approvalView("freelens_patch_resource", input, toYaml(live));
    expect((view.input as typeof input).patch).toEqual({
      stringData: { user: "********", password: "******** (changed)" },
      data: { old: null },
    });
    expect(input.patch.stringData.password).toBe("hunter3");
    expect(view.currentYaml).not.toContain(base64("hunter2"));
  });

  it("masks the current Secret that a deletion shows", () => {
    const input = { apiVersion: "v1", kind: "Secret", namespace: "d", name: "db" };
    const view = approvalView("freelens_delete_resource", input, toYaml(live));
    expect(view.currentYaml).toContain("password");
    expect(view.currentYaml).not.toContain(base64("hunter2"));
    expect(view.hidesSecret).toBe(true);
    // Not the YAML of an object: it may hold anything.
    expect(approvalView("freelens_delete_resource", input, "hunter2").currentYaml).toBeUndefined();
  });

  it("masks the command that creates a Secret", () => {
    const input = { args: ["create", "secret", "generic", "db", "--from-literal=password=hunter2"] };
    const view = approvalView("freelens_kubectl", input, undefined);
    expect(view.hidesSecret).toBe(true);
    expect(view.proposedYaml).toContain("--from-literal=password=");
    expect(JSON.stringify(view)).not.toContain("hunter2");
  });

  it("shows everything of another resource", () => {
    const manifest = { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "c" }, data: { a: "b" } };
    const view = approvalView("freelens_update_resource", { manifest }, "data:\n  a: c\n");
    expect(view.input).toEqual({ manifest });
    expect(view.diff).toContain("+  a: b");
    expect(view).not.toHaveProperty("hidesSecret");
  });
});

describe("maskTranscript", () => {
  it("removes the values of Secrets from a transcript of an older version", () => {
    const secret = { apiVersion: "v1", kind: "Secret", namespace: "d", name: "db" };
    const patch = { ...secret, patch: { stringData: { password: "hunter2" } } };
    const events = [
      sessionEvent("tool_call", { toolName: "freelens_resources", input: secret, callId: "1" }),
      sessionEvent("tool_call", { toolName: "freelens_resources", input: { kind: "Pod", name: "p" }, callId: "2" }),
      sessionEvent("tool_result", { toolName: "freelens_resources", summary: "password: hunter2", callId: "1" }),
      sessionEvent("tool_result", { toolName: "freelens_resources", summary: "kind: Pod", callId: "2" }),
      sessionEvent("tool_call", { toolName: "freelens_patch_resource", input: patch, callId: "3" }),
      sessionEvent("permission_request", {
        requestId: "r",
        toolName: "freelens_patch_resource",
        actionTitle: "PATCH SECRET",
        input: patch,
        proposedYaml: "stringData:\n  password: hunter2\n",
        currentYaml: toYaml(live),
      }),
      // The first version saved no ids.
      sessionEvent("tool_call", { toolName: "freelens_resources", input: secret }),
      sessionEvent("tool_result", { toolName: "freelens_resources", summary: "password: hunter2" }),
      sessionEvent("assistant_message", { text: "Done." }),
    ];
    const masked = maskTranscript(events);
    expect(JSON.stringify(masked)).not.toContain("hunter2");
    expect(JSON.stringify(masked)).not.toContain(base64("hunter2"));
    expect(masked.map((event) => event.type)).toEqual(events.map((event) => event.type));
    expect(masked[2].data).toMatchObject({ summary: HIDDEN_RESULT, callId: "1" });
    expect(masked[3]).toEqual(events[3]);
    expect(masked[5].data).toMatchObject({ requestId: "r", actionTitle: "PATCH SECRET", hidesSecret: true });
  });

  it("keeps a denial, which tells what happened", () => {
    const input = { args: ["get", "secret", "db", "-o", "yaml"] };
    const events = [
      sessionEvent("tool_call", { toolName: "freelens_kubectl", input, callId: "1" }),
      sessionEvent("tool_result", { toolName: "freelens_kubectl", summary: "denied", callId: "1", outcome: "denied" }),
    ];
    expect(maskTranscript(events)).toEqual(events);
  });
});
