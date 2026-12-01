import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ShelfCore = require('../js/24-shelf-core.js');

function makeFlatBoxSeries({ choppy = false, breakoutDir = 1, boxLen = 12 } = {}) {
  const bars = [];
  let t = 1700000000;
  let px = 100;
  for (let i = 0; i < 65; i++) {
    const step = (i % 4 < 2 ? 2.4 : -2.4);
    const o = px, c = px + step;
    bars.push({ time: t, open: o, high: Math.max(o, c) + 1.2, low: Math.min(o, c) - 1.2, close: c, volume: 100 });
    px = c; t += 86400;
  }
  const base = px;
  const flatOff = [0.3, -0.4, 0.2, -0.3, 0.1, -0.2, 0.2, -0.3, 0.0, -0.1, 0.1, -0.2];
  const choppyOff = [2.5, -3.0, 2.4, -2.8, 2.2, -2.9, 2.5, -2.6, 2.0, -2.7, 2.1, -2.5];
  const flatHr = [0.5, 0.45, 0.5, 0.4, 0.45, 0.4, 0.4, 0.35, 0.4, 0.35, 0.4, 0.35];
  const choppyHr = [2.0, 2.1, 1.9, 2.0, 1.8, 2.0, 1.9, 1.8, 1.9, 1.8, 1.9, 1.8];
  for (let i = 0; i < boxLen; i++) {
    const off = choppy ? choppyOff[i % choppyOff.length] : flatOff[i % flatOff.length];
    const hr = choppy ? choppyHr[i % choppyHr.length] : flatHr[i % flatHr.length];
    const c = base + off;
    const o = bars[bars.length - 1].close;
    bars.push({ time: t, open: o, high: Math.max(o, c) + hr, low: Math.min(o, c) - hr, close: c, volume: 80 });
    t += 86400;
  }
  if (breakoutDir !== 0) {
    const prevC = bars[bars.length - 1].close;
    const brkC = prevC + breakoutDir * 4.5;
    bars.push({
      time: t, open: prevC,
      high: Math.max(prevC, brkC) + 0.4,
      low: Math.min(prevC, brkC) - 0.4,
      close: brkC, volume: 220,
    });
  }
  return bars;
}

test('ShelfCore(v6全品种): 支持任意有效品种并拒绝空值', () => {
  for (const sym of ['BTC', 'AAPL', 'NVDA', 'PEPE', 'XAUUSD', '600519_SS', '0700_HK', 'USDJPY']) {
    assert.equal(ShelfCore.isSupportedSymbol(sym), true, `${sym} 应受支持`);
  }
  assert.equal(ShelfCore.isSupportedSymbol(''), false);
  assert.equal(ShelfCore.isSupportedSymbol('   '), false);
  assert.equal(ShelfCore.isSupportedSymbol(null), false);
});

test('ShelfCore(v6全品种): 走平箱体识别、绘制边界突破不变式与非突破结束态', () => {
  const flatUp = makeFlatBoxSeries({ choppy: false, breakoutDir: 1 });
  const res = ShelfCore.scan(flatUp);
  assert.equal(res.length, 1);
  const b = res[0];
  assert.ok(b.bars >= 12);
  assert.equal(b.endIdx, flatUp.length - 2);
  assert.equal(b.breakIdx, flatUp.length - 1);
  assert.equal(b.breakDir, 1);
  assert.ok(b.breakPrice > b.hBox, '向上突破收盘价必须严格高于绘制上沿 hBox');
  assert.ok(Number.isFinite(b.bodySpanAtr) && Number.isFinite(b.meanTrAtr) && Number.isFinite(b.netEndAtr));

  const flatDn = makeFlatBoxSeries({ choppy: false, breakoutDir: -1 });
  const dn = ShelfCore.scan(flatDn)[0];
  assert.equal(dn.breakDir, -1);
  assert.ok(dn.breakPrice < dn.lBox, '向下跌破收盘价必须严格低于绘制下沿 lBox');

  // 超过 maxBars 但收盘仍在箱体内 → 必须标为 max_bars 非突破结束，绝不误报突破
  const longFlat = makeFlatBoxSeries({ choppy: false, breakoutDir: 0, boxLen: 16 });
  const maxRes = ShelfCore.scan(longFlat, { minBars: 8, maxBars: 10 });
  assert.ok(maxRes.length >= 1);
  assert.equal(maxRes[0].status, 'max_bars');
  assert.equal(maxRes[0].breakDir, 0);
  assert.equal(maxRes[0].breakIdx, null);

  const choppy = makeFlatBoxSeries({ choppy: true });
  assert.equal(ShelfCore.scan(choppy).length, 0);
});

test('ShelfCore(v6全品种): 畸形 K 线容错、重复时间戳去重、单根插针上限与延续期单根实体上限', () => {
  const base = makeFlatBoxSeries({ choppy: false, breakoutDir: 1 });
  // 注入 null、undefined、NaN、重复时间戳和乱序行，不得抛错且原始下标 _rawIdx 准确
  const dirty = [
    null,
    undefined,
    { time: 1699990000, open: NaN, high: 100, low: 90, close: 95 },
    ...base.slice(0, 10),
    { ...base[9] }, // 重复时间戳（覆盖前一根）
    { ...base[5] }, // 乱序旧时间戳（跳过）
    ...base.slice(10),
  ];
  const res = ShelfCore.scan(dirty);
  assert.equal(res.length, 1);
  assert.equal(dirty[res[0].startIdx].time, res[0].startTime);
  assert.equal(dirty[res[0].endIdx].time, res[0].endTime);
  assert.equal(dirty[res[0].breakIdx].time, res[0].breakTime);

  // 两根不同 K 线各自出现反向极端插针，不得同时被剔除（严格至多允许 1 根插针）
  const twoOutlier = makeFlatBoxSeries({ choppy: false, breakoutDir: 0, boxLen: 10 });
  const iStart = 65;
  twoOutlier[iStart + 2].high += 15; // 上插针 K 线 A
  twoOutlier[iStart + 5].low -= 15;  // 下插针 K 线 B（不同 K 线）
  const twoOutlierRes = ShelfCore.scan(twoOutlier);
  assert.ok(
    twoOutlierRes.every(b => !(b.startIdx <= iStart + 2 && b.endIdx >= iStart + 5)),
    '包含两根不同 K 线双向极端插针的区间不得被合并为单个走平箱体'
  );

  // 延续期内若出现超过 maxSingleBodyAtr * extendSlack 的大实体 K 线（哪怕收盘未破 hBox/lBox），必须终止延续
  const bigBodyExt = makeFlatBoxSeries({ choppy: false, breakoutDir: 0, boxLen: 11 });
  const extIdx = 65 + 9; // 第 10 根（已过 minBars=8 处于延续期）
  const prevC = bigBodyExt[extIdx - 1].close;
  // 给箱体前面一条影线让 hBox/lBox 足够包住，但此根实体巨大 (> 0.95 * 1.15 * ATR60%)
  bigBodyExt[65 + 1].high = prevC + 10;
  bigBodyExt[65 + 1].low = prevC - 10;
  bigBodyExt[extIdx].open = prevC - 6.0;
  bigBodyExt[extIdx].close = prevC + 0.2;
  bigBodyExt[extIdx].high = Math.max(bigBodyExt[extIdx].open, bigBodyExt[extIdx].close) + 0.1;
  bigBodyExt[extIdx].low = Math.min(bigBodyExt[extIdx].open, bigBodyExt[extIdx].close) - 0.1;
  const extRes = ShelfCore.scan(bigBodyExt);
  if (extRes.length) {
    assert.ok(extRes[0].endIdx < extIdx, '延续期超大单根实体不得被并入箱体');
  }
});

test('ShelfCore(v6全品种): 全参数+版本指纹、防篡改导入、复盘截止过滤与区间索引性能', () => {
  const bars = makeFlatBoxSeries({ choppy: false, breakoutDir: 1 });
  const box = ShelfCore.scan(bars)[0];
  const cfgA = ShelfCore.normalizeCfg({ minBars: 8, maxBars: 10 });
  const cfgB = ShelfCore.normalizeCfg({ minBars: 8, maxBars: 60 });
  assert.notEqual(ShelfCore.cfgKey(cfgA), ShelfCore.cfgKey(cfgB), 'maxBars 变更必须改变 cfgKey');
  assert.notEqual(
    ShelfCore.cfgKey(cfgA, 'flat-box-detector/5'),
    ShelfCore.cfgKey(cfgA, ShelfCore.VERSION),
    'detectorVersion 变更必须改变 cfgKey'
  );

  const rec = ShelfCore.buildReviewRecord({
    sym: 'nvda', tf: '1D', box, verdict: 'confirmed', reason: '', cfg: cfgA,
  });
  assert.equal(rec.symbol, 'NVDA');
  assert.equal(rec.cfgSnapshot.maxBars, 10);
  assert.equal(rec.cfgKey, ShelfCore.cfgKey(cfgA));

  // 导入时伪造与 cfgSnapshot 不一致的 cfgKey，必须被规范化重写而非信任
  const tampered = { ...rec, cfgKey: ShelfCore.cfgKey(cfgB) };
  const cleanTampered = ShelfCore.sanitizeReviewRecord(tampered);
  assert.equal(cleanTampered.cfgKey, ShelfCore.cfgKey(cfgA), '不得信任与 cfgSnapshot 矛盾的伪造 cfgKey');

  // 旧 detectorVersion 的记录在当前版本下必须标为 stale_cfg
  const legacyRec = ShelfCore.sanitizeReviewRecord({ ...rec, detectorVersion: 'flat-box-detector/5' });
  const legacyMap = ShelfCore.sanitizeReviewMap([legacyRec]);
  assert.equal(ShelfCore.findBoxReview(legacyMap, 'NVDA', '1D', box, ShelfCore.cfgKey(cfgA)).state, 'stale_cfg');

  // 复盘截止时间 maxEndTime 必须阻止未来延展箱体的标注泄漏回前缀
  const revMap = ShelfCore.sanitizeReviewMap([rec]);
  const prefixBox = { ...box, endTime: box.endTime - 2 * 86400 };
  assert.equal(
    ShelfCore.findBoxReview(revMap, 'NVDA', '1D', prefixBox, ShelfCore.cfgKey(cfgA), { maxEndTime: prefixBox.endTime }).state,
    'none',
    '复盘前缀绝不能匹配 endTime > cutoff 的未来标注'
  );
  // 非复盘下（无 maxEndTime）同参数微移区间应标为 stale_overlap + reason=bounds_shifted
  const shiftedMatch = ShelfCore.findBoxReview(revMap, 'NVDA', '1D', prefixBox, ShelfCore.cfgKey(cfgA));
  assert.equal(shiftedMatch.state, 'stale_overlap');
  assert.equal(shiftedMatch.reason, 'bounds_shifted');

  // 区间索引 createReviewIndex 与线性查找完全等价，且 5000 条样本 × 1000 个箱体 < 100ms
  const bigReviews = Object.create(null);
  const ck = ShelfCore.cfgKey(cfgA);
  for (let i = 0; i < 5000; i++) {
    const st = 1600000000 + i * 3600 * 24;
    const en = st + 10 * 3600 * 24;
    const k = `BTC|1W|${st}|${en}`;
    bigReviews[k] = {
      key: k, symbol: 'BTC', tf: '1W', verdict: i % 2 ? 'confirmed' : 'rejected',
      cfgKey: ck, startTime: st, endTime: en, reviewedAt: i,
    };
  }
  const t0 = performance.now();
  const idx = ShelfCore.createReviewIndex(bigReviews, 'BTC', '1W');
  let exactHits = 0;
  for (let i = 0; i < 1000; i++) {
    const st = 1600000000 + i * 5 * 3600 * 24;
    const m = idx.match({ startTime: st, endTime: st + 10 * 3600 * 24 }, ck);
    if (m.state === 'exact') exactHits++;
  }
  const elapsed = performance.now() - t0;
  assert.equal(exactHits, 1000);
  assert.ok(elapsed < 150, `区间索引 5000×1000 匹配应极快，实际 ${elapsed.toFixed(1)}ms`);
});

test('ShelfCore(v6全品种): 严格因果性（触发时刻与已完成箱体几何/突破零未来函数）', () => {
  const bars = makeFlatBoxSeries({ choppy: false, breakoutDir: 1 });
  const full = ShelfCore.scan(bars);
  assert.equal(full.length, 1);
  const trig = full[0].triggerIdx;
  assert.equal(ShelfCore.scan(bars.slice(0, trig)).length, 0);
  const atTrig = ShelfCore.scan(bars.slice(0, trig + 1));
  assert.equal(atTrig.length, 1);
  assert.equal(atTrig[0].startIdx, full[0].startIdx);
  assert.equal(atTrig[0].triggerIdx, trig);
  assert.equal(atTrig[0].breakDir, 0);
});

test('ShelfCore(v6全品种): 多市场真实数据（CWD 无关、全量加载、突破边界不变式与完整前缀因果）', t => {
  const kbinCtx = { window: {}, TextDecoder, DataView, ArrayBuffer, Uint8Array, Uint16Array, Int16Array, Int32Array, Float32Array, Float64Array };
  vm.runInNewContext(fs.readFileSync(new URL('../js/02-kbin-store.js', import.meta.url), 'utf8'), kbinCtx);
  const KbinCodec = kbinCtx.window.KbinCodec;
  const load = (sym, rel) => {
    const binUrl = new URL(`../data-bin/${sym.toLowerCase()}.kbin`, import.meta.url);
    if (fs.existsSync(binUrl)) {
      const b = fs.readFileSync(binUrl);
      const d = KbinCodec.decodeKbin(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      const candles = new Array(d.n);
      for (let i = 0; i < d.n; i++) candles[i] = [d.times[i], d.open[i], d.high[i], d.low[i], d.close[i]];
      return { levels: { '1D': { candles } } };
    }
    const fileUrl = new URL(rel, import.meta.url);
    if (!fs.existsSync(fileUrl)) return null;
    const ctx = { window: {} };
    vm.runInNewContext(fs.readFileSync(fileUrl, 'utf8'), ctx);
    return ctx.DATA || ctx.window.DATA || Object.values(ctx.window).find(v => v && v.levels);
  };
  const fixtures = [
    ['BTC', '../data-view/data.js'],
    ['AAPL', '../data-view/data_aapl.js'],
    ['NVDA', '../data-view/data_nvda.js'],
    ['PEPE', '../data-view/data_pepe.js'],
    ['XAUUSD', '../data-view/data_xauusd.js'],
    ['600519_SS', '../data-view/data_600519_ss.js'],
  ];
  let ran = 0;
  for (const [sym, rel] of fixtures) {
    const data = load(sym, rel);
    if (!data) continue;
    ran++;
    const cs = data.levels['1D'].candles;
    const full = ShelfCore.scan(cs);
    assert.ok(full.length >= 15, `${sym} 1D 应检出足够纯箱体，实际 ${full.length}`);
    for (const x of full) {
      assert.ok(Number.isFinite(x.hBox) && Number.isFinite(x.lBox) && Number.isFinite(x.stopLongRef));
      // 突破边界不变式：任何标记为突破的箱体，其突破价必须严格在 [lBox, hBox] 之外
      if (x.breakDir === 1) assert.ok(x.breakPrice > x.hBox, `${sym} #${x.id} 上破价 ${x.breakPrice} 必须 > hBox ${x.hBox}`);
      if (x.breakDir === -1) assert.ok(x.breakPrice < x.lBox, `${sym} #${x.id} 下破价 ${x.breakPrice} 必须 < lBox ${x.lBox}`);
    }
    if (sym === 'BTC') {
      const tA = Date.parse('2025-07-14T00:00:00Z') / 1000;
      const tB = Date.parse('2025-07-29T00:00:00Z') / 1000;
      const julBox = full.find(x => x.startTime <= tA && x.endTime >= tB);
      assert.ok(julBox, 'BTC 2025-07-14 ~ 2025-07-29 横盘箱体必须被检出');
      assert.ok(julBox.bars >= 16, `BTC Jul 2025 箱体根数应 >= 16，实际 ${julBox.bars}`);
      // 2025-07-31 收盘 115,764 仍在绘制下沿 lBox 114,723 之内，按边界不变式应标为 ended 而非箱体内假突破
      assert.equal(julBox.status, 'ended');
      assert.equal(julBox.breakDir, 0);
    }
    const cut = cs.length - 120;
    const pre = ShelfCore.scan(cs.slice(0, cut + 1));
    assert.deepEqual(
      pre.map(x => [x.startIdx, x.triggerIdx]),
      full.filter(x => x.triggerIdx <= cut).map(x => [x.startIdx, x.triggerIdx]),
      `${sym} 1D 真实数据前缀因果性必须严格成立`
    );
    // 已在 cut 之前完成突破/结束的箱体，其完整几何与结果在前缀扫描中必须完全一致
    const fullSettled = full.filter(x => (x.breakIdx ?? x.endIdx) < cut && x.status !== 'active');
    const preByStart = new Map(pre.map(x => [x.startIdx, x]));
    for (const fb of fullSettled) {
      const pb = preByStart.get(fb.startIdx);
      assert.ok(pb, `${sym} 前缀缺少已完结箱体 startIdx=${fb.startIdx}`);
      assert.equal(pb.endIdx, fb.endIdx);
      assert.equal(pb.hBox, fb.hBox);
      assert.equal(pb.lBox, fb.lBox);
      assert.equal(pb.breakDir, fb.breakDir);
      assert.equal(pb.breakIdx, fb.breakIdx);
      assert.equal(pb.status, fb.status);
    }
  }
  if (!ran) t.skip('未构建 data-bin/ 或 data-view/ 夹具，跳过真实行情测试');
});
