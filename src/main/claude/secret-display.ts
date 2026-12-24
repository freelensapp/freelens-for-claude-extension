/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import {
  type ApprovalTarget,
  describeApproval,
  isSensitiveRead,
  maskSecretInput,
  maskSecretValues,
  toYaml,
} from "@freelensapp/agent-tools";
import { createTwoFilesPatch } from "diff";
import { parse } from "yaml";

import type { SessionEvent, SessionEventMap } from "../../common/protocol";

// What the chat shows, and its transcript on disk keeps, of a call that has to
// do with a Secret: never a value. The call itself runs with the values, and
// they stay in the conversation with Claude, which Claude Code stores itself.

/** In place of the result of a call that reads the values of a Secret. */
export const HIDDEN_RESULT = "Claude got the result. It can have the values of a Secret, so the chat does not keep it.";

const MASK = maskSecretValues({ data: { value: "" } }).data.value;

type Values = Record<string, unknown>;

function isRecord(value: unknown): value is Values {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeYaml(value: unknown): string {
  try {
    return toYaml(value);
  } catch {
    return String(value);
  }
}

/** The YAML of a live Secret as an object, or undefined when it is not one. */
function parseSecret(yaml: string): Values | undefined {
  try {
    const secret: unknown = parse(yaml);
    return isRecord(secret) ? secret : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Tell in a masked Secret, or a patch of one, which values differ from those of
 * the live one, as all masks look alike and an approval has to show what changes.
 */
function markChanges(masked: unknown, original: unknown, live: Values): unknown {
  if (!isRecord(masked) || !isRecord(original)) return masked;
  const current = isRecord(live.data) ? live.data : {};
  const mark = (field: "data" | "stringData", encode: (value: unknown) => string) => {
    const values = original[field];
    if (!isRecord(values)) return {};
    const marked = Object.entries(values).map(([key, value]) => {
      if (value === null) return [key, null];
      if (!Object.hasOwn(current, key)) return [key, `${MASK} (new)`];
      return [key, encode(value) === current[key] ? MASK : `${MASK} (changed)`];
    });
    return { [field]: Object.fromEntries(marked) };
  };
  return {
    ...masked,
    ...mark("data", String),
    ...mark("stringData", (value) => Buffer.from(String(value)).toString("base64")),
  };
}

/** What the approval card of a call shows. */
export type ApprovalView = Pick<
  SessionEventMap["permission_request"],
  "actionTitle" | "input" | "proposedYaml" | "currentYaml" | "diff" | "hidesSecret"
>;

/** The title and the target of a call, to read the live resource for {@link approvalView}. */
export function approvalTarget(toolName: string, input: unknown): ApprovalTarget | undefined {
  return describeApproval(toolName, input).target;
}

/** The approval card of a call, given the YAML of the live resource that it changes. */
export function approvalView(toolName: string, input: unknown, liveYaml: string | undefined): ApprovalView {
  let shown = maskSecretInput(toolName, input);
  const isSecretTarget = approvalTarget(toolName, input)?.kind === "Secret";
  let currentYaml = liveYaml;
  if (isSecretTarget && liveYaml !== undefined) {
    const live = parseSecret(liveYaml);
    currentYaml = live && safeYaml(maskSecretValues(live));
    if (live && isRecord(shown) && isRecord(input)) {
      const marked = { ...shown };
      for (const field of ["manifest", "patch"]) {
        if (field in marked) marked[field] = markChanges(marked[field], input[field], live);
      }
      shown = marked;
    }
  }
  const { actionTitle, proposedValue, wantsDiff } = describeApproval(toolName, shown);
  const proposedYaml = safeYaml(proposedValue);
  const diff =
    wantsDiff && currentYaml !== undefined
      ? createTwoFilesPatch("current", "proposed", currentYaml, proposedYaml, "", "")
      : undefined;
  const hidesSecret = isSecretTarget || JSON.stringify(shown) !== JSON.stringify(input);
  return { actionTitle, input: shown, proposedYaml, currentYaml, diff, ...(hidesSecret ? { hidesSecret } : {}) };
}

/** Whether a transcript of an older version has the values of a Secret in the result of a call. */
function hadSecretResult(toolName: string, input: unknown): boolean {
  if (!isRecord(input)) return false;
  // `freelens_resources` returned one Secret in full before it left the values out.
  if (toolName === "freelens_resources") return input.kind === "Secret" && Boolean(input.name);
  return isSensitiveRead(toolName, input);
}

/** The events of a transcript saved before the values of Secrets were hidden, without them. */
export function maskTranscript(events: SessionEvent[]): SessionEvent[] {
  // The first transcripts have no ids, and there a result follows its call.
  const hidden = new Map<string, boolean>();
  return events.map((event) => {
    switch (event.type) {
      case "tool_call": {
        const { toolName, input, callId } = event.data;
        hidden.set(callId ?? toolName, hadSecretResult(toolName, input));
        return { ...event, data: { ...event.data, input: maskSecretInput(toolName, input) } };
      }
      case "tool_result": {
        const { toolName, callId, outcome } = event.data;
        if (!hidden.get(callId ?? toolName) || outcome === "denied" || outcome === "error") return event;
        return { ...event, data: { ...event.data, summary: HIDDEN_RESULT } };
      }
      case "permission_request": {
        const { toolName, input, currentYaml } = event.data;
        const view = approvalView(toolName, input, currentYaml);
        // The title and the YAML of the other calls stay as they were saved.
        return view.hidesSecret ? { ...event, data: { ...event.data, ...view } } : event;
      }
      default:
        return event;
    }
  });
}
