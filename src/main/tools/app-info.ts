/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { arch, release } from "node:os";
import { Common, Main } from "@freelensapp/extensions";

import type { NamespaceView } from "../../common/protocol";

export const appInfoSchema = {};

/** What the extension knows about itself, which the host's API does not give. */
export interface ExtensionInfo {
  name: string;
  version: string;
  claudeCodeVersion?: string;
}

/** What the tool needs beyond the host's API. */
export interface AppContext {
  extension: ExtensionInfo;
  /** Absent until the frame of the cluster has reported its filter. */
  namespaces?: NamespaceView;
}

/** The most namespaces named in one line; the rest are counted. */
const MAX_NAMES = 100;

/** The names in one line. */
export function joinNames(list: string[]): string {
  const rest = list.length - MAX_NAMES;
  return list.slice(0, MAX_NAMES).join(", ") + (rest > 0 ? `, and ${rest} more` : "");
}

function namespaceLines({ listed, selected }: NamespaceView): string[] {
  return [
    `- namespaces selected in the filter: ${selected.length > 0 ? joinNames(selected) : "all"}`,
    ...(listed.length > 0 ? [`- namespaces the filter offers: ${joinNames(listed)}`] : []),
  ];
}

function operatingSystem(): string {
  const { isMac, isWindows, isFlatpak, isSnap } = Common.App;
  // The version is the kernel's: Darwin 25 is not macOS 25.
  const kernel = isMac ? "macOS, Darwin" : isWindows ? "Windows, NT" : "Linux, kernel";
  const packaging = isFlatpak ? ", Flatpak" : isSnap ? ", Snap" : "";
  return `${kernel} ${release()}, ${arch()}${packaging}`;
}

/** The cluster of the chat as Freelens lists it. The kubeconfig path stays out, as it names the user. */
function clusterLines(clusterId: string, namespaces?: NamespaceView): string[] {
  const cluster = Main.Catalog.getClusterById(clusterId);
  if (!cluster) return [];
  const { distribution, kubernetesVersion } = cluster.metadata ?? {};
  return [
    "",
    `Cluster of this chat: ${cluster.name}`,
    `- kubeconfig context: ${cluster.contextName}`,
    `- status: ${cluster.status}`,
    ...(distribution ? [`- distribution: ${distribution}`] : []),
    ...(kubernetesVersion ? [`- Kubernetes: ${kubernetesVersion}`] : []),
    ...(namespaces ? namespaceLines(namespaces) : []),
  ];
}

/** Describe the Freelens application the chat runs in, its enabled extensions and the chat's cluster in it. */
export async function runAppInfo(clusterId: string, { extension, namespaces }: AppContext): Promise<string> {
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
    ...clusterLines(clusterId, namespaces),
  ].join("\n");
}
