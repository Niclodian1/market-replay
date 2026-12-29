// js/36-review-audit-core.js — 双轨局后复盘纯逻辑引擎（UMD，零 DOM / 网络依赖，支持 Node 单测）
//   1. 200 根 K 线客观指纹分析与高价值练习题自动推荐（analyzeDrillWindow）
//   2. 完整持仓生命周期归并、决策点时间线抽取与精确病理体检（buildPositionTimelines）
//   3. 逐点盲视重审（买点→加仓→卖点→全貌）偏差诊断与四象限智能推荐（diagnoseAudit）
//   4. 跨局三阶段决策失误画像聚合、二刷精选/错题队列筛选与前后战绩对照（aggregateAuditStats / listRepracticeCandidates / compareRepeatSessions）
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ReviewAuditCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const _ms = () => root.MarketShared || (typeof MarketShared !== 'undefined' ? MarketShared : null) || (typeof require === 'function' ? (() => { try { return require('./00-market-shared.js'); } catch { return null; } })() : null);
  const _pg = () => root.PracticeGoalsCore || (typeof PracticeGoalsCore !== 'undefined' ? PracticeGoalsCore : null) || (typeof require === 'function' ? (() => { try { return require('./34-practice-goals-core.js'); } catch { return null; } })() : null);

  // ==================== 1. 常量定义 ====================

  const VALUE_TIERS = Object.freeze([
    Object.freeze({ id: 'core',    icon: '⭐', label: '必刷精选', short: '精选', tone: 'blue',  desc: '高价值经典走势，加入「精选二刷池」定期重练' }),
    Object.freeze({ id: 'mistake', icon: '⚑', label: '错题警示', short: '错题', tone: 'rose',  desc: '本局踩坑/卖飞/扛单/看错结构，加入「错题二刷池」' }),
    Object.freeze({ id: 'normal',  icon: '✓', label: '常规样本', short: '常规', tone: 'teal',  desc: '正常练习样本，归档统计但不进二刷队列' }),
    Object.freeze({ id: 'noise',   icon: '✕', label: '噪音行情', short: '噪音', tone: 'slate', desc: '死水或无序磨损行情，归档降权不重复刷' }),
  ]);
  const VALUE_TIER_BY_ID = Object.freeze(Object.fromEntries(VALUE_TIERS.map(t => [t.id, t])));

  // 200 根整局练习题二刷价值分级（替代弱语义的「收藏」，聚焦训练价值而非对错）
  const REPRACTICE_TIERS = Object.freeze([
    Object.freeze({ id: 'repeat', icon: '🔁', label: '值得反复练', short: '反复练', tone: 'blue',  desc: '围绕关键位连续给机会或高博弈走势，逐根反复练习打磨最优方案' }),
    Object.freeze({ id: 'ref',    icon: '📌', label: '典型参考',   short: '参考',   tone: 'teal',  desc: '教科书级行情样本，留档对照回看，不必高频二刷' }),
    Object.freeze({ id: 'noise',  icon: '⊘',  label: '噪音跳过',   short: '噪音',   tone: 'slate', desc: '死水或无序磨损行情，历史列表弱化，二刷自动避开' }),
  ]);
  const REPRACTICE_TIER_BY_ID = Object.freeze(Object.fromEntries(REPRACTICE_TIERS.map(t => [t.id, t])));

  // 200 根整局练习题难度评级（3 选 1 单选胶囊）
  const DRILL_DIFFICULTIES = Object.freeze([
    Object.freeze({ id: 'easy',   icon: '🟢', label: '标准送分', short: '送分', tone: 'emerald', desc: '结构清晰顺滑，适合建立标准买点肌肉记忆' }),
    Object.freeze({ id: 'medium', icon: '🟡', label: '多轮博弈', short: '博弈', tone: 'amber',   desc: '关键位多次拉扯或需二次确认，考验连续机会择优' }),
    Object.freeze({ id: 'hard',   icon: '🔴', label: '高难陷阱', short: '高难', tone: 'rose',    desc: '频发假突破、插针洗盘或剧烈反转，考验风控与忍手' }),
  ]);
  const DRILL_DIFFICULTY_BY_ID = Object.freeze(Object.fromEntries(DRILL_DIFFICULTIES.map(d => [d.id, d])));

  const QUADRANT_DEFS = Object.freeze([
    Object.freeze({ id: 'rr', label: '复利单',   sub: '逻辑对 + 赚', tone: 'emerald', icon: '💎' }),
    Object.freeze({ id: 'rl', label: '正常损耗', sub: '逻辑对 + 亏', tone: 'blue',    icon: '🛡' }),
    Object.freeze({ id: 'wl', label: '错单',     sub: '逻辑错 + 亏', tone: 'rose',    icon: '❌' }),
    Object.freeze({ id: 'wr', label: '毒药单',   sub: '逻辑错 + 赚', tone: 'amber',   icon: '☠️' }),
  ]);
  const QUADRANT_BY_ID = Object.freeze(Object.fromEntries(QUADRANT_DEFS.map(q => [q.id, q])));

  // 已成交单据「全貌体检」统一 6 选 1 归类卡片（一次点击自动双写 quadrant + 对应 sceneTag，消除二次重复归类）
  const TRADE_CLASS_DEFS = Object.freeze([
    Object.freeze({ id: 'scene:std_smooth',   quadrant: 'rr', icon: '🎯', label: '复利 · 顺滑兑现', short: '顺滑复利', tone: 'emerald', desc: '标准结构 + 买点对 + 顺滑盈利兑现' }),
    Object.freeze({ id: 'scene:std_washout',  quadrant: 'rr', icon: '🌊', label: '复利 · 洗盘兑现', short: '洗盘复利', tone: 'cyan',    desc: '标准买点拿住盈利，中途经历强回踩或大阴线洗盘' }),
    Object.freeze({ id: 'scene:std_failed',   quadrant: 'rl', icon: '🛡', label: '损耗 · 标准失效', short: '正常损耗', tone: 'blue',    desc: '标准结构严格按规则止损，属于系统正常成本' }),
    Object.freeze({ id: 'scene:exec_flaw',    quadrant: 'wl', icon: '✂️', label: '错单 · 买对做差', short: '执行失误', tone: 'violet',  desc: '买点合格但洗出早平、卖飞、贪心转亏或乱加仓' }),
    Object.freeze({ id: 'scene:nonstd_loss',  quadrant: 'wl', icon: '❌', label: '错单 · 违规入场', short: '违规亏损', tone: 'rose',    desc: '非标结构、追高、逆势或抢跑入场导致亏损' }),
    Object.freeze({ id: 'scene:nonstd_lucky', quadrant: 'wr', icon: '☠️', label: '毒药 · 非标侥幸', short: '毒药单',   tone: 'amber',   desc: '入场逻辑不成立但侥幸盈利（警惕强化坏习惯）' }),
  ]);
  const TRADE_CLASS_BY_ID = Object.freeze(Object.fromEntries(TRADE_CLASS_DEFS.map(x => [x.id, x])));
  const TRADE_CLASS_IDS = Object.freeze(new Set(TRADE_CLASS_DEFS.map(x => x.id)));

  // 逐点重审各阶段的态度选项（对应快捷键 1-5）
  const VERDICT_DEFS = Object.freeze({
    entry: Object.freeze([
      Object.freeze({ id: 'buy',     key: '1', icon: '✓', label: '会买',   short: '会买',   status: 'ok',   desc: '逻辑成立，继续开仓' }),
      Object.freeze({ id: 'wait',    key: '2', icon: '◔', label: '等一等', short: '抢跑',   status: 'warn', desc: '方向对，再等确认' }),
      Object.freeze({ id: 'skip',    key: '3', icon: '✕', label: '不买',   short: '不该买', status: 'bad',  desc: '信号不足，空仓跳过' }),
      Object.freeze({ id: 'reverse', key: '4', icon: '⇄', label: '反向做', short: '看反了', status: 'bad',  desc: '方向看反，应做反向' }),
    ]),
    add: Object.freeze([
      Object.freeze({ id: 'add',  key: '1', icon: '✓', label: '会加',   short: '会加',   status: 'ok',   desc: '顺势回踩，节奏合理' }),
      Object.freeze({ id: 'skip', key: '2', icon: '✕', label: '不加',   short: '不该加', status: 'bad',  desc: '追高或无支撑，不动' }),
      Object.freeze({ id: 'trim', key: '3', icon: '✂', label: '应减仓', short: '应减仓', status: 'warn', desc: '延伸末段，应先锁利' }),
    ]),
    exit_manual: Object.freeze([
      Object.freeze({ id: 'sell',    key: '1', icon: '✓', label: '会卖',     short: '会卖',     status: 'ok',   desc: '破位或达标，离场合理' }),
      Object.freeze({ id: 'hold',    key: '2', icon: '◔', label: '拿住不卖', short: '拿不住',   status: 'bad',  desc: '结构未坏，被小回撤洗出' }),
      Object.freeze({ id: 'trim',    key: '3', icon: '✂', label: '减仓留底', short: '应留底仓', status: 'warn', desc: '全平偏急，宜减半留底' }),
      Object.freeze({ id: 'earlier', key: '4', icon: '«', label: '该卖没卖', short: '该卖没卖', status: 'bad',  desc: '曾有好卖点或浮盈，贪心/犹豫拖到回吐转亏' }),
    ]),
    exit_stop: Object.freeze([
      Object.freeze({ id: 'ok_stop',    key: '1', icon: '✓', label: '合理止损', short: '正常认亏', status: 'ok',   desc: '按计划止损，正常损耗' }),
      Object.freeze({ id: 'tight_stop', key: '2', icon: '↔', label: '止损太紧', short: '损太紧',   status: 'warn', desc: '放进噪音区被插针扫出' }),
      Object.freeze({ id: 'early_be',   key: '3', icon: '◈', label: '保本太早', short: '保本太早', status: 'warn', desc: '未脱离成本区即推保本' }),
      Object.freeze({ id: 'bad_entry',  key: '4', icon: '✕', label: '本不该开', short: '源头错单', status: 'bad',  desc: '源头入场错误导致止损' }),
      Object.freeze({ id: 'missed_tp',  key: '5', icon: '«', label: '该卖没卖', short: '该卖没卖', status: 'bad',  desc: '曾有浮盈未止盈，贪心坐回止损' }),
    ]),
  });

  // 各态度精确对应的快捷归因芯片（按 verdict id 隔离，杜绝相反错误串台）
  const MISSED_TP_REASONS = Object.freeze(['贪心想吃更多', '浮盈转亏', '没识别出卖点', '结构转弱未走', '未及时推保本']);
  const REASONS_BY_VERDICT = Object.freeze({
    entry: Object.freeze({
      buy:     ['买点完美', '结构清晰', '紧止损好盈亏比', '大周期共振'],
      wait:    ['情绪追单/抢跑', '触发力度不足', '止损不好设', '可等回踩确认'],
      skip:    ['情绪追单/抢跑', '逆大周期', '假突破陷阱', '弱流动磨盘', '盈亏比差', '报复反手'],
      reverse: ['方向看反', '逆大周期', '假突破反杀', '忽略背驰/结构转折'],
    }),
    add: Object.freeze({
      add:  ['滚仓节奏好', '缩量回踩加仓', '已推保本安全加'],
      skip: ['追高拉高成本', '未推保本就加仓', '无结构盲目加', '逆势摊平'],
      trim: ['延伸末段过热', '应分批止盈', '空间不足'],
    }),
    exit_manual: Object.freeze({
      sell:    ['严格执行', '目标位止盈', '逻辑证伪离场', '结构破位离场'],
      hold:    ['拿不住早平', '恐慌提前砍仓', '看盘心态波动', '未按计划持有'],
      trim:    ['应分批留底仓', '全平偏急', '趋势未坏可留尾仓', '减半锁利更稳'],
      earlier: MISSED_TP_REASONS,
    }),
    exit_stop: Object.freeze({
      ok_stop:    ['严格执行', '正常系统损耗', '移动止损锁利'],
      tight_stop: ['止损放太紧', '插针噪音扫损', '未避开结构低/高点'],
      early_be:   ['保本推太早', '未脱离成本区', '回踩测试即被扫'],
      bad_entry:  ['源头入场错误', '逆势硬开', '扛单导致重损'],
      missed_tp:  MISSED_TP_REASONS,
    }),
  });

  // 兼容旧接口：按阶段状态聚合的回退归因池
  const REASONS_BY_STAGE = Object.freeze({
    entry: Object.freeze({
      ok:   REASONS_BY_VERDICT.entry.buy,
      warn: REASONS_BY_VERDICT.entry.wait,
      bad:  REASONS_BY_VERDICT.entry.skip,
    }),
    add: Object.freeze({
      ok:   REASONS_BY_VERDICT.add.add,
      warn: REASONS_BY_VERDICT.add.trim,
      bad:  REASONS_BY_VERDICT.add.skip,
    }),
    exit_manual: Object.freeze({
      ok:   REASONS_BY_VERDICT.exit_manual.sell,
      warn: REASONS_BY_VERDICT.exit_manual.trim,
      bad:  [...REASONS_BY_VERDICT.exit_manual.hold, ...MISSED_TP_REASONS],
    }),
    exit_stop: Object.freeze({
      ok:   REASONS_BY_VERDICT.exit_stop.ok_stop,
      warn: ['止损放太紧', '保本推太早', '插针噪音扫损'],
      bad:  [...REASONS_BY_VERDICT.exit_stop.bad_entry, ...MISSED_TP_REASONS],
    }),
  });

  const FALLBACK_DRILL_STRUCT = Object.freeze([
    { id: 'drill:key_level_cluster', key: 'key_level_cluster', label: '围绕关键位连续给机会', tone: 'blue' },
    { id: 'drill:smooth_trend',      key: 'smooth_trend',      label: '顺滑单边',           tone: 'emerald' },
    { id: 'drill:step_pullback',     key: 'step_pullback',     label: '阶梯回踩滚仓',       tone: 'teal' },
    { id: 'drill:squeeze_break',     key: 'squeeze_break',     label: '收敛蓄势爆发',       tone: 'blue' },
    { id: 'drill:double_retest',     key: 'double_retest',     label: '二次测试确认',       tone: 'cyan' },
    { id: 'drill:fakeout_sweep',     key: 'fakeout_sweep',     label: '假突破洗盘',         tone: 'violet' },
    { id: 'drill:key_level',         key: 'key_level',         label: '关键位博弈',         tone: 'cyan' },
    { id: 'drill:spike_vrev',        key: 'spike_vrev',        label: '急拉急砸插针',       tone: 'amber' },
    { id: 'drill:whipsaw_chop',      key: 'whipsaw_chop',      label: '宽幅拉锯绞肉',       tone: 'rose' },
    { id: 'drill:weekend_grind',     key: 'weekend_grind',     label: '周末磨盘弱流',       tone: 'slate' },
  ]);

  const FALLBACK_DRILL_FOCUS = Object.freeze([
    { id: 'drill:focus_select',  key: 'focus_select',  label: '连续机会择优',   tone: 'blue' },
    { id: 'drill:focus_entry',   key: 'focus_entry',   label: '入场信号识别',   tone: 'blue' },
    { id: 'drill:focus_fakeout', key: 'focus_fakeout', label: '防假突破陷阱',   tone: 'violet' },
    { id: 'drill:focus_mtf',     key: 'focus_mtf',     label: '大周期共振过滤', tone: 'cyan' },
    { id: 'drill:focus_stop',    key: 'focus_stop',    label: '止损定位与试错', tone: 'amber' },
    { id: 'drill:focus_hold',    key: 'focus_hold',    label: '拿住利润抗洗盘', tone: 'emerald' },
    { id: 'drill:focus_pyramid', key: 'focus_pyramid', label: '浮盈加仓滚仓',   tone: 'teal' },
    { id: 'drill:focus_exit',    key: 'focus_exit',    label: '见顶止盈防回吐', tone: 'amber' },
    { id: 'drill:focus_sit',     key: 'focus_sit',     label: '空仓忍手控回撤', tone: 'slate' },
  ]);

  // ==================== 2. 通用工具 ====================

  function numOrNull(v) {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeSym(rawSym, rawSymbol) {
    const pg = _pg();
    if (pg?.normalizeSym) return pg.normalizeSym(rawSym, rawSymbol);
    const s = String(rawSym || rawSymbol || '').trim().toUpperCase();
    if (!s) return '';
    return s.replace(/\/USDT$|USDT$/i, m => (s.length > m.length ? '' : m));
  }

  function readBar(b) {
    if (!b) return null;
    if (Array.isArray(b)) {
      if (b.length < 5) return null;
      const t = Number(b[0]), o = Number(b[1]), h = Number(b[2]), l = Number(b[3]), c = Number(b[4]);
      if (!Number.isFinite(t) || !(o > 0 && c > 0)) return null;
      return { time: t, open: o, high: Math.max(h, o, c, l), low: Math.min(l, o, c, h), close: c };
    }
    const t = Number(b.time ?? b.t);
    const o = Number(b.open ?? b.o);
    const h = Number(b.high ?? b.h);
    const l = Number(b.low ?? b.l);
    const c = Number(b.close ?? b.c);
    if (!Number.isFinite(t) || !(o > 0 && c > 0)) return null;
    return { time: t, open: o, high: Math.max(h, o, c, l), low: Math.min(l, o, c, h), close: c };
  }

  function normalizeBars(rawBars) {
    if (!Array.isArray(rawBars) || !rawBars.length) return [];
    const out = [];
    for (let i = 0; i < rawBars.length; i++) {
      const nb = readBar(rawBars[i]);
      if (nb) out.push(nb);
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  function findBarIdxLe(bars, ts) {
    if (!bars.length || !Number.isFinite(ts)) return -1;
    let lo = 0, hi = bars.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (bars[mid].time <= ts) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function normalizeValueTier(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return VALUE_TIER_BY_ID[s] ? s : '';
  }

  function valueTierInfo(raw) {
    const id = normalizeValueTier(raw);
    return id ? VALUE_TIER_BY_ID[id] : null;
  }

  function normalizeRepracticeTier(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (REPRACTICE_TIER_BY_ID[s]) return s;
    if (s === 'core' || s === 'starred') return 'repeat';
    return '';
  }

  function repracticeTierInfo(raw) {
    const id = normalizeRepracticeTier(raw);
    return id ? REPRACTICE_TIER_BY_ID[id] : null;
  }

  function repracticeTierOf(session) {
    if (!session || typeof session !== 'object') return '';
    const ev = session.drillEval;
    if (!ev || typeof ev !== 'object') return '';
    if (Object.prototype.hasOwnProperty.call(ev, 'repracticeTier')) {
      return normalizeRepracticeTier(ev.repracticeTier);
    }
    if (ev.starred === true) return 'repeat';
    const vt = normalizeValueTier(ev.valueTier);
    if (vt === 'core') return 'repeat';
    if (vt === 'noise') return 'noise';
    return '';
  }

  function normalizeDifficulty(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return DRILL_DIFFICULTY_BY_ID[s] ? s : '';
  }

  function difficultyInfo(raw) {
    const id = normalizeDifficulty(raw);
    return id ? DRILL_DIFFICULTY_BY_ID[id] : null;
  }

  function tradeClassInfo(idOrLabel) {
    const s = String(idOrLabel || '').trim();
    if (!s) return null;
    if (TRADE_CLASS_BY_ID[s]) return TRADE_CLASS_BY_ID[s];
    return TRADE_CLASS_DEFS.find(x => x.label === s || x.short === s) || null;
  }

  function resolveTradeClassId(audit, timeline) {
    const a = (audit && typeof audit === 'object') ? audit : {};
    const scenes = Array.isArray(a.sceneTags) ? a.sceneTags : [];
    for (const token of scenes) {
      if (TRADE_CLASS_IDS.has(token)) return token;
      const byLbl = TRADE_CLASS_DEFS.find(x => x.label === token || x.short === token);
      if (byLbl) return byLbl.id;
    }
    // 兼容旧存档：仅有四象限但无 sceneTags 时平滑映射
    const q = String(a.quadrant || '').trim();
    if (q === 'rr') return ((Number(timeline?.maeR) || 0) >= 0.65) ? 'scene:std_washout' : 'scene:std_smooth';
    if (q === 'rl') return 'scene:std_failed';
    if (q === 'wr') return 'scene:nonstd_lucky';
    if (q === 'wl') return (a.entry?.verdict === 'buy') ? 'scene:exec_flaw' : 'scene:nonstd_loss';
    return '';
  }

  function applyTradeClassToAudit(audit, classId, opts = {}) {
    if (!audit || typeof audit !== 'object') return '';
    const keepCustom = (Array.isArray(audit.sceneTags) ? audit.sceneTags : [])
      .filter(t => !TRADE_CLASS_IDS.has(t) && t !== 'scene:missed_std');
    const info = tradeClassInfo(classId);
    if (!info) {
      audit.quadrant = '';
      if (opts.manual !== false) {
        audit._quadManual = false;
        audit._classManual = false;
      }
      audit.sceneTags = keepCustom;
      return '';
    }
    audit.quadrant = info.quadrant;
    if (opts.manual !== false) {
      audit._quadManual = true;
      audit._classManual = true;
    }
    audit.sceneTags = [info.id, ...keepCustom];
    return info.id;
  }

  function verdictInfo(stageKind, verdictId) {
    const list = VERDICT_DEFS[stageKind] || [];
    const hit = list.find(v => v.id === verdictId);
    if (hit) return hit;
    if (stageKind === 'exit_manual' || stageKind === 'exit_stop') {
      const sibling = VERDICT_DEFS[stageKind === 'exit_stop' ? 'exit_manual' : 'exit_stop'] || [];
      return sibling.find(v => v.id === verdictId) || null;
    }
    return null;
  }

  function reasonsForVerdict(stageKind, verdictId) {
    if (!stageKind || !verdictId) return [];
    const exact = REASONS_BY_VERDICT[stageKind]?.[verdictId];
    if (Array.isArray(exact)) return exact;
    if (stageKind === 'exit_manual' || stageKind === 'exit_stop') {
      const siblingKind = stageKind === 'exit_stop' ? 'exit_manual' : 'exit_stop';
      const siblingExact = REASONS_BY_VERDICT[siblingKind]?.[verdictId];
      if (Array.isArray(siblingExact)) return siblingExact;
    }
    const info = verdictInfo(stageKind, verdictId);
    return info ? (REASONS_BY_STAGE[stageKind]?.[info.status] || []) : [];
  }

  function isMissedTpVerdict(verdictId) {
    return verdictId === 'missed_tp' || verdictId === 'earlier';
  }

  function isStopLikeReason(reason = '', exitTags = []) {
    const text = [String(reason || ''), ...(Array.isArray(exitTags) ? exitTags : [])].join(' ');
    return /止损|保本|爆仓|强平/.test(text);
  }

  function posKeyOfTrade(t, fallbackSym = '', idx = 0) {
    if (t?.pos_key) return String(t.pos_key);
    const sym = normalizeSym(t?.sym, t?.symbol) || normalizeSym(fallbackSym) || 'SYM';
    if (t?.pid != null && t.pid !== '') return `${sym}|${t.pid}`;
    return `${sym}|${t?.entry_ts || t?.entry_time || idx}|${idx}`;
  }

  // ==================== 3. 200 根行情客观指纹分析与高价值预判 ====================

  function analyzeDrillWindow(rawBars, opts = {}) {
    const bars = normalizeBars(rawBars);
    const n = bars.length;
    if (n < 12) {
      return {
        barCount: n,
        rangePct: 0,
        netPct: 0,
        efficiency: 0,
        maxSwingPct: 0,
        atrPct: 0,
        fakeouts: 0,
        spikeBars: 0,
        squeezeRatio: 1,
        weekendPct: 0,
        autoValueScore: 0,
        suggestedTier: 'normal',
        suggestedStructTags: [],
        reasons: ['样本 K 线不足'],
      };
    }

    const tfSec = Number(opts.tfSec) || 900;
    const isCrypto = opts.isCrypto !== false;
    const wk = _ms()?.Weekend;

    const c0 = bars[0].close;
    const cEnd = bars[n - 1].close;
    let hiAll = -Infinity;
    let loAll = Infinity;
    let pathLen = 0;
    let trSum = 0;
    let trFirst = 0;
    let trSecond = 0;
    const half = Math.max(4, Math.floor(n / 2));
    let weekendCnt = 0;
    const trList = new Array(n);
    trList[0] = (bars[0].high - bars[0].low) / Math.max(1e-9, bars[0].close);

    // 最大单向顺势波段（做多最大从低到高，做空最大从高到低）
    let minSoFar = bars[0].low;
    let maxSoFar = bars[0].high;
    let maxUpSwing = 0;
    let maxDnSwing = 0;

    for (let i = 0; i < n; i++) {
      const b = bars[i];
      if (b.high > hiAll) hiAll = b.high;
      if (b.low < loAll) loAll = b.low;

      if (b.low < minSoFar) minSoFar = b.low;
      if (b.high > maxSoFar) maxSoFar = b.high;
      if (minSoFar > 0) {
        const up = (b.high - minSoFar) / minSoFar;
        if (up > maxUpSwing) maxUpSwing = up;
      }
      if (maxSoFar > 0) {
        const dn = (maxSoFar - b.low) / maxSoFar;
        if (dn > maxDnSwing) maxDnSwing = dn;
      }

      if (i > 0) {
        const prevC = bars[i - 1].close;
        pathLen += Math.abs(b.close - prevC);
        const tr = Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC)) / Math.max(1e-9, prevC);
        trList[i] = tr;
        trSum += tr;
        if (i < half) trFirst += tr;
        else trSecond += tr;
      }

      if (isCrypto && wk?.isWeekendBar && tfSec <= 14400) {
        if (wk.isWeekendBar(b.time, tfSec)) weekendCnt++;
      }
    }

    const atrPct = (trSum / Math.max(1, n - 1)) * 100;
    const avgTr1 = trFirst / Math.max(1, half - 1);
    const avgTr2 = trSecond / Math.max(1, n - half);
    const squeezeRatio = avgTr1 > 1e-9 ? +(avgTr2 / avgTr1).toFixed(2) : 1;

    const rangePct = +(((hiAll - loAll) / Math.max(1e-9, loAll)) * 100).toFixed(2);
    const netPct = +(((cEnd - c0) / Math.max(1e-9, c0)) * 100).toFixed(2);
    const efficiency = pathLen > 1e-9 ? +(Math.abs(cEnd - c0) / pathLen).toFixed(3) : 0;
    const maxSwingPct = +(Math.max(maxUpSwing, maxDnSwing) * 100).toFixed(2);
    const weekendPct = Math.round((weekendCnt / n) * 100);

    // 统计箱体假突破 / 扫流动性次数与急拉急砸脉冲棒数
    let fakeouts = 0;
    let spikeBars = 0;
    let pullbackTouches = 0;
    const avgTrRaw = trSum / Math.max(1, n - 1);
    let ma20Sum = 0;
    const ma20 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ma20Sum += bars[i].close;
      if (i >= 20) ma20Sum -= bars[i - 20].close;
      ma20[i] = i >= 19 ? ma20Sum / 20 : ma20Sum / (i + 1);
    }

    let lastFakeIdx = -10;
    let lastPbIdx = -8;
    for (let i = 20; i < n - 3; i++) {
      const b = bars[i];
      if (avgTrRaw > 1e-9 && trList[i] >= avgTrRaw * 2.8) spikeBars++;

      // 假突破：突破前 20 根极值后 3 根内收回到区间内
      if (i - lastFakeIdx >= 6) {
        let boxHi = -Infinity, boxLo = Infinity;
        for (let j = i - 20; j < i; j++) {
          if (bars[j].high > boxHi) boxHi = bars[j].high;
          if (bars[j].low < boxLo) boxLo = bars[j].low;
        }
        const aft = bars[i + 3];
        if ((b.high > boxHi && aft.close < boxHi) || (b.low < boxLo && aft.close > boxLo)) {
          fakeouts++;
          lastFakeIdx = i;
        }
      }

      // 阶梯回踩 MA20（顺趋势触及均线后继续沿方向收出）
      if (i >= 25 && i - lastPbIdx >= 8) {
        const slope = ma20[i] - ma20[i - 5];
        if (slope > 0 && b.low <= ma20[i] * 1.003 && b.close > ma20[i] && bars[i + 2].close > b.high) {
          pullbackTouches++;
          lastPbIdx = i;
        } else if (slope < 0 && b.high >= ma20[i] * 0.997 && b.close < ma20[i] && bars[i + 2].close < b.low) {
          pullbackTouches++;
          lastPbIdx = i;
        }
      }
    }

    // 关键位反复测试与连续机会聚合：统计触及顶部/底部 12% 区域及连续围绕关键位触发的独立波峰/波谷次数
    const hiZone = hiAll - (hiAll - loAll) * 0.12;
    const loZone = loAll + (hiAll - loAll) * 0.12;
    let hiTests = 0, loTests = 0, lastHiT = -15, lastLoT = -15;
    let clusterTouches = 0, lastClusterT = -10;
    for (let i = 3; i < n - 3; i++) {
      const hitHi = bars[i].high >= hiZone;
      const hitLo = bars[i].low <= loZone;
      if (hitHi && i - lastHiT >= 12) { hiTests++; lastHiT = i; }
      if (hitLo && i - lastLoT >= 12) { loTests++; lastLoT = i; }
      // 围绕同一关键边界在 8~28 根内多次测试形成连续介入窗口
      if ((hitHi || hitLo) && i - lastClusterT >= 6 && i - lastClusterT <= 32) {
        clusterTouches++;
        lastClusterT = i;
      } else if ((hitHi || hitLo) && lastClusterT < 0) {
        lastClusterT = i;
      }
    }
    const keyLevelCluster = (hiTests >= 3 || loTests >= 3 || (hiTests >= 2 && loTests >= 2) || (clusterTouches >= 2 && (hiTests >= 2 || loTests >= 2))) && rangePct >= 2.0;

    // 自动推荐结构特征标签（对应 TagCore 中的 drill:* key）
    const suggestedStructTags = [];
    if (keyLevelCluster) suggestedStructTags.push('key_level_cluster');
    if (efficiency >= 0.24 && Math.abs(netPct) >= 2.2) suggestedStructTags.push('smooth_trend');
    if (fakeouts >= 2) suggestedStructTags.push('fakeout_sweep');
    if (squeezeRatio >= 1.38 && rangePct >= 2.5) suggestedStructTags.push('squeeze_break');
    if ((hiTests === 2 || loTests === 2) && rangePct >= 2.2) suggestedStructTags.push('double_retest');
    if (efficiency < 0.12 && rangePct >= 3.2 && fakeouts >= 2) suggestedStructTags.push('whipsaw_chop');
    if (spikeBars >= 3) suggestedStructTags.push('spike_vrev');
    if (pullbackTouches >= 2 && efficiency >= 0.18) suggestedStructTags.push('step_pullback');
    if (hiTests >= 3 || loTests >= 3) suggestedStructTags.push('key_level');
    if ((weekendPct >= 45 && rangePct < 4.5) || rangePct < 1.6) suggestedStructTags.push('weekend_grind');

    // 自动推荐训练焦点标签（对应 drill:focus_* key）
    const suggestedFocusTags = [];
    if (keyLevelCluster || pullbackTouches >= 3) suggestedFocusTags.push('focus_select');
    if (fakeouts >= 2) suggestedFocusTags.push('focus_fakeout');
    if (pullbackTouches >= 2 && efficiency >= 0.18) suggestedFocusTags.push('focus_pyramid');
    if (efficiency >= 0.24 && Math.abs(netPct) >= 2.2) suggestedFocusTags.push('focus_hold');
    if (spikeBars >= 3) suggestedFocusTags.push('focus_stop');
    if (suggestedStructTags.includes('whipsaw_chop') || suggestedStructTags.includes('weekend_grind')) suggestedFocusTags.push('focus_sit');

    // 计算高价值综合评分（0–100）与透明推荐理由
    let score = 30;
    const reasons = [];
    if (keyLevelCluster) {
      score += 18;
      reasons.push(`关键位反复测试（顶${hiTests}/底${loTests}次，连续给机会）`);
    }
    if (efficiency >= 0.24 && rangePct >= 2.5) {
      score += 24;
      reasons.push(`流畅趋势（效率 ${Math.round(efficiency * 100)}%）`);
    }
    if (fakeouts >= 2) {
      score += Math.min(25, 10 + fakeouts * 5);
      reasons.push(`${fakeouts} 次假突破/扫流动性`);
    }
    if (squeezeRatio >= 1.38 && rangePct >= 2.5) {
      score += 18;
      reasons.push(`收敛后放量爆发（×${squeezeRatio.toFixed(1)}）`);
    }
    if (pullbackTouches >= 2) {
      score += 14;
      reasons.push(`${pullbackTouches} 次标准回踩机会`);
    }
    if (atrPct > 0 && maxSwingPct >= atrPct * 6) {
      score += 12;
      reasons.push(`单向波段 ${maxSwingPct.toFixed(1)}%`);
    }
    if (spikeBars >= 3) {
      score += 8;
      reasons.push(`${spikeBars} 根脉冲异动K`);
    }

    // 结合本局交易表现判断是否有重大「错题警示」价值
    const trades = Array.isArray(opts.trades) ? opts.trades : [];
    let hasMistakeSignal = false;
    let mistakeReasons = [];
    if (opts.liquidated || opts.cond === '爆仓') {
      hasMistakeSignal = true;
      mistakeReasons.push('本局触发爆仓');
    }
    let bigGiveback = false;
    let bigLoss = false;
    for (const tr of trades) {
      const rf = numOrNull(tr?.r_final);
      const mr = numOrNull(tr?.max_r);
      if (mr != null && mr >= 1.5 && rf != null && (mr - rf >= 1.2 || rf <= 0)) bigGiveback = true;
      if (rf != null && rf <= -1.35) bigLoss = true;
    }
    if (bigGiveback) { hasMistakeSignal = true; mistakeReasons.push('出现大额浮盈回吐'); }
    if (bigLoss) { hasMistakeSignal = true; mistakeReasons.push('存在超额止损亏损'); }
    if (hasMistakeSignal) {
      score += 22;
      reasons.push(...mistakeReasons);
    }

    // 死水/低波噪音扣分
    const isDeadChop = rangePct < 1.35 && maxSwingPct < 1.2 && fakeouts < 2;
    if (isDeadChop) {
      score -= 32;
      reasons.push(`区间极窄（振幅仅 ${rangePct.toFixed(1)}%）`);
    } else if (weekendPct >= 55 && rangePct < 2.2) {
      score -= 18;
      reasons.push(`周末低波磨盘占 ${weekendPct}%`);
    }

    score = Math.max(0, Math.min(100, Math.round(score)));
    let suggestedTier = 'normal';
    if (hasMistakeSignal) suggestedTier = 'mistake';
    else if (score >= 66) suggestedTier = 'core';
    else if (score <= 22 || isDeadChop) suggestedTier = 'noise';

    let suggestedRepracticeTier = '';
    if (score <= 22 || isDeadChop) suggestedRepracticeTier = 'noise';
    else if (hasMistakeSignal || score >= 66 || keyLevelCluster) suggestedRepracticeTier = 'repeat';
    else if (score >= 48) suggestedRepracticeTier = 'ref';

    let suggestedDifficulty = 'medium';
    if (fakeouts >= 3 || spikeBars >= 4 || suggestedStructTags.includes('whipsaw_chop')) suggestedDifficulty = 'hard';
    else if (suggestedStructTags.includes('smooth_trend') && fakeouts <= 1 && spikeBars <= 1) suggestedDifficulty = 'easy';

    return {
      barCount: n,
      rangePct,
      netPct,
      efficiency,
      maxSwingPct,
      atrPct: +atrPct.toFixed(3),
      fakeouts,
      spikeBars,
      pullbackTouches,
      keyLevelCluster,
      squeezeRatio,
      weekendPct,
      autoValueScore: score,
      suggestedTier,
      suggestedRepracticeTier,
      suggestedDifficulty,
      suggestedStructTags: [...new Set(suggestedStructTags)].slice(0, 4),
      suggestedFocusTags: [...new Set(suggestedFocusTags)].slice(0, 3),
      reasons: reasons.slice(0, 4),
    };
  }

  // ==================== 4. 完整持仓生命周期归并与决策点时间线 ====================

  function _resolveBarsForSym(sym, barsBySym, fallbackBars) {
    if (barsBySym && typeof barsBySym === 'object') {
      if (Array.isArray(barsBySym[sym]) && barsBySym[sym].length) return normalizeBars(barsBySym[sym]);
      const norm = normalizeSym(sym);
      for (const [k, arr] of Object.entries(barsBySym)) {
        if (normalizeSym(k) === norm && Array.isArray(arr) && arr.length) return normalizeBars(arr);
      }
    }
    if (Array.isArray(fallbackBars) && fallbackBars.length) return normalizeBars(fallbackBars);
    return [];
  }

  function _calcRunningPnlAndR(entriesUpTo, side, px, r0) {
    const dir = side === '空' ? -1 : 1;
    let pnl = 0;
    let notional = 0;
    let qty = 0;
    for (const e of entriesUpTo) {
      const cap = Number(e.capital) || 0;
      const lev = Number(e.leverage) || 1;
      const ep = Number(e.price) || 0;
      if (!(cap > 0 && ep > 0)) continue;
      const n = cap * lev;
      pnl += n * ((px - ep) / ep) * dir;
      notional += n;
      qty += n / ep;
    }
    const avg = qty > 0 ? notional / qty : (Number(entriesUpTo[0]?.price) || px);
    const r = (r0 != null && r0 > 0) ? +(pnl / r0).toFixed(2) : null;
    return { pnlU: +pnl.toFixed(2), r, avgEntry: avg };
  }

  function _parseEntryTs(e, fallbackTs, legIdx, entryTsList) {
    if (Array.isArray(entryTsList) && Number.isFinite(Number(entryTsList[legIdx]))) {
      return Number(entryTsList[legIdx]);
    }
    if (Number.isFinite(Number(e?.exact_t))) return Number(e.exact_t);
    if (Number.isFinite(Number(e?.t))) return Number(e.t);
    if (typeof e?.t === 'string') {
      const ms = Date.parse(e.t.replace(' ', 'T') + (e.t.includes('Z') || e.t.includes('+') ? '' : 'Z'));
      if (Number.isFinite(ms)) return Math.floor(ms / 1000);
    }
    return fallbackTs;
  }

  function buildPositionTimelines(session, barsBySym = null, opts = {}) {
    if (!session || typeof session !== 'object') return [];
    const rawTrades = Array.isArray(session.trades) ? session.trades : [];
    if (!rawTrades.length) return [];

    const fallbackSym = normalizeSym(session.symbols?.[0], session.sym);
    const fallbackBars = Array.isArray(opts.fallbackBars)
      ? opts.fallbackBars
      : (Array.isArray(session.research?.bars) ? session.research.bars : null);
    const researchBbs = session.research?.barsBySym || null;
    const mergedBbs = barsBySym || researchBbs;
    const tfSec = Number(opts.tfSec) || (session.tf === '15m' ? 900 : session.tf === '1H' ? 3600 : session.tf === '4H' ? 14400 : session.tf === '1W' ? 604800 : 86400);

    // 按完整持仓分组（同一 posKey 的所有减仓/清仓腿归并）
    const groups = new Map();
    rawTrades.forEach((tr, idx) => {
      if (!tr || typeof tr !== 'object') return;
      const pk = posKeyOfTrade(tr, fallbackSym, idx);
      if (!groups.has(pk)) groups.set(pk, { posKey: pk, order: idx, legs: [] });
      groups.get(pk).legs.push(tr);
    });

    const barCache = new Map();
    const getBars = sym => {
      if (!barCache.has(sym)) barCache.set(sym, _resolveBarsForSym(sym, mergedBbs, fallbackBars));
      return barCache.get(sym);
    };

    const timelines = [];
    let posNum = 1;

    for (const g of groups.values()) {
      const legs = g.legs.slice().sort((a, b) => (Number(a.exit_ts) || 0) - (Number(b.exit_ts) || 0));
      const first = legs[0];
      const last = legs[legs.length - 1];
      const sym = normalizeSym(first.sym, first.symbol) || fallbackSym || 'BTC';
      const rawSym = String(first.symbol || first.sym || sym);
      const tf = String(first.tf || session.tf || '1H');
      const side = first.side === '空' ? '空' : '多';
      const dir = side === '空' ? -1 : 1;

      const entryTs = numOrNull(first.entry_ts) ?? 0;
      const exitTs = numOrNull(last.exit_ts) ?? entryTs;
      const entryClockEndSec = numOrNull(first.entry_clock_end_sec) ?? (entryTs > 0 ? entryTs + tfSec : null);

      // 合并所有入场与加仓腿（取拥有最多 entries 的腿作为完整入场记录，避免早先部分减仓少了后续加仓）
      let bestEntriesSrc = first;
      for (const leg of legs) {
        if ((leg.entries?.length || 0) > (bestEntriesSrc.entries?.length || 0)) bestEntriesSrc = leg;
      }
      const rawEntries = Array.isArray(bestEntriesSrc.entries) && bestEntriesSrc.entries.length
        ? bestEntriesSrc.entries
        : [{
            t: entryTs,
            clockEndSec: entryClockEndSec,
            price: numOrNull(bestEntriesSrc.entry_prices?.[0]) ?? numOrNull(first.entry) ?? 0,
            capital: numOrNull(first.capital) ?? 0,
            leverage: numOrNull(first.leverage) ?? 1,
            logic: first.logic || '',
          }];

      const entryLegs = rawEntries.map((e, i) => {
        const ts = _parseEntryTs(e, entryTs, i, bestEntriesSrc.entry_ts_list);
        const clk = numOrNull(e.clockEndSec) ?? (ts > 0 ? ts + tfSec : null);
        const price = numOrNull(e.price) ?? numOrNull(bestEntriesSrc.entry_prices?.[i]) ?? numOrNull(first.entry) ?? 0;
        return {
          legIdx: i,
          kind: i === 0 ? 'entry' : 'add',
          ts,
          clockEndSec: clk,
          price,
          capital: numOrNull(e.capital) ?? 0,
          leverage: numOrNull(e.leverage) ?? numOrNull(first.leverage) ?? 1,
          logic: String(e.logic || '').trim(),
          step: numOrNull(e.step),
        };
      }).filter(e => e.price > 0);

      const entryPrice0 = entryLegs[0]?.price || numOrNull(first.entry) || 0;
      const avgEntry = numOrNull(last.entry) ?? entryPrice0;
      const finalExitPrice = numOrNull(last.exit_price) ?? avgEntry;

      // 初始止损优先读原初字段，兼容旧存档
      const initialStop = numOrNull(first.origin_stop) ?? numOrNull(first.initial_stop) ?? numOrNull(last.initial_stop);
      const finalStop = numOrNull(last.final_stop) ?? numOrNull(last.stop) ?? initialStop;
      const tp = numOrNull(last.tp) ?? numOrNull(first.tp);

      let totalPnlU = 0;
      let totalAddPnl = 0;
      let r0 = null;
      let maxR = null;
      let rFinalStored = null;
      const entryTagsSet = new Set();
      const exitTagsSet = new Set();

      for (const leg of legs) {
        totalPnlU += Number(leg.pnl_u) || 0;
        totalAddPnl += Number(leg.add_pnl) || 0;
        const lr0 = numOrNull(leg.r0);
        if (lr0 != null && lr0 > 0 && r0 == null) r0 = lr0;
        const lmr = numOrNull(leg.max_r);
        if (lmr != null && (maxR == null || lmr > maxR)) maxR = lmr;
        const lrf = numOrNull(leg.r_final);
        if (lrf != null) rFinalStored = lrf;
        for (const t of (leg.tags?.entry || [])) if (t) entryTagsSet.add(String(t));
        for (const t of (leg.tags?.exit || [])) if (t) exitTagsSet.add(String(t));
      }

      // 若未存储 r0 但存在合法初始止损和首仓名义仓位，按 1R 推导
      const riskPerUnit = (initialStop != null && entryPrice0 > 0 && (dir === 1 ? initialStop < entryPrice0 : initialStop > entryPrice0))
        ? Math.abs(entryPrice0 - initialStop)
        : null;
      if (r0 == null && riskPerUnit != null && entryLegs[0]?.capital > 0) {
        r0 = +(entryLegs[0].capital * (entryLegs[0].leverage || 1) * (riskPerUnit / entryPrice0)).toFixed(4);
      }

      const rFinal = (r0 != null && r0 > 0)
        ? +(totalPnlU / r0).toFixed(2)
        : (rFinalStored != null ? +rFinalStored.toFixed(2) : null);

      // 离场腿列表（先分批减仓，后最终清仓）
      const exitLegs = legs.map((leg, i) => {
        const ts = numOrNull(leg.exit_ts) ?? exitTs;
        const clk = numOrNull(leg.exit_clock_end_sec) ?? (ts > 0 ? ts + tfSec : null);
        const reason = String(leg.exit_reason || leg.reason || '手动平仓');
        const tags = Array.isArray(leg.tags?.exit) ? leg.tags.exit : [];
        return {
          legIdx: i,
          ts,
          clockEndSec: clk,
          price: numOrNull(leg.exit_price) ?? finalExitPrice,
          ratio: numOrNull(leg.ratio) ?? 1,
          partial: !!leg.partial && i < legs.length - 1,
          pnlU: +(Number(leg.pnl_u) || 0).toFixed(2),
          reason,
          exitTags: tags,
          isStopLike: isStopLikeReason(reason, tags),
        };
      });

      // 基于 K 线重算精确 MFE / MAE / 回吐 / 离场后 +40 根延伸
      const bars = getBars(sym);
      const openIdx = findBarIdxLe(bars, entryLegs[0]?.ts || entryTs);
      const closeIdx = findBarIdxLe(bars, exitTs);
      const holdBars = (openIdx >= 0 && closeIdx >= openIdx) ? (closeIdx - openIdx + 1) : null;

      let mfePx = entryPrice0, mfeTs = entryLegs[0]?.ts || entryTs, mfeR = maxR;
      let maePx = entryPrice0, maeTs = entryLegs[0]?.ts || entryTs, maeR = null;
      let postFavR = null, postAdvR = null, postBars = 0, postFavPx = null;

      if (bars.length && openIdx >= 0 && closeIdx >= openIdx) {
        let bestFav = -Infinity;
        let worstAdv = -Infinity;
        for (let i = openIdx; i <= closeIdx; i++) {
          const b = bars[i];
          const favMove = dir === 1 ? (b.high - entryPrice0) : (entryPrice0 - b.low);
          const advMove = dir === 1 ? (entryPrice0 - b.low) : (b.high - entryPrice0);
          if (favMove > bestFav) { bestFav = favMove; mfePx = dir === 1 ? b.high : b.low; mfeTs = b.time; }
          if (advMove > worstAdv) { worstAdv = advMove; maePx = dir === 1 ? b.low : b.high; maeTs = b.time; }
        }
        if (riskPerUnit && riskPerUnit > 0) {
          mfeR = +(Math.max(0, bestFav) / riskPerUnit).toFixed(2);
          maeR = +(Math.max(0, worstAdv) / riskPerUnit).toFixed(2);
        } else if (entryPrice0 > 0) {
          // 无有效止损时回退至百分比近似（1% = 1 基准点仅用于标出最高点位置）
          if (mfeR == null) mfeR = null;
        }

        // 离场后最多 40 根同向延伸（检验是否卖飞 / 扫损即反转）
        const postEnd = Math.min(bars.length - 1, closeIdx + 40);
        postBars = Math.max(0, postEnd - closeIdx);
        if (postBars > 0) {
          let bestPost = 0;
          let worstPost = 0;
          for (let i = closeIdx + 1; i <= postEnd; i++) {
            const b = bars[i];
            const pf = dir === 1 ? (b.high - finalExitPrice) : (finalExitPrice - b.low);
            const pa = dir === 1 ? (finalExitPrice - b.low) : (b.high - finalExitPrice);
            if (pf > bestPost) { bestPost = pf; postFavPx = dir === 1 ? b.high : b.low; }
            if (pa > worstPost) worstPost = pa;
          }
          if (riskPerUnit && riskPerUnit > 0) {
            postFavR = +(bestPost / riskPerUnit).toFixed(2);
            postAdvR = +(worstPost / riskPerUnit).toFixed(2);
          }
        }
      }

      const givebackPct = (mfeR != null && mfeR >= 0.3 && rFinal != null)
        ? Math.max(0, Math.min(100, Math.round(((mfeR - rFinal) / mfeR) * 100)))
        : null;

      // 组装顺序决策时间线：买点 → 加仓点... → 减仓/卖点... → 全貌体检
      const steps = [];
      if (entryLegs.length) {
        const e0 = entryLegs[0];
        steps.push({
          stepKey: 'entry',
          kind: 'entry',
          verdictKind: 'entry',
          label: side === '空' ? '开空点' : '开多点',
          shortLabel: '买点',
          legIdx: 0,
          ts: e0.ts,
          clockEndSec: e0.clockEndSec,
          price: e0.price,
          capital: e0.capital,
          leverage: e0.leverage,
          stop: initialStop,
          logic: e0.logic,
          entryTags: [...entryTagsSet],
        });

        for (let i = 1; i < entryLegs.length; i++) {
          const ei = entryLegs[i];
          const run = _calcRunningPnlAndR(entryLegs.slice(0, i), side, ei.price, r0);
          steps.push({
            stepKey: `add:${i}`,
            kind: 'add',
            verdictKind: 'add',
            label: `第 ${i} 次加仓`,
            shortLabel: `加${i}`,
            legIdx: i,
            ts: ei.ts,
            clockEndSec: ei.clockEndSec,
            price: ei.price,
            capital: ei.capital,
            leverage: ei.leverage,
            pnlAtPointU: run.pnlU,
            rAtPoint: run.r,
            prevAvgEntry: run.avgEntry,
            logic: ei.logic,
          });
        }
      }

      exitLegs.forEach((ex, i) => {
        const isLast = i === exitLegs.length - 1;
        const pctTxt = `${Math.round((ex.ratio || 1) * 100)}%`;

        // 严格因果计算截至当前离场点（含本根 K 线）为止曾到达的最高浮盈，零未来数据泄露
        let stepMfeR = null;
        let stepMfePct = null;
        let stepMfePx = null;
        const stepBarIdx = bars.length ? findBarIdxLe(bars, ex.ts) : -1;
        if (bars.length && openIdx >= 0 && stepBarIdx >= openIdx) {
          let bestFav = -Infinity;
          for (let k = openIdx; k <= stepBarIdx; k++) {
            const b = bars[k];
            const favMove = dir === 1 ? (b.high - entryPrice0) : (entryPrice0 - b.low);
            if (favMove > bestFav) {
              bestFav = favMove;
              stepMfePx = dir === 1 ? b.high : b.low;
            }
          }
          const clampedFav = Math.max(0, bestFav);
          if (riskPerUnit && riskPerUnit > 0) {
            stepMfeR = +(clampedFav / riskPerUnit).toFixed(2);
          }
          if (entryPrice0 > 0 && clampedFav > 0) {
            stepMfePct = +((clampedFav / entryPrice0) * 100).toFixed(2);
          }
        } else if (isLast && maxR != null && Number.isFinite(maxR)) {
          stepMfeR = +Math.max(0, maxR).toFixed(2);
        }
        const legLost = (Number(ex.pnlU) || 0) < 0 || (isLast && totalPnlU < 0);
        const hadMeaningfulProfit = (stepMfeR != null && stepMfeR >= 0.8)
          || (stepMfeR == null && stepMfePct != null && stepMfePct >= 1.2);
        const wasWinToLoss = legLost && hadMeaningfulProfit;

        steps.push({
          stepKey: `exit:${i}`,
          kind: 'exit',
          verdictKind: ex.isStopLike ? 'exit_stop' : 'exit_manual',
          label: ex.partial ? `减仓 ${pctTxt}` : (ex.isStopLike ? '触损/保本点' : '清仓卖点'),
          shortLabel: ex.partial ? `减${i + 1}` : '卖点',
          legIdx: i,
          isFinalExit: isLast,
          partial: ex.partial,
          ratio: ex.ratio,
          ts: ex.ts,
          clockEndSec: ex.clockEndSec,
          price: ex.price,
          pnlU: ex.pnlU,
          reason: ex.reason,
          exitTags: ex.exitTags,
          isStopLike: ex.isStopLike,
          mfeRBefore: stepMfeR,
          mfePctBefore: stepMfePct,
          mfePxBefore: stepMfePx,
          wasWinToLoss,
        });
      });

      steps.push({
        stepKey: 'summary',
        kind: 'summary',
        verdictKind: null,
        label: '全貌体检与定性',
        shortLabel: '全貌',
        ts: exitTs,
        clockEndSec: null,
        price: finalExitPrice,
      });

      timelines.push({
        posNum: posNum++,
        posKey: g.posKey,
        pid: first.pid ?? g.order,
        sym,
        rawSym,
        tf,
        side,
        dir,
        entryTs: entryLegs[0]?.ts || entryTs,
        exitTs,
        entryPrice: entryPrice0,
        avgEntry: +avgEntry.toFixed(6),
        exitPrice: +finalExitPrice.toFixed(6),
        initialStop,
        finalStop,
        tp,
        leverage: entryLegs[0]?.leverage || numOrNull(first.leverage) || 1,
        capital: +(entryLegs[0]?.capital || numOrNull(first.capital) || 0).toFixed(2),
        pnlU: +totalPnlU.toFixed(2),
        addGain: +totalAddPnl.toFixed(2),
        adds: Math.max(0, entryLegs.length - 1),
        r0,
        rFinal,
        mfeR,
        mfePx,
        mfeTs,
        maeR,
        maePx,
        maeTs,
        givebackPct,
        postFavR,
        postAdvR,
        postFavPx,
        postBars,
        holdBars,
        entryTags: [...entryTagsSet],
        exitTags: [...exitTagsSet],
        reviewNote: String(last.review?.note || first.review?.note || '').trim(),
        entryLegs,
        exitLegs,
        steps,
        rawLegs: legs,
      });
    }

    timelines.sort((a, b) => (a.entryTs - b.entryTs) || (a.posNum - b.posNum));
    timelines.forEach((t, i) => { t.posNum = i + 1; });
    return timelines;
  }

  // ==================== 5. 逐点重审偏差诊断 & 四象限推荐 ====================

  function diagnoseAudit(timeline, audit) {
    const a = (audit && typeof audit === 'object') ? audit : {};
    const mismatches = [];
    const badges = [];
    const qbankKinds = new Set();

    // 1) 买点重审
    const entV = a.entry?.verdict || '';
    const entInfo = entV ? verdictInfo('entry', entV) : null;
    if (entInfo) {
      badges.push({ stage: '买点', text: entInfo.short, status: entInfo.status, reasons: a.entry?.reasons || [] });
      if (entInfo.status !== 'ok') {
        mismatches.push(`买点：${entInfo.label}${(a.entry?.reasons || []).length ? `（${a.entry.reasons.join('、')}）` : ''}`);
        qbankKinds.add('entry');
      }
    }

    // 2) 加仓重审
    const addAudits = Array.isArray(a.adds) ? a.adds : [];
    let hasExecFlaw = false;
    for (let i = 0; i < addAudits.length; i++) {
      const ad = addAudits[i];
      const info = ad?.verdict ? verdictInfo('add', ad.verdict) : null;
      if (!info) continue;
      badges.push({ stage: `加${i + 1}`, text: info.short, status: info.status, reasons: ad.reasons || [] });
      if (info.status !== 'ok') {
        hasExecFlaw = true;
        mismatches.push(`第${i + 1}次加仓：${info.label}${(ad.reasons || []).length ? `（${ad.reasons.join('、')}）` : ''}`);
        qbankKinds.add('hold');
      }
    }

    // 3) 卖点/止损重审
    const exitAudits = Array.isArray(a.exits) ? a.exits : [];
    let hasMissedTp = false;
    for (let i = 0; i < exitAudits.length; i++) {
      const ex = exitAudits[i];
      const vKind = ex?.isStopLike ? 'exit_stop' : 'exit_manual';
      const info = ex?.verdict ? verdictInfo(vKind, ex.verdict) : null;
      if (!info) continue;
      if (isMissedTpVerdict(ex.verdict)) hasMissedTp = true;
      const stg = i < exitAudits.length - 1 ? `减${i + 1}` : '卖点';
      badges.push({ stage: stg, text: info.short, status: info.status, reasons: ex.reasons || [] });
      if (info.status !== 'ok') {
        hasExecFlaw = true;
        mismatches.push(`${stg}：${info.label}${(ex.reasons || []).length ? `（${ex.reasons.join('、')}）` : ''}`);
        if (ex.verdict === 'hold' || ex.verdict === 'trim') qbankKinds.add('hold');
        if (isMissedTpVerdict(ex.verdict) && (Number(timeline?.mfeR) || 0) >= 0.8) qbankKinds.add('hold');
        qbankKinds.add('exit');
      }
    }

    if (!qbankKinds.size) qbankKinds.add('entry');

    // 自动推荐四象限与统一 6 选 1 归类（买点态度 × 盈亏 × 执行偏差）
    const isWin = (timeline?.pnlU || 0) > 0;
    const isLoss = (timeline?.pnlU || 0) < 0;
    let recommendedQuadrant = '';
    let recommendedClassId = '';
    if (entV === 'buy') {
      if (isWin) {
        recommendedQuadrant = 'rr';
        if (hasExecFlaw) recommendedClassId = 'scene:exec_flaw';
        else if ((Number(timeline?.maeR) || 0) >= 0.65) recommendedClassId = 'scene:std_washout';
        else recommendedClassId = 'scene:std_smooth';
      } else {
        recommendedQuadrant = hasMissedTp ? 'wl' : 'rl';
        recommendedClassId = (hasMissedTp || hasExecFlaw) ? 'scene:exec_flaw' : 'scene:std_failed';
      }
    } else if (entV === 'skip' || entV === 'reverse' || entV === 'wait') {
      recommendedQuadrant = isWin ? 'wr' : 'wl';
      recommendedClassId = isWin ? 'scene:nonstd_lucky' : 'scene:nonstd_loss';
    } else if (hasMissedTp && isLoss) {
      recommendedQuadrant = 'wl';
      recommendedClassId = 'scene:exec_flaw';
    }

    const isPoison = (a.quadrant || recommendedQuadrant) === 'wr';
    const isWinToLossMissedTp = hasMissedTp && !isWin;
    const decidedSteps = badges.length;
    const okSteps = badges.filter(b => b.status === 'ok').length;
    const consistencyPct = decidedSteps > 0 ? Math.round((okSteps / decidedSteps) * 100) : null;

    // 合成可直接预填到题库参考答案的一句话总结
    const summaryParts = [];
    if (a.lesson && String(a.lesson).trim()) summaryParts.push(String(a.lesson).trim());
    if (mismatches.length) summaryParts.push(mismatches.join('；'));
    else if (entV === 'buy') summaryParts.push('买点与持仓处理均一致成立');

    return {
      badges,
      mismatches,
      decidedSteps,
      okSteps,
      consistencyPct,
      recommendedQuadrant,
      recommendedClassId,
      isPoison,
      hasMissedTp,
      isWinToLossMissedTp,
      suggestedQBankKinds: [...qbankKinds],
      suggestedAnswerText: summaryParts.join(' · '),
    };
  }

  // ==================== 6. 跨局三阶段决策失误画像聚合 ====================

  function aggregateAuditStats(sessions = [], opts = {}) {
    const symFilter = String(opts.symFilter || 'ALL').trim().toUpperCase() || 'ALL';
    const modeFilter = String(opts.modeFilter || 'all').trim().toLowerCase() || 'all';
    const pg = _pg();

    const stages = {
      entry: { total: 0, ok: 0, warn: 0, bad: 0 },
      add:   { total: 0, ok: 0, warn: 0, bad: 0 },
      exit:  { total: 0, ok: 0, warn: 0, bad: 0 },
    };
    const reasonCounts = new Map();
    const byRegime = new Map();
    const byStruct = new Map();
    const valueCounts = { core: 0, mistake: 0, normal: 0, noise: 0 };
    const repracticeCounts = { repeat: 0, ref: 0, noise: 0 };
    const difficultyCounts = { easy: 0, medium: 0, hard: 0 };
    let auditedPositions = 0;
    let auditedSessions = 0;
    let poisonCount = 0;
    let missedTpCount = 0;
    let missedSpotCount = 0;
    let goodSkipCount = 0;

    const bumpReason = (stage, reason) => {
      const r = String(reason || '').trim();
      if (!r) return;
      const k = `${stage}|${r}`;
      const cur = reasonCounts.get(k) || { stage, reason: r, count: 0 };
      cur.count++;
      reasonCounts.set(k, cur);
    };

    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      const cond = String(s.cond || '完成');
      if (cond !== '完成' && cond !== '爆仓') continue;
      const isCrypto = s.mode === 'crypto_intraday';
      if (modeFilter === 'crypto' && !isCrypto) continue;
      if (modeFilter === 'trainer' && isCrypto) continue;
      if (symFilter !== 'ALL') {
        const syms = pg?.sessionSymbolsOf
          ? pg.sessionSymbolsOf(s)
          : [...new Set([
            ...(Array.isArray(s.symbols) ? s.symbols : []),
            ...String(s.sym || '').split(/[+,/\s]+/),
          ].map(normalizeSym).filter(Boolean))];
        if (!syms.includes(symFilter)) continue;
      }

      const tier = normalizeValueTier(s.drillEval?.valueTier);
      if (tier) valueCounts[tier]++;
      const repTier = repracticeTierOf(s);
      if (repTier && repracticeCounts[repTier] != null) repracticeCounts[repTier]++;
      const diff = normalizeDifficulty(s.drillEval?.difficulty);
      if (diff && difficultyCounts[diff] != null) difficultyCounts[diff]++;

      for (const sp of (s.missedSpots || [])) {
        if (symFilter !== 'ALL' && normalizeSym(sp?.sym) !== symFilter) continue;
        if (sp?.kind === 'good_skip') goodSkipCount++;
        else missedSpotCount++;
      }

      const auditsObj = s.tradeAudits;
      if (!auditsObj || typeof auditsObj !== 'object') continue;
      const entries = Object.values(auditsObj).filter(Boolean);
      if (!entries.length) continue;

      let sessHadAudit = false;
      const regTag = pg?.normalizeRegimeTag ? pg.normalizeRegimeTag(s.regimeTag) : String(s.regimeTag || '');
      const structTags = Array.isArray(s.drillEval?.structTags) ? s.drillEval.structTags : [];

      for (const au of entries) {
        if (symFilter !== 'ALL' && au.posKey) {
          const parts = String(au.posKey).split('|');
          const rawPkSym = /^\d+$/.test(parts[0] || '') ? (parts[1] || '') : (parts[0] || '');
          const pkSym = normalizeSym(rawPkSym);
          if (pkSym && pkSym !== symFilter) continue;
        }
        let posCounted = false;
        let posHasErr = false;
        let posMissedTp = false;

        if (au.entry?.verdict) {
          const info = verdictInfo('entry', au.entry.verdict);
          if (info) {
            stages.entry.total++;
            stages.entry[info.status]++;
            posCounted = true;
            if (info.status !== 'ok') {
              posHasErr = true;
              (au.entry.reasons || []).forEach(r => bumpReason('买点', r));
              if (!(au.entry.reasons || []).length) bumpReason('买点', info.label);
            }
          }
        }

        for (const ad of (au.adds || [])) {
          if (!ad?.verdict) continue;
          const info = verdictInfo('add', ad.verdict);
          if (!info) continue;
          stages.add.total++;
          stages.add[info.status]++;
          posCounted = true;
          if (info.status !== 'ok') {
            posHasErr = true;
            (ad.reasons || []).forEach(r => bumpReason('加仓', r));
            if (!(ad.reasons || []).length) bumpReason('加仓', info.label);
          }
        }

        for (const ex of (au.exits || [])) {
          if (!ex?.verdict) continue;
          const vKind = ex.isStopLike ? 'exit_stop' : 'exit_manual';
          const info = verdictInfo(vKind, ex.verdict);
          if (!info) continue;
          stages.exit.total++;
          stages.exit[info.status]++;
          posCounted = true;
          if (isMissedTpVerdict(ex.verdict)) posMissedTp = true;
          if (info.status !== 'ok') {
            posHasErr = true;
            (ex.reasons || []).forEach(r => bumpReason('卖点', r));
            if (!(ex.reasons || []).length) bumpReason('卖点', info.label);
          }
        }

        if (au.quadrant === 'wr') poisonCount++;
        if (posMissedTp) missedTpCount++;
        if (posCounted) {
          auditedPositions++;
          sessHadAudit = true;
          if (regTag) {
            const rb = byRegime.get(regTag) || { tag: regTag, total: 0, errors: 0 };
            rb.total++;
            if (posHasErr) rb.errors++;
            byRegime.set(regTag, rb);
          }
          for (const st of structTags) {
            const sb = byStruct.get(st) || { tag: st, total: 0, errors: 0 };
            sb.total++;
            if (posHasErr) sb.errors++;
            byStruct.set(st, sb);
          }
        }
      }
      if (sessHadAudit) auditedSessions++;
    }

    const pct = (ok, tot) => (tot > 0 ? Math.round((ok / tot) * 100) : null);
    const topReasons = [...reasonCounts.values()]
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN'))
      .slice(0, 6);

    const weakRegimes = [...byRegime.values()]
      .map(r => ({ ...r, errRate: r.total > 0 ? Math.round((r.errors / r.total) * 100) : 0 }))
      .filter(r => r.errors > 0)
      .sort((a, b) => b.errors - a.errors || b.errRate - a.errRate)
      .slice(0, 3);

    const weakStructs = [...byStruct.values()]
      .map(r => ({ ...r, errRate: r.total > 0 ? Math.round((r.errors / r.total) * 100) : 0 }))
      .filter(r => r.errors > 0)
      .sort((a, b) => b.errors - a.errors || b.errRate - a.errRate)
      .slice(0, 3);

    return {
      auditedSessions,
      auditedPositions,
      poisonCount,
      missedTpCount,
      missedSpotCount,
      goodSkipCount,
      valueCounts,
      repracticeCounts,
      difficultyCounts,
      stages: {
        entry: { ...stages.entry, okPct: pct(stages.entry.ok, stages.entry.total) },
        add:   { ...stages.add,   okPct: pct(stages.add.ok, stages.add.total) },
        exit:  { ...stages.exit,  okPct: pct(stages.exit.ok, stages.exit.total) },
      },
      topReasons,
      weakRegimes,
      weakStructs,
    };
  }

  // ==================== 7. 高价值/值得反复练二刷队列与前后对照 ====================

  function isSessionStarred(s) {
    return repracticeTierOf(s) === 'repeat';
  }

  function listRepracticeCandidates(sessions = [], opts = {}) {
    const tierFilter = opts.tier || 'repractice'; // 'repeat' | 'ref' | 'noise' | 'starred' | 'repractice' | 'core' | 'mistake' | 'all'
    const modeFilter = opts.mode || 'all';        // 'all' | 'crypto' | 'trainer'
    const symFilter = String(opts.sym || 'ALL').trim().toUpperCase() || 'ALL';
    const tfFilter = String(opts.tf || 'ALL').trim() || 'ALL';
    const rawStruct = String(opts.structTag || '').trim();
    const structFilter = (!rawStruct || rawStruct.toUpperCase() === 'ALL') ? '' : rawStruct.replace(/^drill:/, '');
    const rawFocus = String(opts.focusTag || '').trim();
    const focusFilter = (!rawFocus || rawFocus.toUpperCase() === 'ALL') ? '' : rawFocus.replace(/^drill:/, '');
    const diffFilter = normalizeDifficulty(opts.difficulty || '');
    const pg = _pg();

    // 统计每道原题已被二刷的次数与最近一次二刷时间
    const repeatMap = new Map();
    for (const s of (sessions || [])) {
      const ref = s?.repeatOfSessionId;
      if (ref == null) continue;
      const key = String(ref);
      const cur = repeatMap.get(key) || { count: 0, lastTs: 0 };
      cur.count++;
      if ((Number(s.ts) || 0) > cur.lastTs) cur.lastTs = Number(s.ts) || 0;
      repeatMap.set(key, cur);
    }

    const out = [];
    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      if (!Number.isFinite(Number(s.startTs)) || Number(s.startTs) <= 0) continue;
      const cond = String(s.cond || '完成');
      if (cond !== '完成' && cond !== '爆仓') continue;
      const isCrypto = s.mode === 'crypto_intraday';
      if (modeFilter === 'crypto' && !isCrypto) continue;
      if (modeFilter === 'trainer' && isCrypto) continue;
      if (tfFilter !== 'ALL' && s.tf !== tfFilter) continue;
      if (symFilter !== 'ALL') {
        const syms = pg?.sessionSymbolsOf ? pg.sessionSymbolsOf(s) : [normalizeSym(s.sym)];
        if (!syms.includes(symFilter)) continue;
      }

      const repTier = repracticeTierOf(s);
      const starred = repTier === 'repeat';
      const tier = normalizeValueTier(s.drillEval?.valueTier) || (s.flag ? 'mistake' : '');
      const diff = normalizeDifficulty(s.drillEval?.difficulty);

      if ((tierFilter === 'starred' || tierFilter === 'repeat') && repTier !== 'repeat') continue;
      if (tierFilter === 'ref' && repTier !== 'ref') continue;
      if (tierFilter === 'noise' && repTier !== 'noise') continue;
      if (tierFilter === 'repractice' && (repTier === 'noise' || (tier !== 'core' && tier !== 'mistake' && !starred))) continue;
      if (tierFilter === 'core' && tier !== 'core' && repTier !== 'repeat') continue;
      if (tierFilter === 'mistake' && tier !== 'mistake') continue;

      const sTags = Array.isArray(s.drillEval?.structTags) ? s.drillEval.structTags : [];
      const fTags = Array.isArray(s.drillEval?.focusTags) ? s.drillEval.focusTags : [];
      if (structFilter && !sTags.some(x => String(x || '').replace(/^drill:/, '') === structFilter)) continue;
      if (focusFilter && !fTags.some(x => String(x || '').replace(/^drill:/, '') === focusFilter)) continue;
      if (diffFilter && diff !== diffFilter) continue;

      const rep = repeatMap.get(String(s.id)) || { count: 0, lastTs: 0 };
      // 优先推荐：二刷次数少优先、距上次练习越久越靠前
      const priority = (tier === 'mistake' ? 20 : (repTier === 'repeat' ? 12 : 10)) - rep.count * 6;
      out.push({
        session: s,
        tier,
        repracticeTier: repTier,
        difficulty: diff,
        starred,
        repeatCount: rep.count,
        lastRepeatTs: rep.lastTs,
        priority,
      });
    }

    out.sort((a, b) => (b.priority - a.priority) || (a.lastRepeatTs - b.lastRepeatTs) || ((Number(a.session.ts) || 0) - (Number(b.session.ts) || 0)));
    return out;
  }

  function compareRepeatSessions(prevSession, curSession) {
    if (!prevSession || !curSession) return null;
    const pg = _pg();
    const prevPnl = Number(prevSession.pnl) || 0;
    const curPnl = Number(curSession.pnl) || 0;
    const prevSc = pg?.scoreSession ? pg.scoreSession(prevSession) : null;
    const curSc = pg?.scoreSession ? pg.scoreSession(curSession) : null;

    const prevTls = buildPositionTimelines(prevSession);
    const curTls = buildPositionTimelines(curSession);
    const wrOf = list => {
      if (!list.length) return null;
      const w = list.filter(x => x.pnlU > 0).length;
      return Math.round((w / list.length) * 100);
    };

    const prevWr = wrOf(prevTls);
    const curWr = wrOf(curTls);

    return {
      prevId: prevSession.id,
      prevTs: prevSession.ts || null,
      prevPnl: +prevPnl.toFixed(2),
      curPnl: +curPnl.toFixed(2),
      pnlDelta: +(curPnl - prevPnl).toFixed(2),
      prevOrders: prevTls.length,
      curOrders: curTls.length,
      prevWinRate: prevWr,
      curWinRate: curWr,
      prevScore: prevSc?.score ?? null,
      curScore: curSc?.score ?? null,
      scoreDelta: (prevSc?.score != null && curSc?.score != null) ? (curSc.score - prevSc.score) : null,
      prevRegime: prevSession.regimeTag || '',
      prevTier: normalizeValueTier(prevSession.drillEval?.valueTier),
      prevRepracticeTier: repracticeTierOf(prevSession),
      prevDifficulty: normalizeDifficulty(prevSession.drillEval?.difficulty),
      prevStarred: isSessionStarred(prevSession),
      prevNote: String(prevSession.drillEval?.note || '').trim(),
      prevStructTags: Array.isArray(prevSession.drillEval?.structTags) ? prevSession.drillEval.structTags : [],
      prevFocusTags: Array.isArray(prevSession.drillEval?.focusTags) ? prevSession.drillEval.focusTags : [],
      improved: (curPnl > prevPnl) || ((curSc?.score ?? -1) > (prevSc?.score ?? 999)),
    };
  }

  return {
    VALUE_TIERS,
    VALUE_TIER_BY_ID,
    REPRACTICE_TIERS,
    REPRACTICE_TIER_BY_ID,
    DRILL_DIFFICULTIES,
    DRILL_DIFFICULTY_BY_ID,
    QUADRANT_DEFS,
    QUADRANT_BY_ID,
    TRADE_CLASS_DEFS,
    TRADE_CLASS_BY_ID,
    TRADE_CLASS_IDS,
    VERDICT_DEFS,
    REASONS_BY_VERDICT,
    REASONS_BY_STAGE,
    FALLBACK_DRILL_STRUCT,
    FALLBACK_DRILL_FOCUS,
    normalizeSym,
    normalizeValueTier,
    normalizeRepracticeTier,
    repracticeTierOf,
    repracticeTierInfo,
    normalizeDifficulty,
    difficultyInfo,
    tradeClassInfo,
    resolveTradeClassId,
    applyTradeClassToAudit,
    isSessionStarred,
    valueTierInfo,
    verdictInfo,
    reasonsForVerdict,
    isMissedTpVerdict,
    posKeyOfTrade,
    analyzeDrillWindow,
    buildPositionTimelines,
    diagnoseAudit,
    aggregateAuditStats,
    listRepracticeCandidates,
    compareRepeatSessions,
  };
});
