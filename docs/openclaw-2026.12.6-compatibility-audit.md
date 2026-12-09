# OpenClaw 2026.12.6 compatibility and native integration audit

## Release identity and policy

The audit started from AgentOS `9fe8cc20bb5460c6cd74ca48acd74d299deded3c` on `main`. The signed upstream tag object is `7338fcb2d87f893636cad4cc6cfde1e696ea618e`. It resolves to `d2bdde99bd3e4ff2907e70c001901982f83492ce`, which matches the release manifest and the installed candidate build `2026.12.6-release-d2bdde99bd3e-2026-12-08T20-56-39.852Z`. All three npm tarballs were downloaded and their SHA-512 digests independently matched registry metadata. The target runtime uses Gateway protocol 4, state SQLite schema 42 and agent SQLite schema 45. [Signed release](https://github.com/openclaw/openclaw/releases/tag/v2026.12.6) · [Release notes](https://docs.openclaw.ai/releases/2026.12.6)

| Role | Current policy or observed value | Candidate evidence |
| --- | --- | --- |
| Supported and recommended | 2026.11.5 | The isolated migration and rollback lane passed. Retain this compatibility floor pending promotion review. |
| Native contract | 2026.11.10 | 2026.12.6 has separate static and live evidence below. |
| Installer and operator's local CLI | 2026.12.4 | The exact 2026.12.6 package passed fresh bootstrap in a disposable environment. |
| Official client and protocol | 2026.11.10 at the starting revision | Both candidate dependencies and the frozen lockfile use 2026.12.6. |
| Railway image | 2026.11.10 at repository baseline | The public 2026.12.6 OCI index resolves to `sha256:6c0395d7c81417b33d9206ae9a8cfc1554923ba1018da15a4e0dc31fb8d1389a`. Image identity alone is insufficient for deployment. |

## Contract discovery

Issue #60 failed at row 560 because the core table ends in a spread imported from `core-descriptors.appended.ts`. The reader expands that exact tail, resolves the two files' policy imports independently and rejects duplicate methods, unsupported spreads, ambiguous declarations and computed arrays. It never executes upstream source. [Core table](https://github.com/openclaw/openclaw/blob/d2bdde99bd3e4ff2907e70c001901982f83492ce/src/gateway/methods/core-descriptors.ts) · [Appended table](https://github.com/openclaw/openclaw/blob/d2bdde99bd3e4ff2907e70c001901982f83492ce/src/gateway/methods/core-descriptors.appended.ts)

Authenticated release intake compared 566 to 583 registered core methods and 539 to 556 advertised core methods between 2026.11.10 and 2026.12.6. There were 17 additions, zero removals and zero scope changes in that comparison. `models.authStatus` and `tools.invoke` became startup-available with the same declared scopes. The 863 changed files came from scoped Gateway server-method and protocol trees. Their coverage is narrower than a complete repository diff. Empty events, schema-field and configuration arrays in the generated intake do not establish absence of changes in those areas.

| Source | Registered before and after | Advertised before and after | Added / removed / scope changes | Scoped source files | Static conclusion |
| --- | ---: | ---: | ---: | ---: | --- |
| 2026.11.5 | 559 to 583 | 533 to 556 | 32 / 8 / 4 | 1,118 | 20 warnings |
| 2026.11.10 | 566 to 583 | 539 to 556 | 17 / 0 / 0 | 863 | Implementation, protocol and startup availability changed |
| 2026.12.4 | 576 to 583 | 549 to 556 | 7 / 0 / 0 | 508 | 4 warnings |

From 2026.11.5, the removed methods were the eight `skills.workshop.*` operations. AgentOS had no runtime callers for those methods. Declared scopes changed for `presence.activity`, `projects.searchRemote`, `system-presence` and `worktrees.list`. The target's ordinary negotiated capabilities and actual Gateway authorization remain authoritative. The supported floor stays available for migration and recovery.

The exact live candidate Gateway separately advertised 577 methods and 75 events with its fixture plugins and capabilities. Static core and live inventories describe different populations. Native discovery observed `mcp.authStatus`, `session.members.setAccess`, `templates.add.status` and `cron.acknowledgeFailure`. The intake remains a compatibility review. [Intake issue](https://github.com/SapienXai/AgentOS/issues/60)

## Ownership and scope

| Domain | Boundary and decision | Proof or remaining gap |
| --- | --- | --- |
| Workspace and workforce | A/E. Retain native agents, workspaces and templates underneath AgentOS hiring and setup. | Exact Gateway workforce fixture. |
| Sessions, chat and tasks | A/C. Keep native history, lifecycle and session/task reconciliation. Remove five reconnect reads whose results were discarded. | Official subscription replay and sequence-gap tests. The removed methods still run on demand under their existing authorization. |
| Memory and Knowledge | A/D. Retain native memory and workspace-owned AgentOS labels. Defer replacing product knowledge workflows with the Wiki until equivalent access and ingestion behavior can be proved. | Native memory fixture. Knowledge migration and per-user UI are outside the tested path. |
| Scheduled work | A/E. Retain native `cron.*` execution and AgentOS operator rules. | Automation and migration fixtures. New execution targets need their own delegated-authority evidence. |
| Integrations, channels and MCP | A/C/E. Adopt native saved shared sign-in status when the Gateway supports it. Keep agent-specific access derived from effective tools and existing browser account and channel bindings. | The handler lists shared operator OAuth status only and returns no secrets. An absent, unsupported or malformed status is presented as unavailable. |
| Models, credentials, tools and skills | A/C. Keep native discovery and guarded credential flows. | Fixture model turns and native skills/effective-capability checks. |
| Gateway, identity and permissions | A/B/E. Upgrade the official SDK pair and retain negotiated transport, native authorization, explicit recovery fallbacks and product permissions. | Exact package handshake, isolated identity, lifecycle and trusted-team multi-user tests. |
| Canvas, reporting and notifications | C/D/E. Preserve AgentOS operator projections. Defer adopting native project roles, Workboards and push delivery until their access boundary and workflow mapping are verified. | No new runtime owner or service was added. |

The MCP status uses `mcp.authStatus` with an empty request, never probes servers, and reads only after the existing `secrets.manage` and native identity checks. It projects status only onto configured shared OAuth servers. Requester credentials are outside this method's authority. Available tools continue to determine employee access. [Exact handler](https://github.com/openclaw/openclaw/blob/d2bdde99bd3e4ff2907e70c001901982f83492ce/src/gateway/server-methods/mcp-auth-status.ts)

Session sharing and reset, MCP credential ownership, scheduled caller permissions and SQLite recovery affect security or data integrity. A shared privileged Gateway remains a trusted-team boundary. Keep a separate Gateway and credentials for a separate trust boundary. Avoid granting shared approval or credentials to make a scheduled run succeed. [Trust model](https://docs.openclaw.ai/gateway/security) · [Migration and rollback](openclaw-2026.12.6-migration.md) · [Performance acceptance](native-runtime-alignment/openclaw-2026.12.6-performance.md)

## Runtime and package evidence

- The exact loopback Gateway compatibility run classified 76 of 88 operations as Gateway-native, ten as degraded and two as unsupported. It recorded zero failed operations and zero active CLI fallbacks. The official standalone transport round trip ran eight requests, observed one event and recorded no sequence gaps. The production-transport certification lane also passed against an isolated fixture.
- The paired production-build MCP test confirmed that anonymous, member and generic service requests cannot read the operator inventory. An admitted owner received the native shared OAuth status. The per-requester row carried no shared status and neither row projected a credential, the full endpoint, or the raw OAuth configuration.
- The Playwright channel acceptance suite now opens the current Connect apps entry point and uses the provider setup wizard and explicit Discord Disconnect button. All six fixture cases passed, including all 26 Telegram steps, credential handling, and removal of the Discord binding while preserving inherited routing. Live Telegram and Discord credentials were outside the fixture.
- The macOS arm64 packaged CLI and desktop smoke passed. The locally built Linux arm64 Railway image used the pinned target runtime and returned HTTP 200 for AgentOS auth status and OpenClaw readiness. Inside the candidate image the dedicated worker profile passed browser persistence, recovery after stopping the worker, and revocation. The initial Chromium launch under the default Docker container profile failed. Linux amd64, Windows and published binaries require separate evidence.
