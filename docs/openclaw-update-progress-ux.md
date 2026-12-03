# OpenClaw update progress and reconnection

## Feature and UI decision

The operator should follow one update through installation, Gateway downtime,
reconnection and verified completion without refreshing or repeating the mutation.
OpenClaw owns the update, durable run ID, events, phases, restart and recovery.
AgentOS composes those facts into an operator projection and stores only browser
correlation metadata. It does not create a second updater or runtime ledger.

The Updates page centers one OpenClaw card. It shows the version, current status
and the action available to the operator. A certified update starts from one
click. Compatibility acknowledgment remains explicit when required. During an
update, the same card shows four steps based on native phases and automatically
reports reconnection and verification. The update log, AgentOS application
updates and advanced tools are available on demand. Status changes are announced,
and motion respects reduced motion preferences.

## Observation and recovery

- The authenticated `/api/openclaw/update-progress` SSE route uses the existing
  Gateway event bridge for `update.run.changed`. Serialized native reads reconcile
  missed events and reconnects. A stream failure automatically reconnects through
  EventSource; it never repeats `update.run`.
- Reads omit CLI registry discovery and use bounded native read timeouts. Last
  known phase/run survives missing snapshots; older reads cannot rewind progress.
- Browser metadata correlates a newly requested operation with its native run.
  It survives navigation/reload, expires after one day, and is never evidence of
  installation or success. A native active run also restores tracking by itself.
  An older browser attempt can clear when a verified native run and the running
  version both match its requested target.
- Native diagnostic step text is accepted at the Gateway boundary, redacted and
  bounded during projection so detailed output cannot invalidate the run record.
- A lost POST response remains an unknown admission/outcome while observation
  continues. Explicit admission rejection does not become a running operation.
- Native failed/rolled-back/skipped records remain visible with a review path.
  Healthy runtime alone cannot turn a failed record into success.
- After reconnect or reload, completion requires a succeeded native record with
  restart/version evidence, the actual running version, healthy Gateway,
  applied valid configuration, current native authorization, and the central
  required Gateway capability/protocol contract. An optional method such as
  `sessions.get` must not become an extra hidden release gate.

## Access and ownership

Observation requires `runtime.use`, rechecked during streaming against the same
actor. Responses contain only the normalized run/progress fields and are redacted,
uncached and closed on cancellation. Existing mutation permissions, single-use
confirmation, admission serialization and native updater delegation remain intact.

Validation covers outage retention, ordering, run correlation, browser metadata
validation/expiry, read-only observation, native completion evidence, missing
required capabilities, optional-method omission and negative health/auth/config
states. No new live upgrade or Gateway shutdown is required for these checks.

## Implementation inventory and validation

| File | Responsibility |
| --- | --- |
| `components/operations/updates/openclaw-update-progress-panel.tsx` | Responsive progress, reconnect, failure and verified completion panel. |
| `components/operations/updates/updates-page-content.tsx` | Native mutation submission, persistent correlation and automatic result reconciliation. |
| `hooks/use-openclaw-update-progress.ts` | Reconnecting EventSource observation. |
| `lib/openclaw/update-progress.ts` | Ordered progress merging and bounded browser metadata validation. |
| `lib/openclaw/application/update-progress-service.ts` | Lightweight native observation and normalized progress projection. |
| `app/api/openclaw/update-progress/route.ts` | Authenticated, redacted SSE with serialized reconciliation and cleanup. |
| `lib/openclaw/application/native-doctor-service.ts` | Durable completion verification and central required-capability checks. |
| `components/mission-control/sidebar.tsx` | Deterministic connecting text during initial hydration. |
| `components/operations/operator-truth-indicator.tsx` | Deterministic initial connection freshness label. |
| `tests/openclaw-update-progress.test.ts` | Outage, ordering, correlation, metadata and read-only route regression coverage. |
| `tests/openclaw-native-doctor-service.test.ts` | Durable completion, required/optional capabilities and negative evidence tests. |
| `tests/openclaw-normal-update-surface.test.ts` | Canonical native mutation and event observation boundaries. |
| This document | Ownership, UI decision, security and validation record. |

Live read-only observation on OpenClaw 2026.12.1 verified the completed update
from 2026.11.10. The local compatibility report passed. A Chromium fixture on
desktop and 320 px mobile covered the update card, keyboard disclosure, one
submission, Gateway interruption, verification and reload recovery. The
interruption and submission were exercised with fixture responses.
