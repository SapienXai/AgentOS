# AgentOS Plugin for OpenClaw

**Run AI agents like a company.** AgentOS is the human operating layer above OpenClaw. This plugin adds native OpenClaw commands that launch the AgentOS control plane and report the local CLI and runtime readiness.

[![AgentOS product preview](https://raw.githubusercontent.com/SapienXai/AgentOS/main/public/assets/screenshots/hero.jpeg)](https://youtu.be/ribFHZuKRos)

[Website](https://agentos.sapienx.app/) · [Demo](https://youtu.be/ribFHZuKRos) · [Source](https://github.com/SapienXai/AgentOS) · [AgentOS Skill](https://clawhub.ai/sapienx/skills/agentos)

## Install

Install [AgentOS CLI 0.11.1](https://github.com/SapienXai/AgentOS/releases/tag/agentos-v0.11.1) or later on the OpenClaw host. Then install the bridge from [ClawHub](https://clawhub.ai/plugins/@sapienx/openclaw-agentos):

```sh
openclaw plugins install clawhub:@sapienx/openclaw-agentos
openclaw agentos version
openclaw agentos
```

The bridge targets OpenClaw **2026.11.5**, **2026.11.10**, and **2026.12.1**. It is built with the **2026.12.1** Plugin SDK. OpenClaw's installer accepts a bounded version range. Verify other versions in that range before relying on them. AgentOS CLI requires Node.js **24.22.1 or later in the 24.x line**, or **26.12.1 or later**. Plugin CLI and AgentOS Core runtime compatibility are assessed independently.

## Run and diagnose

```sh
openclaw agentos open
openclaw agentos start --port 3000 --host 127.0.0.1
openclaw agentos status
openclaw agentos doctor --deep
openclaw agentos doctor --deep --json
```

The plugin loads on demand for the `agentos` command. It delegates to the installed AgentOS CLI with a fixed set of options and returns the CLI's exit status. AgentOS starts or opens Mission Control, where operators can organize workspaces and workers and inspect tasks, sessions, and outputs. OpenClaw manages execution, effective permissions, and runtime state.

### Troubleshooting

- If OpenClaw cannot find the command, use `openclaw plugins list` to confirm that `agentos` is installed and enabled.
- Exit **127** means the AgentOS executable is unavailable. Install the CLI and put it on the host's PATH, or set `AGENTOS_BIN` to an absolute path to its executable or `bin/agentos.js`.
- On Windows, the bridge resolves standard npm and pnpm `agentos.cmd` shims and the AgentOS release installer's shim to their JavaScript entry. Use the direct script path for custom wrappers.
- Inspect the individual checks in `doctor --deep --json` for degraded or unavailable runtime state. A reachable AgentOS server does not establish Gateway authentication, required scopes, or model readiness.

## AgentOS operator skill

The plugin includes the same [operator guide](skills/agentos/SKILL.md) as the standalone [AgentOS Skill](https://clawhub.ai/sapienx/skills/agentos). For standalone installation, use `openclaw skills install @sapienx/agentos` on OpenClaw versions with the ClawHub install command.

![Mission Control workspace](https://raw.githubusercontent.com/SapienXai/AgentOS/main/public/readme/agentos-core.webp)

See the [release procedure](https://github.com/SapienXai/AgentOS/blob/main/docs/openclaw-agentos-plugin-release.md) for contributor checks, test artifacts, and publishing.
