#!/usr/bin/env node
// Lighthouse performance gate for the public pages.
//
// Uses npx so the repository does not need to carry Lighthouse as a production
// dependency. Reports are written outside version control by default; pass
// --out to keep evidence somewhere specific.
//
// Usage:
//   node scripts/lighthouse-audit.mjs --base=https://tessera.aiazimara.com/ --out=.tmp/perf
//   node scripts/lighthouse-audit.mjs --base=http://127.0.0.1:3000 --enforce
//
// The audit is deliberately strict about completion: a runtimeError such as
// NO_NAVSTART is a failed audit, even if a category score was still produced.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LIGHTHOUSE_VERSION = '13.9.1';
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : fallback;
};
const hasFlag = (name) => args.includes(name);

const baseRaw = option('--base', 'http://127.0.0.1:3000').replace(/\/+$/, '');
let base;
try {
  base = new URL(baseRaw).toString().replace(/\/+$/, '');
} catch {
  console.error('lighthouse-audit: --base must be an absolute http(s) URL');
  process.exit(2);
}

const routes = option('--routes', '/,/pricing').split(',').map((r) => r.trim()).filter(Boolean);
const forms = option('--forms', 'mobile,desktop').split(',').map((f) => f.trim()).filter(Boolean);
const outDir = path.resolve(option('--out', path.join('.tmp', 'perf')));
const tag = option('--tag', 'audit').replace(/[^a-zA-Z0-9._-]/g, '_');
const enforce = hasFlag('--enforce');
const chromePath = option('--chrome', process.env.CHROME_PATH || '');

const quote = (value) => `"${String(value).replace(/"/g, '\\"')}"`;
const run = (route, form) => {
  const slug = `${tag}-${form}-${route === '/' ? 'home' : route.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  const jsonPath = path.join(outDir, `${slug}.json`);
  const url = `${base}${route}`;
  // Chrome 159 on Windows can drop navigationStart from the trace when
  // Cross-Origin-Opener-Policy swaps the renderer (Lighthouse issue #15382).
  // These audit-only flags keep the audit renderer stable; the production
  // COOP security header remains enabled for visitors.
  const chromeFlags = '--headless=new --no-sandbox --disable-gpu --disable-site-isolation-trials --disable-features=SpareRendererForSitePerProcess';
  const command = [
    'npx', '--yes', `lighthouse@${LIGHTHOUSE_VERSION}`, quote(url),
    '--quiet', '--output=json', `--output-path=${quote(jsonPath)}`,
    '--only-categories=performance,accessibility,best-practices,seo',
    `--chrome-flags=${quote(chromeFlags)}`,
    form === 'desktop' ? '--preset=desktop' : '',
  ].filter(Boolean).join(' ');
  const result = spawnSync(command, {
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: { ...process.env, ...(chromePath ? { CHROME_PATH: chromePath } : {}) },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (!existsSync(jsonPath)) {
    return {
      route, form, url,
      error: `Lighthouse produced no report${result.status !== 0 ? ` (exit ${result.status})` : ''}: ${(result.stderr || result.stdout || '').trim().split('\n').slice(-3).join(' ')}`,
    };
  }
  let report;
  try {
    report = JSON.parse(readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    return { route, form, url, error: `Could not parse report: ${err.message}` };
  }
  const category = (id) => {
    const score = report.categories?.[id]?.score;
    return typeof score === 'number' ? Math.round(score * 100) : null;
  };
  const numeric = (id) => {
    const value = report.audits?.[id]?.numericValue;
    return typeof value === 'number' ? value : null;
  };
  return {
    route, form, url,
    runtimeError: report.runtimeError?.code || null,
    runtimeMessage: report.runtimeError?.message || null,
    scores: Object.fromEntries(['performance', 'accessibility', 'best-practices', 'seo'].map((id) => [id, category(id)])),
    metrics: {
      lcpMs: numeric('largest-contentful-paint'),
      cls: numeric('cumulative-layout-shift'),
      tbtMs: numeric('total-blocking-time'),
      fcpMs: numeric('first-contentful-paint'),
      speedIndexMs: numeric('speed-index'),
      ttfbMs: numeric('server-response-time'),
    },
    consoleErrors: report.audits?.['errors-in-console']?.details?.items?.length ?? null,
    reportPath: path.relative(process.cwd(), jsonPath),
  };
};

mkdirSync(outDir, { recursive: true });
const thresholds = {
  'largest-contentful-paint': 2500,
  'cumulative-layout-shift': 0.1,
  'total-blocking-time': 200,
};
const results = [];
for (const form of forms) {
  for (const route of routes) {
    process.stdout.write(`lighthouse ${form} ${route} ... `);
    const row = run(route, form);
    results.push(row);
    if (row.error) {
      console.log(`ERROR: ${row.error}`);
      continue;
    }
    console.log(row.runtimeError ? `RUNTIME ERROR: ${row.runtimeError}` : 'ok');
  }
}

const checks = [];
for (const row of results) {
  const label = `${row.form} ${row.route}`;
  if (row.error) {
    checks.push({ label, gate: 'report produced', ok: false, detail: row.error });
    continue;
  }
  checks.push({
    label,
    gate: 'Lighthouse completed (no runtimeError)',
    ok: !row.runtimeError,
    detail: row.runtimeError || '',
  });
  for (const category of ['performance', 'accessibility', 'best-practices', 'seo']) {
    const target = category === 'performance'
      ? (row.form === 'desktop' ? 95 : 90)
      : 95;
    const score = row.scores[category];
    checks.push({
      label,
      gate: `${category} >= ${target}`,
      ok: typeof score === 'number' && score >= target,
      detail: score == null ? 'not scored' : String(score),
    });
  }
  for (const [metric, target] of Object.entries(thresholds)) {
    const key = metric === 'largest-contentful-paint' ? 'lcpMs' : metric === 'cumulative-layout-shift' ? 'cls' : 'tbtMs';
    const value = row.metrics[key];
    checks.push({
      label,
      gate: `${metric} <= ${target}`,
      ok: typeof value === 'number' && value <= target,
      detail: value == null ? 'not measured' : String(Number(value.toFixed(3))),
    });
  }
}

const summary = {
  base,
  lighthouseVersion: LIGHTHOUSE_VERSION,
  generatedAt: new Date().toISOString(),
  results,
  checks,
  ok: checks.every((c) => c.ok),
};
writeFileSync(path.join(outDir, `${tag}-summary.json`), JSON.stringify(summary, null, 2));

console.log('\nSummary');
for (const row of results) {
  if (row.error) {
    console.log(`- ${row.form} ${row.route}: ${row.error}`);
    continue;
  }
  console.log(
    `- ${row.form} ${row.route}: perf=${row.scores.performance} a11y=${row.scores.accessibility} best-practices=${row.scores['best-practices']} seo=${row.scores.seo} ` +
    `LCP=${row.metrics.lcpMs == null ? '?' : Math.round(row.metrics.lcpMs) + 'ms'} CLS=${row.metrics.cls == null ? '?' : row.metrics.cls.toFixed(3)} TBT=${row.metrics.tbtMs == null ? '?' : Math.round(row.metrics.tbtMs) + 'ms'}` +
    `${row.runtimeError ? ` runtimeError=${row.runtimeError}` : ''}`,
  );
}
const failed = checks.filter((c) => !c.ok);
if (failed.length) {
  console.log(`\nGate failures (${failed.length}):`);
  for (const f of failed) console.log(`- ${f.label}: ${f.gate} (${f.detail})`);
}
console.log(`\nWrote ${path.relative(process.cwd(), path.join(outDir, `${tag}-summary.json`))}`);
if (enforce && !summary.ok) process.exit(1);
