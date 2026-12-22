/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Common, Main } from "@freelensapp/extensions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAppInfo } from "./app-info";

const NAME = "@freelensapp/for-claude-extension";
const extension = { name: NAME, version: "1.2.3", claudeCodeVersion: "2.1.355" };

describe("runAppInfo", () => {
  afterEach(() => {
    vi.mocked(Common.App.getEnabledExtensions).mockReset().mockReturnValue([]);
    vi.mocked(Main.Catalog.getClusterById).mockReset();
  });

  it("names the versions and the other enabled extensions, sorted", async () => {
    vi.mocked(Common.App.getEnabledExtensions).mockReturnValue(["zeta", NAME, "@org/alpha"]);
    const out = await runAppInfo("c1", extension);
    expect(out).toContain("Freelens 2.2.0\n");
    expect(out).toContain(`This chat: ${NAME} 1.2.3\n- Claude Code: 2.1.355`);
    expect(out).toContain("does not tell their versions):\n- @org/alpha\n- zeta");
    expect(out).not.toContain(`- ${NAME}`);
  });

  it("describes the cluster without the path of its kubeconfig", async () => {
    vi.mocked(Main.Catalog.getClusterById).mockReturnValue({
      id: "c1",
      name: "prod",
      contextName: "prod-ctx",
      kubeConfigPath: "/home/someone/.kube/config",
      status: "connected",
      labels: {},
      isActive: true,
      metadata: { distribution: "kind", nodeCount: 0 },
    } as unknown as Common.Clusters.ClusterInfo);
    const out = await runAppInfo("c1", extension);
    expect(out).toContain("Cluster of this chat: prod\n- kubeconfig context: prod-ctx\n- status: connected");
    expect(out).toContain("- distribution: kind\n- nodes: 0");
    expect(out).not.toContain("Kubernetes:");
    expect(out).not.toContain("someone");
  });

  it("says when there is no other extension and leaves out an unknown cluster", async () => {
    const out = await runAppInfo("gone", { name: NAME, version: "1.2.3" });
    expect(out).toContain("- Claude Code: unknown version");
    expect(out.endsWith("No other extension is enabled.")).toBe(true);
  });
});
