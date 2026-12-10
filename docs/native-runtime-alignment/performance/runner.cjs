'use strict';
const assert = require('node:assert/strict');
const { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { createServer, request } = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');

const repo = path.resolve(process.env.AGENTOS_AUDIT_REPO || process.cwd());
const packageRoot = path.resolve(process.env.AGENTOS_AUDIT_OPENCLAW || '');
const output = path.resolve(process.env.AGENTOS_AUDIT_OUTPUT || './performance-raw');
const mode = process.argv[2] || 'sustained';
const matrixScenario = process.env.AGENTOS_AUDIT_SCENARIO;
let browserServer;
const durationSeconds = Number(process.env.AGENTOS_AUDIT_SECONDS || (mode === 'soak' ? 900 : 3600));
const roundPeriodSeconds = Number(process.env.AGENTOS_AUDIT_ROUND_SECONDS || 30);
const rounds = Number(process.env.AGENTOS_AUDIT_ROUNDS || 5);
const singleAgentOnly = process.env.AGENTOS_AUDIT_SINGLE_AGENT_ONLY === '1';
const concurrencyMax = Number(process.env.AGENTOS_AUDIT_CONCURRENCY_MAX || 20);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = () => performance.timeOrigin + performance.now();
const runId = Date.now().toString(36);
const { createOfficialBackedOpenClawGatewayClient } = require(path.join(repo, 'lib/openclaw/client/official-gateway-factory.ts'));
const { createDisposableOpenClawEnvironment } = require(path.join(repo, 'scripts/lib/disposable-openclaw-env.ts'));
const { createOpenClawRuntimeProviderFixture } = require(path.join(repo, 'scripts/openclaw-runtime-provider-fixture.ts'));

assert(process.env.AGENTOS_AUDIT_OPENCLAW && process.env.AGENTOS_AUDIT_OUTPUT, 'Exact OpenClaw package and an explicit output directory are required');
assert(['sustained', 'soak', 'idle', 'short', 'ui', 'ollama', 'smoke', 'startup', 'profile', 'owner', 'matrix'].includes(mode), 'Specify a supported audit lane');
assert(mode !== 'matrix' || process.platform === 'darwin', 'Physical-footprint matrix requires macOS');
assert(Number.isFinite(durationSeconds) && durationSeconds > 0 && Number.isFinite(roundPeriodSeconds) && roundPeriodSeconds >= 5);
assert(mode !== 'sustained' || durationSeconds >= 3600, 'The sustained label requires at least 60 minutes');
assert(mode !== 'soak' || durationSeconds <= 1800, 'The representative soak window is limited to 30 minutes');
assert(concurrencyMax === 20 || (mode === 'short' && concurrencyMax === 50), 'Use the existing 20-agent limit or explicitly select a 50-agent short trial');
assert(Number.isSafeInteger(rounds) && rounds > 0);
assert(!singleAgentOnly || mode === 'short', 'The single-agent workload requires the short lane');
const versions = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const buildId = readFileSync(path.join(repo, '.next/BUILD_ID'), 'utf8').trim();
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const resourceProfile = process.env.AGENTOS_AUDIT_RESOURCE_PROFILE;
const expectedVersion = process.env.AGENTOS_AUDIT_OPENCLAW_VERSION ?? '2026.11.10';
const youngSpace = process.env.AGENTOS_AUDIT_GATEWAY_SEMI_SPACE_MIB;
const semiSpaceMiB = youngSpace === undefined ? undefined : Number(youngSpace);
assert(semiSpaceMiB === undefined || (Number.isSafeInteger(semiSpaceMiB) && semiSpaceMiB > 0), 'A semi-space limit is a positive integer');
const nativeMemoryBudget = process.env.AGENTOS_AUDIT_MEMORY_BUDGET_MIB;
const memoryBudgetMiB = nativeMemoryBudget === undefined ? undefined : Number(nativeMemoryBudget);
assert(memoryBudgetMiB === undefined ||
  (resourceProfile === 'lean' && Number.isSafeInteger(memoryBudgetMiB) && memoryBudgetMiB > 0),
'The native memory budget is a positive integer and requires the lean profile');
assert.equal(versions.version, expectedVersion, 'Use the explicitly selected OpenClaw build');
assert(resourceProfile === undefined || ['standard', 'lean', 'auto'].includes(resourceProfile), 'Use a documented OpenClaw resource profile');
mkdirSync(output, { recursive: true });
const sampleFile = path.join(output, mode + '.ndjson');
const resourceFile = path.join(output, mode + '-resources.ndjson');
const eventFile = path.join(output, mode + '-eventloop.ndjson');
const scratch = mkdtempSync(path.join(os.tmpdir(), 'agentos-performance-audit-'));
const home = path.join(scratch, 'home');
const state = path.join(scratch, 'openclaw-state');
const spaces = path.join(scratch, 'workspaces');
const config = path.join(scratch, 'openclaw.json');
const token = randomUUID();
const apiToken = randomUUID();
const children = new Set();
const rpc = {};
const providerReceipts = new Map();
let phase = 'startup';
let stopped = false;
let pendingSample = false;
let monitor;
let gateway;
let app;
let native;
let fixture;
let proxy;

const write = (record, file = sampleFile) => appendFileSync(file, JSON.stringify({ runId, phase, time: Date.now(), ...record }) + '\n');
function print(message) { process.stdout.write(new Date().toISOString() + ' ' + message + '\n'); }
const command = promisify(execFile);
const nativeCall = (method, params, safety = 'read') => native.callNative(method, params, { safety, timeoutMs: 15000 });
function scrub(line) { return line.replaceAll(token, '[fixture-token]').replaceAll(apiToken, '[fixture-token]').replaceAll(scratch, '[scratch]').replaceAll(__dirname, '[benchmark]').replaceAll(repo, '[checkout]').replaceAll(packageRoot, '[openclaw-package]').slice(0, 500); }

function port() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const assigned = s.address().port;
      s.close(error => error ? reject(error) : resolve(assigned));
    });
  });
}

function spawnService(args, service, cwd, env, observeLine) {
  const started = now();
  const serviceEnvironment = { ...env, AGENTOS_AUDIT_SERVICE: service };
  if (service === 'openclaw' && semiSpaceMiB !== undefined) {
    serviceEnvironment.NODE_OPTIONS = [env.NODE_OPTIONS, '--max-semi-space-size=' + semiSpaceMiB].filter(Boolean).join(' ');
  }
  const child = spawn(process.execPath, args, { cwd, env: serviceEnvironment, stdio: ['ignore', 'pipe', 'pipe'] });
  const diagnostic = [];
  let standardOutput = '';
  child.started = started;
  child.service = service;
  child.lastLines = diagnostic;
  children.add(child);
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = '';
    stream.on('data', data => {
      const lines = (buffer + data.toString()).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        observeLine?.(line);
        if (service === 'cli' && line.includes('Open AgentOS:') && child.auditCliReadyAt === undefined) child.auditCliReadyAt = now();
        if (line.includes('Ready in') && child.readyAt === undefined) child.readyAt = now();
        if (!line.includes("startup phase") && /warning|error|fatal|failed|invalid|unrecognized|config|security/i.test(line)) {
          diagnostic.push(scrub(line));
          if (diagnostic.length > 25) diagnostic.shift();
        }
      }
      if (service === 'cli') standardOutput = (standardOutput + data.toString()).slice(-4000);
    });
  }
  child.output = () => scrub(standardOutput);
  child.cliReadyAt = () => child.auditCliReadyAt;
  child.on('error', error => { diagnostic.push(scrub(error.message)); });
  child.once('exit', (code, signal) => write({ kind: 'processExit', service, elapsedMs: now() - started, code, signal }));
  return child;
}

async function waitReady(url, child) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error(child.service + ' exited before readiness: ' + child.lastLines.join(' | '));
    try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return now(); } catch {}
    await delay(150);
  }
  throw Error(child.service + ' readiness timed out: ' + child.lastLines.join(' | '));
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 8000);
  await exited;
  clearTimeout(force);
}

function countRpc(line) {
  const method = line.match(/\bres\s+[✓✗]\s+([a-zA-Z][\w.]+)/)?.[1];
  if (method) rpc[method] = (rpc[method] || 0) + 1;
}

function watchResources() {
  if (pendingSample || stopped) return;
  pendingSample = true;
  const roots = Object.fromEntries([...children].filter(p => p.exitCode === null && p.signalCode === null && p.pid)
    .map(p => [p.pid, p.service]));
  if (browserServer) roots[browserServer.process().pid] = 'browser';
  const sampledPhase = phase;
  const capturedRpc = { ...rpc };
  void command('python3', [path.join(__dirname, 'process-sample.py'), JSON.stringify(roots)], { timeout: 3500 })
    .then(({ stdout }) => write({ kind: 'processTree', phase: sampledPhase, ...JSON.parse(stdout), rpc: capturedRpc }, resourceFile),
      error => write({ kind: 'sampleError', phase: sampledPhase, error: scrub(error.message) }, resourceFile))
    .finally(() => { pendingSample = false; });
}

async function instrumentedProvider() {
  const real = mode === 'ollama';
  const realUrl = 'http://127.0.0.1:11434';
  if (real) {
    const tags = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2000) }).then(response => response.json());
    assert(tags.models.some(model => model.name === 'gpt-oss:20b'), 'Local gpt-oss:20b is required for the no-credential real-provider lane');
  } else {
    fixture = await createOpenClawRuntimeProviderFixture({
      modelId: 'agentos-audit-fixture',
      resolveResponse(prompt, messages, tools) {
        const currentMarker = [...prompt.matchAll(/AUDIT_(?:RUN|READ|CANCEL|DELEGATE|CHILD|MCP)_[a-z0-9-]+/g)].at(-1)?.[0] ?? '';
        const childMarker = currentMarker.startsWith('AUDIT_CHILD_') ? currentMarker : null;
        if (childMarker) return { delayMs: 100, content: 'Controlled audit child completed.' };
        const delegation = currentMarker.startsWith('AUDIT_DELEGATE_') ? currentMarker : null;
        if (delegation) {
          if (messages?.some(item => item?.role === 'tool' || item?.role === 'toolResult')) return { content: 'Controlled audit delegation submitted.' };
          const args = { task: delegation.replace('AUDIT_DELEGATE_', 'AUDIT_CHILD_') + ' Reply with the deterministic child fixture.',
            label: 'Audit child', agentId: 'employee-2', mode: 'run', runtime: 'subagent', cleanup: 'keep' };
          if (tools?.some(item => item?.function?.name === 'sessions_spawn')) {
            return { toolCall: { id: 'audit_spawn', name: 'sessions_spawn', arguments: args } };
          }
          if (tools?.some(item => item?.function?.name === 'dispatch_action')) {
            return { toolCall: { id: 'audit_spawn', name: 'dispatch_action', arguments: { id: 'sessions_spawn', args } } };
          }
          return { content: 'Fixture could not access native delegation.' };
        }
        if (currentMarker.startsWith('AUDIT_MCP_') && /WORKFORCE_MCP_PROOF/.test(prompt)) return undefined;
        if (currentMarker.startsWith('AUDIT_CANCEL_')) return { delayMs: 8000, content: 'Controlled delayed response.' };
        if (currentMarker.startsWith('AUDIT_READ_')) {
          if (messages?.some(item => item?.role === 'tool' || item?.role === 'toolResult')) return { content: 'The local fixture returned an audit fact.' };
          if (tools?.some(item => item?.function?.name === 'read')) {
            return { toolCall: { id: 'audit_read', name: 'read', arguments: { path: 'BENCHMARK-FACT.md' } } };
          }
        }
        return { delayMs: 100, chunkDelayMs: 70, content: 'Perf audit fixture response. The input was processed. The result is deterministic. The turn is complete.' };
      }
    });
  }
  const origin = new URL(real ? realUrl : fixture.baseUrl);
  const pending = new Set();
  proxy = createServer(async (incoming, outgoing) => {
    const capturedAt = now();
    const buffers = [];
    for await (const chunk of incoming) buffers.push(chunk);
    const body = Buffer.concat(buffers);
    const marker = [...body.toString().matchAll(/AUDIT_(?:RUN|READ|CANCEL|DELEGATE|CHILD|MCP)_[a-z0-9-]+/g)].at(-1)?.[0];
    const split = {};
    if (marker) try {
      const json = JSON.parse(body);
      for (const field of ['messages','tools','system','metadata']) {
        if (json[field] !== undefined) split[field] = Buffer.byteLength(JSON.stringify(json[field]));
      }
    } catch {}
    const provider = { kind: 'provider', marker: marker || null, capturedAt, byteIn: body.length, byteOut: 0, byteByField: split,
      status: null, firstByteAt: null, firstTokenAt: null, endAt: null };
    if (real && incoming.url === '/api/chat') {
      try {
        const json = JSON.parse(body);
        provider.nativeContext = Number(json.options?.num_ctx) || null;
        provider.nativeKeepAlive = json.keep_alive ?? null;
      } catch {}
    }
    if (marker) {
      if (!providerReceipts.has(marker)) providerReceipts.set(marker, []);
      providerReceipts.get(marker).push(provider);
    }
    let streamBuffer = '', nativeBuffer = '';
    const upstream = request({ hostname: origin.hostname, port: origin.port, path: incoming.url, method: incoming.method, headers: { 'content-type': 'application/json', 'content-length': body.length } }, response => {
      provider.status = response.statusCode;
      outgoing.writeHead(response.statusCode || 502, { 'content-type': response.headers['content-type'] ?? 'application/json' });
      response.on('data', bytes => {
        provider.firstByteAt ??= now();
        provider.byteOut += bytes.length;
        if (real) {
          nativeBuffer += bytes.toString();
          let boundary;
          while ((boundary = nativeBuffer.indexOf('\n')) >= 0) {
            const line = nativeBuffer.slice(0, boundary);
            nativeBuffer = nativeBuffer.slice(boundary + 1);
            try {
              const frame = JSON.parse(line);
              if (frame.message?.content) provider.firstTokenAt ??= now();
              if (frame.done === true) {
                provider.nativeDone = true;
                provider.nativeOutputTokens = frame.eval_count ?? null;
              }
            } catch {}
          }
        }
        if (!real && !provider.firstTokenAt) {
          streamBuffer = (streamBuffer + bytes.toString()).slice(-32768);
          for (const line of streamBuffer.split('\n').slice(0, -1)) {
            if (!line.startsWith('data: {')) continue;
            try {
              const choice = JSON.parse(line.slice(6)).choices?.[0]?.delta;
              if (choice?.content || choice?.tool_calls?.length) {
                provider.firstTokenAt = now();
                break;
              }
            } catch {}
          }
          streamBuffer = streamBuffer.slice(streamBuffer.lastIndexOf('\n') + 1);
        }
        if (!outgoing.write(bytes)) {
          response.pause();
          outgoing.once('drain', () => response.resume());
        }
      });
      response.once('end', () => outgoing.end());
      response.once('error', () => outgoing.destroy());
    });
    pending.add(upstream);
    upstream.once('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
    outgoing.once('close', () => {
      provider.endAt = now();
      provider.complete = outgoing.writableFinished;
      pending.delete(upstream);
      if (!outgoing.writableFinished) upstream.destroy();
      write(provider);
    });
    upstream.end(body);
  });
  proxy.once('close', () => { for (const socket of pending) socket.destroy(); });
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { baseUrl: 'http://127.0.0.1:' + proxy.address().port + (real ? '' : '/v1'), model: real ? 'gpt-oss:20b' : fixture.modelId };
}

const headers = { Authorization: 'Bearer ' + apiToken };
let address;
let gwAddress;
let env;
let openclaw;
const chatPath = agent => '/api/agents/' + agent + '/chat';

async function startTurn(agent, options = {}) {
  const { kind = 'RUN', conversationId = randomUUID(), fixtureLabel, label, queueMode } = options;
  const marker = 'AUDIT_' + kind + '_' + randomUUID();
  const startAt = now();
  const timeout = AbortSignal.timeout(115000);
  const response = await fetch(address + chatPath(agent), {
    method: 'POST', signal: timeout, headers: { ...headers, Origin: address, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId, idempotencyKey: randomUUID(), thinking: 'off', queueMode,
      message: marker + ' ' + (fixtureLabel || 'Reply with one short acknowledgement. No tools.') })
  });
  const headersAt = now();
  let runKey, admittedAt, firstAt, completionAt, ok, error, assistantText, bytes = 0, textEvents = 0, toolAt = null;
  if (response.ok) {
    let pending = '';
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      bytes += Buffer.byteLength(item.value);
      pending += item.value;
      for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
        let event;
        try { event = JSON.parse(pending.slice(0, end)); } catch {}
        pending = pending.slice(end + 1);
        if (!event) continue;
        if (event.type === 'admitted') {
          admittedAt = now();
          runKey = event.runId;
          if (options.onAdmission) options.onAdmission({ runKey, conversationId, marker });
        }
        if (event.type === 'assistant' && event.text) { firstAt ??= now(); textEvents++; assistantText = event.text; }
        if (event.type === 'status' && /is using a tool|is using read/.test(event.message || '')) toolAt ??= now();
        if (event.type === 'done' || event.type === 'cancelled') {
          completionAt = now(); ok = event.ok === true; error = ok ? null : (event.type === 'cancelled' ? 'cancelled' : scrub(event.message ?? 'done without ok'));
        }
      }
    }
  } else {
    try { error = scrub((await response.json()).error ?? 'non-OK response'); } catch {}
  }
  const endAt = now();
  const record = {
    kind: 'turn', workload: label ?? phase, marker, agent, conversationId, runKey, http: response.status, startAt, headersAt, admittedAt,
    firstAt, completionAt, endAt, ok: ok === true, fixtureVerified: /Perf audit fixture response|The local fixture returned an audit fact/.test(assistantText || ''), localModelVerified: /AUDIT_LOCAL_OK/.test(assistantText || ''), error: error ?? null, bytes, textEvents, toolAt
  };
  if (mode === 'smoke') print('Observed ' + scrub(assistantText ?? error ?? 'no text') + ' / fixture requests ' + fixture?.stats.requestCount);
  write(record);
  providerReceipts.delete(marker);
  return record;
}

async function safeTurn(agent, options) {
  try { return await startTurn(agent, options); } catch (error) {
    write({ kind: 'turnError', workload: options?.label ?? phase, agent, error: scrub(error.message) });
    return { ok: false };
  }
}

async function httpRead(route, operation, count, report = () => ({})) {
  for (let index = 0; index < count; index++) {
    const startAt = now();
    const response = await fetch(address + route, { headers, signal: AbortSignal.timeout(20000) });
    const headAt = now();
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch {}
    write({ kind: 'http', operation, index, warmup: index < 2, status: response.status,
      ttfbMs: headAt - startAt, totalMs: now() - startAt, bytes: Buffer.byteLength(text), ...report(data) });
  }
}

async function runSustained(agents) {
  phase = 'warmup';
  const warmup = await Promise.all(agents.slice(0, 5).map(agent => safeTurn(agent)));
  assert(warmup.every(result => result.ok && result.fixtureVerified) && fixture.stats.completionCount > 0, 'Warm-up did not complete native turns; inspect the measured HTTP status');
  const streamController = new AbortController();
  let streamError;
  const stream = (async () => {
    const response = await fetch(address + '/api/stream?delta=1', { headers, signal: streamController.signal });
    if (!response.ok || !response.body) throw new Error('Delta stream returned HTTP ' + response.status);
    let remainder = '', totalBytes = 0;
    for await (const chunk of response.body) {
      totalBytes += chunk.length;
      remainder += Buffer.from(chunk).toString();
      let end;
      while ((end = remainder.indexOf('\n\n')) >= 0) {
        const frame = remainder.slice(0, end + 2);
        remainder = remainder.slice(end + 2);
        const event = frame.match(/^event: ([\w-]+)/)?.[1] || 'other';
        write({ kind: 'sse', event, bytes: Buffer.byteLength(frame), totalBytes });
      }
    }
    if (!streamController.signal.aborted) throw new Error('Delta stream ended during the benchmark');
  })().catch(error => { if (!streamController.signal.aborted) streamError = error.message; });
  phase = 'idle';
  const idleSeconds = mode === 'idle' ? 900 : 90;
  const idleStarted = now();
  print('Idle baseline: ' + idleSeconds + ' seconds, one open delta stream, no submitted turns');
  await delay(idleSeconds * 1000);
  write({ kind: 'idleWindow', elapsedMs: now() - idleStarted, requestedSeconds: idleSeconds, streamError: streamError ?? null });
  if (mode === 'idle' || process.env.AGENTOS_AUDIT_IDLE_ONLY === '1') {
    phase = 'after-idle-diagnostics';
    for (const method of ['diagnostics.lanes', 'system']) {
      try {
        const report = await nativeCall(method, {});
        write({ kind: 'nativeDiagnostics', method, rootKeys: Object.keys(report ?? {}), selected: method === 'diagnostics.lanes' ? report : { memory: report?.memory, workerPools: report?.workerPools, process: report?.process } });
      } catch (error) { write({ kind: 'nativeDiagnostics', method, error: scrub(error.message) }); }
    }
    streamController.abort();
    await stream;
    assert(!streamError, 'Idle delta stream failed: ' + streamError);
    return;
  }
  const conversationIds = agents.map(() => randomUUID());
  phase = mode;
  const started = now();
  const deadline = started + durationSeconds * 1000;
  const scheduledRounds = Math.ceil(durationSeconds / roundPeriodSeconds);
  let batch = 0;
  let failedTurns = 0;
  print(mode + ' window started for ' + durationSeconds + ' seconds; four workspaces, five concurrent turns per round');
  write({ kind: 'windowStart', started, requestedSeconds: durationSeconds, roundPeriodSeconds, activePerRound: 5 });
  try {
    while (!stopped && batch < scheduledRounds && now() < deadline) {
      const next = started + (batch + 1) * roundPeriodSeconds * 1000;
      const offset = (batch % 4) * 5;
      const indexes = Array.from({ length: 5 }, (_, index) => (offset + index) % agents.length);
      const turns = await Promise.all(indexes.map(index => safeTurn(agents[index], { conversationId: conversationIds[index] })));
      failedTurns += turns.filter(result => !result.ok || !result.fixtureVerified).length;
      write({ kind: 'batch', batch, attempts: turns.length, successful: turns.filter(result => result.ok).length });
      batch++;
      if (batch % 10 === 0) print('Sustained batches completed: ' + batch);
      const waiting = Math.min(next, deadline) - now();
      if (waiting > 0) await delay(Math.ceil(waiting));
    }
  } finally {
    write({ kind: 'windowEnd', elapsedMs: now() - started, batches: batch, failedTurns, interrupted: stopped, streamError: streamError ?? null });
    streamController.abort();
    await stream;
  }
  assert(!stopped && !streamError, 'The workload or delta stream ended unexpectedly');
  assert.equal(batch, scheduledRounds, 'Every scheduled round must complete');
  assert.equal(failedTurns, 0, 'Every scheduled turn must complete and have a verified fixture reply');
}

async function runShort(agents) {
  phase = 'warmup';
  await Promise.all(agents.slice(0, 5).map(agent => safeTurn(agent)));
  const workloads = [['one', [0]], ['five', [0, 1, 2, 3, 4]], ['ten-one-workspace', Array.from({ length: 10 }, (_, i) => i)],
    ['twenty', Array.from({ length: 20 }, (_, i) => i)], ['multiworkspace', [0, 10, 14, 17]]];
  if (concurrencyMax === 50) workloads.push(['fifty', Array.from({ length: 50 }, (_, i) => i)]);
  for (const [workload, indexes] of singleAgentOnly ? workloads.slice(0, 1) : workloads) {
    phase = workload;
    await delay(1200);
    for (let count = 0; count < rounds; count++) {
      const t0 = now();
      const results = await Promise.all(indexes.map(index => safeTurn(agents[index], { label: workload })));
      if (singleAgentOnly) assert(results.every(result => result.ok && result.fixtureVerified), 'Single-agent turn failed verification');
      write({ kind: 'batch', batch: count, elapsedMs: now() - t0, attempts: results.length, successful: results.filter(result => result.ok).length });
      print(workload + ' round ' + (count + 1) + ': ' + results.filter(result => result.ok).length + '/' + results.length);
      await delay(500);
    }
  }
  if (singleAgentOnly) return;
  phase = 'history-cache';
  await httpRead('/api/snapshot', 'snapshot-warm', 15);
  await httpRead('/api/snapshot?force=true', 'snapshot-force', 10);
  if (process.env.AGENTOS_AUDIT_CONCURRENCY_ONLY === '1') return;
  const conversationId = randomUUID();
  await httpRead(chatPath(agents[0]) + '?conversation=' + conversationId, 'history-empty', 12, data => ({ messages: data?.messages?.length ?? null }));
  for (let i = 0; i < 68; i++) await safeTurn(agents[0], { conversationId, label: 'history-seed' });
  let older;
  const thread = chatPath(agents[0]) + '?conversation=' + conversationId;
  const captureHistory = data => {
    older = data?.page?.before ?? data?.before;
    return { messages: data?.messages?.length ?? null, hasOlder: Boolean(older) };
  };
  await httpRead(thread, 'history-latest', 15, captureHistory);
  if (older) await httpRead(thread + '&before=' + encodeURIComponent(older), 'history-pagination', 15, captureHistory);
  else write({ kind: 'unsupported', operation: 'history-pagination', reason: 'Native history did not return an older cursor' });
  phase = 'tools';
  for (let i = 0; i < 15; i++) {
    await safeTurn(agents[0], { kind: 'READ', fixtureLabel: 'Read BENCHMARK-FACT.md with the native read tool. Report the result.', label: 'local-read' });
  }
  phase = 'native-provisioning';
  for (let index = 0; index < 10; index++) {
    const t0 = now();
    const agentName = 'Audit temp ' + (index + 1);
    try {
      const result = await nativeCall('agents.create', { name: agentName, workspace: path.join(spaces, 'workspace-1') }, 'mutation');
      write({ kind: 'nativeRpc', operation: 'agents.create', ok: Boolean(result.agentId ?? result.id), elapsedMs: now() - t0 });
    } catch (error) { write({ kind: 'nativeRpc', operation: 'agents.create', ok: false, elapsedMs: now() - t0, error: scrub(error.message) }); }
  }
  phase = 'cancel-recover';
  for (let i = 0; i < 5; i++) {
    let abort;
    const conversationId = randomUUID();
    const turn = safeTurn(agents[0], { kind: 'CANCEL', conversationId, onAdmission: ({ runKey }) => {
      abort = (async () => {
        await delay(600);
        const t0 = now();
        const response = await fetch(address + chatPath(agents[0]), {
          method: 'PATCH', headers: { ...headers, Origin: address, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
          body: JSON.stringify({ conversationId, runId: runKey })
        });
        const body = await response.json().catch(() => ({}));
        write({ kind: 'cancel', status: response.status, elapsedMs: now() - t0, confirmed: response.ok && (body.ok === true || body.aborted === true) });
      })().catch(error => write({ kind: 'cancel', error: scrub(error.message) }));
    } });
    await turn;
    await abort;
    await safeTurn(agents[0], { conversationId, label: 'recovery' });
  }
}

function profileFlags(service) {
  if (mode !== 'profile') return [];
  const directory = path.join(output, 'profiles');
  mkdirSync(directory, { recursive: true });
  return ['--cpu-prof', '--cpu-prof-dir', directory, '--cpu-prof-name', runId + '-' + service + '.cpuprofile'];
}

async function runProfile(ids) {
  phase = 'profile-warmup';
  await Promise.all(ids.slice(0, 5).map(agent => safeTurn(agent)));
  let childScanPending = false;
  const observedChildren = new Set();
  const census = setInterval(async () => {
    if (childScanPending) return;
    childScanPending = true;
    try {
      const children = await command('pgrep', ['-P', String(app.pid)], { timeout: 1000 });
      for (const child of children.stdout.trim().split(/\s+/)) {
        if (!child || observedChildren.has(child)) continue;
        observedChildren.add(child);
        try {
          const { stdout } = await command('ps', ['-p', child, '-o', 'args='], { timeout: 1000 });
          const commands = stdout.trim().split(/\s+/);
          const tags = commands.filter(part => /^(gateway|health|config|models|update|doctor|channels|status|list|--version|call|json|--json)$/.test(part));
          write({ kind: 'observedChild', pid: Number(child), parentPid: app.pid, exec: path.basename(commands[0]), tags });
        } catch {}
      }
    } catch {} finally { childScanPending = false; }
  }, 500);
  try {
    for (const [index, count] of [0, 1, 3, 0].entries()) {
      phase = index === 3 ? 'profile-idle-0-after-sse' : 'profile-idle-' + count + '-sse';
      const controller = new AbortController();
      const captures = Array.from({ length: count }, (_, index) => (async () => {
        const response = await fetch(address + '/api/stream?delta=1', { headers, signal: controller.signal });
        if (!response.ok) throw Error('SSE ' + response.status);
        let buffer = '';
        for await (const chunk of response.body) {
          buffer += Buffer.from(chunk).toString();
          for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
            const frame = buffer.slice(0, end + 2);
            buffer = buffer.slice(end + 2);
            write({ kind: 'sse', event: frame.match(/^event: ([\w-]+)/)?.[1], connection: index,
              bytes: Buffer.byteLength(frame) });
          }
        }
      })().catch(error => {
        if (!controller.signal.aborted) write({ kind: 'streamError', connection: index, error: scrub(error.message) });
      }));
      const began = now();
      write({ kind: 'windowStart', requestedSeconds: 65, openSseClients: count });
      await delay(65000);
      controller.abort();
      await Promise.all(captures);
      write({ kind: 'windowEnd', elapsedMs: now() - began, openSseClients: count });
    }
    phase = 'profile-forced-snapshot';
    await httpRead('/api/snapshot?force=true', 'snapshot-force-profile', 25);
  } finally {
    clearInterval(census);
  }
}

async function runStartup({ webPort, gwPort, gwArgs }) {
  const fs = require('node:fs');
  const cli = path.join(repo, 'packages/agentos/bin/agentos.js');
  const bundle = path.join(repo, 'packages/agentos/bundle/server.js');
  assert(fs.existsSync(bundle), 'Run packages/agentos/scripts/prepare-bundle.mjs in the isolated checkout before the startup lane');
  const shimDir = path.join(scratch, 'bin');
  mkdirSync(shimDir);
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  fs.writeFileSync(path.join(shimDir, 'openclaw'), '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(openclaw) + ' "$@"\n', { mode: 0o700 });
  const { chromium } = require(path.join(repo, 'node_modules/@playwright/test'));
  const client = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 6; i++) {
      const installRoot = path.join(scratch, 'cli-install-' + i);
      const sidecarRoot = path.join(scratch, 'cli-sidecar-' + i);
      mkdirSync(installRoot);
      writeFileSync(path.join(installRoot, 'api-token'), apiToken + '\n', { mode: 0o600 });
      const cliEnv = { ...env, AGENTOS_INSTALL_ROOT: installRoot, PATH: shimDir + path.delimiter + env.PATH,
        AGENTOS_MISSION_CONTROL_ROOT: sidecarRoot };
      for (const stateLabel of ['process-cold', 'state-reused']) {
        phase = 'cli-' + stateLabel;
        const runner = spawnService([cli, 'start', '--plain', '--no-open', '--host', '127.0.0.1', '--port', String(webPort)],
          'cli', repo, cliEnv);
        const ready = await waitReady(address + '/api/auth/status', runner);
        for (let probe = 0; runner.cliReadyAt() === undefined && probe < 50; probe++) await delay(40);
        write({ kind: 'startup', service: 'cli', trial: i, stateLabel,
          readyMs: runner.cliReadyAt() === undefined ? null : runner.cliReadyAt() - runner.started,
          httpReadyMs: ready - runner.started });
        const context = await client.newContext({ extraHTTPHeaders: headers, viewport: { width: 1440, height: 900 } });
        try {
          const page = await context.newPage();
          const webStarted = now();
          const response = await page.goto(address + '/mission-control', { timeout: 30000, waitUntil: 'domcontentloaded' });
          await page.locator('.react-flow__node-agent button[aria-label^="Message"]:not([disabled])').first().waitFor({ timeout: 25000 });
          write({ kind: 'startup', service: 'cli-usable-web', trial: i, stateLabel, readyMs: now() - runner.started,
            navigationMs: now() - webStarted, http: response.status() });
        } catch (error) {
          write({ kind: 'browserError', operation: 'cli-usable-web', trial: i, stateLabel, failure: scrub(error.message) });
        } finally { await context.close(); }
        const stopAt = now();
        let result;
        try {
          result = await command(process.execPath, [cli, 'stop', '--port', String(webPort)], { cwd: repo, env: cliEnv, timeout: 16000 });
        } catch (error) { write({ kind: 'startupError', service: 'cli-stop', trial: i, stateLabel, reason: scrub(error.message) }); }
        await stop(runner);
        let listening = false;
        try { listening = (await fetch(address + '/api/auth/status', { signal: AbortSignal.timeout(400) })).ok; } catch {}
        write({ kind: 'startup', service: 'cli-stop', trial: i, stateLabel, readyMs: now() - stopAt,
          success: Boolean(result) && !listening, launcherExit: runner.exitCode, listening });
      }
    }
  } finally { await client.close(); }
  for (let i = 0; i < 6; i++) {
    phase = 'gateway-restart';
    native.close('fixture gateway restart');
    await stop(gateway);
    gateway = spawnService(gwArgs, 'openclaw', scratch, env, countRpc);
    const ready = await waitReady(gwAddress + '/healthz', gateway);
    native = createOfficialBackedOpenClawGatewayClient({ url: 'ws://127.0.0.1:' + gwPort, token, role: 'operator',
      scopes: ['operator.admin', 'operator.read', 'operator.write'], stateDir: state, ensureDeviceIdentity: true,
      includeDeviceIdentityWithExplicitAuth: true, sharedStateMode: 'read-only', clientName: 'gateway-client', clientVersion: versions.version });
    await nativeCall('health', {});
    write({ kind: 'startup', service: 'gateway-restart', trial: i, readyMs: ready - gateway.started,
      authenticatedRpcMs: now() - gateway.started, stateLabel: 'state-reused' });
  }
}

async function runMatrix(ids) {
  const { exerciseMatrix } = require('./matrix.cjs');
  await exerciseMatrix({ scenario: matrixScenario, ids, headers, address, repo, output, state,
    nativeCall, write, delay, now, print, gatewayPid: gateway.pid, appPid: app?.pid, watchResources,
    setPhase(value) { phase = value; }, setBrowser(value) { browserServer = value; },
    stopped() { return stopped; } });
}

async function run() {
  const [gwPort, webPort] = await Promise.all([port(), port()]);
  address = 'http://127.0.0.1:' + webPort;
  gwAddress = 'http://127.0.0.1:' + gwPort;
  const provider = await instrumentedProvider();
  for (const dir of [home, state, spaces]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const minimal = ['ollama', 'smoke', 'startup', 'owner'].includes(mode);
  const agentCount = minimal ? 1 : concurrencyMax;
  const ids = Array.from({ length: agentCount }, (_, i) => i ? 'employee-' + (i + 1) : 'main');
  const workspaceNumber = i => mode === 'short' ? (i < 10 ? 1 : i < 14 ? 2 : i < 17 ? 3 : 4) : 1 + Math.floor(i / 5);
  const workspaces = Array.from({ length: minimal ? 1 : 4 }, (_, index) => path.join(spaces, 'workspace-' + (index + 1)));
  for (const workspace of workspaces) {
    mkdirSync(workspace);
    writeFileSync(path.join(workspace, 'BENCHMARK-FACT.md'), 'Synthetic, local audit fact. No external system.\n');
  }
  const providerName = mode === 'ollama' ? 'ollama' : 'agentos-audit';
  writeFileSync(config, JSON.stringify({
    gateway: { mode: 'local', bind: 'loopback', auth: { mode: 'token', token }, ...(resourceProfile ? { resources: { profile: resourceProfile, memoryBudgetMiB } } : {}) },
    cron: { enabled: false },
    ...(['short', 'owner'].includes(mode) ? { tools: { alsoAllow: ['group:mcp'] } } : {}),
    agents: { ownership: 'explicit', defaults: { workspace: workspaces[0], model: { primary: providerName + '/' + provider.model }, maxConcurrent: concurrencyMax },
      entries: Object.fromEntries(ids.map((id, i) => [id, { name: 'Benchmark agent ' + (i + 1), workspace: workspaces[workspaceNumber(i) - 1], ...(mode === 'short' && i === 0 ? { subagents: { allowAgents: ['employee-2'] } } : {}) }])) },
    models: { mode: 'merge', providers: { [providerName]: { baseUrl: provider.baseUrl, apiKey: mode === 'ollama' ? 'ollama-local' : 'fixture-only', api: mode === 'ollama' ? 'ollama' : 'openai-completions',
      timeoutSeconds: 90, models: [{ id: provider.model, name: provider.model, reasoning: false, input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: mode === 'ollama' ? Number(process.env.AGENTOS_AUDIT_OLLAMA_CONTEXT || 32768) : 32768, maxTokens: mode === 'ollama' ? 512 : 256, ...(mode === 'ollama' ? { params: { keep_alive: 0, num_ctx: Number(process.env.AGENTOS_AUDIT_OLLAMA_CONTEXT || 32768) } } : {}) }] } } }
  }), { mode: 0o600 });
  openclaw = path.join(packageRoot, 'openclaw.mjs');
  env = createDisposableOpenClawEnvironment({ homeDir: home, overrides: {
    TMPDIR: scratch, OPENCLAW_CONFIG_PATH: config, OPENCLAW_STATE_DIR: state, OPENCLAW_GATEWAY_TOKEN: token,
    OPENCLAW_GATEWAY_PORT: String(gwPort), OPENCLAW_SKIP_CHANNELS: '1', OPENCLAW_SKIP_CRON: '1',
    OPENCLAW_BIN: openclaw, AGENTOS_OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:' + gwPort,
    AGENTOS_OPENCLAW_GATEWAY_TOKEN: token, AGENTOS_RUNTIME_DIR: path.join(scratch, 'agentos'),
    AGENTOS_MISSION_CONTROL_ROOT: path.join(scratch, 'mission-control'), AGENTOS_API_TOKEN: apiToken,
    NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production', AGENTOS_AUDIT_TELEMETRY: eventFile,
    AGENTOS_AUDIT_ACTIVE_RESOURCES: mode === 'profile' ? '1' : undefined,
    NODE_OPTIONS: '--require ' + JSON.stringify(path.join(__dirname, 'telemetry.cjs'))
  } });
  write({ kind: 'metadata', mode, startedUtc: new Date().toISOString(), git: git('rev-parse', 'HEAD'), buildId, node: process.version,
    runtime: os.release(), platform: os.platform(), hardware: os.cpus()[0].model, logicalCpu: os.cpus().length, ramBytes: os.totalmem(),
    openclaw: versions.version, ollamaContext: mode === 'ollama' ? Number(process.env.AGENTOS_AUDIT_OLLAMA_CONTEXT || 32768) : null, scenario: matrixScenario ?? null, resourceProfile: resourceProfile ?? 'native default', memoryBudgetMiB: memoryBudgetMiB ?? null, gatewaySemiSpaceMiB: semiSpaceMiB ?? null, sourcePatchSha256: process.env.AGENTOS_AUDIT_SOURCE_PATCH_SHA256 ?? null, next: require(path.join(repo, 'node_modules/next/package.json')).version,
    model: provider.model, provider: mode === 'ollama' ? 'local-ollama' : 'loopback-deterministic',
    warmup: ['sustained', 'soak', 'idle', 'short'].includes(mode) ? '5 parallel synthetic turns' : 'See phase labels', processSamplingMs: mode === "matrix" ? 1000 : 5000,
    eventLoopResolutionMs: 10, resourceScope: 'service process trees, excluding benchmark harness/provider proxy', agentCount, workspaceCount: workspaces.length });
  monitor = setInterval(watchResources, mode === "matrix" ? 1000 : 5000);
  const gwArgs = [...profileFlags('gateway'), openclaw, 'gateway', 'run', '--port', String(gwPort), '--bind', 'loopback', '--allow-unconfigured', '--auth', 'token', '--token', token, '--verbose', '--ws-log', 'compact'];
  gateway = spawnService(gwArgs, 'openclaw', workspaces[0], env, countRpc);
  const gwReadyAt = await waitReady(gwAddress + '/healthz', gateway);
  native = createOfficialBackedOpenClawGatewayClient({
    url: 'ws://127.0.0.1:' + gwPort, token, role: 'operator', scopes: ['operator.admin', 'operator.read', 'operator.write', 'operator.approvals', 'operator.questions'],
    stateDir: state, ensureDeviceIdentity: true, includeDeviceIdentityWithExplicitAuth: true, sharedStateMode: 'read-only', clientName: 'gateway-client',
    clientVersion: versions.version
  });
  await nativeCall('health', {});
  write({ kind: 'startup', service: 'gateway', readyMs: gwReadyAt - gateway.started, authenticatedRpcMs: now() - gateway.started });
  if (mode === 'startup') { await runStartup({ webPort, gwPort, gwArgs, gateway }); return; }
  if (mode === 'matrix' && matrixScenario === 'standalone') { await runMatrix(ids); return; }
  const appEntry = path.join(repo, 'node_modules/next/dist/bin/next');
  const appArgs = [...profileFlags('agentos'), appEntry, 'start', '--hostname', '127.0.0.1', '--port', String(webPort)];
  app = spawnService(appArgs, 'agentos', repo, env);
  const webReadyAt = await waitReady(address + '/api/auth/status', app);
  write({ kind: 'startup', service: 'web-http', readyMs: webReadyAt - app.started, nextReadyLogMs: app.readyAt ? app.readyAt - app.started : null });
  watchResources();
  print('Isolated gateway and production web server ready');
  if (mode === 'matrix') await runMatrix(ids);
  if (['sustained', 'soak', 'idle'].includes(mode)) await runSustained(ids);
  if (mode === 'profile') await runProfile(ids);
  if (mode === 'short') {
    await runShort(ids);
    if (singleAgentOnly || process.env.AGENTOS_AUDIT_CONCURRENCY_ONLY === '1') return;
    const { runControls } = require('./controls.cjs');
    await runControls({ repo, packageRoot, address, headers, state, scratch, model: 'agentos-audit/' + provider.model,
      setPhase: value => { phase = value; }, write, nativeCall, safeTurn, httpRead, delay });
  }
  if (mode === 'owner') {
    const { runOwnerControls } = require('./controls.cjs');
    await runOwnerControls({ repo, packageRoot, address, headers, state, scratch,
      setPhase: value => { phase = value; }, write, nativeCall, safeTurn, httpRead, delay });
  }
  if (mode === 'smoke') { const checked = await safeTurn(ids[0]); assert(checked.fixtureVerified && fixture.stats.completionCount > 0, 'Fixture proof missing'); }
  if (mode === 'ui') {
    const { runBrowser, runMobileConnectorProof } = require('./ui.cjs');
    const options = { repo, address, headers, output, write, setPhase: value => { phase = value; }, ids, delay, startTurn: safeTurn };
    if (process.env.AGENTOS_AUDIT_MOBILE_CONNECTOR_PROOF === '1') await runMobileConnectorProof(options);
    else await runBrowser(options);
  }
  if (mode === 'ollama') {
    phase = 'real-agentos-chat';
    const result = await safeTurn(ids[0], { fixtureLabel: 'Return exactly AUDIT_LOCAL_OK. Use no tool. Be concise.' });
    const history = result.conversationId ? await fetch(address + chatPath(ids[0]) + '?conversation=' + result.conversationId,
      { headers, signal: AbortSignal.timeout(12000) }) : null;
    const stored = history?.ok ? await history.json() : null;
    const persistedAnswer = stored?.messages?.some(entry => (entry.role === 'assistant' || entry.role === 'agent') && JSON.stringify(entry).includes('AUDIT_LOCAL_OK')) === true;
    const chatVerified = Boolean(result.ok && result.localModelVerified && persistedAnswer);
    write({ kind: 'realChatResult', terminal: result.ok, matchedAssistant: result.localModelVerified,
      persistedAnswer, chatVerified });
    assert(chatVerified, 'Real Ollama chat did not verify terminal and persisted answer');

    phase = 'real-agentos-mission';
    const marker = 'AUDIT_RUN_' + randomUUID();
    const started = now();
    const requestId = 'real-mission-' + randomUUID();
    const request = await fetch(address + '/api/mission', { method: 'POST',
      headers: { ...headers, Origin: address, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000), body: JSON.stringify({
        agentId: ids[0], mission: marker + ' Reply exactly AUDIT_LOCAL_MISSION_OK. Use no tools.', requestId, thinking: 'off'
      }) });
    assert(request.ok, 'Real mission submission returned HTTP ' + request.status);
    const receipt = await request.json();
    let completed;
    for (let attempt = 0; attempt < 112; attempt++) {
      const query = await fetch(address + '/api/mission?requestId=' + requestId, { headers, signal: AbortSignal.timeout(5000) });
      if (query.ok) {
        const details = await query.json();
        if (['completed', 'failed', 'cancelled', 'stalled'].includes(details.status)) {
          completed = details;
          break;
        }
      }
      await delay(1000);
    }
    const sessionKey = completed?.meta?.sessionKey ?? completed?.sessionKey ?? receipt.meta?.sessionKey ?? receipt.sessionKey;
    const missionHistory = sessionKey ? await nativeCall('chat.history', { sessionKey, limit: 12 }).catch(() => null) : null;
    const hasAssistantAnswer = Boolean(missionHistory?.messages?.some(entry => entry.role === 'assistant' &&
      JSON.stringify(entry.content).includes('AUDIT_LOCAL_MISSION_OK')));
    write({ kind: 'realMissionResult', status: completed?.status ?? null, sessionKeyRecorded: Boolean(sessionKey),
      hasAssistantAnswer, durationMs: now() - started, marker });
    assert(completed?.status === 'completed' && hasAssistantAnswer, 'Real Ollama mission outcome could not be verified');
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  stopped = true;
  void Promise.all([...children].map(stop));
});

run().catch(error => {
  write({ kind: 'error', error: scrub(error.stack ?? error.message) });
  process.stderr.write(scrub(error.message) + '\n');
  process.exitCode = 1;
}).finally(async () => {
  clearInterval(monitor);
  stopped = true;
  await browserServer?.close().catch(() => {});
  native?.close('performance audit finished');
  await Promise.all([...children].map(stop));
  if (proxy) { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
  await fixture?.close();
  write({ kind: 'cleanup', exited: [...children].every(child => child.exitCode !== null || child.signalCode !== null) });
  rmSync(scratch, { recursive: true, force: true });
  print('Disposable services stopped and isolated state cleaned');
});
