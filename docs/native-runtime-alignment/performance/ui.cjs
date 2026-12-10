'use strict';
const path = require('node:path');

const round = n => Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
const appPath = route => new URL(route).pathname;
const nodeSelector = '.react-flow__node-agent';

async function runBrowser({ repo, address, headers, output, write, setPhase, ids, delay, startTurn }) {
  const { chromium, webkit, devices } = require(path.join(repo, 'node_modules/@playwright/test'));
  const contextOptions = { extraHTTPHeaders: headers };
  const get = async route => {
    const reply = await fetch(address + route, { headers, signal: AbortSignal.timeout(25000) });
    if (!reply.ok) throw Error('HTTP ' + reply.status + ' for ' + route.split('?')[0]);
    return reply.json();
  };
  setPhase('ui-warmup');
  const snapshot = await get('/api/snapshot?force=true');
  const activeProjects = snapshot.workspaces.filter(item => item.agentIds.some(id => ids.includes(id)));
  if (!activeProjects.some(w => w.agentIds.includes('main'))) throw Error('Roster missing after forced snapshot; projected workspaces ' + snapshot.workspaces.length + ', fixture agents ' + snapshot.agents.filter(agent => ids.includes(agent.id)).length);
  const base = '/mission-control';
  const firstProject = activeProjects.find(w => w.agentIds.includes('main'));
  const filtered = new URLSearchParams({ workspaceId: firstProject.id });
  const firstProjectUrl = address + base + '?' + filtered.toString();
  const agentId = firstProject.agentIds.filter(id => ids.includes(id)).at(-1);
  const interactionsOnly = process.env.AGENTOS_AUDIT_INTERACTIONS_ONLY === '1';
  const profileSpecs = [
    { label: 'desktop-chromium', engine: chromium, context: { viewport: { width: 1440, height: 900 } }, n: 10 },
    { label: 'mobile-chromium', engine: chromium, context: { ...devices['Pixel 7'] }, n: 10 },
    { label: 'mobile-webkit', engine: webkit, context: { ...devices['iPhone 13'] }, n: 6 }
  ];
  for (const spec of profileSpecs) {
    setPhase(spec.label);
    const browser = await spec.engine.launch({ headless: true });
    let interactionContext;
    try {
      write({ kind: 'browserEnvironment', profile: spec.label, browser: browser.version(),
        emulated: spec.label.startsWith('mobile'), viewport: spec.context.viewport, deviceScaleFactor: spec.context.deviceScaleFactor ?? 1,
        logicalEmployees: ids.length, workspaceCount: activeProjects.length });
      for (let i = 0; !interactionsOnly && i <= spec.n; i++) {
        const context = await browser.newContext({ ...contextOptions, ...spec.context });
        try {
          const page = await newPage(context);
          await load(page, address + base, i, spec, write, 'fresh-storage-roster');
          if (i > 0 && i <= 5) await load(page, address + base, i, spec, write, 'warm-document-roster');
        } catch (error) {
          write({ kind: 'browserError', profile: spec.label, operation: 'load', index: i, failure: error.message.split('\n')[0] });
        } finally { await context.close(); }
      }
      interactionContext = await browser.newContext({ ...contextOptions, ...spec.context });
      const page = await newPage(interactionContext);
      if (interactionsOnly) await stablePage(page, firstProjectUrl);
      else await load(page, firstProjectUrl, 0, spec, write, 'filtered-roster');
      const agent = page.locator(`${nodeSelector}[data-id="${agentId}"]`);
      const message = agent.locator('button[title^="Message"], button[title$="unread message"],button[title$="unread messages"]').first();
      await measureInteraction('workspace-toggle', spec, write, async index => {
        const next = activeProjects[(index + 1) % activeProjects.length];
        const nextId = next.agentIds.find(id => ids.includes(id));
        const compactMenu = page.getByRole('button', { name: /Expand workspace selector|Open workspace menu/ }).first();
        if (await compactMenu.isVisible()) await compactMenu.click({ timeout: 2500 });
        const trigger = page.locator('button.workforce-workspace-trigger:visible').first();
        await trigger.waitFor({ timeout: 3000 });
        if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click({ timeout: 2500 });
        const option = page.getByRole('menuitem').filter({ hasText: next.name }).first();
        await option.waitFor({ timeout: 3000 });
        const t = performance.now();
        await option.click({ timeout: 2500 });
        await page.locator(`${nodeSelector}[data-id="${nextId}"]`).waitFor({ state: 'attached', timeout: 6000 });
        return { elapsedMs: performance.now() - t, nodeCount: await page.locator(nodeSelector).count() };
      }, 6);
      await stablePage(page, address + base + '?' + filtered.toString());
      await measureInteraction('connector-panel', spec, write, async () => {
        await agent.getByRole('button', { name: /^Open connection menu for / }).click({ timeout: 3500 });
        const catalogResponse = page.waitForResponse(r => appPath(r.url()) === '/api/openclaw/channels/center', { timeout: 5000 })
          .catch(() => null);
        const t = performance.now();
        await page.getByRole('menu', { name: / connections$/i }).getByRole('menuitem', { name: /Connect apps/i }).click({ timeout: 4000 });
        const dialog = page.getByRole('dialog', { name: /Connect apps/i });
        await dialog.waitFor({ state: 'visible', timeout: 6500 });
        const visibleMs = performance.now() - t;
        const catalog = await catalogResponse;
        const items = await dialog.getByRole('button').count();
        await page.keyboard.press('Escape');
        if (await dialog.isVisible()) await dialog.getByRole('button', { name: /close/i }).first().click({ timeout: 3500 });
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        return { elapsedMs: visibleMs, catalogMs: catalog ? performance.now() - t : null, catalogHttp: catalog?.status(), controls: items };
      }, 4);
      await stablePage(page, address + base + '?' + filtered.toString());
      await measureInteraction('open-chat', spec, write, async () => {
        const t = performance.now();
        await message.click({ timeout: 5000 });
        await page.locator('textarea[name="message"]:visible').waitFor({ timeout: 6500 });
        const elapsedMs = performance.now() - t;
        await stablePage(page, address + base + '?' + filtered.toString());
        return { elapsedMs };
      }, 4);
      if (startTurn) {
        await measureInteraction('populated-conversation', spec, write, async () => {
          const conversation = await seededChat(startTurn, spec, agentId);
          const t = performance.now();
          await message.click({ timeout: 5000 });
          const picker = page.getByLabel('Conversation', { exact: true });
          await picker.waitFor({ timeout: 7500 });
          await picker.selectOption(conversation.conversationId, { timeout: 8000 });
          await page.getByText('Perf audit fixture response.', { exact: false }).first().waitFor({ timeout: 10000 });
          return { elapsedMs: performance.now() - t, seededTurns: conversation.seededTurns };
        }, 1);
      }
      if (interactionsOnly) continue;
      let energyRun;
      try {
        await stablePage(page, address + base);
        if (startTurn && !(await page.locator('.mission-edge__packet').count())) {
          energyRun = Promise.all(ids.slice(0, 5).map(id => startTurn(id, { kind: 'CANCEL', label: 'ui-edge-probe' })));
          await page.locator('.mission-edge__packet').first().waitFor({ state: 'attached', timeout: 6000 }).catch(() => {});
        }
        const packets = await page.locator('.mission-edge__packet').count();
        write({ kind: 'energyAvailability', profile: spec.label, packets, edges: await page.locator('.react-flow__edge').count() });
        for (const [index, paused] of (packets ? [false, true, true, false, false, true] : [false]).entries()) {
          const sample = await frameWindow(page, interactionContext, spec, paused, packets, delay);
          write({ kind: 'frames', profile: spec.label, index, paused, packets, ...sample });
        }
        await page.screenshot({ path: path.join(output, spec.label + '-canvas.png'), animations: 'allow' });
      } finally { await energyRun; }
    } finally {
      await interactionContext?.close();
      await browser.close();
    }
  }
}

async function runMobileConnectorProof({ repo, address, headers, write, setPhase }) {
  const { chromium, webkit, devices } = require(path.join(repo, 'node_modules/@playwright/test'));
  const response = await fetch(address + '/api/snapshot?force=true', { headers, signal: AbortSignal.timeout(25000) });
  if (!response.ok) throw new Error('Fixture snapshot returned HTTP ' + response.status);
  const snapshot = await response.json();
  const workspace = snapshot.workspaces.find(item => item.agentIds.includes('main'));
  if (!workspace) throw new Error('The fixture has no workspace for the main agent');
  const workspaceUrl = new URL('/mission-control', address);
  workspaceUrl.searchParams.set('workspaceId', workspace.id);
  const engines = [
    ['mobile-chromium', chromium, devices['Pixel 7']],
    ['mobile-webkit', webkit, devices['iPhone 13']]
  ];
  const profiles = engines.flatMap(([engineName, engine, device]) =>
    ['light', 'dark'].map(colorScheme => ({ profile: engineName + '-' + colorScheme, engine, device, colorScheme }))
  );
  for (const { profile, engine, device, colorScheme } of profiles) {
    setPhase(profile);
    const browser = await engine.launch({ headless: true });
    try {
      const page = await browser.newPage({ ...device, colorScheme, extraHTTPHeaders: headers });
      await stablePage(page, workspaceUrl.href);
      await page.waitForURL(url => !url.searchParams.has('workspaceId'), { timeout: 12000 });
      await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark');
      await page.getByRole('button', { name: 'Fit canvas to view' }).tap();
      const manager = page.locator('.react-flow__node-agent[data-id="main"]');
      const connections = manager.getByRole('button', { name: /^Open connection menu for / });
      await connections.waitFor({ state: 'visible', timeout: 15000 });
      if (await connections.getAttribute('aria-expanded') !== 'false') throw new Error('Fitting the canvas opened a connector menu');
      const bounds = await connections.boundingBox();
      const hit = await connections.evaluate(element => {
        const box = element.getBoundingClientRect();
        const center = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        const target = document.elementFromPoint(center.x, center.y);
        return { center, viewport: { width: innerWidth, height: innerHeight }, isControl: target === element || element.contains(target),
          hitClass: target?.getAttribute('class'), hitTag: target?.tagName };
      });
      write({ kind: 'mobileConnectorHit', profile, bounds, ...hit });
      try {
        await connections.tap({ timeout: 10000 });
      } catch (error) {
        write({ kind: 'mobileConnectorTapError', profile, action: error.message.split('Call log:').at(-1).slice(-1200) });
        throw error;
      }
      const menu = page.getByRole('menu', { name: / connections$/i });
      await menu.getByRole('menuitem', { name: /Connect apps/i }).tap({ timeout: 10000 });
      const dialog = page.getByRole('dialog', { name: /Connect apps/i });
      await dialog.waitFor({ timeout: 12000 });
      const actions = await dialog.getByRole('button').count();
      if (!actions) throw new Error('Connect Apps did not load any controls');
      write({ kind: 'mobileConnectorProof', profile, actions, passed: true });
    } finally {
      await browser.close();
    }
  }
}

let seeded;
async function seededChat(startTurn, spec, agentId) {
  if (seeded) return seeded;
  const { randomUUID } = require('node:crypto');
  const conversationId = randomUUID();
  let seededTurns = 0;
  for (let i = 0; i < 26; i++) {
    const record = await startTurn(agentId, { conversationId, label: 'ui-history-seed-' + spec.label });
    if (record.fixtureVerified) seededTurns++;
  }
  seeded = { conversationId, seededTurns };
  return seeded;
}

async function measureInteraction(operation, spec, write, measure, count) {
  for (let i = 0; i < count; i++) {
    try {
      const result = await measure(i);
      write({ kind: 'interaction', operation, profile: spec.label, index: i, warmup: i === 0 && count > 1, ...result });
    } catch (error) {
      write({ kind: 'browserError', operation, profile: spec.label, index: i, failure: error.message.split('\n').slice(0, 9).join('\n') });
      break;
    }
  }
}

async function newPage(context) {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const result = { measures: {}, longTasks: [], reactCommits: [], nativeEvents: [], domMutations: 0 };
    window.auditVitals = result;
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) result.longTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
      });
      observer.observe({ type: 'longtask', buffered: true });
      result.longTasksSupported = true;
    }
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('largest-contentful-paint')) {
      new PerformanceObserver(list => { result.lcp = list.getEntries().at(-1)?.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    }
    if (!window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
      let renderer = 0;
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true, checkDCE() {}, inject() { return ++renderer; },
        onCommitFiberRoot() { result.reactCommits.push(performance.now()); },
        onCommitFiberUnmount() {}
      };
    }
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url, options) {
        super(url, options);
        if (!String(url).includes('/api/stream')) return;
        ['ready', 'snapshot', 'snapshot-delta', 'system-status'].forEach(kind => this.addEventListener(kind, e => {
          result.nativeEvents.push({ kind, atMs: performance.now(), bytes: new TextEncoder().encode(e.data).length });
        }));
      }
    };
    const observer = new MutationObserver(events => {
      result.domMutations += events.length;
      const flow = document.querySelector('.react-flow');
      if (flow) result.measures.canvasMs ??= performance.now();
      if (flow?.querySelector('.react-flow__node-agent')) result.measures.firstNodeMs ??= performance.now();
      const box = flow?.querySelector('.react-flow__node-agent button[aria-label^="Message"]:not([disabled])');
      if (box && !result.measures.actionableMs) {
        const rect = box.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) result.measures.actionableMs = performance.now();
      }
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  return page;
}

async function stablePage(page, url) {
  const nav = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (!nav.ok()) throw Error('Navigation HTTP ' + nav.status());
  await page.locator(nodeSelector).first().waitFor({ state: 'attached', timeout: 22000 });
  await page.waitForFunction(() => document.querySelector('.react-flow__node-agent button[aria-label^="Message"]:not([disabled])'), null, { timeout: 12000 });
  return nav;
}

async function load(page, url, index, spec, write, operation) {
  const net = [];
  const receive = req => { net.push(appPath(req.url())); };
  page.on('request', receive);
  try {
    const t = performance.now();
    const response = await stablePage(page, url);
    const elapsedMs = performance.now() - t;
    const entry = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const resources = performance.getEntriesByType('resource').filter(r => new URL(r.name).origin === location.origin);
      const js = resources.filter(r => new URL(r.name).pathname.endsWith('.js'));
      const css = resources.filter(r => new URL(r.name).pathname.endsWith('.css'));
      const sum = (entries, key) => entries.reduce((n, row) => n + (row[key] ?? 0), 0);
      return {
        navTtfbMs: nav?.responseStart, domContentLoadedMs: nav?.domContentLoadedEventEnd,
        paints: Object.fromEntries(performance.getEntriesByType('paint').map(e => [e.name, e.startTime])),
        timings: window.auditVitals, nodeCount: document.querySelectorAll('.react-flow__node-agent').length,
        totalTransferBytes: (nav?.transferSize ?? 0) + sum(resources, 'transferSize'),
        jsTransferBytes: sum(js, 'transferSize'), jsDecodedBytes: sum(js, 'decodedBodySize'),
        cssTransferBytes: sum(css, 'transferSize'), cssDecodedBytes: sum(css, 'decodedBodySize'), jsRequests: js.length
      };
    });
    write({ kind: 'browserLoad', operation, profile: spec.label, index, warmup: index === 0, http: response.status(),
      elapsedMs: round(elapsedMs), requestCounts: Object.fromEntries([...new Set(net)].map(url => [url, net.filter(x => x === url).length])), ...entry });
  } finally { page.off('request', receive); }
}

async function frameWindow(page, context, spec, paused, packets, delay) {
  let cdp;
  try {
    if (spec.label.endsWith('chromium')) {
      cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
    }
    if (packets) {
      await page.evaluate(pause => {
        for (const svg of document.querySelectorAll('.react-flow__edges svg')) {
          if (!svg.querySelector('.mission-edge__packet')) continue;
          if (pause) svg.pauseAnimations?.();
          else svg.unpauseAnimations?.();
        }
        const mode = pause ? 'paused' : 'running';
        document.querySelectorAll('.mission-edge__path').forEach(e => { e.style.animationPlayState = mode; });
      }, paused);
    }
    await delay(100);
    const before = cdp ? Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value])) : null;
    const frame = await page.evaluate(durationMs => new Promise(resolve => {
      const began = performance.now();
      let last;
      const intervals = [];
      const startLong = window.auditVitals.longTasks.length;
      const startCommit = window.auditVitals.reactCommits.length;
      const next = time => {
        if (last !== undefined) intervals.push(time - last);
        last = time;
        if (time - began < durationMs) requestAnimationFrame(next);
        else resolve({
          actualMs: time - began, intervals, commitCount: window.auditVitals.reactCommits.length - startCommit,
          longTasks: window.auditVitals.longTasks.slice(startLong), longTasksSupported: Boolean(window.auditVitals.longTasksSupported),
          packetCountAfter: document.querySelectorAll('.mission-edge__packet').length
        });
      };
      requestAnimationFrame(next);
    }), 2000);
    const after = cdp ? Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value])) : null;
    const series = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'];
    return { ...frame, mainThreadMs: after ? Object.fromEntries(series.map(k => [k, (after[k] - before[k]) * 1000])) : null };
  } finally { await cdp?.detach(); }
}

module.exports = { runBrowser, runMobileConnectorProof };
