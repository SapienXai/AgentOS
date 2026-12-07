#!/usr/bin/env python3
"""Join controlled benchmark records without adding different memory domains."""
import argparse
import csv
import json
import math
from pathlib import Path
import re
import statistics

MIB = 2**20
SERVICES = ("openclaw", "agentos", "browser")
TIMES = ("pre-load", "after-level-1", "after-level-5", "after-level-10", "after-level-20",
         "after-60s", "after-300s", "after-900s", "after-1800s")
TRACKED_METHODS = ("sessions.list", "tasks.list", "agents.list", "channels.status")


def records(path):
    if not path.exists():
        return []
    with path.open() as source:
        return [json.loads(row) for row in source if row.endswith("\n")]


def describe(numbers):
    values = sorted(value for value in numbers if value is not None)
    if not values:
        return None
    return {"n": len(values), "median": round(statistics.median(values), 3), "p50": round(values[math.ceil(len(values) * .5) - 1], 3), "min": round(values[0], 3),
            "p95": round(values[math.ceil(len(values) * .95) - 1], 3), "max": round(values[-1], 3)}


def chunk_to_mib(token):
    value = re.fullmatch(r'([\d.]+)([KMGTP])', token)
    if value is not None:
        return round(float(value[1]) * 1024 ** ("KMGTP".index(value[2]) - 1), 3)
    return None


def metric_from_vmmap(lines, prefix, offset=0):
    for line in lines:
        if line.startswith(prefix):
            cells = re.findall(r'\b[\d.]+[KMGTP]\b', line[len(prefix):])
            if len(cells) > offset:
                return chunk_to_mib(cells[offset])
    return None


def vmmap_metrics(lines):
    header = next((i for i, row in enumerate(lines) if row.startswith("MALLOC ZONE")), None)
    malloc = lines[header + 1:] if header is not None else []
    return {"vmmapFootprintMiB": metric_from_vmmap(lines, "Physical footprint:"),
            "vmmapPeakFootprintMiB": metric_from_vmmap(lines, "Physical footprint (peak):"),
            "mallocResidentMiB": metric_from_vmmap(malloc, "TOTAL ", 1),
            "mallocDirtyMiB": metric_from_vmmap(malloc, "TOTAL ", 2),
            "mallocAllocatedMiB": metric_from_vmmap(malloc, "TOTAL ", 4),
            "mallocFragmentationMiB": metric_from_vmmap(malloc, "TOTAL ", 5),
            "stackResidentMiB": metric_from_vmmap(lines, "Stack ", 1),
            "mappedFileResidentMiB": metric_from_vmmap(lines, "mapped file ", 1),
            "libraryResidentMiB": metric_from_vmmap(lines, "ReadOnly portion of Libraries:", 1),
            "writableResidentMiB": metric_from_vmmap(lines, "Writable regions:", 2)}


def isolates(elog, pid, time):
    if pid is None:
        return {}
    by_thread = {}
    for row in elog:
        if row["pid"] == int(pid) and time - 11500 <= row["time"] <= time + 4000 and "threadId" in row:
            thread = row["threadId"]
            if thread not in by_thread or abs(row["time"] - time) < abs(by_thread[thread]["time"] - time):
                by_thread[thread] = row
    return by_thread


def memory_group(resource, elog, timestamp, name, native_map):
    pids = resource.get("services", {}).get(name, {})
    if not pids:
        return None
    main = next((p for p in pids if resource.get("roots", {}).get(p) == int(p)), None)
    if main is None:
        main = max(pids, key=lambda pid: pids[pid][0])
    current = isolates(elog, main, timestamp)
    workers = [row for row in current.values() if row.get("mainThread") is False]
    base = current.get(0)
    def as_mib(value):
        return round(value / MIB, 3) if value is not None else None
    def subtree(slot):
        values = [v[slot] for v in pids.values() if len(v) > slot and v[slot] is not None]
        return as_mib(sum(values)) if len(values) == len(pids) else None
    def worker_sum(key):
        return as_mib(sum(row[key] for row in workers)) if workers and all(key in row for row in workers) else None
    return {"mainPid": int(main), "pidCount": len(pids), "rssMiB": subtree(0), "footprintMiB": subtree(4),
            "mainRssMiB": as_mib(pids[main][0]), "mainFootprintMiB": as_mib(pids[main][4]),
            "childRssMiB": as_mib(sum(v[0] for pid, v in pids.items() if pid != main)),
            "childFootprintMiB": as_mib(sum(v[4] for pid, v in pids.items() if pid != main and v[4] is not None))
            if subtree(4) is not None else None,
            "mainJSHeapUsedMiB": as_mib(base.get("heapUsed")) if base else None,
            "mainJSHeapTotalMiB": as_mib(base.get("heapTotal")) if base else None,
            "mainExternalMiB": as_mib(base.get("external")) if base else None,
            "mainArrayBuffersMiB": as_mib(base.get("arrayBuffers")) if base else None,
            "observedWorkerIsolates": len(workers) if name != "browser" else None,
            "workerJSHeapUsedMiB": worker_sum("heapUsed"), "workerJSHeapTotalMiB": worker_sum("heapTotal"),
            "workerExternalMiB": worker_sum("external"), "workerArrayBuffersMiB": worker_sum("arrayBuffers"),
            **vmmap_metrics(native_map)}


def host_value(vm_stat, key):
    match = re.search(r'(?m)^' + re.escape(key) + r':\s*(\d+)\.', vm_stat)
    return int(match[1]) if match else None


def analyze_run(directory):
    events = records(directory / "matrix.ndjson")
    rss = records(directory / "matrix-resources.ndjson")
    elog = records(directory / "matrix-eventloop.ndjson")
    if not events or not rss:
        return None
    fields = next(row for row in events if row["kind"] == "metadata")
    points = []
    for point in [row for row in events if row["kind"] == "memoryPoint"]:
        timestamp = point["timestamp"]
        sample = min(rss, key=lambda row: abs(row["time"] - timestamp))
        vmmap = point["vmmap"]
        diagnostic = point.get("diagnostics") or {}
        host_data = point.get("hostPages") or ""
        host_paging = {key: host_value(host_data, key) for key in (
            "Pages free", "File-backed pages", "Pages stored in compressor", "Pages occupied by compressor",
            "Compressions", "Decompressions", "Swapins", "Swapouts")}
        points.append({"name": point["name"], "timestamp": timestamp, "processSampleOffsetMs": round(sample["time"] - timestamp, 2),
                       "loadAverage": sample["loadAverage"], "elapsedMs": point["elapsedMs"],
                       "services": {name: memory_group(sample, elog, timestamp, name, vmmap.get(
                           {"openclaw": "gateway", "agentos": "web"}.get(name, ""), [])) for name in SERVICES},
                       "reportedWorkerCount": diagnostic.get("workerCount"), "workerPools": diagnostic.get("workerPools"),
                       "storeBytes": point["stores"], "hostPages": host_paging})
    attempts = [row for row in events if row["kind"] == "matrixTurn"]
    batches = [row for row in events if row["kind"] == "matrixBatch"]
    levels = {}
    for level in (1, 5, 10, 20):
        observed = [row for row in batches if row["level"] == level]
        if observed:
            phase_resources = [r for r in rss if r["phase"] == f"active-{level}"]
            levels[str(level)] = {"batches": len(observed), "attempts": sum(r["attempts"] for r in observed),
                                  "verified": sum(r["verified"] for r in observed),
                                  "batchMs": describe(r["durationMs"] for r in observed),
                                  "memory": {name: {
                                      "rssMiB": describe(sum(v[0] for v in r["services"][name].values()) / MIB for r in phase_resources if r.get("services", {}).get(name)),
                                      "footprintMiB": describe(sum(v[4] for v in r["services"][name].values()) / MIB for r in phase_resources if r.get("services", {}).get(name)),
                                  } for name in SERVICES}}
    idle = [r for r in rss if r["phase"].startswith("idle-")]
    window = None
    if len(idle) > 10:
        start = idle[0]["time"]
        finish = next((p["timestamp"] for p in points if p["name"] == "after-60s"), None)
        window = [r for r in idle if (not finish or r["time"] <= finish + 250) and r["time"] >= start + 10000]
        if len(window) >= 5:
            window = {"durationMs": window[-1]["time"] - window[0]["time"],
                      "rpcCounts": {method: window[-1]["rpc"].get(method, 0) - window[0]["rpc"].get(method, 0)
                                    for method in TRACKED_METHODS}}
        else:
            window = None
    return {"run": directory.name, "metadata": fields, "levels": levels, "points": points,
            "nativeSessionLookupRetries": sum(row["kind"] == "nativeSessionLookupRetry" for row in events),
            "turns": len(attempts), "completed": sum(row["ok"] is True for row in attempts),
            "canvas": next((r for r in events if r["kind"] == "canvasReady"), None),
            "cleanedUp": any(r["kind"] == "cleanup" and r.get("exited") for r in events),
            "errors": [r["error"] for r in events if r["kind"] == "error"], "quietCanvasWindow": window,
            "browserHeap": [r for r in events if r["kind"] == "browserHeap"]}


def historical(directory):
    if directory is None:
        return None
    events = records(directory / "sustained.ndjson")
    resource = records(directory / "sustained-resources.ndjson")
    lane = next((r for r in reversed(events) if r["kind"] == "windowEnd" and not r["interrupted"]), None)
    if lane is None:
        return None
    rows = [r for r in resource if r["runId"] == lane["runId"] and r["phase"] == "sustained"]
    groups = []
    for sample in rows:
        children = sample["services"].get("openclaw", {})
        if children:
            largest = max(children, key=lambda child: children[child][0])
            main = children[largest][0] / MIB
            extra = sum(row[0] for pid, row in children.items() if pid != largest) / MIB
            app = sum(row[0] for row in sample["services"].get("agentos", {}).values()) / MIB
            groups.append((main + extra, main, extra, app))
    calls = {method: rows[-1]["rpc"].get(method, 0) - rows[0]["rpc"].get(method, 0) for method in TRACKED_METHODS}
    return {"metadata": next(r for r in events if r["kind"] == "metadata" and r["runId"] == lane["runId"]),
            "rpcCounts": calls,
            "rssMiB": {key: describe(row[index] for row in groups) for index, key in
                       enumerate(("gatewayTree", "gatewayMain", "gatewayChildren", "agentosTree"))}}


def build(root, initial=None, inventory_reuse=None, candidate=None, tag="pinned"):
    before = historical(initial)
    after = historical(inventory_reuse)
    runs = [analyze_run(path) for path in sorted((root / "runs").glob(f"{tag}-[12]-*"))]
    ab = [analyze_run(path) for path in sorted((root / "runs").glob("idle-ab-*"))]
    live = [{**r, "trial": path.parent.name} for path in sorted((root / "runs").glob("live-provider*/ollama.ndjson"))
            for r in records(path)
            if r["kind"] in ("metadata", "realChatResult", "realMissionResult", "provider", "error", "cleanup", "turn")]
    current = historical(candidate)
    diagnostics = []
    for r in records(root / "runs/standalone-native-worker-evidence/matrix.ndjson"):
        if r["kind"] != "nativeMemoryDiagnostic":
            continue
        for reading in r["readings"]:
            memory = reading.get("memory") or {}
            groups = {}
            for worker in memory.get("workerHeaps", []):
                if worker.get("heapUsed") is None:
                    continue
                name = worker.get("script") or "unlabelled"
                bucket = groups.setdefault(name, {"workerCount": 0, "heapUsedBytes": 0, "heapTotalBytes": 0})
                bucket["workerCount"] += 1
                bucket["heapUsedBytes"] += worker["heapUsed"]
                bucket["heapTotalBytes"] += worker.get("heapTotal", 0)
            diagnostics.append({"checkpointSeconds": r["point"], "sampleTime": reading.get("time"),
                                "recordAgeMs": r["time"] - reading["time"] if reading.get("time") is not None else None,
                                "nativeWorkerCount": memory.get("workerCount"),
                                "coverage": memory.get("workerMemoryCoverage"), "heapGroups": groups})
    analysis = {"schemaVersion": 1, "historical": {"audit": before, "inventoryReuse": after, "candidate": current},
                "matrix": [r for r in runs if r], "idleAB": [r for r in ab if r], "realProvider": live,
                "supplementalNativeWorkerDiagnostics": diagnostics}
    (root / "MEMORY-ATTRIBUTION.json").write_text(json.dumps(analysis, indent=2) + "\n")
    rows = []
    for run in analysis["matrix"]:
        for phase in run["points"]:
            for service, values in phase["services"].items():
                if values:
                    rows.append({"run": run["run"], "name": phase["name"], "service": service,
                                 "reportedGatewayWorkerCount": phase["reportedWorkerCount"] if service == "openclaw" else None,
                                 "processSampleOffsetMs": phase["processSampleOffsetMs"], **values})
    if rows:
        with (root / "MEMORY-ATTRIBUTION.csv").open("w", newline="") as output:
            writer = csv.DictWriter(output, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
    return analysis


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("matrix_directory", type=Path)
    parser.add_argument("--tag", default="pinned")
    parser.add_argument("--initial", type=Path, help="Archived raw sustained baseline directory")
    parser.add_argument("--inventory-reuse", type=Path, help="Archived raw intermediate sustained directory")
    parser.add_argument("--candidate", type=Path, help="Raw sustained candidate directory")
    args = parser.parse_args()
    build(args.matrix_directory, args.initial, args.inventory_reuse, args.candidate, args.tag)
