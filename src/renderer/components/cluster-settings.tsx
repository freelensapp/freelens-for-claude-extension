/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { useState } from "react";
import { PreferencesStore } from "../../common/preferences-store";
import styles from "./preferences.module.scss";
import { TextEditor } from "./text-editor";

const { SubTitle } = Renderer.Component;

/** The extension's tab in the settings of one cluster. */
export function ClusterSettings({ clusterId }: { clusterId: string }) {
  const prefs = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
  const [rules, setRules] = useState(prefs.clusterRules[clusterId] ?? "");

  const onRulesChange = (value: string) => {
    setRules(value);
    prefs.setClusterRules(clusterId, value);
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
    </section>
  );
}
