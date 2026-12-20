# AgentOS Phase 5 verification, 2026-12-20

**Release blocked.** The isolated runtime certificate covers code ac9e79a4 and the [18 evidence groups](openclaw-2026.12.7-pre-merge-final-certification.json) committed in 91ba9407. The certificate records 85 skipped statuses and 69 expected authorization denials. These counts have different scopes. No live deployment, credentials, real model billing or external delivery were tested.

[Machine-readable measurements](agentos-phase-5-2026-12-20.json) bind the tested CLI, source, npm integrity and image manifests. The operator's installed CLI reported 2026.12.8. The isolated candidate ran 2026.12.7. The Railway pin identifies a base image only.

## Runtime and recovery

- The populated-work suite exercised 40 real Gateway runs with a local provider fixture and two permission levels. A separate adapter simulation replayed 120 persisted submissions across six scenarios.
- Two normal migration runs and two additional crash drills used the repository migration harness with 2026.12.6 as source and 2026.12.7 as target. Both use state schema 42 and agent schema 45. Each run verified a native backup, migrated populated state, ran Doctor, restored the backup and started the previous Gateway.
- The isolated crash probe extended the harness with one disabled native cron job and one completed chat turn. It checked the exact job ID before migration, after upgrade and after restore, killed only the disposable target Gateway with SIGKILL after the completed turn, then required one assistant turn and one provider completion. This covers a quiescent checkpoint. In-flight external writes, new work after backup and schema-changing recovery remain unverified.
- Production dependencies passed the AgentOS high-severity threshold. The separate OpenClaw npm audit blocked both the pinned version and the newer candidate. Trivy scanned both pinned Linux platform images for high and critical findings. Counts are per platform and include repeated affected package locations. Do not promote either version on this evidence.

## Distribution decisions

The [prior approval record](agentos-0.12.0-production-acceptance.json) belongs to another candidate. No approval carries forward.

| Channel | Decision for ac9e79a4 | Remaining proof |
| --- | --- | --- |
| Railway | Blocked | Remediated image, exact deployed build, post-deploy checks and production rollback |
| npm CLI | Pending | Approved tarball and isolated install on each target |
| CLI Linux x64 | Pending | Archive install and launch |
| CLI Windows x64 | Pending | Archive install and launch |
| CLI macOS arm64 | Pending | Archive install and launch |
| CLI macOS x64 | Pending | Archive install and launch |
| macOS arm64 DMG | Pending | Clean install, distribution signing, notarization and update |
| Windows x64 setup | Pending | Clean install, signing and update |
| Linux x64 DEB | Pending | Clean install, updater signature and update |
| Linux x64 RPM | Pending | Clean install, updater signature and update |
| Linux x64 AppImage | Pending | Clean install, updater signature and update |
| OpenClaw plugin | Pending | Candidate package install and compatibility matrix |
| Skill distribution | Pending | Candidate archive and install check |

Re-run dependency and image gates on an upstream fix, then certify the exact promoted code and artifacts before requesting publication approval.
