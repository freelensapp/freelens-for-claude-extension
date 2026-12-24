/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Common, Renderer } from "@freelensapp/extensions";
import { reaction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { PreferencesStore } from "../../common/preferences-store";
import { BUILTIN_PROMPT_SHORTCUTS, parsePromptShortcuts } from "../../common/prompt-shortcuts";
import { MODEL_CHOICES, PERMISSION_MODES } from "../../common/protocol";
import { pendingPrompt } from "../api/pending-prompt";
import styles from "./chat-view.module.scss";
import { CommandMenu } from "./command-menu";
import { ContextDialog } from "./context-dialog";
import { ContextDonut } from "./context-donut";
import { EFFORT_TITLES, EffortDialog } from "./effort-dialog";
import { LimitsDonut } from "./limits-donut";
import { Markdown } from "./markdown";
import { ModelDialog } from "./model-dialog";
import { PermissionDialog } from "./permission-dialog";
import { RemoteDialog } from "./remote-dialog";
import { SlashMenu } from "./slash-menu";
import { ToolCard } from "./tool-card";
import { UsageDialog } from "./usage-dialog";

import type { ChangeEvent, KeyboardEvent } from "react";

import type {
  EffortLevel,
  ModelChoice,
  PermissionBehavior,
  PermissionMode,
  PlanLimits,
  RemoteControlState,
  SessionErrorKind,
  SessionEvent,
  SessionEventMap,
  ToolOutcome,
} from "../../common/protocol";
import type { BridgeClient } from "../api/bridge-client";
import type { ToolChild, ToolPreparation } from "./tool-card";

const { Icon, NamespaceSelectFilter } = Renderer.Component;

/** The composer textarea grows from one line up to roughly this many. */
const MAX_TEXTAREA_HEIGHT = 9;

/** The commands of the Remote Control dialog. Claude Code has them in the terminal only, so it does not list them. */
const REMOTE_COMMANDS = ["remote-control", "rc"];

interface ChatViewProps {
  clusterId: string;
  client: BridgeClient;
}

type PermissionRequest = SessionEventMap["permission_request"];

type ChatItem =
  | { kind: "user"; text: string; timestamp?: string }
  | { kind: "assistant"; text: string; reasoning?: string }
  | {
      kind: "tool";
      callId: string;
      toolName: string;
      input: unknown;
      result?: string;
      outcome?: ToolOutcome;
      children?: ToolChild[];
      preparation?: ToolPreparation;
    }
  | { kind: "tool_call"; toolName: string }
  | { kind: "tool_result"; toolName: string; summary: string }
  | { kind: "notice"; text: string }
  | { kind: "local_command"; content: string }
  | { kind: "session_error"; message: string; errorKind: SessionErrorKind; canRetry: boolean }
  | {
      kind: "permission";
      requestId: string;
      request: PermissionRequest;
      resolution?: {
        behavior: PermissionBehavior;
        reason?: string;
        stopped?: boolean;
        automatic?: boolean;
        remote?: boolean;
      };
    };

interface UsageTotals {
  input: number;
  cached: number;
  output: number;
}

type ContextUsage = SessionEventMap["context"];

interface ChatState {
  items: ChatItem[];
  draft: string;
  /** Live-only reasoning accumulated for the streaming answer; cleared each turn. */
  draftReasoning: string;
  working: boolean;
  mode: PermissionMode;
  resumed: boolean;
  model?: string;
  resolvedModel?: string;
  effort?: EffortLevel;
  appliedEffort?: EffortLevel | null;
  usage?: UsageTotals;
  context?: ContextUsage;
  limits?: PlanLimits;
  remote?: RemoteControlState;
  error?: { message: string; kind: SessionErrorKind };
  slashCommands?: string[];
}

const COMPACTION_NOTICES: Record<SessionEventMap["compaction"]["trigger"], string> = {
  manual: "Conversation compacted manually",
  auto: "Conversation compacted automatically to save context",
  idle: "Conversation compacted while idle, before its prompt cache expired",
};

const initialState: ChatState = {
  items: [],
  draft: "",
  draftReasoning: "",
  working: false,
  mode: "manual",
  resumed: false,
};

type ChatAction = SessionEvent | { type: "reset" };

function reducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "reset":
      return initialState;
    case "conversation_reset":
      // The session goes on, so what is not of the conversation stays.
      return {
        ...state,
        items: [],
        draft: "",
        draftReasoning: "",
        resumed: false,
        usage: undefined,
        context: undefined,
        error: undefined,
      };
    case "status":
      return { ...state, working: action.data.state === "working" };
    case "user_message":
      // A new user turn clears any stale banner error.
      return {
        ...state,
        items: [...state.items, { kind: "user", text: action.data.text, timestamp: action.data.timestamp }],
        draft: "",
        draftReasoning: "",
        error: undefined,
      };
    case "assistant_delta":
      return { ...state, draft: state.draft + action.data.text };
    case "assistant_thinking":
      // Accumulate live reasoning for the streaming answer's collapsible fold.
      return { ...state, draftReasoning: state.draftReasoning + action.data.delta };
    case "assistant_message":
      return {
        ...state,
        items: [...state.items, { kind: "assistant", text: action.data.text, reasoning: action.data.reasoning }],
        draft: "",
        draftReasoning: "",
      };
    case "tool_call":
      if (action.data.callId) {
        const callId = action.data.callId;
        const child: ToolChild = { callId, toolName: action.data.toolName, input: action.data.input };
        // Subagent tool calls render indented under the matching Agent card.
        const parentId = action.data.parentCallId;
        if (parentId && state.items.some((item) => item.kind === "tool" && item.callId === parentId)) {
          return {
            ...state,
            items: state.items.map((item) =>
              item.kind === "tool" && item.callId === parentId
                ? { ...item, children: [...(item.children ?? []), child] }
                : item,
            ),
          };
        }
        // Top-level call, or an orphaned parented call with no matching card.
        return {
          ...state,
          items: [...state.items, { kind: "tool", callId, toolName: action.data.toolName, input: action.data.input }],
        };
      }
      // Replayed M1 transcript event: keep the one-line notice.
      return { ...state, items: [...state.items, { kind: "tool_call", toolName: action.data.toolName }] };
    case "tool_result": {
      if (action.data.callId) {
        const callId = action.data.callId;
        const summary = action.data.summary;
        const outcome = action.data.outcome;
        const parentId = action.data.parentCallId;
        if (
          parentId &&
          state.items.some(
            (item) =>
              item.kind === "tool" &&
              item.callId === parentId &&
              (item.children ?? []).some((c) => c.callId === callId),
          )
        ) {
          return {
            ...state,
            items: state.items.map((item) =>
              item.kind === "tool" && item.callId === parentId
                ? {
                    ...item,
                    children: (item.children ?? []).map((c) =>
                      c.callId === callId ? { ...c, result: summary, outcome } : c,
                    ),
                  }
                : item,
            ),
          };
        }
        // A preparation still shown as running ended with the call.
        return {
          ...state,
          items: state.items.map((item) =>
            item.kind === "tool" && item.callId === callId
              ? {
                  ...item,
                  result: summary,
                  outcome,
                  preparation: item.preparation?.state === "preparing" ? undefined : item.preparation,
                }
              : item,
          ),
        };
      }
      return {
        ...state,
        items: [...state.items, { kind: "tool_result", toolName: action.data.toolName, summary: action.data.summary }],
      };
    }
    case "tool_progress":
      // Each event is a full snapshot of the call's preparation.
      return {
        ...state,
        items: state.items.map((item) =>
          item.kind === "tool" && item.callId === action.data.callId ? { ...item, preparation: action.data } : item,
        ),
      };
    case "usage": {
      const usage: UsageTotals = state.usage ?? { input: 0, cached: 0, output: 0 };
      return {
        ...state,
        usage: {
          input: usage.input + action.data.inputTokens,
          cached: usage.cached + action.data.cachedInputTokens,
          output: usage.output + action.data.outputTokens,
        },
      };
    }
    case "context":
      return { ...state, context: action.data };
    case "remote_control":
      return { ...state, remote: action.data };
    case "limits":
      return { ...state, limits: action.data };
    case "compaction":
      return { ...state, items: [...state.items, { kind: "notice", text: COMPACTION_NOTICES[action.data.trigger] }] };
    case "local_command_output":
      return {
        ...state,
        items: [...state.items, { kind: "local_command", content: action.data.content }],
      };
    case "permission_request":
      return {
        ...state,
        items: [...state.items, { kind: "permission", requestId: action.data.requestId, request: action.data }],
      };
    case "permission_resolved":
      return {
        ...state,
        items: state.items.map((item) =>
          item.kind === "permission" && item.requestId === action.data.requestId
            ? {
                ...item,
                resolution: {
                  behavior: action.data.behavior,
                  reason: action.data.reason,
                  stopped: action.data.stopped,
                  automatic: action.data.automatic,
                  remote: action.data.remote,
                },
              }
            : item,
        ),
      };
    case "session_meta": {
      // The first meta that reports a resumed session drops a one-time notice
      // into the transcript, replacing the old status-strip "resumed" label.
      const justResumed = action.data.resumed && !state.resumed;
      return {
        ...state,
        items: justResumed ? [...state.items, { kind: "notice", text: "Conversation resumed" }] : state.items,
        mode: action.data.permissionMode,
        resumed: action.data.resumed,
        model: action.data.model,
        resolvedModel: action.data.resolvedModel,
        effort: action.data.effort,
        appliedEffort: action.data.appliedEffort,
        // Keep previously-known commands when a later meta event omits them.
        slashCommands: action.data.slashCommands ?? state.slashCommands,
      };
    }
    case "turn_complete": {
      // A fallback assistant item is only synthesized when streamed text was
      // never sealed into an assistant_message; carry its reasoning along.
      const items = state.draft
        ? [
            ...state.items,
            { kind: "assistant" as const, text: state.draft, reasoning: state.draftReasoning || undefined },
          ]
        : state.items;
      return { ...state, items, draft: "", draftReasoning: "", working: false };
    }
    case "turn_stopped":
      // The user stopped the turn: a muted line, not an error to retry.
      return { ...state, items: [...state.items, { kind: "notice", text: "Stopped" }], working: false };
    case "error":
      // Retryable errors become transcript items; others stay in the banner.
      if (action.data.canRetry) {
        return {
          ...state,
          items: [
            ...state.items,
            { kind: "session_error", message: action.data.message, errorKind: action.data.kind, canRetry: true },
          ],
          working: false,
        };
      }
      return { ...state, error: { message: action.data.message, kind: action.data.kind }, working: false };
    default:
      return state;
  }
}

/** The name of each permission mode and its rule, shown as the tooltip of the selector and of its options. */
const MODES: Record<PermissionMode, { label: string; description: string }> = {
  manual: {
    label: "Manual",
    description:
      "Claude asks before every change, every kubectl or helm command, every tool of an external MCP server and " +
      "every read of the values of a Secret. " +
      "It asks before reading pod logs too, unless that is turned off in the preferences.",
  },
  acceptEdits: {
    label: "Accept edits",
    description:
      "Claude reads without asking, and creates, updates and patches resources. It asks before everything else: " +
      "a deletion, a restart, a kubectl or helm command that changes something, a tool of an external MCP server, " +
      "the values of a Secret.",
  },
  plan: {
    label: "Plan",
    description:
      "Claude reads without asking, but for the values of a Secret, and changes nothing. It presents a plan, and " +
      "once you approve it, the chat goes back to the mode it was in before.",
  },
  auto: {
    label: "Auto",
    description:
      "Claude reads and changes the cluster without asking, and uses tools of external MCP servers. It still asks " +
      "before a deletion, a kubectl or helm command not known to be safe, and the values of a Secret. " +
      "This mode is not remembered after a restart of Freelens.",
  },
  yolo: {
    label: "YOLO",
    description:
      "Claude never asks, not even before it deletes something or reads the values of a Secret. " +
      "This mode is not remembered after a restart of Freelens.",
  },
};

function modeClassName(mode: PermissionMode): string {
  if (mode === "yolo") return `${styles.modeSelect} ${styles.modeDanger}`;
  if (mode === "auto") return `${styles.modeSelect} ${styles.modeWarning}`;
  return styles.modeSelect;
}

function modeTooltip(mode: PermissionMode): string {
  return `${MODES[mode].label}: ${MODES[mode].description}`;
}

function ToolNotice({ label }: { label: string }) {
  return <div className={styles.toolNotice}>{label}</div>;
}

/**
 * A user prompt bubble. When the prompt carries a timestamp, hovering shows the
 * same "<age> ago (<local date>)" tooltip Freelens uses for a resource's
 * "Created" field, rendered by the host's `DurationAbsoluteTimestamp` (its
 * relative age self-refreshes, so no manual recompute is needed).
 */
function UserBubble({ id, text, timestamp }: { id: string; text: string; timestamp?: string }) {
  return (
    <div className={styles.userBubble} id={timestamp ? id : undefined}>
      {text}
      {timestamp ? (
        <Renderer.Component.Tooltip targetId={id}>
          <Renderer.Component.DurationAbsoluteTimestamp timestamp={timestamp} />
        </Renderer.Component.Tooltip>
      ) : null}
    </div>
  );
}

/**
 * The live "Reasoning" fold shown above the streaming answer. It auto-opens
 * while reasoning is the only content and folds once answer text arrives; once
 * the user toggles it manually, their choice is respected.
 */
function ReasoningFold({ reasoning, hasAnswer }: { reasoning: string; hasAnswer: boolean }) {
  const [override, setOverride] = useState<boolean | null>(null);
  const open = override ?? !hasAnswer;
  const onToggle = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    // Only a user-driven change (differing from the derived state) records a
    // manual override; our own programmatic open/close is a no-op here.
    const next = event.currentTarget.open;
    if (next !== open) setOverride(next);
  };
  return (
    <details className={styles.reasoning} open={open} onToggle={onToggle}>
      <summary className={styles.reasoningSummary}>Reasoning</summary>
      <div className={styles.reasoningBody}>{reasoning}</div>
    </details>
  );
}

// An observer: the shortcut chips and the permission modes read PreferencesStore, which follows the
// preferences page through the host's store sync.
export const ChatView = observer(function ChatView({ clusterId, client }: ChatViewProps) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [input, setInput] = useState("");
  const [epoch, setEpoch] = useState(0);
  const [clearing, setClearing] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [modelSwitchOpen, setModelSwitchOpen] = useState(false);
  const [effortSwitchOpen, setEffortSwitchOpen] = useState(false);
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [defaultResolvedModel, setDefaultResolvedModel] = useState<string | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(atBottom);
  atBottomRef.current = atBottom;
  // A message sent while the old session closes can still reach it, and is lost with it without an error.
  const busy = state.working || clearing;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const slashCommands = [
    ...new Set([...(state.slashCommands ?? []).map((name) => name.replace(/^\//, "")), ...REMOTE_COMMANDS]),
  ];
  // The slash-command autocomplete: active while the draft is a bare `/command`
  // (starts with `/`, no whitespace yet).
  const slashQuery = input.startsWith("/") && !/\s/.test(input) ? input.slice(1).toLowerCase() : null;
  const slashMatches =
    slashQuery !== null ? slashCommands.filter((name) => name.toLowerCase().startsWith(slashQuery)) : [];
  const menuOpen = slashQuery !== null && slashMatches.length > 0 && !menuDismissed;
  const menuSelected = slashMatches.length > 0 ? Math.min(menuIndex, slashMatches.length - 1) : 0;

  const changeInput = (value: string) => {
    setInput(value);
    setMenuDismissed(false);
    setMenuIndex(0);
  };

  const completeCommand = (name: string) => {
    setInput(`/${name}`);
    setMenuDismissed(true);
    setMenuIndex(0);
  };

  /** Put the prompt of a chip into the composer, to be read or changed before it is sent; again takes it out. */
  const pickShortcut = (prompt: string) => {
    setInput(input === prompt ? "" : prompt);
    // A prompt can be a slash command, which needs no completion.
    setMenuDismissed(true);
    textareaRef.current?.focus();
  };

  const sendText = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busyRef.current) return;
    await postMessage(trimmed);
  };

  const postMessage = async (trimmed: string) => {
    try {
      await client.sendMessage(clusterId, trimmed);
    } catch (error) {
      dispatch({
        type: "error",
        data: { message: `Failed to send message: ${String(error)}`, kind: "other" },
      });
    }
  };

  // Live model picker catalog, sourced from the installed Claude Code build so
  // labels show the wire model each alias resolves to and any pinned versions
  // the SDK exposes. Falls back to the static alias list
  // (rendered without a resolved suffix) while loading or on failure. A
  // missing catalog is fetched again when the Switch model dialog opens and
  // when the event stream connects again (to a new bridge after a reload).
  // `generation` drops the answer of a fetch made for a previous cluster.
  const catalog = useRef<{ state: "missing" | "loading" | "loaded"; generation: number }>({
    state: "missing",
    generation: 0,
  });
  const lastCatalogWarning = useRef<string | undefined>(undefined);

  const catalogMissing = (generation: number, reason: string) => {
    if (catalog.current.generation !== generation) return;
    catalog.current.state = "missing";
    // Once per reason: the dialog can be reopened many times on the same failure.
    if (lastCatalogWarning.current === reason) return;
    lastCatalogWarning.current = reason;
    Common.logger.warn(`[for-claude] model list not available, showing the aliases: ${reason}`);
  };

  const loadModels = () => {
    if (catalog.current.state !== "missing") return;
    catalog.current.state = "loading";
    const generation = catalog.current.generation;
    client.getModels(clusterId).then(
      (response) => {
        if (catalog.current.generation !== generation) return;
        if (response.defaultResolvedModel) setDefaultResolvedModel(response.defaultResolvedModel);
        if (response.error || response.models.length === 0) {
          catalogMissing(generation, response.error ?? "the list is empty");
          return;
        }
        catalog.current.state = "loaded";
        lastCatalogWarning.current = undefined;
        setModels(response.models);
      },
      (error: unknown) => catalogMissing(generation, error instanceof Error ? error.message : String(error)),
    );
  };

  useEffect(() => {
    setModels(null);
    setDefaultResolvedModel(undefined);
    loadModels();
    return () => {
      catalog.current = { state: "missing", generation: catalog.current.generation + 1 };
    };
  }, [clusterId, client]);

  useEffect(() => {
    dispatch({ type: "reset" });
    // A prompt handed off by the "Ask Claude" dialog is sent, or left in the
    // composer when a turn is running. Whether one is, a stream says in its
    // first event, `status`, so the prompt waits for that.
    let statusKnown = false;
    const takePrompt = (working: boolean) => {
      const prompt = pendingPrompt.consume();
      if (!prompt) return;
      if (working) setInput((draft) => (draft.trim() ? `${draft}\n\n${prompt}` : prompt));
      else void postMessage(prompt);
    };
    const close = client.streamEvents(clusterId, {
      onOpen: () => {
        statusKnown = false;
        dispatch({ type: "reset" });
        loadModels();
      },
      onEvent: (event) => {
        dispatch(event);
        if (event.type === "status" && !statusKnown) {
          statusKnown = true;
          takePrompt(event.data.state === "working");
        }
      },
    });
    const stopWaiting = reaction(
      () => pendingPrompt.isSet,
      (isSet) => {
        if (isSet && statusKnown) takePrompt(busyRef.current);
      },
    );
    return () => {
      stopWaiting();
      close();
    };
  }, [clusterId, client, epoch]);

  const scrollToEnd = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight });
    lastScrollTop.current = el.scrollTop;
  };

  // Stick-to-bottom: only follow new content when the user is already parked
  // near the bottom; otherwise leave their scroll position alone.
  useEffect(() => {
    if (atBottom) scrollToEnd();
  }, [state.items, state.draft, state.draftReasoning, atBottom]);

  // The code editors get their height after the render that adds them, and the
  // composer and the shortcuts take theirs from the transcript.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) scrollToEnd();
    });
    if (scrollRef.current) observer.observe(scrollRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, []);

  const onTranscriptScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Content that grew since the last scroll leaves a distance too; only a move up is the user's.
    if (distance < 80) setAtBottom(true);
    else if (el.scrollTop < lastScrollTop.current) setAtBottom(false);
    lastScrollTop.current = el.scrollTop;
  };

  const jumpToLatest = () => {
    scrollToEnd();
    setAtBottom(true);
  };

  // Auto-grow the composer textarea from one line up to the cap, then scroll.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = `${Math.min(el.scrollHeight, lineHeight * MAX_TEXTAREA_HEIGHT)}px`;
  }, [input]);

  const newChat = async () => {
    if (clearing) return;
    // At once: the session can take a while to close, and what the user types meanwhile is for the new chat.
    setInput("");
    setClearing(true);
    try {
      await client.disposeSession(clusterId);
      setEpoch((value) => value + 1);
    } catch (error) {
      dispatch({
        type: "error",
        data: { message: `Failed to clear the conversation: ${String(error)}`, kind: "other" },
      });
    } finally {
      setClearing(false);
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    // `/clear` resets the transcript and session id together via New chat.
    if (text === "/clear") {
      await newChat();
      return;
    }
    if (REMOTE_COMMANDS.some((name) => text === `/${name}`)) {
      setInput("");
      setRemoteOpen(true);
      return;
    }
    setInput("");
    await sendText(text);
  };

  // Manual compaction: send the native `/compact` command. Guarded by the button
  // being disabled while a turn is in flight or before any usage has accrued.
  const compact = () => {
    void sendText("/compact");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMenuIndex((index) => (index + 1) % slashMatches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMenuIndex((index) => (index - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      // A command that is already complete is sent.
      const complete = event.key === "Enter" && input === `/${slashMatches[menuSelected]}`;
      if (!complete && (event.key === "Enter" || event.key === "Tab")) {
        event.preventDefault();
        completeCommand(slashMatches[menuSelected]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const stop = () => {
    void client.interrupt(clusterId);
  };

  const retry = () => {
    void client.retry(clusterId).catch((error) => {
      dispatch({
        type: "error",
        data: { message: `Failed to retry: ${String(error)}`, kind: "other" },
      });
    });
  };

  const resolvePermission = (requestId: string, behavior: PermissionBehavior) => {
    void client.resolvePermission(requestId, behavior).catch((error) => {
      dispatch({
        type: "error",
        data: { message: `Failed to resolve approval: ${String(error)}`, kind: "other" },
      });
    });
  };

  const changeMode = (event: ChangeEvent<HTMLSelectElement>) => {
    const mode = event.target.value as PermissionMode;
    void client.setPermissionMode(clusterId, mode).catch((error) => {
      dispatch({
        type: "error",
        data: { message: `Failed to change mode: ${String(error)}`, kind: "other" },
      });
    });
  };

  const changeModel = (value: string | null) => {
    void client.setModel(clusterId, value).catch((error) => {
      dispatch({
        type: "error",
        data: { message: `Failed to change model: ${String(error)}`, kind: "other" },
      });
    });
  };

  const changeEffort = (value: EffortLevel | null) => {
    void client.setEffort(clusterId, value).catch((error) => {
      dispatch({
        type: "error",
        data: { message: `Failed to change effort: ${String(error)}`, kind: "other" },
      });
    });
  };

  const lastIndex = state.items.length - 1;
  // Prefer the live session's own resolution (set once a turn has actually
  // run) over the model catalog's snapshot, so the label can't go stale if
  // the two ever disagree; the catalog value only fills the gap before that.
  const defaultResolved = state.resolvedModel ?? defaultResolvedModel;
  const defaultLabel = defaultResolved ? `Default (${defaultResolved})` : "Default";
  const modelOptions: ModelChoice[] =
    models ?? MODEL_CHOICES.map((value) => ({ value, displayName: value }) satisfies ModelChoice);
  // The command-menu label shows the resolved wire model id for whatever is
  // active — an explicit choice's own resolvedModel (falling back to its raw
  // value for a custom-typed id not in the catalog), or the default's.
  const activeModelResolved = state.model
    ? (modelOptions.find((choice) => choice.value === state.model)?.resolvedModel ?? state.model)
    : defaultResolved;
  const switchModelLabel = activeModelResolved ? `Switch model (${activeModelResolved})...` : "Switch model...";
  // What Claude Code applies can differ from what is selected: a model can lack the level, and a remote client can change it.
  const effort = state.appliedEffort === undefined ? state.effort : state.appliedEffort;
  const effortTitle = effort ? EFFORT_TITLES[effort] : effort === null ? "No effort" : "Default";
  const effortLabel = `Effort (${effortTitle})...`;
  // The badge has the catalog's name of the active model, the default's too;
  // an id that the catalog does not list shows as it is.
  const modelName =
    modelOptions.find((choice) =>
      state.model
        ? choice.value === state.model
        : defaultResolved !== undefined && (choice.resolvedModel ?? choice.value) === defaultResolved,
    )?.displayName ??
    activeModelResolved ??
    "Default";
  const modelTooltip = `Model: ${activeModelResolved ?? "default"}${state.model || !activeModelResolved ? "" : " (default)"}`;
  const effortSource = state.effort ? `${EFFORT_TITLES[state.effort]} selected` : "none selected";
  const effortTooltip = `Effort: ${effortTitle}${state.effort && state.effort === effort ? "" : ` (${effortSource})`}`;
  const openModelSwitch = () => {
    loadModels();
    setModelSwitchOpen(true);
  };

  const preferences = PreferencesStore.getInstanceOrCreate<PreferencesStore>();
  const modes = PERMISSION_MODES.filter(
    (mode) => mode !== "yolo" || preferences.yoloModeEnabled || state.mode === mode,
  );
  const remote: RemoteControlState = state.remote ?? { state: "off" };

  // Quick-prompt chips: the built-ins plus any user-defined entries. They stay while the
  // composer has the prompt of one of them, so that another can be picked instead.
  const showBuiltins = preferences.keepBuiltinShortcuts || !state.items.some((item) => item.kind === "user");
  const shortcuts = [
    ...(showBuiltins ? BUILTIN_PROMPT_SHORTCUTS : []),
    ...parsePromptShortcuts(preferences.promptShortcuts),
  ];
  const showShortcuts =
    !state.working &&
    shortcuts.length > 0 &&
    (input.trim().length === 0 || shortcuts.some((shortcut) => shortcut.prompt === input));

  return (
    <div className={styles.chatView}>
      <div className={styles.transcriptWrap}>
        <div className={styles.transcript} ref={scrollRef} onScroll={onTranscriptScroll}>
          <div className={styles.transcriptContent} ref={contentRef}>
            {state.items.map((item, index) => {
              const key = `${index}-${item.kind}`;
              if (item.kind === "user") {
                return <UserBubble key={key} id={`user-prompt-${index}`} text={item.text} timestamp={item.timestamp} />;
              }
              if (item.kind === "assistant") {
                return (
                  <div key={key} className={styles.assistantBubble}>
                    {item.reasoning ? (
                      <ReasoningFold reasoning={item.reasoning} hasAnswer={item.text.length > 0} />
                    ) : null}
                    <Markdown>{item.text}</Markdown>
                  </div>
                );
              }
              if (item.kind === "tool") {
                return (
                  <ToolCard
                    key={item.callId}
                    toolName={item.toolName}
                    input={item.input}
                    result={item.result}
                    outcome={item.outcome}
                    childCalls={item.children}
                    preparation={item.preparation}
                  />
                );
              }
              if (item.kind === "tool_call") {
                return <ToolNotice key={key} label={`Calling ${item.toolName}...`} />;
              }
              if (item.kind === "notice") {
                return <ToolNotice key={key} label={item.text} />;
              }
              if (item.kind === "local_command") {
                return (
                  <pre key={key} className={styles.localCommand}>
                    {item.content}
                  </pre>
                );
              }
              if (item.kind === "session_error") {
                return (
                  <div key={key} className={styles.errorItem}>
                    <div>{item.message}</div>
                    {item.errorKind === "auth" ? (
                      <div className={styles.errorHint}>
                        Run <code>claude</code> in a terminal to log in, then start a new chat.
                      </div>
                    ) : null}
                    {item.canRetry && index === lastIndex && !busy ? (
                      <button type="button" className={styles.retryButton} onClick={retry}>
                        Retry
                      </button>
                    ) : null}
                  </div>
                );
              }
              if (item.kind === "permission") {
                return (
                  <PermissionDialog
                    key={item.requestId}
                    request={item.request}
                    resolution={item.resolution}
                    onResolve={(behavior) => resolvePermission(item.requestId, behavior)}
                  />
                );
              }
              return <ToolNotice key={key} label={`${item.toolName} returned`} />;
            })}

            {state.draft || state.draftReasoning ? (
              <div className={styles.assistantBubble}>
                {state.draftReasoning ? (
                  <ReasoningFold reasoning={state.draftReasoning} hasAnswer={state.draft.length > 0} />
                ) : null}
                {state.draft ? <Markdown>{state.draft}</Markdown> : null}
              </div>
            ) : null}

            {state.working && !state.draft && !state.draftReasoning ? (
              <div className={styles.thinking} aria-label="Thinking">
                <span />
                <span />
                <span />
              </div>
            ) : null}
          </div>
        </div>
        {!atBottom ? (
          <button type="button" className={styles.jumpButton} onClick={jumpToLatest}>
            Jump to latest
          </button>
        ) : null}
      </div>

      {state.error ? (
        <div className={styles.errorBanner}>
          {state.error.message}
          {state.error.kind === "auth" ? (
            <div className={styles.errorHint}>
              Run <code>claude</code> in a terminal to log in, then start a new chat.
            </div>
          ) : null}
        </div>
      ) : null}

      {showShortcuts ? (
        <div className={styles.shortcuts}>
          {shortcuts.map((shortcut, index) => (
            <button
              key={`${index}-${shortcut.title}`}
              type="button"
              className={styles.chip}
              title={shortcut.prompt}
              aria-pressed={shortcut.prompt === input}
              onClick={() => pickShortcut(shortcut.prompt)}
            >
              {shortcut.title}
            </button>
          ))}
        </div>
      ) : null}

      <div className={styles.composer}>
        <div className={styles.composerText}>
          {menuOpen ? <SlashMenu matches={slashMatches} selected={menuSelected} onSelect={completeCommand} /> : null}
          <textarea
            ref={textareaRef}
            className={styles.input}
            value={input}
            placeholder="Write a message about this cluster..."
            onChange={(event) => changeInput(event.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
          />
        </div>
        <div className={styles.composerControls}>
          <div className={styles.composerLeft}>
            <CommandMenu
              commands={slashCommands}
              compactDisabled={busy || !state.usage}
              onCommand={(name) => {
                completeCommand(name);
                textareaRef.current?.focus();
              }}
              onUsage={() => setUsageOpen(true)}
              onSwitchModel={openModelSwitch}
              switchModelLabel={switchModelLabel}
              onEffort={() => setEffortSwitchOpen(true)}
              effortLabel={effortLabel}
              onRemoteControl={() => setRemoteOpen(true)}
              onClearConversation={() => void newChat()}
              onCompact={compact}
            />
            {state.context ? (
              <ContextDonut percentage={state.context.percentage} onClick={() => setContextOpen(true)} />
            ) : null}
            {state.limits ? <LimitsDonut limits={state.limits} onClick={() => setUsageOpen(true)} /> : null}
            <button
              type="button"
              className={`${styles.badge} ${styles.modelBadge}`}
              onClick={openModelSwitch}
              title={modelTooltip}
              aria-label={`Model: ${modelName}`}
            >
              {modelName}
            </button>
            <button
              type="button"
              className={styles.badge}
              onClick={() => setEffortSwitchOpen(true)}
              title={effortTooltip}
              aria-label={`Effort: ${effortTitle}`}
            >
              {effortTitle}
            </button>
            {remote.state !== "off" || remote.error ? (
              <button
                type="button"
                className={styles.badge}
                onClick={() => setRemoteOpen(true)}
                title={
                  remote.error ?? (remote.state === "connected" ? "Connected to claude.ai" : "Connecting to claude.ai")
                }
              >
                {remote.error ? "Remote failed" : remote.state === "connected" ? "Remote" : "Remote..."}
              </button>
            ) : null}
          </div>
          <div className={styles.composerRight}>
            <select
              className={modeClassName(state.mode)}
              value={state.mode}
              onChange={changeMode}
              title={modeTooltip(state.mode)}
              aria-label="Permission mode"
            >
              {modes.map((mode) => (
                <option key={mode} value={mode} title={modeTooltip(mode)}>
                  {MODES[mode].label}
                </option>
              ))}
            </select>
            <div className={styles.namespaces}>
              <NamespaceSelectFilter id="freelens-for-claude-namespaces" />
            </div>
            <button
              type="button"
              className={styles.sendButton}
              onClick={() => (state.working ? stop() : void send())}
              disabled={clearing || (!state.working && input.trim().length === 0)}
              aria-label={state.working ? "Stop" : "Send"}
            >
              <Icon material={state.working ? "stop" : "send"} small />
            </button>
          </div>
        </div>
      </div>

      {remoteOpen ? (
        <RemoteDialog
          remote={remote}
          onSwitch={(enabled) => client.setRemoteControl(clusterId, enabled)}
          onClose={() => setRemoteOpen(false)}
        />
      ) : null}
      {usageOpen ? <UsageDialog clusterId={clusterId} client={client} onClose={() => setUsageOpen(false)} /> : null}
      {contextOpen ? (
        <ContextDialog clusterId={clusterId} client={client} onClose={() => setContextOpen(false)} />
      ) : null}
      {modelSwitchOpen ? (
        <ModelDialog
          models={modelOptions}
          current={state.model}
          defaultLabel={defaultLabel}
          onSelect={changeModel}
          onClose={() => setModelSwitchOpen(false)}
        />
      ) : null}
      {effortSwitchOpen ? (
        <EffortDialog
          current={state.effort}
          applied={state.appliedEffort}
          onSelect={changeEffort}
          onClose={() => setEffortSwitchOpen(false)}
        />
      ) : null}
    </div>
  );
});
