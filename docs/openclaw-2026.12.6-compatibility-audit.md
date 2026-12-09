# OpenClaw 2026.12.6 compatibility and native integration audit

## Release identity and policy

The audit started from AgentOS `9fe8cc20bb5460c6cd74ca48acd74d299deded3c` on `main`. The signed upstream tag object is `7338fcb2d87f893636cad4cc6cfde1e696ea618e`. It resolves to `d2bdde99bd3e4ff2907e70c001901982f83492ce`, which matches the release manifest and the installed candidate build `2026.12.6-release-d2bdde99bd3e-2026-12-08T20-56-39.852Z`. All three npm tarballs were downloaded and their SHA-512 digests independently matched registry metadata. The target runtime uses Gateway protocol 4, state SQLite schema 42 and agent SQLite schema 45. [Signed release](https://github.com/openclaw/openclaw/releases/tag/v2026.12.6) · [Release notes](https://docs.openclaw.ai/releases/2026.12.6)

| Role | Current policy or observed value | Candidate evidence |
| --- | --- | --- |
| Supported and recommended | 2026.11.5, certified in the shipped compatibility manifest | The isolated migration and rollback lane passed. Retain this compatibility floor pending promotion review. |
| Native contract | 2026.11.10, candidate in the shipped compatibility manifest | The archived final runtime evidence names OpenClaw `6ea542fd97e2876aa4c871ccc494ed5419a03c5c` and AgentOS `bddb6d9be00bed9585cdfda36adc56a057f35144`. It does not certify the current tree. 2026.12.6 has no promoted manifest entry. |
| Installer | 2026.12.4 | The exact 2026.12.6 package passed fresh bootstrap in a disposable environment. |
| Operator's local CLI and live deployment | Local CLI observed at 2026.12.4. No live deployment version was established. | The candidate Gateway ran in disposable environments only. |
| Official client and protocol | 2026.11.10 at the starting revision | Both candidate dependencies and the frozen lockfile use 2026.12.6. |
| OpenClaw AgentOS bridge | Plugin SDK and build metadata 2026.12.1. Declared peer runtimes are 2026.11.5, 2026.11.10 and 2026.12.1. | A separate local bridge build with the 2026.12.6 Plugin SDK passed package and CLI checks. Its published compatibility range was not changed. |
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

The independent full-tree comparison hashes file contents and compares file modes and link destinations across the exact upstream archives. It found 36,444 paths changed from 2026.11.5 and 15,395 from 2026.12.4, including additions and removals from renames. Those totals cover the whole tree. Only the scoped method reader classifies Gateway contract changes. The security review covers session sharing and membership, requester credentials, update activation and the browser policy boundary.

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

- The exact 2026.12.4 baseline and 2026.12.6 candidate loopback compatibility runs each classified 76 of 88 operations as Gateway-native, ten as degraded and two as unsupported. Both recorded zero failed operations and zero active CLI fallbacks. The official standalone transport round trip ran eight requests, observed one event and recorded no sequence gaps. The production-transport certification lane also passed against an isolated fixture.
- The paired production-build MCP test confirmed that anonymous, member and generic service requests cannot read the operator inventory. An admitted owner received the native shared OAuth status. The per-requester row carried no shared status and neither row projected a credential, the full endpoint, or the raw OAuth configuration.
- The same production build read the operator inventory from a 2026.12.4 Gateway. The shared sign-in status remained unknown because that Gateway did not expose `mcp.authStatus`.
- The owner HTTP run created a Workspace Manager and verified its native agent identity. It exercised three MCP attach/detach cycles and one fixture tool call. A separate real Gateway run opened and cancelled the native Telegram wizard and rejected member, foreign-origin and closed-session requests. The recovery lane observed ten completed Missions, five verified cancellations and five delegated child runs. The generic service actor was denied workspace and connector administration in the same lane.
- The Playwright channel acceptance suite now opens the current Connect apps entry point and uses the provider setup wizard and explicit Discord Disconnect button. All six fixture cases passed, including all 26 Telegram steps, credential handling, and removal of the Discord binding while preserving inherited routing. Live Telegram and Discord credentials were outside the fixture.
- The macOS arm64 packaged CLI and desktop smoke passed. Locally built Linux arm64 and emulated Linux amd64 Railway images used the exact target runtime and returned HTTP 200 for AgentOS auth status and OpenClaw readiness. The dedicated browser worker passed profile persistence, worker restart and access revocation on both architectures under the existing isolated worker configuration. The initial Chromium launch under the default Docker container profile failed. Windows, physical Linux amd64 deployment and published binaries require separate evidence.
- On the hardened build with the 20-agent canvas fixture, an emulated Chromium operator opened Connect apps after panning. Emulated WebKit still placed the control outside the viewport in the equivalent test. Mobile acceptance under that load remains open.
- A local candidate ClawPack built with the exact 2026.12.6 Plugin SDK passed the artifact boundary, the pinned ClawHub inspector, native command registration, CLI delegation and the bundled skill smoke on macOS. The separate browser policy passed the exact runtime's plugin lint. These were local artifacts. Public bridge version declarations still describe the published release.
- The local Ollama `gpt-oss:20b` lane used the hardened AgentOS build and the exact 2026.12.6 Gateway. A chat response streamed and persisted in 20.40 seconds. A Mission completed with the expected native session answer in 19.23 seconds. These timings include local inference.

## Security and promotion

AgentOS's production dependency audit initially reported 5 critical, 29 high, 19 moderate and 4 low findings on both the starting and intermediate lockfiles. The critical findings were in Next.js 16.2.0. The hardened runtime pins Next.js at 16.5.1, Zod at 4.6.7 and `ws` at 8.23.2. It uses that patched WebSocket dependency with the exact official Gateway SDK. The repository retains its original Next.js and React Hooks ESLint rules and uses patched development dependencies. The resulting AgentOS production dependency audit reports zero findings. [Next.js security advisories](https://github.com/vercel/next.js/security/advisories) · [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

A separate audit of the authentic OpenClaw 2026.12.6 npm installation reports five high-severity and twelve moderate package entries. High entries are `ws`, bundled `tar`, bundled `undici`, and their transitive propagation to `npm` and OpenClaw. AgentOS lockfile overrides apply to the application dependency graph. The separately installed upstream runtime requires its own verified resolution. Promotion is blocked while these findings or the required managed update evidence remain unresolved. [WebSocket advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) · [Compatibility Lab handoff](openclaw-upstream-release-watcher.md)

The full workspace audit including development dependencies reports zero critical or high findings, 18 moderate and 4 low. The development dependency changes preserved the AgentOS production package graph. The production release and certification freshness checks still fail because certification evidence for the current operational policy is stale. [Starting main CI](https://github.com/SapienXai/AgentOS/actions/runs/47828424736)
