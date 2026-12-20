# Catalog load regression check

Run from the repository root with Node 24. The optional final argument is the number of minutes after warmup. Omit it for one measured round.

```sh
NODE_ENV=test node --expose-gc -r ./tests/register-paths.cjs -r jiti/register.js scripts/catalog-load.cjs 30 > /tmp/catalog.jsonl
```

The harness exercises isolated hook module instances, the management service and the Gateway request policy. It substitutes React effects, visibility, fetch and the transport. Every synthetic fetch has a trace ID, logical adapter count, transport sends after sharing, payload bytes and service time through JSON serialization. This excludes network, authorization, DOM rendering and actual OpenClaw execution.

Each round covers four providers, three agent/model sizes (10/100, 100/1000, 500/5000), 1/5/20 simulated tabs and both visibility states. Two consumers in each tab reconcile 500 ms apart, beyond the 300 ms Gateway sharing window. Initial loads warm the scenario and are excluded from read counts. RSS includes the whole Node process after explicit GC. Three warmup rounds precede the first sample.

## 2026-12-20 controlled run

Using the same harness on 574cfb38 and Phase 4, one full periodic matrix fell from 616 to 154 transport sends. Visible reads fell from 308 to 154 and hidden reads from 308 to zero. These savings depend on consumer overlap and visibility. A single visible consumer still needs native evidence.

Across 31 samples over 1800 seconds, the 100/1000 profile at 20 tabs had 12.59 ms p95 service time. RSS rose from 384.11 to 399.34 MiB (+3.97%). The initial and final three-sample medians differed by 0.74%. The long run covered the polling change. A final single-round repeat checked counts after additional connection guards. The browser regression separately checks setup reads and cooldown with fixture data.
