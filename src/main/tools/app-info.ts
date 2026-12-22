/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { arch, release } from "node:os";
import { Common, Main } from "@freelensapp/extensions";

export const appInfoSchema = {};

/** What the extension knows about itself, which the host's API does not give. */
export interface ExtensionInfo {
  name: string;
  version: string;
  claudeCodeVersion?: string;
}

function operatingSystem(): string {
  const { isMac, isWindows, isFlatpak, isSnap } = Common.App;
  // The version is the kernel's: Darwin 25 is not macOS 25.
  const kernel = isMac ? "macOS, Darwin" : isWindows ? "Windows, NT" : "Linux, kernel";
  const packaging = isFlatpak ? ", Flatpak" : isSnap ? ", Snap" : "";
  return `${kernel} ${release()}, ${arch()}${packaging}`;
}

/** The cluster of the chat as Freelens lists it. The kubeconfig path stays out, as it names the user. */
function clusterLines(clusterId: string): string[] {
  const cluster = Main.Catalog.getClusterById(clusterId);
  if (!cluster) return [];
  const { distribution, kubernetesVersion, nodeCount } = cluster.metadata ?? {};
  return [
    "",
    `Cluster of this chat: ${cluster.name}`,
    `- kubeconfig context: ${cluster.contextName}`,
    `- status: ${cluster.status}`,
    ...(distribution ? [`- distribution: ${distribution}`] : []),
    ...(kubernetesVersion ? [`- Kubernetes: ${kubernetesVersion}`] : []),
    ...(nodeCount === undefined ? [] : [`- nodes: ${nodeCount}`]),
  ];
}

/** Describe the Freelens application the chat runs in, its enabled extensions and the chat's cluster in it. */
export async function runAppInfo(clusterId: string, extension: ExtensionInfo): Promise<string> {
  const { electron, chrome, node } = process.versions;
  const others = Common.App.getEnabledExtensions()
    .filter((name) => name !== extension.name)
    .sort();
  return [
    `${Common.App.appName} ${Common.App.version}`,
    `- operating system: ${operatingSystem()}`,
    `- Electron ${electron}, Chromium ${chrome}, Node.js ${node}`,
    `- issue tracker: ${Common.App.issuesTrackerUrl}`,
    "",
    `This chat: ${extension.name} ${extension.version}`,
    `- Claude Code: ${extension.claudeCodeVersion ?? "unknown version"}`,
    "",
    others.length > 0
      ? "Other enabled extensions (Freelens does not tell their versions):"
      : "No other extension is enabled.",
    ...others.map((name) => `- ${name}`),
    ...clusterLines(clusterId),
  ].join("\n");
}
