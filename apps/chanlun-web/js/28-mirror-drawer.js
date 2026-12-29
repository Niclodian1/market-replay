// js/28-mirror-drawer.js — 统一「历史镜像」同屏对照抽屉与内联面板
// 依赖：TagRegistry (06-tag-registry.js)、CaseIndex (28-case-index.js)、RetrievalCore (28-retrieval-core.js)、MarketShared (00-market-shared.js)
// 零主图破坏：固定右侧浮层抽屉（外层 pointer-events:none，不阻挡主图点选钉住 T0 与步进）；
// 单实例复用 LightweightCharts v5 同屏对照窗格，支持 T0 对齐、相对轴、十字光标联动、后续遮罩逐根揭示与双主题/移动端 390×844 适配。
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const RC = () => root.RetrievalCore;
  const CI = () => root.CaseIndex;
  const TRG = () => root.TagRegistry;
  const MS = () => root.MarketShared;

  const esc = s => (MS()?.esc ? MS().esc(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));

  const HELPFULNESS_KEY = 'chanlun.mirrorHelpfulness.v1';
  const REL_BASE_SEC = 1700000000;

  const SOURCE_LABEL = {
    live_trade: '实盘',
    practice_trade: '练习',
    practice_decision: '决策',
    replay_journal: '复盘',
    struct_annotation: '标注',
    trader_replay: '交易员',
    market_scan: '市场片段',
  };

  const CHOICE_LABEL = {
    buy: '开仓',
    wait: '等待',
    skip: '放弃',
    note: '标注',
  };

  const DECISION_LABEL = {
    long: '看多',
    short: '看空',
    wait: '等待',
    skip: '放弃',
  };

  // ==================== 镜像帮助度持久化（记录 decision_pre vs decision_post） ====================
  function loadHelpfulness() {
    try {
      const raw = localStorage.getItem(HELPFULNESS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  function saveHelpfulness(arr) {
    try {
      localStorage.setItem(HELPFULNESS_KEY, JSON.stringify((arr || []).slice(-300)));
    } catch {}
  }
  function recordDecisionLog(anchorKey, decision, phase, ctx) {
    if (!anchorKey || !decision) return null;
    const list = loadHelpfulness();
    let row = list.find(x => x.key === anchorKey);
    const now = Date.now();
    if (!row) {
      row = {
        key: anchorKey,
        mode: ctx?.mode || 'practice',
        tf: ctx?.tf || '1D',
        pre: decision,
        post: decision,
        changed: false,
        at: now,
        updatedAt: now,
      };
      list.push(row);
    } else if (phase === 'post') {
      row.post = decision;
      row.changed = row.post !== row.pre;
      row.updatedAt = now;
    }
    saveHelpfulness(list);
    return row;
  }
  function helpfulnessStats() {
    const list = loadHelpfulness();
    const total = list.length;
    const changed = list.filter(x => x.changed).length;
    return { total, changed };
  }

  // ==================== 状态 ====================
  const ST = {
    open: false,
    loading: false,
    scanningDomainB: false,
    ctx: {
      mode: 'main',
      sym: '',
      tf: '1D',
      bars: [],
      barIdx: -1,
      t0: null,
      dir: 0,
      blind: false,
      revealed: false,
      decisionCommitted: false,
      sessionId: null,
      sessionStart: null,
      sessionEnd: null,
      rs20: null,
      dailyCtx: null,
      pinned: false,
    },
    blindTier: 'standard', // 'strict' | 'standard'
    dirFilter: 0,          // 0 (long & short split) | 1 (long) | -1 (short)
    tfMode: 'exact',       // 'exact' | 'family'
    sourceFilter: 'all',   // 'all' | 'curated' | 'inbox' | 'decisions'
    weightMode: 'balanced',// 'balanced' | 'shape' | 'structure' | 'tags'
    includeNoise: false,
    includeBelowP85: false,
    horizon: 20,           // 5 | 20 | 60
    advOpen: false,
    tagPickerOpen: false,
    tagPickerTier: 'setup',// 'setup' | 'auto' | 'review'
    pinnedTags: [],        // TagRef[]
    relaxedNotes: [],      // string[]
    // 盲测决策状态（按锚点 key 跟踪）
    decisionMap: new Map(), // anchorKey -> { pre, post, committed }
    // 检索结果
    result: null,
    domainB: null,
    // 缓存样本 K 线（用于 L1 Canvas 与 L2 LWC）
    barsCache: new Map(),
    // L2 同屏对照状态（单实例 LWC v5 复用）
    compare: {
      open: false,
      match: null,
      fromDomainB: false,
      bars: [],
      t0Idx: -1,
      revealSteps: 0,      // T0 后已揭示根数
      curtainOn: true,
      chartBundle: null,
      chartHost: null,
      crosshairRel: null,
      mainSubWired: false,
      mainSubHandler: null,
      relMeta: [],         // [{ relIdx, synthTime, origTs, bar }]
    },
    rootEl: null,
    refreshTimer: null,
    searchSeq: 0,
  };

  function currentAnchorKey(ctx = ST.ctx) {
    const t0 = ctx.t0 || (ctx.bars?.length ? readBarTs(ctx.bars[ctx.barIdx >= 0 ? ctx.barIdx : ctx.bars.length - 1]) : 0);
    return `${ctx.mode || 'main'}|${ctx.sessionId ?? ''}|${ctx.sym || ''}|${ctx.tf || ''}|${t0 || 0}`;
  }

  function readBarTs(b) {
    if (!b) return null;
    if (Array.isArray(b)) return Number(b[0]);
    if (typeof b === 'object') return Number(b.time ?? b.t);
    return null;
  }

  function normTupleBars(rawBars) {
    if (!Array.isArray(rawBars)) return [];
    const out = [];
    for (let i = 0; i < rawBars.length; i++) {
      const b = rawBars[i];
      if (!b) continue;
      if (Array.isArray(b) && b.length >= 5) {
        const t = Number(b[0]), o = Number(b[1]), h = Number(b[2]), l = Number(b[3]), c = Number(b[4]);
        const v = b.length >= 6 && b[5] != null && Number.isFinite(Number(b[5])) ? Number(b[5]) : null;
        if (Number.isFinite(t) && Number.isFinite(c) && c > 0) out.push([t, o, h, l, c, v]);
      } else if (typeof b === 'object') {
        const t = Number(b.time ?? b.t), o = Number(b.open ?? b.o), h = Number(b.high ?? b.h), l = Number(b.low ?? b.l), c = Number(b.close ?? b.c);
        const vRaw = b.volume ?? b.vol ?? b.v;
        const v = vRaw != null && Number.isFinite(Number(vRaw)) ? Number(vRaw) : null;
        if (Number.isFinite(t) && Number.isFinite(c) && c > 0) out.push([t, o, h, l, c, v]);
      }
    }
    return out;
  }

  function fmtDateShort(ts, tf) {
    if (!Number.isFinite(Number(ts))) return '—';
    const ms = MS();
    if (ms?.fmtBjt) return ms.fmtBjt(Number(ts), tf !== '1D' && tf !== '1W');
    return new Date((Number(ts) + 8 * 3600) * 1000).toISOString().slice(0, (tf === '1D' || tf === '1W') ? 10 : 16).replace('T', ' ');
  }

  function fmtPct1(p) {
    return Number.isFinite(p) ? `${(p * 100).toFixed(0)}%` : '—';
  }

  function fmtSignedR(v, d = 2) {
    if (!Number.isFinite(v)) return '—';
    return `${v >= 0 ? '+' : ''}${v.toFixed(d)}R`;
  }

  function isBlindLocked() {
    return Boolean(ST.ctx.blind && !ST.ctx.revealed);
  }

  function isMarketUnlocked() {
    if (!isBlindLocked()) return true;
    if (ST.blindTier === 'strict') return false;
    const dec = ST.decisionMap.get(currentAnchorKey());
    return Boolean(ST.ctx.decisionCommitted || dec?.committed);
  }

  // ==================== 从当前主图获取查询上下文（彻底修复“永远查最后一根”Bug） ====================
  function resolveDefaultMainContext() {
    const blind = typeof trLocked === 'function' && trLocked();
    const revealed = typeof TR !== 'undefined' && TR.active && !!TR.revealed;
    const mode = (typeof TR !== 'undefined' && TR.active) ? 'practice' : 'main';
    const tf = typeof activeTF !== 'undefined' ? activeTF : '1D';
    const sym = typeof currentSym !== 'undefined' ? currentSym : (typeof DATA !== 'undefined' ? DATA?.meta?.symbol || '' : '');
    const sessionId = (typeof TR !== 'undefined' && TR.active) ? (TR.archiveId ?? null) : null;

    // 优先使用 @retrieval-arch 在主图侧提供的 window.getVisibleRightBar(220)
    if (typeof root.getVisibleRightBar === 'function') {
      try {
        const vis = root.getVisibleRightBar(220);
        if (vis && Array.isArray(vis.bars) && vis.bars.length >= 6) {
          const bars = normTupleBars(vis.bars);
          const barIdx = Number.isInteger(vis.barIdx) ? Math.min(vis.barIdx, bars.length - 1) : bars.length - 1;
          const t0 = vis.t0 ?? readBarTs(vis.bar) ?? (bars[barIdx]?.[0] ?? null);
          return { mode, sym: vis.sym || sym, tf: vis.tf || tf, bars, barIdx, t0, blind, revealed, sessionId, pinned: false };
        }
      } catch {}
    }

    // 降级：curBar + prBars(tailLimit: 220)
    if (typeof curBar === 'function' && typeof prBars === 'function') {
      const bar = curBar();
      if (bar) {
        const bars = normTupleBars(prBars(-Infinity, bar.time, { tailLimit: 220 }));
        if (bars.length >= 6) {
          return { mode, sym, tf, bars, barIdx: bars.length - 1, t0: bar.time, blind, revealed, sessionId, pinned: false };
        }
      }
    }
    return { mode, sym, tf, bars: [], barIdx: -1, t0: null, blind, revealed, sessionId, pinned: false };
  }

  function applyContextPatch(ctx = {}) {
    const base = (!ctx.bars || !ctx.bars.length) ? resolveDefaultMainContext() : null;
    const nextBars = ctx.bars ? normTupleBars(ctx.bars) : (base ? base.bars : ST.ctx.bars);
    const barIdx = Number.isInteger(ctx.barIdx)
      ? Math.max(0, Math.min(ctx.barIdx, nextBars.length - 1))
      : (base && base.barIdx >= 0 ? base.barIdx : nextBars.length - 1);
    const t0 = ctx.t0 ?? (nextBars[barIdx]?.[0] ?? (base?.t0 ?? null));

    const prevKey = currentAnchorKey(ST.ctx);
    ST.ctx = {
      mode: ctx.mode || base?.mode || ST.ctx.mode || 'main',
      sym: ctx.sym ?? base?.sym ?? ST.ctx.sym ?? '',
      tf: (RC()?.tfNorm ? RC().tfNorm(ctx.tf || base?.tf || ST.ctx.tf || '1D') : (ctx.tf || base?.tf || '1D')),
      bars: nextBars,
      barIdx,
      t0,
      dir: ctx.dir ?? ST.ctx.dir ?? 0,
      blind: ctx.blind !== undefined ? !!ctx.blind : (base ? !!base.blind : ST.ctx.blind),
      revealed: ctx.revealed !== undefined ? !!ctx.revealed : (base ? !!base.revealed : ST.ctx.revealed),
      decisionCommitted: ctx.decisionCommitted !== undefined ? !!ctx.decisionCommitted : (ST.ctx.decisionCommitted && prevKey === currentAnchorKey({ ...ST.ctx, ...ctx, t0 })),
      sessionId: ctx.sessionId !== undefined ? ctx.sessionId : (base ? base.sessionId : ST.ctx.sessionId),
      sessionStart: ctx.sessionStart ?? ST.ctx.sessionStart ?? null,
      sessionEnd: ctx.sessionEnd ?? ST.ctx.sessionEnd ?? null,
      rs20: ctx.rs20 ?? null,
      dailyCtx: ctx.dailyCtx ?? null,
      pinned: ctx.pinned !== undefined ? !!ctx.pinned : false,
    };

    if (ctx.dir != null) {
      ST.dirFilter = (ctx.dir === 1 || ctx.dir === 'long' || ctx.dir === '多') ? 1
        : (ctx.dir === -1 || ctx.dir === 'short' || ctx.dir === '空') ? -1 : 0;
    }
    if (Array.isArray(ctx.lockedTags) || Array.isArray(ctx.tagRefs)) {
      const reg = TRG();
      const rawList = [...(ctx.tagRefs || []), ...(ctx.lockedTags || [])];
      ST.pinnedTags = reg ? reg.normalizeTags(rawList) : rawList.map(x => (typeof x === 'string' ? { id: x, facet: x.split(':')[0] || 'loc', label: x } : x));
      ST.relaxedNotes = [];
    }
    if (ctx.decisionCommitted) {
      const k = currentAnchorKey(ST.ctx);
      const prev = ST.decisionMap.get(k) || { pre: null, post: null, committed: false };
      ST.decisionMap.set(k, { ...prev, committed: true });
    }
  }

  // ==================== 核心检索执行 ====================
  async function runSearch({ rebuildIndex = false, scanDomainB = false } = {}) {
    const rc = RC();
    const ci = CI();
    if (!rc || !ci) return;
    const seq = ++ST.searchSeq;
    ST.loading = true;
    renderDrawer();

    try {
      if (rebuildIndex) await ci.rebuild();
      else await ci.init();

      let samples = await ci.getSamples({ onlyIndexed: true });
      if (!ST.includeNoise) {
        samples = samples.filter(s => s.rating !== 'noise');
      }
      if (ST.sourceFilter === 'curated') {
        samples = samples.filter(s => s.curated);
      } else if (ST.sourceFilter === 'inbox') {
        samples = samples.filter(s => s.pending || s.source === 'practice_trade');
      } else if (ST.sourceFilter === 'decisions') {
        samples = samples.filter(s => s.choice === 'wait' || s.choice === 'skip' || s.source === 'practice_decision');
      }

      const blind = isBlindLocked();
      const revealed = Boolean(ST.ctx.revealed);
      const decisionSubmitted = isMarketUnlocked();
      const hasUserTags = ST.pinnedTags.length > 0;
      const effWeightMode = ST.weightMode === 'balanced' && hasUserTags ? 'tags' : ST.weightMode;

      const res = rc.search(
        {
          bars: ST.ctx.bars,
          barIdx: ST.ctx.barIdx,
          sym: ST.ctx.sym,
          tf: ST.ctx.tf,
          dir: ST.dirFilter,
          blind,
          revealed,
          sessionId: ST.ctx.sessionId,
          sessionStart: ST.ctx.sessionStart,
          sessionEnd: ST.ctx.sessionEnd,
          rs20: ST.ctx.rs20,
          dailyCtx: ST.ctx.dailyCtx,
        },
        samples,
        {
          blind,
          revealed,
          decisionSubmitted,
          dir: ST.dirFilter,
          tfMode: ST.tfMode,
          topK: 10,
          pinnedTags: ST.pinnedTags,
          weightMode: effWeightMode,
          includeBelowP85: ST.includeBelowP85,
          idfMap: ci.getIdfMap?.(),
          calibration: ci.getCalibration?.(),
        },
      );

      if (seq !== ST.searchSeq) return;
      ST.result = res;
      ST.loading = false;
      renderDrawer();

      // 异步预取 Top-10 样本 K 线并绘制 L1 Canvas 缩略叠影卡
      hydrateVisibleThumbnails(res.matches, false, seq);

      // 域 B「市场历史片段」：个人命中 <5 自动触发（或手动点击触发），绝不混入我的执行统计
      const needDomainB = scanDomainB || (res.matches.length < 5 && ST.ctx.bars.length >= 24);
      if (needDomainB) {
        runDomainBScan(seq);
      } else {
        ST.domainB = null;
      }
    } catch (err) {
      console.warn('[MirrorDrawer.runSearch]', err);
      if (seq === ST.searchSeq) {
        ST.loading = false;
        renderDrawer();
      }
    }
  }

  async function runDomainBScan(seq = ST.searchSeq) {
    const ci = CI();
    if (!ci || typeof ci.scanMarketAnalogues !== 'function' || !ST.ctx.bars.length) return;
    ST.scanningDomainB = true;
    renderDomainBHost();
    try {
      const blind = isBlindLocked();
      const revealed = Boolean(ST.ctx.revealed);
      const decisionSubmitted = isMarketUnlocked();
      const bRes = await ci.scanMarketAnalogues(
        {
          bars: ST.ctx.bars,
          barIdx: ST.ctx.barIdx,
          sym: ST.ctx.sym,
          tf: ST.ctx.tf,
          dir: ST.dirFilter,
          blind,
          revealed,
          descriptor: ST.result?.query?.descriptor,
        },
        {
          blind,
          revealed,
          decisionSubmitted,
          tfMode: ST.tfMode,
          topK: 6,
          includeBelowP85: false,
        },
      );
      if (seq !== ST.searchSeq) return;
      ST.domainB = bRes;
      ST.scanningDomainB = false;
      renderDomainBHost();
      hydrateVisibleThumbnails(bRes.matches || [], true, seq);
    } catch (err) {
      console.warn('[MirrorDrawer.runDomainBScan]', err);
      if (seq === ST.searchSeq) {
        ST.scanningDomainB = false;
        renderDomainBHost();
      }
    }
  }

  async function loadBarsForSample(sample) {
    if (!sample) return [];
    if (ST.barsCache.has(sample.id)) return ST.barsCache.get(sample.id);
    if (Array.isArray(sample._bars) && sample._bars.length) {
      ST.barsCache.set(sample.id, sample._bars);
      return sample._bars;
    }
    const ci = CI();
    if (!ci) return [];
    try {
      const bars = await ci.loadSampleBars(sample);
      const norm = normTupleBars(bars);
      if (norm.length) ST.barsCache.set(sample.id, norm);
      return norm;
    } catch {
      return [];
    }
  }

  function findT0IndexInBars(bars, sample) {
    if (!bars.length) return -1;
    const t0 = Number(sample?.barRef?.t0 ?? sample?.t0);
    if (Number.isFinite(t0) && t0 > 0) {
      let best = -1;
      for (let i = 0; i < bars.length; i++) {
        if (bars[i][0] <= t0) best = i;
        else break;
      }
      if (best >= 0) return best;
    }
    return Math.min(bars.length - 1, Math.max(0, Math.floor(bars.length * 0.65)));
  }

  // ==================== L1 高信息 Canvas 2D 缩略 K 线卡（真实蜡烛 + MA20/60 + T0 竖线 + 当前轮廓叠影 + 盲测遮罩） ====================
  function drawL1Canvas(canvas, caseBars, sample, queryBars, opts = {}) {
    if (!canvas || !caseBars || caseBars.length < 4) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth || 310;
    const H = canvas.clientHeight || 96;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const light = document.documentElement.dataset.theme === 'light';
    const pal = {
      bg: light ? '#f8fafc' : '#0b1019',
      grid: light ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.06)',
      up: light ? '#059669' : '#26a69a',
      down: light ? '#dc2626' : '#ef5350',
      ma20: '#f59e0b',
      ma60: '#3b82f6',
      t0: light ? 'rgba(37,99,235,0.75)' : 'rgba(96,165,250,0.85)',
      ghost: light ? 'rgba(124,58,237,0.85)' : 'rgba(192,132,252,0.9)',
      curtainBg: light ? 'rgba(226,232,240,0.88)' : 'rgba(15,23,42,0.86)',
      curtainStripe: light ? 'rgba(100,116,139,0.16)' : 'rgba(148,163,184,0.14)',
      text: light ? '#475569' : '#94a3b8',
    };

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, W, H);

    const blindMask = Boolean(opts.blindMask);
    const t0Idx = findT0IndexInBars(caseBars, sample);
    const preCount = 34;
    const postCount = 20;
    const loIdx = Math.max(0, t0Idx - preCount + 1);
    const hiIdx = Math.min(caseBars.length - 1, t0Idx + postCount);
    const visibleEnd = blindMask ? t0Idx : hiIdx;
    const totalSlots = (t0Idx - loIdx + 1) + postCount; // 固定右侧预留 postCount 槽位，保持 T0 位置一致
    const t0Rel = t0Idx - loIdx;

    // 预计算 MA20 / MA60（严格基于历史数组）
    const maOf = (idx, p) => {
      if (idx + 1 < p) return null;
      let s = 0;
      for (let k = idx - p + 1; k <= idx; k++) s += caseBars[k][4];
      return s / p;
    };

    let minP = Infinity, maxP = -Infinity;
    for (let i = loIdx; i <= visibleEnd; i++) {
      if (caseBars[i][3] < minP) minP = caseBars[i][3];
      if (caseBars[i][2] > maxP) maxP = caseBars[i][2];
    }

    // 计算当前查询 K 线在 T0 左侧的归一化轮廓（对齐 T0 收盘价与前段波动率）
    let ghostPts = null;
    if (Array.isArray(queryBars) && queryBars.length >= 6 && t0Idx >= 4) {
      const qWin = Math.min(t0Rel + 1, queryBars.length, preCount);
      const qSlice = queryBars.slice(queryBars.length - qWin);
      const qT0Close = qSlice[qSlice.length - 1][4];
      const cT0Close = caseBars[t0Idx][4];
      const calcVol = arr => {
        let sum = 0, cnt = 0;
        for (let k = 1; k < arr.length; k++) {
          const r = Math.abs(arr[k][4] - arr[k - 1][4]) / Math.max(arr[k - 1][4], 1e-9);
          sum += r; cnt++;
        }
        return cnt ? Math.max(sum / cnt, 1e-4) : 0.01;
      };
      const cSlicePre = caseBars.slice(Math.max(0, t0Idx - qWin + 1), t0Idx + 1);
      const scale = calcVol(cSlicePre) / calcVol(qSlice);
      ghostPts = [];
      for (let k = 0; k < qWin; k++) {
        const slot = t0Rel - (qWin - 1 - k);
        const relRet = (qSlice[k][4] - qT0Close) / Math.max(qT0Close, 1e-9);
        const projP = cT0Close * (1 + relRet * scale);
        ghostPts.push({ slot, price: projP });
        if (projP < minP) minP = projP;
        if (projP > maxP) maxP = projP;
      }
    }

    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return;
    const padP = (maxP - minP) * 0.1 || maxP * 0.01 || 1;
    minP -= padP; maxP += padP;
    const span = maxP - minP || 1;

    const padX = 5, padY = 6;
    const iw = W - padX * 2, ih = H - padY * 2;
    const xOf = slot => padX + (slot + 0.5) * (iw / Math.max(1, totalSlots));
    const yOf = p => padY + (1 - (p - minP) / span) * ih;
    const candleW = Math.max(1.5, Math.min(5.5, (iw / Math.max(1, totalSlots)) * 0.68));

    // 中线参考网格
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, padY + ih * 0.5);
    ctx.lineTo(W - padX, padY + ih * 0.5);
    ctx.stroke();

    // 画 MA60 & MA20
    const drawMa = (period, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      let started = false;
      for (let i = loIdx; i <= visibleEnd; i++) {
        const m = maOf(i, period);
        if (m == null) continue;
        const x = xOf(i - loIdx), y = yOf(m);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    drawMa(60, pal.ma60);
    drawMa(20, pal.ma20);

    // 画真实 OHLC 蜡烛（盲测时严格止于 visibleEnd === t0Idx）
    for (let i = loIdx; i <= visibleEnd; i++) {
      const b = caseBars[i];
      const slot = i - loIdx;
      const x = xOf(slot);
      const isUp = b[4] >= b[1];
      ctx.strokeStyle = isUp ? pal.up : pal.down;
      ctx.fillStyle = isUp ? pal.up : pal.down;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yOf(b[2]));
      ctx.lineTo(x, yOf(b[3]));
      ctx.stroke();
      const yO = yOf(b[1]), yC = yOf(b[4]);
      const top = Math.min(yO, yC);
      const bh = Math.max(1.2, Math.abs(yC - yO));
      ctx.fillRect(x - candleW / 2, top, candleW, bh);
    }

    // T0 左侧叠画当前查询 K 线归一化虚线轮廓
    if (ghostPts && ghostPts.length >= 2) {
      ctx.save();
      ctx.strokeStyle = pal.ghost;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      for (let k = 0; k < ghostPts.length; k++) {
        const x = xOf(ghostPts[k].slot), y = yOf(ghostPts[k].price);
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // T0 锚点竖线
    const xT0 = xOf(t0Rel);
    ctx.save();
    ctx.strokeStyle = pal.t0;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(xT0, 2);
    ctx.lineTo(xT0, H - 2);
    ctx.stroke();
    ctx.restore();

    // T0 标签
    ctx.fillStyle = pal.t0;
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.fillText('T0', Math.min(W - 18, xT0 + 2), 11);

    // 盲测右侧遮罩幕布
    if (blindMask) {
      const mx = xT0 + candleW * 0.6;
      if (mx < W - 4) {
        ctx.save();
        ctx.fillStyle = pal.curtainBg;
        ctx.fillRect(mx, 0, W - mx, H);
        ctx.beginPath();
        ctx.rect(mx, 0, W - mx, H);
        ctx.clip();
        ctx.strokeStyle = pal.curtainStripe;
        ctx.lineWidth = 6;
        for (let sx = mx - H; sx < W + H; sx += 14) {
          ctx.beginPath();
          ctx.moveTo(sx, 0);
          ctx.lineTo(sx + H, H);
          ctx.stroke();
        }
        ctx.restore();
        ctx.fillStyle = pal.text;
        ctx.font = '600 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('盲测遮罩', mx + (W - mx) / 2, H / 2 + 3);
        ctx.textAlign = 'left';
      }
    }
  }

  async function hydrateVisibleThumbnails(matches, isDomainB, seq) {
    if (!Array.isArray(matches) || !matches.length) return;
    const queryBars = ST.result?.query?.barsSlice || ST.ctx.bars;
    const blindMask = isBlindLocked();
    for (let i = 0; i < matches.length; i++) {
      if (seq !== ST.searchSeq) return;
      const m = matches[i];
      const bars = await loadBarsForSample(m.sample);
      if (seq !== ST.searchSeq) return;
      const sel = `canvas[data-md-canvas="${isDomainB ? 'b' : 'a'}:${i}"]`;
      const cvs = ST.rootEl?.querySelector(sel);
      const wrap = cvs?.closest('.md-canvas-wrap');
      if (cvs && bars.length) {
        drawL1Canvas(cvs, bars, m.sample, queryBars, { blindMask });
      }
      wrap?.classList.remove('is-loading');
    }
  }

  // ==================== L2 单实例复用 LWC v5 同屏对照窗格 ====================
  function computeMaLine(bars, period, relMeta) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i][4];
      if (i >= period) sum -= bars[i - period][4];
      if (i >= period - 1 && relMeta[i]) {
        out.push({ time: relMeta[i].synthTime, value: sum / period });
      }
    }
    return out;
  }

  function ensureCompareChart(host) {
    const ms = MS();
    if (!host || !ms?.createStandardChart || !root.LightweightCharts) return null;
    if (ST.compare.chartBundle && ST.compare.chartHost === host) {
      return ST.compare.chartBundle;
    }
    if (ST.compare.chartBundle?.chart) {
      try { ST.compare.chartBundle.chart.remove(); } catch {}
    }
    const tfSec = RC()?.tfToSec ? RC().tfToSec(ST.compare.match?.sample?.tf || '1D') : 86400;
    const formatRel = t => {
      const hit = ST.compare.relMeta.find(x => x.synthTime === t);
      if (!hit) {
        const diff = Math.round((t - REL_BASE_SEC) / Math.max(60, tfSec));
        return diff === 0 ? 'T0' : (diff > 0 ? `T+${diff}` : `T${diff}`);
      }
      const r = hit.relIdx;
      return r === 0 ? 'T0' : (r > 0 ? `T+${r}` : `T${r}`);
    };
    const bundle = ms.createStandardChart(host, {
      precision: 2,
      rightOffset: 10,
      volVisible: true,
      macdOn: false,
      maSpecs: [
        { period: 20, color: '#f59e0b', lineWidth: 1.2 },
        { period: 60, color: '#3b82f6', lineWidth: 1.2 },
      ],
      tickMarkFormatter: formatRel,
      timeFormatter: t => {
        const hit = ST.compare.relMeta.find(x => x.synthTime === t);
        if (!hit) return formatRel(t);
        const relStr = hit.relIdx === 0 ? 'T0' : (hit.relIdx > 0 ? `T+${hit.relIdx}` : `T${hit.relIdx}`);
        if (isBlindLocked()) return relStr;
        return `${relStr} · ${fmtDateShort(hit.origTs, ST.compare.match?.sample?.tf)}`;
      },
    });
    if (!bundle) return null;

    // 对照图十字光标移动时更新相对坐标读数
    bundle.chart.subscribeCrosshairMove(param => {
      if (!param || param.time == null) {
        updateCompareCrosshairReadout(null);
        return;
      }
      const hit = ST.compare.relMeta.find(x => x.synthTime === param.time);
      updateCompareCrosshairReadout(hit || null);
    });

    ST.compare.chartBundle = bundle;
    ST.compare.chartHost = host;
    wireMainChartCrosshairSync();
    return bundle;
  }

  function wireMainChartCrosshairSync() {
    if (ST.compare.mainSubWired || typeof chart === 'undefined' || !chart?.subscribeCrosshairMove) return;
    const handler = param => {
      if (!ST.open || !ST.compare.open || !ST.compare.chartBundle) return;
      if (!param || param.time == null) return;
      const qBars = ST.ctx.bars;
      const qT0Idx = ST.ctx.barIdx;
      if (!qBars.length || qT0Idx < 0) return;
      const qTs = Number(param.time);
      let hitIdx = -1;
      for (let i = qBars.length - 1; i >= 0; i--) {
        if (qBars[i][0] <= qTs) { hitIdx = i; break; }
      }
      if (hitIdx < 0) return;
      const rel = hitIdx - qT0Idx;
      const peer = ST.compare.relMeta.find(x => x.relIdx === rel);
      if (peer && ST.compare.chartBundle.chart?.setCrosshairPosition) {
        try {
          ST.compare.chartBundle.chart.setCrosshairPosition(peer.bar[4], peer.synthTime, ST.compare.chartBundle.candle);
        } catch {}
        updateCompareCrosshairReadout(peer, true);
      }
    };
    try {
      chart.subscribeCrosshairMove(handler);
      ST.compare.mainSubWired = true;
      ST.compare.mainSubHandler = handler;
    } catch {}
  }

  function updateCompareCrosshairReadout(meta, fromMain = false) {
    const el = ST.rootEl?.querySelector('#mdCmpCross');
    if (!el) return;
    if (!meta) {
      el.textContent = '悬停主图或对照图联动查看 T-k 相对 K 线';
      return;
    }
    const relStr = meta.relIdx === 0 ? 'T0' : (meta.relIdx > 0 ? `T+${meta.relIdx}` : `T${meta.relIdx}`);
    const b = meta.bar;
    const chg = b[1] > 0 ? ((b[4] - b[1]) / b[1] * 100) : 0;
    const timePart = isBlindLocked() ? '' : ` · ${fmtDateShort(meta.origTs, ST.compare.match?.sample?.tf)}`;
    el.textContent = `${fromMain ? '🔗 主图联动 ' : ''}${relStr}${timePart} · O ${fmtPx(b[1])} H ${fmtPx(b[2])} L ${fmtPx(b[3])} C ${fmtPx(b[4])} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)`;
  }

  function fmtPx(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    const d = a >= 1000 ? 1 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6;
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function renderCompareChartData() {
    const host = ST.rootEl?.querySelector('#mdCmpChart');
    if (!host || !ST.compare.open || !ST.compare.bars.length) return;
    const bundle = ensureCompareChart(host);
    if (!bundle) return;

    const bars = ST.compare.bars;
    const t0Idx = ST.compare.t0Idx;
    const sample = ST.compare.match?.sample;
    const blindLock = isBlindLocked();
    const tfSec = RC()?.tfToSec ? RC().tfToSec(sample?.tf || '1D') : 86400;

    // 盲测未揭晓时强制锁死 revealSteps = 0，零后续 K 线泄露
    const maxPost = Math.max(0, bars.length - 1 - t0Idx);
    const allowedPost = blindLock ? 0 : (ST.compare.curtainOn ? Math.min(maxPost, ST.compare.revealSteps) : maxPost);
    const endIdx = Math.min(bars.length - 1, t0Idx + allowedPost);
    const startIdx = Math.max(0, t0Idx - 110);
    const sliced = bars.slice(startIdx, endIdx + 1);

    const relMeta = sliced.map((b, k) => {
      const relIdx = (startIdx + k) - t0Idx;
      return { relIdx, synthTime: REL_BASE_SEC + relIdx * tfSec, origTs: b[0], bar: b };
    });
    ST.compare.relMeta = relMeta;

    const prec = MS()?.calcPrecision ? MS().calcPrecision(sliced[sliced.length - 1][4], sample?.marketGroup === 'crypto' ? 'crypto' : 'stock') : 2;
    const minMove = Math.pow(10, -prec);
    bundle.candle.applyOptions({ priceFormat: { type: 'price', precision: prec, minMove } });

    bundle.candle.setData(relMeta.map(m => ({
      time: m.synthTime, open: m.bar[1], high: m.bar[2], low: m.bar[3], close: m.bar[4],
    })));
    bundle.vol.setData(relMeta.map(m => ({
      time: m.synthTime,
      value: Number.isFinite(m.bar[5]) ? m.bar[5] : 0,
      color: m.bar[4] >= m.bar[1] ? 'rgba(38,166,154,0.38)' : 'rgba(239,83,80,0.38)',
    })));

    // 计算 MA20 / MA60（使用截断前完整前序保证均线平滑不缺口）
    const fullPrefix = bars.slice(0, endIdx + 1);
    const metaOffset = startIdx;
    for (const msObj of bundle.maSeries) {
      const maData = [];
      let sum = 0;
      for (let i = 0; i < fullPrefix.length; i++) {
        sum += fullPrefix[i][4];
        if (i >= msObj.period) sum -= fullPrefix[i - msObj.period][4];
        if (i >= msObj.period - 1 && i >= metaOffset) {
          const m = relMeta[i - metaOffset];
          if (m) maData.push({ time: m.synthTime, value: sum / msObj.period });
        }
      }
      msObj.series.setData(maData);
    }

    // 标出 T0 锚点（以及揭晓后的离场点）
    if (bundle.markersApi) {
      const t0Meta = relMeta.find(m => m.relIdx === 0);
      const markers = [];
      if (t0Meta) {
        markers.push({
          time: t0Meta.synthTime,
          position: 'belowBar',
          color: '#3b82f6',
          shape: 'arrowUp',
          text: 'T0',
        });
      }
      if (!blindLock && sample?.closed && sample.closed > (sample.barRef?.t0 || sample.t0 || 0)) {
        const exMeta = relMeta.find(m => m.origTs >= sample.closed);
        if (exMeta) {
          markers.push({
            time: exMeta.synthTime,
            position: 'aboveBar',
            color: '#f59e0b',
            shape: 'arrowDown',
            text: '平仓',
          });
        }
      }
      bundle.markersApi.setMarkers(markers);
    }

    // T0 水平对齐 + 同步主图 barSpacing（如果主图可用）
    try {
      let spacing = 7;
      if (typeof chart !== 'undefined' && chart?.timeScale?.()?.options) {
        const mainSpacing = chart.timeScale().options().barSpacing;
        if (Number.isFinite(mainSpacing) && mainSpacing >= 2 && mainSpacing <= 30) spacing = mainSpacing;
      }
      bundle.chart.timeScale().applyOptions({ barSpacing: spacing, rightOffset: blindLock || ST.compare.curtainOn ? 14 : 8 });
      const t0Local = t0Idx - startIdx;
      const from = Math.max(0, t0Local - 38);
      const to = t0Local + Math.max(14, allowedPost + 6);
      bundle.chart.timeScale().setVisibleLogicalRange({ from, to });
    } catch {}
  }

  async function openCompareForMatch(match, fromDomainB = false) {
    if (!match) return;
    const wasOpen = ST.compare.open;
    ST.compare.open = true;
    ST.compare.match = match;
    ST.compare.fromDomainB = fromDomainB;
    ST.compare.revealSteps = 0;
    ST.compare.curtainOn = true;
    ST.compare.bars = [];
    ST.compare.t0Idx = -1;
    // 切换卡片时不销毁 #mdCmpChart 容器，复用唯一 LWC v5 实例
    updateActiveCardHighlight(match);
    renderComparePaneOnly();
    if (!wasOpen) syncShellCompareClasses();

    const bars = await loadBarsForSample(match.sample);
    if (!ST.compare.open || ST.compare.match !== match) return;
    ST.compare.bars = bars;
    ST.compare.t0Idx = findT0IndexInBars(bars, match.sample);
    renderComparePaneOnly();
    requestAnimationFrame(() => renderCompareChartData());
  }

  function updateActiveCardHighlight(activeMatch) {
    if (!ST.rootEl) return;
    ST.rootEl.querySelectorAll('.md-card[data-md="open-cmp"]').forEach(cardEl => {
      const isB = cardEl.dataset.b === '1';
      const idx = Number(cardEl.dataset.idx);
      const list = isB ? (ST.domainB?.matches || []) : (ST.result?.matches || []);
      cardEl.classList.toggle('is-active', Boolean(activeMatch && list[idx] === activeMatch));
    });
  }

  function syncShellCompareClasses() {
    if (!ST.rootEl) return;
    ST.rootEl.classList.toggle('has-compare', ST.compare.open);
    ST.rootEl.querySelector('.md-shell')?.classList.toggle('has-compare', ST.compare.open);
    const cmpWrap = ST.rootEl.querySelector('#mdCmpWrap');
    if (cmpWrap) cmpWrap.hidden = !ST.compare.open;
  }

  function closeComparePane() {
    ST.compare.open = false;
    ST.compare.match = null;
    syncShellCompareClasses();
    updateActiveCardHighlight(null);
  }

  function stepCompareReveal(delta) {
    if (!ST.compare.open || isBlindLocked()) return;
    const maxPost = Math.max(0, ST.compare.bars.length - 1 - ST.compare.t0Idx);
    if (delta === 'all') {
      ST.compare.curtainOn = false;
      ST.compare.revealSteps = maxPost;
    } else if (delta === 'reset') {
      ST.compare.curtainOn = true;
      ST.compare.revealSteps = 0;
    } else {
      ST.compare.curtainOn = true;
      ST.compare.revealSteps = Math.max(0, Math.min(maxPost, ST.compare.revealSteps + Number(delta || 1)));
      if (ST.compare.revealSteps >= maxPost) ST.compare.curtainOn = false;
    }
    renderComparePaneOnly();
    requestAnimationFrame(() => renderCompareChartData());
  }

  // ==================== 独立页面样式兜底（如 holding.html 未加载 main.css 时按需注入） ====================
  function ensureStandaloneStyles() {
    if (document.getElementById('mdStandaloneStyle')) return;
    let probe = document.getElementById('mirrorDrawerRoot');
    let createdProbe = false;
    if (!probe) {
      probe = document.createElement('div');
      probe.id = 'mirrorDrawerRoot';
      probe.hidden = true;
      document.body.appendChild(probe);
      createdProbe = true;
    }
    const pos = getComputedStyle(probe).position;
    if (createdProbe) probe.remove();
    if (pos === 'fixed') return;

    const st = document.createElement('style');
    st.id = 'mdStandaloneStyle';
    st.textContent = `
      :root {
        --surface: #0f1623; --surface-2: #151e2e; --plane: #0b111c; --hover: rgba(148,163,184,0.12);
        --border: rgba(148,163,184,0.2); --border-strong: rgba(148,163,184,0.36);
        --ink: #e2e8f0; --ink-2: #cbd5e1; --muted: #94a3b8;
        --accent: #60a5fa; --accent-soft: rgba(59,130,246,0.16); --accent-border: rgba(96,165,250,0.46);
        --up: #26a69a; --up-soft: rgba(38,166,154,0.16); --up-border: rgba(38,166,154,0.44);
        --down: #ef5350; --down-soft: rgba(239,83,80,0.16); --down-border: rgba(239,83,80,0.44);
        --mode-trainer: #f59e0b; --mode-trainer-soft: rgba(245,158,11,0.15); --mode-trainer-border: rgba(245,158,11,0.44);
      }
      :root[data-theme="light"] {
        --surface: #ffffff; --surface-2: #f8fafc; --plane: #f1f5f9; --hover: rgba(15,23,42,0.06);
        --border: rgba(15,23,42,0.12); --border-strong: rgba(15,23,42,0.24);
        --ink: #0f172a; --ink-2: #334155; --muted: #64748b;
        --accent: #2563eb; --accent-soft: rgba(37,99,235,0.1); --accent-border: rgba(37,99,235,0.38);
        --up: #059669; --up-soft: rgba(5,150,105,0.1); --up-border: rgba(5,150,105,0.36);
        --down: #dc2626; --down-soft: rgba(220,38,38,0.1); --down-border: rgba(220,38,38,0.36);
        --mode-trainer: #d97706; --mode-trainer-soft: rgba(217,119,6,0.1); --mode-trainer-border: rgba(217,119,6,0.38);
      }
      #mirrorDrawerRoot { position: fixed; inset: 0; z-index: 1200; pointer-events: none; display: flex; justify-content: flex-end; padding: 10px; box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
      #mirrorDrawerRoot[hidden] { display: none; }
      .md-shell { display: flex; align-items: stretch; justify-content: flex-end; gap: 10px; height: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; }
      .md-drawer { pointer-events: auto; width: min(460px, calc(100vw - 20px)); max-width: 100%; height: 100%; display: flex; flex-direction: column; overflow: hidden; background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); border-radius: 13px; box-shadow: 0 20px 54px rgba(0,0,0,0.42); box-sizing: border-box; }
      .md-cmp-pane { pointer-events: auto; width: min(560px, calc(100vw - 490px)); min-width: 340px; max-width: 100%; height: 100%; display: flex; flex-direction: column; overflow: hidden; background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); border-radius: 13px; box-shadow: 0 20px 54px rgba(0,0,0,0.44); box-sizing: border-box; }
      .md-cmp-pane[hidden] { display: none; }
      .md-head { padding: 10px 12px 8px; background: var(--surface-2); border-bottom: 1px solid var(--border); flex: 0 0 auto; }
      .md-head-top, .md-sec-head, .md-card-top, .md-card-sub, .md-bg-row, .md-tp-head, .md-cmp-info, .md-inline-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
      .md-title, .md-head-acts, .md-chip-bar, .md-filter-row, .md-adv-row, .md-relax-bar, .md-relaxed-info, .md-bg-btns, .md-tp-chips, .md-exec-line, .md-viol-row, .md-card-id, .md-card-chips, .md-card-out, .md-cmp-title, .md-cmp-acts, .md-inline-stats { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
      .md-anchor-pill { font-size: 11px; font-weight: 600; color: var(--ink-2); padding: 2px 7px; border-radius: 999px; background: var(--plane); border: 1px solid var(--border); max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .md-head-hint, .md-dim, .md-sc-sub, .md-ci, .md-lock-hint, .md-cmp-cross { font-size: 11px; color: var(--muted); }
      .md-head-hint { margin-top: 5px; }
      .md-controls { padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--plane); display: flex; flex-direction: column; gap: 7px; flex: 0 0 auto; }
      .md-body { flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; padding: 10px 12px 16px; display: flex; flex-direction: column; gap: 12px; }
      .md-sec, .md-cards, .md-inline-box { display: flex; flex-direction: column; gap: 7px; }
      .md-sec-head h4 { margin: 0; font-size: 12.5px; font-weight: 700; color: var(--ink); }
      .md-sec-head h4 small { font-weight: 500; font-size: 10.5px; color: var(--muted); margin-left: 5px; }
      .md-domain-b { padding-top: 10px; border-top: 1px dashed var(--border-strong); }
      #mirrorDrawerRoot .btn, .md-inline-box .btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; font: inherit; cursor: pointer; border-radius: 6px; transition: border-color 120ms ease, background-color 120ms ease; }
      #mirrorDrawerRoot .btn-primary, .md-inline-box .btn-primary { background: var(--accent); color: #fff; border: 1px solid var(--accent); font-weight: 600; }
      .md-mini { padding: 3px 8px !important; font-size: 11px !important; border-radius: 6px !important; line-height: 1.35 !important; white-space: nowrap; cursor: pointer; }
      .md-mini:not(.btn-primary) { background: var(--surface-2) !important; border: 1px solid var(--border-strong) !important; color: var(--ink) !important; }
      .md-mini:not(.btn-primary):hover:not(:disabled) { border-color: var(--accent-border) !important; }
      .md-mini.active { background: var(--accent-soft) !important; color: var(--accent) !important; border-color: var(--accent-border) !important; font-weight: 700; }
      #mirrorDrawerRoot .seg { display: inline-flex; border-radius: 6px; overflow: hidden; border: 1px solid var(--border); background: var(--surface); }
      #mirrorDrawerRoot .seg button { border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 11px; padding: 3px 7px; cursor: pointer; white-space: nowrap; }
      #mirrorDrawerRoot .seg button.active { background: var(--accent-soft); color: var(--accent); font-weight: 700; }
      .md-sel { height: 26px; padding: 0 7px; border-radius: 6px; font: inherit; font-size: 11.5px; background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); }
      .md-chip { display: inline-flex; align-items: center; gap: 3px; padding: 3px 8px; border-radius: 999px; font: inherit; font-size: 11px; line-height: 1.35; cursor: pointer; background: var(--surface-2); color: var(--ink-2); border: 1px solid var(--border); }
      .md-chip.is-soft { border-style: dashed; border-color: var(--accent-border); background: var(--accent-soft); }
      .md-chip.is-pinned { border-style: solid; border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); font-weight: 700; }
      .md-tag-popover { border: 1px solid var(--border-strong); border-radius: 10px; background: var(--surface); overflow: hidden; }
      .md-tp-head { padding: 7px 9px; background: var(--surface-2); border-bottom: 1px solid var(--border); }
      .md-tp-body { max-height: 220px; overflow-y: auto; padding: 8px 9px; display: flex; flex-direction: column; gap: 8px; }
      .md-tp-glbl { font-size: 10.5px; font-weight: 700; color: var(--muted); margin-bottom: 4px; }
      .md-blind-gate { padding: 8px 10px; border-radius: 9px; background: var(--mode-trainer-soft); border: 1px solid var(--mode-trainer-border); font-size: 11.5px; color: var(--ink); }
      .md-blind-gate.is-unlocked { background: var(--up-soft); border-color: var(--up-border); }
      .md-stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 7px; }
      .md-stat-col { padding: 8px 9px; border-radius: 9px; background: var(--surface-2); border: 1px solid var(--border); display: flex; flex-direction: column; gap: 3px; }
      .md-sc-head { display: flex; align-items: center; gap: 6px; font-size: 11.5px; }
      .md-sc-val { font-size: 12px; color: var(--ink); }
      .md-exec-box { padding: 7px 9px; border-radius: 9px; background: var(--plane); border: 1px solid var(--border); font-size: 11.5px; display: flex; flex-direction: column; gap: 5px; }
      .md-card, .md-inline-card { padding: 8px 9px; border-radius: 9px; background: var(--surface-2); border: 1px solid var(--border); cursor: pointer; display: flex; flex-direction: column; gap: 5px; color: var(--ink); }
      .md-card:hover, .md-inline-card:hover { border-color: var(--accent-border); }
      .md-card.is-active { border-color: var(--accent); }
      .md-inline-stats { padding: 6px 8px; border-radius: 8px; background: var(--plane); border: 1px solid var(--border); font-size: 11px; color: var(--ink); }
      .md-inline-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(195px, 1fr)); gap: 7px; }
      .md-inline-empty, .md-empty { padding: 12px 10px; border-radius: 8px; border: 1px dashed var(--border-strong); font-size: 11.5px; color: var(--muted); text-align: center; }
      .md-canvas-wrap { width: 100%; height: 96px; border-radius: 7px; overflow: hidden; border: 1px solid var(--border); background: var(--plane); }
      .md-canvas-wrap.sm { height: 74px; }
      .md-canvas { display: block; width: 100%; height: 100%; }
      .md-tier { font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; white-space: nowrap; }
      .md-tier.is-high { background: var(--up-soft); color: var(--up); border: 1px solid var(--up-border); }
      .md-tier.is-mid { background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-border); }
      .md-tier.is-weak { background: var(--plane); color: var(--muted); border: 1px solid var(--border); }
      .md-pill { display: inline-flex; align-items: center; gap: 2px; padding: 1px 6px; border-radius: 4px; font-size: 10.5px; line-height: 1.4; background: var(--plane); color: var(--ink-2); border: 1px solid var(--border); white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
      .md-pill.dim { color: var(--muted); }
      .md-pill.info, .md-pill.is-hit { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-border); }
      .md-pill.warn { background: var(--mode-trainer-soft); color: var(--mode-trainer); border-color: var(--mode-trainer-border); }
      .md-pill.down { background: var(--down-soft); color: var(--down); border-color: var(--down-border); }
      .md-dir.up, .md-body .up, .md-inline-box .up { color: var(--up); }
      .md-dir.down, .md-body .down, .md-inline-box .down { color: var(--down); }
      .md-cmp-head { padding: 9px 11px; background: var(--surface-2); border-bottom: 1px solid var(--border); display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .md-cmp-chart-wrap { position: relative; flex: 1 1 auto; min-height: 240px; background: var(--plane); }
      .md-cmp-chart { position: absolute; inset: 0; width: 100%; height: 100%; }
      .md-cmp-empty { position: absolute; inset: 0; display: grid; place-items: center; font-size: 12px; color: var(--muted); }
      .md-cmp-foot { padding: 8px 11px; border-top: 1px solid var(--border); background: var(--surface-2); display: flex; flex-direction: column; gap: 5px; }
      .md-cmp-lesson { font-size: 11.5px; color: var(--ink-2); background: var(--plane); border: 1px solid var(--border); border-radius: 7px; padding: 6px 8px; }
      .tnum { font-variant-numeric: tabular-nums; }
      @media (max-width: 900px) {
        #mirrorDrawerRoot { padding: 0; }
        .md-shell { flex-direction: column-reverse; width: 100vw; max-width: 100vw; gap: 0; }
        .md-drawer, .md-cmp-pane { width: 100vw; min-width: 0; max-width: 100vw; border-radius: 14px 14px 0 0; border-left: 0; border-right: 0; }
        .md-body { padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px)); }
        .md-cmp-foot { padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px)); }
        .md-shell.has-compare .md-drawer { height: 44%; border-radius: 0; }
        .md-cmp-pane { height: 56%; }
        .md-inline-cards { grid-template-columns: 1fr; }
      }
    `;
    document.head.appendChild(st);
  }

  // ==================== 渲染组件（稳定壳 + 持久化 #mdCmpChart 保证单实例 LWC v5 复用） ====================
  function ensureRoot() {
    ensureStandaloneStyles();
    if (ST.rootEl && ST.rootEl.querySelector('#mdDrawerMain')) return ST.rootEl;
    ST.rootEl = document.getElementById('mirrorDrawerRoot');
    if (!ST.rootEl) {
      ST.rootEl = document.createElement('div');
      ST.rootEl.id = 'mirrorDrawerRoot';
      ST.rootEl.hidden = true;
      document.body.appendChild(ST.rootEl);
    }
    ST.rootEl.innerHTML = `
      <div class="md-shell" role="dialog" aria-label="历史镜像">
        <aside id="mdCmpWrap" class="md-cmp-pane" aria-label="同屏 K 线对照" hidden>
          <div id="mdCmpHead" class="md-cmp-head"></div>
          <div class="md-cmp-chart-wrap">
            <div id="mdCmpChart" class="md-cmp-chart"></div>
            <div id="mdCmpEmpty" class="md-cmp-empty" hidden>正在加载该案例历史 K 线切片…</div>
          </div>
          <div id="mdCmpFoot" class="md-cmp-foot"></div>
        </aside>
        <div id="mdDrawerMain" class="md-drawer"></div>
      </div>`;
    if (!ST.rootEl.dataset.mdWired) {
      ST.rootEl.dataset.mdWired = '1';
      ST.rootEl.addEventListener('click', onClick);
      ST.rootEl.addEventListener('change', onChange);
    }
    return ST.rootEl;
  }

  function renderDirMarketStats(label, dirStats, horizon) {
    if (!dirStats) return '';
    const m = dirStats.market;
    if (m?.lockedUntilDecision) {
      return `<div class="md-stat-col is-locked">
        <div class="md-sc-head"><b>${esc(label)}</b><span class="md-dim tnum">N=${dirStats.n}</span></div>
        <div class="md-lock-hint">🔒 提交本笔判断后解锁市场演化分布</div>
      </div>`;
    }
    const h = m?.horizons?.[horizon];
    const n = h?.n || 0;
    let rateHtml = '<span class="md-dim">样本不足 (N&lt;5)</span>';
    if (h && !h.hideRatio && h.hit2RRate != null) {
      const ciLo = h.hit2RCI?.lo != null ? Math.round(h.hit2RCI.lo * 100) : null;
      const ciHi = h.hit2RCI?.hi != null ? Math.round(h.hit2RCI.hi * 100) : null;
      rateHtml = `<b class="tnum ${h.hit2RRate >= 0.4 ? 'up' : ''}">${fmtPct1(h.hit2RRate)}</b>` +
        (ciLo != null ? ` <small class="md-ci tnum">CI ${ciLo}–${ciHi}%</small>` : '');
    }
    const mfeStr = h?.medianMfeR != null ? fmtSignedR(h.medianMfeR, 1) : '—';
    const maeStr = h?.medianMaeR != null ? `-${Math.abs(h.medianMaeR).toFixed(1)}R` : '—';
    const smallBadge = n > 0 && n < 8 ? '<span class="md-pill warn">小样本</span>' : '';
    return `<div class="md-stat-col">
      <div class="md-sc-head"><b>${esc(label)}</b><span class="md-dim tnum">N=${n}</span>${smallBadge}</div>
      <div class="md-sc-val">先达 +2R 早于 -1R：${rateHtml}</div>
      <div class="md-sc-sub tnum">中位 MFE <b class="up">${mfeStr}</b> · 中位 MAE <b class="down">${maeStr}</b></div>
    </div>`;
  }

  function renderMyExecStats(summary) {
    const longMy = summary?.byDir?.long?.my;
    const shortMy = summary?.byDir?.short?.my;
    const pick = ST.dirFilter === 1 ? [longMy] : (ST.dirFilter === -1 ? [shortMy] : [longMy, shortMy]);
    const buyN = pick.reduce((a, x) => a + (x?.buyCount || 0), 0);
    const waitN = pick.reduce((a, x) => a + (x?.waitCount || 0), 0);
    const skipN = pick.reduce((a, x) => a + (x?.skipCount || 0), 0);
    const blindHidden = pick.some(x => x?.hiddenInBlind);
    const viols = summary?.topViolations || [];

    let detail = '';
    if (blindHidden) {
      detail = `<span class="md-dim">（盲测决策前仅展示历史次数与过程风控，不泄露盈亏）</span>`;
    } else {
      const avgRs = [];
      if (ST.dirFilter !== -1 && longMy?.buyAvgR != null) avgRs.push(`做多均 ${fmtSignedR(longMy.buyAvgR)}`);
      if (ST.dirFilter !== 1 && shortMy?.buyAvgR != null) avgRs.push(`做空均 ${fmtSignedR(shortMy.buyAvgR)}`);
      const waitR = (longMy?.waitHit2R20 ?? shortMy?.waitHit2R20);
      const skipR = (longMy?.skipHit2R20 ?? shortMy?.skipHit2R20);
      const parts = [];
      if (avgRs.length) parts.push(avgRs.join(' / '));
      if (waitR != null) parts.push(`等待后20根先到2R占 ${fmtPct1(waitR)}`);
      if (skipR != null) parts.push(`放弃后20根先到2R占 ${fmtPct1(skipR)}`);
      detail = parts.length ? `<span class="tnum">${esc(parts.join(' · '))}</span>` : '';
    }

    const violHtml = viols.length
      ? `<div class="md-viol-row">⚠ 相似盘面高频违纪：${viols.map(v => `<span class="md-pill down">${esc(v.label)} ×${v.count}</span>`).join('')}</div>`
      : '';

    return `<div class="md-exec-box">
      <div class="md-exec-line">
        <b>我的历史执行</b>
        <span class="tnum">开仓 <b>${buyN}</b> · 等待 <b>${waitN}</b> · 放弃 <b>${skipN}</b></span>
        ${detail}
      </div>
      ${violHtml}
    </div>`;
  }

  function renderBlindGateBar() {
    if (!isBlindLocked()) return '';
    const key = currentAnchorKey();
    const dec = ST.decisionMap.get(key);
    const hp = helpfulnessStats();
    const hpTxt = hp.total ? `镜像帮助度：已记 ${hp.total} 局 · 改判 ${hp.changed} 次` : '';

    if (ST.blindTier === 'strict') {
      return `<div class="md-blind-gate">
        <span>🔒 <b>严格盲测模式</b>：揭晓前锁定全部结果与市场分布，仅对照 T0 前 K 线形态与过程风控。</span>
      </div>`;
    }

    if (!dec?.committed && !ST.ctx.decisionCommitted) {
      return `<div class="md-blind-gate">
        <div class="md-bg-row">
          <span>📝 <b>先作答再解锁市场演化分布</b>（不剧透本题，仅解锁历史相似集的客观演化）：</span>
          <div class="md-bg-btns">
            <button type="button" class="btn md-mini" data-md="commit-dec" data-dec="long">看多</button>
            <button type="button" class="btn md-mini" data-md="commit-dec" data-dec="short">看空</button>
            <button type="button" class="btn md-mini" data-md="commit-dec" data-dec="wait">等待</button>
            <button type="button" class="btn md-mini" data-md="commit-dec" data-dec="skip">放弃</button>
          </div>
        </div>
      </div>`;
    }

    const preLbl = DECISION_LABEL[dec?.pre] || '已作答';
    const postLbl = DECISION_LABEL[dec?.post] || preLbl;
    const changed = dec?.pre && dec?.post && dec.pre !== dec.post;
    return `<div class="md-blind-gate is-unlocked">
      <div class="md-bg-row">
        <span>✓ 已提交初判：<b>${esc(preLbl)}</b>${changed ? ` → 改判 <b>${esc(postLbl)}</b>` : ''}（市场演化分布已解锁）</span>
        <div class="md-bg-btns">
          <span class="md-dim">改判：</span>
          ${['long', 'short', 'wait', 'skip'].map(d => `<button type="button" class="btn md-mini${dec?.post === d ? ' active' : ''}" data-md="revise-dec" data-dec="${d}">${DECISION_LABEL[d]}</button>`).join('')}
        </div>
      </div>
      ${hpTxt ? `<div class="md-dim" style="margin-top:3px;font-size:11px">${esc(hpTxt)}</div>` : ''}
    </div>`;
  }

  function renderTagPickerPopover() {
    if (!ST.tagPickerOpen) return '';
    const reg = TRG();
    if (!reg) return '';
    const blindLock = isBlindLocked();
    const pinnedSet = new Set(ST.pinnedTags.map(r => r.id));

    const tierTabs = [
      { id: 'setup', label: 'Setup 决策' },
      { id: 'auto', label: '✦ 自动指纹' },
      { id: 'review', label: '复盘定性 & 9类行情' },
    ];

    let bodyHtml = '';
    if (ST.tagPickerTier === 'review') {
      const reg9 = reg.REGIME9_LIST || [];
      bodyHtml += `<div class="md-tp-grp">
        <div class="md-tp-glbl">9 类行情转移${blindLock ? '（盲测中禁用事后面）' : ''}</div>
        <div class="md-tp-chips">
          ${reg9.map(r => {
            const rid = `rg.tr:${r.transition}`;
            const on = pinnedSet.has(rid);
            return `<button type="button" class="md-chip${on ? ' is-pinned' : ''}" data-md="pick-reg9" data-tr="${esc(r.transition)}"${blindLock ? ' disabled' : ''}>${esc(r.transition)}</button>`;
          }).join('')}
        </div>
      </div>`;
    }

    const entries = reg.listByTier(ST.tagPickerTier);
    const byFacet = new Map();
    for (const e of entries) {
      if (!byFacet.has(e.facet)) byFacet.set(e.facet, []);
      byFacet.get(e.facet).push(e);
    }
    for (const [facet, list] of byFacet.entries()) {
      const causal = reg.isCausalFacet(facet);
      const disabled = blindLock && !causal;
      bodyHtml += `<div class="md-tp-grp">
        <div class="md-tp-glbl">${esc(reg.FACET_LABELS?.[facet] || facet)}${disabled ? '（盲测禁用事后面）' : ''}</div>
        <div class="md-tp-chips">
          ${list.map(e => {
            const on = pinnedSet.has(e.id);
            return `<button type="button" class="md-chip${on ? ' is-pinned' : ''}" data-md="pick-tag-id" data-id="${esc(e.id)}"${disabled ? ' disabled' : ''}>${esc(e.label)}</button>`;
          }).join('')}
        </div>
      </div>`;
    }

    return `<div class="md-tag-popover">
      <div class="md-tp-head">
        <div class="seg">${tierTabs.map(t => `<button type="button" class="${ST.tagPickerTier === t.id ? 'active' : ''}" data-md="tp-tier" data-val="${t.id}">${t.label}</button>`).join('')}</div>
        <button type="button" class="btn md-mini" data-md="close-tp">完成</button>
      </div>
      <div class="md-tp-body">${bodyHtml}</div>
    </div>`;
  }

  function renderMatchCard(m, idx, isDomainB = false) {
    const s = m.sample;
    const blindLock = isBlindLocked();
    const symTxt = blindLock ? '匿名案例' : (s.sym || '?');
    const dateTxt = blindLock ? '盲测隐藏日期' : fmtDateShort(s.barRef?.t0 ?? s.t0, s.tf);
    const dirTxt = s.dir === 'short' ? '空' : (s.dir === 'long' ? '多' : '双向');
    const dirCls = s.dir === 'short' ? 'down' : (s.dir === 'long' ? 'up' : '');
    const srcTxt = SOURCE_LABEL[s.source] || s.source;
    const choiceTxt = s.source !== 'market_scan' ? (CHOICE_LABEL[s.choice] || '') : '';
    const tierCls = m.tier === 'high' ? 'is-high' : (m.tier === 'mid' ? 'is-mid' : 'is-weak');
    const isActive = ST.compare.open && ST.compare.match === m;

    const alignTxt = m.align && m.align.queryLen && m.align.caseLen
      ? `对齐 ${m.align.queryLen}根≈${m.align.caseLen}根`
      : '';

    const matchedHtml = (m.matchedChips || []).slice(0, 4).map(ch =>
      `<span class="md-pill is-hit">${ch.userSelected ? '📌 ' : ''}${esc(ch.label)}</span>`,
    ).join('');
    const diffHtml = (m.diffAlerts || []).slice(0, 2).map(al =>
      `<span class="md-pill ${al.severity === 'warn' ? 'warn' : 'info'}" title="${esc(al.text)}">⚠ ${esc(al.text)}</span>`,
    ).join('');

    let outcomeHtml = '';
    if (!blindLock) {
      const parts = [];
      if (s.regimeTransition) parts.push(`<span class="md-pill">${esc(s.regimeTransition)}</span>`);
      if (s.myOutcome && Number.isFinite(s.myOutcome.rFinal)) {
        parts.push(`<span class="tnum ${s.myOutcome.rFinal >= 0 ? 'up' : 'down'}">实盘 ${fmtSignedR(s.myOutcome.rFinal, 1)}</span>`);
      }
      const dirKey = s.dir === 'short' ? 'short' : 'long';
      const h20 = s.marketOutcome?.[dirKey]?.horizons?.[ST.horizon];
      if (h20 && h20.resolved) {
        parts.push(`<span class="md-dim tnum">${ST.horizon}根 MFE ${fmtSignedR(h20.mfeR, 1)} / MAE -${Math.abs(h20.maeR).toFixed(1)}R</span>`);
      }
      outcomeHtml = parts.length ? `<div class="md-card-out">${parts.join(' ')}</div>` : '';
    }

    const noteHtml = (!blindLock && s.reflectionText)
      ? `<div class="md-card-note" title="${esc(s.reflectionText)}">“${esc(String(s.reflectionText).slice(0, 80))}”</div>`
      : '';

    return `<article class="md-card${isActive ? ' is-active' : ''}" data-md="open-cmp" data-b="${isDomainB ? '1' : '0'}" data-idx="${idx}" tabindex="0">
      <div class="md-card-top">
        <div class="md-card-id">
          <b>${esc(symTxt)}</b>
          <span class="md-dir ${dirCls}">${dirTxt}</span>
          <span class="md-pill dim">${esc(s.tf)}</span>
          <span class="md-pill dim">${esc(srcTxt)}${choiceTxt ? '·' + choiceTxt : ''}</span>
          ${s.pending ? '<span class="md-pill warn">收件箱</span>' : ''}
          ${s.rating === 'star' ? '<span class="md-pill is-star">★</span>' : ''}
        </div>
        <span class="md-tier ${tierCls}">${esc(m.tierLabel || '相似')}</span>
      </div>
      <div class="md-card-sub tnum">
        <span>${esc(dateTxt)}</span>
        ${alignTxt ? `<span>${esc(alignTxt)}</span>` : ''}
      </div>
      <div class="md-canvas-wrap is-loading">
        <canvas class="md-canvas" data-md-canvas="${isDomainB ? 'b' : 'a'}:${idx}"></canvas>
      </div>
      ${matchedHtml || diffHtml ? `<div class="md-card-chips">${matchedHtml}${diffHtml}</div>` : ''}
      ${outcomeHtml}
      ${noteHtml}
    </article>`;
  }

  function renderComparePaneOnly() {
    const el = ensureRoot();
    syncShellCompareClasses();
    const headEl = el.querySelector('#mdCmpHead');
    const footEl = el.querySelector('#mdCmpFoot');
    const emptyEl = el.querySelector('#mdCmpEmpty');
    if (!ST.compare.open || !ST.compare.match) return;
    const m = ST.compare.match;
    const s = m.sample;
    const blindLock = isBlindLocked();
    const symTxt = blindLock ? '匿名历史对照' : `${s.sym} · ${s.tf} · ${fmtDateShort(s.barRef?.t0 ?? s.t0, s.tf)}`;
    const maxPost = Math.max(0, ST.compare.bars.length - 1 - ST.compare.t0Idx);
    const revealedNow = blindLock ? 0 : (ST.compare.curtainOn ? ST.compare.revealSteps : maxPost);
    const violRefs = (s.postRefs || []).filter(r => r.facet === 'rule' || r.facet === 'exec');

    if (headEl) {
      headEl.innerHTML = `
        <div>
          <div class="md-cmp-title">
            <b>📊 同屏对照 · ${esc(symTxt)}</b>
            <span class="md-tier ${m.tier === 'high' ? 'is-high' : (m.tier === 'mid' ? 'is-mid' : 'is-weak')}">${esc(m.tierLabel)}</span>
          </div>
          <div class="md-cmp-cross tnum" id="mdCmpCross">悬停主图或对照图联动查看 T-k 相对 K 线</div>
        </div>
        <div class="md-cmp-acts">
          ${blindLock
            ? '<span class="md-pill warn">🔒 盲测锁定 T0 后 K 线</span>'
            : `<button type="button" class="btn md-mini" data-md="cmp-step" data-step="1" title="快捷键 → 逐根揭示">+1 根 (→)</button>
               <button type="button" class="btn md-mini" data-md="cmp-step" data-step="5">+5 根</button>
               <button type="button" class="btn md-mini" data-md="cmp-step" data-step="all">${ST.compare.curtainOn ? `揭晓全部 (${maxPost})` : '已全部揭晓'}</button>
               <button type="button" class="btn md-mini" data-md="cmp-step" data-step="reset" title="重新遮罩 T0 后走势">↺ 遮罩</button>`}
          <button type="button" class="btn md-mini" data-md="close-cmp" aria-label="关闭对照">✕</button>
        </div>`;
    }
    if (emptyEl) {
      emptyEl.hidden = ST.compare.bars.length > 0;
    }
    if (footEl) {
      footEl.innerHTML = `
        <div class="md-cmp-info tnum">
          <span>T0 对齐（已显示至 <b>T+${revealedNow}</b> / ${maxPost}）</span>
          ${m.align?.queryLen ? `<span>DTW 对齐：当前 ${m.align.queryLen} 根 ≈ 历史 ${m.align.caseLen} 根 (×${m.align.warpRatio})</span>` : ''}
        </div>
        ${(m.diffAlerts || []).length ? `<div class="md-card-chips">${m.diffAlerts.map(a => `<span class="md-pill ${a.severity === 'warn' ? 'warn' : 'info'}">⚠ ${esc(a.text)}</span>`).join('')}</div>` : ''}
        ${!blindLock && (s.reflectionText || violRefs.length || s.regimeTransition) ? `
          <div class="md-cmp-lesson">
            ${s.regimeTransition ? `<span class="md-pill">${esc(s.regimeTransition)}</span> ` : ''}
            ${violRefs.map(v => `<span class="md-pill down">${esc(v.label)}</span>`).join(' ')}
            ${s.reflectionText ? `<div style="margin-top:4px">📝 复盘教训：${esc(s.reflectionText)}</div>` : ''}
          </div>` : ''}`;
    }
  }

  function renderDomainBHtml() {
    const b = ST.domainB;
    const matches = b?.matches || [];
    const scannedTxt = b?.scannedBars ? `已扫描 ${b.scannedBars.toLocaleString()} 根 · ${esc(b.sourceLabel || '')}` : '支持 KBIN 1D/1W 与本地加密缓存滑窗扫描';
    const byDir = b?.stats?.byDir;

    return `<section class="md-sec md-domain-b">
      <div class="md-sec-head">
        <div>
          <h4>🌐 市场历史片段 <small>域 B · 独立对照，绝不计入「我的执行统计」</small></h4>
          <div class="md-dim" style="font-size:11px;margin-top:2px">${scannedTxt}</div>
        </div>
        <button type="button" class="btn md-mini" data-md="scan-b"${ST.scanningDomainB ? ' disabled' : ''}>${ST.scanningDomainB ? '扫描中…' : '⚡ 扫描市场片段'}</button>
      </div>
      ${ST.scanningDomainB
        ? '<div class="md-empty">正在滑窗扫描历史 K 线片段…</div>'
        : matches.length
          ? `<div class="md-stat-grid" style="margin-bottom:8px">
               ${ST.dirFilter !== -1 ? renderDirMarketStats('市场基准 · 做多', byDir?.long, ST.horizon) : ''}
               ${ST.dirFilter !== 1 ? renderDirMarketStats('市场基准 · 做空', byDir?.short, ST.horizon) : ''}
             </div>
             <div class="md-cards">${matches.map((m, i) => renderMatchCard(m, i, true)).join('')}</div>`
          : `<div class="md-empty">${b ? '当前市场历史库暂无达到 p85 分档的相似片段。' : '个人案例不足时可点击上方按钮，零样本冷启动对照全市场历史片段。'}</div>`}
    </section>`;
  }

  function renderDomainBHost() {
    const host = ST.rootEl?.querySelector('#mdDomainBHost');
    if (host) host.innerHTML = renderDomainBHtml();
  }

  function renderDrawer() {
    if (!ST.open) return;
    const el = ensureRoot();
    const drawerHost = el.querySelector('#mdDrawerMain');
    if (!drawerHost) return;
    const res = ST.result;
    const blindLock = isBlindLocked();
    const query = res?.query;
    const summary = res?.summary;
    const matches = res?.matches || [];
    const relax = res?.relaxSuggestions || [];

    const anchorTxt = blindLock
      ? `盲测当前盘面 · ${ST.ctx.tf}`
      : `${ST.ctx.sym || '主图'} · ${ST.ctx.tf}${ST.ctx.t0 ? ' · ' + fmtDateShort(ST.ctx.t0, ST.ctx.tf) : ''}`;

    const pinnedIds = new Set(ST.pinnedTags.map(r => r.id));
    const autoChips = (query?.autoChips || []).filter(ch => !pinnedIds.has(ch.id));

    const chipBarHtml = `
      <div class="md-chip-bar">
        ${ST.pinnedTags.map((r, i) =>
          `<button type="button" class="md-chip is-pinned" data-md="unpin-tag" data-idx="${i}" title="硬过滤条件（点击取消锁定）">📌 ${esc(TRG()?.formatRef ? TRG().formatRef(r) : (r.label || r.id))} ×</button>`,
        ).join('')}
        ${autoChips.map((ch, i) =>
          `<button type="button" class="md-chip is-soft" data-md="pin-auto" data-idx="${i}" title="当前 K 线自动特征（软参与打分；点击钉住为硬过滤）">${esc(ch.label)}</button>`,
        ).join('')}
        <button type="button" class="btn md-mini${ST.tagPickerOpen ? ' active' : ''}" data-md="toggle-tp">＋ 按标签筛选</button>
      </div>`;

    const relaxHtml = relax.length ? `
      <div class="md-relax-bar">
        <span class="md-dim">命中较少，可一键放宽：</span>
        ${relax.map((r, i) => `<button type="button" class="btn md-mini" data-md="apply-relax" data-idx="${i}">${esc(r.label)}</button>`).join('')}
      </div>` : '';

    const relaxedBadgeHtml = ST.relaxedNotes.length ? `
      <div class="md-relaxed-info">
        ${ST.relaxedNotes.map(n => `<span class="md-pill info">已放宽：${esc(n)}</span>`).join('')}
        <button type="button" class="btn md-mini" data-md="reset-relax">恢复严格</button>
      </div>` : '';

    const summaryHtml = summary ? `
      <section class="md-sec md-summary">
        <div class="md-sec-head">
          <h4>📈 市场客观演化 <small>统一结构止损 · 多空独立统计</small></h4>
          <div class="seg">
            ${[5, 20, 60].map(h => `<button type="button" class="${ST.horizon === h ? 'active' : ''}" data-md="horizon" data-val="${h}">${h}根</button>`).join('')}
          </div>
        </div>
        ${renderBlindGateBar()}
        <div class="md-stat-grid">
          ${ST.dirFilter !== -1 ? renderDirMarketStats('做多基准', summary.byDir?.long, ST.horizon) : ''}
          ${ST.dirFilter !== 1 ? renderDirMarketStats('做空基准', summary.byDir?.short, ST.horizon) : ''}
        </div>
        ${renderMyExecStats(summary)}
      </section>` : '';

    el.classList.toggle('is-over-cd', ST.ctx.mode === 'crypto' || !!root.isCryptoDrillOpen?.());
    const qbsEl = document.getElementById('qbankStudioRoot');
    el.classList.toggle('is-over-qbs', !!(qbsEl && !qbsEl.hidden));
    if (ST.open && el.hidden) {
      if (root.uiMotion?.openOverlay) root.uiMotion.openOverlay(el);
      else { el.hidden = false; el.classList.add('is-open'); }
    } else {
      el.classList.toggle('is-open', ST.open);
      el.hidden = !ST.open;
    }
    syncShellCompareClasses();

    drawerHost.innerHTML = `
      <header class="md-head">
        <div class="md-head-top">
          <div class="md-title">
            <span>🪞</span>
            <b>历史镜像</b>
            <span class="md-anchor-pill">${esc(anchorTxt)}</span>
            ${ST.ctx.pinned ? '<button type="button" class="md-pill is-hit" data-md="unpin-t0" title="解除钉住并恢复跟随视口/回放">📌 已钉住 ×</button>' : ''}
          </div>
          <div class="md-head-acts">
            ${blindLock
              ? `<div class="seg" title="盲测防剧透档位">
                   <button type="button" class="${ST.blindTier === 'strict' ? 'active' : ''}" data-md="blind-tier" data-val="strict">严格</button>
                   <button type="button" class="${ST.blindTier === 'standard' ? 'active' : ''}" data-md="blind-tier" data-val="standard">标准</button>
                 </div>`
              : '<span class="md-pill info">参考模式</span>'}
            <button type="button" class="btn md-mini" data-md="rebuild" title="重建 6 源案例索引">↻</button>
            <button type="button" class="btn md-mini" data-md="close" aria-label="关闭历史镜像 (Esc)">✕</button>
          </div>
        </div>
        <div class="md-head-hint">${blindLock
          ? '盲测防剧透已开启（屏蔽同品种 ±60 根、同局重练及同市场同日跨品种）'
          : '点主图任意 K 线可钉住 T0 · 点卡片同屏对照不破坏主图'}</div>
      </header>

      <div class="md-controls">
        ${chipBarHtml}
        ${renderTagPickerPopover()}
        <div class="md-filter-row">
          <div class="seg">
            ${[[0, '多/空分列'], [1, '只看多'], [-1, '只看空']].map(([d, l]) => `<button type="button" class="${ST.dirFilter === d ? 'active' : ''}" data-md="dir" data-val="${d}">${l}</button>`).join('')}
          </div>
          <div class="seg">
            <button type="button" class="${ST.tfMode === 'exact' ? 'active' : ''}" data-md="tf-mode" data-val="exact">同周期</button>
            <button type="button" class="${ST.tfMode === 'family' ? 'active' : ''}" data-md="tf-mode" data-val="family">同级族</button>
          </div>
          <select class="md-sel" data-md-ch="srcFilter" aria-label="案例范围">
            <option value="all"${ST.sourceFilter === 'all' ? ' selected' : ''}>全量个人池</option>
            <option value="curated"${ST.sourceFilter === 'curated' ? ' selected' : ''}>仅已核对</option>
            <option value="inbox"${ST.sourceFilter === 'inbox' ? ' selected' : ''}>含收件箱练习</option>
            <option value="decisions"${ST.sourceFilter === 'decisions' ? ' selected' : ''}>等待 / 放弃样本</option>
          </select>
          <button type="button" class="btn md-mini${ST.advOpen ? ' active' : ''}" data-md="toggle-adv">高级 ▾</button>
        </div>
        ${ST.advOpen ? `
          <div class="md-adv-row">
            <span class="md-dim">权重：</span>
            <div class="seg">
              ${[['balanced', '综合'], ['shape', '形态优先'], ['structure', '结构优先'], ['tags', '标签驱动']].map(([k, l]) => `<button type="button" class="${ST.weightMode === k ? 'active' : ''}" data-md="w-mode" data-val="${k}">${l}</button>`).join('')}
            </div>
            <label class="chk"><input type="checkbox" data-md-ch="incNoise"${ST.includeNoise ? ' checked' : ''}> 含噪音单</label>
            <label class="chk"><input type="checkbox" data-md-ch="incBelow"${ST.includeBelowP85 ? ' checked' : ''}> 含 p85 以下</label>
          </div>` : ''}
        ${relaxHtml}
        ${relaxedBadgeHtml}
      </div>

      <div class="md-body">
        ${ST.loading ? '<div class="md-empty">正在检索 6 源统一案例索引（带状 DTW + 22 维结构）…</div>' : ''}
        ${!ST.loading && !ST.ctx.bars.length ? '<div class="md-empty">当前图表 K 线不足，请切换品种或在主图点击 K 线锚点。</div>' : ''}
        ${!ST.loading && ST.ctx.bars.length ? `
          ${summaryHtml}
          <section class="md-sec">
            <div class="md-sec-head">
              <h4>🗂 我的案例镜像 <small class="tnum">命中 ${matches.length} / 已建索引 ${summary?.poolIndexed ?? 0}</small></h4>
              <span class="md-dim" style="font-size:11px">虚线轮廓 = 当前 K 线 · 点击卡片同屏对照</span>
            </div>
            ${matches.length
              ? `<div class="md-cards">${matches.map((m, i) => renderMatchCard(m, i, false)).join('')}</div>`
              : `<div class="md-empty">当前过滤下暂无达到 p85 相似档的个人案例（可点上方放宽建议，或查看下方域 B 市场历史片段）。</div>`}
          </section>
          <div id="mdDomainBHost">${renderDomainBHtml()}</div>
        ` : ''}
      </div>`;

    if (ST.compare.open) {
      renderComparePaneOnly();
    }

    // 重新绘制已有缓存的 Canvas 与 L2 LWC 图表
    if (matches.length) {
      const qBars = res?.query?.barsSlice || ST.ctx.bars;
      for (let i = 0; i < matches.length; i++) {
        const b = ST.barsCache.get(matches[i].sample.id);
        const cvs = el.querySelector(`canvas[data-md-canvas="a:${i}"]`);
        if (b && cvs) drawL1Canvas(cvs, b, matches[i].sample, qBars, { blindMask: blindLock });
      }
    }
    if (ST.domainB?.matches?.length) {
      const qBars = res?.query?.barsSlice || ST.ctx.bars;
      for (let i = 0; i < ST.domainB.matches.length; i++) {
        const b = ST.barsCache.get(ST.domainB.matches[i].sample.id);
        const cvs = el.querySelector(`canvas[data-md-canvas="b:${i}"]`);
        if (b && cvs) drawL1Canvas(cvs, b, ST.domainB.matches[i].sample, qBars, { blindMask: blindLock });
      }
    }
    if (ST.compare.open && ST.compare.bars.length) {
      requestAnimationFrame(() => renderCompareChartData());
    }
  }

  // ==================== 交互事件 ====================
  function onClick(e) {
    const el = e.target.closest('[data-md]');
    if (!el) return;
    const act = el.dataset.md;

    if (act === 'close') { close(); return; }
    if (act === 'close-cmp') { closeComparePane(); return; }
    if (act === 'cmp-step') {
      const raw = el.dataset.step;
      stepCompareReveal(raw === 'all' || raw === 'reset' ? raw : Number(raw));
      return;
    }
    if (act === 'rebuild') { runSearch({ rebuildIndex: true }); return; }
    if (act === 'scan-b') { runDomainBScan(); return; }
    if (act === 'unpin-t0') {
      ST.ctx.pinned = false;
      applyContextPatch(resolveDefaultMainContext());
      runSearch();
      return;
    }
    if (act === 'blind-tier') {
      ST.blindTier = el.dataset.val === 'strict' ? 'strict' : 'standard';
      runSearch();
      return;
    }
    if (act === 'commit-dec') {
      notifyDecisionCommit({ decision: el.dataset.dec, sym: ST.ctx.sym, tf: ST.ctx.tf, t0: ST.ctx.t0, mode: ST.ctx.mode });
      return;
    }
    if (act === 'revise-dec') {
      const key = currentAnchorKey();
      const dec = el.dataset.dec;
      const cur = ST.decisionMap.get(key) || { pre: dec, post: dec, committed: true };
      ST.decisionMap.set(key, { ...cur, post: dec, committed: true });
      recordDecisionLog(key, dec, 'post', ST.ctx);
      renderDrawer();
      return;
    }
    if (act === 'dir') {
      ST.dirFilter = Number(el.dataset.val) || 0;
      runSearch();
      return;
    }
    if (act === 'tf-mode') {
      ST.tfMode = el.dataset.val === 'family' ? 'family' : 'exact';
      runSearch();
      return;
    }
    if (act === 'horizon') {
      ST.horizon = Number(el.dataset.val) || 20;
      renderDrawer();
      return;
    }
    if (act === 'toggle-adv') {
      ST.advOpen = !ST.advOpen;
      renderDrawer();
      return;
    }
    if (act === 'w-mode') {
      ST.weightMode = el.dataset.val || 'balanced';
      runSearch();
      return;
    }
    if (act === 'toggle-tp') {
      ST.tagPickerOpen = !ST.tagPickerOpen;
      renderDrawer();
      return;
    }
    if (act === 'close-tp') {
      ST.tagPickerOpen = false;
      renderDrawer();
      return;
    }
    if (act === 'tp-tier') {
      ST.tagPickerTier = el.dataset.val || 'setup';
      renderDrawer();
      return;
    }
    if (act === 'pin-auto') {
      const idx = Number(el.dataset.idx);
      const pinnedIds = new Set(ST.pinnedTags.map(r => r.id));
      const autoChips = (ST.result?.query?.autoChips || []).filter(ch => !pinnedIds.has(ch.id));
      const ch = autoChips[idx];
      if (ch) {
        ST.pinnedTags.push({ id: ch.id, facet: ch.facet, attrs: ch.attrs || {}, label: ch.label });
        runSearch();
      }
      return;
    }
    if (act === 'unpin-tag') {
      const idx = Number(el.dataset.idx);
      if (idx >= 0 && idx < ST.pinnedTags.length) {
        ST.pinnedTags.splice(idx, 1);
        runSearch();
      }
      return;
    }
    if (act === 'pick-tag-id') {
      const id = el.dataset.id;
      const reg = TRG();
      const entry = reg?.getEntry?.(id);
      if (!entry) return;
      const existIdx = ST.pinnedTags.findIndex(x => x.id === id);
      if (existIdx >= 0) ST.pinnedTags.splice(existIdx, 1);
      else ST.pinnedTags.push({ id: entry.id, facet: entry.facet, attrs: {}, label: entry.label });
      runSearch();
      return;
    }
    if (act === 'pick-reg9') {
      const tr = el.dataset.tr;
      const id = `rg.tr:${tr}`;
      const existIdx = ST.pinnedTags.findIndex(x => x.id === id);
      if (existIdx >= 0) ST.pinnedTags.splice(existIdx, 1);
      else ST.pinnedTags.push({ id, facet: 'rg.post', attrs: { transition: tr }, label: tr });
      runSearch();
      return;
    }
    if (act === 'apply-relax') {
      const idx = Number(el.dataset.idx);
      const sug = ST.result?.relaxSuggestions?.[idx];
      if (!sug?.patch) return;
      if (sug.patch.tfMode) {
        ST.tfMode = sug.patch.tfMode;
        if (!ST.relaxedNotes.includes('跨周期族')) ST.relaxedNotes.push('跨周期族');
      }
      if (sug.patch.dropFacet) {
        ST.pinnedTags = ST.pinnedTags.filter(r => (r.facet || r.id.split(':')[0]) !== sug.patch.dropFacet);
        ST.relaxedNotes.push(`放宽 ${TRG()?.FACET_LABELS?.[sug.patch.dropFacet] || sug.patch.dropFacet}`);
      }
      runSearch();
      return;
    }
    if (act === 'reset-relax') {
      ST.tfMode = 'exact';
      ST.relaxedNotes = [];
      runSearch();
      return;
    }
    if (act === 'open-cmp') {
      const isB = el.dataset.b === '1';
      const idx = Number(el.dataset.idx);
      const list = isB ? (ST.domainB?.matches || []) : (ST.result?.matches || []);
      const hit = list[idx];
      if (hit) openCompareForMatch(hit, isB);
      return;
    }
  }

  function onChange(e) {
    const ch = e.target?.dataset?.mdCh;
    if (!ch) return;
    if (ch === 'srcFilter') { ST.sourceFilter = e.target.value; runSearch(); }
    else if (ch === 'incNoise') { ST.includeNoise = e.target.checked; runSearch(); }
    else if (ch === 'incBelow') { ST.includeBelowP85 = e.target.checked; runSearch(); }
  }

  function handleEscape() {
    if (!ST.open) return false;
    if (ST.tagPickerOpen) { ST.tagPickerOpen = false; renderDrawer(); return true; }
    if (ST.compare.open) { closeComparePane(); return true; }
    close();
    return true;
  }

  // 全局键盘支持：Esc 逐层关闭；列表 ↑/↓/Enter 切选对照；L2 对照 ←/→/Shift+→/Space 揭帘步进
  window.addEventListener('keydown', e => {
    if (!ST.open) return;
    if (root.uiDialog?.isOpen?.() || root.isKbdModalOpen?.() || root.isSymPaletteOpen?.()
        || root.isEquityCurveModalOpen?.() || root.isPostTradeTagOpen?.() || root.isTagStudioOpen?.()) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      handleEscape();
      return;
    }
    if (ST.compare.open && !isBlindLocked()) {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepCompareReveal(e.shiftKey ? 5 : 1);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepCompareReveal(e.shiftKey ? -5 : -1);
        return;
      }
      if (e.key === ' ') {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepCompareReveal(ST.compare.curtainOn ? 'all' : 'reset');
        return;
      }
    }
    if (!ST.compare.open && ST.rootEl && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')) {
      const cards = [...ST.rootEl.querySelectorAll('.md-card[data-md="open-cmp"]')];
      if (!cards.length) return;
      const curIdx = cards.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const nextIdx = curIdx < 0
          ? (e.key === 'ArrowDown' ? 0 : cards.length - 1)
          : (curIdx + (e.key === 'ArrowDown' ? 1 : -1) + cards.length) % cards.length;
        cards[nextIdx].focus({ preventScroll: false });
        cards[nextIdx].scrollIntoView?.({ block: 'nearest' });
        return;
      }
      if (e.key === 'Enter' && curIdx >= 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        cards[curIdx].click();
      }
    }
  });

  // 主题切换同步 L1/L2
  window.addEventListener('chanlun:theme-changed', () => {
    if (!ST.open) return;
    if (ST.compare.chartBundle && MS()?.applyStandardChartTheme) {
      const pal = MS().chartPalette();
      MS().applyStandardChartTheme(ST.compare.chartBundle.chart, ST.compare.chartBundle.candle, ST.compare.chartBundle.macd, pal, ST.compare.chartBundle.maSeries);
    }
    renderDrawer();
  });

  // ==================== 内联面板（供右侧题库 Tab / 实盘档案详情 / holding.html 复用） ====================
  async function renderInlinePanel(hostEl, ctx = {}) {
    if (!hostEl) return;
    ensureStandaloneStyles();
    const rc = RC();
    const ci = CI();
    if (!rc || !ci) {
      hostEl.innerHTML = '<div class="md-inline-empty">检索内核尚未加载</div>';
      return;
    }
    const qBars = normTupleBars(ctx.bars || []);
    const qIdx = Number.isInteger(ctx.barIdx) ? ctx.barIdx : (qBars.length - 1);
    const tf = rc.tfNorm(ctx.tf || '1D');
    const sym = ctx.sym || '';
    const blind = Boolean(ctx.blind);
    const revealed = Boolean(ctx.revealed);
    const dir = (ctx.dir === 1 || ctx.dir === 'long' || ctx.dir === '多') ? 1
      : (ctx.dir === -1 || ctx.dir === 'short' || ctx.dir === '空') ? -1 : 0;

    if (qBars.length < 6) {
      hostEl.innerHTML = `<div class="md-inline-box">
        <div class="md-inline-head"><b>🪞 历史镜像</b><button type="button" class="btn md-mini" data-mdi="open-drawer">打开同屏对照 ↗</button></div>
        <div class="md-inline-empty">当前图表 K 线不足（至少 6 根），切至主图或点击按钮打开历史镜像。</div>
      </div>`;
      hostEl.querySelector('[data-mdi="open-drawer"]')?.addEventListener('click', () => open(ctx));
      return;
    }

    await ci.init();
    const samples = (await ci.getSamples({ onlyIndexed: true })).filter(s => s.rating !== 'noise');
    const tfMode = ctx.tfMode || 'exact';
    const res = rc.search(
      { bars: qBars, barIdx: qIdx, sym, tf, dir, blind, revealed, excludeId: ctx.excludeId, sessionId: ctx.sessionId },
      samples,
      {
        blind,
        revealed,
        decisionSubmitted: !blind || revealed || !!ctx.decisionCommitted,
        dir,
        tfMode,
        topK: ctx.topK || 4,
        excludeId: ctx.excludeId,
        idfMap: ci.getIdfMap?.(),
        calibration: ci.getCalibration?.(),
      },
    );

    const matches = res.matches || [];
    const byDir = res.summary?.byDir;
    const h20L = byDir?.long?.market?.horizons?.[20];
    const h20S = byDir?.short?.market?.horizons?.[20];
    const poolIndexed = res.summary?.poolIndexed ?? 0;
    const poolTotal = res.summary?.poolTotal ?? samples.length;
    const indexStatTxt = (poolIndexed === 0 && poolTotal > 0)
      ? `命中 ${matches.length} / 当前周期 0（全库已索引 ${poolTotal}）`
      : `命中 ${matches.length} / 索引 ${poolIndexed}${poolTotal > poolIndexed ? `（全库 ${poolTotal}）` : ''}`;
    const emptyMsg = (poolIndexed === 0 && poolTotal > 0)
      ? `当前周期（${esc(tf)}）暂无同周期样本（全库已索引 ${poolTotal} 条），点右上角可切换「同级族」或扫描域 B 市场历史片段。`
      : `当前周期已索引 ${poolIndexed} 条中暂无达到 p85 档的案例，点右上角可放宽周期或扫描域 B 市场历史片段。`;

    const fmtCompactMarket = (lbl, h) => {
      if (!h) return '';
      if (h.hideRatio) return `<span>${lbl} N=${h.n}（不足5）</span>`;
      const lo = h.hit2RCI?.lo != null ? Math.round(h.hit2RCI.lo * 100) : null;
      const hi = h.hit2RCI?.hi != null ? Math.round(h.hit2RCI.hi * 100) : null;
      return `<span>${lbl} 先+2R <b>${fmtPct1(h.hit2RRate)}</b>${lo != null ? `(${lo}-${hi}%)` : ''} · N=${h.n}</span>`;
    };

    hostEl.innerHTML = `<div class="md-inline-box">
      <div class="md-inline-head">
        <div>
          <b>🪞 历史镜像 · 相似盘面</b>
          <small class="md-dim tnum">${indexStatTxt}</small>
        </div>
        <button type="button" class="btn btn-primary md-mini" data-mdi="open-drawer">同屏对照 ↗</button>
      </div>
      ${(!blind || revealed) && matches.length
        ? `<div class="md-inline-stats tnum">
             ${dir !== -1 ? fmtCompactMarket('多基准', h20L) : ''}
             ${dir !== 1 ? fmtCompactMarket('空基准', h20S) : ''}
           </div>`
        : ''}
      ${matches.length
        ? `<div class="md-inline-cards">${matches.map((m, i) => {
            const s = m.sample;
            const bLock = blind && !revealed;
            return `<div class="md-inline-card" data-mdi="open-card" data-idx="${i}">
              <div class="md-card-top">
                <span><b>${esc(bLock ? '匿名案例' : s.sym)}</b> <span class="md-pill dim">${esc(s.tf)}</span> <span class="md-pill dim">${esc(SOURCE_LABEL[s.source] || s.source)}</span></span>
                <span class="md-tier ${m.tier === 'high' ? 'is-high' : (m.tier === 'mid' ? 'is-mid' : 'is-weak')}">${esc(m.tierLabel)}</span>
              </div>
              <div class="md-canvas-wrap sm"><canvas class="md-canvas" data-mdi-canvas="${i}"></canvas></div>
              ${(m.diffAlerts || []).slice(0, 1).map(a => `<div class="md-pill ${a.severity === 'warn' ? 'warn' : 'info'}" style="margin-top:4px">⚠ ${esc(a.text)}</div>`).join('')}
            </div>`;
          }).join('')}</div>`
        : `<div class="md-inline-empty">${emptyMsg}</div>`}
    </div>`;

    const openDrawerCtx = { ...ctx, bars: qBars, barIdx: qIdx, tf, sym, dir, blind, revealed };
    hostEl.querySelector('[data-mdi="open-drawer"]')?.addEventListener('click', () => {
      if (tfMode === 'family') ST.tfMode = 'family';
      open(openDrawerCtx);
    });
    hostEl.querySelectorAll('[data-mdi="open-card"]').forEach(cardEl => {
      cardEl.addEventListener('click', () => {
        const idx = Number(cardEl.dataset.idx);
        const target = matches[idx];
        if (tfMode === 'family') ST.tfMode = 'family';
        open(openDrawerCtx).then(() => {
          if (target) openCompareForMatch(target, false);
        });
      });
    });

    // 异步绘制内联 L1 Canvas
    const qSlice = res.query?.barsSlice || qBars;
    for (let i = 0; i < matches.length; i++) {
      const b = await loadBarsForSample(matches[i].sample);
      const cvs = hostEl.querySelector(`canvas[data-mdi-canvas="${i}"]`);
      if (b.length && cvs) drawL1Canvas(cvs, b, matches[i].sample, qSlice, { blindMask: blind && !revealed });
    }
  }

  // ==================== 冻结公共契约 C 实现 ====================
  async function open(ctx = {}) {
    ensureStandaloneStyles();
    applyContextPatch(ctx || {});
    ST.open = true;
    ST.tagPickerOpen = false;
    renderDrawer();
    if (ctx?.autoRun !== false) {
      await runSearch();
    }
  }

  async function openWithTags(tagIds = [], opts = {}) {
    const reg = TRG();
    const rawList = [...(opts.tagRefs || []), ...(Array.isArray(tagIds) ? tagIds : [])];
    const refs = reg ? reg.normalizeTags(rawList) : [];
    ST.pinnedTags = refs;
    ST.relaxedNotes = [];
    return open({ ...opts, lockedTags: undefined, tagRefs: refs, autoRun: true });
  }

  async function openFromCryptoDrill(ctx = {}) {
    return open({ ...ctx, mode: 'crypto', autoRun: true });
  }

  function refresh(ctx = {}) {
    if (!ST.open) return;
    // 若用户已在普通看图模式手动钉住了 T0，滚动/非显式覆盖不抢走锚点（切币或切周期时解除钉住）
    if (ST.ctx.pinned && !ctx.pinned) {
      const symChanged = ctx.sym && ST.ctx.sym && ctx.sym !== ST.ctx.sym;
      const tfChanged = ctx.tf && ST.ctx.tf && (RC()?.tfNorm ? RC().tfNorm(ctx.tf) : ctx.tf) !== ST.ctx.tf;
      if (ctx.fromScroll || (!symChanged && !tfChanged && (ctx.mode === 'main' || (!ctx.mode && ST.ctx.mode === 'main')))) {
        return;
      }
    }
    clearTimeout(ST.refreshTimer);
    ST.refreshTimer = setTimeout(() => {
      if (!ST.open) return;
      applyContextPatch(ctx || {});
      runSearch();
    }, 120);
  }

  function notifyDecisionCommit(info = {}) {
    const decision = info.decision || 'long';
    const ctx = {
      mode: info.mode || ST.ctx.mode,
      sym: info.sym ?? ST.ctx.sym,
      tf: info.tf ?? ST.ctx.tf,
      t0: info.t0 ?? ST.ctx.t0,
      sessionId: info.sessionId ?? ST.ctx.sessionId,
    };
    const key = currentAnchorKey({ ...ST.ctx, ...ctx });
    const prev = ST.decisionMap.get(key);
    if (!prev || !prev.committed) {
      ST.decisionMap.set(key, { pre: decision, post: decision, committed: true });
      recordDecisionLog(key, decision, 'pre', ctx);
    } else {
      ST.decisionMap.set(key, { ...prev, post: decision, committed: true });
      recordDecisionLog(key, decision, 'post', ctx);
    }
    if (ST.open && currentAnchorKey(ST.ctx) === key) {
      ST.ctx.decisionCommitted = true;
      runSearch();
    }
  }

  function setAnchor(anchor = {}) {
    if (!anchor || !Array.isArray(anchor.bars) || anchor.bars.length < 6) return;
    applyContextPatch({ ...anchor, pinned: anchor.pinned !== false });
    if (ST.open) {
      runSearch();
    }
  }

  function isOpen() {
    return ST.open;
  }

  function close() {
    if (!ST.open) return;
    ST.open = false;
    ST.tagPickerOpen = false;
    if (ST.compare.chartBundle?.chart) {
      try { ST.compare.chartBundle.chart.remove(); } catch {}
      ST.compare.chartBundle = null;
      ST.compare.chartHost = null;
    }
    ST.compare.open = false;
    ST.compare.match = null;
    if (ST.rootEl) {
      const el = ST.rootEl;
      el.classList.remove('has-compare', 'is-over-cd', 'is-over-qbs');
      if (root.uiMotion?.closeOverlay) root.uiMotion.closeOverlay(el, { duration: 150 });
      else { el.classList.remove('is-open', 'is-closing'); el.hidden = true; }
    }
  }

  const api = {
    open,
    openWithTags,
    openFromCryptoDrill,
    refresh,
    notifyDecisionCommit,
    setAnchor,
    isOpen,
    handleEscape,
    close,
    renderInlinePanel,
  };

  root.MirrorDrawer = api;
})(typeof window !== 'undefined' ? window : globalThis);
