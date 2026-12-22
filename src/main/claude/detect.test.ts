/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { delimiter } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  candidatePaths,
  detectClaudeCode,
  isSupportedVersion,
  MINIMUM_CLAUDE_CODE_VERSION,
  parseVersion,
} from "./detect";

describe("parseVersion", () => {
  it("extracts a semantic version from CLI output", () => {
    expect(parseVersion("1.2.3 (Claude Code)")).toBe("1.2.3");
    expect(parseVersion("claude 0.3.204")).toBe("0.3.204");
    expect(parseVersion("2.0.0-beta.1")).toBe("2.0.0-beta.1");
  });

  it("returns undefined when no version is present", () => {
    expect(parseVersion("no version here")).toBeUndefined();
  });
});

describe("isSupportedVersion", () => {
  it("compares the parts as numbers", () => {
    expect(isSupportedVersion(MINIMUM_CLAUDE_CODE_VERSION)).toBe(true);
    for (const version of ["2.1.328", "2.1.1000", "2.2.0", "3.0.0", "2.1.355-beta.1"]) {
      expect(isSupportedVersion(version)).toBe(true);
    }
    for (const version of ["2.1.326", "2.1.99", "2.0.400", "1.9.999"]) {
      expect(isSupportedVersion(version)).toBe(false);
    }
  });

  it("lets an unknown version pass", () => {
    expect(isSupportedVersion(undefined)).toBe(true);
  });
});

describe("candidatePaths", () => {
  it("puts the CLAUDE_CODE_PATH override first", () => {
    const paths = candidatePaths({ CLAUDE_CODE_PATH: "/custom/claude", PATH: "/usr/bin" });
    expect(paths[0]).toBe("/custom/claude");
  });

  it("includes an entry per PATH directory", () => {
    const paths = candidatePaths({ PATH: ["/a", "/b"].join(delimiter) });
    expect(paths.some((p) => p.includes("/a"))).toBe(true);
    expect(paths.some((p) => p.includes("/b"))).toBe(true);
  });
});

describe("detectClaudeCode", () => {
  it("returns the first candidate that runs --version", async () => {
    const isExecutable = vi.fn(async (path: string) => path === "/custom/claude");
    const runVersion = vi.fn(async () => "2.5.0");

    const result = await detectClaudeCode({
      env: { CLAUDE_CODE_PATH: "/custom/claude", PATH: "" },
      isExecutable,
      runVersion,
    });

    expect(result).toEqual({ found: true, path: "/custom/claude", version: "2.5.0" });
    expect(runVersion).toHaveBeenCalledOnce();
  });

  it("reports not-found with an error when nothing is executable", async () => {
    const result = await detectClaudeCode({
      env: { PATH: "/usr/bin" },
      isExecutable: async () => false,
      runVersion: async () => "",
    });

    expect(result.found).toBe(false);
    expect(result.error).toBeDefined();
  });

  it("keeps searching when a found binary fails to run", async () => {
    const isExecutable = vi.fn(async () => true);
    const runVersion = vi.fn(async (path: string) => {
      if (path === "/custom/claude") throw new Error("not runnable");
      return "3.0.0";
    });

    const result = await detectClaudeCode({
      env: { CLAUDE_CODE_PATH: "/custom/claude", PATH: "/usr/bin" },
      isExecutable,
      runVersion,
    });

    expect(result.found).toBe(true);
    expect(result.version).toBe("3.0.0");
  });

  it("reports a Claude Code that is too old, with both versions", async () => {
    const result = await detectClaudeCode({
      env: { CLAUDE_CODE_PATH: "/custom/claude", PATH: "" },
      isExecutable: async (path) => path === "/custom/claude",
      runVersion: async () => "2.1.326 (Claude Code)",
    });

    expect(result).toMatchObject({ found: false, path: "/custom/claude", version: "2.1.326" });
    expect(result.error).toContain("2.1.326");
    expect(result.error).toContain(MINIMUM_CLAUDE_CODE_VERSION);
  });

  it("prefers a later install that is new enough to an old one", async () => {
    const result = await detectClaudeCode({
      env: { CLAUDE_CODE_PATH: "/custom/claude", PATH: "/usr/bin" },
      isExecutable: async () => true,
      runVersion: async (path) => (path === "/custom/claude" ? "2.1.0" : "2.1.355"),
    });

    expect(result).toMatchObject({ found: true, version: "2.1.355" });
  });

  it("reports an override that is too old instead of looking further", async () => {
    const result = await detectClaudeCode(
      { env: { PATH: "/usr/bin" }, isExecutable: async () => true, runVersion: async () => "2.1.0" },
      "/opt/claude",
    );

    expect(result).toMatchObject({ found: false, path: "/opt/claude", version: "2.1.0" });
  });

  it("uses the explicit override path when set and never falls back to auto-detection", async () => {
    const isExecutable = vi.fn(async (path: string) => path === "/opt/claude");
    const runVersion = vi.fn(async () => "4.0.0");

    const result = await detectClaudeCode({ env: { PATH: "/usr/bin" }, isExecutable, runVersion }, "/opt/claude");

    expect(result).toEqual({ found: true, path: "/opt/claude", version: "4.0.0" });
    // Only the override was probed, not any PATH candidate.
    expect(isExecutable).toHaveBeenCalledTimes(1);
    expect(isExecutable).toHaveBeenCalledWith("/opt/claude");
  });

  it("reports the override as the error instead of silently skipping it", async () => {
    const result = await detectClaudeCode(
      { env: { PATH: "/usr/bin" }, isExecutable: async () => false, runVersion: async () => "" },
      "/bad/claude",
    );

    expect(result.found).toBe(false);
    expect(result.path).toBe("/bad/claude");
    expect(result.error).toContain("/bad/claude");
  });

  it("reports an override that exists but cannot run", async () => {
    const result = await detectClaudeCode(
      {
        env: { PATH: "/usr/bin" },
        isExecutable: async () => true,
        runVersion: async () => {
          throw new Error("nope");
        },
      },
      "/opt/claude",
    );

    expect(result.found).toBe(false);
    expect(result.path).toBe("/opt/claude");
    expect(result.error).toContain("claude --version");
  });
});
