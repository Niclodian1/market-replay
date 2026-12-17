import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Q from '../js/qbank-core.js';
import H from '../js/holding-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');

function genTrendBars(n, startPrice, stepPct, startTs = 1700000000, dtSec = 900) {
  const bars = [];
  let p = startPrice;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 4) * 0.004;
    const o = p;
    const c = o * (1 + stepPct + wave);
    const hi = Math.max(o, c) * 1.005;
    const lo = Math.min(o, c) * 0.995;
    bars.push([startTs + i * dtSec, o, hi, lo, c]);
    p = c;
  }
  return bars;
}

test('strict causality: mutating future bars never changes entry features for live or practice cases', () => {
  // Practice case
  const bars = genTrendBars(200, 100, 0.002, 1700000000, 86400);
  const entryIdx = 140;
  const p1 = H.normalize({
    source: 'practice', id: 'pr-causality-1', sym: 'BTC', tf: '1D',
    opened: bars[entryIdx][0], closed: bars[entryIdx + 20][0],
    avg: bars[entryIdx][4], exit: bars[entryIdx + 20][4], dir: 1, pnl: 500, bars,
  });
  const mutatedBars = bars.map((b, i) => i > entryIdx ? [b[0], b[1] * 5, b[2] * 6, b[3] * 4, b[4] * 5] : [...b]);
  const p2 = { ...p1, bars: mutatedBars };
  assert.deepEqual(Q.caseFeatures(p1), Q.caseFeatures(p2));

  // Live case (1m minutes)
  const mins = genTrendBars(6000, 50, -0.0001, 1700000000, 60);
  const openTs = mins[4000][0] + 25;
  const closeTs = mins[4600][0];
  const l1 = H.normalize({
    source: 'live', sym: 'SOLUSDT', dir: -1, opened: openTs, closed: closeTs,
    avg: mins[4000][4], exit: mins[4600][4], qty: 10, pnl: 120, minutes: mins,
  });
  const mutatedMins = mins.map(b => b[0] >= Math.floor(openTs / 900) * 900 ? [b[0], b[1] * 3, b[2] * 3.5, b[3] * 2.5, b[4] * 3] : [...b]);
  const l2 = { ...l1, minutes: mutatedMins };
  assert.deepEqual(Q.caseFeatures(l1), Q.caseFeatures(l2));
});

test('scale invariance: 100x price scaling produces identical fingerprint and 100% similarity', () => {
  const bars1 = genTrendBars(150, 60, 0.0025);
  const bars2 = bars1.map(([t, o, h, l, c]) => [t, o * 100, h * 100, l * 100, c * 100]);
  const f1 = Q.extractFeatures(bars1, 1);
  const f2 = Q.extractFeatures(bars2, 1);
  assert.ok(f1 && f2);
  assert.equal(f1.ma120dir, f2.ma120dir);
  assert.equal(f1.pricepos, f2.pricepos);
  assert.equal(f1.maAlign, f2.maAlign);
  assert.deepEqual(f1.autoLabels, f2.autoLabels);
  const sim = Q.similarity(f1, f2);
  assert.equal(sim.score, 100);
});

test('RAG similarity ranks matching pattern higher, excludes pending practice and blind self-window', () => {
  const upBars = genTrendBars(160, 100, 0.003, 1700000000, 86400);
  const upBars2 = genTrendBars(160, 5000, 0.0031, 1720000000, 86400);
  const dnBars = genTrendBars(160, 100, -0.003, 1730000000, 86400);

  const cUpApproved = H.normalize({
    source: 'practice', id: 'pr-up-1', sym: 'ETH', tf: '1D',
    opened: upBars2[140][0], closed: upBars2[150][0],
    avg: upBars2[140][4], exit: upBars2[150][4], dir: 1, plan: 100, pnl: 250, bars: upBars2,
  });
  const cUpPending = H.normalize({
    source: 'practice', id: 'pr-up-pending', sym: 'SOL', tf: '1D',
    opened: upBars2[138][0], closed: upBars2[148][0],
    avg: upBars2[138][4], exit: upBars2[148][4], dir: 1, plan: 100, pnl: 300, bars: upBars2,
  });
  const cDnApproved = H.normalize({
    source: 'practice', id: 'pr-dn-1', sym: 'NVDA', tf: '1D',
    opened: dnBars[140][0], closed: dnBars[150][0],
    avg: dnBars[140][4], exit: dnBars[150][4], dir: 1, plan: 100, pnl: -100, bars: dnBars,
  });
  const cSelfBlind = H.normalize({
    source: 'practice', id: 'pr-self', sym: 'BTC', tf: '1D',
    opened: upBars[140][0], closed: upBars[150][0],
    avg: upBars[140][4], exit: upBars[150][4], dir: 1, plan: 100, pnl: 400, bars: upBars,
  });

  const progress = {
    curation: { 'pr-up-1': 'approved', 'pr-dn-1': 'approved', 'pr-self': 'approved' },
    notes: { 'pr-dn-1': { quality: 'bad_loss', reflection: { nextAction: '下跌趋势不要接飞刀' } } },
  };

  const res = Q.searchSimilar(upBars.slice(0, 141), [cUpApproved, cUpPending, cDnApproved, cSelfBlind], {
    dir: 1,
    progress,
    excludeSym: 'BTC',
    excludeTs: upBars[140][0],
    minScore: 0,
  });

  // Pending case & blind self-window must be excluded
  assert.equal(res.poolSize, 2);
  assert.deepEqual(res.matches.map(m => m.case.id), ['pr-up-1', 'pr-dn-1']);
  assert.ok(res.matches[0].score > res.matches[1].score + 20);
  assert.equal(res.summary.wins, 1);
  assert.equal(res.summary.losses, 1);
  assert.equal(res.summary.winRate, 0.5);
  assert.equal(res.summary.avgR, 0.75);
  assert.equal(res.summary.payoffR, 2.5);
  assert.equal(res.summary.warnings.length, 1);
  assert.match(res.summary.warnings[0].text, /接飞刀/);
});

test('curation gatekeeper and high-value practice candidate scoring', () => {
  const bars = genTrendBars(140, 100, 0.001, 1700000000, 86400);
  const live = { source: 'live', id: 'live-BTCUSDT-1-1' };
  const prPlain = { source: 'practice', id: 'pr-plain', pnl: 200, plan: 1000, legs: [{}, {}] };
  const prHot = {
    source: 'practice', id: 'pr-hot', pnl: -150, plan: 100, rFinal: -1.5, maxR: 2.2,
    flagged: true, entryTags: ['均线突破(MA20)'], legs: [{}, {}, {}],
  };

  assert.equal(Q.curationStatus(live, {}), 'approved');
  assert.equal(Q.curationStatus(prPlain, {}), 'pending');
  assert.equal(Q.curationStatus(prPlain, { curation: { 'pr-plain': 'approved' } }), 'approved');
  assert.equal(Q.curationStatus(prPlain, { curation: { 'pr-plain': 'skipped' } }), 'skipped');
  assert.equal(Q.curationStatus(prPlain, { notes: { 'pr-plain': { tag: '高价值复盘' } } }), 'approved');

  const sPlain = Q.scorePracticeCandidate(prPlain);
  const sHot = Q.scorePracticeCandidate(prHot);
  assert.equal(sPlain.recommended, false);
  assert.equal(sHot.recommended, true);
  assert.ok(sHot.score >= 100);
  assert.ok(sHot.badges.some(b => b.text.includes('错题局')));
  assert.ok(sHot.badges.some(b => b.text.includes('浮盈大回吐')));
});

test('computeStats separates live/practice PnL, buckets by quality/env/signal and checklist violations', () => {
  const upBars = genTrendBars(150, 100, 0.002, 1700000000, 86400);
  const mins = genTrendBars(5000, 50, -0.0001, 1700000000, 60);
  const liveLoss = H.normalize({
    source: 'live', sym: 'SOLUSDT', dir: -1, opened: mins[4000][0], closed: mins[4200][0],
    avg: mins[4000][4], exit: mins[4200][4], qty: 20, pnl: -200, plan: 100, tag: '典型错误', minutes: mins,
  });
  const prWin = H.normalize({
    source: 'practice', id: 'pr-stat-1', sym: 'BTC', tf: '1D',
    opened: upBars[135][0], closed: upBars[145][0],
    avg: upBars[135][4], exit: upBars[145][4], dir: 1, pnl: 15000, plan: 5000,
    entryTags: ['均线突破(MA20)'], bars: upBars,
  });
  const prPending = { ...prWin, id: 'pr-stat-pending', pnl: -99999 };

  const progress = {
    curation: { 'pr-stat-1': 'approved' },
    notes: {
      [liveLoss.id]: {
        quality: 'bad_loss',
        checklist: { emotion: true, cooldown: false, sizing: false },
        orderflow: { mood: 2, spotCvd: '背离' },
        reflection: { good: '及时记录', problem: '未过冷静期', nextAction: '止损后空仓1小时' },
      },
      'pr-stat-1': { quality: 'good_win', tag: '精选练习' },
    },
  };

  const st = Q.computeStats([liveLoss, prWin, prPending], progress);
  assert.equal(st.overall.total, 2);
  assert.equal(st.overall.wins, 1);
  assert.equal(st.overall.losses, 1);
  assert.equal(st.overall.winRate, 0.5);
  assert.equal(st.overall.livePnl, -200);
  assert.equal(st.overall.practicePnl, 15000);
  assert.equal(st.liveCheckedCount, 1);
  assert.equal(st.liveCompliantCount, 0);
  assert.equal(st.byChecklistViolation.length, 2);
  assert.ok(st.bySignal.some(r => r.key === '均线突破' && r.wins === 1));

  const md = Q.buildLiveMarkdown(liveLoss, progress.notes[liveLoss.id], Q.caseFeatures(liveLoss));
  assert.match(md, /SOLUSDT 空单/);
  assert.match(md, /逻辑错 \+ 亏钱/);
  assert.match(md, /止损后空仓1小时/);
  const ai = Q.buildAiReviewPrompt(liveLoss, progress.notes[liveLoss.id], Q.caseFeatures(liveLoss));
  assert.match(ai, /订单流（OI/);
});

test('local private trading-zzy/复盘案例.json smoke check (skipped if absent)', () => {
  const libPath = path.join(ROOT, 'trading-zzy/复盘案例.json');
  if (!fs.existsSync(libPath)) return;
  const doc = JSON.parse(fs.readFileSync(libPath, 'utf8'));
  const liveCases = doc.cases.map(H.normalize);
  const prCases = H.fromSessions(doc.sessions || []);
  assert.ok(liveCases.length > 0);
  assert.ok(Array.isArray(prCases));

  for (const c of liveCases) {
    const f = Q.caseFeatures(c);
    assert.ok(f && f.barCount >= 200, `${c.id} should have >=200 15m pre-entry bars`);
    assert.ok(f.ma120dir && f.pricepos, `${c.id} should have MA120 env`);
  }

  // Cross-matching first live case against remaining live cases works
  if (liveCases.length > 1) {
    const res = Q.searchSimilar(Q.extractEntryBars(liveCases[0]), liveCases, {
      dir: 0, excludeId: liveCases[0].id, minScore: 0,
    });
    assert.equal(res.poolSize, liveCases.length - 1);
    assert.equal(res.matches.length, liveCases.length - 1);
    assert.ok(res.matches[0].score >= res.matches.at(-1).score);
  }

  // Practice sessions yield high-value recommended candidates
  const scored = prCases.map(c => Q.scorePracticeCandidate(c));
  assert.ok(scored.some(s => s.recommended), 'should detect high-value practice candidates');
});

test('online bounded window strictly limits fetch to ±200 bars around [opened, closed] and supports 15m live cases', async () => {
  const openBucket = 1760000400; // divisible by 900
  const opened = openBucket + 123;
  const closeBucket = openBucket + 10 * 900;
  const closed = closeBucket + 45;
  const win = Q.computeOnlineWindow(opened, closed, 900, 200);
  assert.equal(win.openBucket, openBucket);
  assert.equal(win.closeBucket, closeBucket);
  assert.equal(win.loSec, openBucket - 200 * 900);
  assert.equal(win.hiSec, closeBucket + 200 * 900);

  // Mock Binance returning bars including out-of-window bars; fetcher must pass exact startTime/endTime and trim strictly
  const seenUrls = [];
  const allMockBars = genTrendBars(460, 60, 0.001, win.loSec - 20 * 900, 900);
  const mockFetch = async (url) => {
    seenUrls.push(url);
    return {
      ok: true,
      async json() {
        return allMockBars.map(b => [b[0] * 1000, String(b[1]), String(b[2]), String(b[3]), String(b[4])]);
      },
    };
  };
  const fetched = await Q.fetchOnlineTradeBars('SOLUSDT', opened, closed, { padBars: 200, fetchFn: mockFetch });
  assert.equal(seenUrls.length, 1);
  assert.match(seenUrls[0], new RegExp(`startTime=${win.loSec * 1000}`));
  assert.match(seenUrls[0], new RegExp(`endTime=${win.hiSec * 1000}`));
  assert.equal(fetched.dataSource, 'binance-data-api-15m');
  assert.equal(fetched.bars[0][0], win.loSec);
  assert.equal(fetched.bars.at(-1)[0], win.hiSec);
  assert.equal(fetched.bars.length, 411); // 200 before + 11 during + 200 after

  // Verify 15m online live case works with normalize, exercise (zero lookahead), and strict causality
  const live15 = H.normalize({
    source: 'live', sym: 'SOLUSDT', dir: 1, opened, closed,
    avg: 62, exit: 65, qty: 10, pnl: 30, bars: fetched.bars, dataSource: fetched.dataSource,
  });
  const ex = H.exercise(live15);
  assert.equal(ex.past.length, 200);
  assert.equal(ex.start, openBucket + 900);
  assert.equal(ex.future.length, 96);
  const f1 = Q.caseFeatures(live15);
  assert.equal(f1.barCount, 200);
  const mutated = {
    ...live15,
    bars: live15.bars.map(b => b[0] >= openBucket ? [b[0], b[1] * 4, b[2] * 5, b[3] * 3, b[4] * 4] : [...b]),
  };
  assert.deepEqual(f1, Q.caseFeatures(mutated));

  // Verify OKX USDT-SWAP fallback when Binance returns 404
  const okxUrls = [];
  const fallbackFetch = async (url) => {
    okxUrls.push(url);
    if (url.includes('binance')) return { ok: false, status: 400 };
    const afterSec = Math.floor(Number(new URL(url).searchParams.get('after')) / 1000);
    const slice = fetched.bars.filter(b => b[0] < afterSec).slice(-100).reverse();
    return {
      ok: true,
      async json() {
        return { code: '0', data: slice.map(b => [String(b[0] * 1000), String(b[1]), String(b[2]), String(b[3]), String(b[4])]) };
      },
    };
  };
  const okxFetched = await Q.fetchOnlineTradeBars('HYPEUSDT', opened, closed, { padBars: 200, fetchFn: fallbackFetch });
  assert.equal(okxFetched.dataSource, 'okx-swap-15m');
  assert.ok(okxUrls.some(u => u.includes('HYPE-USDT-SWAP')));
  assert.equal(okxFetched.bars[0][0], win.loSec);
  assert.equal(okxFetched.bars.at(-1)[0], win.hiSec);
});
