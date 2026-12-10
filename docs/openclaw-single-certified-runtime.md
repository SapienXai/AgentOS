# Single Certified OpenClaw Runtime

AgentOS supports one exact official stable OpenClaw release for normal operation once a release meets this policy. OpenClaw owns execution and durable runtime state. AgentOS owns the operator experience and release compatibility policy.

## Normal operation and recovery

A release changes the supported minimum, recommendation, native contract, installer target, Gateway SDK pair, plugin compatibility declarations and deployment pin together. Use the exact certified package, build and image identities. An upstream packaging constraint needs a documented exception backed by evidence and review.

The connected runtime is an observation. Keep its version, identity, protocol and negotiated capabilities separate from the policy target. Normal writes require the certified identity and required native capabilities. A mismatched Gateway stays available for authorized diagnostics and supported recovery. An older runtime is a migration input. A newer, beta or unknown build needs explicit verification before normal operation. AgentOS must never change an external Gateway without authorization.

Keep a verified previous bundle and its compatible backup for recovery. Restore the runtime and state together. Use the existing [migration and rollback runbook](openclaw-2026.12.6-migration.md) for disposable migration checks and require a secure recovery target before promoting.

## Certification lifecycle

1. Main CI runs app checks, required compatibility probes, and Mission Control smoke. The separate Production Certification workflow checks evidence freshness. Publication verifies successful development CI for the exact main checkout and rechecks the independent production gate.
2. [Release Watch](openclaw-upstream-release-watcher.md) discovers the newest jointly published stable release, checks official identity and static contracts, and audits a clean production dependency graph. A missing or blocking audit leaves the intake blocked. A clear scan permits further review.
3. Run exact-runtime identity, transport, authorization, lifecycle and core-work tests. Expand coverage for affected scopes, events, implementation, storage, update and recovery paths. When evidence is incomplete, use the full required lanes. Bind evidence to the runtime artifact, code SHA, lockfile, platform and test conditions.
4. Record explicit artifact approval, platform security and acceptance, and rollback proof in reviewed production acceptance. Commit the aligned target and evidence through the existing provenance workflow. The production gate verifies the official package and the matched image digest, platform and lockfile, runs a fresh runtime and app audit, and binds publication to the accepted artifact.

The Compatibility Lab produces reports and scorecards for review. Local manifests may restrict production compatibility. Official distribution requires the shipped single-runtime policy and reviewed exact-artifact evidence.

A locally authenticated owner can review a different official OpenClaw package without changing production policy. A fresh package assessment compares advisory IDs, affected ranges and sampled dependency versions. The installed graph remains unverified. Named applicability checks can allow review of residual findings. For example, the bundled npm glob finding requires attacker-controlled ignore patterns, which the fixed offline update command does not supply. The tar Zstandard fallback finding requires a Node runtime without native Zstandard, so AgentOS requires native support in the same verified Gateway and update launcher before treating that finding as residual. Those advisories still apply to other uses of the affected packages. Unassessed findings remain unavailable for activation. A verified exposure such as a vulnerable Gateway WebSocket dependency blocks the activation. Compare the advisory and affected dependency when reviewing, even if the IDs did not change. [Glob advisory](https://github.com/advisories/GHSA-qxr8-q827-836c) · [Zstandard advisory](https://github.com/advisories/GHSA-72fp-85cc-g945) · [WebSocket advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

On the supported local npm service, AgentOS verifies the owning process and configuration, binds the owner’s confirmation to package identity and the reviewed conditions, and requires an exact-tag native CLI dry run and a verified native backup before update-side writes. The isolated offline npm cache comes from the reviewed package audit. The Gateway RPC cannot bind an npm target. OpenClaw owns the lifecycle, retained rollback and durable run record. Other ownership and installer types use their native host workflow.

AgentOS can change the local binary selection when both paths resolve to the same executable. Same-version configuration recovery is available on a local service. Use [OpenClaw recovery](https://docs.openclaw.ai/install/updating/rollback-and-recovery) to restore a verified executable and compatible full-state backup.

Archive verification checks the backup itself. In a disposable 2026.12.4 LaunchAgent, native backup verification and extraction succeeded, but the restored Gateway reported `Client credential receipt has an invalid relative source identity`. Preserve the pre-restore runtime state until the recovered Gateway authenticates and its sessions are visible. AgentOS shows a rollback as restored only after observing an authenticated Gateway on the previous version.

Run `pnpm check:production-release --check-runtime-policy` to diagnose repository alignment without running production acceptance. This command cannot generate a publication plan. It checks the shipped policy, installer, SDK package and lockfile identities, bridge metadata, and the immutable Railway image pin. Registry and platform identity still require evidence for the selected artifacts.

## Transition status

**SINGLE_RUNTIME_PENDING / PRODUCTION_NO_GO.** The contract and Railway pin are 2026.11.10. The historical supported minimum and recommendation are 2026.11.5. The installer and observed local CLI are 2026.12.4. The application Gateway packages are 2026.12.6. The bridge uses the 2026.12.1 SDK and declares peer compatibility with 2026.11.5, 2026.11.10 and 2026.12.1. These are the existing transition settings. The shipped manifest blocks production promotion of 2026.12.6 and 2026.12.7. No stable artifact met the production gate and the single-runtime operating policy is therefore pending activation. Historical contract paths and authorized recovery remain necessary during this transition.

The following production scans used fresh local arm64 npm installs with lifecycle scripts disabled. A package entry can inherit vulnerability status through dependencies. Unique advisories are deduplicated by the npm advisory identifier.

| Exact runtime | Critical | High package entries | Unique high advisories | Moderate package entries |
| --- | ---: | ---: | ---: | ---: |
| 2026.10.35 extended-stable | 0 | 7 | 30 | 13 |
| 2026.11.5 | 0 | 6 | 29 | 14 |
| 2026.11.10 | 0 | 5 | 26 | 12 |
| 2026.12.4 | 0 | 5 | 26 | 12 |
| 2026.12.6 | 0 | 5 | 26 | 12 |
| 2026.12.7 | 0 | 5 | 26 | 12 |

The 2026.12.7 audit identified `ws@8.22.0`, npm's bundled `tar@7.5.22` and `undici@6.29.0` in the resolved graph. The npm and OpenClaw entries propagate dependency findings. The Gateway uses WebSockets. There is no verified exclusion for the bundled packages on all supported install/update paths. AgentOS application overrides do not apply to an independent npm runtime install or OCI image. Treat historical runtime evidence as migration and compatibility evidence. Keep affected test Gateways isolated on loopback, and keep operator ingress behind existing authentication and network controls until an eligible upstream package is available. [OpenClaw 2026.12.7](https://github.com/openclaw/openclaw/releases/tag/v2026.12.7) · [WebSocket advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

The exact runtime tags in the table resolve to the source commits embedded in the audited packages. The registry confirmed the existing Railway 2026.11.10 OCI index digest `sha256:230afbdd8344310cac1e2d8e5dfad67315e82f3757692014310e77653639acb0` for Linux amd64 and arm64 manifests. The 2026.12.7 index is `sha256:130ce30aa55de9bd93d766fdfe6a11fc551515c5fd138a1cf2812f668e374cb0`. These are registry observations from the two tags. The live Railway deployment and image contents were outside the scope of these npm scans.

The GitHub application release tag is `agentos-v0.11.1`. The public npm dist-tag query returned `@sapienx/agentos@0.8.0`, and the explicit npm query for 0.11.1 returned 404. The public npm query for the bridge name returned 404. These observations leave distribution parity unverified. The bridge's ClawHub publication is independent of its npm name.

The official 2026.12.7 release resolves to source `717efdcffbbea0a66b5c6113889e1d0562550e3c`. Its npm package integrity is `sha512-2PIeN4XoEa9xzHh+mg2XX54uxaLUzpnbSysDePqxVC1Cipr+T3/lRWMNNlmlQDjZEhKHbHtrU7l3NBMo4i6CVQ==`. The 2026.12.6 identity and migration evidence remain in the [prior audit](openclaw-2026.12.6-compatibility-audit.md).

No historical compatibility path was retired during this blocked transition. The existing five-read reconnect reduction and native shared MCP status remain in place. Review and remove old execution-only shims against the eventual certified target. Keep authorization, diagnostics, migration and verified recovery paths.

## Operational evidence during transition

The previous exact 2026.12.6 Gateway established 76 native operations out of 88 checked, ten degraded and two unsupported, with no active CLI fallback. The 2026.11.5 and 2026.12.4 source fixtures both passed migration, backup verification and restore with the source runtime. Linux arm64 foreground update succeeded. The service-managed macOS transition and native Windows distribution acceptance remain outstanding. Existing exact runtime coverage does not establish a safe release or a live deployment.

The mobile Canvas previously clipped the connection trigger when fitting a selected workspace with the 20-agent fixture. The mobile zoom range now lets the fit include the nodes, and fitting a compact manager workspace uses that workspace's existing framing. Touch opens Connect apps after fitting in emulated Chromium and WebKit with light and dark themes. The zoomed-out controls still scale with the canvas. This test does not cover a physical iPhone or every gesture.
