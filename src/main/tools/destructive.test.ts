/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { isDestructiveCall } from "./destructive";

const cli = (line: string) => {
  const [binary, ...args] = line.split(" ");
  return isDestructiveCall(`freelens_${binary}`, { args });
};

describe("isDestructiveCall", () => {
  it.each([
    "kubectl delete pod web",
    "kubectl drain n1",
    "kubectl replace -f web.yaml",
    "kubectl apply -f web.yaml --prune -l app=web",
    "kubectl apply -f web.yaml --force",
    "kubectl apply -f web.yaml --force=true",
    "kubectl create --raw /api/v1/namespaces -f x.json",
    "kubectl exec web -- rm -rf /data",
    "kubectl taint nodes n1 a=b:NoExecute",
    "kubectl my-plugin",
    "kubectl -n web scale deployment/web --replicas=0",
    "helm uninstall web",
    "helm delete web",
    "helm upgrade web ./chart --force-replace",
    "helm install web ./chart --post-renderer ./x",
  ])("asks about %s", (line) => {
    expect(cli(line)).toBe(true);
  });

  it.each([
    "kubectl get pods -A",
    "kubectl apply -f web.yaml",
    "kubectl scale deployment/web --replicas=3",
    "kubectl rollout restart deployment/web",
    "kubectl label pod web a=b",
    "helm list -A",
    "helm upgrade --install web ./chart",
    "helm rollback web 1",
  ])("does not ask about %s", (line) => {
    expect(cli(line)).toBe(false);
  });

  it("asks about a deletion by the dedicated tools, but not about an eviction or another change", () => {
    expect(isDestructiveCall("freelens_delete_resource", {})).toBe(true);
    expect(isDestructiveCall("freelens_delete_pod", { mode: "force_delete" })).toBe(true);
    expect(isDestructiveCall("freelens_delete_pod", { mode: "delete_with_finalizers" })).toBe(true);
    expect(isDestructiveCall("freelens_delete_pod", { mode: "evict" })).toBe(false);
    expect(isDestructiveCall("freelens_patch_resource", {})).toBe(false);
    expect(isDestructiveCall("freelens_rollout_restart", {})).toBe(false);
  });

  it("asks about a malformed kubectl call", () => {
    expect(isDestructiveCall("freelens_kubectl", {})).toBe(true);
    expect(isDestructiveCall("freelens_kubectl", { args: "delete" })).toBe(true);
  });
});
