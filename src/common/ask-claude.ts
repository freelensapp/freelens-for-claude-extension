/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// The "Ask Claude" dialog's questions and context sources, and the prompt they
// make. A ticked source names what Claude reads with its own tools; no cluster
// data goes into the prompt, so the reads stay behind the permission mode and
// their results are not repeated. Kept renderer-free so it can be unit-tested.

/** A reference to a Kubernetes object, with no class instance behind it. */
export interface ObjectRef {
  apiVersion?: string;
  kind: string;
  namespace?: string;
  name: string;
}

/** What the user asks about: an object, or an event together with the object it is about. */
export interface AskTarget {
  /** The object that the question and the context are about; for an event, the object it involves. */
  object: ObjectRef;
  event?: { reason?: string; message: string };
}

export interface AskPreset {
  id: string;
  label: string;
  question: (target: AskTarget) => string;
  appliesTo: (target: AskTarget) => boolean;
}

export interface AskSource {
  id: string;
  label: string;
  /** Shown under the checkbox. */
  description: (target: AskTarget) => string;
  /** The item of the prompt's reading list. */
  instruction: (target: AskTarget) => string;
  /** Whether the time range narrows this source. */
  timed?: boolean;
  appliesTo: (target: AskTarget) => boolean;
  isDefault: (target: AskTarget) => boolean;
}

export interface AskTimeRange {
  id: string;
  label: string;
}

const CONTROLLERS = ["Deployment", "DaemonSet", "StatefulSet"];
const WORKLOADS = ["Pod", ...CONTROLLERS];

/** A group with a dot is a custom resource's or one of the `*.k8s.io` groups, none of which has a kind named below. */
const hasQualifiedGroup = ({ apiVersion }: ObjectRef) => apiVersion?.split("/")[0].includes(".") ?? false;

/** Whether the target is of a built-in kind; a custom resource can have a kind of the same name. */
const isKind = (target: AskTarget, ...kinds: string[]) =>
  kinds.includes(target.object.kind) && !hasQualifiedGroup(target.object);

export function describeObject({ kind, namespace, name }: ObjectRef): string {
  return `${kind} ${namespace ? `${namespace}/` : ""}${name}`;
}

export function describeTarget(target: AskTarget): string {
  const object = describeObject(target.object);
  return target.event ? `an event of ${object}` : object;
}

/** The object as the prompt names it, with the API version where the kind alone can be ambiguous (`Cluster`, `Backup`). */
const ref = ({ object }: AskTarget) =>
  `\`${hasQualifiedGroup(object) ? `${object.apiVersion} ` : ""}${describeObject(object)}\``;

const quote = (text: string) => text.trim().replace(/^/gm, "> ");

function describeEvent(target: AskTarget): string {
  const { reason, message } = target.event ?? { message: "" };
  return `this event of ${ref(target)}${reason ? ` (${reason})` : ""}:\n\n${quote(message)}`;
}

const PRESETS: readonly AskPreset[] = [
  {
    id: "explain-event",
    label: "Explain this event",
    question: (target) => `Explain ${describeEvent(target)}`,
    appliesTo: (target) => target.event !== undefined,
  },
  {
    id: "event-cause",
    label: "Find the root cause",
    question: (target) => `Find the root cause and suggest a fix, without applying it, for ${describeEvent(target)}`,
    appliesTo: (target) => target.event !== undefined,
  },
  {
    id: "problems",
    label: "Find problems",
    question: (target) => `Analyze ${ref(target)}: check its current state and summarize any problems.`,
    appliesTo: (target) => !target.event && !isKind(target, "Node"),
  },
  {
    id: "node-health",
    label: "Diagnose node health",
    question: (target) =>
      `Diagnose the health of ${ref(target)}: its conditions, resource pressure, and capacity against what is allocated.`,
    appliesTo: (target) => !target.event && isKind(target, "Node"),
  },
  {
    id: "crash",
    label: "Why is it crashing?",
    question: (target) =>
      `Why is ${ref(target)} crashing or restarting? Find the root cause and suggest a fix, without applying it.`,
    appliesTo: (target) => !target.event && isKind(target, ...WORKLOADS),
  },
  {
    id: "not-ready",
    label: "Why is it not ready?",
    question: (target) =>
      `Why is ${ref(target)} not ready? Go through its status conditions, find the root cause and suggest a fix, ` +
      "without applying it.",
    appliesTo: (target) => !target.event && hasQualifiedGroup(target.object),
  },
  {
    id: "scheduling",
    label: "Diagnose scheduling",
    question: (target) =>
      `Diagnose scheduling problems of ${ref(target)}: pending pods, taints and tolerations, affinity, ` +
      "resource pressure and quotas.",
    appliesTo: (target) => !target.event && isKind(target, ...WORKLOADS, "Node"),
  },
  {
    id: "connectivity",
    label: "Troubleshoot connectivity",
    question: (target) =>
      `Troubleshoot the network connectivity of ${ref(target)}: services, endpoints, DNS, network policies and ingress.`,
    appliesTo: (target) => !target.event && isKind(target, ...WORKLOADS, "Service"),
  },
  {
    id: "resources",
    label: "Review requests and limits",
    question: (target) =>
      `Review the CPU and memory requests and limits of ${ref(target)}: their QoS class, and whether they look appropriate.`,
    appliesTo: (target) => !target.event && isKind(target, ...WORKLOADS),
  },
  {
    id: "configuration",
    label: "Explain the configuration",
    question: (target) =>
      `Explain the configuration of ${ref(target)}: what it does, notable settings, and configuration or security risks.`,
    appliesTo: (target) => !target.event,
  },
];

const SOURCES: readonly AskSource[] = [
  {
    id: "manifest",
    label: "Manifest and status",
    description: () => "The object as it is in the cluster now.",
    instruction: (target) => `the manifest and status of ${ref(target)}`,
    appliesTo: () => true,
    isDefault: () => true,
  },
  {
    id: "events",
    label: "Events",
    description: (target) =>
      `What Kubernetes reported about the object${isKind(target, ...CONTROLLERS) ? " and its pods" : ""}.`,
    instruction: (target) => `the events of ${ref(target)}${isKind(target, ...CONTROLLERS) ? " and its pods" : ""}`,
    timed: true,
    appliesTo: () => true,
    isDefault: () => true,
  },
  {
    id: "logs",
    label: "Pod logs",
    description: () => "Also the previous container's after a restart. May ask for your approval first.",
    instruction: (target) =>
      `the logs of ${isKind(target, "Pod") ? ref(target) : `the pods of ${ref(target)}`}, ` +
      "and of the previous container where one restarted",
    timed: true,
    appliesTo: (target) => isKind(target, ...WORKLOADS),
    isDefault: (target) => !target.event,
  },
  {
    id: "rollout",
    label: "Rollout history",
    description: () => "Recent revisions, and what changed between them.",
    instruction: (target) =>
      `the rollout history of ${isKind(target, "Pod") ? `the workload that owns ${ref(target)}` : ref(target)}, ` +
      "and what changed in it",
    timed: true,
    appliesTo: (target) => isKind(target, ...WORKLOADS),
    isDefault: () => false,
  },
  {
    id: "related",
    label: "Related objects",
    description: (target) =>
      isKind(target, "Node")
        ? "The pods running on the node."
        : isKind(target, "Service")
          ? "The endpoints, and the pods behind the service."
          : hasQualifiedGroup(target.object)
            ? "The owner, and what the object refers to or creates."
            : "Such as the owner, pods, services, volumes, autoscalers and the node.",
    instruction: (target) =>
      isKind(target, "Node")
        ? `the pods running on ${ref(target)}`
        : isKind(target, "Service")
          ? `the endpoints of ${ref(target)} and the pods behind it`
          : hasQualifiedGroup(target.object)
            ? `the objects related to ${ref(target)}: its owner, and what it refers to or creates`
            : `the objects related to ${ref(target)}: owner, pods, services, volumes, autoscalers and node`,
    appliesTo: () => true,
    isDefault: (target) => !target.event && isKind(target, "Service", "Node"),
  },
];

export const ASK_TIME_RANGES: readonly AskTimeRange[] = [
  { id: "15m", label: "Last 15 minutes" },
  { id: "1h", label: "Last hour" },
  { id: "6h", label: "Last 6 hours" },
  { id: "24h", label: "Last 24 hours" },
];

/** An hour, as Kubernetes itself keeps events for one by default. */
export const DEFAULT_ASK_TIME_RANGE: AskTimeRange = ASK_TIME_RANGES[1];

/** The suggested questions for a target; the first is the one to start with. */
export function presetsFor(target: AskTarget): AskPreset[] {
  return PRESETS.filter((preset) => preset.appliesTo(target));
}

export function sourcesFor(target: AskTarget): AskSource[] {
  return SOURCES.filter((source) => source.appliesTo(target));
}

/** The prompt sent to the chat: the question, then what to read before answering it. */
export function buildAskPrompt(
  target: AskTarget,
  question: string,
  sourceIds: readonly string[],
  timeRange: AskTimeRange,
): string {
  const sources = sourcesFor(target).filter((source) => sourceIds.includes(source.id));
  const parts = [question.trim()];
  if (sources.length > 0) {
    const range = ` (${timeRange.label.toLowerCase()})`;
    const items = sources.map((source) => `- ${source.instruction(target)}${source.timed ? range : ""}`);
    parts.push(`Read these before you answer:\n\n${items.join("\n")}`);
  }
  return parts.join("\n\n");
}
