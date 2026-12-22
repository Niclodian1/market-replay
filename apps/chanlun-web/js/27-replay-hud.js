// js/27-replay-hud.js — 复盘模式悬浮决策 HUD：
//   1) 加密市场贪婪与恐慌指数 (FGI) 悬停显示：严格因果查表(含历史缺口回退、周线截止日对齐、7日趋势与均值)
//   2) 全品种 MA 偏离率悬停显示与开仓/减仓意见：基于 MA20/MA60/MA120 偏离 + 1年滚动分位(BIAS_CFG) + 防追高(10%) + 情绪共振
//   3) 双向悬停交互：
//      · 光标滑过图表任意历史 K 线，HUD 实时联动该 K 线的 FGI 与 MA 偏离建议；移出回落当前复盘截止根；
//      · 鼠标悬停(或点击固定)胶囊本身，弹出详细中文解读与开仓/减仓操作清单；盲测模式严格隐藏 FGI 防泄题。
// 零 DOM 依赖纯计算内核通过 window.ReplayHud / module.exports 导出，供 Node 单元测试直接验证。
(function (root) {
  'use strict';

  const DEFAULT_CRYPTO = ['BTC', 'ETH', 'SOL', 'PEPE', 'HYPE'];
  const DEFAULT_BIAS_CFG = {
    l1: 20, l2: 30, rb: -20,
    p1: 0.97, p2: 0.99, pr: 0.02,
    b60Confirm: 30,
    lookback: { '1W': 52, '1D': 365 },
  };
  const FNG_REGIMES = [
    { id: 'efear',  max: 24,  label: '极度恐慌', cls: 'fgi-efear',  tone: 'down',
      tip: '市场情绪处于极度冰点，恐慌盘集中宣泄。严禁情绪化追空或低位割肉，优先结合 MA 负偏离与右侧企稳信号观察低吸/回补机会。' },
    { id: 'fear',   max: 44,  label: '恐慌',     cls: 'fgi-fear',   tone: 'warn',
      tip: '市场情绪偏谨慎承压。新开多单需严格等待右侧均线站稳与窄止损，控制仓位切忌盲目接飞刀。' },
    { id: 'mid',    max: 55,  label: '中性',     cls: 'fgi-mid',    tone: 'muted',
      tip: '多空情绪相对均衡，方向选择以均线结构、量能配合与关键突破形态为主导。' },
    { id: 'greed',  max: 74,  label: '贪婪',     cls: 'fgi-greed',  tone: 'up',
      tip: '市场情绪升温、多头趋势占优。已有盈利仓位可顺势持有并上移保护止损，新开多单留意 MA 偏离不追高。' },
    { id: 'egreed', max: 100, label: '极度贪婪', cls: 'fgi-egreed', tone: 'accent',
      tip: '市场情绪高度过热拥挤，FOMO 追高盈亏比急剧恶化。严禁重仓追多，多单优先按 MA 偏离档位分批止盈减仓。' },
  ];

  function getBiasCfg(customCfg) {
    if (customCfg) return { ...DEFAULT_BIAS_CFG, ...customCfg };
    if (typeof BIAS_CFG !== 'undefined' && BIAS_CFG) return { ...DEFAULT_BIAS_CFG, ...BIAS_CFG };
    return DEFAULT_BIAS_CFG;
  }

  function isCryptoSymbol(sym) {
    const key = String(sym || '').trim().toUpperCase();
    if (!key) return false;
    if (typeof MARKET_GROUPS !== 'undefined' && Array.isArray(MARKET_GROUPS['加密'])) {
      if (MARKET_GROUPS['加密'].includes(key)) return true;
    }
    return DEFAULT_CRYPTO.includes(key);
  }

  function tsToYmd(ts) {
    const d = new Date(ts * 1000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  function ymdToDayInt(ymd) {
    const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  }

  function tsToDayInt(ts) {
    if (typeof ts === 'string') return ymdToDayInt(ts);
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return null;
    return Math.floor(ts / 86400);
  }

  function leIndexInt(arr, target) {
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] <= target) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function classifyFng(v) {
    for (const r of FNG_REGIMES) {
      if (v <= r.max) return r;
    }
    return FNG_REGIMES[FNG_REGIMES.length - 1];
  }

  // WeakMap 缓存有序日频 FGI 整数索引：避免每次 mousemove 遍历/分配字符串
  const _fngIndexCache = new WeakMap();
  function _getFngIndex(fngMap) {
    if (!fngMap || typeof fngMap !== 'object') return null;
    let cached = _fngIndexCache.get(fngMap);
    const keys = Object.keys(fngMap);
    if (cached && cached.size === keys.length) return cached;
    const rows = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = Number(fngMap[k]);
      const day = ymdToDayInt(k);
      if (day != null && Number.isFinite(v)) rows.push([day, v, k]);
    }
    rows.sort((a, b) => a[0] - b[0]);
    const n = rows.length;
    const days = new Int32Array(n);
    const vals = new Float64Array(n);
    const ymds = new Array(n);
    for (let i = 0; i < n; i++) {
      days[i] = rows[i][0];
      vals[i] = rows[i][1];
      ymds[i] = rows[i][2];
    }
    cached = { size: keys.length, days, vals, ymds, firstYmd: n ? ymds[0] : null, lastYmd: n ? ymds[n - 1] : null };
    _fngIndexCache.set(fngMap, cached);
    return cached;
  }

  // ---- 1. 严格因果加密贪婪与恐慌指数查询 ----
  // 规则：绝不读取 > targetDay 的未来日期；允许回退至多 maxStaleDays(默认7天) 跨越数据缺口。
  function fngAt(ts, fngMap, opts = {}) {
    const map = fngMap || root.CRYPTO_FNG || root.FNG_DATA;
    const idx = _getFngIndex(map);
    if (!idx || !idx.days.length || ts == null) return null;
    const targetDay = tsToDayInt(ts);
    if (targetDay == null) return null;
    const maxStaleDays = opts.maxStaleDays ?? 7;
    const i = leIndexInt(idx.days, targetDay);
    if (i < 0) return null;
    const staleDays = targetDay - idx.days[i];
    if (staleDays > maxStaleDays) return null;

    const value = Math.round(idx.vals[i]);
    const reg = classifyFng(value);
    const requestedYmd = typeof ts === 'string' ? ts : tsToYmd(ts);

    let d1 = null;
    if (i > 0 && idx.days[i] - idx.days[i - 1] <= 3) {
      d1 = Math.round(idx.vals[i] - idx.vals[i - 1]);
    }
    const i7 = leIndexInt(idx.days, idx.days[i] - 7);
    let d7 = null;
    if (i7 >= 0 && idx.days[i] - idx.days[i7] <= 10) {
      d7 = Math.round(idx.vals[i] - idx.vals[i7]);
    }
    let sum7 = 0, cnt7 = 0;
    for (let k = i; k >= 0 && cnt7 < 7; k--) {
      if (idx.days[i] - idx.days[k] > 9) break;
      sum7 += idx.vals[k];
      cnt7++;
    }
    const avg7 = cnt7 ? +(sum7 / cnt7).toFixed(1) : null;

    return {
      value,
      label: reg.label,
      regime: reg.id,
      cls: reg.cls,
      tone: reg.tone,
      tip: reg.tip,
      ymd: idx.ymds[i],
      requestedYmd,
      staleDays,
      d1,
      d7,
      avg7,
      firstYmd: idx.firstYmd,
    };
  }

  // ---- 2. 严格因果 MA 偏离率预计算与快照 ----
  // WeakMap 缓存 O(N) SMA20/60/120 与 b20 序列；每次悬停 O(1) 取均值，分位仅扫 1 年窗口(<5µs)。
  const _maCache = new WeakMap();
  function _ensureMaSeries(bars) {
    const src = (bars && bars._fullBars) || bars;
    let c = _maCache.get(src);
    if (c && c.len === src.length) return c;
    const n = src.length;
    const ma20 = new Float64Array(n);
    const ma60 = new Float64Array(n);
    const ma120 = new Float64Array(n);
    const b20 = new Float64Array(n);
    ma20.fill(NaN);
    ma60.fill(NaN);
    ma120.fill(NaN);
    b20.fill(NaN);
    let s20 = 0, s60 = 0, s120 = 0;
    for (let i = 0; i < n; i++) {
      const cl = Number(src[i]?.close);
      s20 += cl; s60 += cl; s120 += cl;
      if (i >= 20) s20 -= Number(src[i - 20]?.close);
      if (i >= 60) s60 -= Number(src[i - 60]?.close);
      if (i >= 120) s120 -= Number(src[i - 120]?.close);
      if (i >= 19) {
        const m = s20 / 20;
        ma20[i] = m;
        if (m > 0) b20[i] = (cl / m - 1) * 100;
      }
      if (i >= 59) ma60[i] = s60 / 60;
      if (i >= 119) ma120[i] = s120 / 120;
    }
    c = { len: n, ma20, ma60, ma120, b20 };
    _maCache.set(src, c);
    return c;
  }

  function _smaAt(bars, barIdx, period) {
    if (!Number.isInteger(period) || period < 1 || barIdx < period - 1) return null;
    let sum = 0;
    for (let i = barIdx - period + 1; i <= barIdx; i++) {
      const cl = Number(bars[i]?.close);
      if (!Number.isFinite(cl)) return null;
      sum += cl;
    }
    const m = sum / period;
    return m > 0 ? m : null;
  }

  function maDeviationAt(bars, barIdx, opts = {}) {
    if (!Array.isArray(bars) || !bars.length) return null;
    const idx = barIdx == null ? bars.length - 1 : barIdx;
    if (idx < 0 || idx >= bars.length) return null;
    const bar = bars[idx];
    const close = Number(bar?.close);
    if (!(close > 0)) return null;

    const tf = opts.tf || (typeof activeTF !== 'undefined' ? activeTF : '1D');
    const cfg = getBiasCfg(opts.cfg);
    const cache = _ensureMaSeries(bars);
    const m20 = Number.isFinite(cache.ma20[idx]) && cache.ma20[idx] > 0 ? cache.ma20[idx] : null;
    const m60 = Number.isFinite(cache.ma60[idx]) && cache.ma60[idx] > 0 ? cache.ma60[idx] : null;
    const m120 = Number.isFinite(cache.ma120[idx]) && cache.ma120[idx] > 0 ? cache.ma120[idx] : null;

    const b20 = m20 != null ? (close / m20 - 1) * 100 : null;
    const b60 = m60 != null ? (close / m60 - 1) * 100 : null;
    const b120 = m120 != null ? (close / m120 - 1) * 100 : null;

    let ma20Slope5 = null;
    if (m20 != null && idx >= 24 && Number.isFinite(cache.ma20[idx - 5]) && cache.ma20[idx - 5] > 0) {
      ma20Slope5 = (m20 / cache.ma20[idx - 5] - 1) * 100;
    }

    // 1 年滚动分位（仅使用 [max(19, idx - lb + 1) .. idx]，绝不越界未来；样本过少时不误报 P100）
    const lb = cfg.lookback?.[tf] || 365;
    const minSamples = tf === '1W' ? 20 : 30;
    let p20 = null, sampleCount = 0;
    if (b20 != null) {
      const start = Math.max(19, idx - lb + 1);
      let cnt = 0, le = 0;
      for (let j = start; j <= idx; j++) {
        const v = cache.b20[j];
        if (!Number.isFinite(v)) continue;
        cnt++;
        if (v <= b20) le++;
      }
      sampleCount = cnt;
      if (cnt >= minSamples) p20 = le / cnt;
    }

    // 若用户自定义了非标准 MA 周期，一并因果算出偏离率供详卡展示
    const extras = [];
    if (Array.isArray(opts.extraPeriods)) {
      const coreSet = new Set([20, 60, 120]);
      for (const p of opts.extraPeriods) {
        if (coreSet.has(p) || !Number.isInteger(p) || p < 2 || p > 2000) continue;
        const mv = _smaAt(bars, idx, p);
        if (mv != null) {
          extras.push({ period: p, ma: mv, bias: (close / mv - 1) * 100 });
        }
      }
    }

    return {
      time: bar.time,
      idx,
      barCount: idx + 1,
      tf,
      close,
      ma20: m20,
      ma60: m60,
      ma120: m120,
      b20,
      b60,
      b120,
      p20,
      sampleCount,
      ma20Slope5,
      extras,
    };
  }

  // ---- 3. 基于 MA 偏离率(+滚动分位+情绪共振)生成开仓/减仓建议 ----
  function evaluateMaAdvice(snap, opts = {}) {
    const cfg = getBiasCfg(opts.cfg);
    const fgi = opts.fgi || null;
    const posSide = opts.posSide || null; // '多' | '空' | null

    if (!snap || snap.b20 == null) {
      const cur = snap?.barCount || 0;
      return {
        zone: 'insufficient',
        tone: 'muted',
        shortTag: 'MA20样本不足',
        openAdvice: `当前仅有 ${cur} 根 K 线，尚未形成 MA20（需 ≥20 根），暂无法给出均线偏离建议。`,
        reduceAdvice: '等待样本充足或结合裸 K 结构与支撑阻力控制仓位。',
        posNote: '',
        fgiResonance: '',
        gaugePct: 50,
      };
    }

    const { b20, b60, b120, p20, ma20Slope5 } = snap;
    const hit2 = b20 >= cfg.l2 || (p20 != null && p20 >= cfg.p2);
    const hit1 = !hit2 && (b20 >= cfg.l1 || (p20 != null && p20 >= cfg.p1));
    const panic = b20 <= cfg.rb || (p20 != null && p20 <= cfg.pr);
    const chaseWarn = !hit2 && !hit1 && (b20 > 10 || (b20 > 0 && p20 != null && p20 >= 0.88));
    const halfConfirm = b60 != null && b60 >= cfg.b60Confirm;
    const aboveMa60 = b60 != null ? b60 >= 0 : null;
    const aboveMa120 = b120 != null ? b120 >= 0 : null;
    const ma20Rising = ma20Slope5 != null ? ma20Slope5 >= 0 : true;

    // 偏离度标尺映射：[-25%, +35%] → [0%, 100%]（0% 位于 41.7%，+10% 位于 58.3%，+20% 位于 75%）
    const gaugePct = Math.max(0, Math.min(100, ((b20 + 25) / 60) * 100));

    let zone, tone, shortTag, openAdvice, reduceAdvice, posNote = '';

    if (hit2) {
      zone = 'reduce2';
      tone = 'down';
      shortTag = '二档减1/3 · 忌追多';
      openAdvice = '严禁追多：MA20 正偏离已进入极端过热区（≥+30% 或 ≥P99），新开多单赔率极差；等待回踩均线消化乖离，摸顶空需等放量滞涨/反转K确认。';
      reduceAdvice = '多单二档止盈：建议再减 1/3 锁定主力利润，剩余尾仓将移动止损上移至前低或以收盘破 MA20 清仓。';
      if (posSide === '多') posNote = '当前持多 · 已触发二档高位减仓，优先兑现 1/3 并收紧保护止损。';
      else if (posSide === '空') posNote = '当前持空 · 价格极端亢奋切忌扛单，若无见顶信号严格守止损。';
    } else if (hit1) {
      zone = 'reduce1';
      tone = 'warn';
      shortTag = halfConfirm ? '一档减半 · 忌追多' : '一档减1/3 · 忌追多';
      openAdvice = '暂停新开多单：偏离触发一档高位警戒（≥+20% 或 ≥P97），此时追进极易遭遇回踩洗盘，耐心等回踩 MA20。';
      reduceAdvice = halfConfirm
        ? '多单一档止盈：MA60 偏离同步 ≥+30% 确认过热，建议先减半（1/2）落袋为安，底仓博弈二档或破 MA20 离场。'
        : '多单一档止盈：建议先减 1/3 锁定部分利润，剩余仓位上移止损至保本位，留底仓跟随趋势。';
      if (posSide === '多') posNote = `当前持多 · 已触发一档减仓，建议先落袋 ${halfConfirm ? '1/2' : '1/3'}。`;
      else if (posSide === '空') posNote = '当前持空 · 虽偏离偏高但主升浪惯性强，务必严守止损。';
    } else if (chaseWarn) {
      zone = 'chase_warn';
      tone = 'warn';
      shortTag = '偏离偏高 · 慎追';
      openAdvice = '谨慎追高 / 不宜重仓开多：已越过 10% 防追高线（或分位 ≥P88），止损空间偏宽；优先等待缩量回踩 MA20 附近再介入。';
      reduceAdvice = '多单暂不急于减仓：未到一档止盈区可继续持有，建议停止浮盈加仓并将止损推至保本/保护利润，临近 +20% / P97 再分批减仓。';
      if (posSide === '多') posNote = '当前持多 · 适合推保本并冻结追高加仓，等待一档减仓信号。';
      else if (posSide === '空') posNote = '当前持空 · 趋势偏强，留意止损保护。';
    } else if (b20 >= 0 && b20 <= 5) {
      zone = 'gold_entry';
      const tight = b20 <= 3;
      const strongTrend = aboveMa60 !== false && (ma20Rising || aboveMa120 === true);
      tone = 'up';
      shortTag = strongTrend
        ? (tight ? '黄金贴线 · 可开仓' : '黄金区 · 可开仓')
        : '贴线试多 · 控仓';
      if (strongTrend) {
        openAdvice = `理想开仓区（盈亏比优）：价格站上且紧贴 MA20（${tight ? '0~3% 黄金起爆带' : '3~5% 贴线区'}），初始止损窄；配合阳线突破/结构信号可按计划开多。`;
      } else {
        openAdvice = '贴线观察 / 轻仓试多：价格刚站上 MA20 但大周期（MA60）仍在上方压制或均线尚未拐头，建议先轻仓试单并以本根低点设硬止损。';
      }
      reduceAdvice = '多单无需减仓：处于趋势启动或回踩支撑位，守住止损持有即可；空单需警惕站稳 MA20 后及时减仓/止损离场。';
      if (posSide === '多') posNote = '当前持多 · 贴近均线支撑区，正常持有观察突破延续。';
      else if (posSide === '空') posNote = '当前持空 · 价格重新站上 MA20，警惕趋势转多及时减仓/离场。';
    } else if (b20 > 5) {
      zone = 'trend_hold';
      tone = 'accent';
      shortTag = '顺势持有 · 轻仓跟';
      openAdvice = '可轻仓顺势 / 优先等小回踩：偏离位于 5%~10% 防追高上限内，但止损距离略宽；若信号强可缩小仓位跟随，否则等回踩 3% 以内。';
      reduceAdvice = '多单正常持有：尚未触发减仓档位，浮盈脱离成本后及时推保本，让利润奔跑。';
      if (posSide === '多') posNote = '当前持多 · 趋势健康，无需减仓，浮盈足够时优先推保本。';
      else if (posSide === '空') posNote = '当前持空 · 多头推进中，勿逆势加空。';
    } else if (panic) {
      zone = 'panic_oversold';
      tone = 'up';
      shortTag = '恐慌超卖 · 分批低吸';
      openAdvice = '严禁追空 · 关注恐慌回补：MA20 负偏离达极端超卖区（≤-20% 或 ≤P2），空头拥挤随时剧烈反抽；可动用减仓现金分批低吸，稳健者等长下影/阳线右侧企稳开多。';
      reduceAdvice = '空单强烈建议分批止盈减仓（减 1/3 ~ 1/2）防暴力反弹；套牢多单忌在恐慌冰点盲目割肉，观察反抽至均线强弱再调仓。';
      if (posSide === '空') posNote = '当前持空 · 负偏离极度超卖，强烈建议先止盈减仓 1/3~1/2 防反抽。';
      else if (posSide === '多') posNote = '当前持多 · 处于极端超卖冰点，避免情绪化割在地板，留意反抽减亏。';
    } else {
      zone = 'below_ma20';
      tone = 'muted';
      const nearBelow = b20 >= -5;
      shortTag = nearBelow ? '破MA20 · 减尾仓/观望' : '弱势偏离 · 观望';
      if (nearBelow) {
        openAdvice = '多头暂观望：收盘跌破 MA20，等待重新站回 MA20 确认右侧再开多；若 MA60/MA120 空头排列且反抽 MA20 受阻，空头可择机轻仓试空。';
      } else {
        openAdvice = '多头空仓等待、空头忌低位追空：价格已在 MA20 下方拉开距离（-5% ~ -20%），既未企稳也不适合追空，耐心等反抽均线或恐慌超卖信号。';
      }
      reduceAdvice = '多单尾仓纪律：收盘有效跌破 MA20 建议减仓或清仓尾仓，防止利润回吐；空单在 MA20 下方继续持有并下移保护止损。';
      if (posSide === '多') posNote = '当前持多 · 已跌破 MA20 生命线，按尾仓纪律考虑减仓/离场。';
      else if (posSide === '空') posNote = '当前持空 · 处于均线下方空头占优区，可继续持有。';
    }

    // 加密市场 FGI × MA 偏离共振提示
    let fgiResonance = '';
    if (fgi && Number.isFinite(fgi.value)) {
      if ((hit1 || hit2 || chaseWarn) && fgi.value >= 75) {
        fgiResonance = `⚡ 情绪共振：FGI ${fgi.value}（${fgi.label}）叠加正偏离过热，多头高度拥挤，优先落实分批减仓。`;
      } else if ((panic || b20 <= -10) && fgi.value <= 24) {
        fgiResonance = `❄ 情绪共振：FGI ${fgi.value}（${fgi.label}）叠加深度负偏离，市场双冰点，严禁追空，留意右侧企稳低吸。`;
      } else if (zone === 'gold_entry' && fgi.value <= 44) {
        fgiResonance = `🧭 情绪背离加分：价格已贴线站上 MA20 而 FGI 仅 ${fgi.value}（${fgi.label}），分歧犹存、筹码不拥挤，利于右侧启动。`;
      } else if (zone === 'gold_entry' && fgi.value >= 75) {
        fgiResonance = `⚠ 情绪偏热提醒：虽贴近 MA20 但 FGI 已达 ${fgi.value}（${fgi.label}），防高位假突破，严格控制仓位与止损。`;
      }
    }

    return {
      zone,
      tone,
      shortTag,
      openAdvice,
      reduceAdvice,
      posNote,
      fgiResonance,
      gaugePct: +gaugePct.toFixed(1),
    };
  }

  // ---- 4. 浏览器交互层：复盘模式悬浮 HUD (#replayHud) + 悬停/固定详卡 (#replayHudPop) ----
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  function fmtPx(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const d = Math.abs(n) >= 100 ? 1 : Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 4 : 8;
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function fmtSignedPct(v, digits = 1) {
    if (v == null || !Number.isFinite(v)) return '—';
    return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
  }

  function fmtSignedInt(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    return `${v > 0 ? '+' : ''}${Math.round(v)}`;
  }

  function isReplayModeActive() {
    const inRep = typeof inReplay === 'function' && inReplay();
    const locked = typeof trLocked === 'function' && trLocked();
    const trainerOn = typeof TR !== 'undefined' && !!TR.active;
    return inRep && !locked && !trainerOn;
  }

  function currentPosSideForLayout() {
    if (typeof positions === 'undefined' || !Array.isArray(positions) || !positions.length) return null;
    const mine = positions.filter(p => (typeof posLayoutOk === 'function' ? posLayoutOk(p) : true));
    if (!mine.length) return null;
    const sides = new Set(mine.map(p => p.side));
    if (sides.size === 1) return mine[0].side;
    return null;
  }

  function readCustomMaPeriods() {
    try {
      if (typeof parseMaPeriods === 'function') return parseMaPeriods();
    } catch {}
    return [20, 60, 120];
  }

  function resolveRawIdxForTs(rawBars, hoverTs, maxLen) {
    const n = maxLen != null ? Math.min(rawBars.length, maxLen) : rawBars.length;
    if (!n) return -1;
    if (hoverTs == null) return n - 1;
    let lo = 0, hi = n - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (rawBars[mid].time <= hoverTs) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans >= 0 ? ans : n - 1;
  }

  function resolveCausalTsForFng(bar) {
    if (!bar) return null;
    const tf = typeof activeTF !== 'undefined' ? activeTF : '1D';
    let ts = bar.time;
    if (tf === '1W' && typeof barAvailTs === 'function') {
      ts = barAvailTs(bar.time, '1W');
    }
    if (typeof inReplay === 'function' && inReplay() && typeof replayT === 'number' && replayT != null) {
      ts = Math.min(ts, replayT);
    }
    return ts;
  }

  let _popEl = null;
  let _activeKind = null; // 'fgi' | 'ma' | null
  let _pinnedKind = null; // 点击固定态，步进 K 线时自动实时刷新
  let _hideTimer = 0;
  let _lastHoverTs = null;
  let _lastState = null;
  let _lastRenderSig = '';
  let _wired = false;
  let _fngKickInflight = false;

  function _clearHideTimer() {
    if (_hideTimer) { clearTimeout(_hideTimer); _hideTimer = 0; }
  }

  function closePop(immediate = false) {
    _clearHideTimer();
    _activeKind = null;
    _pinnedKind = null;
    _syncPillPressed();
    if (!_popEl) return;
    if (root.uiMotion && !immediate) root.uiMotion.closeOverlay(_popEl, { duration: 120, restoreFocus: false });
    else { _popEl.classList.remove('is-open', 'is-closing'); _popEl.hidden = true; }
  }

  function _syncPillPressed() {
    const hud = root.document?.getElementById('replayHud');
    if (!hud) return;
    hud.querySelectorAll('.rh-pill').forEach(btn => {
      const k = btn.dataset.rhKind;
      btn.classList.toggle('is-active', k === _activeKind);
      btn.classList.toggle('is-pinned', k === _pinnedKind);
      btn.setAttribute('aria-expanded', String(k === _activeKind));
    });
  }

  function _ensurePopEl() {
    if (_popEl) return _popEl;
    if (!root.document) return null;
    _popEl = root.document.createElement('div');
    _popEl.id = 'replayHudPop';
    _popEl.className = 'rh-pop';
    _popEl.setAttribute('role', 'dialog');
    _popEl.setAttribute('aria-label', '复盘决策指标详情');
    _popEl.hidden = true;
    root.document.body.appendChild(_popEl);

    _popEl.addEventListener('pointerenter', () => _clearHideTimer());
    _popEl.addEventListener('pointerleave', e => {
      if (_pinnedKind) return;
      if (e.relatedTarget && root.document?.getElementById('replayHud')?.contains(e.relatedTarget)) return;
      _scheduleClose();
    });
    _popEl.addEventListener('click', e => {
      if (e.target.closest('[data-rh-close]')) {
        e.stopPropagation();
        closePop();
      }
    });
    return _popEl;
  }

  function _scheduleClose() {
    _clearHideTimer();
    _hideTimer = setTimeout(() => {
      if (!_pinnedKind) closePop();
    }, 150);
  }

  function _buildFgiPopHtml(st) {
    const { fgi, barYmd, isHovering, sym } = st;
    const pinnedTag = _pinnedKind === 'fgi' ? '<span class="rh-pin-tag">已固定</span>' : '';
    const dateTag = isHovering ? `悬停 ${barYmd}` : `复盘 ${barYmd}`;
    if (!fgi) {
      const fngLoaded = !!(root.CRYPTO_FNG || root.FNG_DATA);
      const msg = !fngLoaded
        ? '正在后台加载加密恐慌与贪婪历史数据…'
        : `加密贪婪与恐慌指数自 2018-02-01 起发布，当前日期（${barYmd}）早于数据起点，暂无读数（严格因果，不读取未来）。`;
      return `
        <div class="rh-pop-head">
          <span class="rh-pop-title">加密贪婪与恐慌指数 (FGI)</span>
          <span class="rh-pop-meta">${esc(dateTag)}${pinnedTag}</span>
          <button type="button" class="rh-pop-close" data-rh-close aria-label="关闭">✕</button>
        </div>
        <div class="rh-pop-empty">${esc(msg)}</div>`;
    }
    const staleNote = fgi.staleDays > 0 ? `（数据缺口回退 ${fgi.staleDays} 天，截至 ${fgi.ymd}）` : `（${fgi.ymd}）`;
    const pct = Math.max(0, Math.min(100, fgi.value));
    const d1Cls = fgi.d1 == null ? '' : (fgi.d1 > 0 ? 'is-up' : fgi.d1 < 0 ? 'is-dn' : '');
    const d7Cls = fgi.d7 == null ? '' : (fgi.d7 > 0 ? 'is-up' : fgi.d7 < 0 ? 'is-dn' : '');
    return `
      <div class="rh-pop-head">
        <span class="rh-pop-title">加密贪婪与恐慌指数 · ${esc(sym)}</span>
        <span class="rh-pop-meta">${esc(dateTag)}${pinnedTag}</span>
        <button type="button" class="rh-pop-close" data-rh-close aria-label="关闭">✕</button>
      </div>
      <div class="rh-fgi-hero">
        <div class="rh-fgi-score-wrap">
          <b class="rh-fgi-score tnum">${fgi.value}</b>
          <span class="rh-fgi-max">/100</span>
        </div>
        <span class="rh-badge ${fgi.cls}">${esc(fgi.label)}</span>
        <span class="rh-fgi-date">${esc(staleNote)}</span>
      </div>
      <div class="rh-spectrum" aria-label="恐慌贪婪刻度 0 到 100">
        <div class="rh-spectrum-bar">
          <i class="rh-needle" style="left:${pct}%"></i>
        </div>
        <div class="rh-spectrum-labels tnum">
          <span>0 极恐</span><span>25</span><span>50 中性</span><span>75</span><span>100 极贪</span>
        </div>
      </div>
      <div class="rh-kpi-row tnum">
        <div class="rh-kpi"><span>较前日</span><b class="${d1Cls}">${esc(fmtSignedInt(fgi.d1))}</b></div>
        <div class="rh-kpi"><span>近7日变化</span><b class="${d7Cls}">${esc(fmtSignedInt(fgi.d7))}</b></div>
        <div class="rh-kpi"><span>7日均值</span><b>${fgi.avg7 != null ? fgi.avg7.toFixed(1) : '—'}</b></div>
      </div>
      <div class="rh-advice-box tone-${fgi.tone}">
        <div class="rh-advice-k">情绪解读与节奏提示</div>
        <div class="rh-advice-v">${esc(fgi.tip)}</div>
      </div>
      <div class="rh-pop-foot">严格因果：仅使用不晚于当前复盘时刻的历史指数 · 点击胶囊可固定随步进刷新</div>`;
  }

  function _buildMaPopHtml(st) {
    const { ma, adv, barYmd, isHovering, sym, tf, posSide } = st;
    const pinnedTag = _pinnedKind === 'ma' ? '<span class="rh-pin-tag">已固定</span>' : '';
    const posTag = posSide ? `<span class="rh-pos-tag side-${posSide === '空' ? 'short' : 'long'}">当前持${posSide}</span>` : '';
    const dateTag = `${isHovering ? '悬停' : '复盘'} ${barYmd}`;

    if (!ma || ma.b20 == null) {
      return `
        <div class="rh-pop-head">
          <span class="rh-pop-title">MA 偏离率与仓位建议 · ${esc(sym)} ${esc(tf)}</span>
          <span class="rh-pop-meta">${esc(dateTag)}${pinnedTag}</span>
          <button type="button" class="rh-pop-close" data-rh-close aria-label="关闭">✕</button>
        </div>
        <div class="rh-pop-empty">${esc(adv.openAdvice)}</div>`;
    }

    const pTxt = ma.p20 != null ? `P${Math.round(ma.p20 * 100)}` : '样本累积中';
    const b20Cls = ma.b20 >= 20 ? 'is-dn' : ma.b20 >= 10 ? 'is-warn' : ma.b20 >= 0 ? 'is-up' : (ma.b20 <= -20 ? 'is-up' : 'is-muted');
    const b60Tag = ma.b60 != null ? (ma.b60 >= 30 ? '过热确认' : ma.b60 >= 0 ? '多头上方' : '均线下方') : '样本不足';
    const b120Tag = ma.b120 != null ? (ma.b120 >= 0 ? '牛熊线上' : '牛熊线下') : '样本不足';

    const rows = [
      { name: 'MA20', price: ma.ma20, bias: ma.b20, note: `${pTxt} (1年分位)`, primary: true },
      { name: 'MA60', price: ma.ma60, bias: ma.b60, note: b60Tag },
      { name: 'MA120', price: ma.ma120, bias: ma.b120, note: b120Tag },
      ...(ma.extras || []).map(x => ({ name: `MA${x.period}`, price: x.ma, bias: x.bias, note: '自定义' })),
    ];

    const tableHtml = rows.map(r => `
      <div class="rh-ma-row${r.primary ? ' is-primary' : ''} tnum">
        <span class="rh-ma-name">${esc(r.name)}</span>
        <span class="rh-ma-px">${r.price != null ? esc(fmtPx(r.price)) : '—'}</span>
        <b class="rh-ma-bias ${r.bias == null ? '' : (r.bias >= 0 ? 'is-up' : 'is-dn')}">${esc(fmtSignedPct(r.bias, 1))}</b>
        <span class="rh-ma-note">${esc(r.note)}</span>
      </div>`).join('');

    return `
      <div class="rh-pop-head">
        <span class="rh-pop-title">MA 偏离率 · ${esc(sym)} ${esc(tf)}</span>
        <span class="rh-pop-meta">${esc(dateTag)}${posTag}${pinnedTag}</span>
        <button type="button" class="rh-pop-close" data-rh-close aria-label="关闭">✕</button>
      </div>
      <div class="rh-ma-hero">
        <div class="rh-ma-hero-left tnum">
          <span class="rh-ma-k">MA20 偏离</span>
          <b class="rh-ma-val ${b20Cls}">${esc(fmtSignedPct(ma.b20, 2))}</b>
          <span class="rh-ma-pct">${esc(pTxt)}</span>
        </div>
        <span class="rh-badge tone-${adv.tone}">${esc(adv.shortTag)}</span>
      </div>
      <div class="rh-bias-gauge" aria-label="MA20 偏离度标尺">
        <div class="rh-bias-bar">
          <span class="rh-tick" style="left:8.3%" title="-20% 恐慌超卖"></span>
          <span class="rh-tick is-zero" style="left:41.7%" title="0% MA20"></span>
          <span class="rh-tick" style="left:58.3%" title="+10% 防追高线"></span>
          <span class="rh-tick" style="left:75%" title="+20% 一档减仓"></span>
          <span class="rh-tick" style="left:91.7%" title="+30% 二档减仓"></span>
          <i class="rh-needle" style="left:${adv.gaugePct}%"></i>
        </div>
        <div class="rh-spectrum-labels tnum">
          <span>-20% 恐慌</span><span>0% MA20</span><span>+10% 慎追</span><span>+20% 一档</span><span>+30% 二档</span>
        </div>
      </div>
      <div class="rh-ma-table">${tableHtml}</div>
      ${adv.posNote ? `<div class="rh-pos-banner">${esc(adv.posNote)}</div>` : ''}
      <div class="rh-advice-grid">
        <div class="rh-advice-box tone-${adv.tone}">
          <div class="rh-advice-k">开仓意见</div>
          <div class="rh-advice-v">${esc(adv.openAdvice)}</div>
        </div>
        <div class="rh-advice-box">
          <div class="rh-advice-k">减仓 / 持仓意见</div>
          <div class="rh-advice-v">${esc(adv.reduceAdvice)}</div>
        </div>
      </div>
      ${adv.fgiResonance ? `<div class="rh-resonance">${esc(adv.fgiResonance)}</div>` : ''}
      <div class="rh-pop-foot">绝对档 + 1年滚动分位双重校准（低波品种以分位为准）· 点击胶囊可固定</div>`;
  }

  function _openPop(kind, anchorEl, pin) {
    if (!_lastState || !anchorEl) return;
    _clearHideTimer();
    const pop = _ensurePopEl();
    if (!pop) return;
    const alreadyOpenSame = _activeKind === kind && !pop.hidden && !pop.classList.contains('is-closing');
    _activeKind = kind;
    if (pin !== undefined) _pinnedKind = pin ? kind : null;
    pop.innerHTML = kind === 'fgi' ? _buildFgiPopHtml(_lastState) : _buildMaPopHtml(_lastState);
    _syncPillPressed();
    if (alreadyOpenSame) {
      if (root.uiMotion) root.uiMotion.positionPopover(anchorEl, pop);
      return;
    }
    if (root.uiMotion) {
      root.uiMotion.openOverlay(pop);
      root.uiMotion.positionPopover(anchorEl, pop);
    } else {
      pop.hidden = false;
      const r = anchorEl.getBoundingClientRect();
      pop.style.left = Math.round(r.left) + 'px';
      pop.style.top = Math.round(r.bottom + 6) + 'px';
    }
  }

  function _refreshOpenPop() {
    if (!_activeKind || !_popEl || _popEl.hidden || !_lastState) return;
    const hud = root.document?.getElementById('replayHud');
    const anchor = hud?.querySelector(`.rh-pill[data-rh-kind="${_activeKind}"]`);
    if (!anchor) { closePop(true); return; }
    _popEl.innerHTML = _activeKind === 'fgi' ? _buildFgiPopHtml(_lastState) : _buildMaPopHtml(_lastState);
    _syncPillPressed();
    if (root.uiMotion) root.uiMotion.positionPopover(anchor, _popEl);
  }

  function _wireDomEvents() {
    if (_wired || !root.document) return;
    _wired = true;
    const hud = root.document.getElementById('replayHud');
    if (!hud) return;

    hud.addEventListener('pointerover', e => {
      if (e.pointerType === 'touch') return;
      const pill = e.target.closest?.('.rh-pill');
      if (!pill) return;
      if (e.relatedTarget && pill.contains(e.relatedTarget)) return;
      if (_pinnedKind && _pinnedKind !== pill.dataset.rhKind) return;
      _openPop(pill.dataset.rhKind, pill);
    });

    hud.addEventListener('pointerout', e => {
      if (e.pointerType === 'touch') return;
      const pill = e.target.closest?.('.rh-pill');
      if (!pill) return;
      if (e.relatedTarget && (pill.contains(e.relatedTarget) || _popEl?.contains(e.relatedTarget))) return;
      if (!_pinnedKind) _scheduleClose();
    });

    hud.addEventListener('focusin', e => {
      const pill = e.target.closest?.('.rh-pill');
      if (!pill) return;
      if (!_pinnedKind) _openPop(pill.dataset.rhKind, pill);
    });

    hud.addEventListener('focusout', e => {
      if (_pinnedKind) return;
      const next = e.relatedTarget;
      if (next && (hud.contains(next) || _popEl?.contains(next))) return;
      _scheduleClose();
    });

    hud.addEventListener('click', e => {
      const pill = e.target.closest?.('.rh-pill');
      if (!pill) return;
      e.stopPropagation();
      const kind = pill.dataset.rhKind;
      if (_pinnedKind === kind && _popEl && !_popEl.hidden) {
        closePop();
      } else {
        _openPop(kind, pill, true);
      }
    });

    root.document.addEventListener('pointerdown', e => {
      if (!_popEl || _popEl.hidden) return;
      if (e.target.closest?.('#replayHudPop, #replayHud')) return;
      // 固定态下点击复盘步进/播放/定位控制条，保持详卡固定并随新 K 线实时刷新
      if (_pinnedKind && e.target.closest?.('#replayCtl, #mobThumbBar')) return;
      closePop();
    });
    root.window?.addEventListener('resize', () => {
      if (_popEl && !_popEl.hidden) _refreshOpenPop();
    });
  }

  function render(hoverTs) {
    if (!root.document) return;
    const hud = root.document.getElementById('replayHud');
    if (!hud) return;
    _wireDomEvents();

    if (hoverTs !== undefined) _lastHoverTs = hoverTs;

    if (!isReplayModeActive()) {
      hud.hidden = true;
      hud.innerHTML = '';
      _lastState = null;
      _lastRenderSig = '';
      closePop(true);
      return;
    }

    if (typeof candlesFor !== 'function' && typeof visibleFrameInfo !== 'function') {
      hud.hidden = true;
      return;
    }
    const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo('raw') : null;
    const rawBars = vf ? vf.bars : candlesFor('raw');
    const visLen = vf ? vf.len : (rawBars ? rawBars.length : 0);
    if (!rawBars || !visLen) {
      hud.hidden = true;
      return;
    }

    const sym = typeof currentSym !== 'undefined' ? currentSym : 'BTC';
    const tf = typeof activeTF !== 'undefined' ? activeTF : '1D';
    const crypto = isCryptoSymbol(sym);

    // 若加密复盘时 FGI 尚未完成后台加载，主动触发一次并在就绪后重渲染
    if (crypto && !root.CRYPTO_FNG && !root.FNG_DATA && typeof KbinStore !== 'undefined' && !_fngKickInflight) {
      _fngKickInflight = true;
      KbinStore.loadFng().finally(() => {
        _fngKickInflight = false;
        render();
      });
    }

    const idx = resolveRawIdxForTs(rawBars, _lastHoverTs, visLen);
    const bar = rawBars[idx];
    if (!bar) { hud.hidden = true; return; }
    const latestBar = rawBars[visLen - 1];
    const isHovering = _lastHoverTs != null && bar.time !== latestBar.time;
    const barYmd = tsToYmd(bar.time);
    const fngTs = resolveCausalTsForFng(bar);
    const fgi = crypto ? fngAt(fngTs) : null;
    const customPeriods = readCustomMaPeriods();
    const ma = maDeviationAt(rawBars, idx, { tf, extraPeriods: customPeriods });
    const posSide = currentPosSideForLayout();
    const adv = evaluateMaAdvice(ma, { fgi, posSide });

    const sig = `${sym}|${tf}|${bar.time}|${latestBar.time}|${isHovering ? 1 : 0}|${posSide || ''}|${fgi ? fgi.value + ':' + fgi.ymd : 'none'}|${ma?.b20 != null ? ma.b20.toFixed(2) : 'na'}|${customPeriods.join(',')}`;
    _lastState = { sym, tf, crypto, bar, barYmd, isHovering, fgi, ma, adv, posSide };

    if (sig === _lastRenderSig && !hud.hidden) {
      _refreshOpenPop();
      return;
    }
    _lastRenderSig = sig;

    const pShortTxt = ma?.p20 != null ? `P${Math.round(ma.p20 * 100)}` : '';
    const b20Txt = ma?.b20 != null ? fmtSignedPct(ma.b20, 1) : '—';
    const maCls = `rh-pill rh-pill-ma tone-${adv.tone}${_activeKind === 'ma' ? ' is-active' : ''}${_pinnedKind === 'ma' ? ' is-pinned' : ''}`;
    const shapeKey = `${crypto ? (fgi ? 'cf' : 'cn') : 's'}|${isHovering ? 1 : 0}|${pShortTxt ? 1 : 0}`;
    if (hud._rhShape === shapeKey && hud._rhNodes && hud._rhNodes.maBtn?.isConnected) {
      const n = hud._rhNodes;
      if (crypto && fgi && n.fgiBtn) {
        const fgiCls = `rh-pill rh-pill-fgi ${fgi.cls}${_activeKind === 'fgi' ? ' is-active' : ''}${_pinnedKind === 'fgi' ? ' is-pinned' : ''}`;
        if (n.fgiBtn.className !== fgiCls) n.fgiBtn.className = fgiCls;
        n.fgiBtn.setAttribute('aria-expanded', String(_activeKind === 'fgi'));
        if (n.fgiVal) n.fgiVal.textContent = String(fgi.value);
        if (n.fgiTag) n.fgiTag.textContent = fgi.label;
        if (n.fgiDelta) {
          const dt = fgi.d7 != null && fgi.d7 !== 0 ? `${fgi.d7 > 0 ? '↑' : '↓'}${Math.abs(fgi.d7)}` : '';
          n.fgiDelta.textContent = dt;
          n.fgiDelta.hidden = !dt;
        }
        if (n.fgiBar) n.fgiBar.style.width = `${Math.max(0, Math.min(100, fgi.value))}%`;
      }
      if (n.maBtn.className !== maCls) n.maBtn.className = maCls;
      n.maBtn.setAttribute('aria-expanded', String(_activeKind === 'ma'));
      if (n.maVal) n.maVal.textContent = b20Txt;
      if (n.maP) n.maP.textContent = pShortTxt;
      if (n.maAct) n.maAct.textContent = adv.shortTag;
      if (n.hoverEl) n.hoverEl.textContent = `悬停 ${barYmd.slice(5)}`;
      hud.hidden = false;
      _refreshOpenPop();
      return;
    }

    const parts = [];

    if (crypto) {
      if (fgi) {
        const dt = fgi.d7 != null && fgi.d7 !== 0 ? `${fgi.d7 > 0 ? '↑' : '↓'}${Math.abs(fgi.d7)}` : '';
        const pct = Math.max(0, Math.min(100, fgi.value));
        parts.push(
          `<button type="button" class="rh-pill rh-pill-fgi ${fgi.cls}${_activeKind === 'fgi' ? ' is-active' : ''}${_pinnedKind === 'fgi' ? ' is-pinned' : ''}" data-rh-kind="fgi" aria-haspopup="dialog" aria-expanded="${_activeKind === 'fgi'}" title="悬停或点击查看加密贪婪与恐慌指数详情 (${fgi.ymd})">` +
            `<i class="rh-dot" aria-hidden="true"></i>` +
            `<span class="rh-lbl">贪婪恐慌</span>` +
            `<b class="rh-val">${fgi.value}</b>` +
            `<span class="rh-tag">${esc(fgi.label)}</span>` +
            `<span class="rh-delta"${dt ? '' : ' hidden'}>${dt}</span>` +
            `<span class="rh-mini-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>` +
          `</button>`
        );
      } else {
        parts.push(
          `<button type="button" class="rh-pill rh-pill-fgi fgi-mid${_activeKind === 'fgi' ? ' is-active' : ''}" data-rh-kind="fgi" aria-haspopup="dialog" aria-expanded="${_activeKind === 'fgi'}" title="加密贪婪与恐慌指数 (${barYmd} 无历史数据)">` +
            `<span class="rh-lbl">贪婪恐慌</span>` +
            `<b class="rh-val">—</b>` +
          `</button>`
        );
      }
    }

    const pShort = pShortTxt ? ` <small class="rh-p">${pShortTxt}</small>` : '';
    parts.push(
      `<button type="button" class="${maCls}" data-rh-kind="ma" aria-haspopup="dialog" aria-expanded="${_activeKind === 'ma'}" title="悬停或点击查看 MA20/60/120 偏离率及开仓/减仓建议">` +
        `<span class="rh-lbl">MA20偏离</span>` +
        `<b class="rh-val">${esc(b20Txt)}</b>${pShort}` +
        `<span class="rh-sep" aria-hidden="true">·</span>` +
        `<span class="rh-action">${esc(adv.shortTag)}</span>` +
      `</button>`
    );

    if (isHovering) {
      parts.push(`<span class="rh-hover-date" title="当前读数对应鼠标悬停的历史 K 线">悬停 ${esc(barYmd.slice(5))}</span>`);
    }

    hud.innerHTML = parts.join('');
    const fgiBtn = hud.querySelector('.rh-pill-fgi');
    const maBtn = hud.querySelector('.rh-pill-ma');
    hud._rhShape = shapeKey;
    hud._rhNodes = {
      fgiBtn,
      fgiVal: fgiBtn?.querySelector('.rh-val') || null,
      fgiTag: fgiBtn?.querySelector('.rh-tag') || null,
      fgiDelta: fgiBtn?.querySelector('.rh-delta') || null,
      fgiBar: fgiBtn?.querySelector('.rh-mini-bar > i') || null,
      maBtn,
      maVal: maBtn?.querySelector('.rh-val') || null,
      maP: maBtn?.querySelector('.rh-p') || null,
      maAct: maBtn?.querySelector('.rh-action') || null,
      hoverEl: hud.querySelector('.rh-hover-date') || null,
    };
    hud.hidden = false;
    _refreshOpenPop();
  }

  function isPopOpen() {
    return !!(_popEl && !_popEl.hidden && !_popEl.classList.contains('is-closing'));
  }

  function setup() {
    _wireDomEvents();
    render(null);
  }

  const api = {
    DEFAULT_CRYPTO,
    FNG_REGIMES,
    isCryptoSymbol,
    tsToYmd,
    fngAt,
    maDeviationAt,
    evaluateMaAdvice,
    render,
    closePop,
    isPopOpen,
    setup,
  };

  root.ReplayHud = api;
  if (typeof module !== 'undefined') module.exports = api;
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', setup, { once: true });
    else setup();
  }
})(typeof window !== 'undefined' ? window : globalThis);
