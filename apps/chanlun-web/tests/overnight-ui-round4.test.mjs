import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(WEB_DIR, rel), 'utf8');
}

test('1. Zero-FOUC cold boot, WCAG AA palette, macOS scrollbars, focus rings & WebKit glass', () => {
  const html = read('index.html');
  const css = read('css/main.css');
  const mainJs = read('js/07-main.js');

  assert.doesNotMatch(html, /user-scalable=no|maximum-scale=1/, 'viewport must not disable user pinch-zoom accessibility');
  assert.match(html, /viewport-fit=cover/, 'viewport must enable safe-area viewport-fit=cover');
  assert.match(html, /dataset\.bootView\s*=\s*'home'/, 'zero-flash boot script must set dataset.bootView=home before first paint');
  assert.match(html, /theme-color/, 'index.html must include dynamic theme-color meta');
  assert.match(mainJs, /dataset\.bootDone\s*=\s*'1'/, '07-main.js must mark dataset.bootDone after boot completes');

  assert.match(css, /--muted:\s*#8b97ad\b/, 'dark --muted should be bumped to WCAG AA #8b97ad');
  assert.match(css, /--muted:\s*#5c6472\b/, 'light --muted should be WCAG AA #5c6472');
  assert.match(css, /--scrim:\s*rgba\(5,\s*8,\s*14/, 'dark --scrim token must exist');
  assert.match(css, /--scrim:\s*rgba\(15,\s*23,\s*42/, 'light --scrim token must exist');
  assert.match(css, /--card-shadow:/, 'elevation --card-shadow token must exist');
  assert.match(css, /scrollbar-color:\s*var\(--scroll-thumb\)\s+transparent/, 'macOS thin scrollbars must be configured');
  assert.match(css, /:focus-visible/, 'generalized :focus-visible rings must exist');
  assert.match(css, /-webkit-backdrop-filter:/, 'Safari/WebKit -webkit-backdrop-filter parity must exist');
});

test('2. Modal close-freeze eliminated, light scrims aligned & MirrorDrawer slide/shimmer wired', () => {
  const css = read('css/main.css');
  const calJs = read('js/33-review-calendar-ui.js');
  const covJs = read('js/32-coverage-atlas.js');
  const mirJs = read('js/28-mirror-drawer.js');

  assert.match(css, /#tagStudioRoot\.is-open[\s\S]*#tagStudioRoot\.is-closing/, 'Tag Studio overlay must transition via .is-open/.is-closing without close-freeze');
  assert.match(css, /#coverageAtlasRoot\.is-open[\s\S]*#coverageAtlasRoot\.is-closing/, 'Coverage Atlas overlay must transition via .is-open/.is-closing');
  assert.match(css, /#mirrorDrawerRoot\.is-open[\s\S]*#mirrorDrawerRoot\.is-closing/, 'MirrorDrawer must animate via .is-open/.is-closing');
  assert.match(css, /\.md-canvas-wrap\.is-loading::after/, 'MirrorDrawer canvas should render shimmer skeleton while loading');
  assert.match(calJs, /uiMotion\.openOverlay/, 'Review Calendar should open via uiMotion.openOverlay');
  assert.match(calJs, /uiMotion\.closeOverlay/, 'Review Calendar should close via uiMotion.closeOverlay');
  assert.match(covJs, /uiMotion\.openOverlay/, 'Coverage Atlas should open via uiMotion.openOverlay');
  assert.match(mirJs, /uiMotion\.openOverlay/, 'MirrorDrawer should open via uiMotion.openOverlay');
  assert.match(mirJs, /is-loading/, 'MirrorDrawer should toggle .is-loading shimmer during async fetch');
});

test('3. Zero native alert/confirm/prompt across all JS & Apple frosted uiDialog API', () => {
  const jsDir = path.join(WEB_DIR, 'js');
  const files = fs.readdirSync(jsDir).filter(f => f.endsWith('.js'));
  const offenders = [];
  const nativeCallRe = /(^|[^.\w$])(alert|confirm|prompt)\s*\(/gm;
  for (const file of files) {
    const src = fs.readFileSync(path.join(jsDir, file), 'utf8');
    // Strip single-line and block comments so comment mentions don't false-positive
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
    let m;
    while ((m = nativeCallRe.exec(stripped)) !== null) {
      offenders.push(`${file}: ${m[0].trim()}`);
    }
  }
  assert.deepEqual(offenders, [], `Found native browser dialog calls: ${offenders.join(', ')}`);

  const polishJs = read('js/20-ui-polish.js');
  for (const fn of ['confirm', 'prompt', 'copyBox', 'alert', 'isOpen', 'close']) {
    assert.ok(polishJs.includes(fn), `uiDialog must expose ${fn}`);
  }
  assert.match(polishJs, /window\.uiDialog\s*=/, 'window.uiDialog must be exported globally');
  assert.match(read('css/main.css'), /\.uid-backdrop/, 'uiDialog frosted sheet CSS (.uid-backdrop) must exist');
  assert.match(read('css/main.css'), /\.uid-card/, 'uiDialog card CSS (.uid-card) must exist');
});

test('4. Universal blind-safe Cmd+K Spotlight palette & contextual ? cheatsheet', () => {
  const polishJs = read('js/20-ui-polish.js');
  const homeJs = read('js/35-home-hub-ui.js');
  const css = read('css/main.css');

  assert.match(polishJs, /chanlun\.spotlight\.recent\.v1/, 'Spotlight should persist recent commands/symbols');
  assert.match(polishJs, /is-active-sec/, 'Contextual ? cheatsheet should highlight the active workspace section');
  assert.match(homeJs, /hh-spot-btn/, 'Home Hub header should render Spotlight quick search pill');
  assert.match(css, /\.km-sec\.is-active-sec/, 'Cheatsheet active section highlight style must exist');
  assert.match(css, /\.hh-spot-btn/, 'Home Hub Spotlight button style must exist');
});

test('5. Collapsed-audit keyboard deadlock fixed & Esc layering guards wired', () => {
  const auditJs = read('js/36-review-audit-ui.js');
  const journalJs = read('js/05-journal.js');
  const qoJs = read('js/06-quick-order.js');
  const trainerJs = read('js/06-trainer.js');
  const tagStoreJs = read('js/06-tag-store.js');
  const polishJs = read('js/20-ui-polish.js');
  const cdJs = read('js/31-crypto-drill-ui.js');
  const traderJs = read('js/30-trader-replay-ui.js');

  assert.match(auditJs, /root\.isReviewAuditExpanded\s*=\s*\(\)\s*=>\s*!!\s*\(ST\.open\s*&&\s*!ST\.collapsed\)/, 'ReviewAudit must expose isReviewAuditExpanded()');
  for (const [name, src] of [
    ['05-journal.js', journalJs],
    ['06-quick-order.js', qoJs],
    ['06-trainer.js', trainerJs],
    ['20-ui-polish.js', polishJs],
    ['31-crypto-drill-ui.js', cdJs],
  ]) {
    assert.match(src, /isReviewAuditExpanded/, `${name} must use isReviewAuditExpanded() instead of blocking when audit is collapsed`);
  }
  assert.match(tagStoreJs, /handleEscape/, 'PostTradeTagCard must expose handleEscape()');
  assert.match(polishJs, /PostTradeTagCard\?\.handleEscape/, 'Global Esc handler must delegate to PostTradeTagCard.handleEscape()');
  assert.match(traderJs, /Escape/, 'TraderReplay must handle Esc safely');
});

test('6. PosManager keyboard quick-close, 60fps stop-drag preview & reversible reveal banners', () => {
  const posJs = read('js/05-pos-manager.js');
  const qoJs = read('js/06-quick-order.js');
  const trainerJs = read('js/06-trainer.js');
  const cdJs = read('js/31-crypto-drill-ui.js');
  const sharedJs = read('js/00-market-shared.js');

  assert.match(posJs, /preferredSym/, 'PosManager.openQuickClose must support preferredSym');
  assert.match(posJs, /ArrowDown|ArrowUp/, 'PosManager quick-close must support arrow selection across positions');
  assert.match(sharedJs, /onDragMove|onCancel/, 'Shared stop-line drag controller must support live onDragMove preview & Esc onCancel');
  assert.match(qoJs, /qoSyncAutoLevLiveDom/, 'QuickOrder must update live auto-leverage DOM at 60fps without teardown');
  assert.match(trainerJs, /trBannerExpand/, 'Daily trainer reveal banner must support reversible collapse/expand');
  assert.match(trainerJs, /is-collapsed/, 'Daily trainer reveal banner must toggle .is-collapsed');
  assert.match(cdJs, /cd-reveal-banner\.is-collapsed/, 'CryptoDrill reveal banner must support reversible .is-collapsed summary bar');
  assert.match(cdJs, /preferredSym:\s*ST\.focusSym/, 'CryptoDrill X shortcut must pass focusSym to PosManager');
});

test('7. Home Hub bento hierarchy, Calendar 4-KPI in-place updates & verdict-aware Blind Audit', () => {
  const homeJs = read('js/35-home-hub-ui.js');
  const calJs = read('js/33-review-calendar-ui.js');
  const auditJs = read('js/36-review-audit-ui.js');
  const css = read('css/main.css');

  assert.match(homeJs, /hh-loop-grid/, 'Home Hub must render 2-col .hh-loop-grid bento row');
  assert.match(css, /\.hh-gb-top\s+b\.is-dn/, 'Home Hub negative trend badge must have dedicated .is-dn styling');
  assert.match(calJs, /function updateSelectedDayInPlace\(/, 'Calendar must update same-month day clicks in place without full modal rerender');
  assert.match(auditJs, /function scheduleAutoNext\(verdictStatus\s*=\s*'ok'\)/, 'Blind Audit scheduleAutoNext must be verdict-aware');
  assert.match(auditJs, /if\s*\(verdictStatus\s*&&\s*verdictStatus\s*!==\s*'ok'\)\s*return;/, 'Blind Audit must pause auto-advance on non-ok verdicts so mistake chips are not skipped');
});

test('8. QBank unified tokens & keyboard flows, MirrorDrawer keys, Atlas SVG alignment & Tag Studio popover', () => {
  const qbJs = read('js/28-qbank-rag.js');
  const trainerJs = read('js/06-trainer.js');
  const mirJs = read('js/28-mirror-drawer.js');
  const covJs = read('js/32-coverage-atlas.js');
  const tsJs = read('js/28-tag-studio.js');
  const css = read('css/main.css');

  assert.match(qbJs, /function getQueueStatus\(/, 'QBankUI must expose getQueueStatus()');
  assert.match(trainerJs, /QBankUI\?\.getQueueStatus/, 'Trainer must display queue progress from QBankUI.getQueueStatus()');
  assert.match(mirJs, /ArrowDown|ArrowUp/, 'MirrorDrawer must support keyboard list navigation');
  assert.match(mirJs, /ArrowRight/, 'MirrorDrawer L2 curtain must support keyboard step controls');
  assert.match(covJs, /cov-svg-h0/, 'Coverage Atlas must render pixel-aligned SVG background slots');
  assert.doesNotMatch(css, /repeating-linear-gradient\(90deg[^}]*3\.125%/, 'Old hardcoded 32-slot CSS zebra must be removed from Coverage Atlas');
  assert.match(tsJs, /toggle-more-filters/, 'Tag Studio must streamline secondary filters into a 筛选 popover');
  assert.match(tsJs, /non-scaling-stroke/, 'Tag Studio sparkline must use vector-effect="non-scaling-stroke"');
});

test('9. Mobile portrait topbar, landscape drawer, sheet swipe gestures, history UX & touch equity zoom', () => {
  const mobJs = read('js/26-mobile-ux.js');
  const trainerJs = read('js/06-trainer.js');
  const polishJs = read('js/20-ui-polish.js');
  const css = read('css/main.css');

  assert.match(mobJs, /function attachSheetDismissDrag\(/, 'MobileUX must extract reusable attachSheetDismissDrag');
  assert.match(mobJs, /is-mobile-shell/, 'MobileUX must tag html.is-mobile-shell for landscape parity');
  assert.match(mobJs, /mobLandSideBtn/, 'Landscape mobile must render quick side-drawer toggle button');
  assert.match(css, /#qbankTopBtn.*display:\s*none|display:\s*none.*#qbankTopBtn/s, 'Portrait mobile topbar must hide desktop-only #qbankTopBtn');
  assert.match(css, /\.ts-actions\s*\{[^}]*flex-wrap:\s*wrap/, 'History actions row must wrap cleanly on narrow screens');
  assert.match(trainerJs, /is-armed/, 'History delete must use 2-tap armed confirmation');
  assert.match(polishJs, /e\.pointerType\s*===\s*'touch'[\s\S]*pinchLastDist/, 'Equity curve zoom modal must support Pointer Events 1-finger scrub & 2-finger pinch zoom');
});

test('10. holding.html Apple PWA parity, 2-tap quit confirm & synchronized cache version 20261229r2', () => {
  const holdingHtml = read('holding.html');
  const holdingCss = read('css/holding.css');
  const holdingJs = read('js/holding.js');
  const swJs = read('sw.js');
  const indexHtml = read('index.html');
  const lazyJs = read('js/00-lazy-loader.js');

  assert.match(holdingHtml, /viewport-fit=cover/, 'holding.html must support safe-area viewport-fit=cover');
  assert.match(holdingHtml, /manifest\.webmanifest/, 'holding.html must link PWA manifest');
  assert.match(holdingHtml, /#090b0f/, 'holding.html theme-color must match main Apple dark canvas #090b0f');
  assert.match(holdingHtml, /mobListToggle/, 'holding.html must render mobile collapsible case list button');
  assert.match(holdingHtml, /← 复盘工坊/, 'holding.html must provide top-left back link to main workbench');
  assert.match(holdingCss, /--bg:\s*#090b0f/, 'holding.css must use unified Apple dark palette');
  assert.match(holdingCss, /--bg:\s*#f5f5f7/, 'holding.css must use unified Apple light palette');
  assert.match(holdingCss, /pointer:\s*coarse/, 'holding.css must prevent iOS Safari 16px input zoom');
  assert.match(holdingJs, /is-armed/, 'holding.js blind quit must use 2-tap armed confirmation');
  assert.match(holdingJs, /setMobListOpen/, 'holding.js must collapse mobile case drawer when selecting a case');

  const m = swJs.match(/CACHE_V\s*=\s*'([^']+)'/);
  assert.ok(m && m[1], 'sw.js must define CACHE_V');
  const V = m[1];
  assert.match(lazyJs, new RegExp(`BUNDLE_V\\s*=\\s*'${V}'`), `00-lazy-loader.js BUNDLE_V must match sw.js ${V}`);
  assert.ok(indexHtml.includes(`?v=${V}`), `index.html assets must reference ?v=${V}`);
  assert.ok(holdingHtml.includes(`?v=${V}`), `holding.html assets must reference ?v=${V}`);
});
