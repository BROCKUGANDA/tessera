#!/usr/bin/env node
// Generates docs/PROJECT_INDEX.md and docs/PROJECT_INDEX.json from the live tree.
// Dependency-free: route inventory, schema table usage, domain modules, pages, tests, migrations.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const ignoreDirs = new Set(['node_modules', 'dist', '.git', '.graphflow', '.graphflow-cache', 'graphflow-out', 'public', 'docs']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (ignoreDirs.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (/\.(ts|tsx|mjs)$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const rel = (p) => p.replace(/\\/g, '/').replace(`${root.replace(/\\/g, '/')}/`, '');
const files = [...walk(path.join(root, 'src')), path.join(root, 'server.ts')].filter((f) => fs.existsSync(f));
const codeByFile = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const allCode = [...codeByFile.values()].join('\n');

const routes = [];
for (const [file, text] of codeByFile) {
  if (!file.replace(/\\/g, '/').includes('/routes/')) continue;
  const re = /(?:router|r)\.(get|post|patch|put|delete)\(\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(text))) routes.push({ method: m[1].toUpperCase(), path: m[2], file: rel(file) });
}
routes.sort((a, b) => a.file.localeCompare(b.file) || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

const schemaPath = path.join(root, 'src/db/schema.ts');
const schema = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8') : '';
const tables = [];
const tableRe = /export const (\w+)\s*=\s*pgTable\(\s*['"]([^'"]+)['"]/g;
let tm;
while ((tm = tableRe.exec(schema))) {
  const symbol = tm[1];
  const count = (allCode.match(new RegExp(`\\b${symbol}\\b`, 'g')) || []).length;
  tables.push({ symbol, table: tm[2], references: count, status: count > 3 ? 'wired' : 'schema-only' });
}
tables.sort((a, b) => a.table.localeCompare(b.table));

const domainModules = fs.readdirSync(path.join(root, 'src/domain'))
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => `src/domain/${f}`).sort();
const serviceModules = fs.readdirSync(path.join(root, 'src/server/services'), { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.test.ts'))
  .map((e) => `src/server/services/${e.name}`).sort();
const pages = [];
(function walkPages(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkPages(p);
    else if (/\.tsx$/.test(entry.name)) pages.push(rel(p));
  }
})(path.join(root, 'src/pages'));
pages.sort();
const testFiles = files.map(rel).filter((f) => f.endsWith('.test.ts') || f.endsWith('.test.tsx')).sort();
const migrations = fs.existsSync(path.join(root, 'scripts/migrations'))
  ? fs.readdirSync(path.join(root, 'scripts/migrations')).filter((f) => f.endsWith('.sql')).sort()
  : [];
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const schemaOnlyTables = tables.filter((t) => t.status === 'schema-only');
const index = {
  generatedAt: new Date().toISOString(),
  scripts: pkg.scripts,
  routeCount: routes.length,
  tableCount: tables.length,
  schemaOnlyTables,
  routes,
  tables,
  domainModules,
  serviceModules,
  pages,
  tests: testFiles,
  migrations,
};

fs.writeFileSync(path.join(root, 'docs/PROJECT_INDEX.json'), `${JSON.stringify(index, null, 2)}\n`);

const md = [];
md.push('# Tessera — Project Index', '', `Generated: ${index.generatedAt}`, '');
md.push('## Summary', '', `- Routes: ${routes.length}`, `- Tables: ${tables.length} (${schemaOnlyTables.length} schema-only)`, `- Domain modules: ${domainModules.length}`, `- Service modules: ${serviceModules.length}`, `- Pages: ${pages.length}`, `- Tests: ${testFiles.length}`, `- Migrations: ${migrations.length}`, '');
md.push('## NPM scripts', '', ...Object.entries(pkg.scripts).map(([k, v]) => `- \`${k}\`: \`${v}\``), '');
md.push('## Schema-only tables', '', schemaOnlyTables.length ? schemaOnlyTables.map((t) => `- \`${t.table}\` (\`${t.symbol}\`) — ${t.references} reference(s)`).join('\n') : '- none', '');
md.push('## Domain modules', '', ...domainModules.map((m) => `- \`${m}\``), '');
md.push('## Service modules', '', ...serviceModules.map((m) => `- \`${m}\``), '');
md.push('## Pages', '', ...pages.map((p) => `- \`${p}\``), '');
md.push('## Migrations', '', ...migrations.map((m) => `- \`scripts/migrations/${m}\``), '');
md.push('## Route inventory', '', '| Method | Path | File |', '|---|---|---|', ...routes.map((r) => `| ${r.method} | \`${r.path}\` | \`${r.file}\` |`), '');
md.push('## Table inventory', '', '| Table | Symbol | Refs | Status |', '|---|---|---|---|', ...tables.map((t) => `| ${t.table} | \`${t.symbol}\` | ${t.references} | ${t.status} |`), '');
fs.writeFileSync(path.join(root, 'docs/PROJECT_INDEX.md'), `${md.join('\n')}\n`);

console.log(JSON.stringify({ ok: true, routes: routes.length, tables: tables.length, schemaOnlyTables: schemaOnlyTables.map((t) => t.table), domainModules: domainModules.length, pages: pages.length, tests: testFiles.length, migrations: migrations.length }));
