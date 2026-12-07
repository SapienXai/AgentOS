#!/usr/bin/env python3
"""Check end-to-end provenance and consistency of the exported audit evidence."""
import csv
import json
import math
from pathlib import Path
import sys

directory = Path(sys.argv[1])
baseline = json.loads((directory / "PERFORMANCE-BASELINE.json").read_text())
window = baseline["summary"]["stability"]
duration = window["window"]["elapsedMs"]
assert duration >= 3.6e6 and not window["window"]["interrupted"], window
assert window["verified"] <= window["attempts"] and window["attempts"] >= 100, window
assert all(meta["git"] == baseline["scope"]["targetCommit"] for meta in baseline["environment"].values())
assert len({meta["buildId"] for meta in baseline["environment"].values()}) == 1

for key, values in baseline["summary"]["stats"].items():
    if not values["n"]:
        assert values["p50"] is None and values["p95"] is None, key
    else:
        assert values["min"] <= values["p50"] <= values["p95"] <= values["p99"] <= values["max"], key

record_count = sum(len(rows) for group in baseline["raw"].values() for rows in group.values())
csv.field_size_limit(10**7)
with (directory / "PERFORMANCE-RAW.csv").open(newline="") as handle:
    assert sum(1 for _ in csv.DictReader(handle)) == record_count

catalog = baseline["summary"]["scorecard"]
assert all(card["score"] is None or 0 <= card["score"] <= 100 for card in catalog["categories"])
assert all(a["eligible"] or a["score"] is None for c in catalog["categories"] for a in c["criteria"])
print(f"Validated {record_count:,} raw JSON/CSV records, {duration/60000:.3f} minutes of sustained workload, and explicit score coverage.")
