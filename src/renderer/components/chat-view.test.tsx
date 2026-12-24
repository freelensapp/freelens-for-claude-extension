// @vitest-environment jsdom
/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Common } from "@freelensapp/extensions";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreferencesStore } from "../../common/preferences-store";
import { pendingPrompt } from "../api/pending-prompt";
import { ChatView } from "./chat-view";

import type { SessionEvent, ToolOutcome } from "../../common/protocol";
import type { BridgeClient } from "../api/bridge-client";

// The quick-prompt chips read the "Prompt shortcuts" preference. The host syncs
// PreferencesStore between the preferences page and the cluster frame, and the
// chat view observes it, so a change shows without another render of its own.

function fakeClient(): BridgeClient {
  return {
    streamEvents: vi.fn(() => () => {}),
    getModels: vi.fn(async () => ({ models: [] })),
  } as unknown as BridgeClient;
}

describe("ChatView", () => {
  let resized: () => void = () => {};

  beforeEach(() => {
    // jsdom lays nothing out and has no element scrolling; the transcript
    // scrolls to its end after every render.
    Element.prototype.scrollTo = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    PreferencesStore.resetInstance();
    Reflect.deleteProperty(Element.prototype, "scrollTo");
    vi.unstubAllGlobals();
  });

  it("follows content that grows after its render, until the user scrolls up", () => {
    PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    const { container } = render(<ChatView clusterId="cluster-a" client={fakeClient()} />);
    const transcript = container.querySelector('[class*="transcriptContent"]')?.parentElement;
    if (!transcript) throw new Error("no transcript");
    let height = 1000;
    Object.defineProperties(transcript, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 600 },
      scrollTop: { value: 400, writable: true },
      scrollTo: { value: ({ top }: { top: number }) => void (transcript.scrollTop = top - 600) },
    });
    fireEvent.scroll(transcript);

    // An editor gets its height, and the event of the scroll before comes only then.
    height = 2000;
    fireEvent.scroll(transcript);
    expect(screen.queryByText("Jump to latest")).toBeNull();
    act(() => resized());
    expect(transcript.scrollTop).toBe(1400);

    transcript.scrollTop = 900;
    fireEvent.scroll(transcript);
    height = 2500;
    act(() => resized());
    expect(transcript.scrollTop).toBe(900);

    fireEvent.click(screen.getByText("Jump to latest"));
    expect(transcript.scrollTop).toBe(1900);
    expect(screen.queryByText("Jump to latest")).toBeNull();
  });

  it("shows a user-defined shortcut chip once the preference changes", async () => {
    const preferences = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    render(<ChatView clusterId="cluster-a" client={fakeClient()} />);

    expect(screen.queryByText("Check rollout")).toBeNull();

    await act(async () => {
      preferences.promptShortcuts = JSON.stringify([{ title: "Check rollout", prompt: "Is the rollout done?" }]);
    });

    expect(screen.getByText("Check rollout")).toBeTruthy();
  });

  it("empties the chat that a remote client cleared, and stays connected", () => {
    PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    let onEvent: (event: SessionEvent) => void = () => {};
    const client = {
      ...fakeClient(),
      streamEvents: vi.fn((_clusterId: string, handlers: { onEvent: (event: SessionEvent) => void }) => {
        onEvent = handlers.onEvent;
        return () => {};
      }),
    } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    act(() => {
      onEvent({ type: "remote_control", data: { state: "connected" } });
      onEvent({ type: "assistant_message", data: { text: "Three nodes" } });
    });
    expect(screen.getByText("Three nodes")).toBeTruthy();
    act(() => onEvent({ type: "conversation_reset", data: {} }));
    expect(screen.queryByText("Three nodes")).toBeNull();
    expect(screen.getByRole("button", { name: "Remote" })).toBeTruthy();
  });

  it("sends nothing while the conversation is cleared, and keeps what is typed meanwhile", async () => {
    PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    let finish: () => void = () => {};
    const sendMessage = vi.fn(async () => {});
    const disposeSession = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const client = { ...fakeClient(), sendMessage, disposeSession } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Write a message/);
    const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });

    fireEvent.change(composer, { target: { value: "/clear" } });
    fireEvent.click(send());
    expect(composer.value).toBe("");
    fireEvent.change(composer, { target: { value: "for the new chat" } });
    expect(send().disabled).toBe(true);
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(sendMessage).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(client.streamEvents).toHaveBeenCalledTimes(2);
    expect(composer.value).toBe("for the new chat");
    await act(async () => void fireEvent.click(send()));
    expect(disposeSession).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("cluster-a", "for the new chat");
  });

  it("shows why the conversation could not be cleared, and lets the user go on", async () => {
    PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    const disposeSession = vi.fn(async () => Promise.reject(new Error("no bridge")));
    const client = { ...fakeClient(), disposeSession } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Write a message/);
    fireEvent.change(composer, { target: { value: "/clear" } });
    await act(async () => void fireEvent.keyDown(composer, { key: "Enter" }));
    expect(screen.getByText(/Failed to clear the conversation: Error: no bridge/)).toBeTruthy();
    fireEvent.change(composer, { target: { value: "again" } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
  });

  it("suggests the commands of the Remote Control dialog, which Claude Code does not list", () => {
    PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    render(<ChatView clusterId="cluster-a" client={fakeClient()} />);
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "/r" } });
    const suggestions = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(suggestions.map((option) => option.textContent)).toEqual(["/remote-control", "/rc"]);
    fireEvent.change(composer, { target: { value: "/rc" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Remote Control" })).toBeTruthy();
  });

  it("puts the prompt of a chip into the composer, where it can be changed before it is sent", async () => {
    const preferences = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    preferences.promptShortcuts = JSON.stringify([{ title: "Own", prompt: "My prompt" }]);
    let onEvent: ((event: SessionEvent) => void) | undefined;
    let onReset: (() => void) | undefined;
    const sendMessage = vi.fn(async () => {});
    const client = {
      ...fakeClient(),
      sendMessage,
      streamEvents: vi.fn(
        (_clusterId: string, handlers: { onOpen?: () => void; onEvent: (event: SessionEvent) => void }) => {
          onEvent = handlers.onEvent;
          // A stream that opens replays the chat from its start.
          onReset = handlers.onOpen;
          return () => {};
        },
      ),
    } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Write a message/);
    const chip = (name: string) => screen.queryByRole("button", { name });

    fireEvent.click(screen.getByText("Check cluster health"));
    expect(composer.value).toMatch(/^Check the health of this cluster/);
    expect(chip("Check cluster health")?.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByText("Own"));
    expect(composer.value).toBe("My prompt");
    fireEvent.click(screen.getByText("Own"));
    expect(composer.value).toBe("");
    expect(sendMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Own"));
    fireEvent.change(composer, { target: { value: "My prompt, changed" } });
    expect(chip("Own")).toBeNull();
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("cluster-a", "My prompt, changed");

    await act(async () => {
      onEvent?.({ type: "user_message", data: { text: "My prompt, changed" } } as SessionEvent);
      onEvent?.({ type: "status", data: { state: "idle" } });
      onEvent?.({ type: "turn_complete", data: {} });
    });
    expect(chip("Own")).toBeTruthy();
    expect(chip("Check cluster health")).toBeTruthy();

    await act(async () => {
      preferences.keepBuiltinShortcuts = false;
    });
    expect(chip("Check cluster health")).toBeNull();
    expect(chip("Own")).toBeTruthy();
    // A new chat shows them again.
    await act(async () => onReset?.());
    expect(chip("Check cluster health")).toBeTruthy();
  });

  it("offers the YOLO mode only while the preference allows it", async () => {
    const preferences = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
    render(<ChatView clusterId="cluster-a" client={fakeClient()} />);
    expect(screen.queryByRole("option", { name: "YOLO" })).toBeNull();

    await act(async () => {
      preferences.yoloModeEnabled = true;
    });
    expect(screen.getByRole("option", { name: "YOLO" })).toBeTruthy();
  });

  it("sends a handed-off prompt once the status is known, and leaves it in the composer during a turn", async () => {
    let handlers: { onOpen?: () => void; onEvent: (event: SessionEvent) => void } | undefined;
    const sendMessage = vi.fn(async () => {});
    const client = {
      ...fakeClient(),
      sendMessage,
      streamEvents: vi.fn((_clusterId: string, given: typeof handlers) => {
        handlers = given;
        return () => {};
      }),
    } as unknown as BridgeClient;
    const status = (state: "idle" | "working") =>
      act(async () => handlers?.onEvent({ type: "status", data: { state } } as SessionEvent));
    const composer = () => screen.getByPlaceholderText<HTMLTextAreaElement>(/^Write a message/);

    pendingPrompt.set("first");
    render(<ChatView clusterId="cluster-a" client={client} />);
    await act(async () => handlers?.onOpen?.());
    expect(sendMessage).not.toHaveBeenCalled();
    await status("idle");
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("cluster-a", "first");

    // The chat is open already: the dialog's navigation does not mount it again.
    await status("working");
    await act(async () => pendingPrompt.set("second"));
    expect(composer().value).toBe("second");
    await act(async () => pendingPrompt.set("third"));
    expect(composer().value).toBe("second\n\nthird");
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // A chat that opens during a turn learns of it from the first event.
    pendingPrompt.set("fourth");
    await act(async () => handlers?.onOpen?.());
    await status("working");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(composer().value).toContain("fourth");
  });

  it("shows the model and the effort on badges that open their dialogs", async () => {
    let onEvent: ((event: SessionEvent) => void) | undefined;
    const client = {
      ...fakeClient(),
      getModels: vi.fn(async () => ({
        models: [
          { value: "opus", displayName: "Opus 5.6", resolvedModel: "claude-opus-5-6" },
          { value: "haiku", displayName: "Haiku 5.5", resolvedModel: "claude-haiku-5-5" },
        ],
        defaultResolvedModel: "claude-opus-5-6",
      })),
      streamEvents: vi.fn((_clusterId: string, handlers: { onEvent: (event: SessionEvent) => void }) => {
        onEvent = handlers.onEvent;
        return () => {};
      }),
    } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const badges = () => [screen.getByLabelText(/^Model: /), screen.getByLabelText(/^Effort: /)];
    const shown = () => badges().map((badge) => [badge.textContent, badge.title]);
    // The catalog has not answered yet, and the badges are there already.
    expect(shown()).toEqual([
      ["Default", "Model: default"],
      ["Default", "Effort: Default (none selected)"],
    ]);

    await act(async () => {});
    expect(shown()[0]).toEqual(["Opus 5.6", "Model: claude-opus-5-6 (default)"]);

    const meta = (data: { model?: string; effort?: "xhigh"; appliedEffort?: "medium" | "high" | null }) =>
      act(async () =>
        onEvent?.({
          type: "session_meta",
          data: { permissionMode: "manual", resumed: false, ...data },
        } as SessionEvent),
      );
    await meta({ model: "haiku", effort: "xhigh" });
    expect(shown()).toEqual([
      ["Haiku 5.5", "Model: claude-haiku-5-5"],
      ["Extra High", "Effort: Extra High"],
    ]);
    await meta({ appliedEffort: "medium" });
    expect(shown()[1]).toEqual(["Medium", "Effort: Medium (none selected)"]);
    await meta({ effort: "xhigh", appliedEffort: "high" });
    expect(shown()[1]).toEqual(["High", "Effort: High (Extra High selected)"]);
    await meta({ appliedEffort: null });
    expect(shown()[1]).toEqual(["No effort", "Effort: No effort (none selected)"]);
    await meta({ model: "claude-custom-1" });
    expect(shown()[0]).toEqual(["claude-custom-1", "Model: claude-custom-1"]);

    fireEvent.click(badges()[0]);
    expect(screen.getByRole("dialog", { name: "Switch model" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(badges()[1]);
    expect(screen.getByRole("dialog", { name: "Effort" })).toBeTruthy();
  });

  it("shows the preparation of a kubectl call in its card until the call returns, and keeps a problem", async () => {
    let onEvent: ((event: SessionEvent) => void) | undefined;
    const client = {
      ...fakeClient(),
      streamEvents: vi.fn((_clusterId: string, handlers: { onEvent: (event: SessionEvent) => void }) => {
        onEvent = handlers.onEvent;
        return () => {};
      }),
    } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const send = (event: SessionEvent) => act(async () => onEvent?.(event));

    await send({
      type: "tool_call",
      data: { toolName: "freelens_kubectl", input: { args: ["version"] }, callId: "k1" },
    });
    await send({ type: "tool_call", data: { toolName: "freelens_kubectl", input: { args: ["get"] }, callId: "k2" } });
    await send({
      type: "tool_progress",
      data: { callId: "k1", state: "preparing", transferred: 1024 * 1024, total: 4 * 1024 * 1024 },
    });
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("25% 1.0MiB / 4.0MiB");

    await send({ type: "tool_progress", data: { callId: "k1", state: "preparing", phase: "Verifying kubectl ..." } });
    expect(screen.queryByRole("progressbar")).toBeNull();
    const statuses = () => screen.getAllByRole("status").map((status) => status.textContent);
    expect(statuses()).toEqual(["Verifying kubectl ...", ""]);

    await send({ type: "tool_progress", data: { callId: "k1", state: "done" } });
    expect(statuses()).toEqual(["", ""]);

    // A call whose result arrives while main still shows it preparing drops the line.
    await send({ type: "tool_progress", data: { callId: "k2", state: "preparing", phase: "Waiting ..." } });
    await send({ type: "tool_result", data: { toolName: "freelens_kubectl", summary: "ok", callId: "k2" } });
    expect(statuses()).toEqual(["", ""]);

    await send({ type: "tool_progress", data: { callId: "k1", state: "done", problems: ["no checksum"] } });
    await send({ type: "tool_result", data: { toolName: "freelens_kubectl", summary: "ok", callId: "k1" } });
    expect(statuses()).toEqual(["Problem preparing kubectl: no checksum", ""]);
  });

  it("shows how each call ended from the outcome of its result, nested calls of a subagent included", async () => {
    let onEvent: ((event: SessionEvent) => void) | undefined;
    const client = {
      ...fakeClient(),
      streamEvents: vi.fn((_clusterId: string, handlers: { onEvent: (event: SessionEvent) => void }) => {
        onEvent = handlers.onEvent;
        return () => {};
      }),
    } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const send = (event: SessionEvent) => act(async () => onEvent?.(event));
    const call = (callId: string, parentCallId?: string) =>
      send({ type: "tool_call", data: { toolName: "freelens_resources", input: {}, callId, parentCallId } });
    const result = (callId: string, summary: string, outcome?: ToolOutcome, parentCallId?: string) =>
      send({ type: "tool_result", data: { toolName: "freelens_resources", summary, callId, parentCallId, outcome } });

    await call("failed");
    await result("failed", 'pods "x" not found', "error");
    await call("denied");
    await result("denied", "The user denied the action.", "denied");
    await call("stopped");
    await result("stopped", "Tool error: interrupted", "interrupted");
    await call("old");
    await result("old", "Tool error: from an old transcript");
    expect(
      screen.getAllByLabelText(/^(done|error|denied|stopped)$/).map((icon) => icon.getAttribute("aria-label")),
    ).toEqual(["error", "denied", "stopped", "error"]);

    await send({ type: "tool_call", data: { toolName: "Agent", input: { description: "look" }, callId: "agent" } });
    await call("nested", "agent");
    await result("nested", "The user denied the action.", "denied", "agent");
    await send({
      type: "tool_result",
      data: { toolName: "Agent", summary: "done", callId: "agent", outcome: "success" },
    });
    fireEvent.click(screen.getByText("Subagent"));
    expect(screen.getAllByLabelText("denied")).toHaveLength(2);
    expect(screen.getAllByLabelText("done")).toHaveLength(1);
  });

  it("fetches a missing model catalog again when the Switch model dialog opens, and warns once", async () => {
    const getModels = vi
      .fn()
      .mockResolvedValueOnce({ models: [], error: "Model list is not available for this Claude Code session." })
      .mockResolvedValueOnce({ models: [], error: "Model list is not available for this Claude Code session." })
      .mockResolvedValueOnce({
        models: [{ value: "opus", displayName: "Opus 5.5", resolvedModel: "claude-opus-5-5" }],
      });
    const client = { ...fakeClient(), getModels } as unknown as BridgeClient;
    vi.mocked(Common.logger.warn).mockClear();
    render(<ChatView clusterId="cluster-a" client={client} />);
    const openSwitchModel = async () => {
      fireEvent.click(screen.getByLabelText("Commands"));
      await act(async () => {
        fireEvent.mouseDown(screen.getByText(/^Switch model/));
      });
    };
    const closeSwitchModel = () => fireEvent.keyDown(document, { key: "Escape" });

    await act(async () => {});
    expect(getModels).toHaveBeenCalledTimes(1);
    expect(Common.logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(Common.logger.warn).mock.calls[0][0]).toMatch(/^\[for-claude\] .*not available/);

    // The second fetch fails the same way: still the aliases, and no second warning.
    await openSwitchModel();
    expect(getModels).toHaveBeenCalledTimes(2);
    expect(screen.getByText("opus")).toBeTruthy();
    expect(screen.queryByText("Opus 5.5")).toBeNull();
    expect(Common.logger.warn).toHaveBeenCalledTimes(1);
    closeSwitchModel();

    await openSwitchModel();
    expect(getModels).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Opus 5.5")).toBeTruthy();
    expect(screen.getByText("claude-opus-5-5")).toBeTruthy();
    expect(screen.queryByText("haiku")).toBeNull();

    // A loaded catalog is not fetched again.
    closeSwitchModel();
    await openSwitchModel();
    expect(getModels).toHaveBeenCalledTimes(3);
  });

  it("fetches a missing model catalog again when the event stream connects again", async () => {
    let onOpen: (() => void) | undefined;
    const getModels = vi
      .fn()
      .mockRejectedValueOnce(new Error("models request failed: 401"))
      .mockResolvedValueOnce({ models: [{ value: "opus", displayName: "Opus 5.5" }] });
    const client = {
      ...fakeClient(),
      getModels,
      streamEvents: vi.fn((_clusterId: string, handlers: { onOpen: () => void }) => {
        onOpen = handlers.onOpen;
        return () => {};
      }),
    } as unknown as BridgeClient;
    vi.mocked(Common.logger.warn).mockClear();
    render(<ChatView clusterId="cluster-a" client={client} />);
    await act(async () => {});
    expect(Common.logger.warn).toHaveBeenCalledWith(expect.stringContaining("models request failed: 401"));

    // The stream reaches the bridge again (a new one after a reload of the extension).
    await act(async () => onOpen?.());
    expect(getModels).toHaveBeenCalledTimes(2);
    await act(async () => onOpen?.());
    expect(getModels).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByLabelText("Commands"));
    await act(async () => {
      fireEvent.mouseDown(screen.getByText(/^Switch model/));
    });
    expect(screen.getByText("Opus 5.5")).toBeTruthy();
    expect(getModels).toHaveBeenCalledTimes(2);
  });

  it("ends a stopped turn with a muted Stopped line, and a failed one with an error and Retry", async () => {
    let onEvent: ((event: SessionEvent) => void) | undefined;
    const client = {
      ...fakeClient(),
      streamEvents: vi.fn((_clusterId: string, handlers: { onEvent: (event: SessionEvent) => void }) => {
        onEvent = handlers.onEvent;
        return () => {};
      }),
    } as unknown as BridgeClient;
    render(<ChatView clusterId="cluster-a" client={client} />);
    const send = (event: SessionEvent) => act(async () => onEvent?.(event));

    await send({ type: "user_message", data: { text: "watch the pods" } });
    await send({ type: "turn_stopped", data: {} });
    await send({ type: "turn_complete", data: {} });
    expect(screen.getByText("Stopped")).toBeTruthy();
    expect(screen.queryByText("Retry")).toBeNull();

    // An approval pending at the stop shows stopped too, not denied.
    await send({
      type: "permission_request",
      data: { requestId: "r1", toolName: "freelens_kubectl", actionTitle: "RUN KUBECTL", input: {}, proposedYaml: "" },
    });
    await send({ type: "permission_resolved", data: { requestId: "r1", behavior: "deny", stopped: true } });
    expect(screen.getAllByText("Stopped")).toHaveLength(2);
    expect(screen.queryByText("Denied")).toBeNull();

    await send({ type: "user_message", data: { text: "again" } });
    await send({
      type: "error",
      data: { message: "The turn ended without completing (error_during_execution).", kind: "other", canRetry: true },
    });
    await send({ type: "turn_complete", data: {} });
    expect(screen.getByText("The turn ended without completing (error_during_execution).")).toBeTruthy();
    expect(screen.getByText("Retry")).toBeTruthy();
  });
});
