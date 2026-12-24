/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { useState } from "react";
import { EXIT_PLAN_MODE_TOOL } from "../../common/protocol";
import { CodeViewer } from "./code-viewer";
import styles from "./permission-dialog.module.scss";

import type { ReactNode } from "react";

import type { PermissionBehavior, SessionEventMap } from "../../common/protocol";

const { Icon } = Renderer.Component;

type PermissionRequest = SessionEventMap["permission_request"];

/** Wrap a code/diff block with a copy button, mirroring the markdown code-block pattern. */
function CopyableCode({ text, children }: { text: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className={styles.codeWrap}>
      <button type="button" className={styles.copyButton} onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
      {children}
    </div>
  );
}

interface PermissionResolution {
  behavior: PermissionBehavior;
  reason?: string;
  /** Nobody decided: the user stopped the turn while the request was pending. */
  stopped?: boolean;
  /** Nobody was asked: the permission mode allowed the call. */
  automatic?: boolean;
  /** Answered from claude.ai or the Claude app, which does not tell the answer; the call's card shows it. */
  remote?: boolean;
}

/** The tag and its class of a resolved request. One that nobody decided is neutral. */
function resolutionTag(resolution: PermissionResolution): { label: string; className: string } {
  if (resolution.stopped) return { label: "Stopped", className: styles.neutralTag };
  if (resolution.remote) return { label: "Answered remotely", className: styles.neutralTag };
  if (resolution.automatic) return { label: "Auto-approved", className: styles.neutralTag };
  return resolution.behavior === "allow"
    ? { label: "Approved", className: styles.approvedTag }
    : { label: "Denied", className: styles.deniedTag };
}

interface PermissionDialogProps {
  request: PermissionRequest;
  resolution?: PermissionResolution;
  onResolve: (behavior: PermissionBehavior) => void;
}

/** Render a unified diff with per-line add/remove highlighting. */
function DiffBlock({ diff }: { diff: string }) {
  return (
    <pre className={styles.code}>
      {diff.split("\n").map((line, index) => {
        const key = `${index}-${line}`;
        let className: string | undefined;
        if (line.startsWith("+") && !line.startsWith("+++")) className = styles.added;
        else if (line.startsWith("-") && !line.startsWith("---")) className = styles.removed;
        else if (line.startsWith("@@")) className = styles.hunk;
        return (
          <span key={key} className={className}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

function ActionDetails({ request }: { request: PermissionRequest }) {
  if (request.toolName === EXIT_PLAN_MODE_TOOL) {
    return (
      <div className={styles.section}>
        Approve the plan above to let Claude carry it out. The chat then leaves the Plan mode, and the mode it goes back
        to decides what Claude still asks about.
      </div>
    );
  }
  return (
    <div className={styles.section}>
      <div className={styles.sectionLabel}>Action details</div>
      {request.diff ? (
        <CopyableCode text={request.diff}>
          <DiffBlock diff={request.diff} />
        </CopyableCode>
      ) : (
        <CodeViewer value={request.proposedYaml} language="yaml" />
      )}
      {request.currentYaml ? (
        <details className={styles.backup}>
          <summary className={styles.backupSummary}>
            {request.hidesSecret ? "Current resource (without the values)" : "Current resource (backup)"}
          </summary>
          <CodeViewer value={request.currentYaml} language="yaml" />
        </details>
      ) : null}
      {request.hidesSecret ? (
        <div className={styles.note}>The values of the Secret are hidden here. The call uses the real ones.</div>
      ) : null}
    </div>
  );
}

/**
 * Inline approval card for a mutating tool call, rendered in the transcript at
 * the position of the `permission_request` event. While pending it shows the
 * proposed change plus Approve/Deny; once resolved it collapses to a one-line
 * summary that expands back to the details.
 */
export function PermissionDialog({ request, resolution, onResolve }: PermissionDialogProps) {
  // A controlled disclosure instead of a native <details>: as a flex item of the
  // transcript, <details> renders zero-height in the host's Chromium, and this
  // also mounts the (Monaco-backed) details only once expanded.
  const [expanded, setExpanded] = useState(false);

  if (resolution) {
    const tag = resolutionTag(resolution);
    const suffix = resolution.reason ? ` (${resolution.reason})` : "";
    return (
      <div className={`${styles.card} ${styles.resolved}`}>
        <button
          type="button"
          className={styles.resolvedSummary}
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
        >
          <span className={tag.className}>{tag.label}</span>
          <span className={styles.resolvedTitle}>
            {request.actionTitle}
            {suffix}
          </span>
        </button>
        {expanded ? <ActionDetails request={request} /> : null}
      </div>
    );
  }

  return (
    <div className={`${styles.card} ${styles.pending}`}>
      <div className={styles.header}>
        <Icon material="warning" small className={styles.warnIcon} />
        <span>{request.actionTitle}</span>
      </div>
      <ActionDetails request={request} />
      <div className={styles.buttons}>
        <button type="button" className={styles.approve} onClick={() => onResolve("allow")}>
          Approve
        </button>
        <button type="button" className={styles.deny} onClick={() => onResolve("deny")}>
          Deny
        </button>
      </div>
    </div>
  );
}
