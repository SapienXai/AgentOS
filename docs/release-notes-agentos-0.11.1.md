# AgentOS 0.11.1

## Highlights

- AgentOS CLI `status`, `doctor`, and startup diagnostics use the OpenClaw Gateway's structured RPC probe result. An unreachable Gateway reports degraded status even when OpenClaw's service status command exits successfully.
- When the Gateway probe omits RPC evidence, AgentOS reports unknown status. Scope-limited results still prompt the operator to repair access.

## OpenClaw compatibility impact

The Core recommendation and minimum remain OpenClaw 2026.11.5. The native contract pin remains 2026.11.10. The separate ClawHub bridge also tests its CLI integration with OpenClaw 2026.12.1.

## Security impact

Gateway status uses structured probe fields. Startup and diagnostics retain the existing Gateway access model and sanitized output.

## Upgrade notes

Install the published Core CLI archive for your platform from [GitHub Releases](https://github.com/SapienXai/AgentOS/releases) and check the Gateway with `agentos doctor --deep --json`.
