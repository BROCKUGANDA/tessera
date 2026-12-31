#!/usr/bin/env node
// Regenerates the self-hosted latin font subsets and src/styles/fonts.css.
//
//   node scripts/fetch-fonts.mjs
//
// Sources (SIL Open Font License 1.1):
//   - Playfair Display   (normal 400-900 variable, italic 400)
//   - Plus Jakarta Sans  (normal 200-800 variable)
//   - IBM Plex Mono      (400, 500, 600 static)
//
// Only the `latin` subset of each face is downloaded. The generated CSS pairs each
// family with a metric-adjusted `local()` fallback (sizes/overrides measured from
// the shipped woff2 files and the Windows reference faces with fontkit) so the
// font-display:swap repaint keeps the same line breaks and reduces CLS.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT_DIR = path.join(ROOT, 'src', 'assets', 'fonts');
const CSS_FILE = path.join(ROOT, 'src', 'styles', 'fonts.css');

const GOOGLE_CSS_URL =
  'https://fonts.googleapis.com/css2' +
  '?family=IBM+Plex+Mono:wght@400;500;600' +
  '&family=Playfair+Display:ital,wght@0,400;0,500;0,600;1,400' +
  '&family=Plus+Jakarta+Sans:wght@400;500;600;700' +
  '&display=swap';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FAMILY_META = {
  'Playfair Display': {
    slug: 'playfair-display',
    axes: { normal: '400 900', italic: '400' },
  },
  'Plus Jakarta Sans': { slug: 'plus-jakarta-sans', axes: { normal: '200 800' } },
  'IBM Plex Mono': { slug: 'ibm-plex-mono' },
};

// Metric-adjusted fallbacks. Derivation: size-adjust = (web advance / web em) /
// (fallback advance / fallback em) over a shared English sample; overrides are the
// web font's ascent/descent divided by size-adjust (CSS percentages of the em).
// Fallback reference faces: Times New Roman, Arial, Courier New.
const FALLBACK_FACES = [
  {
    family: 'Playfair Display Fallback',
    local: ['Times New Roman', 'Liberation Serif', 'Tinos'],
    sizeAdjust: '110.81%',
    ascent: '97.65%',
    descent: '22.65%',
    lineGap: '0%',
  },
  {
    family: 'Plus Jakarta Sans Fallback',
    local: ['Arial', 'Liberation Sans', 'Arimo', 'Helvetica'],
    sizeAdjust: '104.93%',
    ascent: '98.93%',
    descent: '21.16%',
    lineGap: '0%',
  },
  {
    family: 'IBM Plex Mono Fallback',
    local: ['Courier New', 'Liberation Mono', 'Cousine', 'Courier'],
    sizeAdjust: '99.98%',
    ascent: '102.52%',
    descent: '27.50%',
    lineGap: '0%',
  },
];

function log(...args) {
  console.log('[fonts]', ...args);
}

async function main() {
  log('fetching', GOOGLE_CSS_URL);
  const cssRes = await fetch(GOOGLE_CSS_URL, { headers: { 'User-Agent': BROWSER_UA } });
  if (!cssRes.ok) throw new Error(`Google Fonts CSS request failed: HTTP ${cssRes.status}`);
  const css = await cssRes.text();

  // Only the latin blocks are shipped. Each `/* latin */` comment precedes its
  // @font-face block; other subsets (cyrillic, vietnamese, latin-ext, ...) are ignored.
  const blocks = [...css.matchAll(/\/\* ([\w-]+) \*\/\s*@font-face\s*\{([\s\S]*?)\}/g)]
    .filter((match) => match[1] === 'latin')
    .map((match) => {
      const body = match[2];
      const pick = (re) => (body.match(re) || [])[1] || '';
      return {
        family: pick(/font-family:\s*'([^']+)'/),
        style: pick(/font-style:\s*(\w+)/),
        weight: pick(/font-weight:\s*(\d+)/),
        url: pick(/url\(([^)]+)\)/),
        unicodeRange: pick(/unicode-range:\s*([^;]+)/).trim(),
      };
    });
  if (blocks.length === 0) throw new Error('No latin @font-face blocks found in Google Fonts CSS.');

  // Collapse blocks that share a physical file (variable fonts are served once per
  // requested weight, with the same URL).
  const byUrl = new Map();
  for (const block of blocks) {
    if (!block.family || !block.url) continue;
    const existing = byUrl.get(block.url);
    if (existing) existing.weights.push(Number(block.weight));
    else byUrl.set(block.url, { ...block, weights: [Number(block.weight)] });
  }

  const groups = new Map(); // key: family|style
  for (const block of byUrl.values()) {
    const key = `${block.family}|${block.style}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(block);
  }

  fs.mkdirSync(FONT_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(CSS_FILE), { recursive: true });
  for (const stale of fs.readdirSync(FONT_DIR)) {
    if (stale.endsWith('.woff2')) fs.rmSync(path.join(FONT_DIR, stale));
  }

  const fontFaces = [];
  for (const [key, list] of groups) {
    const [family, style] = key.split('|');
    const meta = FAMILY_META[family];
    if (!meta) throw new Error(`Unexpected font family from Google Fonts: ${family}`);
    const isVariable = Boolean(meta.axes && meta.axes[style]);
    // One entry per family/style (the latin block set for a family/style shares one
    // file for variable faces; static faces have one URL per weight).
    for (const block of list) {
      const weights = [...new Set(block.weights)].sort((a, b) => a - b);
      let fileName;
      let weightDescriptor;
      if (isVariable) {
        if (list.length > 1) {
          throw new Error(`Expected one variable file per family/style, got ${list.length} for ${key}`);
        }
        fileName = `${meta.slug}-latin-${style === 'italic' ? 'italic' : 'variable'}.woff2`;
        weightDescriptor = meta.axes[style];
      } else {
        fileName = `${meta.slug}-latin-${weights[0]}.woff2`;
        weightDescriptor = String(weights[0]);
      }
      if (!fs.existsSync(path.join(FONT_DIR, fileName))) {
        const bin = await fetch(block.url);
        if (!bin.ok) throw new Error(`Font download failed (${family} ${style} ${weights.join(',')}): HTTP ${bin.status}`);
        const bytes = Buffer.from(await bin.arrayBuffer());
        if (bytes.subarray(0, 4).toString('latin1') !== 'wOF2') {
          throw new Error(`Downloaded file is not WOFF2: ${block.url}`);
        }
        fs.writeFileSync(path.join(FONT_DIR, fileName), bytes);
        log('downloaded', fileName, `${bytes.length} bytes`);
      }
      fontFaces.push({
        family,
        style,
        weight: weightDescriptor,
        file: fileName,
        unicodeRange: block.unicodeRange,
        order: `${family}|${style}|${weightDescriptor}`,
      });
    }
  }

  const order = [
    'Playfair Display|normal|400 900',
    'Playfair Display|italic|400',
    'Plus Jakarta Sans|normal|200 800',
    'IBM Plex Mono|normal|400',
    'IBM Plex Mono|normal|500',
    'IBM Plex Mono|normal|600',
  ];
  fontFaces.sort((a, b) => {
    const ai = order.indexOf(a.order);
    const bi = order.indexOf(b.order);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });
  if (fontFaces.length !== order.length) {
    throw new Error(`Expected ${order.length} latin font files, got ${fontFaces.length}: ${fontFaces.map((f) => f.order).join(', ')}`);
  }

  const fallbackCss = FALLBACK_FACES.map(
    (face) =>
      `@font-face {\n` +
      `  font-family: '${face.family}';\n` +
      `  font-style: normal;\n` +
      `  font-weight: 100 900;\n` +
      `  font-display: swap;\n` +
      `  src: ${face.local.map((name) => `local('${name}')`).join(', ')};\n` +
      `  size-adjust: ${face.sizeAdjust};\n` +
      `  ascent-override: ${face.ascent};\n` +
      `  descent-override: ${face.descent};\n` +
      `  line-gap-override: ${face.lineGap};\n` +
      `}`,
  ).join('\n\n');

  const webCss = fontFaces
    .map(
      (face) =>
        `@font-face {\n` +
        `  font-family: '${face.family}';\n` +
        `  font-style: ${face.style};\n` +
        `  font-weight: ${face.weight};\n` +
        `  font-display: swap;\n` +
        `  src: url('../assets/fonts/${face.file}') format('woff2');\n` +
        `  unicode-range: ${face.unicodeRange};\n` +
        `}`,
    )
    .join('\n\n');

  const cssOut = `/*
 * Self-hosted webfonts — generated by scripts/fetch-fonts.mjs. Do not edit by hand.
 *
 * Latin subsets of Playfair Display, Plus Jakarta Sans and IBM Plex Mono, downloaded
 * from Google Fonts and licensed under the SIL Open Font License 1.1.
 * Files live in src/assets/fonts/ and are imported through Vite (content-hashed,
 * immutable). index.html preloads the three faces used above the fold; keep the
 * filenames in sync with that preload list.
 *
 * Metric-adjusted local fallbacks keep line breaks and glyph metrics close to the
 * webfonts while font-display: swap repaints, minimising layout shift.
 * Fallback references: Times New Roman (Playfair Display), Arial (Plus Jakarta Sans),
 * Courier New (IBM Plex Mono).
 */

${fallbackCss}

/* Webfonts */

${webCss}
`;

  fs.writeFileSync(CSS_FILE, cssOut, 'utf8');
  log('wrote', path.relative(ROOT, CSS_FILE));
  log('done:', fontFaces.map((f) => f.file).join(', '));
}

main().catch((err) => {
  console.error('[fonts] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
