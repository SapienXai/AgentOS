'use strict';
const { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

const now = () => performance.timeOrigin + performance.now();
async function runControls({ repo, packageRoot, address, headers, state, scratch, model, setPhase, write, nativeCall, safeTurn, httpRead, delay }) {
  const api = createApi(address, headers);

  const snap = await api('/api/snapshot?force=true', 'GET');
  const workspace = snap.body.workspaces?.find(item => item.agentIds.includes('main'));
  if (!workspace || !path.resolve(workspace.path).startsWith(scratch + path.sep)) {
    write({ kind: 'unsupported', operation: 'controls', reason: 'The isolated API did not project a workspace for the fixture peer' });
    return;
  }

  await measureKnowledge({ workspace, setPhase, api, httpRead, write });

  setPhase('employee-creation');
  for (let i = 0; i < 7; i++) {
    const id = 'audit-made-' + (i + 1);
    const result = await api('/api/agents', 'POST', { id, workspaceId: workspace.id, name: 'Audit temporary employee ' + (i + 1),
      modelId: model });
    write({ kind: 'control', operation: 'employee-create-http', status: result.status, elapsedMs: result.elapsedMs,
      ok: result.ok && result.body.agentId === id && result.body.outcome === 'ready',
      outcome: result.body.outcome, error: typeof result.body.error === 'string' ? result.body.error.slice(0, 270) : result.body.error?.code });
  }

  await measureManager({ scratch, setPhase, api, httpRead, safeTurn, nativeCall, write });

  setPhase('mission-dispatch');
  for (let i = 0; i < 10; i++) {
    const marker = 'AUDIT_RUN_' + randomUUID();
    const startedAt = now();
    const result = await api('/api/mission', 'POST', { mission: marker + ' Return one fixture acknowledgement and call no tools.',
      requestId: marker, workspaceId: workspace.id, agentId: 'main', thinking: 'off' });
    const endAdmissionAt = now();
    let terminal;
    if (result.ok) {
      for (let attempt = 0; attempt < 48; attempt++) {
        const receipt = await api('/api/mission?requestId=' + marker, 'GET');
        if (receipt.ok && ['completed', 'failed', 'cancelled', 'stalled'].includes(receipt.body.status)) {
          terminal = receipt.body;
          break;
        }
        await delay(250);
      }
    }
    write({ kind: 'mission', operation: 'create-and-observe', marker, status: result.status, admissionMs: endAdmissionAt - startedAt,
      completionObservedMs: terminal ? now() - startedAt : null, state: terminal?.status, ok: result.ok && terminal?.status === 'completed',
      admitted: Boolean(result.body.dispatchId || result.body.id), sampleIntervalMs: 250 });
  }

  setPhase('direct-native-comparison');
  for (let i = 0; i < 15; i++) {
    const marker = 'AUDIT_RUN_' + randomUUID();
    const key = 'agent:main:performance-native-' + randomUUID();
    const startedAt = now();
    try {
      const sent = await nativeCall('chat.send', { sessionKey: key, message: marker + ' Return one synthetic acknowledgement without tools.',
        thinking: 'off', idempotencyKey: randomUUID() }, 'mutation');
      const admittedAt = now();
      let firstAt;
      for (let attempt = 0; attempt < 48; attempt++) {
        const history = await nativeCall('chat.history', { sessionKey: key, limit: 8 });
        if (history.messages?.some(item => item.role === 'assistant' && JSON.stringify(item.content).includes('Perf audit fixture response.'))) {
          firstAt = now();
          break;
        }
        await delay(125);
      }
      write({ kind: 'directNative', operation: 'chat-send-and-history', marker, startedAt, admittedAt, firstAt,
        ok: Boolean(sent.runId && firstAt), pollingMs: 125 });
    } catch (error) {
      write({ kind: 'directNative', operation: 'chat-send-and-history', marker, startedAt, ok: false, error: error.message.slice(0, 200) });
    }
  }

  setPhase('busy-session-queue');
  for (let i = 0; i < 5; i++) {
    const conversationId = randomUUID();
    let confirm;
    const waitForAdmission = new Promise(resolve => { confirm = resolve; });
    const first = safeTurn('main', { kind: 'CANCEL', conversationId, label: 'held-open-turn', onAdmission: confirm });
    await Promise.race([first, waitForAdmission]);
    await delay(750);
    const queued = safeTurn('main', { conversationId, label: 'queued-followup', queueMode: 'followup' });
    await Promise.all([first, queued]);
  }

  setPhase('native-agent-delegation');
  for (let i = 0; i < 5; i++) {
    const conversationId = randomUUID();
    const parentStartAt = now();
    const parent = await safeTurn('main', { kind: 'DELEGATE', conversationId, label: 'delegation-parent' });
    let child;
    for (let attempt = 0; attempt < 30; attempt++) {
      const sessions = await nativeCall('sessions.list', { limit: 60 });
      child = sessions.sessions?.find(session => session.key?.startsWith('agent:employee-2:subagent:') &&
        session.spawnedBy?.endsWith(conversationId));
      if (child?.status === 'done' || (child && child.updatedAt && !['running', 'queued'].includes(child.status))) break;
      await delay(250);
    }
    const proof = child ? await nativeCall('chat.history', { sessionKey: child.key, limit: 12 }).catch(() => null) : null;
    const notes = proof?.messages?.some(message => message.role === 'assistant' && JSON.stringify(message.content).includes('Controlled audit child completed.'));
    write({ kind: 'delegation', ok: Boolean(notes), parentMarker: parent.marker,
      childProviderMarker: parent.marker?.replace('AUDIT_DELEGATE_', 'AUDIT_CHILD_'), parentStartAt,
      childResultObservedMs: child ? now() - parentStartAt : null, exactChildParent: Boolean(child), childStatus: child?.status ?? null });
  }

  setPhase('mcp-connector-cycle');
  await measureMcp({ repo, packageRoot, address, scratch, api, nativeCall, safeTurn, write, delay });

  setPhase('sqlite-read-probe');
  probeDatabases(state, write);
}

function createApi(address, headers) {
  return async function api(route, method, data) {
    const t = now();
    const response = await fetch(address + route, { method, headers: { ...headers, Origin: address, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000), ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const body = await response.json().catch(() => ({}));
    return { body, status: response.status, elapsedMs: now() - t, ok: response.ok, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
}

async function measureKnowledge({ workspace, setPhase, api, httpRead, write }) {
  setPhase('workspace-knowledge');
  const docs = path.join(workspace.path, 'docs');
  mkdirSync(docs, { recursive: true });
  writeFileSync(path.join(docs, 'brief.md'), '# Isolated audit brief\n' + 'Synthetic knowledge item.\n'.repeat(140));
  const files = '/api/workspaces/' + encodeURIComponent(workspace.id) + '/files';
  await httpRead(files + '?path=docs%2Fbrief.md', 'knowledge-file', 18, data => ({ matches: Boolean(data?.content?.includes('Isolated audit brief')) }));
  await httpRead(files, 'knowledge-list', 12, data => ({ count: data?.files?.length ?? null }));
  for (let i = 0; i < 10; i++) {
    const result = await api(files, 'PATCH', { path: 'docs/brief.md', content: '# Isolated audit brief\n\nSynthetic edit ' + i + '\n' });
    write({ kind: 'control', operation: 'knowledge-write', status: result.status, elapsedMs: result.elapsedMs,
      ok: result.ok && result.body?.content?.includes('Synthetic edit ' + i) });
  }

}

async function measureManager({ scratch, setPhase, api, httpRead, safeTurn, nativeCall, write }) {
  setPhase('workspace-manager');
  const managerWorkspaceName = 'Isolated Audit Manager';
  const managerSetup = await api('/api/workspaces', 'POST', { experience: 'manager-first', name: managerWorkspaceName,
    brief: 'Synthetic benchmark workspace. Use only local fixture data. No website, external accounts or callbacks.',
    requestId: randomUUID() });
  const reported = managerSetup.body.primaryAgentId;
  const workspacePath = managerSetup.body.workspacePath;
  const knownIdentity = typeof reported === 'string' && reported.endsWith('-workspace-manager') &&
    typeof workspacePath === 'string' && path.resolve(workspacePath).startsWith(scratch + path.sep);
  const inventory = knownIdentity ? await nativeCall('agents.list', {}).catch(() => ({})) : {};
  const managerId = inventory?.agents?.some(agent => agent.id === reported) ? reported : undefined;
  write({ kind: 'control', operation: 'manager-workspace-create', status: managerSetup.status, elapsedMs: managerSetup.elapsedMs,
    ok: managerSetup.ok && managerSetup.body.outcome === 'ready' && Boolean(managerId),
    outcome: managerSetup.body.outcome, returnedManagerId: Boolean(reported), nativeIdentityConfirmed: Boolean(managerId),
    error: typeof managerSetup.body.error === 'string' ? managerSetup.body.error.slice(0, 200) : managerSetup.body.error?.code });
  if (managerId) {
    for (let i = 0; i < 8; i++) await safeTurn(managerId, { label: 'manager-chat' });
    await httpRead('/api/agents/' + managerId + '/approvals', 'manager-approvals-empty', 12);
  }

}

async function runOwnerControls(options) {
  const { address, headers, scratch, setPhase, write } = options;
  const api = createApi(address, headers);
  setPhase('disposable-owner-authentication');
  const profile = await api('/api/auth/protection', 'POST', { action: 'enable', username: 'performance-audit-owner', password: randomUUID() });
  if (!profile.ok || !profile.cookie) {
    write({ kind: 'unsupported', operation: 'disposable-owner-login', reason: 'Isolated owner setup returned HTTP ' + profile.status });
    return;
  }
  headers.Cookie = profile.cookie;
  const snapshot = await api('/api/snapshot?force=true', 'GET');
  const workspace = snapshot.body.workspaces?.find(item => item.agentIds.includes('main'));
  if (!workspace || !path.resolve(workspace.path).startsWith(scratch + path.sep)) {
    write({ kind: 'unsupported', operation: 'disposable-owner-snapshot', reason: 'No proven isolated workspace' });
    return;
  }
  await measureKnowledge({ ...options, workspace, api });
  await measureManager({ ...options, api });
  setPhase('mcp-connector-cycle');
  await measureMcp({ ...options, api, cycles: 3 });
}

async function measureMcp({ repo, packageRoot, scratch, api, nativeCall, safeTurn, write, delay, cycles = 7 }) {
  const { startHttpMcpFixture } = require(path.join(repo, 'scripts/lib/workforce-mcp-fixture.cjs'));
  const receipt = path.join(scratch, 'mcp-proof.jsonl');
  let connector;
  try {
    connector = await startHttpMcpFixture(packageRoot, receipt);
  } catch {
    write({ kind: 'unsupported', operation: 'mcp-connector-cycle', reason: 'The pinned OpenClaw package did not expose its MCP SDK to the fixture' });
    return;
  }
  try {
    for (let i = 0; i < cycles; i++) {
      const name = 'proof_http';
      const start = now();
      const add = await api('/api/integrations/mcp', 'POST', { action: 'create', name, endpoint: connector.url,
        transport: 'streamable-http', oauth: false, enabled: true });
      const nativeConfig = await nativeCall('config.get', {}).catch(() => ({}));
      const registered = Boolean(nativeConfig.config?.mcp?.servers?.[name]);
      write({ kind: 'control', operation: 'mcp-attach', status: add.status, elapsedMs: add.elapsedMs, verifiedMs: now() - start, ok: registered && add.ok,
        error: typeof add.body.error === 'string' ? add.body.error.slice(0, 180) : undefined });
      if (registered) {
        const startDiscovery = now();
        const inventory = await nativeCall('tools.catalog', { agentId: 'main', includePlugins: true }).catch(() => ({}));
        const toolCount = (inventory.groups || []).flatMap(g => g.tools || []).length;
        write({ kind: 'control', operation: 'mcp-native-catalog-refresh', elapsedMs: now() - startDiscovery, ok: toolCount > 0, toolCount });
        if (i === 0) {
          const requestId = randomUUID();
          const result = await safeTurn('main', { kind: 'MCP', fixtureLabel: 'WORKFORCE_MCP_PROOF http ' + requestId,
            label: 'mcp-read-only-tool' });
          let receiptFound = false;
          try { receiptFound = readFileSync(receipt, 'utf8').includes(requestId); } catch {}
          write({ kind: 'control', operation: 'mcp-fixture-tool-call', elapsedMs: result.endAt - result.startAt, ok: receiptFound });
        }
      }
      const removeStart = now();
      const remove = await api('/api/integrations/mcp', 'POST', { action: 'remove', name });
      let after = await nativeCall('config.get', {}).catch(() => ({}));
      for (let poll = 0; remove.ok && (!after.config || after.config.mcp?.servers?.[name]) && poll < 8; poll++) {
        await delay(250);
        after = await nativeCall('config.get', {}).catch(() => ({}));
      }
      write({ kind: 'control', operation: 'mcp-detach', status: remove.status, elapsedMs: remove.elapsedMs,
        verifiedMs: now() - removeStart, ok: remove.ok && Boolean(after.config) && !after.config.mcp?.servers?.[name] });
      await delay(500);
    }
  } finally { await connector.close(); }
}

function probeDatabases(state, write) {
  const { DatabaseSync } = require('node:sqlite');
  const databases = readdirSync(state, { recursive: true }).filter(name => /\.sqlite(?:3)?$/.test(name)).slice(0, 5);
  if (!databases.length) {
    write({ kind: 'unsupported', operation: 'sqlite-direct-query', reason: 'No SQLite state file found in the isolated root' });
    return;
  }
  for (const file of databases) {
    const full = path.join(state, file);
    let db;
    try {
      db = new DatabaseSync(full, { readOnly: true });
      const objects = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
      const tables = objects.filter(({ name }) => /session|task|message|execution/i.test(name)).slice(0, 4);
      for (const { name } of tables) {
        const quoted = '"' + name.replaceAll('"', '""') + '"';
        const statement = db.prepare('SELECT count(*) AS rows FROM ' + quoted);
        for (let sample = 0; sample < 30; sample++) {
          const startAt = now();
          const result = statement.get();
          write({ kind: 'sqlite', file: path.basename(file), fileBytes: statSync(full).size, table: name, operation: 'prepared-count',
            sample, warmup: sample < 2, elapsedMs: now() - startAt, rows: result.rows });
        }
      }
    } catch (error) {
      write({ kind: 'unsupported', operation: 'sqlite-direct-query', file: path.basename(file), reason: error.message.slice(0, 150) });
    } finally { db?.close(); }
  }
}

module.exports = { runControls, runOwnerControls };
