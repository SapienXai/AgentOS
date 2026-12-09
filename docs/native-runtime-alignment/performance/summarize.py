#!/usr/bin/env python3
"""Create the standalone audit baseline and flat raw CSV from immutable run logs."""
import argparse
from collections import Counter, defaultdict
import csv
import json
import math
from pathlib import Path
import statistics
from datetime import datetime, timezone

ASSETS = Path(__file__).resolve().parent
MIB = 1024 * 1024

def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

def rounded(value):
    return round(value, 3) if finite(value) else None

def delta(end, start):
    return end - start if finite(end) and finite(start) else None

def distribution(values):
    numbers = sorted(value for value in values if finite(value))
    n = len(numbers)
    def nearest(fraction):
        return rounded(numbers[max(0, math.ceil(n * fraction) - 1)]) if n else None
    return {"n": n, "p50": nearest(.50), "p95": nearest(.95), "p99": nearest(.99),
            "max": nearest(1), "min": nearest(0), "mean": rounded(statistics.mean(numbers)) if n else None,
            "limitations": ("No observations" if not n else "p95 and p99 are descriptive only (n < 20)"
                            if n < 20 else "p99 is descriptive only (n < 100)" if n < 100 else None)}

def read_records(file):
    rows = []
    if file.exists():
        with file.open() as handle:
            for line in handle:
                try:
                    rows.append(json.loads(line))
                except json.JSONDecodeError:
                    continue  # permits previews during appends
    return rows

def usage_by_service(row, group):
    return row.get("services", {}).get(group, {})

def process_totals(samples, groups, mach_ratio):
    prior = None
    result = []
    for sample in samples:
        metrics = {}
        for group in groups:
            pids = usage_by_service(sample, group)
            rss = sum(v[0] for v in pids.values()) / MIB if pids else None
            footprint = sum(v[4] for v in pids.values()) / MIB if pids and all(len(v) > 4 for v in pids.values()) else None
            elapsed = delta(sample.get("time"), prior.get("time")) if prior and prior.get("phase") == sample.get("phase") else None
            prev = usage_by_service(prior, group) if elapsed and prior else {}
            linked = set(pids) & set(prev)
            def counter_diff(index):
                return sum(max(0, pids[pid][index] - prev[pid][index]) for pid in linked) if linked else None
            cpu = counter_diff(1)
            metrics[group] = {"rssMiB": rounded(rss), "physicalFootprintMiB": rounded(footprint),
                              "cpuPct": rounded(cpu * mach_ratio * 100000 / elapsed) if finite(cpu) else None,
                              "diskReadBytes": counter_diff(2), "diskWriteBytes": counter_diff(3), "processes": len(pids)}
        component = [metrics[group] for group in groups if group in ("agentos", "openclaw")]
        def combine(key):
            return rounded(sum(row[key] for row in component)) if all(finite(row[key]) for row in component) else None
        result.append({"time": sample["time"], "phase": sample["phase"], "loadAverage": sample.get("loadAverage"),
                       "services": metrics, "combined": {key: combine(key) for key in ("rssMiB", "physicalFootprintMiB", "cpuPct", "diskReadBytes", "diskWriteBytes")}})
        prior = sample
    return result

def slope_per_hour(rows, key):
    if len(rows) < 10:
        return None
    origin = rows[0]["time"]
    xs = [(row["time"] - origin) / 3.6e6 for row in rows]
    ys = [row[key] for row in rows]
    if max(xs) - min(xs) < .1:
        return None
    mean_x = statistics.mean(xs)
    mean_y = statistics.mean(ys)
    denominator = sum((x - mean_x) ** 2 for x in xs)
    return rounded(sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys)) / denominator) if denominator else None

def join_turn(record, receipts):
    provider = receipts.get(record.get("marker"), [])
    first = provider[0] if provider else {}
    last = provider[-1] if provider else {}
    provider_ms = sum(delta(p.get("endAt"), p.get("capturedAt")) or 0 for p in provider) if provider else None
    completed = delta(record.get("completionAt"), record.get("startAt"))
    return dict(record, providerRequests=len(provider), providerProcessingMs=provider_ms,
        providerFirstTextMs=delta(first.get("firstTokenAt"), first.get("capturedAt")),
        admissionMs=delta(record.get("admittedAt"), record.get("startAt")),
        firstResponseMs=delta(record.get("headersAt"), record.get("startAt")),
        firstAssistantMs=delta(record.get("firstAt"), record.get("startAt")),
        completionMs=completed, providerRequestBytes=sum(p["byteIn"] for p in provider),
        providerResponseBytes=sum(p["byteOut"] for p in provider),
        nativeAdmissionToProviderMs=delta(first.get("capturedAt"), record.get("admittedAt")),
        firstAssistantAfterProviderMs=delta(record.get("firstAt"), first.get("firstTokenAt")),
        nativeToolTurnaroundMs=delta(last.get("capturedAt"), first.get("endAt")) if len(provider) == 2 else None,
        outsideProviderMs=delta(completed, provider_ms))

def csv_rows(file, raw):
    # A consistent wide CSV remains convenient for spreadsheets; detail_json
    # retains source fields not represented by the common columns.
    human = ["lane", "source", "runId", "phase", "time", "kind", "workload", "operation", "profile", "service",
             "event", "status", "ok", "fixtureVerified", "bytes", "elapsedMs", "readyMs", "totalMs", "ttfbMs"]
    with file.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[*human, "detail_json"])
        writer.writeheader()
        for lane, sources in raw.items():
            for source, records in sources.items():
                for row in records:
                    known = {name: row[name] for name in human if name in row}
                    detail = {name: value for name, value in row.items() if name not in known}
                    writer.writerow({"lane": lane, "source": source, **known, "detail_json": json.dumps(detail, ensure_ascii=False, separators=(",", ":"))})

def profile_summary(data_dir):
    profiles = []
    for file in sorted((data_dir / "profiles").glob("*.cpuprofile")):
        try:
            payload = json.loads(file.read_text())
            frames = {row["id"]: row["callFrame"] for row in payload["nodes"]}
            time_by_id = defaultdict(int)
            for identity, duration in zip(payload.get("samples", []), payload.get("timeDeltas", [])):
                time_by_id[identity] += duration
            top = []
            active_total = 0
            idle_total = 0
            for key,value in sorted(time_by_id.items(), key=lambda item: item[1], reverse=True):
                frame = frames[key]
                name = frame.get("functionName") or "(anonymous)"
                if name == "(idle)":
                    idle_total += value
                    continue
                active_total += value
                if len(top) == 16:
                    continue
                url = frame.get("url","")
                for prefix in ("/.next/", "/node_modules/", "/lib/", "/dist/"):
                    if prefix in url:
                        url = url[url.rfind(prefix):]
                        break
                else:
                    if url.startswith("file:"):
                        url = url.rsplit("/",1)[-1]
                top.append({"function": name, "source": url, "line": frame.get("lineNumber", -1) + 1, "selfMs": rounded(value / 1000)})
            profiles.append({"file": file.name, "samples": len(payload.get("samples", [])), "cpuProfileActiveMs": rounded(active_total / 1000),
                             "cpuProfileIdleMs": rounded(idle_total / 1000), "topFrames": top})
        except (OSError, KeyError, ValueError):
            continue
    return profiles

def summarize(root, mach_ratio):
    data_dir = root / "raw"
    lane_names = ["sustained", "short", "ui", "startup", "ollama", "profile", "smoke", "owner", "idle", "soak"]
    raw = {
        lane: {source: read_records(data_dir / (lane + suffix + ".ndjson")) for source, suffix in
               [("events", ""), ("resources", "-resources"), ("eventloop", "-eventloop")]}
        for lane in lane_names
    }
    lanes = {}
    for lane, sources in raw.items():
        events = sources["events"]
        metadata = [row for row in events if row.get("kind") == "metadata"]
        if not metadata:
            continue
        exit_runs = {row["runId"] for row in events if row.get("kind") == "cleanup" and row.get("exited")}
        successful = {row["runId"] for row in events if row.get("kind") not in ("error", "metadata", "cleanup", "processExit")}
        candidates = [m for m in metadata if m["runId"] in successful and m["runId"] in exit_runs]
        current = candidates[-1] if candidates else metadata[-1]
        if lane == "ui" and candidates:
            loads = Counter(row["runId"] for row in events if row.get("kind") == "browserLoad")
            current = max(reversed(candidates), key=lambda m: loads[m["runId"]])
        match = [row for row in events if row.get("runId") == current["runId"]]
        if lane == "ui":
            # Separate isolated browser runs exercise page loads and user interactions.
            alternatives = [m["runId"] for m in candidates if m["runId"] != current["runId"] and m["time"] > current["time"]]
            for extra_run in alternatives:
                match.extend(row for row in events if row["runId"] == extra_run
                    and row.get("kind") in ("interaction", "browserError"))
        if lane == "sustained":
            full = next((row for row in reversed(events) if row.get("kind") == "windowEnd" and not row.get("interrupted") and row.get("elapsedMs", 0) >= 3.6e6), None)
            if full:
                current = next(m for m in metadata if m["runId"] == full["runId"])
                match = [row for row in events if row.get("runId") == current["runId"]]
        timed_resources = [row for row in sources["resources"] if row.get("runId") == current["runId"] and row.get("kind") == "processTree"]
        pids = {int(pid) for sample in timed_resources for rows in sample["services"].values() for pid in rows}
        last = max(r["time"] for r in match)
        loop = [row for row in sources["eventloop"] if row.get("pid") in pids and current["time"] <= row["time"] <= last + 3500]
        lanes[lane] = {"meta": current, "events": match, "resources": timed_resources, "eventloop": loop,
                       "cleanup": current["runId"] in exit_runs, "errors": [r for r in match if r.get("kind") == "error"]}

    stats = {}
    metric_labels = {}

    def add(key, values, label, unit, group, note=None):
        stats[key] = distribution(values)
        metric_labels[key] = {"label": label, "unit": unit, "group": group, "note": note}
        return stats[key]

    start = lanes.get("startup", {})
    start_rows = start.get("events", [])
    for key, service, field in [
        ("cliReady", "cli", "readyMs"), ("cliHttp", "cli", "httpReadyMs"), ("cliWeb", "cli-usable-web", "readyMs"),
        ("cliStop", "cli-stop", "readyMs")]:
        for stage in ("process-cold", "state-reused"):
            tag = key if stage == "process-cold" else key + "Warm"
            add("startup." + tag, (r.get(field) for r in start_rows if r.get("service") == service
                                  and r.get("stateLabel") == stage and r.get("success", True)), service + " " + field + " · " + stage, "ms", "Startup")
    # The separate cleanup-complete lanes provide independent fresh Gateway starts.
    # Profile mode is excluded because Node CPU sampling perturbs time.
    independent = [r["authenticatedRpcMs"] for name, lane in lanes.items() if name != "profile"
                   for r in lane["events"] if r.get("service") == "gateway" and finite(r.get("authenticatedRpcMs"))]
    add("startup.gateway", independent, "Fresh Gateway process → authenticated health RPC", "ms", "Startup", "OS cache not flushed")
    add("startup.gatewayWarm", (r.get("authenticatedRpcMs") for r in start_rows if r.get("service") == "gateway-restart"),
        "Gateway restart → authenticated health RPC", "ms", "Startup", "Same disposable state")
    add("startup.webDirect", (r.get("readyMs") for n, lane in lanes.items() if n not in ("profile", "startup")
                               for r in lane["events"] if r.get("service") == "web-http"),
        "Next production process → HTTP ready", "ms", "Startup")

    all_joined = {}
    all_streams = {}
    concurrency = []
    for name in ("sustained", "short", "ollama", "soak"):
        lane = lanes.get(name, {})
        events = lane.get("events", [])
        if name == "soak" and not events:
            continue
        if name == "short":
            events = events + lanes.get("owner", {}).get("events", [])
        receipt_map = defaultdict(list)
        for r in events:
            if r.get("kind") == "provider" and r.get("marker"):
                receipt_map[r["marker"]].append(r)
        groups = defaultdict(list)
        for row in events:
            if row.get("kind") in ("turn", "turnError"):
                groups[row.get("workload", row["phase"])].append(join_turn(row, receipt_map))
        all_joined[name] = dict(groups)
        all_streams[name] = dict(receipt_map)
        allowed = {
            "short": ["one", "five", "ten-one-workspace", "twenty", "multiworkspace", "local-read", "queued-followup", "recovery", "manager-chat"],
            "sustained": ["sustained"], "soak": ["soak"], "ollama": ["first-local-model-turn", "warm-local-model-turn"]
        }[name]
        if name == "short" and "fifty" in groups:
            allowed.append("fifty")
        for phase in allowed:
            rows = groups.get(phase, [])
            good = [r for r in rows if r.get("ok") and r["providerRequests"] > 0
                    and (r.get("localModelVerified") if name == "ollama" else r.get("fixtureVerified"))
                    and (phase != "local-read" or (r["providerRequests"] >= 2 and r.get("toolAt"))) ]
            prefix = "concurrency." + phase
            success = rounded(100 * len(good) / len(rows)) if rows else None
            summary = {"workload": phase, "lane": name, "attempts": len(rows), "verified": len(good), "successPct": success,
                       "httpStatus": dict(Counter(str(r["http"]) for r in rows if r.get("http"))),
                       "missingProviderProof": sum(not r["providerRequests"] for r in rows),
                       "failures": dict(Counter(r.get("error") or "Fixture/native receipt absent" for r in rows if r not in good))}
            labels = {
                "admissionMs": ("Dispatch → native admission", "ms", None),
                "firstResponseMs": ("Dispatch → first HTTP response headers", "ms", None),
                "firstAssistantMs": ("Dispatch → first visible assistant text", "ms", None),
                "providerFirstTextMs": ("Provider ingress → first streamed content", "ms", "Excludes preceding AgentOS/OpenClaw work"),
                "providerProcessingMs": ("Provider interval(s)", "ms", "Fixture or local Ollama endpoint processing observed at loopback proxy"),
                "completionMs": ("Dispatch → terminal AgentOS event", "ms", None),
                "nativeAdmissionToProviderMs": ("Native admission → provider ingress", "ms", "Includes native scheduling and context assembly, signed"),
                "firstAssistantAfterProviderMs": ("Provider first text → AgentOS first text", "ms", "Includes native buffering and forwarding; signed"),
                "outsideProviderMs": ("Completion minus provider interval(s)", "ms", "AgentOS plus OpenClaw native/middleware, not AgentOS alone"),
                "nativeToolTurnaroundMs": ("Tool result turnaround between provider calls", "ms", "Native tool execution plus gateway work"),
                "providerRequestBytes": ("Provider request bytes per turn", "bytes", "Payload only"),
                "bytes": ("AgentOS NDJSON response bytes", "bytes", "Payload only"),
                "textEvents": ("Visible assistant text events per turn", "events", None)
            }
            if name == "ollama":
                observed_provider = [r for r in rows if r["providerRequests"] > 0]
                summary["providerObserved"] = len(observed_provider)
                for measure, description in [("providerFirstTextMs", "Local provider ingress to first streamed content"),
                                             ("providerProcessingMs", "Local provider ingress to stream close")]:
                    add(prefix + "." + measure.removesuffix("Ms") + ".providerOnly",
                        (r.get(measure) for r in observed_provider), phase + " · " + description, "ms", "Real provider",
                        "Provider requests were observed independently of the AgentOS final receipt")
            summary["metrics"] = {}
            for key, (label, unit, note) in labels.items():
                result = add(prefix + "." + key.removesuffix("Ms"), (r.get(key) for r in good),
                             phase + " · " + label, unit, "Execution" if name != "ollama" else "Real provider", note)
                summary["metrics"][key] = result
            concurrency.append(summary)

    for row in lanes.get("short", {}).get("events", []):
        if row.get("kind") == "delegation" and row.get("ok"):
            row["assignmentToChildProviderMs"] = delta(
                (all_streams.get("short", {}).get(row.get("childProviderMarker")) or [{}])[0].get("capturedAt"),
                row.get("parentStartAt"))
    short = lanes.get("short", {}).get("events", []) + lanes.get("owner", {}).get("events", [])
    for kind, group, ok in [("control", "Controls", lambda r: r.get("ok")), ("nativeRpc", "Controls", lambda r: r.get("ok")),
                            ("sqlite", "Storage", lambda r: not r.get("warmup")), ("http", "HTTP", lambda r: r.get("status") == 200 and not r.get("warmup"))]:
        records = defaultdict(list)
        for r in short:
            if r.get("kind") == kind:
                records[(r.get("operation"), r.get("table"))].append(r)
        for (operation, table), rows in records.items():
            code = (operation or kind) + (("." + table) if table else "")
            aliases = {"snapshot-warm": "snapshotWarm", "snapshot-force": "snapshotForce"}
            add(kind + "." + aliases.get(code, code), (r.get("elapsedMs", r.get("totalMs")) for r in rows if ok(r)),
                code, "ms", group)
            if kind == "http":
                add(kind + "." + code + ".bytes", (r.get("bytes") for r in rows if ok(r)), code + " response size", "bytes", "Storage")

    for kind, field, label in [("cancel", "elapsedMs", "Confirmed native chat abort"),
                               ("mission", "admissionMs", "Mission dispatch API admission"),
                               ("mission", "completionObservedMs", "Mission dispatch terminal observation"),
                               ("delegation", "childResultObservedMs", "Parent submit → exact delegated child history result"),
                               ("delegation", "assignmentToChildProviderMs", "Parent submit → child provider ingress")]:
        add("control." + kind + "." + field, (r.get(field) for r in short if r.get("kind") == kind and r.get("confirmed", r.get("ok"))),
            label, "ms", "Controls")
    direct = [r for r in short if r.get("kind") == "directNative" and r.get("ok")]
    add("native.direct.admission", (delta(r.get("admittedAt"), r.get("startedAt")) for r in direct),
        "Direct native Gateway chat.send admission", "ms", "Execution")
    add("native.direct.history-result", (delta(r.get("firstAt"), r.get("startedAt")) for r in direct),
        "Direct Gateway → assistant history result", "ms", "Execution", "125 ms polling quantization")

    resource_cards = []
    resource_percentiles = {}
    streamed = {}
    for lane_name in ("sustained", "short", "profile", "startup", "ollama", "idle", "soak"):
        lane = lanes.get(lane_name, {})
        series = process_totals(lane.get("resources", []), ["agentos", "openclaw"], mach_ratio)
        resource_percentiles[lane_name] = series
        rows_by_phase = defaultdict(list)
        for r in series:
            rows_by_phase[r["phase"]].append(r)
        for phase, rows in rows_by_phase.items():
            for group in ("agentos", "openclaw", "combined"):
                def observed(record):
                    return record["combined"] if group == "combined" else record["services"][group]
                rss = [dict(time=r["time"], rssMiB=observed(r)["rssMiB"]) for r in rows if finite(observed(r)["rssMiB"])]
                first_rss = [r["rssMiB"] for r in rss[:12]]
                last_rss = [r["rssMiB"] for r in rss[-12:]]
                metric_phase = lane_name + "-" + phase if lane_name in ("idle", "soak") and phase != lane_name else phase
                if lane_name == "idle" and phase == "idle":
                    metric_phase = "idle-15m"
                key = "resources." + metric_phase + "." + ("total" if group == "combined" else group)
                rss_stats = add(key + "Rss", (r["rssMiB"] for r in rss), phase + " · " + group + " RSS", "MiB", "Resources")
                cpu_stats = add(key + "Cpu", (observed(r)["cpuPct"] for r in rows), phase + " · " + group + " CPU", "% core", "Resources",
                                "100% = one core; intervals omit CPU for processes that exited between samples")
                footprint_stats = distribution(observed(r)["physicalFootprintMiB"] for r in rows)
                resource_cards.append({
                    "lane": lane_name, "phase": phase, "group": group, "rss": rss_stats, "physicalFootprint": footprint_stats, "cpu": cpu_stats,
                    "diskReadBytes": sum(observed(r)["diskReadBytes"] or 0 for r in rows),
                    "diskWriteBytes": sum(observed(r)["diskWriteBytes"] or 0 for r in rows),
                    "rssDeltaFirstLastMiB": rounded(statistics.median(last_rss) - statistics.median(first_rss)) if len(rss) >= 24 else None,
                    "rssSlopeMiBPerHour": slope_per_hour(rss, "rssMiB"),
                    "observedPeakProcesses": max((observed(r).get("processes", 0) for r in rows), default=0)})
        for phase in ("idle", "sustained"):
            if lane_name != "sustained" or not rows_by_phase.get(phase):
                continue
            samples = rows_by_phase[phase]
            bounds = (samples[0]["time"], samples[-1]["time"])
            for service in ("agentos", "openclaw"):
                proc_counts = Counter(m["pid"] for m in lane.get("eventloop", [])
                                      if m.get("service") == service and bounds[0] <= m["time"] <= bounds[1])
                if not proc_counts:
                    continue
                main_pid = proc_counts.most_common()[0][0]
                data = [r for r in lane.get("eventloop", []) if r["pid"] == main_pid and bounds[0] <= r["time"] <= bounds[1] and r.get("count", 0) > 100]
                tagged = [r for r in data if r.get("mainThread") is True]
                expected_count = (bounds[1] - bounds[0]) / 10000 + 3
                mixed = not tagged and len(data) > expected_count * 1.4
                if tagged and len(tagged) >= len(data) * .10:
                    data = tagged
                focus = "Multiple Node isolates share this PID" if mixed else "Process telemetry series"
                for key, label in [("p50Ms", "P50"), ("p95Ms", "P95"), ("p99Ms", "P99"), ("maxMs", "Max")]:
                    add("resources." + phase + "." + service + "LoopWindow" + label, (r.get(key) for r in data),
                        phase + " · " + service + " event loop window " + label, "ms", "Event loop", "Per 10-second histogram with 10 ms resolution. " + focus)
                heaps = [{"time": r["time"], "heapMiB": r["heapUsed"] / MIB} for r in data] if not mixed else []
                resource_cards.append({"lane": lane_name, "phase": phase, "group": service + "-node",
                    "peakRssKiB": max((r["peakRssKiB"] for r in data), default=None),
                    "heap": distribution(r["heapMiB"] for r in heaps), "heapSlopeMiBPerHour": slope_per_hour(heaps, "heapMiB"),
                    "heapWindowMinimaMiB": [rounded(min(row["heapMiB"] for row in heaps[index:index + 30])) for index in range(0, len(heaps), 30)],
                    "eventLoopRawCount": sum(r["count"] for r in data), "windows": len(data), "pid": main_pid, "measurementScope": focus})
        stream_groups = defaultdict(list)
        for row in lane.get("events", []):
            if row.get("kind") == "sse":
                stream_groups[row["phase"]].append(row)
        for phase, samples in stream_groups.items():
            sizes = defaultdict(list)
            for r in samples:
                sizes[r["event"]].append(r["bytes"])
            statuses = [r["time"] for r in samples if r["event"] == "system-status"]
            positive_status_cadence = [b - a for a, b in zip(statuses, statuses[1:]) if b - a > 4000]
            streamed[lane_name + "." + phase] = {"eventCounts": dict(Counter(r["event"] for r in samples)),
                "bytes": sum(r["bytes"] for r in samples), "sizes": {kind: distribution(values) for kind, values in sizes.items()},
                "clientSystemStatusCadenceMs": distribution(positive_status_cadence),
                "gatewayLoggedResponses": {k: v - lane["resources"][0].get("rpc", {}).get(k, 0) for k, v in
                                            lane["resources"][-1].get("rpc", {}).items()} if lane.get("resources") else {}}

    ui = lanes.get("ui", {}).get("events", [])
    profiles = [r for r in ui if r.get("kind") == "browserEnvironment"]
    for row in profiles:
        profile = row["profile"]
        p = {"desktop-chromium": "desktop", "mobile-chromium": "mobile", "mobile-webkit": "webkit"}.get(profile, profile)
        row["measured"] = {}
        for operation, slot in [("fresh-storage-roster", "usable"), ("warm-document-roster", "warmUsable"), ("filtered-roster", "filteredRoster")]:
            selected = [r for r in ui if r.get("kind") == "browserLoad" and r.get("profile") == profile and r.get("operation") == operation
                        and (not r.get("warmup") or operation == "filtered-roster")]
            row["measured"][slot] = add("ui." + p + "." + slot, (r["elapsedMs"] for r in selected), profile + " · " + slot, "ms", "Browser")
            for key, label, unit in [("navTtfbMs", "TTFB", "ms"), ("domContentLoadedMs", "DOM interactive", "ms"),
                                     ("jsTransferBytes", "JS transfer", "bytes"), ("jsDecodedBytes", "JS decoded", "bytes"),
                                     ("cssDecodedBytes", "CSS decoded", "bytes"), ("nodeCount", "Rendered employees", "nodes")]:
                row["measured"][slot + "." + key] = add("ui." + p + "." + slot + "." + key, (r.get(key) for r in selected), profile + " " + slot + " · " + label, unit, "Browser")
            row["measured"][slot + ".lcp"] = add("ui." + p + "." + slot + ".lcp",
                (r.get("timings", {}).get("lcp") for r in selected), profile + " " + slot + " · observed LCP by sample end", "ms", "Browser")
            add("ui." + p + "." + slot + ".longTaskMax", (max((t["durationMs"] for t in r["timings"]["longTasks"]), default=0)
                for r in selected if r.get("timings", {}).get("longTasksSupported")), profile + " · maximum browser long task", "ms", "Browser")
        for operation in ("workspace-toggle", "connector-panel", "open-chat", "populated-conversation"):
            row["measured"][operation] = add("ui." + p + "." + operation, (r["elapsedMs"] for r in ui if r.get("kind") == "interaction"
                 and r.get("profile") == profile and r.get("operation") == operation and not r.get("warmup")), profile + " · " + operation, "ms", "Browser")

    frame_runs = []
    for row in ui:
        if row.get("kind") != "frames":
            continue
        values = row["intervals"]
        frame = distribution(values)
        # rAF gaps are an observable presentation proxy. No compositor dropped-frame count is inferred.
        ideal = statistics.median(sorted(values)[:max(1, len(values) // 2)]) if values else None
        frame_runs.append({key: val for key, val in row.items() if key != "intervals"} | {
            "frameInterval": frame, "fps": rounded(1000 * len(values) / sum(values)) if values and sum(values) else None,
            "rafGapsAbove1p5x": sum(interval > ideal * 1.5 for interval in values) if ideal else None,
            "longTaskCount": len(row["longTasks"]) if row["longTasksSupported"] else None})

    def measured_stability(name):
        lane = lanes.get(name, {})
        events = lane.get("events", [])
        start = next((r for r in events if r.get("kind") == "windowStart"), {})
        end = next((r for r in reversed(events) if r.get("kind") == "windowEnd"), None)
        counted = next((r for r in concurrency if r["workload"] == name), {})
        return {"startedAt": start.get("started"), "window": end, "attempts": counted.get("attempts", 0),
                "verified": counted.get("verified", 0), "successPct": counted.get("successPct"), "cleanup": lane.get("cleanup"),
                "serviceCrashesDuringWindow": sum(r.get("kind") == "processExit" and r.get("phase") == name
                    and bool(end and r["time"] < end["time"]) for r in events)}

    stability = measured_stability("sustained")
    if "soak" in lanes:
        stability["soak"] = measured_stability("soak")
    if "idle" in lanes:
        stability["idle"] = next((r for r in reversed(lanes["idle"]["events"]) if r.get("kind") == "idleWindow"), None)
    scored = build_scorecard(stats, concurrency, stability)
    from reports import findings_for
    findings = findings_for({"stats": stats, "concurrency": concurrency, "resourceSummary": resource_cards, "streamed": streamed, "frames": frame_runs})

    return {"schemaVersion": 1, "kind": "agentos-performance-baseline", "generatedUtc": datetime.now(timezone.utc).isoformat(),
            "scope": {"targetCommit": next((data["meta"]["git"] for data in lanes.values()), None), "channels": "loopback-only, disposable state",
                      "providerMockEvidence": "deterministic native provider fixture", "providerRealEvidence": "local gpt-oss:20b if receipt verified",
                      "physicalMobileTest": False, "macCpuCounterTimebase": mach_ratio},
            "environment": {name: row["meta"] | {"cleanupConfirmed": row["cleanup"], "errorCount": len(row["errors"])} for name, row in lanes.items()},
            "summary": {"stats": stats, "metricLabels": metric_labels, "concurrency": concurrency, "resourceSummary": resource_cards,
                        "resourceTimeline": resource_percentiles.get("sustained", [])[::3], "streamed": streamed,
                        "frontend": profiles, "frames": frame_runs, "stability": stability, "scorecard": scored,
                        "browserErrors": [r for r in ui if r.get("kind") == "browserError"],
                        "explicitlyUnavailable": [r for lane in lanes.values() for r in lane["events"] if r.get("kind") in ("unsupported", "error")],
                        "controls": [r for r in short if r.get("kind") in ("control", "cancel", "delegation", "mission")],
                        "storageObservations": [r for r in short if r.get("kind") in ("http", "sqlite")],
                        "findings": findings, "profiles": profile_summary(data_dir)},
            "derived": {"matchedTurns": all_joined, "resourceSeries": resource_percentiles}, "raw": raw}

def build_scorecard(stats, concurrency, stability):
    rules = json.loads((ASSETS / "score-rubric.json").read_text())
    indexes = {row["workload"]: row for row in concurrency}
    values = {}
    for entry in rules["thresholds"]:
        key = entry["metric"]
        lookup = key.split(".")
        value, n = None, 0
        abbreviation = {"p50Ms": "p50", "p95Ms": "p95", "p50MiB": "p50", "p50Pct": "p50"}.get(lookup[-1])
        if abbreviation:
            base = ".".join(lookup[:-1])
            value, n = stats.get(base, {}).get(abbreviation), stats.get(base, {}).get("n", 0)
        elif key == "concurrency.twenty.successPct":
            row = indexes.get("twenty", {})
            value, n = row.get("successPct"), row.get("attempts", 0)
        elif key == "concurrency.twenty.completionP95OverFive":
            tw = indexes.get("twenty", {}).get("metrics", {}).get("completionMs", {})
            five = indexes.get("five", {}).get("metrics", {}).get("completionMs", {})
            value = tw.get("p95") / five["p95"] if finite(tw.get("p95")) and five.get("p95") else None
            n = min(tw.get("n", 0), five.get("n", 0))
        elif key.startswith("sustained.") and stability.get("window") and stability["window"].get("elapsedMs", 0) >= 3.6e6:
            value = stability.get("successPct") if key.endswith("successPct") else stability.get("serviceCrashesDuringWindow")
            n = stability["attempts"] if key.endswith("successPct") else 1
        eligible = finite(value) and n >= entry["minSamples"]
        goal, limit = entry["goal"], entry["unacceptable"]
        score = max(0, min(100, 100 * (limit - value) / (limit - goal))) if eligible else None
        values[key] = entry | {"value": rounded(value), "n": n, "eligible": eligible, "score": rounded(score)}
    categories = []
    for category in dict.fromkeys(entry["category"] for entry in rules["thresholds"]):
        rows = [row for row in values.values() if row["category"] == category]
        passed = [row for row in rows if row["eligible"]]
        score = sum(row["score"] * row["weight"] for row in passed) / sum(row["weight"] for row in passed) if passed else None
        categories.append({"category": category, "score": rounded(score), "used": len(passed), "eligibleSlots": len(rows), "criteria": rows})
    available = [card["score"] for card in categories if finite(card["score"])]
    return {"method": rules["method"], "categories": categories,
            "overall": rounded(statistics.mean(available)) if len(available) >= 5 else None,
            "coverage": {"scoredCategories": len(available), "totalCategories": len(categories),
                         "scoredSubmetrics": sum(card["used"] for card in categories), "totalSubmetrics": len(values)}}

def site_data(baseline):
    section = baseline["summary"]
    return {key: baseline[key] for key in ("schemaVersion", "kind", "generatedUtc", "scope", "environment")} | {
        "summary": {key: value for key, value in section.items() if key not in ("controls", "storageObservations", "explicitlyUnavailable")}}

def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("directory", type=Path)
    cli.add_argument("--darwin-mach-ratio", type=float, required=True, help="numer/denom from mach_timebase_info, or 1 on Linux")
    cli.add_argument("--preview", action="store_true")
    args = cli.parse_args()
    root = args.directory.resolve()
    baseline = summarize(root, args.darwin_mach_ratio)
    if args.preview:
        (root / "raw" / "preview.json").write_text(json.dumps(site_data(baseline), indent=2, ensure_ascii=False) + "\n")
        return
    baseline_path = root / "PERFORMANCE-BASELINE.json"
    baseline_path.write_text(json.dumps(baseline, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")
    csv_rows(root / "PERFORMANCE-RAW.csv", baseline["raw"])
    template = (ASSETS / "report-template.html").read_text()
    safe_json = json.dumps(site_data(baseline), ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("<", "\\u003c")
    (root / "performance-report.html").write_text(template.replace("__PERFORMANCE_DATA__", safe_json))
    from reports import render_markdown
    render_markdown(root, baseline)

if __name__ == "__main__":
    main()
