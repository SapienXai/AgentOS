"""Render the audit narrative and prioritized roadmap from actual measurements."""
from collections import Counter
import math

ROOT = "https://github.com/SapienXai/AgentOS/blob/91f5c6beafcb75e20a7309e913c33e5f16765626/"

def value(number, places=1):
    return f"{number:,.{places}f}" if isinstance(number, (int, float)) and math.isfinite(number) else "—"

def inline(text):
    return chr(96) + str(text) + chr(96)

def source(file, first, last):
    return f"[{inline(file)}]({ROOT}{file}#L{first}-L{last})"

def cell(text):
    return ("—" if text in (None, "") else str(text)).replace("|", "\\|").replace("\n", " ")

def table(headers, rows):
    return ["| " + " | ".join(headers) + " |", "| " + " | ".join("---" for _ in headers) + " |",
            *("| " + " | ".join(cell(item) for item in row) + " |" for row in rows)]

def findings_for(summary):
    stats = summary["stats"]
    work = {row["workload"]: row for row in summary["concurrency"]}
    resources = summary["resourceSummary"]
    idle = summary["streamed"].get("sustained.idle", {})
    steady = summary["streamed"].get("sustained.sustained", {})
    rows = []
    def metric(key, q="p50"):
        return stats.get(key, {}).get(q)

    def add(title, evidence, proposed, impact, effort, risk, priority, code):
        rows.append({"rank": len(rows) + 1, "title": title, "evidence": evidence, "proposed": proposed, "impact": impact,
                     "complexity": effort, "risk": risk, "priority": priority, "source": code})

    idle_footprint = {r["group"]: r for r in resources if r["phase"] == "idle" and r.get("rss", {}).get("n")}
    if all(k in idle_footprint for k in ("combined", "agentos", "openclaw")):
        figures = {k: value(v["rss"]["p50"]) for k,v in idle_footprint.items()}
        add("Reduce the warm-idle runtime footprint",
            f"Post-warm-up idle RSS was {figures['combined']} MiB combined, with {figures['agentos']} MiB in the AgentOS tree and {figures['openclaw']} MiB in OpenClaw. These are separately calculated medians. Individual Gateway plugin and native worker allocations were not isolated.",
            "Measure the published Gateway package with the minimum fixture capability set. Enable plugin families one at a time and retain required native behavior.",
            "Potentially a lower workstation memory floor. Quantify the gain with a per-plugin A/B run.", "Medium",
            "Medium. Check feature parity and runtime health after changing plugin activation.", "High",
            "Dockerfile.railway:27 · benchmark/process-sample.py · raw/sustained-resources.ndjson")

    if metric("concurrency.sustained.outsideProvider") is not None:
        add("Attribute the time spent outside provider generation",
            f"Median sustained time outside the matched provider interval was {value(metric('concurrency.sustained.outsideProvider'))} ms. The provider interval median was {value(metric('concurrency.sustained.providerProcessing'))} ms. The residual spans AgentOS, native OpenClaw and message forwarding.",
            "Add correlated diagnostic spans for identity preflight, native intake, session preparation, first provider delta and browser receipt. Tune the dominant measured span.",
            "Better attribution first, then potentially faster visible response and completion tails.", "Medium",
            "Low for diagnostic spans. Higher for changes to identity or session admission.", "High",
            "app/api/agents/[agentId]/chat/route.ts:304–339, 367–398, 492–529 · short directNative observations")

    if idle.get("eventCounts"):
        status = idle["eventCounts"].get("system-status", 0)
        add("Share repeated streaming work across connected clients",
            f"One idle stream received {status} system-status frames and {value(idle['bytes'] / 1024)} KiB total. Median status cadence was {value(idle['clientSystemStatusCadenceMs']['p50'])} ms. The route allocates reconciliation and status timers per stream and registers their cleanup.",
            "Share unchanged readiness computation across local subscribers while keeping authorization checks actor-scoped. Compare zero, one and three connected clients after warm-up.",
            "Fewer repeated probes and frames as clients increase.", "Medium",
            "Medium. Preserve revocation, reconnect recovery and state freshness.", "High",
            "app/api/stream/route.ts:48–69, 168–226, 231–252")

    sizes = steady.get("sizes", {})
    if sizes.get("snapshot", {}).get("n"):
        full = value(sizes["snapshot"]["p50"] / 1024)
        delta = sizes.get("snapshot-delta", {}).get("p50")
        add("Bound full reconciliation and repeated serialization",
            f"Full snapshot payload median was {full} KiB during sustained workload. Delta median was {value(delta / 1024 if delta is not None else None)} KiB. The delta builder stringifies overlapping candidates and fallback objects before the stream serializes the outgoing payload.",
            "Prototype revision-based dirty partitions and reusable serialization per authorized projection. Compare wire bytes and CPU while keeping full reconciliation correct.",
            "Potentially lower transfer and CPU for large snapshots. Byte and CPU gains remain unmeasured.", "Medium",
            "Medium. Delta correctness and stale-client recovery require regression tests.", "High",
            "lib/agentos/dashboard-snapshot-delta.ts:21–56, 70–98 · app/api/stream/route.ts:71–77, 121–135")

    twenty, one = work.get("twenty", {}), work.get("one", {})
    if twenty.get("attempts") and one.get("attempts"):
        add("Control native admission pressure before raising parallelism",
            f"The fixture verified {twenty['verified']} of {twenty['attempts']} turns at 20 concurrent requests. Completion p50 was {value(one['metrics']['completionMs']['p50'])} ms at one employee, and p95 was {value(twenty['metrics']['completionMs']['p95'])} ms at 20.",
            "Set queue and tail budgets per workspace and worker. Pair native run IDs with request spans and preserve native backpressure.",
            "More predictable tail and cancellation behavior. Additional capacity is unquantified.", "Medium",
            "Medium. Scheduling changes can shift workspace fairness.", "High",
            "app/api/agents/[agentId]/chat/route.ts:329–344, 492–535 · raw/short.ndjson")

    if metric("ui.desktop.usable") is not None:
        add("Reduce the first usable Canvas critical path",
            f"Desktop Chromium readiness median was {value(metric('ui.desktop.usable'))} ms. Mobile Chromium emulation measured {value(metric('ui.mobile.usable'))} ms. The initial server inventory fetches the roster and distinct workspace manifests.",
            "Profile bundle and hydration costs. Separate action-ready visible roster data from offscreen, diagnostic and connector detail where the trace supports it.",
            "Smaller first-render work and lower mobile script transfer.", "Medium",
            "Medium. Excessive lazy loading can postpone the first useful action.", "Medium",
            "lib/agentos/initial-snapshot.ts:53–71 · lib/openclaw/application/mission-control/inventory-snapshot.ts:18–67")

    add("Limit repeated work over retained dispatch and conversation data",
        "The dispatch reader enumerates the directory, reads and parses each valid JSON record, and sorts the result. The conversation route bounds native pages. "
        f"The warm latest-page p95 was {value(metric('http.history-latest','p95'))} ms. Large dispatch directory slope remains unmeasured.",
        "Benchmark an incremental dispatch projection or capped read model using realistic retained data. Keep cursor pagination and profile actual older-page reading before changing chat rendering.",
        "Less read amplification over a growing history. Gain depends on retained records and access mix.", "Medium",
        "Medium. Preserve history, cursor correctness and archive behavior.", "Medium",
        "lib/openclaw/domains/mission-dispatch-lifecycle.ts:1035–1074 · app/api/agents/[agentId]/chat/route.ts:231–295 · agent-chat-drawer.tsx:953–1012")

    stable_frames = [r for r in summary["frames"] if r["packets"] and r.get("packetCountAfter") == r["packets"]]
    measured = f"{len(stable_frames)} frame windows retained their packet counts." if stable_frames else "No stable packet-count A/B set was available."
    add("Isolate Energy String rendering costs",
        measured + " Active edges render filtered SVG packet groups with repeated animateMotion.",
        "Profile equally populated active strings with only packet motion paused. Keep existing visuals, measure mobile frame behavior and retain reduced-motion behavior.",
        "Potential improvement to dense Canvas frame headroom. No saving is established.", "Low to medium",
        "Low with equivalent visual and accessibility checks.", "Medium",
        "components/mission-control/edges/mission-connection-edge.tsx:44–74, 120–153 · app/globals.css:1047–1089, 2665–2673")

    add("Budget startup spans separately",
        f"Packaged CLI readiness median was {value(metric('startup.cliReady'))} ms. Cold Gateway authenticated health median was {value(metric('startup.gateway'))} ms. The launcher performs synchronous CLI detection before server spawn.",
        "Set distinct CLI, Gateway and browser budgets. Cache verified discovery only where install changes invalidate it and overlap read-only scans when a profile supports it.",
        "More predictable restarts and faster diagnosis of startup stalls.", "Low to medium",
        "Low. Recheck installation identity before using a detection result.", "Medium",
        "packages/agentos/bin/agentos.js:187–200, 254–296, 1638–1653")
    return rows

def md_resources(summary):
    phases = ("idle","sustained","one","five","ten-one-workspace","twenty","multiworkspace","profile-idle-0-sse","profile-idle-1-sse","profile-idle-3-sse")
    rows = [r for r in summary["resourceSummary"] if r.get("rss") and r["phase"] in phases]
    return table(["Phase", "Process scope", "n", "RSS p50 MiB", "Peak sampled RSS MiB", "CPU p50 / max (% core)", "Disk R / W MiB", "RSS first→last MiB"],
        [[r["phase"],r["group"],r["rss"]["n"],value(r["rss"]["p50"]),value(r["rss"]["max"]),
          value(r["cpu"]["p50"])+" / "+value(r["cpu"]["max"]),
          value(r["diskReadBytes"]/1048576)+" / "+value(r["diskWriteBytes"]/1048576),value(r["rssDeltaFirstLastMiB"])] for r in rows])

def md_concurrency(summary):
    return table(["Workload", "Verified / attempted", "Admission p50", "First visible p50", "Provider first text", "Provider interval p50", "Completion p50 / p95 / max"],
        [[r["workload"],f"{r['verified']} / {r['attempts']}",value(r["metrics"]["admissionMs"]["p50"]),
          value(r["metrics"]["firstAssistantMs"]["p50"]),value(r["metrics"]["providerFirstTextMs"]["p50"]),
          value(r["metrics"]["providerProcessingMs"]["p50"]), " / ".join(value(r["metrics"]["completionMs"][k]) for k in ("p50","p95","max"))]
          for r in summary["concurrency"] if r["attempts"]])

def render_markdown(root, baseline):
    summary = baseline["summary"]
    stats = summary["stats"]
    meta = baseline["environment"].get("sustained", {})
    score = summary["scorecard"]
    suite = summary["stability"]
    elapsed = (suite.get("window") or {}).get("elapsedMs")
    sustained_minutes = value(elapsed / 60000 if elapsed else None, 2)
    report = [
        "# AgentOS Performance Audit v1.0", "", "## Executive summary", "",
        f"Production baseline for {inline(baseline['scope']['targetCommit'])}. The isolated environment used the repository's production Next.js build and OpenClaw {meta.get('openclaw','—')} with fresh state, loopback ports and no production credentials.", "",
        f"Sustained workload measured **{sustained_minutes} minutes** and verified **{suite['verified']} of {suite['attempts']} turns**. Twenty configured employees shared four workspaces. Five simultaneous turns were submitted every 30 seconds, rotating workspaces and reusing one conversation per employee. The result describes stability under recurring bursts.", "",
        f"Overall score **{value(score['overall'],0)}/100** across {score['coverage']['scoredCategories']} of seven areas. Budgets are audit reference points. The score does not certify a release.", "",
        "The audit referenced the current main commit. Product code, deployment, customer data and production accounts were outside the audit changes.", "",
        "## Architecture discovery", "",
        *table(["Surface", "Current path and ownership"], [
            ["CLI and startup", "The Node launcher probes installation and locates OpenClaw, supervises bundled Next, writes local runtime state and reports readiness. Launcher and first usable browser controls have separate clocks. " + source("packages/agentos/bin/agentos.js",187,318)],
            ["OpenClaw integration", "Official Gateway transport and the application adapter expose native sessions, agents, tools, tasks and channels. The audit pins to the production image version. " + source("lib/openclaw/client/official-gateway-factory.ts",20,68) + " · " + source("Dockerfile.railway",24,30)],
            ["Execution and Workspace Manager", "The private chat route authorizes, then streams run admission and assistant text from native execution. Mission dispatch keeps an AgentOS correlation record. OpenClaw owns execution. " + source("app/api/agents/%5BagentId%5D/chat/route.ts",304,398) + " · " + source("app/api/mission/route.ts",94,143)],
            ["Web, Canvas and Energy Strings", "The server loads initial inventory. React Flow projects nodes and edges. Energy packets use SVG motion paths and filtered circles. " + source("lib/openclaw/application/mission-control/inventory-snapshot.ts",18,67) + " · " + source("components/mission-control/edges/mission-connection-edge.tsx",118,152)],
            ["Connect Apps", "The dialog loads a native catalog and caches complete responses for 60 seconds. MCP attachment is a Gateway config change with a follow-up read. " + source("components/mission-control/agent-connections-dialog.tsx",77,111) + " · " + source("app/api/integrations/mcp/route.ts",109,174)],
            ["Shared knowledge and history", "Workspace files use checked local paths. Chat asks for 120 native entries on the latest page and 60 for older pages. " + source("app/api/workspaces/%5BworkspaceId%5D/files/route.ts",17,40) + " · " + source("app/api/agents/%5BagentId%5D/chat/route.ts",229,298)],
            ["Persistence, cache and workers", "OpenClaw owns runtime state. AgentOS keeps local JSON sidecars and derived projections. Snapshot loads are coalesced. The dispatch reader scans persisted JSON. " + source("lib/openclaw/application/mission-control-cache-service.ts",9,30) + " · " + source("lib/openclaw/domains/mission-dispatch-lifecycle.ts",1035,1074)],
            ["Network and synchronization", "Initial inventory draws the shell. Event-driven SSE deltas are paired with periodic whole snapshot reconciliation. Each SSE client schedules status checks. " + source("app/api/stream/route.ts",110,163) + " · " + source("app/api/stream/route.ts",231,252)],
        ]), "",
        "## Conditions and timing definitions", "",
        f"- **{meta.get('hardware','—')}**, {meta.get('logicalCpu','—')} logical CPUs, {value(meta.get('ramBytes',0)/1073741824,0)} GiB RAM. macOS 27.2.1 build 26B131, Darwin {meta.get('runtime','—')}, Node {meta.get('node','—')}, Next {meta.get('next','—')} and pnpm 10.30.3. The machine was on AC power. Background host activity remains a source of variance.",
        "- Cold starts use new application processes and fresh state when indicated. The OS page cache was retained. Browser fresh storage uses a separate context. Warm navigation reuses that context. Heavy phases run sequentially, with the resource sampler and runtime telemetry active.",
        "- First response is HTTP headers. First provider streamed content is the first text or tool delta at the local timing proxy. First AgentOS assistant text is an NDJSON event and may carry the entire short message. Native admission to provider ingress includes scheduling, context assembly and transport.",
        "- Outside-provider time is matched per turn and spans AgentOS, OpenClaw and forwarding. It does not isolate AgentOS. The direct Gateway comparison polls persisted history at 125 ms, which quantizes observation after native completion.",
        "- RSS sums may double-count shared pages. CPU is percent of one logical core. Darwin process CPU counters use Mach timebase normalization and were cross-checked against process CPU time. Short-lived subprocesses between five-second samples are lower bounds. Event-loop summaries aggregate ten-second monitor windows with a 10 ms sampling floor.",
        "- Percentiles use nearest rank. Fewer than 20 observations make p95 descriptive. Fewer than 100 make p99 descriptive. Browser rAF gaps are a presentation proxy.",
        "", "## Execution and concurrency", "",
        "All durations are milliseconds. The local Ollama model lane, where exact provider evidence exists, remains separate from fixture comparisons.", "",
        *md_concurrency(summary), "",
        *[
            f"**Local Ollama, {r['workload']}.** Provider receipts {r.get('providerObserved', 0)}/{r['attempts']}, verified AgentOS terminal receipts {r['verified']}/{r['attempts']}. Provider first streamed content P50 {value(stats.get('concurrency.' + r['workload'] + '.providerFirstText.providerOnly', {}).get('p50'))} ms and provider stream close P50 {value(stats.get('concurrency.' + r['workload'] + '.providerProcessing.providerOnly', {}).get('p50'))} ms."
            for r in summary["concurrency"] if r["lane"] == "ollama" and r["attempts"]
        ], "",
        "## Resource consumption and sustained stability", "",
        *md_resources(summary), "",
        "Where a single telemetry series is identifiable, the baseline includes V8 heap minima by five-minute bucket, slopes and sampled peaks. OpenClaw emitted multiple Node isolate windows under the same PID during the sustained run. Its event-loop distributions include those windows, and a single-isolate heap slope is unscored. History retention, RSS drift and an actual leak are different observations.", "",
        "## Network and persistence", "",
    ]
    stream = [(k,v) for k,v in summary["streamed"].items() if k.startswith(("sustained.","profile."))]
    def stream_size(row, kind):
        size = row["sizes"].get(kind,{}).get("p50")
        return value(size / 1024 if size is not None else None)
    report += table(["Stream phase","Frames","Total payload KiB","Full P50 KiB","Delta P50 KiB","Status cadence ms"], [
        [name,", ".join(f"{kind} {count}" for kind,count in row["eventCounts"].items()),value(row["bytes"]/1024),
         stream_size(row,"snapshot"),stream_size(row,"snapshot-delta"),value(row["clientSystemStatusCadenceMs"]["p50"])] for name,row in stream])
    report += ["", "Network counts are payload bytes. Browser transferSize uses Resource Timing when supported. WebSocket log counts represent observed Gateway response lines, including streamed or repeated response lines.", "",
               "Database probes run prepared read-only queries on isolated on-disk state when SQLite exists. This does not attribute latency to internal Gateway SQL statements. Managed-file and chat history HTTP paths are timed separately.", "",
               "## Desktop and mobile", ""]
    report += table(["Browser", "Canvas n", "Canvas P50/P95 ms", "JS decoded P50 KiB", "Filtered nodes"], [
        [r["profile"],r["measured"]["usable"]["n"]," / ".join(value(r["measured"]["usable"][k]) for k in ("p50","p95")),
         value((r["measured"]["usable.jsDecodedBytes"]["p50"] or 0)/1024) if r["measured"]["usable.jsDecodedBytes"]["n"] else "—",
         value(r["measured"]["filteredRoster.nodeCount"]["p50"],0)] for r in summary["frontend"]])
    report += ["", "Mobile Chromium uses an emulated Pixel profile and mobile WebKit an emulated iPhone profile on this Mac. Real production surfaces ran in the browsers. The instrumentation captures React root commits, component render counts remain unmeasured.", ""]
    interactions = ("workspace-toggle", "connector-panel", "open-chat", "populated-conversation")
    report += table(["Browser", "Interaction", "n", "P50/P95 ms"], [
        [row["profile"], operation, row["measured"][operation]["n"],
         " / ".join(value(row["measured"][operation][key]) for key in ("p50","p95"))]
        for row in summary["frontend"] for operation in interactions])
    report += ["", "Workspace switching is measured between clicking a workspace option and observing its employee on the Canvas. Connector panel time ends when the dialog becomes visible.", ""]
    if summary["frames"]:
        report += table(["Browser","Packet mode","Packets start/end","rAF FPS","rAF p95 gap ms","Long tasks","CDP task time ms"],
             [[r["profile"],"paused" if r["paused"] else "default",f"{r['packets']}/{r['packetCountAfter']}",value(r["fps"]),
               value(r["frameInterval"]["p95"]),value(r["longTaskCount"],0),value((r.get("mainThreadMs") or {}).get("TaskDuration"))] for r in summary["frames"]])
    if summary["frames"] and all(not row["packets"] for row in summary["frames"]):
        report += ["", "The active Energy String comparison is unavailable. The browser observed zero task packets during these windows. The frame table describes the Canvas with default settings.", ""]
    report += ["", "## Verified findings and production risks", ""]
    for item in summary["findings"]:
        report += [f"### {item['rank']}. {item['title']}", "", item["evidence"], "", f"Evidence location {inline(item['source'])}.", ""]
    report += ["## Areas with incomplete evidence", "",
        "- The concurrency ceiling tested was 20 employees across four workspaces, with ten in the same-workspace stress lane. This does not establish a production saturation point.",
        "- Cloud provider, physical mobile devices, production database, component-level React counts, compositor dropped frames, and individual OpenClaw native plugin heaps were not measured.",
        "- Real-account connector authentication, revocation and refresh were outside scope. Only disposable local data or local provider inference were eligible for measurement.",
        "- A one-hour workload can expose instability and retained growth. A longer steady-state or start/stop test with retained-object profiles is needed to rule out leaks.",
        "- Low-memory limits, OS cold boot and network latency outside loopback require different test environments.", ""]
    if summary["explicitlyUnavailable"]:
        report += ["Observed unsupported or failed lanes", "",
            *[f"- {inline(r.get('phase','runtime'))} / {inline(r.get('operation',r.get('kind','unknown')))} — {cell(r.get('reason') or r.get('error'))}"
              for r in summary["explicitlyUnavailable"]], ""]
    denied = Counter(r.get("operation") for r in summary["controls"] if r.get("status") == 403)
    if denied:
        report += ["Initial scoped-service authorization responses were HTTP 403 for " + ", ".join(
            f"{operation} ({count})" for operation, count in sorted(denied.items())) + ". Successful owner-session samples, where available, are reported separately in the same operation metrics.", ""]
    report += ["See the Canvas screenshots under `raw/`. In the five-employee mobile layout the cards overlap and the left-side connection trigger is outside the visible area for the tested employee. The timed mobile Connect Apps click was unavailable in these runs.", ""]
    if summary["browserErrors"]:
        report += ["Browser steps with an observation failure", "",
            *[f"- {profile} · {operation} · {count} occurrence(s) · {cell(failure.splitlines()[0])}"
              for (profile,operation,failure),count in Counter((r["profile"],r["operation"],r.get("failure","")) for r in summary["browserErrors"]).items()], ""]
    if summary["profiles"]:
        report += ["## Separate CPU profile observations", "",
            "CPU profiles were collected in the instrumented stream-client sweep. Minified bundles can obscure function names. Self-time is sampling evidence for those processes and phases.", ""]
        for profile in summary["profiles"]:
            report += [f"**{profile['file']}** · {profile['samples']:,} samples", "",
                *table(["Function", "Location", "Self ms"],
                    [[r["function"],r["source"] + ":" + str(r["line"]),value(r["selfMs"])] for r in profile["topFrames"][:10]]), ""]
    score_document = ["# AgentOS Performance Scorecard", "", score["method"], "",
        *table(["Area","Score / 100","Eligible criteria"], [[r["category"],value(r["score"],0),f"{r['used']} of {r['eligibleSlots']}"] for r in score["categories"]]
                   + [["Overall",value(score["overall"],0),f"{score['coverage']['scoredCategories']} of 7 areas"]]), "",
        *table(["Criterion","Measured","N","100 point goal","Zero point bound","Eligible"], [[r["description"],value(r["value"],3),r["n"],r["goal"],r["unacceptable"],"yes" if r["eligible"] else "no"]
            for category in score["categories"] for r in category["criteria"]]), ""]
    (root / "PERFORMANCE-SCORECARD.md").write_text("\n".join(score_document))
    report += ["## Performance scorecard", "", score["method"], "",
        *table(["Area","Score / 100","Eligible metrics"], [[r["category"],value(r["score"],0),f"{r['used']} of {r['eligibleSlots']}"] for r in score["categories"]]
                   + [["Overall",value(score["overall"],0),f"{score['coverage']['scoredCategories']} of 7 areas"]]), "",
        *table(["Criterion","Measured","N","100 point goal","Zero point bound","Eligible"], [[r["description"],value(r["value"],3),r["n"],r["goal"],r["unacceptable"],"yes" if r["eligible"] else "no"]
                  for category in score["categories"] for r in category["criteria"]]), "",
        "## All measured distributions", "",
        *table(["Area","Metric","Unit","n","P50","P95","P99","Max","Sample note"], [
            [summary["metricLabels"][key]["group"],summary["metricLabels"][key]["label"],summary["metricLabels"][key]["unit"],dist["n"],
             value(dist["p50"],3),value(dist["p95"],3),value(dist["p99"],3),value(dist["max"],3),dist["limitations"]]
            for key,dist in stats.items() if dist["n"]]), "",
        "## Evidence files", "",
        "- PERFORMANCE-BASELINE.json embeds measured source rows, derived distributions and metadata.",
        "- PERFORMANCE-RAW.csv contains source rows in spreadsheet-compatible long form.",
        "- performance-report.html carries actual aggregates inline and runs offline.",
        "- benchmark/README.md records local reproduction and verification commands.",
        "- The raw directory retains individual run, browser, sampling and profiler outputs where available.", ""]
    (root / "PERFORMANCE-AUDIT.md").write_text("\n".join(report))

    roadmap = ["# AgentOS Performance Roadmap", "",
        "Priorities reflect measured or code-supported impact, likely effort and verification risk. The expected effects are proposals. The audited build contains no performance changes.", "",
        *table(["Rank","Proposed improvement","Priority","Complexity"], [[d["rank"],d["title"],d["priority"],d["complexity"]] for d in summary["findings"]]), ""]
    for item in summary["findings"]:
        roadmap += [f"## {item['rank']}. {item['title']}", "", f"**Problem and evidence.** {item['evidence']}", "",
            f"**Proposed solution.** {item['proposed']}", "", f"**Expected impact.** {item['impact']}", "",
            f"**Implementation complexity.** {item['complexity']}", "", f"**Risk.** {item['risk']}", "",
            f"**Priority.** {item['priority']}", "", f"**Source.** {inline(item['source'])}.", ""]
    roadmap += ["## Re-evaluation", "",
        "Repeat the pinned-runtime suite with the same hardware, workload, warm-up, browser and sampling. Compare tails alongside success rate, network bytes, maximum RSS and failure counts. Treat any change within repeat-run variance as inconclusive.", ""]
    (root / "PERFORMANCE-ROADMAP.md").write_text("\n".join(roadmap))
