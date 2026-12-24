# @freelensapp/for-claude-extension

[![Home](https://img.shields.io/badge/%F0%9F%8F%A0-freelens.app-02a7a0)](https://freelens.app)
[![GitHub](https://img.shields.io/github/stars/freelensapp/freelens-for-claude-extension?style=flat&label=GitHub%20%E2%AD%90)](https://github.com/freelensapp/freelens-for-claude-extension)
[![Release](https://img.shields.io/github/v/release/freelensapp/freelens-for-claude-extension?display_name=tag&sort=semver)](https://github.com/freelensapp/freelens-for-claude-extension/releases)
[![npm](https://img.shields.io/npm/v/@freelensapp/for-claude-extension.svg)](https://www.npmjs.com/package/@freelensapp/for-claude-extension)
[![Unit tests](https://github.com/freelensapp/freelens-for-claude-extension/actions/workflows/unit-tests.yaml/badge.svg?branch=main)](https://github.com/freelensapp/freelens-for-claude-extension/actions/workflows/unit-tests.yaml)
[![Integration tests](https://github.com/freelensapp/freelens-for-claude-extension/actions/workflows/integration-tests.yaml/badge.svg?branch=main)](https://github.com/freelensapp/freelens-for-claude-extension/actions/workflows/integration-tests.yaml)
[![Trunk Check](https://github.com/freelensapp/freelens-for-claude-extension/actions/workflows/trunk-check.yaml/badge.svg?branch=main)](https://github.com/freelensapp/freelens-for-claude-extension/actions/workflows/trunk-check.yaml)

## Overview

Freelens for Claude embeds a Claude-powered chat directly in Freelens, with
one conversation per cluster. Claude answers questions about the selected
cluster and can act on it — but only through a set of typed,
permission-gated Kubernetes tools, never through an unrestricted shell.

- Ask about the whole cluster in the chat, or about one object from its menu.
- Choose how much Claude may do without asking, from reads only to everything
  but deletions.
- Follow a chat and answer its approvals from your phone, with
  [Remote Control](#remote-control).

[Video Demo](https://github.com/user-attachments/assets/c34d09ea-a2f9-40ae-a75c-20a3453cda7d)

Unlike
[freelens-ai-extension](https://github.com/freelensapp/freelens-ai-extension),
this extension is a frontend to **your own Claude Code installation**. There
is no provider selection and no API key to store: the extension spawns the
Claude Code binary already installed on your machine and inherits whatever
authentication it uses. Billing is whatever your Claude Code uses — a Claude
subscription or API usage — and the extension never sees your credentials.

This is a community project, not an official Anthropic product. The name
"Freelens for Claude" uses the "Claude" trademark nominatively to describe
what the extension works with; it does not imply endorsement by or
affiliation with Anthropic.

## Requirements

- **Freelens >= 2.2.0.** The extension uses the Freelens v2 extension API
  and does not load in an earlier release. Its continuous integration
  installs and smoke-tests it against a Freelens build with that API.
- **Claude Code >= 2.1.327, installed and logged in.** The extension drives
  the Claude Code binary found on your `PATH` (or at a path you set in
  preferences). Install it and run `claude` once in a terminal to
  authenticate.
- Every Claude Code authentication method is inherited unchanged —
  subscription login, `ANTHROPIC_API_KEY`, Amazon Bedrock, Google Vertex,
  Claude Platform on AWS, Microsoft Foundry, or an LLM gateway. The
  extension never handles or stores credentials. A third-party provider is
  used when it is configured in your shell environment or in the `env`
  block of `~/.claude/settings.json` (`$CLAUDE_CONFIG_DIR/settings.json`
  when that is set); see [Security model](#security-model) for the details.
- **Node.js** is required only when building the extension from source (see
  [Build from the source](#build-from-the-source)); it is not needed to run
  the extension.

## Installation

Install it from the Freelens **Extensions** page by npm name:

```text
@freelensapp/for-claude-extension
```

Alternatively, download the `.tgz` from the
[GitHub releases](https://github.com/freelensapp/freelens-for-claude-extension/releases)
page and drag it into the Freelens window, or provide its path on the
Extensions page.

You can also build and pack the extension yourself — see
[Build from the source](#build-from-the-source).

## Getting started

1. Open a cluster in Freelens.
2. Choose **Freelens for Claude** in the cluster's side menu.
3. If Claude Code is not detected or is too old, an onboarding panel explains
   what is missing. Install or update Claude Code and log in, or point the
   extension at the binary with the **Claude Code executable path**
   preference, then reopen the page.
4. Send your first message — either a suggested question, such as
   "Check cluster health", or your own text.
5. You can also open the menu of an object in a resource list, such as a Pod, a
   Deployment or an Event, and choose **Ask Claude** (see below).

## Features

### Chat

- Streamed markdown answers with syntax-highlighted code blocks.
- A live **Reasoning** fold that shows Claude's thinking as it streams.
- **Stop** the current turn and **Retry** the last one.
- Per-cluster transcripts that survive restarts, backed by Claude Code
  session resume. Hovering a prompt shows when it was sent.
- Each tool call is one line in the transcript; click it to see its input and
  result. Calls made by the analysis subagent are nested under the call that
  delegated to them.

### Around the message box

- **Suggested questions** about the whole cluster, above the message box. A
  click puts the prompt into the box, where you can read or change it before
  you send it. You can add your own in the preferences, or have the built-in
  ones show only until the first message of a chat.
- A **context donut** showing how full the context window is; clicking it opens
  a per-category token breakdown.
- A **limits donut** with the limits of the Claude subscription: the outer ring
  is the 7-day limit, the inner one the 5-hour limit. The tooltip shows when
  each resets, and clicking it opens **Account & Usage**. It is updated after
  each answer. Without a subscription there is no such donut.
- **Model** and **effort** badges, showing what the next turn will use; clicking
  one opens its dialog.
- The **permission mode** of the chat (see
  [Permissions and safety](#permissions-and-safety)).
- The **namespace filter** of Freelens, the same as above the lists of
  resources. With namespaces selected, Claude takes a question that names none
  to be about them. It is a hint, not a restriction: ask about the whole
  cluster to look further.

### Compaction

A conversation that fills its context window is replaced with a summary, with a
notice in the transcript. **Compact** in the **[/]** menu does it at once.

A long conversation left idle for about an hour is compacted too, shortly before
its prompt cache expires, so that the next message does not pay for the whole
history again. The compaction itself uses some tokens; turn it off, or change
the size it starts from, in the preferences. It needs the one-hour prompt cache,
which Claude Code uses on a Claude subscription within the included usage;
otherwise set `CLAUDE_CODE_PROMPT_CACHE_TTL` to `1h` in the `env` block of
`~/.claude/settings.json`.

### Ask Claude about an object

**Ask Claude** in the menu of an object, or in the toolbar of its details,
opens a dialog that puts the prompt together:

- **Suggested questions** for that kind of object, such as "Why is it
  crashing?"; the question can be edited or replaced.
- **Context to read**: what Claude looks at before it answers, such as the
  manifest, events, pod logs, rollout history and related objects.
- **Time range** of the events, logs and rollouts.
- **Preview prompt** shows the prompt as it will be sent.

The prompt names what to read, and Claude reads it with its own tools, so the
permission mode applies as usual. When Claude is still answering in the chat,
the prompt waits in the message box for you to send it.

The menu entry is there for events and the built-in Kubernetes kinds, and for
the custom resources that the other
[Freelens extensions](https://github.com/freelensapp) work with, such as those
of Flux, cert-manager, Gateway API, Istio, External Secrets, Cluster API,
KEDA, Karpenter, CloudNativePG and Velero. It is also there for those of other
well-known projects:

- Delivery: Argo CD, Argo Rollouts, Argo Workflows, Argo Events and Tekton
- Network: Calico, Cilium, Envoy Gateway, MetalLB and Traefik
- Policies: Gatekeeper and Kyverno
- Storage: Longhorn and Rook
- Other: Knative, the Prometheus Operator, RabbitMQ and Strimzi
- Platforms: Google Kubernetes Engine, Amazon EKS, Azure Kubernetes Service and
  k3s, and the AWS, Azure, Google Cloud and vSphere providers of Cluster API

Secrets have no entry, because Claude reads them without their values.
For any other object, ask in the chat.

### The command menu

The **[/]** button below the message box opens a popover with two groups. The
**Context** group holds the actions that are not prompts:

| Entry                             | What it does                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| **Account & Usage...**            | Your account and plan, the plan's rate-limit windows, and what has been contributing to them |
| **Switch model (`<current>`)...** | Pick the model for this cluster (see below)                                                  |
| **Effort (`<current>`)...**       | Pick the reasoning-effort level for this cluster (see below)                                 |
| **Remote Control...**             | Connect this chat to claude.ai, or disconnect it (see [Remote Control](#remote-control))     |
| **Clear conversation**            | Start a new chat: drops the transcript and the resumed session id                            |
| **Compact**                       | Compact the conversation now, rather than waiting for it to happen automatically             |

The model and effort entries show the active selection in parentheses. The
badges below the message box open the same two dialogs.

The **Slash Commands** group lists every command your Claude Code
installation exposes, and inserts the chosen one into the message box.

#### Switching model

The model list is read from the Claude Code build you actually have
installed, so it offers exactly what that build supports and labels each
entry with the wire model it resolves to: an alias such as **Opus** shows
the id of the newest Opus model for your installation, account and
provider. The **Default** row names what the default currently resolves
to, so it is clear what you get by not choosing.

If you need a model the installed build does not list - a pinned or
freshly released id - type it into **Custom model id**. It is accepted as
given; an unknown id is rejected by Claude Code when the turn runs.

The choice is remembered per cluster. To go back to the default, pick the
**Default** row.

#### Effort

**Effort** sets how much reasoning Claude spends per turn: **Low**,
**Medium**, **High**, **Extra High**, or **Max**, plus a **Default** row:
the level of your Claude Code settings (`~/.claude/settings.json`), or the
default of the model when they have none. A change applies to the running
session immediately and is remembered per cluster. The badge shows the level
that Claude Code really uses, also after a change from the Claude app.

### Built-in tools

Claude acts on the cluster only through these typed tools. Read-only tools
run automatically; whether the others ask first depends on the permission mode
(see "Permissions and safety").

| Tool                       | Type      | Purpose                                                                                   |
| -------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| `freelens_resources`       | read-only | List or get resources of any kind (built-in or CRD), YAML with `managedFields` stripped   |
| `freelens_pod_logs`        | read-only | Fetch a snapshot of a pod's logs, optionally regex-filtered                               |
| `freelens_warning_events`  | read-only | List Warning-type events, most recent first                                               |
| `freelens_cluster_version` | read-only | Report the Kubernetes API server version                                                  |
| `freelens_app_info`        | read-only | Describe Freelens: version, system, enabled extensions, this cluster, selected namespaces |
| `freelens_secret_values`   | read-only | Read the values of the keys of one Secret that Claude names; always asks, except in YOLO  |
| `freelens_create_resource` | mutating  | Create a resource from a full manifest                                                    |
| `freelens_update_resource` | mutating  | Replace a resource with a full manifest (backup + diff)                                   |
| `freelens_patch_resource`  | mutating  | Patch a resource, or scale via the `scale` subresource                                    |
| `freelens_delete_resource` | mutating  | Delete a resource (normal, force, or finalizer-clearing)                                  |
| `freelens_delete_pod`      | mutating  | Evict or delete a pod (evict, force, or clear finalizers)                                 |
| `freelens_rollout_restart` | mutating  | Roll-restart a Deployment, DaemonSet, or StatefulSet                                      |
| `freelens_kubectl`         | mutating  | Run `kubectl` against this cluster (argv only, no shell)                                  |
| `freelens_helm`            | mutating  | Run `helm` against this cluster (argv only, no shell)                                     |

`freelens_kubectl` and `freelens_helm` receive an argv array only — there is
no shell — and are always pinned to the current cluster: they run in the
environment of the cluster's terminal in Freelens, whose kubeconfig reaches
the cluster through Freelens, with the cluster's proxy setting, like the other
tools. A cluster that is not connected in Freelens is refused. They are a
fallback for actions the dedicated tools do not cover.

They run the binaries the cluster's terminal runs. `freelens_kubectl` runs
the "Path to kubectl binary" preference when downloading kubectl binaries is
turned off, else the kubectl matched to the cluster's Kubernetes version,
downloaded into the download directory when it is missing, else the kubectl
Freelens ships. `freelens_helm` runs the "Path to helm binary" preference,
else the helm Freelens ships. The first call on a cluster may wait for
kubectl to be downloaded; the call's timeout starts once it is ready. The
call's card shows the preparation as the cluster's terminal does: the
download and its progress, the verification, and a wait for another Freelens
process; a problem Freelens went on from stays in the card as a warning.

### Permissions and safety

- Per-cluster **modes**, selected next to the send button; the tooltip
  of each one explains its rule:

  | Mode                 | Pod logs, `kubectl` and `helm` reads | Changes                   | External MCP tools |
  | -------------------- | ------------------------------------ | ------------------------- | ------------------ |
  | **Manual** (default) | ask                                  | ask                       | ask                |
  | **Accept edits**     | run                                  | edits run, the rest asks  | ask                |
  | **Plan**             | run                                  | refused                   | refused            |
  | **Auto**             | run                                  | run, destructive ones ask | run                |
  | **YOLO**             | run                                  | run                       | run                |

  An edit is a resource that Claude creates, updates or patches with the
  dedicated tools. In Plan, Claude reads, writes a plan and asks you to approve
  it; after that the chat goes back to the mode it was in before.
  YOLO is offered only when "Offer the YOLO mode" is on in the preferences.
  The other read-only tools run in every mode. A `kubectl` or `helm` command
  is a read only when it is a known one, such as `kubectl get` or `helm list`,
  with known flags. Auto still asks before it deletes something, and before a
  `kubectl` or `helm` command that it does not know to be safe, such as
  `kubectl exec`. **Auto and YOLO are never remembered**: after a restart the
  chat comes back in the last of the other modes.
- The approval card shows the proposed manifest as YAML, a backup of the
  current resource, and a diff for updates and patches.
- A change that Auto or YOLO runs without asking stays in the transcript as
  **Auto-approved**, apart from the ones you **Approved** yourself.
- In the Manual mode, a preference (on by default) requires your consent
  before Claude reads pod logs.
- Claude sees the keys of a **Secret**, but not the values. To read a value, it
  asks in every mode but YOLO, also for a `kubectl` command that would print one.
  The chat shows no value of a Secret: neither what Claude read, nor what it writes
  to one. An approval card tells which keys are new or changed instead.
- Claude Code's own shell and filesystem tools (`Bash`, `Edit`, `Write`, …)
  are disabled — the cluster is reachable only through the typed tools
  above.

### Slash commands

Type `/` in the message box for suggestions of your Claude Code commands, the
same as in the **[/]** menu. The output of a local command shows in the
transcript. `/clear` starts a new chat, and `/remote-control`, or `/rc` for
short, opens the Remote Control dialog.

### Remote Control

**Remote Control...** in the **[/]** menu, or `/rc`, connects a chat to
claude.ai, so that you can follow it, write to it, stop it and answer its
approvals from the Claude app or a browser. It works while Freelens runs and the
cluster is connected. The permission mode of the chat
applies to remote messages too. The mode is the same in both places, so a change
in one shows in the other; YOLO shows as Auto in the Claude app.

Clearing the conversation, in Freelens or in the Claude app, clears it in both
and keeps the connection. Preferences that apply at the next new chat need
Remote Control turned off before you clear it.

While it is on, the conversation is stored on the servers of Anthropic: your
messages, the answers, and what the tools read from the cluster, such as
manifests and logs. It needs a Claude subscription and a login with claude.ai;
an organization can turn it off.

It is off until you turn it on in a chat. To have it on in every chat as soon as
it opens, use the preference **Turn on Remote Control in every chat**, or turn it
on or off for one cluster in the [settings of the cluster](#cluster-settings).

### Cluster analyzer subagent

For broad investigations Claude can delegate to a read-only
`cluster-analyzer` subagent. Its nested tool calls are visible in the
transcript and remain permission-gated. The subagent can be turned off in
preferences.

### User MCP servers

Opt in to your own MCP servers with Claude-Desktop-style JSON. They are
additive to the built-in tools, and their calls count as changes: they ask for
approval, are refused in Plan, and run without asking in Auto and YOLO. A
server that does not connect shows as an error in the chat.

## Preferences reference

All settings live on the **Freelens for Claude** preferences page. Except
where noted, changes apply to the next new chat.

| Preference                               | Default                                                                    | Meaning                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Claude Code executable path              | empty (auto-detect)                                                        | Absolute path to the `claude` binary                                             |
| Default model                            | empty (`model` of `~/.claude/settings.json`, else the Claude Code default) | Used for clusters that have not picked a model in the chat                       |
| Custom agent rules                       | empty                                                                      | Extra rules appended to the system prompt of every new session                   |
| Require approval before reading pod logs | on                                                                         | Prompt before `freelens_pod_logs` runs, in the Manual mode; at once              |
| Turn on Remote Control in every chat     | off                                                                        | Connect a chat to claude.ai when it starts                                       |
| Default tail lines                       | 1000                                                                       | Lines read from the end of a log when Claude does not request an amount; at once |
| Enable MCP servers                       | off                                                                        | Start your MCP servers alongside the built-in tools                              |
| MCP JSON configuration                   | empty `mcpServers`                                                         | Claude-Desktop-style JSON, applied at the next new chat                          |
| Enable analysis subagent                 | on                                                                         | Allow delegation to the read-only `cluster-analyzer` subagent                    |
| Offer the YOLO mode                      | off                                                                        | Add a permission mode that never asks, not even before a deletion; at once       |
| Auto-compact window                      | empty (chosen by Claude Code)                                              | Context size, in tokens, near which a chat is compacted (min. 100000)            |
| Compact idle conversations               | on                                                                         | Compact a long conversation left idle for about an hour; at once                 |
| Idle compaction threshold                | 200000                                                                     | Context size, in tokens, it starts from (at least 50000); at once                |
| Prompt shortcuts                         | `[]`                                                                       | JSON array of `{ "title", "prompt" }` shown above the message box; at once       |
| Keep built-in shortcuts during a chat    | on                                                                         | Turned off, they show only until its first message; at once                      |
| Change the base prompt                   | off                                                                        | Show the base prompt, which explains the tools, and use your own text            |

The **Auto-compact window** is capped at the context window of the model. The
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` variable takes precedence over it, in the
environment as well as in the `env` block of `~/.claude/settings.json`. A
window saved with `/autocompact` in a terminal does not apply to the chats. With
a window near the **Idle compaction threshold** or below it, a conversation is
compacted before it is long enough for the idle compaction.

A changed **base prompt** is not updated with the extension. For instructions of
your own, the custom agent rules are the better place.

### Cluster settings

The settings of each cluster in Freelens have a **Freelens for Claude** tab,
which applies to the chat of that cluster only:

- **Cluster rules**, such as "this is production, do not scale anything". They
  are added after the custom agent rules and take precedence over them. Like
  all rules, they only guide Claude; the permission mode decides what may run.
- **Remote Control**: on or off as soon as the chat opens, or as in the
  preferences.

## Security model

- The bridge between the renderer and the agent runtime binds to
  `127.0.0.1` only and requires a per-launch random bearer token on every
  request, compared in constant time. The token stays in memory: the main
  process hands it over IPC to the Freelens cluster frames only, and it is
  never written to disk. The bridge answers CORS requests and preflights
  only for the cluster frames' origins, and refuses a request under any
  `Host` other than `127.0.0.1:<port>`.
- The extension stores no credentials and never talks to Anthropic itself —
  all model traffic goes through your own Claude Code session.
- `settingSources: []` and `strictMcpConfig` keep your global Claude Code
  configuration (global `CLAUDE.md`, permissions, hooks, plugins, MCP
  config) out of cluster chats. Of your user settings file only the keys
  that select the API provider and authenticate to it are passed on (`env`,
  `modelOverrides`, `apiKeyHelper`, `awsAuthRefresh`,
  `awsCredentialExport`, `gcpAuthRefresh`, `proxyAuthHelper`), plus `model`
  and the effort levels as the defaults of a chat that has none selected. The
  file is read when a session starts, so a change applies to the next new
  chat. The keys reach Claude Code over its standard input, not on its command
  line.
- The permission broker is the single gate for every mutating,
  consent-gated, and external tool call.
- `kubectl`/`helm` argv is validated: `--kubeconfig`, `--context`, and
  `--kube-context` are rejected, and the cluster comes from the environment
  Freelens provides for it, so those tools cannot be pointed at another
  cluster.

## Privacy

Whatever the tools return — resource YAML, pod logs, warning events —
becomes part of the conversation sent to Anthropic through your own Claude
Code session, under your own plan and Anthropic's terms. Treat the chat like
pasting `kubectl` output into Claude: do not share anything you would not
otherwise send.

That goes for the values of Secrets too, once you approve a read. The chat in
Freelens and its saved transcript leave them out, but Claude Code keeps the whole
conversation in its own files on your computer. A value can also reach Claude in
other ways, such as a pod log, a ConfigMap, `helm get values` or `kubectl exec`.

With [Remote Control](#remote-control) on, the conversation is also stored on
the servers of Anthropic, so that the Claude app can show it.

## Troubleshooting

- **Claude Code not detected.** Ensure the `claude` binary is on the `PATH`
  Freelens sees, or set an absolute path in the **Claude Code executable
  path** preference, then reopen the chat page.
- **A newer Claude Code is required.** Run `claude update`, or update it with
  the package manager that installed it, then press **Check again**.
- **Not logged in.** Run `claude` in a terminal and complete
  authentication; the extension inherits that session. With a third-party
  provider (Bedrock, Vertex, Claude Platform on AWS, Foundry, a gateway)
  there is nothing to log in to: Claude Code falls back to a claude.ai
  login when it does not see the provider's variables. Set them in the
  `env` block of `~/.claude/settings.json`, which the extension always
  reads, rather than only in your shell profile: Freelens takes the
  environment of your login shell when it starts, but a sandboxed Freelens,
  such as the Flatpak, may not get it.
- **"Remote failed" below the message box.** Click it to see the reason. Remote
  Control needs an internet connection and a login with claude.ai, and an
  organization can turn it off.
- **No Ask Claude in the menu of a custom resource.** The extension knows a
  fixed list of kinds and API versions. Ask about the object in the chat.
- **Where transcripts live.** Each cluster gets its own scratch directory
  under the extension's data path; Claude Code session transcripts are kept
  there, namespaced per cluster.
- **Where errors appear.** Main-process errors print to the terminal that
  launched Freelens; renderer errors appear in the Freelens DevTools
  console.

## Build from the source

You can build the extension from this repository.

### Prerequisites

Use [NVM](https://github.com/nvm-sh/nvm),
[mise-en-place](https://mise.jdx.dev/), or
[windows-nvm](https://github.com/coreybutler/nvm-windows) to install the
required Node.js version (24.x, from `.nvmrc` and `mise.toml`).

From the root of this repository:

```sh
nvm install
# or
mise install
```

Install pnpm. `mise install` above already did, otherwise use any other
installer:

```sh
curl -fsSL https://get.pnpm.io/install.sh | sh -
# or
brew install pnpm
# or
npm install -g pnpm
```

Any recent pnpm works: in this repository it switches itself to the version
of `packageManager` in `package.json`.

### Build extension

```sh
pnpm install
pnpm build
```

The build writes `dist/main.js`, `dist/renderer.js` and `dist/renderer.css`,
which `main` and `renderer` in `package.json` point at. Both entries are ES
modules.

### Development loop

For development, Freelens loads the extension straight from the checkout,
and a rebuild reloads it without restarting Freelens. Nothing has to be
packed.

1. Build once, as above.
2. In Freelens, open the **Extensions** page, enter the path of the
   checkout's directory and press **Install**. Freelens asks whether to load
   the extension in place; confirm. The extension is listed as installed in
   place and enabled.
3. Start the watch build:

   ```sh
   pnpm dev
   ```

   It rebuilds the main and the renderer entry on every change to the
   sources, and Freelens reloads the extension whenever an entry is
   rewritten. A single `pnpm build` reloads it the same way, the renderer
   and then main: the main process stops the old bridge and starts a new
   one, and the open chat page connects to the new one and resumes the
   conversation.

A change to `main` or `renderer` in `package.json` needs a restart of
Freelens, which watches only the entries it loaded.

### Pack and install the extension

```sh
pnpm build
pnpm pack
```

One script to bump the prerelease version, build and pack the extension
for testing:

```sh
pnpm pack:dev
```

The tarball is placed in the current directory. In Freelens, navigate to
the Extensions page and provide the path to the tarball, or drag and drop
the `.tgz` file into the Freelens window.

### Check and test

```sh
pnpm type:check
pnpm lint:check
pnpm test:unit
```

and, for the formats Biome does not cover (TOML, shell scripts, workflows):

```sh
pnpm trunk:check
```

and, for unused files and dependencies:

```sh
pnpm build
pnpm knip:check
```

`pnpm build` and `pnpm dev` do not run the type check; run
`pnpm type:check` before a commit.

### Integration tests

The integration tests drive Freelens dev, started from a
[freelensapp/freelens](https://github.com/freelensapp/freelens) checkout,
against a [kind](https://kind.sigs.k8s.io/) cluster. In the Freelens checkout:

```sh
pnpm dev
```

Freelens dev lists no cluster until a kubeconfig is added in Preferences >
Kubernetes > Kubeconfig Syncs. Add one with the kind cluster, for example:

```sh
kubectl config view --minify --flatten --context kind-kind > ~/kind-kind.kubeconfig
```

Then, with the kind cluster running and Claude Code logged in, in the
extension repository:

```sh
pnpm build
pnpm test:integration
```

The tests install the checkout in place, replacing any other installation of
the extension in Freelens dev. They create the namespace `integration-tests`
with a Deployment and a Service, and delete it afterwards. They clear the chat
of the kind cluster and send Claude one short prompt, which costs one turn.
Without Freelens dev or the cluster the tests are skipped.

Optional variables:

- `TEST_KIND_CLUSTER_NAME`: the kind cluster, `kind` by default, used
  through the context `kind-<name>`.
- `FREELENS_CDP_URL`: the CDP endpoint of Freelens dev,
  `http://127.0.0.1:9223` by default.
- `FREELENS_MAIN_LOG`: a log of the main process to check for errors, such
  as its `lens.log`. Without it only the renderer's errors are checked.
- `TEST_SKIP_CLAUDE_PROMPT`: any value skips the prompt to Claude.

## License

Copyright (c) 2025-2026 Freelens Authors.

[MIT License](https://opensource.org/licenses/MIT)
