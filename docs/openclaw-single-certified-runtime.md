# Single Certified OpenClaw Runtime

AgentOS develops and tests against one exact official stable OpenClaw release. Production distribution of that release requires separate certification. OpenClaw owns execution and durable runtime state. AgentOS owns the operator experience and release compatibility policy.

## Normal operation and recovery

The development target aligns the native contract, installer, Gateway SDK pair, plugin declarations and deployment pin. Verify the official package, build and image identities independently. An upstream packaging constraint needs a documented exception backed by evidence and review.

The connected runtime is an observation. Keep its version, identity, protocol and negotiated capabilities separate from the policy target. Runtime operations require the applicable authorization and observed native capabilities. Older, newer and beta Gateways remain accessible for those supported operations, diagnostics and recovery. AgentOS must never change an external Gateway without authorization.

Keep a verified previous bundle and its compatible backup for recovery. Restore the runtime and state together. Use the existing [migration and rollback runbook](openclaw-2026.12.6-migration.md) for disposable migration checks and require a secure recovery target before promoting.

## Certification lifecycle

1. Main CI runs app checks, required compatibility probes, and Mission Control smoke. The separate Production Certification workflow checks evidence freshness. Publication verifies successful development CI for the exact main checkout and rechecks the independent production gate.
2. [Release Watch](openclaw-upstream-release-watcher.md) discovers the newest jointly published stable release, checks official identity and static contracts, and audits a clean production dependency graph. A missing or blocking audit leaves the intake blocked. A clear scan permits further review.
3. Run exact-runtime identity, transport, authorization, lifecycle and core-work tests. Expand coverage for affected scopes, events, implementation, storage, update and recovery paths. When evidence is incomplete, use the full required lanes. Bind evidence to the runtime artifact, code SHA, lockfile, platform and test conditions.
4. Record explicit artifact approval, platform security and acceptance, and rollback proof in reviewed production acceptance. Commit the aligned target and evidence through the existing provenance workflow. The production gate verifies the official package and the matched image digest, platform and lockfile, runs a fresh runtime and app audit, and binds publication to the accepted artifact.

The Compatibility Lab produces reports and scorecards for review. Local manifests may restrict production compatibility. Official distribution requires the shipped single-runtime policy and reviewed exact-artifact evidence.

An authenticated owner can select a stable or beta release from the official npm registry. AgentOS verifies the package name, exact version, canonical tarball URL and SHA-512 integrity. An optional npm audit reports findings in a sampled dependency graph. The review shows available advisories and whether information is missing. The owner must accept the risks before installing. The AgentOS production promotion process applies its own security and certification checks.

On a supported local npm service, AgentOS checks that the running OpenClaw service owns the connected port and uses the same configuration. It binds consent to the package identity and current Gateway connection. It requires the native exact-version dry run and a verified native backup. It passes the integrity-checked tarball to the native updater and lets npm resolve its dependencies from the official registry. The fresh installer uses the same verified archive. OpenClaw owns activation, migration, rollback and the durable run record. Other installation types use their host’s native workflow.

For portable archive recovery, use the native restore command and the archive's matching release. Resolve the restore directory's parent with `pwd -P` before supplying a fresh path to `--target`. On macOS use the resolved path, for example `/private/tmp` when `/tmp` points there. OpenClaw 2026.12.4 can verify and extract an archive through a symlink but then fail to read the restored client credential receipt. Repeat the native restore to a fresh canonical destination and verify authenticated Gateway startup before switching any live state. [OpenClaw backup and restore guide](https://docs.openclaw.ai/install/backups)

AgentOS can change the local binary selection when both paths resolve to the same executable. Same-version configuration recovery is available on a local service. Use [OpenClaw recovery](https://docs.openclaw.ai/install/updating/rollback-and-recovery) to restore a verified executable and compatible full-state backup.

Archive verification checks the backup itself. In a disposable 2026.12.4 LaunchAgent, native backup verification and extraction succeeded, but the restored Gateway reported `Client credential receipt has an invalid relative source identity`. Preserve the pre-restore runtime state until the recovered Gateway authenticates and its sessions are visible. AgentOS shows a rollback as restored only after observing an authenticated Gateway on the previous version.

Run `pnpm check:production-release --check-runtime-policy` to diagnose repository alignment without running production acceptance. This command cannot generate a publication plan. It checks the shipped policy, installer, SDK package and lockfile identities, bridge metadata, and the immutable Railway image pin. Registry and platform identity still require evidence for the selected artifacts.

## Transition status

**Production promotion remains blocked.** The [runtime descriptor](../lib/openclaw/runtime-target.json) sets the development target for the fresh installer, Gateway SDK, bridge, compatibility checks and Railway image. Production promotion requires fresh certification and a passing runtime dependency audit for that exact artifact. Owner-managed updates follow native verification and informed consent.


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

## Reproduce direct chat verification

Use a clean, disposable checkout with the pinned workspace dependencies. Keep private environment files and operator state out of the checkout. Write the report outside the repository so that its provenance records the exact clean revision.

```sh
OPENCLAW_OFFICIAL_PRODUCTION_PACKAGE=packages/openclaw-agentos/node_modules/openclaw \
OPENCLAW_OFFICIAL_PRODUCTION_OUTPUT="$(mktemp -d)/native-chat.json" \
pnpm openclaw:official-production-cert
```

CI starts a loopback Gateway and uses the official AgentOS client with a deterministic local provider. The eight required checks cover a persisted turn, partial streaming, withdrawal of one queued message, cancellation of the active turn, steering, transcript injection, reconnect with an idempotent replay, and a delegated run. OpenClaw owns admission, ordering, execution, and history.

Two additional checks can run in the same command by setting environment variables.

- Set `AGENTOS_CHAT_BROWSER=1` after a production build with Playwright Chromium installed. The test starts a temporary Next server and checks that unauthenticated access is rejected. Two browser contexts talk to separate agents in one disposable workspace. The first queues a follow-up and goes offline while the second answers. After reconnection and reload, the test checks transcript isolation, three submissions and three inferences. The provider is deterministic.
- Set `AGENTOS_CHAT_OLLAMA_MODEL` to the exact name and tag of an installed local model on loopback port 11434. This checks real incremental output, saved model identity and cancellation during a second response. The test does not download a model.

The browser and local inference checks have separate report entries. Their absence means those checks were not requested. This procedure does not establish live channel delivery, hosted model access or release readiness.

For repeatable UI fault injection, run `pnpm exec playwright test tests/browser/agent-chat-*.spec.mjs`. These tests simulate long elapsed time, unavailable history, delayed streams, agent switching and rapid submissions. They check the operator view, including draft preservation and recovery without automatic resubmission. The Gateway remains authoritative for run and queue state. A missing active ID triggers a history read. Only a matching final reply can retire a still-open observer as completed.
