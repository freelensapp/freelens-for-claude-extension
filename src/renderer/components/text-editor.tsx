/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Renderer } from "@freelensapp/extensions";
import styles from "./text-editor.module.scss";

const { MonacoEditor } = Renderer.Component;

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
export function TextEditor({ id, label, language, value, onChange, height }: TextEditorProps) {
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
