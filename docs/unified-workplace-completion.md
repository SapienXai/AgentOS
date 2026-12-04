# Unified workplace completion

Evidence recorded on December 4, 2026 against AgentOS `c1ddd7f3` and OpenClaw 2026.12.1. The repository's recommended OpenClaw version is 2026.11.5.

## Ownership and capability gaps

| Surface | Owner and existing integration | Verified gap |
| --- | --- | --- |
| Employee placement | OpenClaw owns agent identity, workspace, sessions, and template lifecycle. AgentOS projects native workspace membership from inventory and the workspace manifest. | The installed Gateway rejected a `workspace` override on `templates.add.plan`. Native projects grant operators scoped session placement in a registered checkout. This contract supplies neither permanent employee membership nor a shared resource grant for an independent template workspace. |
| Knowledge | AgentOS owns the approved workspace corpus. OpenClaw owns configuration and retrieval through per-agent `memory.search.extraPaths`. | An existing employee had no product action to connect the already indexed corpus. Knowledge now supports that action with the same native binding used during hire. |
| Media and direct files | OpenClaw owns native file and sandbox authorization. AgentOS Files and Knowledge project managed workspace resources. | The existing text ingestion flow does not carry binary media. The live employee reported that its effective tools could not acquire the binaries within the requested constraints. Public assets verified by the operator were staged for the existing employee. |
| Accounts | Existing Account ACL, origin policy, task binding, and browser lease determine access. | An approval-required account target cannot currently be dispatched through the AgentOS mission path. No verified GhostChat account binding was available for the employee. |
| Collaboration | OpenClaw owns task, agent, session, and tool access, including cross-agent policy. | No authorized second employee or verified peer handoff in the live GhostChat workplace was established. |

[Native templates](https://docs.openclaw.ai/cli/templates) · [Native projects and session placement](https://docs.openclaw.ai/web/control-ui/sessions-and-sidebar) · [Workspace file boundaries](https://docs.openclaw.ai/concepts/agent-workspace)

## Implemented scope

Knowledge → Employees → Connect shared knowledge connects the active workspace's indexed library for an existing employee. The operation requires `workspace.manage` and a native `config.patch` authorization check. It resolves the selected employee through workspace inventory, checks the current native workspace entry, verifies that the real corpus directory remains at its expected path, and uses the current config revision to preserve other extra paths. Existing bindings are idempotent. Unconfirmed writes remain pending. Disabled per-agent memory search and unsupported remote filesystem access fail closed. This action does not grant direct file or account access.

## GhostChat evidence

- The existing Growth Manager, `growth-manager-71cf2861-033`, remains in GhostChat Growth 2.0. Its prior product brief, marketing kit, operations history and ledger remain in place. The manifest still has no declared shared knowledge sources.
- The native research job `28a18261-a920-4452-8f92-04429a756a88` recorded successful GPT‑6 Luna results at 00:07, 00:09 and 12:00 Istanbul time on December 4. The first was a manual trigger; the latter two were clock-triggered. The noon session `64d8043f-f08b-4049-ba81-c558fcd2b67f` continued the ledger from 16 to 19 unique keys, adding Slashdot, GeekNews and Futurepedia. No external delivery was requested.
- AgentOS mission `dispatch-991f3945-5973-4783-974d-180a11948617` reached native admission and then stalled when native OAuth credential refresh was unavailable for that session. Direct Gateway run `e0f872a0-b871-4d2d-bc25-466905f4b94c` completed a read-only review with the active employee; it did not complete the binary asset task. The direct run does not certify the AgentOS dispatch path.
- The official public logo and banner matched the product-site checkout byte-for-byte. The logo is 300×298 PNG and the banner is 1536×1024 JPEG. The operator staged them in the single task deliverables folder. File types, dimensions and hashes were checked before staging. No identity or access information was staged. The existing Growth Manager then opened both files with its native image reader and wrote `deliverables/ghostchat-public-kit-2026-12-04/marketing-kit.md` in real GPT‑6 Luna run `3c787b5f-4b94-4c71-a760-69a165425e6e`. It confirmed the MIME types, attributed the operator's provenance check and marked image details it could not assess as unverified. An independent AgentOS verification mission completed in dispatch `dispatch-51309ab5-09b7-427b-a309-071ca2c1f9b8` and session `2d5a585c-40a4-4376-ab49-aca2108b1fae`. The reply named both assets and quoted a claim present in the kit. The pre-existing employee files retained the same hashes.
- Launching Next exposes a free submission path. The public form requires submitter identity and a human check. The existing draft has no verified receipt, and public listing status remains unresolved. [Official form](https://www.launchingnext.com/submit/)

## Acceptance decisions

| Gate | Decision | Evidence or blocker |
| --- | --- | --- |
| Unified Workplace Membership | PARTIAL | Native Custom hire preserves the selected workspace. Ready-made Add gives the worker a dedicated physical workspace and has no proven persistent organizational grant. |
| Ready-made Employee Resource Enablement | PARTIAL | An existing template employee can connect to the corpus of its own selected workspace. Cross-workspace grants remain blocked. |
| Shared Knowledge & Media | PARTIAL | The isolated Gateway verifies native shared-memory retrieval and index-level removal. The live Growth Manager opened both staged image binaries and wrote a new kit. No live same-source proof across two employees and no direct file revocation proof. |
| Shared Account Authority | NO-GO | No verified employee link to an authorized GhostChat account or two task-bound leases. |
| Native Collaboration | NO-GO | No live pairwise authorized handoff and returned artifact. |
| Unattended Operation | GO for research | Two distinct native clock triggers completed with the real model and continued the ledger. External account use remains outside this result. |
| GhostChat Real Growth Operation | PARTIAL | Real research and a verified marketing kit exist. Submission is blocked on submitter authority and the platform's human step. |
| End-to-end Employee UX | PARTIAL | The same-workspace resource control reuses Knowledge and the existing assignment dialog. AgentOS completed the live kit verification. Ready-made adoption and task-bound account access remain open. |

## Regression results

- Passed TypeScript, 106 focused tests, production build, and the live Gateway compatibility check. ESLint passed with one existing unused-import warning. The build reported its existing file-tracing warning.
- Passed isolated Chromium and OpenClaw 2026.12.1 certification. The product dialog connected the existing template-installed monitor to its own workspace library. The original monitor and a newly hired custom employee both retrieved the shared test fact. An anonymous request and a different-workspace employee were rejected. Retrieval survived the isolated Gateway restart and stopped for the employee whose index entry was removed. The first browser attempt exposed an ambiguous employee field label; an explicit label association and scoped Knowledge URL corrected the test and the user-facing field.
- Fixture tests covered the guarded config revision, preserved existing paths, disabled memory search, and a symlinked corpus outside the authorized location. This is index-level isolation evidence. Workspace filesystem policies and account revocation retain independent acceptance gates.
- The repository base was confirmed against GitHub main. This change set is in the local working tree.
