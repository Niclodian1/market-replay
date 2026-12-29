import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

const MarketShared = require('../js/00-market-shared.js');
const PracticeSyncCore = require('../js/06-practice-sync-core.js');
const CryptoDrillCore = require('../js/31-crypto-drill-core.js');
const HoldingCore = require('../js/holding-core.js');
const QBankCore = require('../js/qbank-core.js');
const ReviewAuditCore = require('../js/36-review-audit-core.js');
const ReviewCalendarCore = require('../js/33-review-calendar-core.js');
const CoverageCore = require('../js/32-coverage-core.js');
const HomeHubCore = require('../js/35-home-hub-core.js');
const TagCore = require('../js/06-tag-core.js');
const { KbinStore } = require('../js/02-kbin-store.js');

test('1. MarketShared.posAvgEntryOf computes exact harmonic breakeven for pyramided longs and shorts', () => {
  const shortPos = {
    side: '空',
    entries: [
      { price: 100, capital: 1000, leverage: 2 }, // notional 2000, qty 20
      { price: 50,  capital: 1000, leverage: 2 }, // notional 2000, qty 40 -> total qty 60, total notional 4000 -> harmonic = 4000/60 = 66.6667
    ],
  };
  const beShort = MarketShared.posAvgEntryOf(shortPos);
  assert.ok(Math.abs(beShort - (4000 / 60)) < 1e-9, `expected harmonic 66.6667, got ${beShort}`);
  assert.ok(Math.abs(MarketShared.posPnlAt(shortPos, beShort)) < 1e-9, 'short PnL at harmonic avg entry must be 0');

  const longPos = {
    side: '多',
    entries: [
      { price: 100, capital: 2000, leverage: 3 },
      { price: 150, capital: 1000, leverage: 3 },
    ],
  };
  const beLong = MarketShared.posAvgEntryOf(longPos);
  assert.ok(Math.abs(MarketShared.posPnlAt(longPos, beLong)) < 1e-9, 'long PnL at harmonic avg entry must be 0');
});

test('2. HoldingCore.fromSessions preserves origin_stop, initial_r0, and whole-position partial-close R', () => {
  const sessions = [{
    id: 501,
    sym: 'BTC',
    tf: '1H',
    cond: '完成',
    mode: 'crypto_intraday',
    trades: [
      {
        pid: 1, sym: 'BTC', symbol: 'BTC', side: '多', entry_ts: 1700000000, exit_ts: 1700003600,
        entry: 50000, exit_price: 51000, pnl_u: 100, ratio: 0.5, partial: true,
        origin_stop: 49000, stop: 50000, initial_r0: 200, r0: 100,
      },
      {
        pid: 1, sym: 'BTC', symbol: 'BTC', side: '多', entry_ts: 1700000000, exit_ts: 1700007200,
        entry: 50000, exit_price: 52000, pnl_u: 200, ratio: 1, partial: false,
        origin_stop: 49000, stop: 50000, initial_r0: 200, r0: 100,
      },
    ],
  }];
  const cases = HoldingCore.fromSessions(sessions);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].stop, 49000, 'must preserve origin_stop instead of moved breakeven stop');
  assert.equal(cases[0].plan, 200, 'must preserve initial_r0 as whole-position 1R plan');
  assert.equal(cases[0].pnl, 300);
  assert.equal(cases[0].rFinal, 1.5, 'whole-position R must be 300 / 200 = 1.5R');
});

test('3. CryptoDrillCore portfolio retains lastPriceBySym on partial slices & supports same-bar cancelPosition', () => {
  const pf = CryptoDrillCore.createPortfolio(100000, { feeRate: 0 });
  const r1 = pf.openPosition({
    sym: 'BTC', side: '多', price: 50000, t: 1000, clockEndSec: 1900, step: 1,
    capital: 10000, leverage: 2, stop: 48000,
  });
  assert.equal(r1.ok, true);
  const r2 = pf.openPosition({
    sym: 'ETH', side: '多', price: 2000, t: 1000, clockEndSec: 1900, step: 1,
    capital: 10000, leverage: 2, stop: 1900,
  });
  assert.equal(r2.ok, true);

  // Advance both symbols so ETH has +2000 unrealized profit
  pf.onBarAdvance({
    BTC: { time: 2000, open: 50000, high: 50000, low: 50000, close: 50000 },
    ETH: { time: 2000, open: 2000, high: 2200, low: 2000, close: 2200 },
  }, 2, 2900);
  const eqBoth = pf.equityAt({ BTC: 50000, ETH: 2200 });
  assert.equal(eqBoth.eq, 102000);

  // Partial slice omitting ETH must keep ETH unrealized profit from lastPriceBySym!
  const eqPartial = pf.equityAt({ BTC: 50000 });
  assert.equal(eqPartial.eq, 102000, 'omitted symbol must retain last known mark price');

  // Cannot cancel position from an earlier bar (clockEndSec mismatch)
  const badCancel = pf.cancelPosition(r1.pos.id, 2900);
  assert.equal(badCancel.ok, false);

  // Open a fresh same-bar fat-finger position on SOL and cancel immediately
  const r3 = pf.openPosition({
    sym: 'SOL', side: '空', price: 100, t: 2000, clockEndSec: 2900, step: 2,
    capital: 5000, leverage: 2, stop: 110,
  });
  assert.equal(r3.ok, true);
  const balBefore = pf.balance;
  const okCancel = pf.cancelPosition(r3.pos.id, 2900);
  assert.equal(okCancel.ok, true);
  assert.equal(pf.balance, balBefore + 5000, 'margin must be cleanly refunded');
  assert.equal(pf.closedTrades.length, 0, 'canceled position must not pollute closedTrades');
});

test('4. TagCore timestamps + PracticeSyncCore.mergeTagsCatalog prevent deleted legacy tag resurrection', () => {
  const baseCat = TagCore.createDefaultCatalog();
  const created = TagCore.createTag(baseCat, { phase: 'entry', label: '自定义测试标', tone: 'blue' }, 1700001234000);
  assert.equal(created.ok, true);
  assert.equal(created.item.createdAt, 1700001234000, 'createTag must stamp createdAt');
  const normCat = TagCore.normalizeCatalog({
    version: 3,
    items: [{ id: 'entry:old', phase: 'entry', label: '旧标', group: '自定义', createdAt: 1000, updatedAt: 1500 }],
  });
  const norm = normCat.items.find(x => x.id === 'entry:old');
  assert.equal(norm.createdAt, 1000);
  assert.equal(norm.updatedAt, 1500);

  const localCat = {
    version: 3,
    updatedAt: 5000,
    items: [],
    tombstones: { 'entry:legacy_custom': 4000 },
  };
  const remoteCat = {
    version: 3,
    updatedAt: 9000, // Newer catalog-level timestamp must NOT resurrect deleted tag with no item timestamp
    items: [{ id: 'entry:legacy_custom', phase: 'entry', label: '旧自定义', tier: 'setup', builtin: false }],
    tombstones: {},
  };
  const merged = PracticeSyncCore.mergeTagsCatalog(localCat, remoteCat);
  const items = merged?.catalog?.items || merged?.items || [];
  assert.equal(items.some(x => x.id === 'entry:legacy_custom'), false, 'tombstoned legacy tag must not resurrect');
});

test('5. MarketShared backup helpers preserve triage numeric max and versioned workspace keys', () => {
  for (const k of ['chanlun.shelf.on.v1', 'chanlun.cover67.indicator.v1', 'chanlun.macd3seg.v3', 'chanlun.ctx.earn.v1']) {
    assert.ok(MarketShared.WORKSPACE_SAFE_KEYS.includes(k), `WORKSPACE_SAFE_KEYS must include ${k}`);
  }
  const localProg = JSON.stringify({ triage: { '2026-12-28': 5, '2026-12-27': 12 } });
  const remoteProg = JSON.stringify({ triage: { '2026-12-28': 9, '2026-12-26': 4 } });
  const merged = JSON.parse(MarketShared.mergeStorageValue('chan.holding.progress.v1', localProg, remoteProg).value);
  assert.equal(merged.triage['2026-12-28'], 9);
  assert.equal(merged.triage['2026-12-27'], 12);
  assert.equal(merged.triage['2026-12-26'], 4);
});

test('6. Missed-TP audit recommends hold+exit QBank kinds, QBankCore generates 0.8R hold point & giveback exit prompt', () => {
  const tl = {
    posKey: '1|BTC|1H|1700000000|多',
    pnlU: -100,
    mfeR: 1.25,
    rFinal: -0.5,
  };
  const audit = {
    entry: { verdict: 'buy', reasons: [] },
    adds: [],
    exits: [{ verdict: 'missed_tp', isStopLike: true, reasons: ['贪婪未止盈'] }],
  };
  const diag = ReviewAuditCore.diagnoseAudit(tl, audit);
  assert.equal(diag.recommendedQuadrant, 'wl');
  assert.ok(diag.suggestedQBankKinds.includes('hold'), 'missed_tp with mfeR>=0.8 must recommend hold decision point');
  assert.ok(diag.suggestedQBankKinds.includes('exit'), 'missed_tp must also recommend exit decision point');

  const c = { id: 'pr-1', sym: 'BTC', tf: '1H', dir: 1, opened: 1000, closed: 5000 };
  const path085 = { mfeR: 0.85, maeR: 0.2, finalR: -0.3, mfeTs: 3000, maeTs: 4500 };
  const pts = QBankCore.extractDecisionPoints(c, path085, []);
  assert.ok(pts.some(p => p.kind === 'hold' && p.ts === 3000), '0.85R MFE must generate hold point at mfeTs');

  const exitQ = QBankCore.buildQuestion(c, 'exit', {}, { path: { mfeR: 1.5, maeR: 0.3, finalR: -0.2, mfeTs: 3000 } });
  assert.ok(exitQ.prompt.includes('回吐'), `giveback exit prompt should mention giveback, got: ${exitQ.prompt}`);
});

test('7. Cross-module alignment: symbol normalization, manual buckets, weekly avgScore & exit-only audits', () => {
  for (const raw of ['BTCUSDT', 'BTCUSDC', 'BTCBUSD', 'BTCPERP', 'BTC/USDT', 'BTC']) {
    assert.equal(ReviewCalendarCore.normalizeTickerSym(raw), 'BTC', `CalendarCore ${raw}`);
  }
  const covBtc = CoverageCore.computeSymbolReplayAnalytics({
    sym: 'BTC',
    sessions: [
      { id: 1, ts: 1700000000000, sym: 'BTCUSDT', tf: '1H', cond: '完成', mode: 'crypto_intraday', pnl: 100, trades: [{ pid: 1, sym: 'BTCUSDT', tf: '1H', side: '多', entry_ts: 100, exit_ts: 200, entry: 50000, exit_price: 51000, pnl_u: 100, ratio: 1 }] },
      { id: 2, ts: 1700003600000, sym: 'BTCPERP', tf: '1H', cond: '完成', mode: 'crypto_intraday', pnl: 50, trades: [{ pid: 2, sym: 'BTCPERP', tf: '1H', side: '多', entry_ts: 300, exit_ts: 400, entry: 51000, exit_price: 51500, pnl_u: 50, ratio: 1 }] },
    ],
    journal: [],
  });
  assert.equal(covBtc.summary.sessionCount, 2, 'CoverageCore merges BTCUSDT + BTCPERP into BTC');

  const wall = Date.UTC(2026, 11, 28, 4, 0, 0); // 2026-12-28 12:00 UTC+8 (Monday)
  const journal = [
    { trade_id: 'm1', mode: 'replay', pid: 1, sym: 'BTCUSDT', tf: '1D', side: '多', entry_ts: 100, exit_ts: 200, capital: 1000, pnl_u: 120, ratio: 1, closed_wall_ts: wall },
    { trade_id: 'm2', mode: 'replay', pid: 2, sym: 'BTC', tf: '15m', side: '多', entry_ts: 300, exit_ts: 400, capital: 1000, pnl_u: 80, ratio: 1, closed_wall_ts: wall + 60000 },
    // Non-replay entry without replay mode must be excluded consistently in both Calendar and Home
    { trade_id: 'x3', mode: 'live_scratch', pid: 3, sym: 'BTC', tf: '1D', side: '多', entry_ts: 500, exit_ts: 600, capital: 1000, pnl_u: 50, ratio: 1, closed_wall_ts: wall + 120000 },
  ];
  const calDs = ReviewCalendarCore.buildCalendarDataset([], journal, { tzOffsetMin: 480 });
  const homeOv = HomeHubCore.computeHomeOverview([], journal, { nowMs: wall + 3600000, tzOffsetMin: 480 });
  assert.equal(calDs.daysByYmd['2026-12-28'].reviewCount, 2, 'Calendar buckets 1D + 15m manual replays into 2 events');
  assert.equal(homeOv.history.total, 2, 'Home Hub matches Calendar manual replay bucket count 1:1');
  assert.equal(homeOv.btc.total, 2, 'BTCUSDT + BTC merge into BTC');

  // Weekly goal forwards avgScore & exit-only audit counts as audited + propagates missedTpCount & topReason
  const sess = {
    id: 901,
    ts: wall,
    startTs: 1700000000,
    sym: 'BTCUSDT',
    tf: '15m',
    cond: '完成',
    steps: 200,
    maxSteps: 200,
    pnl: -50,
    trades: [
      { pid: 1, sym: 'BTC', tf: '15m', side: '多', entry_ts: 1700000000, exit_ts: 1700003600, entry_price: 100, exit_price: 99, pnl_u: -50, ratio: 1, stop: 99 },
    ],
    tradeAudits: {
      '1|BTC|1700000000|多': {
        exits: [{ verdict: 'missed_tp', isStopLike: true, reasons: ['贪婪未止盈'] }],
      },
    },
  };
  const ov2 = HomeHubCore.computeHomeOverview([sess], [], { nowMs: wall + 3600000, tzOffsetMin: 480 });
  assert.equal(typeof ov2.week.goal.avgScore, 'number', 'week.goal must forward numeric avgScore');
  assert.equal(ov2.reviewLoop.unauditedPositions, 0, 'exit-only audit must count as audited');
  assert.equal(ov2.reviewLoop.auditProfile.missedTpCount, 1, 'auditProfile must propagate missedTpCount');
  assert.equal(ov2.reviewLoop.auditProfile.topReason?.reason, '贪婪未止盈', 'auditProfile must propagate topReason');
});

test('8. KbinStore transient aux failures self-heal on retry & asset cache versions match across all files', async () => {
  // Check cache version parity across sw.js, index.html, holding.html, 00-lazy-loader.js
  const swTxt = fs.readFileSync(path.join(WEB_DIR, 'sw.js'), 'utf8');
  const idxTxt = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const hldTxt = fs.readFileSync(path.join(WEB_DIR, 'holding.html'), 'utf8');
  const llTxt = fs.readFileSync(path.join(WEB_DIR, 'js/00-lazy-loader.js'), 'utf8');
  const swV = swTxt.match(/CACHE_V\s*=\s*'([^']+)'/)?.[1];
  const llV = llTxt.match(/BUNDLE_V\s*=\s*'([^']+)'/)?.[1];
  assert.ok(swV && swV === llV, `sw.js (${swV}) must match 00-lazy-loader.js (${llV})`);
  assert.ok(idxTxt.includes(`dist/core.bundle.js?v=${swV}`), 'index.html must reference current bundle version');
  assert.ok(hldTxt.includes(`css/holding.css?v=${swV}`), 'holding.html must reference current asset version');

  // Verify loadFng clears _fngPromise after transient error so retry succeeds
  const origFetchWithCache = KbinStore._fetchWithCache;
  const origManifest = KbinStore.manifest;
  const origFng = globalThis.CRYPTO_FNG;
  const origFngData = globalThis.FNG_DATA;
  let calls = 0;
  try {
    delete globalThis.CRYPTO_FNG;
    delete globalThis.FNG_DATA;
    KbinStore._fngPromise = null;
    KbinStore.manifest = async () => ({ aux: { fng: { file: 'fng.json', sha: 'x' } } });
    KbinStore._fetchWithCache = async () => {
      calls++;
      if (calls === 1) throw new Error('offline');
      return { '2026-12-28': 62 };
    };
    const first = await KbinStore.loadFng();
    assert.equal(first, null);
    assert.equal(KbinStore._fngPromise, null, '_fngPromise must clear after transient error');
    const second = await KbinStore.loadFng();
    assert.deepEqual(second, { '2026-12-28': 62 }, 'subsequent retry must succeed once online');
  } finally {
    KbinStore._fetchWithCache = origFetchWithCache;
    KbinStore.manifest = origManifest;
    KbinStore._fngPromise = null;
    if (origFng === undefined) delete globalThis.CRYPTO_FNG; else globalThis.CRYPTO_FNG = origFng;
    if (origFngData === undefined) delete globalThis.FNG_DATA; else globalThis.FNG_DATA = origFngData;
  }
});
