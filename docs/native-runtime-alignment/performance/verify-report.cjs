'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(process.argv[2] || process.cwd());
const repo = path.resolve(process.env.AGENTOS_AUDIT_REPO || process.cwd());
const { chromium, webkit, devices, expect } = require(path.join(repo, 'node_modules/@playwright/test'));
const report = pathToFileURL(path.join(root, 'performance-report.html')).href;

async function verify(engine, options, label) {
  const browser = await engine.launch({ headless: true });
  const calls = [];
  const errors = [];
  try {
    const page = await browser.newPage(options);
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', event => { if (/^https?:/.test(event.url())) calls.push(event.url()); });
    await page.goto(report);
    await expect(page.getByRole('heading', { name: 'Performance audit', exact: true })).toBeVisible();
    await expect(page.locator('#kpi .card')).toHaveCount(5);
    await expect(page.locator('#resource-chart svg')).toBeVisible();
    const theme = page.locator('#theme');
    await theme.selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await theme.selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await theme.selectOption('system');
    await expect(page.locator('meta[name=color-scheme]')).toHaveAttribute('content', 'light dark');
    await page.locator('#resource-select').selectOption('cpuPct');
    await expect(page.locator('#resource-title')).toHaveText('Sustained CPU');
    await page.locator('#metric-filter').fill('provider first streamed content');
    assert(await page.locator('#metrics-table tbody tr').count() > 0);
    await page.locator('#metric-filter').fill('matching-no-metric-in-the-report');
    await expect(page.locator('#metrics-table tbody')).toContainText('No measured rows match this view.');
    await page.locator('#metric-filter').clear();
    await page.locator('#comparison-file').setInputFiles(path.join(root, process.argv[3] || 'PERFORMANCE-BASELINE.json'));
    await expect(page.locator('#comparison-status')).toContainText('Hardware and runtime metadata match.', { timeout: 15000 });
    await expect(page.locator('#comparison-table tbody tr').first()).toBeAttached();
    if (await page.locator('#memory-followup').count()) {
      await expect(page.locator('#memory-chart svg')).toBeVisible();
      await page.locator('#memory-measure').selectOption('workers');
      await expect(page.locator('#memory-checkpoints caption')).toHaveText('Native Worker count');
      await expect(page.locator('#embedded-scores tbody tr')).toHaveCount(7);
    }
    assert((await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)), 'The page overflows its viewport');
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, []);
    console.log(label + ' report verified offline');
  } finally { await browser.close(); }
}

(async () => {
  await verify(chromium, { viewport: { width: 1440, height: 980 } }, 'Desktop Chromium');
  await verify(webkit, { ...devices['iPhone 13'], colorScheme:'dark' }, 'Mobile WebKit emulation');
})().catch(error => { console.error(error); process.exitCode = 1; });
