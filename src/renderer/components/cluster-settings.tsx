/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { observer } from "mobx-react";
import { useState } from "react";
import { CLUSTER_REMOTE_CONTROL, type ClusterRemoteControl, PreferencesStore } from "../../common/preferences-store";
import styles from "./preferences.module.scss";
import { TextEditor } from "./text-editor";

const { SubTitle } = Renderer.Component;

/** The extension's tab in the settings of one cluster. */
export const ClusterSettings = observer(({ clusterId }: { clusterId: string }) => {
  const prefs = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
  const [rules, setRules] = useState(prefs.clusterRules[clusterId] ?? "");

  const onRulesChange = (value: string) => {
    setRules(value);
    prefs.setClusterRules(clusterId, value);
  };

  const remoteLabels: Record<ClusterRemoteControl, string> = {
    default: `Default (${prefs.autoRemoteControl ? "on" : "off"})`,
    on: "On",
    off: "Off",
  };

  return (
    <section className={styles.preferences}>
      <div className={styles.field}>
        <SubTitle title="Cluster rules" />
        <TextEditor
          id={`cluster-rules-${clusterId}`}
          label="Cluster rules"
          language="plaintext"
          value={rules}
          onChange={onRulesChange}
          height={180}
        />
        <div className={styles.hint}>
          Extra rules for the chat of this cluster only, such as what must not be touched on it. They come after the
          custom agent rules of the preferences and take precedence over them. They only guide the agent: what may run
          is decided by the permission mode. Applied at the next new chat.
        </div>
      </div>

      <div className={styles.field}>
        <SubTitle title="Remote Control" />
        <select
          className={styles.select}
          aria-label="Remote Control"
          value={prefs.clusterRemoteControl[clusterId] ?? "default"}
          onChange={(event) => prefs.setClusterRemoteControl(clusterId, event.target.value as ClusterRemoteControl)}
        >
          {CLUSTER_REMOTE_CONTROL.map((choice) => (
            <option key={choice} value={choice}>
              {remoteLabels[choice]}
            </option>
          ))}
        </select>
        <div className={styles.hint}>
          Whether the chat of this cluster is connected to claude.ai as soon as it opens. The conversation, with the
          manifests and logs that the tools read, is then stored on the servers of Anthropic. Default follows the
          preferences. Applied when a chat starts; an open one is switched with /remote-control.
        </div>
      </div>
    </section>
  );
});
