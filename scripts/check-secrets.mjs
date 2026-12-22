import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const files = [...new Set(
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'buffer' })
    .toString('utf8')
    .split('\0')
    .filter(Boolean),
)];
const PUBLIC_CLIENT_CONFIG = new Set(['firebase-applet-config.json']);
const patterns = [/sk_(?:live|test)_[A-Za-z0-9_]{16,}/, /AIza[0-9A-Za-z_-]{25,}/, /\bre_[A-Za-z0-9]{20,}\b/, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, /\bghp_[A-Za-z0-9]{20,}\b/, /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, /\bAKIA[0-9A-Z]{16}\b/];
const findings = [];
let contentFilesScanned = 0;
for (const file of files) {
  const lower = file.toLowerCase();
  if (/(^|\/)\.env(\.|$)/.test(lower) && !lower.endsWith('.env.example')) { findings.push(`${file}: environment file is present in the worktree`); continue; }
  if (PUBLIC_CLIENT_CONFIG.has(file)) continue;
  if (!file.endsWith('.json') && /\.(png|jpe?g|webp|gif|ico|woff2?|mp4|pdf|zip|gz|lock)$/i.test(file)) continue;
  let content; try { content = readFileSync(file, 'utf8'); } catch { continue; }
  contentFilesScanned += 1;
  for (const p of patterns) if (p.test(content)) findings.push(`${file}: matched ${p}`);
}
if (findings.length) { console.error('Secret scan failed:'); for (const f of findings) console.error(`  - ${f}`); process.exit(1); }
console.log(`Secret scan passed (${contentFilesScanned} files scanned from ${files.length} tracked/non-ignored untracked paths).`);
