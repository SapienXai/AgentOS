# OpenClaw 2026.12.6 performance acceptance

The pre-upgrade AgentOS revision is `9fe8cc20bb5460c6cd74ca48acd74d299deded3c`. The installed and clean-install runtime is OpenClaw 2026.12.4. OpenClaw 2026.11.5 is the supported minimum and recommended version at that revision. The historical performance report used 2026.11.10 and remains a separate reference.

## Measurement plan

Run the existing performance harness on the same Apple Silicon host with Node 24.22.1, pnpm 10.30.3, production builds, native resource defaults, isolated loopback Gateways and fresh synthetic workspaces. Keep the deterministic provider, warmup, sampling cadence, task admission, and saved reply checks identical across matched trials. Report 2026.12.4 as the operational baseline, and report 2026.11.5 separately where the old runtime supports the workload.

The sustained workload retains its historical 60-minute window, five turns every 30 seconds and 600 expected replies. The additional soak is limited to 30 minutes per the execution brief. Use a 15-minute idle measurement for acceptance and separately identify the 90-second idle window in the historical sustained workload. Use the existing concurrency, recovery, startup, process and RPC instrumentation. Identify any constrained or unavailable workload and keep it out of a passing verdict.

Use nearest-rank p50/p95/p99 from equivalent completed work. Require each scheduled synthetic task to complete with the persisted expected result, with zero duplicate effects, lost admitted work or unrecovered crashes. Compare warm snapshot and turn p95 and p99 with a 15% regression tolerance, median idle and peak RSS with a 15% tolerance, median CPU with a 20% tolerance, and authenticated cold readiness with a 20% tolerance. Investigate larger regressions with repeat trials and resource attribution. Report per-process RSS separately and identify shared-page accounting limits. Separate local model results from orchestration measurements.
