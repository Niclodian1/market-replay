import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ReplayHud from '../js/27-replay-hud.js';
import kbinMod from '../js/02-kbin-store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '..');

function makeBars(closes, startUtc = Date.UTC(2024, 0, 1) / 1000, stepSec = 86400) {
  return closes.map((c, i) => ({
    time: startUtc + i * stepSec,
    open: c * 0.995,
    high: c * 1.01,
    low: c * 0.99,
    close: c,
  }));
}

test('ReplayHud: 加密市场品种识别准确，排除美股/A股/港股/贵金属/指数', () => {
  for (const s of ['BTC', 'ETH', 'SOL', 'PEPE', 'HYPE', 'btc']) {
    assert.equal(ReplayHud.isCryptoSymbol(s), true, `${s} 应识别为加密品种`);
  }
  for (const s of ['NVDA', 'SPX', 'NDX', 'XAUUSD', 'TLT', 'USDJPY', '0700_HK', '600519_SS', '']) {
    assert.equal(ReplayHud.isCryptoSymbol(s), false, `${s} 不应识别为加密品种`);
  }
});

test('ReplayHud: fngAt 严格因果、支持缺口回退并正确计算 1日/7日变化与 5 档情绪', () => {
  const mockFng = {
    '2024-10-18': 70,
    '2024-10-19': 72,
    '2024-10-20': 73,
    '2024-10-21': 72,
    '2024-10-22': 70,
    '2024-10-23': 65,
    '2024-10-24': 50,
    '2024-10-25': 20, // 极度恐慌
    // 2024-10-26 缺口
    '2024-10-27': 82, // 极度贪婪（未来值）
  };

  // 早于首日绝不泄露未来
  const before = ReplayHud.fngAt(Date.UTC(2024, 9, 17) / 1000, mockFng);
  assert.equal(before, null);

  // 正常当日：极度恐慌 + 较前日/7日变化 + 7日均值
  const on25 = ReplayHud.fngAt(Date.UTC(2024, 9, 25) / 1000, mockFng);
  assert.equal(on25.value, 20);
  assert.equal(on25.label, '极度恐慌');
  assert.equal(on25.cls, 'fgi-efear');
  assert.equal(on25.ymd, '2024-10-25');
  assert.equal(on25.staleDays, 0);
  assert.equal(on25.d1, -30); // 20 - 50
  assert.equal(on25.d7, -50); // 20 - 70 (10-18)
  assert.equal(on25.avg7, +((72 + 73 + 72 + 70 + 65 + 50 + 20) / 7).toFixed(1));

  // 2024-10-26 缺口：严格向前回退至 10-25（值为 20），绝不提前读取 10-27 的 82！
  const on26 = ReplayHud.fngAt(Date.UTC(2024, 9, 26) / 1000, mockFng);
  assert.equal(on26.value, 20);
  assert.equal(on26.ymd, '2024-10-25');
  assert.equal(on26.staleDays, 1);

  // 2024-10-27：极度贪婪
  const on27 = ReplayHud.fngAt(Date.UTC(2024, 9, 27) / 1000, mockFng);
  assert.equal(on27.value, 82);
  assert.equal(on27.label, '极度贪婪');
  assert.equal(on27.cls, 'fgi-egreed');

  // 超过 maxStaleDays 视为过期返回 null
  const tooStale = ReplayHud.fngAt(Date.UTC(2024, 10, 10) / 1000, mockFng);
  assert.equal(tooStale, null);
});

test('ReplayHud: maDeviationAt 严格前缀因果（篡改未来 K 线不影响结果）且与独立复算一致', () => {
  const closes = [];
  for (let i = 0; i < 160; i++) {
    closes.push(100 + i * 0.4 + Math.sin(i / 6) * 4);
  }
  const bars = makeBars(closes);
  const targetIdx = 130;

  const snap1 = ReplayHud.maDeviationAt(bars, targetIdx, { tf: '1D', extraPeriods: [10, 30] });

  // 极端篡改 targetIdx 之后的所有未来 K 线
  const mutated = bars.map((b, i) => (i > targetIdx ? { ...b, close: b.close * 99 + 1e6 } : { ...b }));
  const snap2 = ReplayHud.maDeviationAt(mutated, targetIdx, { tf: '1D', extraPeriods: [10, 30] });

  assert.equal(snap1.b20, snap2.b20);
  assert.equal(snap1.b60, snap2.b60);
  assert.equal(snap1.b120, snap2.b120);
  assert.equal(snap1.p20, snap2.p20);
  assert.deepEqual(snap1.extras, snap2.extras);

  // 独立复算 MA20 / MA60 / MA120
  const avg = (p) => closes.slice(targetIdx - p + 1, targetIdx + 1).reduce((a, b) => a + b, 0) / p;
  const c = closes[targetIdx];
  assert.ok(Math.abs(snap1.ma20 - avg(20)) < 1e-9);
  assert.ok(Math.abs(snap1.ma60 - avg(60)) < 1e-9);
  assert.ok(Math.abs(snap1.ma120 - avg(120)) < 1e-9);
  assert.ok(Math.abs(snap1.b20 - (c / avg(20) - 1) * 100) < 1e-9);
  assert.equal(snap1.extras.length, 2);
  assert.equal(snap1.extras[0].period, 10);
  assert.ok(Math.abs(snap1.extras[0].ma - avg(10)) < 1e-9);

  // 短历史边界：<20 根无 b20；25 根有 b20 但样本不足不误报 p20
  const short10 = ReplayHud.maDeviationAt(bars.slice(0, 10), 9, { tf: '1D' });
  assert.equal(short10.b20, null);
  const short25 = ReplayHud.maDeviationAt(bars.slice(0, 25), 24, { tf: '1D' });
  assert.ok(Number.isFinite(short25.b20));
  assert.equal(short25.p20, null);
});

test('ReplayHud: evaluateMaAdvice 完整覆盖 7 大偏离区间、低波分位、持仓与 FGI 情绪共振', () => {
  // 1) 二档减仓 (>= +30%)
  const r2 = ReplayHud.evaluateMaAdvice({ b20: 32.5, b60: 45, b120: 60, p20: 0.995, ma20Slope5: 3 }, {
    posSide: '多',
    fgi: { value: 86, label: '极度贪婪' },
  });
  assert.equal(r2.zone, 'reduce2');
  assert.match(r2.shortTag, /二档减1\/3/);
  assert.match(r2.openAdvice, /严禁追多/);
  assert.match(r2.reduceAdvice, /再减 1\/3/);
  assert.match(r2.posNote, /当前持多/);
  assert.match(r2.fgiResonance, /情绪共振/);

  // 2) 一档减仓：MA60 < 30 -> 减1/3；MA60 >= 30 -> 减半
  const r1a = ReplayHud.evaluateMaAdvice({ b20: 21.5, b60: 18, b120: 25, p20: 0.96, ma20Slope5: 2 });
  assert.equal(r1a.zone, 'reduce1');
  assert.match(r1a.shortTag, /一档减1\/3/);
  const r1b = ReplayHud.evaluateMaAdvice({ b20: 21.5, b60: 34, b120: 40, p20: 0.98, ma20Slope5: 2 });
  assert.equal(r1b.zone, 'reduce1');
  assert.match(r1b.shortTag, /一档减半/);

  // 3) 低波品种（如 SPX）：绝对值仅 +4.2% 但分位 P98 -> 仍正确触发一档减仓而非误判黄金开仓区！
  const spxHot = ReplayHud.evaluateMaAdvice({ b20: 4.2, b60: 7, b120: 10, p20: 0.98, ma20Slope5: 1 });
  assert.equal(spxHot.zone, 'reduce1');

  // 4) 防追高警戒 (10% < b20 < 20%)
  const cw = ReplayHud.evaluateMaAdvice({ b20: 13.2, b60: 16, b120: 20, p20: 0.85, ma20Slope5: 1.5 });
  assert.equal(cw.zone, 'chase_warn');
  assert.match(cw.shortTag, /慎追/);

  // 5) 黄金开仓区 (0..5%) + 情绪分歧背离加分
  const ge = ReplayHud.evaluateMaAdvice({ b20: 2.1, b60: 5.4, b120: 12, p20: 0.58, ma20Slope5: 0.8 }, {
    fgi: { value: 36, label: '恐慌' },
  });
  assert.equal(ge.zone, 'gold_entry');
  assert.match(ge.shortTag, /黄金贴线/);
  assert.match(ge.openAdvice, /理想开仓区/);
  assert.match(ge.fgiResonance, /情绪背离加分/);

  // 6) 顺势持有 (5..10%)
  const th = ReplayHud.evaluateMaAdvice({ b20: 7.4, b60: 11, b120: 15, p20: 0.72, ma20Slope5: 1.1 });
  assert.equal(th.zone, 'trend_hold');

  // 7) 恐慌超卖 (<= -20% 或 <= P2) + 空单止盈建议 + 极恐共振
  const po = ReplayHud.evaluateMaAdvice({ b20: -23.0, b60: -28, b120: -32, p20: 0.01, ma20Slope5: -4 }, {
    posSide: '空',
    fgi: { value: 12, label: '极度恐慌' },
  });
  assert.equal(po.zone, 'panic_oversold');
  assert.match(po.shortTag, /恐慌超卖/);
  assert.match(po.posNote, /当前持空/);
  assert.match(po.fgiResonance, /双冰点/);

  // 8) 破 MA20 常规弱势区
  const bm = ReplayHud.evaluateMaAdvice({ b20: -2.8, b60: 2.0, b120: 8.0, p20: 0.30, ma20Slope5: -0.5 }, { posSide: '多' });
  assert.equal(bm.zone, 'below_ma20');
  assert.match(bm.reduceAdvice, /破 MA20/);
  assert.match(bm.posNote, /跌破 MA20/);

  // 9) 样本不足
  const ins = ReplayHud.evaluateMaAdvice({ b20: null, barCount: 12 });
  assert.equal(ins.zone, 'insufficient');
});

test('ReplayHud: 真实数据端到端校验 (data-bin/fng.json + data-bin/btc.kbin)', (t) => {
  const fngPath = path.join(WEB_DIR, 'data-bin', 'fng.json');
  const btcPath = path.join(WEB_DIR, 'data-bin', 'btc.kbin');
  if (!fs.existsSync(fngPath) || !fs.existsSync(btcPath)) {
    t.skip('data-bin/ 未生成（CI 纯源码检查环境跳过真实二进制数据校验）');
    return;
  }
  const fngRaw = JSON.parse(fs.readFileSync(fngPath, 'utf8'));
  const kbinBuf = fs.readFileSync(btcPath);
  const ab = kbinBuf.buffer.slice(kbinBuf.byteOffset, kbinBuf.byteOffset + kbinBuf.byteLength);
  const decoded = kbinMod.decodeKbin(ab);
  const bars = [];
  for (let i = 0; i < decoded.n; i++) {
    bars.push({
      time: decoded.times[i],
      open: decoded.open[i],
      high: decoded.high[i],
      low: decoded.low[i],
      close: decoded.close[i],
    });
  }

  // 2017-12-26 早于 FGI 起点 (2018-02-01) -> null（零未来泄露）
  assert.equal(ReplayHud.fngAt(Date.UTC(2017, 11, 26) / 1000, fngRaw), null);

  // 2020-03-13 疫情暴跌日：极度恐慌 + 恐慌超卖
  const tsCrash = Date.UTC(2020, 2, 13) / 1000;
  const iCrash = bars.findIndex(b => b.time === tsCrash);
  assert.ok(iCrash >= 120, '应找到 2020-03-13 BTC 日线');
  const fgiCrash = ReplayHud.fngAt(tsCrash, fngRaw);
  assert.equal(fgiCrash.value, 10);
  assert.equal(fgiCrash.label, '极度恐慌');
  const maCrash = ReplayHud.maDeviationAt(bars, iCrash, { tf: '1D' });
  const advCrash = ReplayHud.evaluateMaAdvice(maCrash, { fgi: fgiCrash });
  assert.equal(advCrash.zone, 'panic_oversold');
  assert.match(advCrash.fgiResonance, /双冰点/);

  // 2024-03-05 现货 ETF 主升浪高潮：极度贪婪 + 高正偏离减仓区
  const tsBull = Date.UTC(2024, 2, 5) / 1000;
  const iBull = bars.findIndex(b => b.time === tsBull);
  assert.ok(iBull >= 120, '应找到 2024-03-05 BTC 日线');
  const fgiBull = ReplayHud.fngAt(tsBull, fngRaw);
  assert.equal(fgiBull.value, 90);
  assert.equal(fgiBull.label, '极度贪婪');
  const maBull = ReplayHud.maDeviationAt(bars, iBull, { tf: '1D' });
  assert.ok(maBull.b20 > 10, `2024-03-05 BTC MA20偏离应显著为正: ${maBull.b20}`);
  const advBull = ReplayHud.evaluateMaAdvice(maBull, { fgi: fgiBull });
  assert.ok(['chase_warn', 'reduce1', 'reduce2'].includes(advBull.zone), `应进入偏高/减仓区: ${advBull.zone}`);
  assert.match(advBull.fgiResonance, /情绪共振/);

  // 2024-10-26 真实缺口日 -> 严格因果回退 2024-10-25 (72)，绝不读 10-27 (74)
  const fgiGap = ReplayHud.fngAt(Date.UTC(2024, 9, 26) / 1000, fngRaw);
  assert.equal(fgiGap.ymd, '2024-10-25');
  assert.equal(fgiGap.value, 72);
  assert.equal(fgiGap.staleDays, 1);
});
