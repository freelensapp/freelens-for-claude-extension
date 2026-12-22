// @vitest-environment jsdom
/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { render } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NamespaceReporter } from "./namespace-reporter";

import type { BridgeClient } from "../api/bridge-client";

const store = Renderer.K8sApi.namespaceStore as unknown as {
  allowedNamespaces: string[];
  contextNamespaces: string[];
  areAllSelectedImplicitly: boolean;
};

describe("NamespaceReporter", () => {
  const reportNamespaces = vi.fn(async () => {});
  let client: BridgeClient;

  beforeEach(() => {
    vi.useFakeTimers();
    reportNamespaces.mockClear();
    client = observable({ port: 1 }) as unknown as BridgeClient;
    client.reportNamespaces = reportNamespaces;
    vi.mocked(Renderer.Catalog.getActiveCluster).mockReturnValue({ id: "c1" } as never);
    runInAction(() =>
      Object.assign(store, {
        allowedNamespaces: ["a", "b"],
        contextNamespaces: ["a", "b"],
        areAllSelectedImplicitly: true,
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(Renderer.Catalog.getActiveCluster).mockReset();
  });

  it("reports the filter at once and again when the selection or the bridge changes", async () => {
    const { unmount } = render(<NamespaceReporter client={client} />);
    expect(reportNamespaces).toHaveBeenLastCalledWith("c1", { listed: ["a", "b"], selected: [] });

    runInAction(() => Object.assign(store, { contextNamespaces: ["a"], areAllSelectedImplicitly: false }));
    await vi.advanceTimersByTimeAsync(300);
    expect(reportNamespaces).toHaveBeenLastCalledWith("c1", { listed: ["a", "b"], selected: ["a"] });
    expect(reportNamespaces).toHaveBeenCalledTimes(2);

    runInAction(() => Object.assign(client, { port: 2 }));
    await vi.advanceTimersByTimeAsync(300);
    expect(reportNamespaces).toHaveBeenCalledTimes(3);

    unmount();
    runInAction(() => Object.assign(store, { contextNamespaces: ["b"] }));
    await vi.advanceTimersByTimeAsync(300);
    expect(reportNamespaces).toHaveBeenCalledTimes(3);
  });

  it("waits for the bridge, also under StrictMode", async () => {
    runInAction(() => Object.assign(client, { port: 0 }));
    render(<NamespaceReporter client={client} />, { wrapper: StrictMode });
    expect(reportNamespaces).not.toHaveBeenCalled();
    runInAction(() => Object.assign(client, { port: 5 }));
    await vi.advanceTimersByTimeAsync(300);
    expect(reportNamespaces).toHaveBeenCalledTimes(1);
  });
});
