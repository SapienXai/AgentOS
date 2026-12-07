#!/usr/bin/env python3
"""Render the offline comparison from aggregate benchmarks and checkpoint data."""
import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("<", "\\u003c")


def read_json(path):
    return json.loads(path.read_text())


def portable_baseline(baseline):
    """Keep the comparison inputs and omit raw process and request records."""
    document_keys = ("schemaVersion", "kind", "generatedUtc", "scope")
    measurement_keys = ("stats", "metricLabels", "concurrency", "resourceSummary", "resourceTimeline",
                        "streamed", "frontend", "frames", "stability", "scorecard", "findings")
    environment_keys = ("git", "buildId", "startedUtc", "node", "runtime", "platform", "hardware",
                        "logicalCpu", "ramBytes", "openclaw", "next", "model", "provider", "ollamaContext",
                        "resourceProfile", "warmup", "processSamplingMs", "eventLoopResolutionMs",
                        "resourceScope", "agentCount", "workspaceCount", "cleanupConfirmed", "errorCount")
    return {key: baseline[key] for key in document_keys} | {
        "summary": {key: baseline["summary"][key] for key in measurement_keys if key in baseline["summary"]},
        "environment": {lane: {key: record[key] for key in environment_keys if key in record}
                        for lane, record in baseline["environment"].items()},
    }


def render(initial, final, memory):
    initial = portable_baseline(initial)
    final = portable_baseline(final)
    report = (HERE / "report-template.html").read_text()
    section = (HERE / "report-followup.html").read_text()
    scripts = (HERE / "report-followup.js").read_text()
    report = report.replace("__PERFORMANCE_DATA__", encode(initial))
    report = report.replace('<a href="#resources">Resources</a>',
                            '<a href="#resources">Resources</a><a href="#memory-followup">Memory follow-up</a>')
    report = report.replace("Production-build baseline for AgentOS and its OpenClaw runtime.",
                            "Initial production audit and final verification of the snapshot changes.")
    report = report.replace('  <section id="frontend">', section + '\n  <section id="frontend">')
    report = report.replace('<h2>Before and after</h2>',
                            '<h2>Before and after</h2><div class="panel" id="embedded-comparison"></div>'
                            '<div class="panel" id="embedded-scores"></div>')
    follow_up = memory | {"candidate": {
        key: final["summary"][key] for key in ("stats", "scorecard")
    }}
    report = report.replace("<script>\n'use strict';",
                            '<script type="application/json" id="follow-up-data">' + encode(follow_up)
                            + "</script>\n<script>\n'use strict';")
    return report.replace('</script>\n</body>', scripts + '\n</script>\n</body>')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--initial", type=Path, default=HERE / "baseline-initial.json")
    parser.add_argument("--final", type=Path, default=HERE / "baseline-final.json")
    parser.add_argument("--memory", type=Path, default=HERE / "memory-checkpoints.json")
    parser.add_argument("--output", type=Path, default=HERE / "performance-report.html")
    args = parser.parse_args()
    args.output.write_text(render(read_json(args.initial), read_json(args.final), read_json(args.memory)))
