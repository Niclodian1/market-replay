// js/06-tag-registry.js — 统一规范标签注册表（Canonical Registry v2）
// 零 DOM / 网络依赖 UMD：供浏览器 window.TagRegistry 与 Node CommonJS 共同复用。
// 覆盖 12 套历史词表的无损别名归一化、MA 级别结构化属性与 MA20/60 拆解、9 类行情拆分、
// 因果/事后面严格隔离、客观平仓/路径标签自动推导、以及分层相似度计算。
(function (root) {
  'use strict';

  const VERSION = 2;

  const FACETS = Object.freeze([
    'ctx', 'rg.pre', 'rg.post', 'vol', 'loc', 'trg', 'cfm', 'xa', 'play',
    'path', 'exit', 'exec', 'pm', 'rule', 'judg', 'value', 'skip', 'custom',
  ]);

  const CAUSAL_FACETS = new Set(['ctx', 'rg.pre', 'vol', 'loc', 'trg', 'cfm', 'xa', 'play']);

  const FACET_LABELS = Object.freeze({
    ctx: '上下文',
    'rg.pre': '入场前行情',
    'rg.post': '事后演化',
    vol: '波动状态',
    loc: '位置与结构',
    trg: '触发信号',
    cfm: '动能与量能',
    xa: '跨币联动',
    play: '策略打法',
    path: '客观走势路径',
    exit: '机械离场',
    exec: '主观执行',
    pm: '仓位管理',
    rule: '纪律规则',
    judg: '四象限',
    value: '样本价值',
    skip: '放弃/观望理由',
    custom: '未归类自定义',
  });

  const TIER_META = Object.freeze({
    auto: Object.freeze({ id: 'auto', label: '自动指纹', desc: '行情/结构/路径/机械离场/规则，系统自动识别，免手打' }),
    setup: Object.freeze({ id: 'setup', label: 'Setup 决策', desc: '入场位置、触发信号、跨币共振与打法，检索核心锚点' }),
    review: Object.freeze({ id: 'review', label: '复盘定性', desc: '主观执行、四象限、样本价值与事后演化，不参与形态打分' }),
  });

  const MA_SINGLE_LEVELS = Object.freeze(['MA20', 'MA60', 'MA120']);
  const MA_MULTI_LEVELS = Object.freeze(['20/60', '60/120', '20/120', '20/60/120']);
  const MA_SINGLE_SET = new Set(MA_SINGLE_LEVELS);
  const MA_MULTI_SET = new Set(MA_MULTI_LEVELS);
  const ALL_MA_LEVELS = new Set([...MA_SINGLE_LEVELS, ...MA_MULTI_LEVELS]);

  // 9 类行情（3×3 状态转移矩阵，保持与 34-practice-goals-core.js 严格一致）
  const REGIME9_LIST = Object.freeze([
    Object.freeze({ transition: '上涨趋势',   rgPre: 'up',   rgPost: 'up' }),
    Object.freeze({ transition: '上涨转震荡', rgPre: 'up',   rgPost: 'flat' }),
    Object.freeze({ transition: '上涨转下跌', rgPre: 'up',   rgPost: 'down' }),
    Object.freeze({ transition: '震荡趋势',   rgPre: 'flat', rgPost: 'flat' }),
    Object.freeze({ transition: '震荡转上涨', rgPre: 'flat', rgPost: 'up' }),
    Object.freeze({ transition: '震荡转下跌', rgPre: 'flat', rgPost: 'down' }),
    Object.freeze({ transition: '下跌趋势',   rgPre: 'down', rgPost: 'down' }),
    Object.freeze({ transition: '下跌转震荡', rgPre: 'down', rgPost: 'flat' }),
    Object.freeze({ transition: '下跌转上涨', rgPre: 'down', rgPost: 'up' }),
  ]);
  const REGIME9_BY_LABEL = Object.freeze(Object.fromEntries(REGIME9_LIST.map(r => [r.transition, r])));
  const REGIME9_ALIASES = Object.freeze({
    '振荡趋势': '震荡趋势',
    '上涨转振荡': '上涨转震荡',
    '下跌转振荡': '下跌转震荡',
    '振荡转上涨': '震荡转上涨',
    '振荡转下跌': '震荡转下跌',
  });

  // FNV-1a 32-bit hex（与 00-market-shared.js 保持一致，无外部依赖）
  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    const s = String(str ?? '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function cleanStr(v, maxLen = 80) {
    const s = String(v ?? '').trim().replace(/\s+/g, ' ');
    return maxLen > 0 ? s.slice(0, maxLen) : s;
  }

  function defEntry(spec) {
    return Object.freeze({
      id: spec.id,
      facet: spec.facet,
      label: spec.label,
      aliases: Object.freeze(Array.isArray(spec.aliases) ? spec.aliases : []),
      source: spec.source || 'manual',
      scope: spec.scope || 'all',
      tier: spec.tier || (CAUSAL_FACETS.has(spec.facet) ? (spec.source === 'auto' ? 'auto' : 'setup') : (spec.source === 'auto' ? 'auto' : 'review')),
      tone: spec.tone || 'blue',
      desc: spec.desc || '',
      maLevels: Array.isArray(spec.maLevels) ? Object.freeze([...spec.maLevels]) : null,
      defaultLevel: spec.defaultLevel || null,
      decomp: spec.decomp ? Object.freeze({ ...spec.decomp }) : undefined,
    });
  }

  const RAW_ENTRIES = [
    // ---- ctx (auto, causal) ----
    { id: 'ctx:tf_intraday', facet: 'ctx', label: '日内周期', aliases: ['15m', '1H', '4H', '日内'], source: 'auto', tier: 'auto', tone: 'slate' },
    { id: 'ctx:tf_swing', facet: 'ctx', label: '波段周期', aliases: ['1D', '1W', '波段', '日线', '周线'], source: 'auto', tier: 'auto', tone: 'slate' },
    { id: 'ctx:weekend', facet: 'ctx', label: '周末低流动', aliases: ['周末区间', '周末低流动性', 'weekend'], source: 'auto', scope: 'crypto', tier: 'auto', tone: 'amber' },
    { id: 'ctx:rs_leader', facet: 'ctx', label: '强弱龙头', aliases: ['强势领涨', '相对强势', '龙头'], source: 'auto', tier: 'auto', tone: 'teal' },
    { id: 'ctx:rs_laggard', facet: 'ctx', label: '相对弱势', aliases: ['弱势跟跌', '滞涨弱势'], source: 'auto', tier: 'auto', tone: 'rose' },

    // ---- rg.pre (auto, causal) ----
    { id: 'rg.pre:up', facet: 'rg.pre', label: '前序上涨', aliases: ['上涨前序', '趋势上涨', '单边推进', '多头趋势'], source: 'auto', tier: 'auto', tone: 'teal' },
    { id: 'rg.pre:flat', facet: 'rg.pre', label: '前序震荡', aliases: ['震荡前序', '箱体震荡', '宽幅震荡', '横盘震荡', '高位震荡', '震荡市'], source: 'auto', tier: 'auto', tone: 'amber' },
    { id: 'rg.pre:down', facet: 'rg.pre', label: '前序下跌', aliases: ['下跌前序', '空头趋势', '下跌市'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rg.pre:ma120_up', facet: 'rg.pre', label: 'MA120向上', aliases: ['MA120向上'], source: 'auto', tier: 'auto', tone: 'teal' },
    { id: 'rg.pre:ma120_down', facet: 'rg.pre', label: 'MA120向下', aliases: ['MA120向下'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rg.pre:ma120_flat', facet: 'rg.pre', label: 'MA120走平', aliases: ['MA120走平'], source: 'auto', tier: 'auto', tone: 'slate' },
    { id: 'rg.pre:above_ma120', facet: 'rg.pre', label: 'MA120线上', aliases: ['价格在MA120以上', '线上'], source: 'auto', tier: 'auto', tone: 'teal' },
    { id: 'rg.pre:below_ma120', facet: 'rg.pre', label: 'MA120线下', aliases: ['价格在MA120以下', '线下'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rg.pre:align_bull', facet: 'rg.pre', label: '多头排列', aliases: ['多头排列', '短多排列'], source: 'auto', tier: 'auto', tone: 'teal' },
    { id: 'rg.pre:align_bear', facet: 'rg.pre', label: '空头排列', aliases: ['空头排列', '短空排列'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rg.pre:align_tangle', facet: 'rg.pre', label: '均线粘合', aliases: ['均线粘合', '均线交错', '三线合一', '三线合一顺趋势'], source: 'auto', tier: 'auto', tone: 'blue' },
    { id: 'rg.pre:htf_bull', facet: 'rg.pre', label: '大周期多头', aliases: ['大周期顺多', '周线多头', '日线多头'], source: 'auto', tier: 'auto', tone: 'teal' },
    { id: 'rg.pre:htf_bear', facet: 'rg.pre', label: '大周期空头', aliases: ['大周期顺空', '周线空头', '日线空头'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rg.pre:htf_flat', facet: 'rg.pre', label: '大周期震荡', aliases: ['大周期震荡', '周线震荡'], source: 'auto', tier: 'auto', tone: 'slate' },

    // ---- rg.post (confirm post-hoc, NON-causal) ----
    { id: 'rg.post:up', facet: 'rg.post', label: '后续上涨', aliases: ['转上涨', '延续上涨'], source: 'confirm', tier: 'review', tone: 'teal' },
    { id: 'rg.post:flat', facet: 'rg.post', label: '后续震荡', aliases: ['转震荡', '延续震荡'], source: 'confirm', tier: 'review', tone: 'amber' },
    { id: 'rg.post:down', facet: 'rg.post', label: '后续下跌', aliases: ['转下跌', '延续下跌'], source: 'confirm', tier: 'review', tone: 'rose' },

    // ---- vol (auto, causal) ----
    { id: 'vol:squeeze', facet: 'vol', label: '波动收敛', aliases: ['波动收敛', '明显收窄', '波动收窄', '极窄波动', '低波收敛'], source: 'auto', tier: 'auto', tone: 'cyan' },
    { id: 'vol:expand', facet: 'vol', label: '波动扩张', aliases: ['波动扩张', '波动放大', '高波动'], source: 'auto', tier: 'auto', tone: 'amber' },

    // ---- loc (setup, causal, with decomp for partial matching) ----
    {
      id: 'loc:ma_break', facet: 'loc', label: '均线突破',
      aliases: ['均线突破', '站上均线'],
      source: 'confirm', tier: 'setup', tone: 'blue',
      maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20',
      decomp: { loc: 'ma', trg: 'breakout' },
      desc: '价格突破关键均线（MA20/60/120）',
    },
    {
      id: 'loc:ma_pullback', facet: 'loc', label: '均线回踩',
      aliases: ['均线回踩', '回踩均线', '均线支撑'],
      source: 'confirm', tier: 'setup', tone: 'blue',
      maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20',
      decomp: { loc: 'ma', trg: 'pullback' },
      desc: '顺势回踩均线企稳确认（MA20/60/120）',
    },
    {
      id: 'loc:ma_reclaim', facet: 'loc', label: '假突破收回',
      aliases: ['假突破收回', '扫流动性收回', '假突破/扫流动性', '假跌破收回', '假突破'],
      source: 'confirm', tier: 'setup', tone: 'violet',
      maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20',
      decomp: { loc: 'ma', trg: 'reclaim' },
      desc: '假破关键均线或扫流动性后迅速收回',
    },
    {
      id: 'loc:ma_cluster', facet: 'loc', label: '粘合后突破',
      aliases: ['粘合后突破', '均线粘合突破'],
      source: 'confirm', tier: 'setup', tone: 'blue',
      maLevels: MA_MULTI_LEVELS, defaultLevel: '20/60',
      decomp: { loc: 'ma', trg: 'squeeze_break' },
      desc: '多条均线粘合后方向性发散突破',
    },
    {
      id: 'loc:ma_dual', facet: 'loc', label: '双均线突破',
      aliases: ['双均线突破', '均线金叉', '双均线金叉'],
      source: 'confirm', tier: 'setup', tone: 'blue',
      maLevels: MA_MULTI_LEVELS, defaultLevel: '20/60',
      decomp: { loc: 'ma', trg: 'breakout' },
      desc: '双均线交叉或同步突破',
    },
    {
      id: 'loc:shelf_break', facet: 'loc', label: '蓄势收敛突破',
      aliases: ['蓄势', '收敛突破', '蓄势收敛突破', '震荡末端突破', '窄幅箱体突破', '整理突破', '箱体整理突破', '三角形收敛突破'],
      source: 'confirm', tier: 'setup', tone: 'violet',
      decomp: { loc: 'box', trg: 'squeeze_break' },
      desc: '箱体/窄幅平台或三角形收敛末端突破',
    },
    {
      id: 'loc:key_level', facet: 'loc', label: '箱体/前高突破',
      aliases: ['箱体/前高突破', '趋势线/前高突破', '前高 / 前低测试', '前高/前低测试', '前高前低', '高位突破/测压', '低位回探/测撑', '突破补涨'],
      source: 'confirm', tier: 'setup', tone: 'violet',
      decomp: { loc: 'key_level', trg: 'breakout' },
      desc: '前高/前低或箱体上下沿关键位测试与突破',
    },
    {
      id: 'loc:trendline_break', facet: 'loc', label: '趋势线突破',
      aliases: ['趋势线突破'],
      source: 'confirm', tier: 'setup', tone: 'violet',
      decomp: { loc: 'trendline', trg: 'breakout' },
      desc: '突破重要下降/上升趋势线',
    },
    {
      id: 'loc:trendline_pullback', facet: 'loc', label: '趋势线回踩',
      aliases: ['趋势线回踩', '趋势回调', '趋势回调重新走强', '第一次回调后突破'],
      source: 'confirm', tier: 'setup', tone: 'violet',
      decomp: { loc: 'trendline', trg: 'pullback' },
      desc: '顺趋势回调至趋势线或前支撑重新走强',
    },
    {
      id: 'loc:range_rev', facet: 'loc', label: '区间反转',
      aliases: ['区间反转', '箱体反转', '下跌反弹', '超跌反弹'],
      source: 'confirm', tier: 'setup', tone: 'violet',
      decomp: { loc: 'box', trg: 'reversal' },
      desc: '区间边界或超跌后的结构反转',
    },
    {
      id: 'loc:chan_b2', facet: 'loc', label: '缠论二买',
      aliases: ['二买', '缠论二买', '第二类买点'],
      source: 'confirm', tier: 'setup', tone: 'teal',
      decomp: { loc: 'zhongshu', trg: 'pullback' },
      desc: '缠论第二类买点（不破前低次级别确认）',
    },
    {
      id: 'loc:chan_b3', facet: 'loc', label: '缠论三买',
      aliases: ['三买', '缠论三买', '第三类买点', '中枢上沿回踩'],
      source: 'confirm', tier: 'setup', tone: 'teal',
      decomp: { loc: 'zhongshu', trg: 'pullback' },
      desc: '缠论第三类买点（离开中枢回踩不回中枢内）',
    },
    {
      id: 'loc:zhongshu', facet: 'loc', label: '中枢结构',
      aliases: ['中枢内部', '中枢下方', '中枢上沿', '中枢震荡'],
      source: 'auto', tier: 'auto', tone: 'slate',
      decomp: { loc: 'zhongshu' },
    },

    // ---- trg (setup, causal) ----
    {
      id: 'trg:pinbar', facet: 'trg', label: 'Pinbar',
      aliases: ['Pinbar', 'Pinbar反转', 'Pinbar 反转', '长下影', '长上影', '针形线'],
      source: 'confirm', tier: 'setup', tone: 'teal',
      decomp: { trg: 'pinbar' },
      desc: '长影线拒收 Pinbar 触发',
    },
    {
      id: 'trg:engulf', facet: 'trg', label: '吞没',
      aliases: ['吞没', '吞没形态', '阳包阴', '阴包阳'],
      source: 'confirm', tier: 'setup', tone: 'teal',
      decomp: { trg: 'engulf' },
      desc: '看涨/看跌吞没 K 线触发',
    },
    {
      id: 'trg:big_up', facet: 'trg', label: '大阳线',
      aliases: ['大阳线', '强势阳线', '光头光脚阳', '放量大阳'],
      source: 'confirm', tier: 'setup', tone: 'teal',
      decomp: { trg: 'big_bar' },
      desc: '实体饱满的强势阳线突破/启动',
    },
    {
      id: 'trg:big_down', facet: 'trg', label: '大阴线',
      aliases: ['大阴线', '强势阴线', '光头光脚阴'],
      source: 'confirm', tier: 'setup', tone: 'rose',
      decomp: { trg: 'big_bar' },
      desc: '实体饱满的强势阴线破位/启动',
    },
    {
      id: 'trg:valid_breakout', facet: 'trg', label: '有效突破',
      aliases: ['有效突破', '调整充分且突破有效', '调整充分'],
      source: 'confirm', tier: 'setup', tone: 'blue',
      decomp: { trg: 'breakout' },
    },

    // ---- cfm (auto/setup, causal) ----
    {
      id: 'cfm:divergence', facet: 'cfm', label: '背离',
      aliases: ['背离', 'MACD背离', '底背离', '顶背离', '抗跌底背离', '三段背离'],
      source: 'auto', tier: 'setup', tone: 'cyan',
      decomp: { trg: 'divergence' },
      desc: 'MACD/动能与价格背离确认',
    },
    {
      id: 'cfm:vol_spike', facet: 'cfm', label: '放量启动',
      aliases: ['放量启动', '放量突破', '明显放量'],
      source: 'auto', tier: 'setup', tone: 'cyan',
      decomp: { trg: 'volume' },
      desc: '成交量显著放大配合启动',
    },
    { id: 'cfm:of_oi', facet: 'cfm', label: 'OI变化', aliases: ['OI上升', 'OI下降', 'OI走平'], source: 'manual', scope: 'crypto', tier: 'auto', tone: 'cyan' },
    { id: 'cfm:of_cvd', facet: 'cfm', label: '现货CVD', aliases: ['CVD背离', '现货CVD背离', 'CVD上升', 'CVD下降'], source: 'manual', scope: 'crypto', tier: 'auto', tone: 'cyan' },
    { id: 'cfm:of_delta', facet: 'cfm', label: '信号K Delta', aliases: ['买多', '卖多'], source: 'manual', scope: 'crypto', tier: 'auto', tone: 'cyan' },

    // ---- xa (crypto cross-asset, causal) ----
    { id: 'xa:btc_resonance', facet: 'xa', label: 'BTC领涨共振', aliases: ['BTC领涨共振', '多币共振', '多品种共振', '共振'], source: 'confirm', scope: 'crypto', tier: 'setup', tone: 'amber' },
    { id: 'xa:strongest_leader', facet: 'xa', label: '强弱分化选龙头', aliases: ['强弱分化选龙头', '选强不做弱', '龙头领涨'], source: 'confirm', scope: 'crypto', tier: 'setup', tone: 'teal' },
    { id: 'xa:resilient_div', facet: 'xa', label: '抗跌背离', aliases: ['抗跌', '相对抗跌'], source: 'confirm', scope: 'crypto', tier: 'setup', tone: 'emerald' },
    { id: 'xa:laggard_short', facet: 'xa', label: '滞涨空弱势', aliases: ['滞涨空弱势', '做空弱势', '弱势滞涨'], source: 'confirm', scope: 'crypto', tier: 'setup', tone: 'rose' },

    // ---- play (manual playbook/logic, causal) ----
    { id: 'play:resonance', facet: 'play', label: 'A+B 双重共振', aliases: ['A+B 双重共振', '双重共振'], source: 'manual', tier: 'setup', tone: 'blue' },
    { id: 'play:event', facet: 'play', label: '事件/消息驱动', aliases: ['A 类 · 事件/基本面驱动', '事件驱动', '消息/异动追单', '消息驱动'], source: 'manual', tier: 'setup', tone: 'violet' },
    { id: 'play:structure', facet: 'play', label: '结构优势', aliases: ['B 类 · 结构/统计优势', '结构优势'], source: 'manual', tier: 'setup', tone: 'teal' },
    { id: 'play:trend_pullback', facet: 'play', label: '顺大逆小', aliases: ['顺大逆小'], source: 'manual', tier: 'setup', tone: 'blue' },
    { id: 'play:panic_fade', facet: 'play', label: '恐慌抄底/急拉摸顶', aliases: ['恐慌抄底/急拉摸顶', '左侧抄底', '左侧摸顶'], source: 'manual', tier: 'setup', tone: 'amber' },
    { id: 'play:scalp', facet: 'play', label: '高频剥头皮', aliases: ['高频剥头皮', '剥头皮'], source: 'manual', tier: 'setup', tone: 'slate' },
    { id: 'play:chase_dump', facet: 'play', label: '急跌后追空', aliases: ['急跌后追空'], source: 'manual', tier: 'setup', tone: 'rose' },
    { id: 'play:flip_after_close', facet: 'play', label: '平仓后反手', aliases: ['平仓后反手'], source: 'manual', tier: 'setup', tone: 'amber' },

    // ---- path (auto post-hoc price path, NON-causal) ----
    { id: 'path:trend', facet: 'path', label: '顺势拿住', aliases: ['顺势拿住'], source: 'auto', tier: 'auto', tone: 'emerald', desc: '最终兑现 ≥2R 且回吐 <30%' },
    { id: 'path:giveback', facet: 'path', label: '利润回吐', aliases: ['利润回吐', '浮盈回吐'], source: 'auto', tier: 'auto', tone: 'amber', desc: '浮盈明显回落后才平仓' },
    { id: 'path:giveback_heavy', facet: 'path', label: '大幅回吐', aliases: ['大幅回吐', '浮盈大回吐'], source: 'auto', tier: 'auto', tone: 'rose', desc: '大额浮盈坐过山车回吐 ≥60%' },
    { id: 'path:win_to_loss', facet: 'path', label: '浮盈转亏', aliases: ['浮盈转亏'], source: 'auto', tier: 'auto', tone: 'rose', desc: '曾有 ≥1R 浮盈最终亏损离场' },
    { id: 'path:stop_reversal', facet: 'path', label: '止损后反转', aliases: ['止损后反转', '扫损即反转'], source: 'auto', tier: 'auto', tone: 'amber', desc: '止损离场后行情沿原方向大走' },
    { id: 'path:held_dd', facet: 'path', label: '扛单回本', aliases: ['扛单回本', '死扛回本'], source: 'auto', tier: 'auto', tone: 'amber', desc: '深度浮亏后侥幸回本离场' },
    { id: 'path:direct_stop', facet: 'path', label: '直接止损', aliases: ['直接止损'], source: 'auto', tier: 'auto', tone: 'rose', desc: '开仓后几乎无浮盈直接触发止损' },
    { id: 'path:flat', facet: 'path', label: '走势平淡', aliases: ['走势平淡', '常规波动'], source: 'auto', tier: 'auto', tone: 'slate', desc: '持仓期间几乎没有波动' },
    { id: 'path:sold_early', facet: 'path', label: '卖飞', aliases: ['卖飞', '卖飞(平后大走)', '趋势延续卖飞'], source: 'auto', tier: 'auto', tone: 'amber', desc: '盈利平仓后趋势继续大幅延伸' },
    { id: 'path:top_exit', facet: 'path', label: '平后反转', aliases: ['平后反转', '神逃顶(平后反转)', '神逃顶'], source: 'auto', tier: 'auto', tone: 'teal', desc: '平仓后行情很快反向反转' },

    // ---- exit (auto mechanical exit, NON-causal) ----
    { id: 'exit:stop_hit', facet: 'exit', label: '触发止损', aliases: ['触发止损', '触发硬止损', '硬止损', '单笔爆仓', '账户爆仓', '账户爆仓结算'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'exit:target_hit', facet: 'exit', label: '目标位止盈', aliases: ['目标位止盈', '逻辑兑现止盈', '触发止盈', '止盈'], source: 'auto', tier: 'auto', tone: 'emerald' },
    { id: 'exit:be_hit', facet: 'exit', label: '推保本被打', aliases: ['推保本被打', '推保本离场', '保本止损', '保本/移动止损离场', '移动止损/保本'], source: 'auto', tier: 'auto', tone: 'cyan', desc: '止损推至保本后被回撤扫出' },
    { id: 'exit:trail_lock', facet: 'exit', label: '移损锁利', aliases: ['移损锁利', '移动止损锁利'], source: 'auto', tier: 'auto', tone: 'emerald', desc: '顺势移动止损锁定部分利润' },
    { id: 'exit:structure_break', facet: 'exit', label: '结构破位离场', aliases: ['结构破位离场', '结构破位', '逻辑证伪提前走', '龙头滞涨减仓'], source: 'auto', tier: 'auto', tone: 'amber' },
    { id: 'exit:time_stop', facet: 'exit', label: '时间止损离场', aliases: ['时间止损离场', '时间止损', '练习结束结算'], source: 'auto', tier: 'auto', tone: 'slate' },
    { id: 'exit:risk_limit', facet: 'exit', label: '触发风控离场', aliases: ['触发风控/日亏上限', '触发风控'], source: 'auto', tier: 'auto', tone: 'rose' },

    // ---- exec (manual subjective execution/mindset, NON-causal) ----
    { id: 'exec:strict', facet: 'exec', label: '严格执行', aliases: ['严格执行', '纪律执行'], source: 'manual', tier: 'review', tone: 'teal', desc: '完全按开仓计划止盈或止损' },
    { id: 'exec:early_tp', facet: 'exec', label: '提前止盈', aliases: ['提前止盈'], source: 'manual', tier: 'review', tone: 'amber', desc: '未到目标位主动止盈离场' },
    { id: 'exec:early_sl', facet: 'exec', label: '提前止损', aliases: ['提前止损', '提前砍仓'], source: 'manual', tier: 'review', tone: 'rose', desc: '未触及计划止损提前砍仓' },
    { id: 'exec:cant_hold', facet: 'exec', label: '拿不住', aliases: ['拿不住', '拿不住早平', '拿不住卖飞'], source: 'manual', tier: 'review', tone: 'amber', desc: '持仓中途心态波动过早离场' },
    { id: 'exec:carry_loss', facet: 'exec', label: '扛单', aliases: ['扛单', '逆势扛单', '情绪化违纪离场/扛单'], source: 'manual', tier: 'review', tone: 'rose', desc: '未按纪律止损、逆势硬扛' },
    { id: 'exec:fomo', facet: 'exec', label: '情绪追单', aliases: ['情绪追单', 'FOMO追高', '抢跑', '情绪追单/抢跑'], source: 'manual', tier: 'review', tone: 'rose', desc: 'FOMO 追高杀跌或未等信号成熟抢跑' },
    { id: 'exec:revenge', facet: 'exec', label: '报复反手', aliases: ['报复反手', '心急反手'], source: 'manual', tier: 'review', tone: 'rose', desc: '亏损/回吐后情绪化立刻反手' },
    { id: 'exec:falsified', facet: 'exec', label: '逻辑证伪离场', aliases: ['逻辑证伪', '逻辑证伪离场'], source: 'manual', tier: 'review', tone: 'cyan', desc: '开仓逻辑被盘面证伪后主动离场' },
    { id: 'exec:entry_precise', facet: 'exec', label: '买点完美', aliases: ['买点完美', '结构清晰'], source: 'manual', tier: 'review', tone: 'teal', desc: '入场位置与时机把握极佳' },
    { id: 'exec:stop_tight', facet: 'exec', label: '止损放太紧', aliases: ['止损太紧', '止损放太紧', '放进噪音区被扫'], source: 'manual', tier: 'review', tone: 'amber', desc: '止损位未给足呼吸空间被毛刺扫出' },
    { id: 'exec:be_early', facet: 'exec', label: '保本推太早', aliases: ['保本推太早', '过早推保本'], source: 'manual', tier: 'review', tone: 'amber', desc: '未脱离成本区过早推保本被震出' },

    // ---- pm (position management, NON-causal) ----
    { id: 'pm:add_good', facet: 'pm', label: '加仓成功', aliases: ['加仓成功', '滚仓节奏好'], source: 'auto', tier: 'auto', tone: 'emerald', desc: '浮盈加仓放大了最终收益' },
    { id: 'pm:add_bad', facet: 'pm', label: '加仓拖累', aliases: ['加仓拖累', '追高拉高成本', '未推保本就加仓', '逆势摊平'], source: 'auto', tier: 'auto', tone: 'amber', desc: '加仓拉高成本或放大回撤' },
    { id: 'pm:pyramid', facet: 'pm', label: '滚仓加仓', aliases: ['滚仓加仓', '浮盈加仓'], source: 'manual', tier: 'review', tone: 'blue' },

    // ---- rule (auto discipline flags, NON-causal) ----
    { id: 'rule:cooldown', facet: 'rule', label: '冷却期未过', aliases: ['冷却期未过', 'cl:cooldown', 'cooldown'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rule:circuit', facet: 'rule', label: '连亏/回吐熔断', aliases: ['当日连亏后仍开仓', '回吐后 24h 冷静期内开仓', 'cl:circuit', 'circuit', 'giveback_cooldown'], source: 'auto', tier: 'auto', tone: 'rose' },
    { id: 'rule:stacked', facet: 'rule', label: '同向叠加敞口', aliases: ['同向叠加敞口', 'cl:sizing', 'stacked'], source: 'auto', tier: 'auto', tone: 'amber' },
    { id: 'rule:no_stop', facet: 'rule', label: '未设止损', aliases: ['未记录止损 / 1R', 'no_stop'], source: 'auto', tier: 'auto', tone: 'amber' },

    // ---- judg (2x2 quadrant, single source of truth aligned with LogicCore.QUADRANT_META) ----
    { id: 'judg:rr', facet: 'judg', label: '复利单(逻辑对+赚)', aliases: ['rr', '逻辑对 + 赚钱', '复利单'], source: 'manual', tier: 'review', tone: 'emerald' },
    { id: 'judg:rl', facet: 'judg', label: '正常损耗(逻辑对+亏)', aliases: ['rl', '逻辑对 + 亏钱', '正常损耗'], source: 'manual', tier: 'review', tone: 'blue' },
    { id: 'judg:wl', facet: 'judg', label: '错单(逻辑错+亏)', aliases: ['wl', '逻辑错 + 亏钱', '错单', '认知/违纪错单'], source: 'manual', tier: 'review', tone: 'rose' },
    { id: 'judg:wr', facet: 'judg', label: '毒药单(逻辑错+赚)', aliases: ['wr', '逻辑错 + 赚钱', '毒药单', '☠️ 高危毒药单', '高危毒药单'], source: 'manual', tier: 'review', tone: 'amber' },

    // ---- value (unified sample value merging 4 legacy systems + 200-bar drill tiers) ----
    { id: 'value:core', facet: 'value', label: '★ 核心样本', aliases: ['star', '★ 核心样本', '核心样本', '高价值复盘', '典型好机会', '典型行情', '精选练习', '值得复盘', '必刷精选', '⭐ 必刷精选'], source: 'manual', tier: 'review', tone: 'blue', desc: '高质量典型样本，检索与二刷优先展示' },
    { id: 'value:normal', facet: 'value', label: '☆ 普通样本', aliases: ['normal', '☆ 普通样本', '普通样本', '常规样本'], source: 'manual', tier: 'review', tone: 'slate' },
    { id: 'value:noise', facet: 'value', label: '✕ 噪音单', aliases: ['noise', '✕ 噪音/运气', '噪音单', '噪音/运气', '噪音行情', '垃圾行情'], source: 'manual', tier: 'review', tone: 'slate', desc: '形态模棱两可或死水噪音样本，检索与二刷降权' },
    { id: 'value:mistake', facet: 'value', label: '⚑ 错题样本', aliases: ['错题', '错题局', '经典错题', '典型错误', '错题警示', '⚑ 错题警示'], source: 'manual', tier: 'review', tone: 'rose', desc: '典型误判或违纪错题，重点警戒二刷复盘' },

    // ---- 200-bar drill structure & training focus (strictly NON-causal, tier: review) ----
    { id: 'rg.post:smooth_trend', facet: 'rg.post', label: '顺滑单边', aliases: ['顺滑单边', '流畅趋势'], source: 'manual', scope: 'drill', tier: 'review', tone: 'emerald', desc: '结构干净、均线发散、回踩给标准顺势机会' },
    { id: 'rg.post:fakeout_sweep', facet: 'rg.post', label: '假突破洗盘', aliases: ['假突破洗盘', '假突破/扫损', '扫流动性洗盘'], source: 'manual', scope: 'drill', tier: 'review', tone: 'violet', desc: '上下插针扫流动性后走真方向，考验识别陷阱能力' },
    { id: 'rg.post:squeeze_break', facet: 'rg.post', label: '收敛蓄势爆发', aliases: ['收敛蓄势爆发', '收敛蓄势/突破', '压缩爆发'], source: 'manual', scope: 'drill', tier: 'review', tone: 'blue', desc: '窄幅箱体或均线粘合末端放量启动' },
    { id: 'rg.post:whipsaw_chop', facet: 'rg.post', label: '宽幅拉锯绞肉', aliases: ['宽幅拉锯绞肉', '宽幅拉锯/绞肉机', '无序拉锯'], source: 'manual', scope: 'drill', tier: 'review', tone: 'rose', desc: '无序来回打脸，考验识别边界与空仓忍手' },
    { id: 'rg.post:spike_vrev', facet: 'rg.post', label: '急拉急砸插针', aliases: ['急拉急砸插针', '急拉急砸/画门插针', '画门V反'], source: 'manual', scope: 'drill', tier: 'review', tone: 'amber', desc: '消息面脉冲、画门或 V 反极端波动，考验风控' },
    { id: 'rg.post:step_pullback', facet: 'rg.post', label: '阶梯回踩滚仓', aliases: ['阶梯回踩滚仓', '阶梯回踩/滚仓机会', '多次二三买'], source: 'manual', scope: 'drill', tier: 'review', tone: 'teal', desc: '趋势中给出多次教科书式回踩买点与加仓窗口' },
    { id: 'rg.post:key_level', facet: 'rg.post', label: '关键位博弈', aliases: ['关键位博弈', '关键位反复测试'], source: 'manual', scope: 'drill', tier: 'review', tone: 'cyan', desc: '前高/前低/箱体上下沿或大级别均线反复测试' },
    { id: 'rg.post:weekend_grind', facet: 'rg.post', label: '周末磨盘弱流', aliases: ['周末磨盘弱流', '周末磨盘/弱流动', '低波磨盘'], source: 'manual', scope: 'drill', tier: 'review', tone: 'slate', desc: '低波动横盘/周末低流动性磨损行情' },
    { id: 'value:focus_entry', facet: 'value', label: '练入场识别', aliases: ['练入场识别'], source: 'manual', scope: 'drill', tier: 'review', tone: 'blue', desc: '重点训练买点信号辨识与止损定位' },
    { id: 'value:focus_fakeout', facet: 'value', label: '练防假突破', aliases: ['练防假突破'], source: 'manual', scope: 'drill', tier: 'review', tone: 'violet', desc: '重点训练识破扫流动性假突破与等待确认' },
    { id: 'value:focus_hold', facet: 'value', label: '练持仓拿住', aliases: ['练持仓拿住'], source: 'manual', scope: 'drill', tier: 'review', tone: 'emerald', desc: '重点训练趋势持仓定力、不被小回撤洗出' },
    { id: 'value:focus_pyramid', facet: 'value', label: '练浮盈加仓', aliases: ['练浮盈加仓'], source: 'manual', scope: 'drill', tier: 'review', tone: 'teal', desc: '重点训练顺势回踩滚仓与保护成本' },
    { id: 'value:focus_exit', facet: 'value', label: '练逃顶止盈', aliases: ['练逃顶止盈'], source: 'manual', scope: 'drill', tier: 'review', tone: 'amber', desc: '重点训练分批止盈与趋势转弱兑现' },
    { id: 'value:focus_sit', facet: 'value', label: '练空仓忍手', aliases: ['练空仓忍手'], source: 'manual', scope: 'drill', tier: 'review', tone: 'slate', desc: '重点训练垃圾/绞肉行情中克制开仓冲动' },

    // ---- skip (annotation / wait / skip rejection reasons) ----
    { id: 'skip:weak_trigger', facet: 'skip', label: '力度不足', aliases: ['力度不够', '力度不足', '区域成立，触发不足', '区域成立但触发不足', '不是有效突破', '阴线突破', '插针'], source: 'manual', tier: 'review', tone: 'amber' },
    { id: 'skip:depth_short', facet: 'skip', label: '调整幅度不足', aliases: ['调整幅度不足'], source: 'manual', tier: 'review', tone: 'amber' },
    { id: 'skip:time_short', facet: 'skip', label: '调整时间不足', aliases: ['调整时间不足'], source: 'manual', tier: 'review', tone: 'amber' },
    { id: 'skip:chop', facet: 'skip', label: '震荡未结束', aliases: ['震荡没走完', '震荡未结束', '波动太大', '二次回调'], source: 'manual', tier: 'review', tone: 'slate' },
    { id: 'skip:downtrend', facet: 'skip', label: '逆势/下跌未结束', aliases: ['逆势/下跌未结束', '下跌未结束'], source: 'manual', tier: 'review', tone: 'rose' },
    { id: 'skip:bad_rr', facet: 'skip', label: '止损/盈亏比差', aliases: ['盈亏比差', '止损不好设', '止损或盈亏比不合适', '相对高位', '距MA60/120太远'], source: 'manual', tier: 'review', tone: 'rose' },
    { id: 'skip:missed', facet: 'skip', label: '错过最佳买点', aliases: ['错过最佳买点', '此前已有更好买点'], source: 'manual', tier: 'review', tone: 'slate' },
    { id: 'skip:unclear', facet: 'skip', label: '看不懂', aliases: ['看不懂'], source: 'manual', tier: 'review', tone: 'slate' },
  ];

  const ENTRIES = Object.freeze(Object.fromEntries(RAW_ENTRIES.map(spec => [spec.id, defEntry(spec)])));

  // 别名查找表（小写精确匹配）
  const ALIAS_TO_ID = new Map();
  for (const entry of Object.values(ENTRIES)) {
    ALIAS_TO_ID.set(entry.id.toLowerCase(), entry.id);
    ALIAS_TO_ID.set(entry.label.toLowerCase(), entry.id);
    for (const al of entry.aliases) {
      const k = cleanStr(al, 80).toLowerCase();
      if (k && !ALIAS_TO_ID.has(k)) ALIAS_TO_ID.set(k, entry.id);
    }
  }

  // 用户通过标签工作台「未归类一键归并」保存的别名映射（不改写历史原始存档）
  const CUSTOM_MAP_KEY = 'chanlun.tags.customAliasMap.v1';
  let _customAliasMap = null;

  function loadCustomAliasMap() {
    if (_customAliasMap) return _customAliasMap;
    _customAliasMap = {};
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(CUSTOM_MAP_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string' && ENTRIES[v]) _customAliasMap[k] = v;
            }
          }
        }
      }
    } catch {}
    return _customAliasMap;
  }

  function saveCustomAliasMap() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(CUSTOM_MAP_KEY, JSON.stringify(_customAliasMap || {}));
      }
    } catch {}
  }

  function getCustomAliasMap() {
    return { ...loadCustomAliasMap() };
  }

  function setCustomAlias(rawLabelOrCustomId, targetCanonicalId) {
    if (!targetCanonicalId || !ENTRIES[targetCanonicalId]) return false;
    const key = cleanStr(rawLabelOrCustomId, 80).toLowerCase();
    if (!key) return false;
    const map = loadCustomAliasMap();
    map[key] = targetCanonicalId;
    saveCustomAliasMap();
    return true;
  }

  function removeCustomAlias(rawLabelOrCustomId) {
    const key = cleanStr(rawLabelOrCustomId, 80).toLowerCase();
    const map = loadCustomAliasMap();
    if (!map[key]) return false;
    delete map[key];
    saveCustomAliasMap();
    return true;
  }

  function isCausalFacet(facet) {
    return CAUSAL_FACETS.has(facet);
  }

  function getEntry(id) {
    return (id && ENTRIES[id]) ? ENTRIES[id] : null;
  }

  function listByFacet(facet) {
    return Object.values(ENTRIES).filter(e => e.facet === facet);
  }

  function listByTier(tier) {
    return Object.values(ENTRIES).filter(e => e.tier === tier);
  }

  // ---- 9 类行情拆分 ----
  function splitRegime9(label) {
    const raw = cleanStr(label, 32);
    if (!raw) return null;
    const canonical = REGIME9_ALIASES[raw] || raw;
    const hit = REGIME9_BY_LABEL[canonical];
    if (!hit) return null;
    return {
      transition: hit.transition,
      rgPre: hit.rgPre,
      rgPost: hit.rgPost,
      preId: `rg.pre:${hit.rgPre}`,
      postId: `rg.post:${hit.rgPost}`,
    };
  }

  // ---- MA 级别解析（支持 MA20 / MA60 / MA120 / 20/60 / MA20/60 / 20/60/120） ----
  function parseMaLevelToken(rawLv) {
    const s = cleanStr(rawLv, 24).toUpperCase().replace(/\s+/g, '');
    if (!s) return null;
    if (MA_SINGLE_SET.has(s)) return { kind: 'single', levels: [s], combined: s };
    if (s === '20' || s === '60' || s === '120') return { kind: 'single', levels: [`MA${s}`], combined: `MA${s}` };
    if (s.includes('/')) {
      const nums = s.split('/').map(p => p.replace(/^MA/, '')).filter(Boolean);
      const validNums = ['20', '60', '120'];
      if (nums.length >= 2 && nums.every(n => validNums.includes(n))) {
        const dedup = [...new Set(nums)];
        const combined = dedup.join('/');
        return {
          kind: 'multi',
          levels: dedup.map(n => `MA${n}`),
          combined: MA_MULTI_SET.has(combined) ? combined : dedup.join('/'),
        };
      }
    }
    return null;
  }

  function buildRef(entry, attrs, raw) {
    const cleanAttrs = attrs && typeof attrs === 'object' ? { ...attrs } : {};
    let decomp = entry.decomp ? { ...entry.decomp } : undefined;
    if (decomp && cleanAttrs.maLevel) decomp.maLevel = cleanAttrs.maLevel;
    const ref = {
      id: entry.id,
      facet: entry.facet,
      attrs: cleanAttrs,
      label: entry.label,
      tier: entry.tier,
      source: entry.source,
    };
    if (decomp) ref.decomp = decomp;
    if (raw != null && raw !== '') ref.raw = String(raw);
    return ref;
  }

  function buildCustomRef(label, ctx, existingId) {
    const clean = cleanStr(label, 64);
    const id = existingId && String(existingId).startsWith('custom:') ? String(existingId) : `custom:${fnv1aHex(clean)}`;
    const phase = ctx?.phase === 'exit' ? 'exit' : (ctx?.phase === 'entry' ? 'entry' : null);
    return {
      id,
      facet: 'custom',
      attrs: phase ? { phase } : {},
      label: clean,
      tier: phase === 'exit' ? 'review' : 'setup',
      source: 'manual',
      raw: clean,
    };
  }

  function refKey(ref) {
    if (!ref || !ref.id) return '';
    const lv = ref.attrs?.maLevel || '';
    const tr = ref.attrs?.transition || '';
    const sub = ref.attrs?.value || '';
    return [ref.id, lv, tr, sub].filter(Boolean).join('@');
  }

  function lookupCustomAlias(key, ctx) {
    const low = cleanStr(key, 80).toLowerCase();
    if (!low) return null;
    if (ctx?.customMap && typeof ctx.customMap === 'object') {
      const target = ctx.customMap[low] || ctx.customMap[key];
      if (target && ENTRIES[target]) return ENTRIES[target];
    }
    const persisted = loadCustomAliasMap();
    const hit = persisted[low];
    return (hit && ENTRIES[hit]) ? ENTRIES[hit] : null;
  }

  function resolveSingleEntryWithMa(entry, lvParsed, raw) {
    if (!lvParsed) return [buildRef(entry, {}, raw)];
    const isMultiEntry = Array.isArray(entry.maLevels) && entry.maLevels.some(x => MA_MULTI_SET.has(x));
    if (isMultiEntry) {
      const lv = lvParsed.kind === 'multi' ? lvParsed.combined : lvParsed.levels[0];
      return [buildRef(entry, { maLevel: lv }, raw)];
    }
    if (lvParsed.kind === 'multi') {
      // 如 均线回踩(MA20/60) → 拆分为 [loc:ma_pullback(MA20), loc:ma_pullback(MA60)]
      return lvParsed.levels.map(lv => buildRef(entry, { maLevel: lv }, raw));
    }
    return [buildRef(entry, { maLevel: lvParsed.levels[0] }, raw)];
  }

  // ---- 核心归一化：normalizeTag(raw, ctx) -> TagRef[]（支持 MA20/60 拆多条、custom:<hash>、幂等） ----
  function normalizeTag(raw, ctx = {}) {
    if (raw == null) return [];

    // 1. 已是 TagRef 对象 → 幂等归一化（若已被用户归并到规范 ID 则自动升级）
    if (typeof raw === 'object') {
      const id = cleanStr(raw.id, 80);
      if (!id) {
        if (raw.label) return normalizeTag(raw.label, ctx);
        return [];
      }
      if (ENTRIES[id]) {
        const entry = ENTRIES[id];
        const attrs = raw.attrs && typeof raw.attrs === 'object' ? { ...raw.attrs } : {};
        if (attrs.maLevel) {
          const parsedLv = parseMaLevelToken(attrs.maLevel);
          if (parsedLv) return resolveSingleEntryWithMa(entry, parsedLv, raw.raw ?? raw.label);
        }
        return [buildRef(entry, attrs, raw.raw)];
      }
      if (id.startsWith('custom:')) {
        const mapped = lookupCustomAlias(id, ctx) || (raw.label ? lookupCustomAlias(raw.label, ctx) : null);
        if (mapped) return [buildRef(mapped, {}, raw.raw || raw.label)];
        const lbl = cleanStr(raw.label || raw.raw || id.slice(7), 64);
        // 若 label 本身现在能匹配规范别名也自动升级
        const directId = ALIAS_TO_ID.get(lbl.toLowerCase());
        if (directId && ENTRIES[directId]) return [buildRef(ENTRIES[directId], {}, raw.raw || lbl)];
        return [buildCustomRef(lbl, { phase: raw.attrs?.phase || ctx?.phase }, id)];
      }
      if (id.startsWith('play:')) {
        return [{
          id, facet: 'play', attrs: { ...(raw.attrs || {}) },
          label: cleanStr(raw.label || id.slice(5), 48),
          tier: 'setup', source: 'manual',
          ...(raw.raw ? { raw: String(raw.raw) } : {}),
        }];
      }
      if (id.startsWith('rule:') || id.startsWith('cl:') || id.startsWith('taboo-')) {
        const normId = id.startsWith('rule:') ? id : `rule:${id}`;
        return [{
          id: normId, facet: 'rule', attrs: { ...(raw.attrs || {}) },
          label: cleanStr(raw.label || id, 48),
          tier: 'auto', source: 'auto',
          ...(raw.raw ? { raw: String(raw.raw) } : {}),
        }];
      }
      // 兜底按 label / id 当字符串解析
      return normalizeTag(raw.label || id, ctx);
    }

    const s = cleanStr(raw, 80);
    if (!s) return [];

    // 2. 用户自定义归并映射优先（不改写历史记录，读时归并）
    const mappedCustom = lookupCustomAlias(s, ctx);
    if (mappedCustom) return [buildRef(mappedCustom, {}, s)];

    // 3. 遗留 TagCore 内置平仓 ID 前缀（如 "exit:提前止盈"、"exit:利润回吐"）
    if (s.startsWith('exit:') && !ENTRIES[s]) {
      const inner = s.slice(5).trim();
      if (inner) return normalizeTag(inner, { ...ctx, phase: 'exit' });
    }

    // 4. 9 类行情标签 → 拆分为 [rg.pre:<pre>, rg.post:<post>]
    const r9 = splitRegime9(s);
    if (r9) {
      return [
        buildRef(ENTRIES[r9.preId], { userConfirmed: true, transition: r9.transition }, s),
        buildRef(ENTRIES[r9.postId], { transition: r9.transition, rgPre: r9.rgPre, rgPost: r9.rgPost }, s),
      ];
    }

    // 5. 精确匹配规范 ID 或别名（先于括号拆分，保证「卖飞(平后大走)」「A 类 · 事件」等完整命中）
    const directId = ALIAS_TO_ID.get(s.toLowerCase());
    if (directId && ENTRIES[directId]) {
      return [buildRef(ENTRIES[directId], {}, s)];
    }

    // 6. 动态规则 / 策略卡 ID 前缀
    if (s.startsWith('cl:') || s.startsWith('taboo-')) {
      return [{ id: `rule:${s}`, facet: 'rule', attrs: { ruleId: s }, label: s, tier: 'auto', source: 'auto', raw: s }];
    }
    if (s.startsWith('play:')) {
      return [{ id: s, facet: 'play', attrs: { patternId: s.slice(5) }, label: s.slice(5), tier: 'setup', source: 'manual', raw: s }];
    }
    if (s.startsWith('custom:')) {
      const mappedById = lookupCustomAlias(s, ctx);
      if (mappedById) return [buildRef(mappedById, {}, s)];
      return [buildCustomRef(s.slice(7) || s, ctx, s)];
    }

    // 7. 带括号的 MA 级别后缀（如 "均线突破(MA20)" / "均线回踩(MA20/60)" / "粘合后突破(20/60)"）
    const parenMatch = s.match(/^(.+?)\(([^()]+)\)$/);
    if (parenMatch) {
      const base = cleanStr(parenMatch[1], 48);
      const lvRaw = cleanStr(parenMatch[2], 24);
      const lvParsed = parseMaLevelToken(lvRaw);
      if (lvParsed) {
        const baseId = ALIAS_TO_ID.get(base.toLowerCase());
        const baseEntry = baseId ? ENTRIES[baseId] : lookupCustomAlias(base, ctx);
        if (baseEntry) {
          return resolveSingleEntryWithMa(baseEntry, lvParsed, s);
        }
      }
      // 非 MA 括号（如自定义标签 "二买(强)"）：保留整体归入 custom:<hash>，不误拆
    }

    // 8. 空白分隔的均线表达（如 "突破 MA20" / "突破MA60" / "回踩 MA120"）
    const spaceMa = s.match(/^(突破|站上|回踩|跌破)\s*(MA(?:20|60|120)(?:\/(?:MA)?(?:60|120))*)$/i);
    if (spaceMa) {
      const verb = spaceMa[1];
      const lvParsed = parseMaLevelToken(spaceMa[2]);
      const targetId = verb === '回踩' ? 'loc:ma_pullback' : 'loc:ma_break';
      if (lvParsed && ENTRIES[targetId]) {
        return resolveSingleEntryWithMa(ENTRIES[targetId], lvParsed, s);
      }
    }

    // 9. 复合市场环境串（如 qbank envKey "MA120向上 · 线上"）
    if (s.includes('·')) {
      const parts = s.split('·').map(p => cleanStr(p, 48)).filter(Boolean);
      if (parts.length >= 2 && parts.every(p => ALIAS_TO_ID.has(p.toLowerCase()))) {
        const out = [];
        for (const p of parts) {
          const eid = ALIAS_TO_ID.get(p.toLowerCase());
          if (eid && ENTRIES[eid]) out.push(buildRef(ENTRIES[eid], {}, s));
        }
        if (out.length) return out;
      }
    }

    // 10. 未识别 → 归入确定性 custom:<hash>
    return [buildCustomRef(s, ctx)];
  }

  function normalizeTags(list, ctx = {}) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const refs = normalizeTag(item, ctx);
      for (const r of refs) {
        const k = refKey(r);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        out.push(r);
      }
    }
    return out;
  }

  // ---- 展示名格式化（含 MA 级别等） ----
  function formatRef(ref) {
    if (!ref) return '';
    if (typeof ref === 'string') {
      const refs = normalizeTag(ref);
      return refs.length ? formatRef(refs[0]) : ref;
    }
    const entry = ENTRIES[ref.id];
    const base = entry ? entry.label : (ref.label || ref.id || '');
    const lv = ref.attrs?.maLevel;
    if (lv) return `${base}(${lv})`;
    return base;
  }

  // ---- 成对标签相似度（0..1） ----
  // 契约：完全一致=1.0；同 MA 位置+触发不同级别=0.55；decomp 共享 loc 或 trg=0.45；其余=0
  function tagPairSimilarity(refA, refB) {
    const a = typeof refA === 'string' ? normalizeTag(refA)[0] : refA;
    const b = typeof refB === 'string' ? normalizeTag(refB)[0] : refB;
    if (!a || !b || !a.id || !b.id) return 0;

    if (a.id === b.id) {
      const lvA = a.attrs?.maLevel || a.decomp?.maLevel || null;
      const lvB = b.attrs?.maLevel || b.decomp?.maLevel || null;
      if (lvA === lvB) return 1.0;
      const entry = ENTRIES[a.id];
      if (entry?.maLevels || lvA || lvB) return 0.55;
      return 1.0;
    }

    const dA = a.decomp || ENTRIES[a.id]?.decomp || null;
    const dB = b.decomp || ENTRIES[b.id]?.decomp || null;
    if (dA && dB) {
      if ((dA.loc && dB.loc && dA.loc === dB.loc) || (dA.trg && dB.trg && dA.trg === dB.trg)) {
        return 0.45;
      }
    }
    return 0;
  }

  // ---- 客观平仓 / 路径 / 加仓标签自动推导（供平仓卡自动生效与案例索引复用） ----
  function computeAutoExitRefs(trade, pathInfo = null) {
    if (!trade && !pathInfo) return [];
    const t = trade || {};
    const p = pathInfo || {};
    const numOrNull = (...vals) => {
      for (const v of vals) {
        if (v !== '' && v != null && Number.isFinite(Number(v))) return Number(v);
      }
      return null;
    };

    const rFinal = numOrNull(p.finalR, t.rFinal, t.r_final);
    const maxR = numOrNull(p.mfeR, t.maxR, t.max_r);
    const minR = numOrNull(t.minR, t.min_r);
    const maeR = numOrNull(p.maeR, minR != null ? Math.max(0, -minR) : null);
    let givebackR = numOrNull(t.givebackR);
    if (givebackR == null && maxR != null && rFinal != null) {
      givebackR = maxR > 0 ? Math.max(0, +(maxR - rFinal).toFixed(2)) : 0;
    }
    let givebackPct = numOrNull(t.givebackPct, p.giveback != null ? p.giveback * 100 : null);
    if (givebackPct == null && maxR != null && maxR > 0 && givebackR != null) {
      givebackPct = Math.min(999, Math.max(0, +(givebackR / maxR * 100).toFixed(1)));
    }
    const postFavR = numOrNull(p.postFavR, t.postFavR);
    const postAdvR = numOrNull(p.postAdvR, t.postAdvR);

    const ids = [];
    const addId = (id, attrs = {}) => {
      if (ENTRIES[id] && !ids.some(x => x.id === id)) ids.push(buildRef(ENTRIES[id], { autoDerived: true, ...attrs }));
    };

    // 1) 客观价格路径 path:*
    if (maxR != null && maxR >= 1.0 && rFinal != null && rFinal <= 0) {
      addId('path:win_to_loss');
    } else if (rFinal != null && rFinal > 0 && ((givebackR != null && givebackR >= 1.0) || (maxR != null && maxR >= 1.5 && givebackPct != null && givebackPct >= 30))) {
      addId('path:giveback', givebackPct != null ? { givebackPct: +givebackPct.toFixed(1) } : {});
      if (givebackPct != null && givebackPct >= 60) {
        addId('path:giveback_heavy', { givebackPct: +givebackPct.toFixed(1) });
      }
    } else if (rFinal != null && rFinal >= 2.0 && (givebackPct == null || givebackPct < 30)) {
      addId('path:trend');
    }

    if (rFinal != null && rFinal < 0 && postFavR != null && postFavR >= 2.0) {
      addId('path:stop_reversal');
    }
    if (maeR != null && maeR >= 1.5 && rFinal != null && rFinal >= -0.3 && rFinal < 1.0) {
      addId('path:held_dd');
    }
    if (rFinal != null && rFinal <= -0.7 && (maxR == null || maxR < 0.5)) {
      addId('path:direct_stop');
    }
    if (rFinal != null && Math.abs(rFinal) < 0.3 && maxR != null && maxR < 0.8 && (maeR == null || maeR < 0.8)) {
      addId('path:flat');
    }
    if (rFinal != null && rFinal > 0 && postFavR != null && postFavR >= 2.0) {
      addId('path:sold_early');
    }
    if (rFinal != null && rFinal > 0 && postAdvR != null && postAdvR >= 2.0) {
      addId('path:top_exit');
    }

    // 2) 机械离场 exit:*
    const reason = String(t.exitReason || t.exit_reason || t.reason || '');
    const isLong = t.dir === -1 || t.side === '空' ? false : true;
    const avg = numOrNull(t.entryAvg, t.avg, t.entry);
    const stop = numOrNull(t.finalStop, t.stop);

    if (reason.includes('止损') || reason.includes('爆仓') || reason.includes('强平')) {
      if (avg != null && avg > 0 && stop != null && stop > 0) {
        const eps = Math.max(1e-9, Math.abs(avg) * 1e-4);
        const isProt = isLong ? stop >= avg - eps : stop <= avg + eps;
        if (isProt && (rFinal == null || Math.abs(rFinal) <= 0.25)) {
          addId('exit:be_hit');
        } else if (isProt && rFinal != null && rFinal > 0.25) {
          addId('exit:trail_lock');
        } else {
          addId('exit:stop_hit');
        }
      } else if (reason.includes('保本')) {
        addId('exit:be_hit');
      } else if (reason.includes('移动止损')) {
        addId('exit:trail_lock');
      } else {
        addId('exit:stop_hit');
      }
    } else if (reason.includes('止盈')) {
      addId('exit:target_hit');
    } else if (reason.includes('时间止损') || reason.includes('练习结束结算')) {
      addId('exit:time_stop');
    } else if (reason.includes('风控') || reason.includes('日亏')) {
      addId('exit:risk_limit');
    } else if (reason.includes('结构破位')) {
      addId('exit:structure_break');
    }

    // 3) 仓位管理 pm:*（加仓成败）
    const adds = Number(t.adds) || 0;
    const addPnl = numOrNull(t.addPnl, t.add_pnl);
    if (adds > 0 && addPnl != null) {
      if (addPnl > 0.01) addId('pm:add_good');
      else if (addPnl < -0.01) addId('pm:add_bad');
    }

    return ids;
  }

  // ---- 从任意历史记录（case / trade / session / annotation / struct）统一提取规范 TagRef[] ----
  function extractRecordRefs(record, ctx = {}) {
    if (!record || typeof record !== 'object') return [];
    const bag = [];
    const pushList = (arr, phase) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        const refs = normalizeTag(item, { ...ctx, phase });
        for (const r of refs) bag.push(r);
      }
    };

    // 1) 已双写的规范 tagRefs
    if (Array.isArray(record.tagRefs)) pushList(record.tagRefs);

    // 2) Trade / Journal 嵌套 tags 对象
    if (record.tags && typeof record.tags === 'object' && !Array.isArray(record.tags)) {
      pushList(record.tags.market, 'entry');
      if (Array.isArray(record.tags.entry) && record.tags.entry.length) {
        pushList(record.tags.entry, 'entry');
      } else {
        pushList(record.tags.ma, 'entry');
        pushList(record.tags.kline, 'entry');
        pushList(record.tags.struct, 'entry');
        pushList(record.tags.mom, 'entry');
        pushList(record.tags.custom, 'entry');
      }
      pushList(record.tags.pattern, 'entry');
      pushList(record.tags.exit, 'exit');
    } else if (Array.isArray(record.tags)) {
      pushList(record.tags);
    }

    // 3) HoldingCase / PositionSummary / TraderReplay 扁平字段
    pushList(record.entryTags, 'entry');
    pushList(record.exitTags, 'exit');
    pushList(record.marketTags, 'entry');
    pushList(record.logicTags, 'entry');
    pushList(record.signals, 'entry');
    pushList(record.violated, 'exit');
    pushList(record.reasons, record.d === 'yes' ? 'entry' : 'exit');

    // 4) 关联 meta / progress.notes 字段
    const meta = record.meta && typeof record.meta === 'object' ? record.meta : null;
    if (meta) {
      pushList(meta.signals, 'entry');
      pushList(meta.logicTags, 'entry');
      pushList(meta.violated, 'exit');
      if (meta.quadrant) pushList([meta.quadrant], 'exit');
      if (meta.tag) pushList([meta.tag], 'exit');
    }

    // 5) 单值标量字段：regimeTag / quadrant / rating / tag / flagged
    if (record.regimeTag) pushList([record.regimeTag], 'exit');
    if (record.quadrant) pushList([record.quadrant], 'exit');
    if (record.rating) pushList([record.rating], 'exit');
    if (typeof record.tag === 'string' && record.tag && record.tag !== '历史练习' && record.tag !== '加密盲测') {
      pushList([record.tag], 'exit');
    }
    if (record.flagged || record.flag) {
      bag.push(buildRef(ENTRIES['value:mistake'], { fromFlag: true }));
    }

    // 6) 标注表单 assessment（13-annotation-form.js）
    if (record.assessment && typeof record.assessment === 'object') {
      const a = record.assessment;
      if (a.regime && a.regime !== '不确定') pushList([a.regime], 'entry');
      if (a.primaryReason && a.primaryReason !== '其他') pushList([a.primaryReason], record.d === 'yes' ? 'entry' : 'exit');
      if (a.depth === '不足') pushList(['调整幅度不足'], 'exit');
      if (a.duration === '不足') pushList(['调整时间不足'], 'exit');
      if (a.contraction === '明显收窄') pushList(['波动收敛'], 'entry');
      if (a.trigger === '力度不足') pushList(['力度不足'], 'exit');
    }

    // 7) 客观自动推导的 path / exit / pm（如果记录具备交易结果字段）
    const hasOutcomeFields = (
      record.rFinal != null || record.r_final != null ||
      record.maxR != null || record.max_r != null ||
      record.exitReason || record.exit_reason || record.reason
    );
    if (hasOutcomeFields && ctx.includeAutoExit !== false) {
      const autoExit = computeAutoExitRefs(record, ctx.pathInfo || null);
      for (const r of autoExit) bag.push(r);
    }

    return normalizeTags(bag, ctx);
  }

  function isObjectiveExitFacet(facet) {
    return facet === 'path' || facet === 'exit' || facet === 'pm' || facet === 'rule';
  }

  function isSubjectiveExecFacet(facet) {
    return facet === 'exec';
  }

  const api = {
    VERSION,
    FACETS,
    CAUSAL_FACETS,
    FACET_LABELS,
    TIER_META,
    MA_SINGLE_LEVELS,
    MA_MULTI_LEVELS,
    ALL_MA_LEVELS,
    REGIME9_LIST,
    ENTRIES,
    fnv1aHex,
    refKey,
    normalizeTag,
    normalizeTags,
    splitRegime9,
    getEntry,
    listByFacet,
    listByTier,
    tagPairSimilarity,
    formatRef,
    extractRecordRefs,
    isCausalFacet,
    computeAutoExitRefs,
    isObjectiveExitFacet,
    isSubjectiveExecFacet,
    getCustomAliasMap,
    setCustomAlias,
    removeCustomAlias,
  };

  root.TagRegistry = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
