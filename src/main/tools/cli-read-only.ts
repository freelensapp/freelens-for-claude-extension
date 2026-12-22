/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Tells the kubectl and helm calls that only read the cluster from all others,
// so that the modes that accept reads can run them without an approval. It is
// an allowlist of commands and of flags: a call with anything it does not know
// is not a read, and the user is asked or the call is refused. A flag matters
// as much as the command: `kubectl get` alone can read a local file (`-f`,
// `-o jsonpath-file=`), GET any path of the API server, a service proxy
// included (`--raw`), or send the user's credentials elsewhere (`--server`).

interface CliReadRules {
  /** Commands, one or two words, that only read. */
  commands: ReadonlySet<string>;
  /** Long flags, with or without a value; `--output` is checked by its value too. */
  longFlags: ReadonlySet<string>;
  /** Short flags without a value. */
  shortSwitches: ReadonlySet<string>;
  /** Short flags with a value, which may follow in the same argument (`-nkube-system`). */
  shortValueFlags: ReadonlySet<string>;
  /** The values of `-o` that print the output and read no file. */
  output: RegExp;
}

const KUBECTL_RULES: CliReadRules = {
  commands: new Set([
    "api-resources",
    "api-versions",
    "auth can-i",
    "auth whoami",
    "describe",
    "events",
    "explain",
    "get",
    "logs",
    "rollout history",
    "rollout status",
    "top node",
    "top nodes",
    "top pod",
    "top pods",
    "version",
  ]),
  longFlags: new Set([
    "--all-containers",
    "--all-namespaces",
    "--api-group",
    "--api-version",
    "--chunk-size",
    "--client",
    "--container",
    "--containers",
    "--field-selector",
    "--for",
    "--ignore-not-found",
    "--label-columns",
    "--limit-bytes",
    "--list",
    "--max-log-requests",
    "--namespace",
    "--namespaced",
    "--no-headers",
    "--output",
    "--prefix",
    "--previous",
    "--recursive",
    "--request-timeout",
    "--revision",
    "--selector",
    "--show-events",
    "--show-kind",
    "--show-labels",
    "--show-managed-fields",
    "--since",
    "--since-time",
    "--sort-by",
    "--subresource",
    "--sum",
    "--tail",
    "--timeout",
    "--timestamps",
    "--types",
    "--verbs",
  ]),
  shortSwitches: new Set(["-A", "-p"]),
  shortValueFlags: new Set(["-L", "-c", "-l", "-n", "-o"]),
  output:
    /^(json|yaml|wide|name|plaintext|plaintext-openapiv2|(jsonpath|jsonpath-as-json|custom-columns|go-template)=.*)$/,
};

const HELM_RULES: CliReadRules = {
  commands: new Set([
    "get all",
    "get hooks",
    "get manifest",
    "get metadata",
    "get notes",
    "get values",
    "history",
    "list",
    "ls",
    "status",
    "version",
  ]),
  longFlags: new Set([
    "--all",
    "--all-namespaces",
    "--date",
    "--deployed",
    "--failed",
    "--filter",
    "--max",
    "--namespace",
    "--no-headers",
    "--offset",
    "--output",
    "--pending",
    "--reverse",
    "--revision",
    "--selector",
    "--short",
    "--superseded",
    "--time-format",
    "--uninstalled",
    "--uninstalling",
  ]),
  shortSwitches: new Set(["-A", "-a", "-d", "-q", "-r"]),
  shortValueFlags: new Set(["-l", "-m", "-n", "-o"]),
  output: /^(json|yaml|table)$/,
};

const RULES: Record<string, CliReadRules> = {
  freelens_kubectl: KUBECTL_RULES,
  freelens_helm: HELM_RULES,
};

/** Whether the argument at `index`, which starts with a dash, is a flag of a read. */
function isReadFlag(rules: CliReadRules, args: readonly string[], index: number): boolean {
  const arg = args[index];
  const isOutput = (value: string | undefined) => value !== undefined && rules.output.test(value);
  if (arg.startsWith("--")) {
    const separator = arg.indexOf("=");
    const name = separator < 0 ? arg : arg.slice(0, separator);
    if (!rules.longFlags.has(name)) return false;
    if (name !== "--output") return true;
    return isOutput(separator < 0 ? args[index + 1] : arg.slice(separator + 1));
  }
  if (rules.shortSwitches.has(arg)) return true;
  const name = arg.slice(0, 2);
  if (!rules.shortValueFlags.has(name)) return false;
  if (name !== "-o") return true;
  return isOutput(arg.length === 2 ? args[index + 1] : arg.slice(2).replace(/^=/, ""));
}

/**
 * Whether a `freelens_kubectl` or `freelens_helm` call only reads. The command
 * has to come first. Every argument with a dash is taken for a flag, also where
 * the binary would take it for a value, which can only make a read a non-read.
 */
export function isReadOnlyCliCall(toolName: string, input: Record<string, unknown>): boolean {
  const rules = Object.hasOwn(RULES, toolName) ? RULES[toolName] : undefined;
  const args = input.args;
  if (!rules || !Array.isArray(args) || !args.every((arg): arg is string => typeof arg === "string")) return false;
  if (!rules.commands.has(args[0]) && !rules.commands.has(`${args[0]} ${args[1]}`)) return false;
  return args.every((arg, index) => !arg.startsWith("-") || isReadFlag(rules, args, index));
}
