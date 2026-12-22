/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { isReadOnlyCliCall } from "./cli-read-only";

const kubectl = (line: string) => isReadOnlyCliCall("freelens_kubectl", { args: line.split(" ") });
const helm = (line: string) => isReadOnlyCliCall("freelens_helm", { args: line.split(" ") });

describe("isReadOnlyCliCall", () => {
  it.each([
    "get pods -A",
    "get pods -n kube-system -o wide --show-labels",
    "get pods -nkube-system -oyaml",
    "get pod web -o=json",
    "get pods --output=jsonpath={.items[*].metadata.name}",
    "get pods -l app=web --sort-by .metadata.name",
    "describe node kind-control-plane",
    "logs web -c app --previous --tail=100",
    "top pods -A",
    "rollout status deployment/web --timeout=10s",
    "auth can-i --list",
    "version",
  ])("takes kubectl %s for a read", (line) => {
    expect(kubectl(line)).toBe(true);
  });

  it.each([
    // Commands that change the cluster, run code in it or act locally.
    "delete pod web",
    "apply -f web.yaml",
    "exec web -- ls",
    "cp web:/etc/passwd passwd",
    "port-forward web 8080",
    "debug node/n1",
    "rollout restart deployment/web",
    "rollout undo deployment/web",
    "auth reconcile -f rbac.yaml",
    "config view --raw",
    "cluster-info dump --output-directory=/tmp/x",
    "my-plugin",
    // Flags that make a read something else.
    "get --raw /api/v1/namespaces/default/services/web/proxy/",
    "get --raw=/healthz",
    "get -f https://example.com/x.yaml",
    "get --filename=/etc/passwd",
    "get -k /tmp/x",
    "get pods -o jsonpath-file=/etc/passwd",
    "get pods -ojsonpath-file=/etc/passwd",
    "get pods --output go-template-file=/etc/passwd",
    "get pods -o template --template=/etc/passwd",
    "get pods -o",
    "get pods --server=https://example.com",
    "get pods -s https://example.com",
    "get pods --token=x",
    "get pods --as=admin",
    "get pods -w",
    "logs web -f",
    // Not recognized: flags before the command, combined switches, `--`.
    "-n default get pods",
    "get pods -Aw",
    "get -- pods",
  ])("does not take kubectl %s for a read", (line) => {
    expect(kubectl(line)).toBe(false);
  });

  it.each([
    "list -A",
    "ls -n web -o json",
    "status web -n web",
    "history web",
    "get values web --all",
    "get manifest web",
  ])("takes helm %s for a read", (line) => {
    expect(helm(line)).toBe(true);
  });

  it.each([
    "install web ./chart",
    "upgrade --install web ./chart",
    "uninstall web",
    "rollback web 1",
    "test web",
    "get web",
    "repo add x https://example.com",
    "plugin install https://example.com/x",
    "template web ./chart --post-renderer ./x",
    "list --kube-apiserver https://example.com",
    "list --kube-token x",
    "list --post-renderer ./x",
  ])("does not take helm %s for a read", (line) => {
    expect(helm(line)).toBe(false);
  });

  it("does not take a malformed input or another tool for a read", () => {
    expect(isReadOnlyCliCall("freelens_kubectl", {})).toBe(false);
    expect(isReadOnlyCliCall("freelens_kubectl", { args: [] })).toBe(false);
    expect(isReadOnlyCliCall("freelens_kubectl", { args: "get pods" })).toBe(false);
    expect(isReadOnlyCliCall("freelens_kubectl", { args: ["get", 1] })).toBe(false);
    expect(isReadOnlyCliCall("freelens_delete_pod", { args: ["get", "pods"] })).toBe(false);
    expect(isReadOnlyCliCall("constructor", { args: ["get", "pods"] })).toBe(false);
  });
});
