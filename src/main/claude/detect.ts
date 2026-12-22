/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * The oldest Claude Code the extension runs. Older ones cannot take the
 * settings of a session over stdin (`settingsDelivery: "initialize"`), only on
 * the command line, where every user of the machine can read them.
 */
export const MINIMUM_CLAUDE_CODE_VERSION = "2.1.327";

/** Outcome of locating and validating the user's Claude Code installation. */
export interface DetectionResult {
  found: boolean;
  path?: string;
  /** Set with `found: false` too, when the installation is too old. */
  version?: string;
  error?: string;
}

/** How long to wait for `claude --version` before giving up. */
const VERSION_TIMEOUT_MS = 5000;

/**
 * Injectable seams so the search order can be unit tested without touching the
 * real filesystem, PATH, or child processes.
 */
export interface DetectDeps {
  env: NodeJS.ProcessEnv;
  /** Resolve to the file's absolute path if it exists and is executable. */
  isExecutable: (path: string) => Promise<boolean>;
  /** Run `claude --version`; resolve stdout or reject. */
  runVersion: (path: string) => Promise<string>;
}

const defaultIsExecutable = async (path: string): Promise<boolean> => {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const defaultRunVersion = async (path: string): Promise<string> => {
  const { stdout } = await execFileAsync(path, ["--version"], {
    timeout: VERSION_TIMEOUT_MS,
    windowsHide: true,
  });
  return stdout;
};

function defaultDeps(): DetectDeps {
  return {
    env: process.env,
    isExecutable: defaultIsExecutable,
    runVersion: defaultRunVersion,
  };
}

/** Parse a semantic-ish version out of `claude --version` output. */
export function parseVersion(output: string): string | undefined {
  const match = output.match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
  return match ? match[0] : undefined;
}

/**
 * Whether a version is at least the minimum. An unknown version passes: an old
 * Claude Code then fails at startup and still gets no settings on its command line.
 */
export function isSupportedVersion(version: string | undefined): boolean {
  if (!version) return true;
  const actual = version.split(/[-+]/)[0].split(".").map(Number);
  const minimum = MINIMUM_CLAUDE_CODE_VERSION.split(".").map(Number);
  for (const [index, part] of minimum.entries()) {
    if (actual[index] !== part) return actual[index] > part;
  }
  return true;
}

/** The result for a Claude Code that runs: found, or too old to use. */
function resultForVersion(path: string, output: string): DetectionResult {
  const version = parseVersion(output);
  if (isSupportedVersion(version)) return { found: true, path, version };
  return {
    found: false,
    path,
    version,
    error: `Claude Code ${version} at "${path}" is too old. The extension needs ${MINIMUM_CLAUDE_CODE_VERSION} or newer.`,
  };
}

const isWindows = process.platform === "win32";
const executableName = isWindows ? "claude.cmd" : "claude";

/**
 * Build the ordered list of candidate paths to probe:
 * 1. `CLAUDE_CODE_PATH` override,
 * 2. every `PATH` entry,
 * 3. well-known install locations.
 */
export function candidatePaths(env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  const push = (path: string | undefined) => {
    if (path && !candidates.includes(path)) candidates.push(path);
  };

  push(env.CLAUDE_CODE_PATH);

  const pathEntries = (env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const entry of pathEntries) {
    push(join(entry, executableName));
  }

  const home = homedir();
  const wellKnown = [
    join(home, ".local", "bin", "claude"),
    join(home, ".claude", "local", "claude"),
    join(home, ".npm-global", "bin", "claude"),
    join(home, ".pnpm", "claude"),
    "/usr/local/bin/claude",
    "/opt/homebrew/bin/claude",
  ];
  for (const path of wellKnown) push(path);

  return candidates;
}

/**
 * Locate the user's Claude Code binary and read its version. Never throws;
 * failures are reported through the returned `DetectionResult`.
 *
 * When `overridePath` is set (the `claudeCodePath` preference), detection
 * validates exactly that path and reports its failure as the error, rather than
 * falling through to auto-detection: a misconfigured override must be visible.
 */
export async function detectClaudeCode(
  overrides: Partial<DetectDeps> = {},
  overridePath?: string,
): Promise<DetectionResult> {
  const deps = { ...defaultDeps(), ...overrides };

  const trimmedOverride = overridePath?.trim();
  if (trimmedOverride) {
    if (!(await deps.isExecutable(trimmedOverride))) {
      return {
        found: false,
        path: trimmedOverride,
        error: `The configured Claude Code path "${trimmedOverride}" is not an executable file.`,
      };
    }
    try {
      const output = await deps.runVersion(trimmedOverride);
      return resultForVersion(trimmedOverride, output);
    } catch {
      return {
        found: false,
        path: trimmedOverride,
        error: `Could not run \`claude --version\` at the configured path "${trimmedOverride}".`,
      };
    }
  }

  const candidates = candidatePaths(deps.env);
  let firstFoundPath: string | undefined;
  let outdated: DetectionResult | undefined;

  for (const candidate of candidates) {
    if (!(await deps.isExecutable(candidate))) continue;
    firstFoundPath = firstFoundPath ?? candidate;
    try {
      const output = await deps.runVersion(candidate);
      const result = resultForVersion(candidate, output);
      if (result.found) return result;
      // Too old; a later candidate can be a newer install.
      outdated = outdated ?? result;
    } catch {
      // The file exists but did not run; keep searching in case a later
      // candidate is a working install.
    }
  }

  if (outdated) return outdated;

  if (firstFoundPath) {
    return {
      found: false,
      path: firstFoundPath,
      error: "Found a Claude Code binary but could not run `claude --version`.",
    };
  }

  return {
    found: false,
    error: "Claude Code was not found on PATH or in well-known install locations.",
  };
}
