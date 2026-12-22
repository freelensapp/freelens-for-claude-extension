// @vitest-environment jsdom
/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PreferencesStore } from "../../common/preferences-store";
import { ClusterSettings } from "./cluster-settings";

describe("ClusterSettings", () => {
  afterEach(() => {
    PreferencesStore.resetInstance();
  });

  it("shows and stores the rules of its own cluster", () => {
    const prefs = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    prefs.setClusterRules("a", "Rules of a.");
    prefs.setClusterRules("b", "Rules of b.");
    render(<ClusterSettings clusterId="a" />);

    const editor = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(editor.value).toBe("Rules of a.");
    fireEvent.change(editor, { target: { value: "Production." } });
    expect(prefs.clusterRules).toEqual({ a: "Production.", b: "Rules of b." });
  });

  it("stores the Remote Control of its own cluster, and says what the default is", () => {
    const prefs = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    render(<ClusterSettings clusterId="a" />);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Remote Control" });
    expect(select.selectedOptions[0].text).toBe("Default (off)");
    act(() => {
      prefs.autoRemoteControl = true;
    });
    expect(select.selectedOptions[0].text).toBe("Default (on)");
    fireEvent.change(select, { target: { value: "off" } });
    expect(prefs.clusterRemoteControl).toEqual({ a: "off" });
    expect(select.value).toBe("off");
  });
});
