/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import { useState } from "react";
import { basePromptToStore, CLUSTER_NAME_PLACEHOLDER, DEFAULT_BASE_PROMPT } from "../../common/base-prompt";
import {
  MIN_AUTO_COMPACT_WINDOW,
  MIN_IDLE_COMPACTION_TOKENS,
  normalizeAutoCompactWindow,
  normalizeIdleCompactionTokens,
  PreferencesStore,
} from "../../common/preferences-store";
import { MODEL_CHOICES } from "../../common/protocol";
import styles from "./preferences.module.scss";

import type { ChangeEvent } from "react";

const { Input, MonacoEditor, Switch, SubTitle } = Renderer.Component;

function store(): PreferencesStore {
  return PreferencesStore.getInstanceOrCreate<PreferencesStore>();
}

/** The auto-compact window as the input shows it: empty for the one of Claude Code. */
function windowText(tokens: number): string {
  return tokens > 0 ? String(tokens) : "";
}

interface TextEditorProps {
  id: string;
  /** The accessible name; the title above the editor is not tied to it. */
  label: string;
  language: "json" | "plaintext";
  value: string;
  onChange: (value: string) => void;
  height: number;
}

/** A field of several lines in the host's editor, laid out as in the host's "Debug pod" dialog. */
function TextEditor({ id, label, language, value, onChange, height }: TextEditorProps) {
  return (
    <MonacoEditor
      // Names the text model, which outlives the editor, so that opening the page again reuses it.
      id={`for-claude-preferences-${id}`}
      // The host types only the languages it adds to Monaco; without one it falls back to YAML.
      language={language as "json"}
      className={styles.editor}
      // The `flex: 1` of the host's editor would override the height in the column of a field.
      style={{ height, flex: "none" }}
      options={{
        ariaLabel: label,
        lineNumbers: "off",
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        // Lets the page scroll on once the editor has nothing more to scroll.
        scrollbar: { alwaysConsumeMouseWheel: false },
        wordWrap: language === "plaintext" ? "on" : "off",
      }}
      value={value}
      onChange={onChange}
    />
  );
}

/** The preferences page body: all Freelens for Claude settings. */
export function PreferencesInput() {
  const prefs = store();
  const [claudeCodePath, setClaudeCodePath] = useState(prefs.claudeCodePath);
  const [defaultModel, setDefaultModel] = useState(prefs.defaultModel);
  const [basePromptEnabled, setBasePromptEnabled] = useState(prefs.basePromptEnabled);
  const [basePrompt, setBasePrompt] = useState(prefs.basePrompt || DEFAULT_BASE_PROMPT);
  const [customAgentRules, setCustomAgentRules] = useState(prefs.customAgentRules);
  const [podLogsRequireApproval, setPodLogsRequireApproval] = useState(prefs.podLogsRequireApproval);
  const [podLogsTailLines, setPodLogsTailLines] = useState(String(prefs.podLogsTailLines));
  const [mcpEnabled, setMcpEnabled] = useState(prefs.mcpEnabled);
  const [mcpConfiguration, setMcpConfiguration] = useState(prefs.mcpConfiguration);
  const [subagentsEnabled, setSubagentsEnabled] = useState(prefs.subagentsEnabled);
  const [yoloModeEnabled, setYoloModeEnabled] = useState(prefs.yoloModeEnabled);
  const [autoCompactWindow, setAutoCompactWindow] = useState(windowText(prefs.autoCompactWindow));
  const [idleCompactionEnabled, setIdleCompactionEnabled] = useState(prefs.idleCompactionEnabled);
  const [idleCompactionTokens, setIdleCompactionTokens] = useState(String(prefs.idleCompactionTokens));
  const [promptShortcuts, setPromptShortcuts] = useState(prefs.promptShortcuts);

  const onPathChange = (value: string) => {
    setClaudeCodePath(value);
    prefs.claudeCodePath = value.trim();
  };

  const onModelChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    setDefaultModel(value);
    prefs.defaultModel = value;
  };

  const onBasePromptEnabledChange = (checked: boolean) => {
    setBasePromptEnabled(checked);
    prefs.basePromptEnabled = checked;
  };

  const onBasePromptChange = (value: string) => {
    setBasePrompt(value);
    prefs.basePrompt = basePromptToStore(value);
  };

  const onRulesChange = (value: string) => {
    setCustomAgentRules(value);
    prefs.customAgentRules = value;
  };

  const onApprovalChange = (checked: boolean) => {
    setPodLogsRequireApproval(checked);
    prefs.podLogsRequireApproval = checked;
  };

  const onTailLinesChange = (value: string) => {
    setPodLogsTailLines(value);
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed > 0) prefs.podLogsTailLines = parsed;
  };

  const onMcpEnabledChange = (checked: boolean) => {
    setMcpEnabled(checked);
    prefs.mcpEnabled = checked;
  };

  const onMcpConfigurationChange = (value: string) => {
    setMcpConfiguration(value);
    prefs.mcpConfiguration = value;
  };

  const onSubagentsEnabledChange = (checked: boolean) => {
    setSubagentsEnabled(checked);
    prefs.subagentsEnabled = checked;
  };

  const onYoloModeEnabledChange = (checked: boolean) => {
    setYoloModeEnabled(checked);
    prefs.yoloModeEnabled = checked;
  };

  const onAutoCompactWindowBlur = () => {
    // Only on blur: every number passes values below the lowest one while it is typed.
    const tokens = normalizeAutoCompactWindow(Number.parseInt(autoCompactWindow, 10));
    setAutoCompactWindow(windowText(tokens));
    prefs.autoCompactWindow = tokens;
  };

  const onIdleCompactionEnabledChange = (checked: boolean) => {
    setIdleCompactionEnabled(checked);
    prefs.idleCompactionEnabled = checked;
  };

  const onIdleCompactionTokensBlur = () => {
    // Only on blur, as above.
    const tokens = normalizeIdleCompactionTokens(Number.parseInt(idleCompactionTokens, 10));
    setIdleCompactionTokens(String(tokens));
    prefs.idleCompactionTokens = tokens;
  };

  const onPromptShortcutsChange = (value: string) => {
    setPromptShortcuts(value);
    prefs.promptShortcuts = value;
  };

  return (
    <section className={styles.preferences}>
      <div className={styles.field}>
        <SubTitle title="Claude Code executable path" />
        <Input theme="round-black" value={claudeCodePath} onChange={onPathChange} className={styles.mono} />
        <div className={styles.hint}>Absolute path to the claude binary. Leave empty to auto-detect.</div>
      </div>

      <div className={styles.field}>
        <SubTitle title="Default model" />
        <select className={styles.select} value={defaultModel} onChange={onModelChange}>
          <option value="">Default</option>
          {MODEL_CHOICES.map((model) => (
            <option key={model} value={model}>
              {model}
            </option>
          ))}
        </select>
        <div className={styles.hint}>Used for clusters that have not picked a model in the chat.</div>
      </div>

      <div className={styles.field}>
        <SubTitle title="Custom agent rules" />
        <TextEditor
          id="rules"
          label="Custom agent rules"
          language="plaintext"
          value={customAgentRules}
          onChange={onRulesChange}
          height={100}
        />
        <div className={styles.hint}>Extra rules appended to the system prompt at the start of every new session.</div>
      </div>

      <div className={styles.field}>
        <Switch checked={podLogsRequireApproval} onChange={onApprovalChange}>
          Require approval before reading pod logs
        </Switch>
        <div className={styles.hint}>
          Pod logs can contain secrets or personal data. When enabled, the agent asks for confirmation before reading
          container logs in the Manual mode; the other modes never ask before a read.
        </div>
      </div>

      <div className={styles.field}>
        <Switch checked={yoloModeEnabled} onChange={onYoloModeEnabledChange}>
          Offer the YOLO mode
        </Switch>
        <div className={styles.hint}>
          Adds a permission mode to the chat in which the agent never asks, not even before it deletes something. Text
          in logs or resources can mislead the agent, and nothing stops it then. Turning this off returns every chat in
          the YOLO mode to Manual.
        </div>
      </div>

      <div className={styles.field}>
        <SubTitle title="Default tail lines" />
        <Input
          theme="round-black"
          type="number"
          value={podLogsTailLines}
          onChange={onTailLinesChange}
          className={styles.number}
        />
        <div className={styles.hint}>Lines read from the end of the log when the agent does not request an amount.</div>
      </div>

      <div className={styles.field}>
        <Switch checked={mcpEnabled} onChange={onMcpEnabledChange}>
          Enable MCP servers
        </Switch>
        <div className={styles.hint}>
          Extra MCP servers are started with each new session and their tools require approval, except in the Auto and
          YOLO modes, and are refused in the Auto read-only mode.
        </div>
      </div>

      <div className={mcpEnabled ? styles.field : `${styles.field} ${styles.dimmed}`}>
        <SubTitle title="MCP JSON configuration" />
        <TextEditor
          id="mcp"
          label="MCP JSON configuration"
          language="json"
          value={mcpConfiguration}
          onChange={onMcpConfigurationChange}
          height={180}
        />
        <div className={styles.hint}>
          Claude Desktop format: an mcpServers object with command/args or url entries. Applied at the next new chat.
        </div>
      </div>

      <div className={styles.field}>
        <Switch checked={subagentsEnabled} onChange={onSubagentsEnabledChange}>
          Enable analysis subagent
        </Switch>
        <div className={styles.hint}>
          Lets Claude delegate deep read-only investigations to a separate context. Applied at the next new chat.
        </div>
      </div>

      <div className={styles.field}>
        <SubTitle title="Auto-compact window" />
        <Input
          theme="round-black"
          type="number"
          // No `min`: the host validates an empty input as 0, so `auto` would show as an invalid number.
          step={10_000}
          placeholder="auto"
          value={autoCompactWindow}
          onChange={setAutoCompactWindow}
          onBlur={onAutoCompactWindowBlur}
          className={styles.number}
        />
        <div className={styles.hint}>
          Context size, in tokens, near which Claude Code replaces the conversation with a summary. Leave empty for the
          size Claude Code picks for the model. The lowest value is {MIN_AUTO_COMPACT_WINDOW}. Applied at the next new
          chat.
        </div>
      </div>

      <div className={styles.field}>
        <Switch checked={idleCompactionEnabled} onChange={onIdleCompactionEnabledChange}>
          Compact idle conversations
        </Switch>
        <div className={styles.hint}>
          Replaces a long conversation with a summary after about an hour without a message, shortly before its prompt
          cache expires, so that your next message costs less. Works only with the one-hour prompt cache, which Claude
          Code uses on a Claude subscription.
        </div>
      </div>

      <div className={idleCompactionEnabled ? styles.field : `${styles.field} ${styles.dimmed}`}>
        <SubTitle title="Idle compaction threshold" />
        <Input
          theme="round-black"
          type="number"
          min={MIN_IDLE_COMPACTION_TOKENS}
          step={10_000}
          value={idleCompactionTokens}
          onChange={setIdleCompactionTokens}
          onBlur={onIdleCompactionTokensBlur}
          className={styles.number}
        />
        <div className={styles.hint}>
          Context size, in tokens, from which an idle conversation is compacted. The lowest value is{" "}
          {MIN_IDLE_COMPACTION_TOKENS}.
        </div>
      </div>

      <div className={styles.field}>
        <SubTitle title="Prompt shortcuts" />
        <TextEditor
          id="shortcuts"
          label="Prompt shortcuts"
          language="json"
          value={promptShortcuts}
          onChange={onPromptShortcutsChange}
          height={100}
        />
        <div className={styles.hint}>
          JSON array of {'{ "title", "prompt" }'} shown as chips above the message input.
        </div>
      </div>

      <div className={styles.field}>
        <Switch checked={basePromptEnabled} onChange={onBasePromptEnabledChange}>
          Change the base prompt
        </Switch>
        <div className={styles.hint}>
          The base prompt tells the agent how to use the tools of this extension. A changed one is not updated with the
          extension; for instructions of your own, the custom agent rules are the better place. Applied at the next new
          chat.
        </div>
      </div>

      {basePromptEnabled ? (
        <div className={styles.field}>
          <SubTitle title="Base prompt" />
          <TextEditor
            id="base-prompt"
            label="Base prompt"
            language="plaintext"
            value={basePrompt}
            onChange={onBasePromptChange}
            height={180}
          />
          <div className={styles.hint}>
            Added to the system prompt of Claude Code in every chat; {CLUSTER_NAME_PLACEHOLDER} stands for the name of
            the cluster. Clear it to return to the default. It only guides the agent: what may run is decided by the
            permission mode.
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** A discreet fine-print disclaimer shown in the preferences hint slot. */
export function PreferencesHint() {
  return (
    <span className={styles.hint}>
      Community project — not affiliated with or endorsed by Anthropic. Claude is a trademark of Anthropic, PBC.
    </span>
  );
}
