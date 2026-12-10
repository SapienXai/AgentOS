# OpenClaw 2026.12.6 performance acceptance

The pre-upgrade AgentOS revision is `9fe8cc20bb5460c6cd74ca48acd74d299deded3c`. The installed and clean-install runtime is OpenClaw 2026.12.4. OpenClaw 2026.11.5 is the supported minimum and recommended version at that revision. The historical performance report used 2026.11.10 and remains a separate reference.

## Measurement plan

The measured host was an Apple M5 Pro with 18 logical cores, 48 GiB RAM and Darwin 27.2.0. Both trials used Node 24.22.1, pnpm 10.30.3, production builds, native resource defaults, isolated loopback Gateways and fresh synthetic workspaces. The sustained runs configured 20 agents in four workspaces, warmed five deterministic turns and sampled the AgentOS and OpenClaw process trees every five seconds. Resource samples exclude the benchmark harness and provider proxy. The 2026.12.4 operational baseline ran Next.js 16.2.0 from `9fe8cc20`. The security-hardened 2026.12.6 candidate ran Next.js 16.5.1 from `fbd2d2e0`. The 2026.11.5 fixture separately covered compatibility, data migration and rollback.

The sustained workload retains its historical 60-minute window, five turns every 30 seconds and 600 expected replies. The additional soak is limited to 30 minutes per the execution brief. Use a 15-minute idle measurement for acceptance and separately identify the 90-second idle window in the historical sustained workload. Use the existing concurrency, recovery, startup, process and RPC instrumentation. Identify any constrained or unavailable workload and keep it out of a passing verdict.

Use nearest-rank p50/p95/p99 from equivalent completed work. Require each scheduled synthetic task to complete with the persisted expected result, with zero duplicate effects, lost admitted work or unrecovered crashes. Compare warm snapshot and turn p95 and p99 with a 15% regression tolerance, median idle and peak RSS with a 15% tolerance, median CPU with a 20% tolerance, and authenticated cold readiness with a 20% tolerance. Investigate larger regressions with repeat trials and resource attribution. Report per-process RSS separately and identify shared-page accounting limits. Separate local model results from orchestration measurements.

## Sustained workload

Both builds completed the full 60-minute window and the same 120 batches. Each verified 600 unique persisted replies with no failed turn, stream interruption or unexpected service exit. Both logged clean shutdown. The windows overlapped each other for about 15 minutes, and both also overlapped the intermediate sustained run and other local checks. These are same-work observations under different host contention. They cannot establish an isolated causal performance gain.

| Sustained measure | 2026.12.4 baseline | Hardened 2026.12.6 | Change |
| --- | ---: | ---: | ---: |
| Verified replies per hour | 600 | 600 | 0% |
| Completion p50 / p95 / p99, ms | 1,292 / 2,548 / 3,481 | 578 / 1,540 / 3,276 | −55.2% / −39.6% / −5.9% |
| Native admission p50 / p95 / p99, ms | 109 / 383 / 787 | 106 / 373 / 779 | −2.6% / −2.4% / −1.0% |
| First visible assistant text p50 / p95 / p99, ms | 1,192 / 2,398 / 3,367 | 485 / 1,348 / 3,095 | −59.3% / −43.8% / −8.1% |
| Combined RSS median / peak, MiB | 2,487 / 3,656 | 2,161 / 2,842 | −13.1% / −22.3% |
| OpenClaw process-tree median RSS, MiB | 2,208 | 1,917 | −13.2% |
| AgentOS process-tree median RSS, MiB | 263 | 244 | −7.1% |
| Combined physical footprint median / peak, MiB | 3,161 / 4,039 | 2,868 / 3,386 | −9.3% / −16.2% |
| Combined CPU median / p95, % of one core | 10.22 / 141.27 | 10.84 / 58.85 | +6.1% / −58.3% |
| AgentOS snapshot-delta events | 484 | 340 | −29.8% |

Each run provided 720 sustained process-tree samples. Between the first and last samples, observed Gateway `sessions.list` calls fell from 482 to 340 and `tasks.list` calls from 965 to 680. Sampled `chat.send` counts were equal at 595. These counters omit traffic outside that sampled interval. Separately, the event-bridge contract test verifies five fewer inventory reads per reconnect. Scheduled and on-demand reads continue to run independently.

The AgentOS event-loop window p95 was 12.124 ms in both runs. The Gateway's corresponding p95 was 12.132 ms before and 12.116 ms after. The candidate's whole-window combined RSS slope was +1,013 MiB/hour, compared with −463 MiB/hour on the baseline. In the first and last ten-minute segments the candidate OpenClaw tree's median physical footprint rose from 2,519 to 2,732 MiB, compared with 2,683 to 3,087 MiB on the baseline. The controlled recovery checkpoints below show that both Gateway processes released memory after load. Sustained memory trend and the effect of shared host pressure still require an isolated repeat.

## Serial concurrency comparison

These trials started after the sustained runs and ran one at a time. Each load level ran five rounds. Both trials stopped cleanly. At each level both recorded the same count of verified persisted replies.

| Active agents | Verified per build | Baseline completion p50 / p95 / p99, ms | Candidate completion p50 / p95 / p99, ms | p95 change |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 5 | 346 / 353 / 353 | 369 / 429 / 429 | +21.4% |
| 5 | 25 | 599 / 688 / 839 | 576 / 669 / 684 | −2.8% |
| 10 | 50 | 945 / 1,195 / 1,250 | 953 / 1,240 / 1,280 | +3.8% |
| 20 | 100 | 1,811 / 2,266 / 2,339 | 1,794 / 2,167 / 2,212 | −4.4% |
| 50 | 250 | 4,278 / 5,585 / 5,884 | 4,166 / 5,424 / 5,892 | −2.9% |

At 50 agents, median combined RSS was 5,096 to 5,222 MiB (+2.5%), peak RSS was 5,605 to 5,623 MiB (+0.3%), and median physical footprint was 5,046 to 5,174 MiB (+2.5%). A single upper observation exceeded the 15% p95 tolerance in the one-agent trial. Five turns provide insufficient tail coverage. The controlled 20- and 50-agent p95 findings did not reproduce the earlier heavy-test overlap regressions.

Warm snapshot p50/p95/p99 were 12/822/822 ms on the baseline and 15/362/362 ms on the candidate. Forced snapshot p50/p95/p99 were 1,785/1,868/1,868 ms and 1,376/1,395/1,395 ms. There were 13 warm and eight forced observations per version. Their tails are descriptive.

The unchanged rubric scored 81.4 and 86.2 on the generated reports with 11/14 and 12/14 eligible criteria, respectively. Applying the same category and overall formulas to the 11 common eligible criteria gives 81.4 and 89.0. Desktop and mobile page-load criteria lack a matched hardened dataset. These are partial scores and are not comparable with a fully covered historical score.

## Startup, idle, soak and recovery

The first representative window with the exact 2026.12.6 Gateway ran for 900 seconds. All 150 admitted fixture turns had unique run keys and verified replies. The stream recorded no error and the disposable services stopped. The completion p50, p95 and p99 were 727, 1,367 and 1,551 ms. These results used the intermediate AgentOS build at `14f85073`. The release security update was commissioned separately at `fbd2d2e0`.

The hardened build then completed its own 900-second representative window, with 150/150 verified unique turns, zero fixture failures and no stream error. Completion p50, p95 and p99 were 983, 3,004 and 3,565 ms while other validation was running.

The intermediate 60-minute trial produced 605 verified turns and stopped its services. It exited nonzero after admitting a 121st batch at the end of the deadline window. The harness now caps admission at the scheduled round count. This overrun is excluded from the matched 600-turn comparison.

The baseline and hardened candidate each completed a separate 900-second idle window. Combined RSS p50/p95/peak went from 1,127/1,945/3,258 MiB to 753/1,409/2,509 MiB. Median physical footprint went from 1,840 to 1,764 MiB. The target's RSS median was 33% lower and its physical-footprint median was 4% lower. Combined median CPU went from 7.05% to 7.81% of one core. The RSS figures can count shared pages in multiple processes.

The packaged startup lane used six starts per workload. The baseline median and maximum times to usable AgentOS HTTP were 2.11 and 2.94 seconds from clean state. The hardened candidate measured 1.55 and 1.79 seconds. Authenticated warm Gateway restart medians were 5.52 seconds on the baseline and 3.73 seconds on the hardened candidate. Startup tests ran during other isolated work on the same host.

The first 50-agent ramp recorded 250 verified turns per build. Combined median RSS rose from 3,972 to 4,572 MiB. Gateway processes accounted for the increase in sampled RSS. Combined median macOS physical footprint was 5,393 and 5,318 MiB in the same runs. Repetitions and cross-version controls recorded physical footprints between 4,954 and 5,295 MiB. Shared RSS pages and host contention limit causal attribution. The hardened candidate's first ramp still verified 100/100 turns at 20 agents and 250/250 at 50 agents. Its p95 values of 4,736 and 7,644 ms exceeded the corresponding initial baseline values of 2,707 and 6,617 ms. This trial overlapped the live and packaging checks.

The standalone load/recovery probe recorded 108/108 verified turns on the baseline. The first hardened run recorded 107/108. OpenClaw rejected one snapshot because the active run changed during its history read. The hardened repeat recorded 108/108 after three read retries for that exact response within the original read-attempt budget. It retained the retry markers and did not submit turns again. The main Gateway's physical footprint was 1.5 GiB before load, 3.8 GiB after the 20-agent phase and 1.9 GiB after 15 minutes of recovery on the baseline. The hardened repeat measured 1.8, 3.3 and 1.7 GiB at the same checkpoints. These samples show memory falling after load and cannot establish the longer-term memory trend.

## Reproduction

Use `run-audit.sh` in [the existing benchmark directory](performance/README.md) with the pre-upgrade AgentOS revision and exact 2026.12.4 package for the baseline. Use the hardened candidate and exact 2026.12.6 package for the candidate. Set `AGENTOS_AUDIT_OPENCLAW_VERSION` to the runtime being measured. Use separate output directories for each trial.

Run `sustained` for the historical 60-minute workload, `idle` for the 15-minute idle window and `soak` with `AGENTOS_AUDIT_SECONDS=900` for the representative acceptance window. Use `AGENTOS_AUDIT_CONCURRENCY_MAX=50 AGENTOS_AUDIT_ROUNDS=5 AGENTOS_AUDIT_CONCURRENCY_ONLY=1` with the `short` lane to repeat the concurrency comparison. For a report, place each trial's raw NDJSON in the report directory's `raw` subdirectory and use the existing `summarize.py` command. The reports now include 50-agent results, the separate soak and idle windows, and macOS physical-footprint samples when available.

## Bounded serial repeat

Both runs used one AgentOS production build (`WdUOrRtdhQ4F-xWBj7tBG`), Node 24.22.1, Next.js 16.5.1, five warm-up turns and the same loopback deterministic provider. OpenClaw 2026.12.4 ran first and was shut down before starting 2026.12.6. The build used code based on `c60d96be` with the mobile framing patch. No other AgentOS benchmark ran during the pair. Median host one-minute load still differed materially, at 9.92 versus 3.28. Treat the results as observations under those host conditions.

| Workload measure | 2026.12.4 | 2026.12.6 |
| --- | ---: | ---: |
| Single-agent verified unique replies | 60/60 | 60/60 |
| Single-agent p50 / p95, ms | 321 / 355 | 324 / 345 |
| 10-minute verified unique replies | 100/100 | 100/100 |
| Completion p50 / p95 / p99, ms | 1,781 / 4,115 / 4,672 | 600 / 1,171 / 1,618 |
| Native admission p95, ms | 293 | 171 |
| First visible text p95, ms | 3,900 | 1,051 |
| Combined RSS median, MiB | 2,213 | 2,655 |
| Combined physical footprint median / peak, MiB | 2,947 / 3,627 | 2,580 / 3,040 |
| Combined CPU median, % of one core | 7.49 | 8.65 |
| Combined physical footprint median, first / last minute, MiB | 2,499 / 2,979 | 2,512 / 2,604 |

Each sustained window completed 20 batches with no stream interruption and clean service shutdown. The earlier single-agent p95 regression did not repeat. Median RSS rose 20.0%, mostly in the OpenClaw process tree, while physical footprint fell 12.4%. Host load and RSS page accounting limit attribution. The performance promotion gate remains inconclusive. These results do not establish longer-term memory behavior.

Reproduce the one-agent repeat with `AGENTOS_AUDIT_SINGLE_AGENT_ONLY=1 AGENTOS_AUDIT_ROUNDS=60` and the `short` lane. Use `AGENTOS_AUDIT_SECONDS=600` and the `soak` lane on each exact package in sequence. Keep the full raw logs outside Git. The benchmark harness records native receipts, the server build, workload configuration and any interrupted window.
