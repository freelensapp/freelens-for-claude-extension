/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { computed } from "mobx";
import { BridgeStore } from "../common/bridge-store";
import { PreferencesStore } from "../common/preferences-store";
import { BridgeIpc } from "./api/bridge-ipc";
import { AskClaudeDialog } from "./components/ask-claude-dialog";
import { ChatPage } from "./components/chat-page";
import { createAskClaudeMenuItem } from "./components/menu-entry";
import { PreferencesHint, PreferencesInput } from "./components/preferences";
import { customResources } from "./custom-resources";
import { ClaudeIcon } from "./icons/claude-icon";

import type { AskTarget } from "../common/ask-claude";

const {
  K8sApi: { menuItemFor, DaemonSet, Deployment, KubeEvent, Node, Pod, Service, StatefulSet },
} = Renderer;

type KubeObject = Renderer.K8sApi.KubeObject;

const PAGE_ID = "chat";

/** The selected object, read via direct property access. */
function objectTarget(object: KubeObject): AskTarget {
  const meta = object.metadata ?? { name: "" };
  return { object: { apiVersion: object.apiVersion, kind: object.kind, namespace: meta.namespace, name: meta.name } };
}

/** An event and the object it is about; no entry for an event without a message. */
function eventTarget(event: Renderer.K8sApi.KubeEvent): AskTarget | undefined {
  const { message, reason, involvedObject } = event;
  if (!message) return undefined;
  const { apiVersion, kind, namespace, name } = involvedObject;
  return { object: { apiVersion, kind, namespace, name }, event: { reason, message } };
}

export default class ForClaudeRenderer extends Renderer.LensExtension {
  async onActivate(): Promise<void> {
    const store = BridgeStore.createInstance<BridgeStore>();
    store.loadExtension(this);
    BridgeIpc.createInstance(this);

    const preferences = PreferencesStore.createInstance<PreferencesStore>();
    preferences.loadExtension(this);
  }

  private readonly navigateToChat = () => void this.navigate(PAGE_ID);

  clusterPages = [
    {
      id: PAGE_ID,
      components: {
        Page: () => <ChatPage />,
      },
    },
  ];

  clusterPageMenus = [
    {
      target: { pageId: PAGE_ID },
      title: "Freelens for Claude",
      components: {
        Icon: ClaudeIcon,
      },
    },
  ];

  appPreferences = [
    {
      title: "Freelens for Claude",
      id: "freelens-for-claude-preferences",
      components: {
        Input: () => <PreferencesInput />,
        Hint: () => <PreferencesHint />,
      },
    },
  ];

  // The dialog that the "Ask Claude" menu items open.
  clusterFrameComponents = [
    {
      id: "freelens-for-claude-ask-dialog",
      Component: () => <AskClaudeDialog navigate={this.navigateToChat} />,
      shouldRender: computed(() => true),
    },
  ];

  kubeObjectMenuItems = [
    menuItemFor(KubeEvent, { MenuItem: createAskClaudeMenuItem(eventTarget) }),
    menuItemFor(Pod, { MenuItem: createAskClaudeMenuItem(objectTarget) }),
    menuItemFor(Deployment, { MenuItem: createAskClaudeMenuItem(objectTarget) }),
    menuItemFor(DaemonSet, { MenuItem: createAskClaudeMenuItem(objectTarget) }),
    menuItemFor(StatefulSet, { MenuItem: createAskClaudeMenuItem(objectTarget) }),
    menuItemFor(Service, { MenuItem: createAskClaudeMenuItem(objectTarget) }),
    menuItemFor(Node, { MenuItem: createAskClaudeMenuItem(objectTarget) }),
    // The host has no model class for a custom resource, so `menuItemFor` has nothing to take the kind from.
    ...customResources.map((resource) => ({
      ...resource,
      components: { MenuItem: createAskClaudeMenuItem(objectTarget) },
    })),
  ];
}
