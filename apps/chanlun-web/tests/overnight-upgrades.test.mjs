import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MarketShared = require('../js/00-market-shared.js');
const PracticeCore = require('../js/06-practice-core.js');
const QuickCore = require('../js/06-quick-core.js');
const HoldingCore = require('../js/holding-core.js');
const CryptoDrillCore = require('../js/31-crypto-drill-core.js');
const PracticeSyncCore = require('../js/06-practice-sync-core.js');

test('PracticeCore.deriveResumeBalance & sanitizeResumePositions handle both new and legacy interrupted rows', () => {
  // Explicit availBal wins directly
  assert.equal(PracticeCore.deriveResumeBalance({ capital0: 100000, availBal: 74500.25 }), 74500.25);

  // Legacy interrupted row without availBal: reconstruct from capital0 + realized - open base margin
  const legacy = {
    capital0: 100000,
    trades: [{ pnl_u: 2500 }, { pnl_u: -1000 }],
    openPositions: [
      { id: 1, side: '多', entries: [{ price: 100, capital: 15000, leverage: 5 }, { price: 105, capital: 3000, leverage: 5 }] },
      { id: 2, side: '空', entries: [{ price: 200, capital: 10000, leverage: 2 }] },
      { id: 3, side: 'invalid', entries: [] },
    ],
  };
  const clean = PracticeCore.sanitizeResumePositions(legacy.openPositions);
  assert.equal(clean.length, 2);
  // Realized = +1500, locked base margin = 15000 + 10000 = 25000 (pyramiding 3000 is from floating profit)
  assert.equal(PracticeCore.deriveResumeBalance(legacy), 76500);
});

test('PracticeCore.rankPerSymbolStats sorts by net PnL, calculates win rate, PF, and normalized barPct', () => {
  const ranked = PracticeCore.rankPerSymbolStats({
    TSLA: { orders: 4, wins: 1, pnl: -6000, grossWin: 2000, grossLoss: -8000 },
    BTC: { orders: 5, wins: 4, pnl: 12000, grossWin: 14000, grossLoss: -2000 },
    NVDA: { orders: 2, wins: 2, pnl: 6000, grossWin: 6000, grossLoss: 0 },
  });
  assert.deepEqual(ranked.map(r => r.sym), ['BTC', 'NVDA', 'TSLA']);
  assert.equal(ranked[0].winRate, 80);
  assert.equal(ranked[0].pf, 7);
  assert.equal(ranked[0].barPct, 100);
  assert.equal(ranked[1].pf, null);
  assert.equal(ranked[1].barPct, 50);
  assert.equal(ranked[2].barPct, 50);
  assert.equal(ranked[2].pf, 0.25);
});

test('CryptoDrillCore portfolio serializeState/restoreState roundtrip and isValidCryptoDraft validation', () => {
  const pf = CryptoDrillCore.createPortfolio({ capital0: 100000 });
  pf.recordCurve(0, { BTC: 50000, ETH: 3000 });
  const r1 = pf.openPosition({ sym: 'BTC', tf: '1H', side: '多', price: 50000, t: 1700000000, step: 1, capital: 20000, leverage: 5, stop: 48000, tags: ['突破'] });
  assert.equal(r1.ok, true);
  pf.recordCurve(1, { BTC: 51000, ETH: 3000 });
  const r2 = pf.openPosition({ sym: 'ETH', tf: '1H', side: '空', price: 3000, t: 1700003600, step: 2, capital: 10000, leverage: 3, stop: 3150 });
  assert.equal(r2.ok, true);
  pf.closePosition(r2.pos.id, { price: 2900, t: 1700007200, step: 3, ratio: 1, reason: '止盈' });

  const snap = pf.serializeState();
  const pf2 = CryptoDrillCore.createPortfolio({ capital0: snap.capital0 });
  assert.equal(pf2.restoreState(snap), true);
  assert.equal(pf2.balance, pf.balance);
  assert.equal(pf2.positions.length, 1);
  assert.equal(pf2.closedTrades.length, 1);
  assert.equal(pf2.curve.length, pf.curve.length);
  // New open gets incremented id (no collision with restored ids 1 and 2)
  const r3 = pf2.openPosition({ sym: 'SOL', tf: '1H', side: '多', price: 100, t: 1700010800, step: 4, capital: 5000, leverage: 2, stop: 95 });
  assert.equal(r3.ok, true);
  assert.ok(r3.pos.id >= 3);

  const now = Date.now();
  const validDraft = {
    v: 1, savedAt: now, symbols: ['BTC', 'ETH'], baseTf: '1H',
    startTs: 1700000000, startEndSec: 1700003600, cursorEndSec: 1700014400, portfolio: snap,
  };
  assert.equal(CryptoDrillCore.isValidCryptoDraft(validDraft, now), true);
  assert.equal(CryptoDrillCore.isValidCryptoDraft({ ...validDraft, savedAt: now - 8 * 86400 * 1000 }, now), false);
  assert.equal(CryptoDrillCore.isValidCryptoDraft({ ...validDraft, cursorEndSec: 1699990000 }, now), false);
});

test('QuickCore.computeOpenRiskSummary classifies normal, warn, danger, unprotected, and safe locked-profit states', () => {
  // Normal 10% risk
  const s1 = QuickCore.computeOpenRiskSummary([
    { side: '多', stop: 95, entries: [{ price: 100, capital: 20000, leverage: 10 }] },
  ], 100000);
  assert.equal(s1.totalStopRiskU, 10000);
  assert.equal(s1.riskPct, 10);
  assert.equal(s1.level, 'normal');

  // Danger >= 25% risk
  const s2 = QuickCore.computeOpenRiskSummary([
    { side: '多', stop: 90, entries: [{ price: 100, capital: 30000, leverage: 10 }] },
  ], 100000);
  assert.equal(s2.totalStopRiskU, 30000);
  assert.equal(s2.level, 'danger');

  // Safe locked profit (stop moved past entry)
  const s3 = QuickCore.computeOpenRiskSummary([
    { side: '空', stop: 95, entries: [{ price: 100, capital: 20000, leverage: 5 }] },
  ], 100000);
  assert.equal(s3.totalStopRiskU, 0);
  assert.equal(s3.lockedProfitU, 5000);
  assert.equal(s3.level, 'safe');

  // Unprotected position triggers danger warning
  const s4 = QuickCore.computeOpenRiskSummary([
    { side: '多', stop: null, entries: [{ price: 100, capital: 10000, leverage: 5 }] },
  ], 100000);
  assert.equal(s4.unprotectedCount, 1);
  assert.equal(s4.level, 'danger');
});

test('MarketShared full workspace backup validator blocks tokens/secrets and merges arrays non-destructively', () => {
  assert.equal(MarketShared.isSafeBackupStorageKey('chan_journal_v1'), true);
  assert.equal(MarketShared.isSafeBackupStorageKey('chan_drawings_v2:BTC'), true);
  assert.equal(MarketShared.isSafeBackupStorageKey('chanlun.gist.sync.v1'), false);
  assert.equal(MarketShared.isSafeBackupStorageKey('__proto__'), false);
  assert.equal(MarketShared.isSafeBackupStorageKey('my_github_token'), false);

  const v = MarketShared.validateWorkspaceBackup({
    format: 'chanlun-full-backup-v1',
    version: 1,
    sessions: [{ id: 101, cond: '完成' }],
    storage: {
      chan_journal_v1: '[{"pid":1,"symbol":"BTC","entry_ts":1,"exit_ts":2,"side":"多","pnl_u":500}]',
      'chanlun.gist.sync.v1': '{"token":"ghp_SECRET"}',
      'chan_drawings_v2:BTC': '{"lines":[]}',
    },
  });
  assert.equal(v.ok, true);
  assert.equal(v.sessions.length, 1);
  assert.equal(Object.hasOwn(v.storage, 'chanlun.gist.sync.v1'), false);
  assert.equal(Object.hasOwn(v.storage, 'chan_journal_v1'), true);
  assert.equal(Object.hasOwn(v.storage, 'chan_drawings_v2:BTC'), true);

  // Merge journal preserves local rows and appends unique incoming rows
  const m = MarketShared.mergeStorageValue(
    'chan_journal_v1',
    JSON.stringify([{ pid: 1, symbol: 'BTC', entry_ts: 1, exit_ts: 2, side: '多', pnl_u: 500 }]),
    JSON.stringify([
      { pid: 1, symbol: 'BTC', entry_ts: 1, exit_ts: 2, side: '多', pnl_u: 500 },
      { pid: 2, symbol: 'ETH', entry_ts: 3, exit_ts: 4, side: '空', pnl_u: 800 },
    ]),
  );
  assert.equal(m.changed, true);
  assert.equal(JSON.parse(m.value).length, 2);

  // Non-empty non-array settings are NOT overwritten
  const m2 = MarketShared.mergeStorageValue('chan_account_v2', '{"replay":120000}', '{"replay":100000}');
  assert.equal(m2.changed, false);
});

test('HoldingCore.fromSessions extracts both new Crypto Drill sessions (with barsBySym) and legacy no-bars Crypto Drill sessions', () => {
  const baseTs = 1700000000;
  const makeBars = (p0) => Array.from({ length: 40 }, (_, i) => [baseTs + i * 3600, p0 + i, p0 + i + 5, p0 + i - 5, p0 + i + 2]);
  const pf = CryptoDrillCore.createPortfolio({ capital0: 100000 });
  const o1 = pf.openPosition({ sym: 'BTC', tf: '1H', side: '多', price: 50010, t: baseTs + 10 * 3600 + 900, step: 10, capital: 20000, leverage: 5, stop: 49500, tags: ['突破'] });
  assert.equal(o1.ok, true);
  pf.closePosition(o1.pos.id, { price: 50025, t: baseTs + 20 * 3600, step: 20, ratio: 1, reason: '止盈' });
  const o2 = pf.openPosition({ sym: 'ETH', tf: '1H', side: '空', price: 3015, t: baseTs + 15 * 3600, step: 15, capital: 10000, leverage: 3, stop: 3080 });
  assert.equal(o2.ok, true);
  pf.closePosition(o2.pos.id, { price: 3005, t: baseTs + 25 * 3600, step: 25, ratio: 1, reason: '手动平仓' });

  const newSession = pf.buildArchiveRow({
    id: 90001,
    symbols: ['BTC', 'ETH', 'SOL'],
    tf: '1H',
    startTs: baseTs + 5 * 3600,
    endTs: baseTs + 30 * 3600,
    steps: 25,
    maxSteps: 100,
    cond: '完成',
    research: { schema: 2, mode: 'crypto_intraday', tf: '1H', barsBySym: { BTC: makeBars(50000), ETH: makeBars(3000) } },
  });

  // Pack for sync should strip barsBySym cleanly
  const packed = PracticeSyncCore.packSession(newSession);
  assert.equal('barsBySym' in packed.research, false);

  const extracted = HoldingCore.fromSessions([newSession]);
  assert.equal(extracted.length, 2);
  const btcCase = extracted.find(c => c.sym === 'BTC');
  const ethCase = extracted.find(c => c.sym === 'ETH');
  assert.ok(btcCase && ethCase);
  assert.equal(btcCase.barsStatus, 'ready');
  assert.equal(btcCase.opened, baseTs + 10 * 3600); // snapped cleanly from 15m offset +900s to 1H bar open!
  assert.equal(btcCase.stop, 49500);
  assert.equal(btcCase.tag, '加密盲测');
  assert.ok(btcCase.bars.length > 20);
  assert.equal(ethCase.dir, -1);

  // Legacy Crypto Drill session with research: null (already in user's IndexedDB before today)
  const legacySession = { ...newSession, id: 90002, research: null };
  const legacyExtracted = HoldingCore.fromSessions([legacySession]);
  assert.equal(legacyExtracted.length, 2);
  assert.equal(legacyExtracted[0].barsStatus, 'none');
  assert.equal(legacyExtracted[0].cryptoDrill, true);
});
