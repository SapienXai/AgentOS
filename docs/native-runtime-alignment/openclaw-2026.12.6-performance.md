# OpenClaw 2026.12.6 performance acceptance

The pre-upgrade AgentOS revision is `9fe8cc20bb5460c6cd74ca48acd74d299deded3c`. The installed and clean-install runtime is OpenClaw 2026.12.4. OpenClaw 2026.11.5 is the supported minimum and recommended version at that revision. The historical performance report used 2026.11.10 and remains a separate reference.

## Measurement plan

Run the existing performance harness on the same Apple Silicon host with Node 24.22.1, pnpm 10.30.3, production builds, native resource defaults, isolated loopback Gateways and fresh synthetic workspaces. Keep the deterministic provider, warmup, sampling cadence, task admission, and saved reply checks identical across matched trials. Report 2026.12.4 as the operational baseline, and report 2026.11.5 separately where the old runtime supports the workload.

The sustained workload retains its historical 60-minute window, five turns every 30 seconds and 600 expected replies. The additional soak is limited to 30 minutes per the execution brief. Use a 15-minute idle measurement for acceptance and separately identify the 90-second idle window in the historical sustained workload. Use the existing concurrency, recovery, startup, process and RPC instrumentation. Identify any constrained or unavailable workload and keep it out of a passing verdict.

Use nearest-rank p50/p95/p99 from equivalent completed work. Require each scheduled synthetic task to complete with the persisted expected result, with zero duplicate effects, lost admitted work or unrecovered crashes. Compare warm snapshot and turn p95 and p99 with a 15% regression tolerance, median idle and peak RSS with a 15% tolerance, median CPU with a 20% tolerance, and authenticated cold readiness with a 20% tolerance. Investigate larger regressions with repeat trials and resource attribution. Report per-process RSS separately and identify shared-page accounting limits. Separate local model results from orchestration measurements.

## Completed preliminary measurements

The first representative window with the exact 2026.12.6 Gateway ran for 900 seconds. All 150 admitted fixture turns had unique run keys and verified replies. The stream recorded no error and the disposable services stopped. The completion p50, p95 and p99 were 727, 1,367 and 1,551 ms. These results used the intermediate AgentOS build at `14f85073`. The release security update was commissioned separately at `fbd2d2e0`.

The packaged startup lane used six starts per workload. The baseline median and maximum times to usable AgentOS HTTP were 2.11 and 2.94 seconds from clean state. The hardened candidate measured 1.55 and 1.79 seconds. Authenticated warm Gateway restart medians were 5.52 seconds on the baseline and 3.73 seconds on the hardened candidate. Startup tests ran during other isolated work on the same host.

The first 50-agent ramp recorded 250 verified turns per build. Combined median RSS rose from 3,972 to 4,572 MiB. Gateway processes accounted for the increase in sampled RSS. Combined median macOS physical footprint was 5,393 and 5,318 MiB in the same runs. Repetitions and cross-version controls recorded physical footprints between 4,954 and 5,295 MiB. Shared RSS pages and host contention limit causal attribution. The hardened candidate's first ramp still verified 100/100 turns at 20 agents and 250/250 at 50 agents. Its p95 values of 4,736 and 7,644 ms exceeded the corresponding initial baseline values of 2,707 and 6,617 ms. This trial overlapped the live and packaging checks.

The standalone load/recovery probe observed OpenClaw rejecting one snapshot because the active run changed during its history read. The repeat harness records that exact transient response, re-polls within the original read-attempt budget and retains the raw retry markers. The submitted turns and concurrency remain identical.

## Reproduction

Use `run-audit.sh` in [the existing benchmark directory](performance/README.md) with the pre-upgrade AgentOS revision and exact 2026.12.4 package for the baseline. Use the hardened candidate and exact 2026.12.6 package for the candidate. Set `AGENTOS_AUDIT_OPENCLAW_VERSION` to the runtime being measured. Use separate output directories for each trial.

Run `sustained` for the historical 60-minute workload, `idle` for the 15-minute idle window and `soak` with `AGENTOS_AUDIT_SECONDS=900` for the representative acceptance window. Use `AGENTOS_AUDIT_CONCURRENCY_MAX=50 AGENTOS_AUDIT_ROUNDS=5 AGENTOS_AUDIT_CONCURRENCY_ONLY=1` with the `short` lane to repeat the concurrency comparison. For a report, place each trial's raw NDJSON in the report directory's `raw` subdirectory and use the existing `summarize.py` command. The reports now include 50-agent results, the separate soak and idle windows, and macOS physical-footprint samples when available.
