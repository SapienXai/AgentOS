# AgentOS releases on ClawHub

SapienX publishes the [AgentOS Plugin](https://clawhub.ai/plugins/@sapienx/openclaw-agentos) as `@sapienx/openclaw-agentos`, with runtime ID `agentos`. The [AgentOS Skill](https://clawhub.ai/sapienx/skills/agentos) uses the existing `sapienx/agentos` listing. Its canonical source is `packages/openclaw-agentos/skills/agentos`, which is also bundled byte for byte in the plugin.

## Ownership and compatibility

OpenClaw owns plugin discovery, demand-loading for the `agentos` CLI command, skill discovery, Gateway state, permissions, and workforce execution. The bridge delegates to the separately installed AgentOS CLI. It resolves an absolute `AGENTOS_BIN`, an installed package, or an executable on PATH, in that order. The bridge runs shell-free, ships without runtime dependencies or lifecycle scripts, and only forwards known CLI operations. Exit 127 means the executable is absent.

The 0.12.0 bridge targets the exact OpenClaw 2026.12.7 SDK. The native matrix follows `openClawTestVersions` in `release.json`. Core runtime certification remains a separate gate.

The current Core CLI is distributed through [GitHub Releases](https://github.com/SapienXai/AgentOS/releases), with per-platform SHA-256 checksums. The Core package on npm has its own release history. Use the published CLI pinned by `agentOsSmokeVersion` in `release.json` when reproducing the native checks below.

## Prepare a release

1. Run `pnpm release:sync X.Y.Z` from the last released checkout. This updates the Core version, desktop metadata, plugin, standalone skill and CLI fixture together. Verify `previousPluginVersion` against ClawHub. Update release notes, plugin changelog and skill change description. Run `pnpm check:release`.
   Build the candidate with Release AgentOS. Run Publish AgentOS with the candidate run ID in `candidate_run` for verification only. This checks all four CLI archives and launches the Windows and Debian installers without a publication job. Record exact archive, runtime, image, rollback and installer evidence before dispatching Publish all AgentOS channels on main with the certified version. It checks the production gate, publishes accepted GitHub assets, publishes npm and waits for both ClawHub workflows. If interrupted after publication, verify existing versions and resume only missing channels with their individual workflows. Never overwrite an existing version.
2. Run these checks from the repository root after installing the ClawHub CLI version pinned in `release.json`.

   ```sh
   pnpm install --frozen-lockfile
   pnpm --filter @sapienx/openclaw-agentos typecheck
   pnpm --filter @sapienx/openclaw-agentos test
   pnpm --filter @sapienx/openclaw-agentos pack:clawhub
   node packages/openclaw-agentos/scripts/publish-skill.mjs
   ```

3. Pass the resulting tarball to the artifact checker and native test. Use the unpacked, checksummed Core release and the exact OpenClaw npm runtime for the version under test. The native test creates its own profiles and temporary directories.

   ```sh
   node packages/openclaw-agentos/scripts/check-artifact.mjs /path/to/clawpack.tgz
   node packages/openclaw-agentos/tests/native-smoke.mjs \
     /path/to/openclaw/openclaw.mjs /path/to/clawpack.tgz \
     /path/to/agentos/package/bin/agentos.js 0.1.3 /path/to/previous-openclaw/openclaw.mjs
   ```

   Pass the public previous version and its compatible OpenClaw entry point to also test a public-to-candidate upgrade and standalone skill discovery. Exercise the skill in an isolated OpenClaw agent session with a local model and limited tools. Confirm it reads the skill, recommends the actual diagnostic command, and reports unavailable evidence as unknown.

4. Check local and Actions evidence before publication. Both release workflows default to dry-run and every pull request stays dry-run-only. The plugin workflow checks manifest/SDK compatibility, the packaged boundary, upstream runtime lint, and native installation on Linux, macOS, and Windows. The standalone workflow validates metadata, exact bundle parity, and native skill installation. The OpenClaw watcher probes newer stable releases and reports registry drift without advancing a dependency or publishing. The Core release workflow reports this evaluation independently.

## Publish and verify

- Dispatch `openclaw-agentos-package-publish.yml` on `main` with `publish=true`. The existing trusted publisher binds `SapienXai/AgentOS` to that filename. The official ClawHub reusable workflow stages the exact tarball that passed the native matrix and dry-run. The verification job waits for a public release, then checks scan status, SHA-256, and a fresh OpenClaw install from the public registry. To repeat the public checks for the prepared version without submitting it again, dispatch with `verify_only=true`.
- Dispatch `openclaw-agentos-skill-publish.yml` on `main` with `publish=true`. ClawHub currently requires an Actions `CLAWHUB_TOKEN` with permission to publish under `sapienx` for standalone skills. The official CLI previews that exact skill version and fingerprint and compares the submission fingerprint. After ClawHub completes its scan, the workflow verifies the public version and installs it in a fresh OpenClaw profile to compare canonical bytes. Never print the credential or put it in the repository.
- Verify the two public listings, report the commit and both workflow links, and keep any failed native or scan checks as blockers.

See the [ClawHub publishing guide](https://docs.openclaw.ai/clawhub/publishing) and [OpenClaw SDK setup](https://docs.openclaw.ai/plugins/sdk-setup).

## Skill Card verification for 0.1.3

ClawHub published `sapienx/agentos` 0.1.3, and the public OpenClaw install matched both canonical skill files. In the December 2, 2026 verification run, `clawhub skill verify sapienx/agentos --version 0.1.3 --json` returned `security.status: clean` and `decision: fail` with `card.missing` as the only reason. The observed source fingerprint matched the publication dry-run.

ClawHub generates and attaches the card. Its [Skill Card Worker](https://github.com/openclaw/clawhub/actions/workflows/skill-card-worker.yml) was disabled when inspected. Once ClawHub attaches the card, run the standalone skill workflow with `verify_only=true` to recheck the same public version and download without publishing again. [Verification run](https://github.com/SapienXai/AgentOS/actions/runs/46841103844)

## Trusted-publisher status polling

In the plugin 0.1.3 release, the ClawHub reusable workflow accepted the OIDC submission. Its `--wait` status check then tried to mint the same authorization transaction and failed with `This trusted publish authorization transaction was already minted`. The exact version remained pending in the public registry with security checks queued.

The release workflow uses the reusable workflow's asynchronous submission mode and polls the public package publication endpoint separately. A release still requires a published state, a clean scan, an exact SHA-256 match, and a native install. [Original release run](https://github.com/SapienXai/AgentOS/actions/runs/46851744564/attempts/2)

## Offline Gateway regression test

With AgentOS Core 0.11.0, OpenClaw 2026.12.1, and a disposable config whose loopback Gateway port has no listener, `openclaw gateway status --json` exits zero and correctly returns `rpc.ok: false` and `rpc.connectFailure.kind: unreachable`. The published Core CLI interprets the command exit status and connection-related text as a healthy Gateway. As a result, `openclaw agentos doctor --deep --json` reports `Gateway: ok/reachable` even while deep protocol and required-method probes report warnings. The bridge forwards the Core CLI output verbatim.

Reproduce with the native smoke command above and the checksummed AgentOS Core 0.11.0 CLI archive. The test creates the offline loopback config and fails at the JSON Gateway assertion on OpenClaw 2026.11.5, 2026.11.10, and 2026.12.1. Core 0.11.1 uses the structured RPC result. The package workflow tests that Core version before publishing the bridge.
