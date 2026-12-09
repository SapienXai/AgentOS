'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { appendFileSync, readdirSync, statSync } = require('node:fs');
const { promisify } = require('node:util');

const command = promisify(execFile);
const fixtureReply = 'Perf audit fixture response.';
const pointSecs = [60, 300, 900, 1800];

async function exerciseMatrix(ctx) {
  const { scenario, ids, headers, address, repo, nativeCall, write, now, delay, setPhase, print, setBrowser } = ctx;
  assert(['standalone', 'web-idle', 'canvas'].includes(scenario), 'Select a matrix scenario');
  let browserDiagnostics;
  if (scenario === 'canvas') {
    const { chromium } = require(path.join(repo, 'node_modules/@playwright/test'));
    const server = await chromium.launchServer({ headless: true });
    setBrowser(server);
    const browser = await chromium.connect(server.wsEndpoint());
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: headers });
    const page = await context.newPage();
    if (process.env.AGENTOS_AUDIT_BROWSER_HEAP === '1') {
      browserDiagnostics = await context.newCDPSession(page);
      await browserDiagnostics.send('Performance.enable');
    }
    const connected = page.waitForResponse(r => new URL(r.url()).pathname === '/api/stream' && r.ok(), { timeout: 35000 }).catch(() => null);
    await page.goto(address + '/mission-control', { waitUntil: 'domcontentloaded' });
    await page.locator('.react-flow__node-agent').first().waitFor({ timeout: 25000 });
    write({ kind: 'canvasReady', nodes: await page.locator('.react-flow__node-agent').count(),
      visibility: await page.evaluate(() => document.visibilityState), stream: Boolean(await connected), browserPid: server.process().pid });
  }

  await waitFor(15, ctx);
  await collectPoint(ctx, 'pre-load', 0);
  const levels = (process.env.AGENTOS_AUDIT_LEVELS || '1,5,10,20').split(',').map(Number);
  assert(levels.every(n => [1, 5, 10, 20].includes(n)));
  const repetitions = Number(process.env.AGENTOS_AUDIT_MATRIX_ROUNDS ?? 3);
  const settleWindow = Number(process.env.AGENTOS_AUDIT_MATRIX_IDLE_SECONDS ?? 1800);
  const group = randomUUID();
  let finished;
  for (const level of levels) {
    setPhase('active-' + level);
    await delay(1500);
    for (let round = 0; round < repetitions; round++) {
      const clock = now();
      const receipts = await Promise.all(ids.slice(0, level).map(id => runNativeTurn(id, group, round, ctx)));
      write({ kind: 'matrixBatch', level, round, durationMs: now() - clock, attempts: receipts.length, verified: receipts.filter(Boolean).length });
      if (!receipts.every(Boolean)) print('Native completion proof missing at ' + level + ' workers, round ' + round);
      finished = now();
      await delay(250);
    }
    print(scenario + ' finished active level ' + level);
    await collectPoint(ctx, 'after-level-' + level, 0);
  }
  for (const seconds of pointSecs.filter(point => point <= settleWindow)) {
    setPhase('idle-' + (seconds / 60) + 'm');
    await waitFor(Math.max(0, (finished + seconds * 1000 - now()) / 1000), ctx);
    await collectPoint(ctx, 'after-' + seconds + 's', finished);
    if (browserDiagnostics) {
      const { metrics } = await browserDiagnostics.send('Performance.getMetrics');
      write({ kind: 'browserHeap', checkpointSeconds: seconds,
        bytes: Object.fromEntries(metrics.filter(metric => ['JSHeapUsedSize', 'JSHeapTotalSize'].includes(metric.name))
          .map(metric => [metric.name, metric.value])) });
    }
    if (process.env.AGENTOS_AUDIT_NATIVE_MEMORY_DIAGNOSTICS === '1') {
      const snapshot = await nativeCall('diagnostics.stability', { type: 'diagnostic.memory.sample', limit: 3 }).catch(() => null);
      write({ kind: 'nativeMemoryDiagnostic', point: seconds, readings: snapshot?.events?.map(row => (
        { time: row.ts, memory: row.memory })) ?? [] });
    }
  }
}

async function waitFor(seconds, ctx) {
  const deadline = ctx.now() + seconds * 1000;
  while (ctx.now() < deadline) {
    assert(!ctx.stopped(), 'Benchmark interrupted');
    await ctx.delay(Math.min(1000, deadline - ctx.now()));
  }
}

async function runNativeTurn(agent, cohort, round, ctx) {
  const { nativeCall, now, write, delay } = ctx;
  const key = 'agent:' + agent + ':memory-attribution-' + cohort;
  const marker = 'AUDIT_RUN_' + randomUUID();
  const started = now();
  try {
    const request = { sessionKey: key, thinking: 'off', message: marker + ' Reply once with a short acknowledgement. Use no tools.',
      idempotencyKey: randomUUID(), deliver: false };
    await retryPendingSession(() => nativeCall('chat.send', request, 'mutation'), marker, ctx);
    const queued = now();
    for (let attempt = 0; attempt < 72; attempt++) {
      const history = await retryPendingSession(() => nativeCall('chat.history', { sessionKey: key, limit: 8 }), marker, ctx)
        .catch(error => {
          if (error.message !== 'session run changed while reading history; reload the conversation') throw error;
          write({ kind: 'nativeSessionLookupRetry', marker, attempt: attempt + 1, reason: 'history-run-changed' });
          return null;
        });
      const entries = history?.messages ?? [];
      const own = entries.findLastIndex(entry => entry.role === 'user' && JSON.stringify(entry.content).includes(marker));
      if (own >= 0 && entries.slice(own + 1).some(entry => entry.role === 'assistant' && JSON.stringify(entry.content).includes(fixtureReply))) {
        write({ kind: 'matrixTurn', agent, round, marker, ok: true, durationMs: now() - started, admissionMs: queued - started });
        return true;
      }
      await delay(350);
    }
  } catch (error) {
    write({ kind: 'matrixTurn', agent, round, marker, ok: false, error: error.message.split('\n')[0].slice(0, 210) });
    return false;
  }
  write({ kind: 'matrixTurn', agent, round, marker, ok: false, error: 'No matching native history completion' });
  return false;
}

async function retryPendingSession(action, marker, ctx) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= 7 || !/Session access facts are unavailable/.test(error.message)) throw error;
      ctx.write({ kind: 'nativeSessionLookupRetry', marker, attempt: attempt + 1 });
      await ctx.delay(300 + attempt * 200);
    }
  }
}

async function collectPoint(ctx, name, finished) {
  const { write, now, output, state, nativeCall, gatewayPid, appPid, watchResources } = ctx;
  const timestamp = now();
  watchResources();
  const mapping = {};
  for (const [service, pid] of Object.entries({ gateway: gatewayPid, web: appPid })) {
    if (!pid) continue;
    try {
      const { stdout } = await command('/usr/bin/vmmap', ['-summary', String(pid)], { timeout: 12000, maxBuffer: 1024 ** 2 });
      const report = stdout.split('\n').filter(line =>
        /^(Physical footprint|ReadOnly portion|Writable regions|TOTAL|MALLOC|Malloc |Memory Tag|V8 |mapped file|Stack |__TEXT|Anonym|JS )/.test(line)
      );
      mapping[service] = report;
    } catch (error) { mapping[service] = ['vmmap unavailable (' + (error.code ?? 'unknown') + ')']; }
  }
  const { stdout: hostPages } = await command('/usr/bin/vm_stat', [], { timeout: 2000 }).catch(() => ({ stdout: null }));
  const diagnostics = await nativeCall('diagnostics.lanes', {}).catch(() => null);
  const stores = { sqliteBytes: 0, walBytes: 0, transcriptFileBytes: 0 };
  for (const entry of readdirSync(state, { recursive: true })) {
    const field = /-wal$/i.test(entry) ? 'walBytes' : /\.sqlite(?:3)?$/i.test(entry) ? 'sqliteBytes' :
      /\.jsonl$/i.test(entry) ? 'transcriptFileBytes' : null;
    if (field) stores[field] += statSync(path.join(state, entry), { throwIfNoEntry: false })?.size ?? 0;
  }
  write({ kind: 'memoryPoint', name, elapsedMs: finished ? timestamp - finished : null, timestamp, stores, diagnostics, hostPages,
    vmmap: mapping, unit: 'vmmap byte suffixes' });
  appendFileSync(path.join(output, 'checkpoints.ndjson'), JSON.stringify({ name, timestamp }) + '\n');
}
module.exports = { exerciseMatrix };
