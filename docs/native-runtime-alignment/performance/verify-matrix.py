#!/usr/bin/env python3
"""Verify the audit's evidence shape and declared comparable measurements."""
import json
from pathlib import Path
import sys

from attribution import SERVICES, TIMES

data = json.loads(Path(sys.argv[1]).read_text())
runs = data["matrix"]
assert len(runs) == 6, "Expected two fresh trials of each scenario"
identity_fields = ("hardware", "logicalCpu", "ramBytes", "node", "platform", "runtime", "openclaw",
                   "next", "resourceProfile", "model", "provider", "workspaceCount", "agentCount",
                   "processSamplingMs", "eventLoopResolutionMs", "buildId")
for key in identity_fields:
    assert len({r["metadata"][key] for r in runs}) == 1, f"Unmatched requested condition: {key}"
for run in runs:
    identity = run["run"]
    assert run["cleanedUp"] and not run["errors"], f"Incomplete or failed run: {identity}"
    assert run["turns"] == 108, f"Unmatched workload size: {identity}"
    assert run["completed"] == run["turns"], f"Unverified native turns: {identity}"
    assert set(run["levels"]) == {"1", "5", "10", "20"}, f"Missing concurrency level: {identity}"
    assert [p["name"] for p in run["points"]] == list(TIMES), f"Missing checkpoint: {identity}"
    assert all(v["batches"] == 3 for v in run["levels"].values()), identity
    assert all(abs(p["processSampleOffsetMs"]) <= 2500 for p in run["points"]), f"Process sample distant from the checkpoint: {identity}"
    for p in run["points"]:
        gateway = p["services"]["openclaw"]
        assert isinstance(gateway["mainFootprintMiB"], float) and gateway["mainFootprintMiB"] > 0, (identity, p["name"])
        assert isinstance(gateway["vmmapFootprintMiB"], float) and gateway["vmmapFootprintMiB"] > 0, (identity, p["name"])
        if p["elapsedMs"] is not None:
            target_ms = int(p["name"].split("-")[-1][:-1]) * 1000
            assert abs(target_ms - p["elapsedMs"]) < 1500, (identity, p["elapsedMs"])
        observed = [key for key in SERVICES if p["services"][key]]
        expected = ["openclaw"] if run["metadata"]["scenario"] == "standalone" else (
            ["openclaw", "agentos"] if run["metadata"]["scenario"] == "web-idle" else list(SERVICES))
        assert observed == expected, (identity, p["name"], observed, expected)
    if run["metadata"]["scenario"] == "canvas":
        assert run["canvas"] and run["canvas"]["stream"] and run["canvas"]["visibility"] == "visible", identity
    print(f"{identity}: {run['completed']}/{run['turns']} verified, {len(run['points'])} valid checkpoints, native session retries {run['nativeSessionLookupRetries']}")
print(f"Total verified: {sum(run['completed'] for run in runs)} / {sum(run['turns'] for run in runs)}")
