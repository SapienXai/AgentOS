---
name: agentos
description: Guide operators using AgentOS Mission Control to onboard, run, inspect, and recover an OpenClaw-powered workforce.
user-invocable: true
metadata: { "openclaw": { "emoji": "🧭", "homepage": "https://agentos.sapienx.app/" } }
---

# AgentOS operator guide

**Run AI agents like a company.** Before updating, compare the CLI and plugin versions with the release notes and check the supported OpenClaw version. Verify completion in Update Center before retrying interrupted tasks.

AgentOS is the human operating layer above OpenClaw. Use it when an operator needs to onboard a workforce, see what workers are doing, review outputs, or decide what to recover or approve. OpenClaw owns the Gateway, execution, agents, sessions, tasks, memory, permissions, models, tools, accounts, channels, plugins, and skills.

[![AgentOS Mission Control](https://raw.githubusercontent.com/SapienXai/AgentOS/main/public/readme/agentos-core.webp)](https://youtu.be/ribFHZuKRos)

## Inspect before acting

1. Resolve the operator's workspace, worker, task, and time window from the request and available state. Use the current OpenClaw session's native tools and permissions first. Ask only when missing context changes the target, authorization, or recovery decision.
2. Inspect the selected OpenClaw runtime and AgentOS readiness. If host command execution is available and authorized, use the native AgentOS plugin commands below. With a standalone skill, use the corresponding `agentos` commands if the separately installed CLI is available. Otherwise give the operator the command or UI path to run. Discover tools and capabilities before relying on them.
3. Report the observation, its source, the affected worker or task, and the next safe action. Use **available** for verified capability, **degraded** for a confirmed partial failure, **unavailable** for confirmed absence, and **unknown** when evidence is missing. Use **unsupported** for a capability the runtime explicitly lacks. If all you know is that the AgentOS page loads, report Gateway authentication and effective worker access as **unknown**.

| Need | Host command when available |
| --- | --- |
| Open Mission Control with operator approval | `openclaw agentos open` |
| Check AgentOS and OpenClaw status | `openclaw agentos status` |
| Inspect Gateway, protocol, scopes, and model readiness | `openclaw agentos doctor --deep --json` |
| Check the installed AgentOS CLI version | `openclaw agentos version` |

Doctor reports host and runtime readiness. Verify a specific worker's effective permissions and tools in its OpenClaw session.

## Operate the workforce

- **Onboarding:** Open AgentOS and follow the in-app setup for the Gateway and model. Verify the intended instance, native auth, required scopes, and model readiness before assigning work. Let the owner enter credentials or approve device access through the supported UI.
- **Workspaces and workers:** Select the workspace in Mission Control, inspect the worker's mission and assigned model, tools, channel, and accounts, then check effective access in OpenClaw. A configured setting or an installed skill is not proof that the active worker can use it.
- **Tasks and sessions:** Inspect task state in Mission Control and correlate the linked OpenClaw session, last event, and visible output. Inspect the relevant error or approval before recommending a retry. Verify a completion claim against runtime evidence and the expected output. Use authorized native actions if available.
- **Failures and permissions:** Trace the failing layer before acting. Check Gateway connectivity, authentication, scopes, provider or channel status, tool availability, and pending approvals as relevant. Summarize diagnostic evidence with credentials, tokens, cookies, private logs, and account data redacted. Never impersonate an owner or bypass approval.

See [operator recovery and remote access](references/recovery.md) for supported next steps. [AgentOS website](https://agentos.sapienx.app/) · [Plugin](https://clawhub.ai/plugins/@sapienx/openclaw-agentos) · [Source](https://github.com/SapienXai/AgentOS)
