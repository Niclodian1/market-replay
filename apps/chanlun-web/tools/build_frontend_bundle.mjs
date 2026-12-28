#!/usr/bin/env node
// Zero-dependency frontend bundler + minifier + Brotli/Gzip precompressor for chanlun-web.
// Bundles 34 loose JS files into 1 critical core bundle (~70KB br) + 5 lazy feature chunks.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(HERE, 'dist');
fs.mkdirSync(DIST, { recursive: true });

// Conservative JS whitespace minifier (preserves strings/regex/template literals verbatim; zero syntax risk)
function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s*([{}>~;,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/;}/g, '}')
    .replace(/\s+/g, ' ')
    .trim();
}

function minifyJsSafe(src) {
  // Strip pure full-line // comments and collapse blank lines (100% safe against regex literals & ASI)
  const lines = src.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('//')) continue;
    out.push(trimmed);
  }
  return out.join('\n');
}

function writeCompressed(outPath, contentBuf) {
  fs.writeFileSync(outPath, contentBuf);
  const gz = zlib.gzipSync(contentBuf, { level: 9 });
  fs.writeFileSync(outPath + '.gz', gz);
  const br = zlib.brotliCompressSync(contentBuf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  fs.writeFileSync(outPath + '.br', br);
  return { raw: contentBuf.length, gz: gz.length, br: br.length };
}

const BUNDLES = {
  'core.bundle.js': [
    'js/00-market-shared.js',
    'js/02-kbin-store.js',
    'js/00-lazy-loader.js',
    'js/00-app-core.js',
    'js/01-config.js',
    'js/02-data.js',
    'js/03-charts.js',
    'js/03-pane-layout.js',
    'js/04-panels.js',
    'js/06-practice-core.js',
    'js/06-practice-store.js',
    'js/32-coverage-core.js',
    'js/06-practice-sync-core.js',
    'js/06-practice-sync.js',
    'js/06-practice.js',
    'js/06-quick-core.js',
    'js/06-tag-registry.js',
    'js/06-tag-core.js',
    'js/06-quick-order.js',
    'js/05-journal.js',
    'js/05-pos-manager.js',
    'js/34-practice-goals-core.js',
    'js/36-review-audit-core.js',
    'js/36-review-audit-ui.js',
    'js/06-trainer.js',
    'js/06-tag-store.js',
    'js/23-market-context.js',
    'js/27-replay-hud.js',
    'js/32-coverage-ui.js',
    'js/20-ui-polish.js',
    'js/35-home-hub-core.js',
    'js/35-home-hub-ui.js',
    'js/07-main.js',
    'js/26-mobile-ux.js',
  ],
  'feat-coverage.bundle.js': [
    'js/32-coverage-atlas.js',
  ],
  'feat-crypto-drill.bundle.js': [
    'js/31-crypto-drill-core.js',
    'js/31-crypto-drill-ui.js',
  ],
  'feat-trader.bundle.js': [
    'js/30-trader-replay-core.js',
    'js/30-trader-replay-ui.js',
  ],
  'feat-tags.bundle.js': [
    'js/28-tag-studio.js',
  ],
  'feat-calendar.bundle.js': [
    'js/33-review-calendar-core.js',
    'js/33-review-calendar-ui.js',
  ],
  'feat-goals.bundle.js': [
    'js/34-practice-goals-ui.js',
  ],
  'feat-drill.bundle.js': [
    'js/06-drill-core.js',
    'js/29-drill-entry.js',
  ],
  'feat-draw.bundle.js': [
    'lightweight-charts-drawing.standalone.production.js',
    'js/08-draw.js',
  ],
  'feat-logic.bundle.js': [
    'js/21-logic-core.js',
    'js/22-logic-studio.js',
  ],
  'feat-struct.bundle.js': [
    'js/25-struct-core.js',
    'js/25-struct-ui.js',
  ],
  'feat-shelf.bundle.js': [
    'js/24-shelf-core.js',
    'js/24-shelf-overlay.js',
  ],
  'feat-qbank.bundle.js': [
    'js/holding-core.js',
    'js/28-case-index.js',
    'js/28-retrieval-core.js',
    'js/qbank-core.js',
    'js/28-mirror-drawer.js',
    'js/28-qbank-rag.js',
  ],
  'feat-indicators.bundle.js': [
    'js/12-ma-dual.js',
    'js/13-cover67.js',
    'js/13-annotation-signals.js',
    'js/13-annotation-form.js',
    'js/13-manual-evidence.js',
    'js/13-manual.js',
    'js/13-ma20-structure.js',
    'js/13-annotate.js',
    'js/14-cover67-indicator.js',
    'js/15-ma20-structure.js',
    'js/18-macd-3seg.js',
  ],
};

console.log('Building chanlun-web production bundles -> apps/chanlun-web/dist/');
let firstPaintBr = 0;

// 1. CSS bundle
const cssRaw = fs.readFileSync(path.join(HERE, 'css/main.css'), 'utf8');
const cssMin = Buffer.from(minifyCss(cssRaw), 'utf8');
const cssStat = writeCompressed(path.join(DIST, 'main.min.css'), cssMin);
firstPaintBr += cssStat.br;
console.log(`  main.min.css                  raw=${(cssStat.raw/1024).toFixed(1).padStart(6)}KB | gz=${(cssStat.gz/1024).toFixed(1).padStart(5)}KB | br=${(cssStat.br/1024).toFixed(1).padStart(5)}KB`);

// 2. Precompress LW v5 standalone
const lwcPath = path.join(HERE, 'lightweight-charts-v5.standalone.production.js');
if (fs.existsSync(lwcPath)) {
  const lwcStat = writeCompressed(lwcPath, fs.readFileSync(lwcPath));
  firstPaintBr += lwcStat.br;
  console.log(`  lightweight-charts-v5.js      raw=${(lwcStat.raw/1024).toFixed(1).padStart(6)}KB | gz=${(lwcStat.gz/1024).toFixed(1).padStart(5)}KB | br=${(lwcStat.br/1024).toFixed(1).padStart(5)}KB`);
}

// 3. JS bundles
for (const [name, files] of Object.entries(BUNDLES)) {
  const parts = [];
  for (const rel of files) {
    const abs = path.join(HERE, rel);
    const raw = fs.readFileSync(abs, 'utf8');
    const isPreMin = rel.endsWith('.production.js');
    parts.push(`;/* ${rel} */\n` + (isPreMin ? raw : minifyJsSafe(raw)));
  }
  const merged = Buffer.from(parts.join('\n'), 'utf8');
  const st = writeCompressed(path.join(DIST, name), merged);
  if (name === 'core.bundle.js') firstPaintBr += st.br;
  console.log(`  ${name.padEnd(28)}  raw=${(st.raw/1024).toFixed(1).padStart(6)}KB | gz=${(st.gz/1024).toFixed(1).padStart(5)}KB | br=${(st.br/1024).toFixed(1).padStart(5)}KB`);
}

// 3b. Precompress optional trader-replay JSON assets (lazy-loaded, 0 KB first paint)
const tradersDir = path.join(HERE, 'data-traders');
if (fs.existsSync(tradersDir)) {
  for (const f of fs.readdirSync(tradersDir)) {
    if (!f.endsWith('.json')) continue;
    const p = path.join(tradersDir, f);
    const st = writeCompressed(p, fs.readFileSync(p));
    console.log(`  data-traders/${f.padEnd(15)}  raw=${(st.raw/1024).toFixed(1).padStart(6)}KB | gz=${(st.gz/1024).toFixed(1).padStart(5)}KB | br=${(st.br/1024).toFixed(1).padStart(5)}KB`);
  }
}

// 4. Precompress index.html
const htmlPath = path.join(HERE, 'index.html');
const htmlStat = writeCompressed(htmlPath, fs.readFileSync(htmlPath));
firstPaintBr += htmlStat.br;
console.log(`  index.html                    raw=${(htmlStat.raw/1024).toFixed(1).padStart(6)}KB | gz=${(htmlStat.gz/1024).toFixed(1).padStart(5)}KB | br=${(htmlStat.br/1024).toFixed(1).padStart(5)}KB`);

console.log(`\nFirst-paint static shell total (HTML + CSS + LW v5 + core JS, brotli): ${(firstPaintBr/1024).toFixed(1)} KB`);

// 5. Optional: --export-thin <dir> [--data-base <url>]
//    Exports a minimal local-only thin frontend (~1.5 MB) with zero market data files on disk;
//    all KBIN/CBIN market data streams from GitHub Pages CDN and caches offline via Service Worker.
const expIdx = process.argv.indexOf('--export-thin');
if (expIdx >= 0 && process.argv[expIdx + 1]) {
  const outDir = path.resolve(process.argv[expIdx + 1]);
  const baseIdx = process.argv.indexOf('--data-base');
  const dataBase = (baseIdx >= 0 && process.argv[baseIdx + 1])
    ? process.argv[baseIdx + 1]
    : 'https://niclodian1.github.io/market-replay/data-bin/';
  fs.mkdirSync(path.join(outDir, 'dist'), { recursive: true });
  const thinHtml = fs.readFileSync(htmlPath, 'utf8').replace(
    /<meta name="chanlun-data-base" content="[^"]*">/,
    `<meta name="chanlun-data-base" content="${dataBase}">`
  );
  writeCompressed(path.join(outDir, 'index.html'), Buffer.from(thinHtml, 'utf8'));
  for (const rel of ['sw.js', 'serve.py', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'lightweight-charts-v5.standalone.production.js']) {
    const src = path.join(HERE, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, rel));
  }
  for (const rel of ['holding.html','css/holding.css','js/00-market-shared.js','js/06-tag-registry.js','js/holding-core.js','js/28-case-index.js','js/28-retrieval-core.js','js/qbank-core.js','js/28-mirror-drawer.js','js/holding.js','js/06-quick-core.js','js/06-practice-store.js','js/28-qbank-rag.js','tools/holding_cases.py']) {
    fs.mkdirSync(path.dirname(path.join(outDir, rel)), { recursive: true });
    fs.copyFileSync(path.join(HERE, rel), path.join(outDir, rel));
  }
  if (fs.existsSync(tradersDir)) {
    fs.mkdirSync(path.join(outDir, 'data-traders'), { recursive: true });
    for (const f of fs.readdirSync(tradersDir)) {
      fs.copyFileSync(path.join(tradersDir, f), path.join(outDir, 'data-traders', f));
    }
  }
  for (const f of fs.readdirSync(DIST)) {
    fs.copyFileSync(path.join(DIST, f), path.join(outDir, 'dist', f));
  }
  let totalBytes = 0;
  const walk = d => { for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, ent.name);
    if (ent.isDirectory()) walk(p); else totalBytes += fs.statSync(p).size;
  }};
  walk(outDir);
  console.log(`\nExported thin local frontend -> ${outDir} (${(totalBytes/1024).toFixed(1)} KB total, dataBase=${dataBase})`);
}
