# AgentOS performance closure

The performance audit and snapshot optimization are complete. [PR #57](https://github.com/SapienXai/AgentOS/pull/57) merged at `921dc6bf94ddc37f2b6f4dde2220aa0114f088e2`. Mission Control now reuses the native session and task inventory within a snapshot and skips snapshot invalidation for Gateway transport keepalives. The official transport still accounts for connectivity and sequence, and native task events still refresh the projection. OpenClaw remains the execution owner with its existing capabilities and default resource profile.

Open [performance-report.html](performance-report.html) in a browser for the self-contained comparison. [Initial baseline](baseline-initial.json), [final baseline](baseline-final.json), and [memory checkpoints](memory-checkpoints.json) contain aggregate measurements and provenance. Full run logs, transcripts, profiles, and fixture state are kept outside Git. These tools and documents live outside the production runtime and Docker build context.

## Initial and final results

| Measure | Initial audit | Final candidate | Change |
| --- | ---: | ---: | ---: |
| Gateway `sessions.list` calls | 810 | 277 | −65.8% |
| Gateway `tasks.list` calls | 1,620 | 554 | −65.8% |
| Gateway `agents.list` calls | 1,000 | 872 | −12.8% |
| AgentOS process-tree peak RSS, MiB | 1,103.8 | 970.2 | −12.1% |
| AgentOS process-tree median RSS, MiB | 286.0 | 315.5 | +10.3% |
| Gateway process-tree median RSS, MiB | 2,172.9 | 2,918.4 | +34.3% |
| Combined idle process-tree median RSS, MiB | 3,156.0 | 3,006.7 | −4.7% |
| Warm snapshot HTTP P95, ms | 804.1 | 808.1 | +0.5% |
| Completed fixture turns in 60 minutes | 600/600 | 600/600 | 100% in both |
| Score, same 14 criteria across seven areas | 81.4/100 | 81.8/100 | +0.4 points |

Changes describe the measured trials. The aggregate score uses the checked-in [scoring rubric](score-rubric.json) and its existing sample thresholds. The strongest repeatable effect was fewer reads. Independent quiet-Canvas trials both observed sessions lists falling from two to one and task lists from four to two in the sampled window. The initial audit and final replays each contributed 720 sustained process samples.

Behavioral tests verified native task events refresh the snapshot, repeated inventory calls are avoided, and filesystem fallback retains its distinct provenance. The six memory trials verified **648/648** synthetic native turns. A separate real Ollama `gpt-oss:20b` run confirmed a streamed AgentOS chat response, a persisted assistant reply, and a completed AgentOS Mission with the expected answer in native history. Chat reached its terminal response in 15.64 s and Mission in 19.07 s in that run. The real provider fixture used explicit native `num_ctx: 32768` after insufficient-context attempts. The throughput and score use the deterministic fixture.

The audited code passed 2,348 local tests with one platform test skipped, 18 OpenClaw certification inputs, the seven PR checks, and [post-merge CI](https://github.com/SapienXai/AgentOS/actions/runs/47717154043). Desktop Chromium and emulated mobile WebKit opened the offline report. Some mobile connector timing trials hit a locator timeout in both versions. Separate touch-input checks opened the Connect Apps dialog on Chromium and WebKit emulation.

## Known observations

- The deployed AgentOS performance issue addressed here was redundant Gateway work. Standalone OpenClaw reproduced the larger memory footprint with AgentOS stopped. When 20 agents were active, the two standalone trials reached 3.27–3.30 GiB of Gateway main-process physical footprint and fell to 1.72–1.81 GiB after 30 minutes. The remaining malloc residency was about 235–241 MiB above the corresponding pre-load values. The historical 747 MiB median RSS increase was concentrated in the Gateway main process, with approximately 644 MiB there and 103 MiB in the subprocess group.
- The evidence supports tracking OpenClaw memory as an upstream observation, below the threshold for a critical AgentOS issue in this closure. A memory leak remains unproven. The trials cover 60 minutes of sustained fixture work and 30 minutes of matched post-load recovery. Longer-running memory behavior and byte-exact ownership of retained native allocations remain unverified.
- RSS includes shared resident pages. macOS physical footprint is reported separately as the process charge. Per-isolate Node heap, native worker counts, malloc residency, mapped pages, and SQLite/WAL disk sizes describe overlapping or separate domains. The worker telemetry has partial native coverage. Mobile results use emulation.
- The 30-minute recovery window follows the full concurrency ladder. Active phases were serialized. Recovery processes on the same host overlapped, and the six trials used only two repetitions per scenario.

## Reproduce the audit

The audit used Apple M5 Pro (18 logical cores, 48 GiB RAM), Darwin 27.2.0, Node.js 24.22.1, pnpm 10.30.3, and Next.js 16.2.0. Both replays used the published OpenClaw 2026.11.10 package, upstream commit `6ea542fd97e2876aa4c871ccc494ed5419a03c5c`. The initial measured AgentOS revision was `91f5c6beafcb75e20a7309e913c33e5f16765626`, the inventory-only source was `3d2de3d8906ca6ce05c7037a8bdb7a03c3a8562f`, and the final measured revision was `2c5de995cbb32c93f7a63905ebbae0b3cf90f77d`. The archived matrix used the inventory-only build `ZVDfIFfRu9Ik5rrA3igyI`. Its detached checkout reported the initial commit with the inventory patch applied. That patch matched `3d2de3d8` and had SHA-256 `f7fa495158e5176d395e8e3c9ebbd5063ece21a7dcde85f5a48c9dd55bcb12ed`.

Use a disposable AgentOS checkout at the commit under test, an independently installed OpenClaw package, a fresh output directory, Bash, Python 3.9+, and ripgrep. Install frozen dependencies and Playwright Chromium/WebKit in the checkout. Build with `pnpm build` before measuring to establish the build ID. For comparable conditions, keep the macOS host, Node and OpenClaw builds, browser engines, default OpenClaw resource settings, and workload parameters fixed. Run one audit suite at a time. The harness uses loopback-only services and fresh state. The synthetic fixture suppresses channel and cron startup. The optional Ollama lane uses only an already-installed local model.

From the repository that contains these benchmark tools, set the paths to the detached checkout, package and fresh output location:

```sh
bench="$PWD/docs/native-runtime-alignment/performance"
checkout=/path/to/isolated/AgentOS
openclaw_package=/path/to/openclaw-package
output=/path/to/empty-output

for lane in smoke sustained short startup ui; do
  bash "$bench/run-audit.sh" "$checkout" "$openclaw_package" "$output/raw" "$lane"
done
python3 "$bench/summarize.py" "$output" --darwin-mach-ratio 41.666666666666664
python3 "$bench/verify-baseline.py" "$output"
```

The persisted workload warmed five turns, sampled a 90-second idle window with one delta stream, then sent five turns every 30 seconds across four workspaces for at least 60 minutes. The short lane covers 1, 5, 10 and 20 active agents and exercises product controls, including cancellation and a loopback MCP fixture. Each run writes local raw NDJSON. The summary command produces a standalone report, JSON and CSV. The Mach timebase ratio above is specific to the audit host. On another macOS system, use its `mach_timebase_info` ratio. Only the RSS sampler has a Linux fallback. The archived physical-footprint matrix is macOS-specific.

Re-run the two-block matrix or the real-provider test independently:

```sh
bash "$bench/matrix-blocks.sh" "$output/matrix" "$checkout" "$openclaw_package" pinned
python3 "$bench/attribution.py" "$output/matrix" --tag pinned --candidate "$output/raw"
python3 "$bench/verify-matrix.py" "$output/matrix/MEMORY-ATTRIBUTION.json"
bash "$bench/run-audit.sh" "$checkout" "$openclaw_package" "$output/ollama" ollama
```

Open the generated HTML report and use the JSON comparison picker to load another benchmark. Regenerate the repository's static comparison from its aggregate fixtures and verify it offline with Playwright:

```sh
python3 "$bench/render-report.py"
AGENTOS_AUDIT_REPO="$checkout" node "$bench/verify-report.cjs" "$bench" baseline-final.json
```
