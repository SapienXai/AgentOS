'use strict';
const { appendFileSync } = require('node:fs');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');
const { isMainThread, threadId } = require('node:worker_threads');

if (process.env.AGENTOS_AUDIT_TELEMETRY) {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let previous = performance.eventLoopUtilization();
  let previousAt = performance.now();

  function sample() {
    if (!delay.count) return;
    const now = performance.now();
    const utilization = performance.eventLoopUtilization();
    const { rss, heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage();
    const usage = process.resourceUsage();
    const milliseconds = value => value / 1e6;
    const record = {
      time: Date.now(), pid: process.pid, ppid: process.ppid, mainThread: isMainThread, threadId,
      service: process.env.AGENTOS_AUDIT_SERVICE, windowMs: now - previousAt,
      rss, heapUsed, heapTotal, external, arrayBuffers, peakRssKiB: usage.maxRSS,
      cpuUserMicros: usage.userCPUTime, cpuSystemMicros: usage.systemCPUTime,
      elu: performance.eventLoopUtilization(utilization, previous).utilization,
      count: delay.count, p50Ms: milliseconds(delay.percentile(50)),
      p95Ms: milliseconds(delay.percentile(95)), p99Ms: milliseconds(delay.percentile(99)),
      maxMs: milliseconds(delay.max)
    };
    if (process.env.AGENTOS_AUDIT_ACTIVE_RESOURCES === '1') {
      record.activeResources = process.getActiveResourcesInfo?.().reduce((result, resource) => {
        result[resource] = (result[resource] || 0) + 1;
        return result;
      }, {});
    }
    appendFileSync(process.env.AGENTOS_AUDIT_TELEMETRY, JSON.stringify(record) + '\n');
    previous = utilization;
    previousAt = now;
    delay.reset();
  }

  setInterval(sample, 10000).unref();
  process.once('exit', sample);
}
