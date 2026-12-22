/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Common, Renderer } from "@freelensapp/extensions";
import { compareStructural, reaction } from "mobx";
import { useEffect } from "react";
import { type BridgeClient, bridgeClient } from "../api/bridge-client";

import type { NamespaceView } from "../../common/protocol";

/** Collects the changes of a user who ticks several namespaces in a row. */
const REPORT_DELAY_MS = 300;

/** The namespace filter of the cluster frame. With nothing selected the store gives all of them as selected. */
function namespaceView(): NamespaceView {
  const { namespaceStore } = Renderer.K8sApi;
  return {
    listed: [...namespaceStore.allowedNamespaces],
    selected: namespaceStore.areAllSelectedImplicitly ? [] : [...namespaceStore.contextNamespaces],
  };
}

/**
 * Tells main the namespace filter of the cluster, which only the cluster frame
 * knows. Mounted with the frame rather than with the chat page: a prompt of
 * Remote Control can come while the user is on another page.
 */
export function NamespaceReporter({ client = bridgeClient() }: { client?: BridgeClient }) {
  useEffect(
    () =>
      reaction(
        () => ({ port: client.port, view: namespaceView() }),
        ({ port, view }) => {
          const clusterId = Renderer.Catalog.getActiveCluster()?.id;
          if (!port || !clusterId) return;
          client.reportNamespaces(clusterId, view).catch((error) => {
            Common.logger.warn(`[for-claude] failed to report the namespace filter: ${error}`);
          });
        },
        { fireImmediately: true, delay: REPORT_DELAY_MS, equals: compareStructural },
      ),
    [client],
  );
  return null;
}
