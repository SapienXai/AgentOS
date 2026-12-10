# OpenClaw 2026.12.6 migration and recovery

| Disposable source | State schema | Agent schema | Native Doctor and reconnect | Verified restore and rollback |
| --- | --- | --- | --- | --- |
| 2026.11.5 | 36 to 42 | 38 to 45 | Pass | Pass |
| 2026.12.4 | 41 to 42 | 43 to 45 | Pass | Pass |

The exact-package migration harness verified the source backup, database changes, Gateway reconnect, normalized OpenClaw policy and recovered state. The fixtures included workspaces, agent settings, persisted assistant history, skills, memory, cron and synthetic account and provider configuration. After native migration and an idempotent recovery pass, the harness restored the source backup and original package together and verified the assistant transcript and original schema versions. Both isolated fixture roots were cleaned up. The operator Gateway and data were outside these experiments.

The native Gateway `update.run` also completed 2026.12.4 to 2026.12.6 in approximately 55 seconds in a disposable Linux arm64 foreground service. The genuine OpenClaw run record observed package staging and validation, activation, restart and plugin checks. The target build reported healthy and its configuration passed validation. A packaged foreground service exercises a different path from a service-manager handoff. The isolated macOS fixture could not complete managed installation because OpenClaw refused to register the service with the fixture's temporary HOME and state paths. The existing managed-update certification requirement remains open.

Controlled migration and restore evidence does not authorize the target or its rollback runtime for normal operation. Apply the [Single Certified Runtime policy](openclaw-single-certified-runtime.md) and verify both artifact identities and security before starting an operator upgrade.

## Operator sequence after approval

1. Record the running CLI and Gateway build, the configured data and workspace locations, the wrapper and image identity, and the currently running AgentOS source. Confirm the Gateway can read the sessions and workspace data you intend to preserve.
2. Quiesce writes using the supported service controls. Back up configuration, state databases and their consistent sidecars, workspace files, and AgentOS-owned coordination metadata. Store the recovery archive privately and verify checksums and a restore to an isolated location. Back up external database families using their own supported procedures.
3. Keep the source binary or exact container digest available. Run the approved, version-specific OpenClaw update path. Verify the package, protocol and build from the reconnected Gateway, then verify its agents, session history, scheduled work and operator permissions before re-enabling traffic.
4. On failure, preserve diagnostics and stop new writes. Restore the verified source backup and matching source runtime together. Use the tested native recovery route where it applies. A binary downgrade alone cannot reverse database migrations. Verify the recovered source against the original inventory before resuming work.

Reproduce with `pnpm openclaw:migration-release-e2e` and `OPENCLAW_MIGRATION_VERIFY_ROLLBACK=1`. Set both `OPENCLAW_MIGRATION_SOURCE_*` and `OPENCLAW_MIGRATION_TARGET_*` variables for `PACKAGE`, `VERSION`, `COMMIT`, `BUILD`, `STATE_SCHEMA` and `AGENT_SCHEMA` from the independent exact packages. Set `OPENCLAW_MIGRATION_OUTPUT` to a private evidence path. The harness uses disposable loopback Gateways and writes synthetic state. The results cover the local SQLite fixture and do not certify external PostgreSQL, production accounts or a live deployment.
