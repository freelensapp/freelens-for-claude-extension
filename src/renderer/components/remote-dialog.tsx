/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { useEffect, useState } from "react";
import { ExternalLink } from "./markdown";
import styles from "./remote-dialog.module.scss";

import type { RemoteControlState } from "../../common/protocol";

const { Button, Icon } = Renderer.Component;

interface RemoteDialogProps {
  remote: RemoteControlState;
  /** Rejects with the reason when Claude Code cannot do it. */
  onSwitch: (enabled: boolean) => Promise<void>;
  onClose: () => void;
}

/** The "Remote Control" modal: what it shares, the switch, and the address of the chat at claude.ai. */
export function RemoteDialog({ remote, onSwitch, onClose }: RemoteDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const on = remote.state !== "off";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const change = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onSwitch(!on);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const failure = error ?? remote.error;
  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.dialog} role="dialog" aria-label="Remote Control" onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <h2 className={styles.title}>Remote Control</h2>
          <Icon material="close" small interactive tooltip="Close" onClick={onClose} />
        </div>
        {on ? (
          <>
            <p>
              {remote.state === "connected" ? "This chat is connected to claude.ai." : "Connecting to claude.ai..."}{" "}
              Find it by its name in the Code tab of the Claude app, or open it in a browser:
            </p>
            {remote.url ? (
              <p className={styles.url}>
                <ExternalLink href={remote.url}>{remote.url}</ExternalLink>
              </p>
            ) : null}
            <p className={styles.hint}>
              It works while Freelens runs and the cluster is connected, until you turn it off. Clearing the
              conversation clears it in both places.
            </p>
          </>
        ) : (
          <>
            <p>Follow this chat, write to it and answer its approvals from the Claude app or claude.ai.</p>
            <p className={styles.warning}>
              While it is on, the conversation is stored on the servers of Anthropic: your messages, the answers, and
              what the tools read from the cluster, such as manifests and logs.
            </p>
            <p className={styles.hint}>
              The permission mode of this chat applies to remote messages too. Needs a Claude subscription and a login
              with claude.ai.
            </p>
          </>
        )}
        {failure ? <p className={styles.error}>{failure}</p> : null}
        <div className={styles.footer}>
          <Button
            primary={!on}
            plain={on}
            waiting={busy}
            disabled={busy}
            label={on ? "Turn off" : "Turn on"}
            onClick={() => void change()}
          />
        </div>
      </div>
    </div>
  );
}
