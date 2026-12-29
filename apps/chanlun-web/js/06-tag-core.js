// js/06-tag-core.js — 统一双阶段标签目录（开仓前/平仓后）、去重聚合与历史统计纯计算模块。
// 零 DOM / 网络依赖，供浏览器端 06-tag-store.js / 28-tag-studio.js 与 Node 单测共同复用。
(function (root) {
  'use strict';

  const STORAGE_KEY = 'chanlun.tags.catalog.v1';
  const SCHEMA = 1;
  const MAX_LABEL_LEN = 20;
  const MAX_GROUP_LEN = 16;
  const MAX_DESC_LEN = 80;

  const MA_SINGLE_LEVELS = ['MA20', 'MA60', 'MA120'];
  const MA_MULTI_LEVELS = ['20/60', '60/120', '20/120', '20/60/120'];
  const ALL_MA_LEVELS = new Set([...MA_SINGLE_LEVELS, ...MA_MULTI_LEVELS]);

  const TONES = [
    { key: 'blue', label: '靛蓝', swatch: '#3b82f6' },
    { key: 'teal', label: '青绿', swatch: '#0d9f86' },
    { key: 'emerald', label: '翠绿', swatch: '#10b981' },
    { key: 'amber', label: '琥珀', swatch: '#f59e0b' },
    { key: 'rose', label: '玫红', swatch: '#ef4452' },
    { key: 'violet', label: '紫罗兰', swatch: '#8b5cf6' },
    { key: 'cyan', label: '天青', swatch: '#06b6d4' },
    { key: 'slate', label: '岩灰', swatch: '#64748b' },
  ];
  const TONE_KEYS = new Set(TONES.map(x => x.key));

  const GROUP_KEY_BY_LABEL = {
    '均线': 'ma',
    '裸K': 'kline',
    '结构': 'struct',
    '动能': 'mom',
  };
  const BUILTIN_ENTRY_TONE = {
    ma: 'blue',
    kline: 'teal',
    struct: 'violet',
    mom: 'cyan',
  };

  // 与 06-quick-core.js 的 SIGNAL_CATALOG 严格一致，便于无 QuickCore 环境下单测独立运行
  const FALLBACK_SIGNAL_CATALOG = [
    {
      key: 'ma', label: '均线', items: [
        { id: '均线突破', short: '突破', maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20' },
        { id: '假突破收回', short: '假突破收回', maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20' },
        { id: '粘合后突破', short: '粘合后突破', maLevels: MA_MULTI_LEVELS, defaultLevel: '20/60' },
        { id: '双均线突破', short: '双均线突破', maLevels: MA_MULTI_LEVELS, defaultLevel: '20/60' },
        { id: '均线回踩', short: '均线回踩', maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20' },
      ],
    },
    {
      key: 'kline', label: '裸K', items: [
        { id: 'Pinbar', short: 'Pinbar' },
        { id: '吞没', short: '吞没' },
        { id: '大阳线', short: '大阳线' },
        { id: '大阴线', short: '大阴线' },
      ],
    },
    {
      key: 'struct', label: '结构', items: [
        { id: '蓄势', short: '蓄势' },
        { id: '收敛突破', short: '收敛突破' },
        { id: '区间反转', short: '区间反转' },
        { id: '趋势线/前高突破', short: '趋势线/前高突破' },
      ],
    },
    {
      key: 'mom', label: '动能', items: [
        { id: '背离', short: '背离' },
        { id: '放量启动', short: '放量启动' },
      ],
    },
  ];

  const BUILTIN_EXIT_DEFS = [
    { id: 'exit:严格执行', label: '严格执行', group: '主观执行', tone: 'teal', desc: '完全按开仓计划止盈或止损' },
    { id: 'exit:提前止盈', label: '提前止盈', group: '主观执行', tone: 'amber', desc: '未到目标位主动止盈离场' },
    { id: 'exit:提前止损', label: '提前止损', group: '主观执行', tone: 'rose', desc: '未触及计划止损提前砍仓' },
    { id: 'exit:拿不住', label: '拿不住', group: '主观执行', tone: 'amber', desc: '持仓中途心态波动过早离场' },
    { id: 'exit:扛单', label: '扛单', group: '主观执行', tone: 'rose', desc: '未按纪律止损、逆势硬扛' },
    { id: 'exit:情绪追单', label: '情绪追单', group: '主观执行', tone: 'rose', desc: 'FOMO 追高杀跌或未等信号成熟抢跑' },
    { id: 'exit:报复反手', label: '报复反手', group: '主观执行', tone: 'rose', desc: '亏损或回吐后情绪化立刻反手' },
    { id: 'exit:逻辑证伪离场', label: '逻辑证伪离场', group: '主观执行', tone: 'cyan', desc: '开仓逻辑被盘面证伪后主动离场' },
    { id: 'exit:买点完美', label: '买点完美', group: '主观执行', tone: 'teal', desc: '入场位置与时机把握极佳' },

    // 以下客观路径/机械离场/加仓项已由 TagRegistry.computeAutoExitRefs 自动生效，保留目录定义以兼容旧存档与统计
    { id: 'exit:推保本被打', label: '推保本被打', group: '自动客观', tone: 'cyan', desc: '止损推至保本后被回撤扫出（自动推导）', autoObjective: true },
    { id: 'exit:移损锁利', label: '移损锁利', group: '自动客观', tone: 'emerald', desc: '顺势移动止损锁定部分利润（自动推导）', autoObjective: true },
    { id: 'exit:利润回吐', label: '利润回吐', group: '自动客观', tone: 'amber', desc: '浮盈明显回落后才平仓（自动推导）', autoObjective: true },
    { id: 'exit:大幅回吐', label: '大幅回吐', group: '自动客观', tone: 'rose', desc: '大额浮盈坐过山车大幅回吐（自动推导）', autoObjective: true },
    { id: 'exit:浮盈转亏', label: '浮盈转亏', group: '自动客观', tone: 'rose', desc: '曾有明显浮盈最终亏损离场（自动推导）', autoObjective: true },
    { id: 'exit:加仓成功', label: '加仓成功', group: '自动客观', tone: 'emerald', desc: '浮盈加仓放大了最终收益（自动推导）', autoObjective: true },
    { id: 'exit:加仓拖累', label: '加仓拖累', group: '自动客观', tone: 'amber', desc: '加仓拉高成本或放大回撤（自动推导）', autoObjective: true },

    // 以下样本价值项统一收归 value:*（保留兼容旧存档与统计）
    { id: 'exit:典型好机会', label: '典型好机会', group: '样本价值', tone: 'blue', desc: '符合系统的标准高质量机会（已归并至 ★ 核心样本）', valueTag: true },
    { id: 'exit:值得复盘', label: '值得复盘', group: '样本价值', tone: 'violet', desc: '走势或持仓处理值得深入复盘', valueTag: true },
    { id: 'exit:经典错题', label: '经典错题', group: '样本价值', tone: 'rose', desc: '典型误判或违纪，需重点警惕（已归并至 ⚑ 错题样本）', valueTag: true },
    { id: 'exit:噪音单', label: '噪音单', group: '样本价值', tone: 'slate', desc: '形态模棱两可的边缘交易（已归并至 ✕ 噪音单）', valueTag: true },
  ];

  // 200 根 K 线局后评价标签（phase: 'drill'），支持在「🏷 标签管理」中自由增删改与恢复默认
  const BUILTIN_DRILL_DEFS = [
    // 行情结构与机会形态（10 项）
    { id: 'drill:key_level_cluster', label: '围绕关键位连续给机会', group: '行情结构', tone: 'blue',    drillKind: 'struct', desc: '前高/前低/均线/箱体边沿多次测试并连续触发买卖点，最适合逐根二刷打磨最优介入方案' },
    { id: 'drill:smooth_trend',      label: '顺滑单边',           group: '行情结构', tone: 'emerald', drillKind: 'struct', desc: '结构干净、均线发散、回踩给标准顺势机会' },
    { id: 'drill:step_pullback',     label: '阶梯回踩滚仓',       group: '行情结构', tone: 'teal',    drillKind: 'struct', desc: '趋势中给出多次教科书式回踩买点与加仓窗口' },
    { id: 'drill:squeeze_break',     label: '收敛蓄势爆发',       group: '行情结构', tone: 'blue',    drillKind: 'struct', desc: '窄幅箱体或均线粘合末端放量启动' },
    { id: 'drill:double_retest',     label: '二次测试确认',       group: '行情结构', tone: 'cyan',    drillKind: 'struct', desc: '双底/双顶或突破后回踩不破完成二次确认，考验耐心等待' },
    { id: 'drill:fakeout_sweep',     label: '假突破洗盘',         group: '行情结构', tone: 'violet',  drillKind: 'struct', desc: '上下插针扫流动性后走真方向，考验防陷阱能力' },
    { id: 'drill:key_level',         label: '关键位博弈',         group: '行情结构', tone: 'cyan',    drillKind: 'struct', desc: '前高/前低/箱体边界或大级别均线反复测试拉扯' },
    { id: 'drill:spike_vrev',        label: '急拉急砸插针',       group: '行情结构', tone: 'amber',   drillKind: 'struct', desc: '脉冲极端波动、画门或 V 反，考验风控止损' },
    { id: 'drill:whipsaw_chop',      label: '宽幅拉锯绞肉',       group: '行情结构', tone: 'rose',    drillKind: 'struct', desc: '无序来回打脸，考验识别边界与空仓忍手' },
    { id: 'drill:weekend_grind',     label: '周末磨盘弱流',       group: '行情结构', tone: 'slate',   drillKind: 'struct', desc: '低波动横盘或周末低流动性磨损行情' },
    // 核心训练焦点（9 项）
    { id: 'drill:focus_select',      label: '连续机会择优',       group: '训练焦点', tone: 'blue',    drillKind: 'focus',  desc: '围绕关键位连续出现多个信号时筛选最优买点，避免高频试错磨损' },
    { id: 'drill:focus_entry',       label: '入场信号识别',       group: '训练焦点', tone: 'blue',    drillKind: 'focus',  desc: '重点训练买点信号辨识与右侧确认触发', aliases: ['练入场识别'] },
    { id: 'drill:focus_fakeout',     label: '防假突破陷阱',       group: '训练焦点', tone: 'violet',  drillKind: 'focus',  desc: '重点训练识破扫流动性假突破与等待收盘确认', aliases: ['练防假突破'] },
    { id: 'drill:focus_mtf',         label: '大周期共振过滤',     group: '训练焦点', tone: 'cyan',    drillKind: 'focus',  desc: '结合 4H/1H/1D 大周期定方向，过滤逆势杂波信号' },
    { id: 'drill:focus_stop',        label: '止损定位与试错',     group: '训练焦点', tone: 'amber',   drillKind: 'focus',  desc: '避开插针噪音区合理设止损，用可控小损博高盈亏比' },
    { id: 'drill:focus_hold',        label: '拿住利润抗洗盘',     group: '训练焦点', tone: 'emerald', drillKind: 'focus',  desc: '重点训练趋势持仓定力、不被中途大阴线洗出', aliases: ['练持仓拿住'] },
    { id: 'drill:focus_pyramid',     label: '浮盈加仓滚仓',       group: '训练焦点', tone: 'teal',    drillKind: 'focus',  desc: '重点训练顺势回踩滚仓与推保本成本保护', aliases: ['练浮盈加仓'] },
    { id: 'drill:focus_exit',        label: '见顶止盈防回吐',     group: '训练焦点', tone: 'amber',   drillKind: 'focus',  desc: '重点训练前高阻力分批止盈与趋势转弱兑现，杜绝贪心浮盈转亏', aliases: ['练逃顶止盈'] },
    { id: 'drill:focus_sit',         label: '空仓忍手控回撤',     group: '训练焦点', tone: 'slate',   drillKind: 'focus',  desc: '重点训练垃圾/绞肉行情中克制开仓冲动', aliases: ['练空仓忍手'] },
  ];

  // 决策题库精细场景标签（phase: 'scene'），支持在「🏷 标签管理」中自由增删改与恢复默认
  const BUILTIN_SCENE_DEFS = [
    // 标准买点（3 项）
    { id: 'scene:std_smooth',   icon: '🎯', label: '标准顺滑兑现', group: '标准买点',   tone: 'emerald', desc: '标准结构 + 标准买点 + 走势干净利落完全符合预期' },
    { id: 'scene:std_washout',  icon: '🌊', label: '标准洗盘兑现', group: '标准买点',   tone: 'cyan',    desc: '标准结构 + 标准买点 + 最终按预期走，但中途出现极端大阴线/极强回踩洗盘' },
    { id: 'scene:std_failed',   icon: '🛡', label: '标准买点失效', group: '标准买点',   tone: 'blue',    desc: '标准结构 + 标准买点 + 假突破或未按预期走，严格按规则止损' },
    // 非标入场（2 项）
    { id: 'scene:nonstd_lucky', icon: '☠️', label: '非标侥幸盈利', group: '非标入场',   tone: 'amber',   desc: '不标准结构或非标买点，但入场且赚钱了（警惕坏习惯）' },
    { id: 'scene:nonstd_loss',  icon: '❌', label: '非标违规亏损', group: '非标入场',   tone: 'rose',    desc: '不标准结构、追高、逆势或抢跑入场导致亏损' },
    // 执行与漏单（2 项）
    { id: 'scene:exec_flaw',    icon: '✂️', label: '买对执行失误', group: '执行与漏单', tone: 'violet',  desc: '买点本身合格，但被洗出早平、卖飞、乱加仓或扛单' },
    { id: 'scene:missed_std',   icon: '💎', label: '漏掉标准买点', group: '执行与漏单', tone: 'teal',    desc: '标准结构 + 标准买点，但当时犹豫或未及时发现导致踏空' },
  ];

  const _ms = () => root.MarketShared || (typeof MarketShared !== 'undefined' ? MarketShared : null) || (typeof require === 'function' ? require('./00-market-shared.js') : null);
  const _reg = () => root.TagRegistry || (typeof TagRegistry !== 'undefined' ? TagRegistry : null) || (typeof require === 'function' ? (() => { try { return require('./06-tag-registry.js'); } catch { return null; } })() : null);
  const fnv1aHex = str => _ms().fnv1aHex(str);

  function resolveCanonicalMeta(phase, label, id) {
    const reg = _reg();
    if (!reg) {
      return { canonicalId: null, facet: phase === 'exit' ? 'exec' : (phase === 'drill' ? 'rg.post' : (phase === 'scene' ? 'scene' : 'loc')), tier: phase === 'entry' ? 'setup' : 'review', autoObjective: false };
    }
    const refs = reg.normalizeTag(label || id, { phase: (phase === 'drill' || phase === 'scene') ? undefined : phase });
    const first = refs[0] || null;
    const facet = first?.facet || (phase === 'exit' ? 'exec' : (phase === 'drill' ? 'rg.post' : (phase === 'scene' ? 'scene' : 'custom')));
    const tier = (phase === 'drill' || phase === 'scene') ? 'review' : (first?.tier || (phase === 'exit' ? 'review' : 'setup'));
    return {
      canonicalId: first?.id || null,
      facet,
      tier,
      autoObjective: phase === 'exit' && reg.isObjectiveExitFacet(facet),
    };
  }

  function groupKeyFor(group) {
    const g = String(group || '').trim();
    if (!g) return 'custom';
    if (GROUP_KEY_BY_LABEL[g]) return GROUP_KEY_BY_LABEL[g];
    if (g === '自定义') return 'custom';
    return 'grp-' + fnv1aHex(g).slice(0, 6);
  }

  function cleanStr(v, maxLen) {
    const s = String(v ?? '').trim().replace(/\s+/g, ' ');
    return maxLen > 0 ? s.slice(0, maxLen) : s;
  }

  function safeTone(tone, fallback = 'blue') {
    return TONE_KEYS.has(tone) ? tone : fallback;
  }

  function defaultEntryTags(signalCatalog) {
    const src = Array.isArray(signalCatalog) && signalCatalog.length
      ? signalCatalog
      : (root.QuickCore?.SIGNAL_CATALOG || FALLBACK_SIGNAL_CATALOG);
    const out = [];
    let order = 0;
    for (const cat of src) {
      const gLabel = cleanStr(cat.label || cat.key, MAX_GROUP_LEN) || '自定义';
      const tone = BUILTIN_ENTRY_TONE[cat.key] || 'blue';
      for (const it of (cat.items || [])) {
        const cm = resolveCanonicalMeta('entry', String(it.id), String(it.id));
        out.push({
          id: String(it.id),
          phase: 'entry',
          label: String(it.id),
          short: String(it.short || it.id),
          group: gLabel,
          tone,
          desc: '',
          builtin: true,
          signalId: String(it.id),
          maLevels: Array.isArray(it.maLevels) ? [...it.maLevels] : null,
          defaultLevel: it.defaultLevel || null,
          canonicalId: cm.canonicalId,
          facet: cm.facet,
          tier: cm.tier,
          aliases: [],
          order: order++,
        });
      }
    }
    return out;
  }

  function defaultExitTags() {
    return BUILTIN_EXIT_DEFS.map((d, i) => {
      const cm = resolveCanonicalMeta('exit', d.label, d.id);
      return {
        id: d.id,
        phase: 'exit',
        label: d.label,
        short: d.label,
        group: d.group,
        tone: safeTone(d.tone, 'amber'),
        desc: d.desc || '',
        builtin: true,
        signalId: null,
        maLevels: null,
        defaultLevel: null,
        canonicalId: cm.canonicalId,
        facet: cm.facet,
        tier: cm.tier,
        autoObjective: !!(d.autoObjective || cm.autoObjective),
        valueTag: !!d.valueTag,
        aliases: [],
        order: i,
      };
    });
  }

  function defaultDrillTags() {
    return BUILTIN_DRILL_DEFS.map((d, i) => {
      const cm = resolveCanonicalMeta('drill', d.label, d.id);
      return {
        id: d.id,
        phase: 'drill',
        label: d.label,
        short: d.label,
        group: d.group,
        tone: safeTone(d.tone, 'blue'),
        desc: d.desc || '',
        builtin: true,
        signalId: null,
        maLevels: null,
        defaultLevel: null,
        canonicalId: cm.canonicalId,
        facet: cm.facet,
        tier: 'review',
        autoObjective: false,
        valueTag: false,
        drillKind: d.drillKind || (d.group === '训练焦点' ? 'focus' : 'struct'),
        aliases: [],
        order: i,
      };
    });
  }

  function defaultSceneTags() {
    return BUILTIN_SCENE_DEFS.map((d, i) => {
      const cm = resolveCanonicalMeta('scene', d.label, d.id);
      return {
        id: d.id,
        phase: 'scene',
        icon: d.icon || '🏷',
        label: d.label,
        short: d.label,
        group: d.group,
        tone: safeTone(d.tone, 'blue'),
        desc: d.desc || '',
        builtin: true,
        signalId: null,
        maLevels: null,
        defaultLevel: null,
        canonicalId: cm.canonicalId,
        facet: 'scene',
        tier: 'review',
        autoObjective: false,
        valueTag: false,
        aliases: [],
        order: i,
      };
    });
  }

  function createDefaultCatalog(now = Date.now(), signalCatalog) {
    return {
      schema: SCHEMA,
      updatedAt: Number.isFinite(now) ? now : Date.now(),
      items: [...defaultEntryTags(signalCatalog), ...defaultExitTags(), ...defaultDrillTags(), ...defaultSceneTags()],
      removedBuiltins: [],
    };
  }

  function normalizeItem(raw, builtinMap, fallbackOrder) {
    if (!raw || typeof raw !== 'object') return null;
    const phase = raw.phase === 'exit' ? 'exit' : (raw.phase === 'drill' ? 'drill' : (raw.phase === 'scene' ? 'scene' : 'entry'));
    const label = cleanStr(raw.label, MAX_LABEL_LEN);
    if (!label) return null;
    const idPrefix = phase === 'exit' ? 'exit' : (phase === 'drill' ? 'dtag' : (phase === 'scene' ? 'stag' : 'tag'));
    const id = cleanStr(raw.id, 64) || `${idPrefix}-${fnv1aHex(phase + ':' + label)}`;
    const bi = builtinMap.get(id) || (raw.signalId ? builtinMap.get(String(raw.signalId)) : null);
    const defaultGrp = phase === 'drill' ? '行情结构' : (phase === 'scene' ? '标准买点' : '自定义');
    const group = cleanStr(raw.group, MAX_GROUP_LEN) || (bi ? bi.group : defaultGrp);
    const short = cleanStr(raw.short, MAX_LABEL_LEN) || label;
    const tone = safeTone(raw.tone, bi ? bi.tone : (phase === 'exit' ? 'amber' : 'blue'));
    const desc = cleanStr(raw.desc, MAX_DESC_LEN);
    const maLevels = Array.isArray(raw.maLevels) && raw.maLevels.length
      ? raw.maLevels.map(x => String(x)).filter(Boolean)
      : (bi?.maLevels ? [...bi.maLevels] : null);
    const defaultLevel = maLevels
      ? (maLevels.includes(raw.defaultLevel) ? raw.defaultLevel : (bi?.defaultLevel || maLevels[0]))
      : null;
    const cm = resolveCanonicalMeta(phase, bi?.label || label, id);
    const aliases = dedupeStrings(Array.isArray(raw.aliases) ? raw.aliases : []);
    return {
      id,
      phase,
      ...(phase === 'scene' ? { icon: cleanStr(raw.icon || bi?.icon || '🏷', 8) || '🏷' } : {}),
      label,
      short,
      group,
      tone,
      desc,
      builtin: !!(bi || raw.builtin),
      signalId: bi?.signalId || (raw.signalId ? String(raw.signalId) : null),
      maLevels,
      defaultLevel,
      canonicalId: raw.canonicalId || bi?.canonicalId || cm.canonicalId,
      facet: raw.facet || bi?.facet || cm.facet,
      tier: raw.tier || bi?.tier || cm.tier,
      autoObjective: !!(bi?.autoObjective || raw.autoObjective || cm.autoObjective),
      valueTag: !!(bi?.valueTag || raw.valueTag),
      ...(phase === 'drill' ? { drillKind: raw.drillKind || bi?.drillKind || (group === '训练焦点' ? 'focus' : 'struct') } : {}),
      aliases,
      order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : fallbackOrder,
      ...(Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? { createdAt: Number(raw.createdAt) } : {}),
      ...(Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? { updatedAt: Number(raw.updatedAt) } : {}),
    };
  }

  function normalizeCatalog(raw, signalCatalog) {
    const defaults = [...defaultEntryTags(signalCatalog), ...defaultExitTags(), ...defaultDrillTags(), ...defaultSceneTags()];
    const builtinMap = new Map(defaults.map(d => [d.id, d]));
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) {
      return createDefaultCatalog(0, signalCatalog);
    }
    const removedSet = new Set(
      (Array.isArray(raw.removedBuiltins) ? raw.removedBuiltins : []).map(x => String(x)).filter(Boolean),
    );
    const items = [];
    const seenIds = new Set();
    const seenPhaseLabels = new Set();
    for (let i = 0; i < raw.items.length; i++) {
      const it = normalizeItem(raw.items[i], builtinMap, i);
      if (!it || seenIds.has(it.id)) continue;
      const pk = `${it.phase}:${it.label.toLowerCase()}`;
      if (seenPhaseLabels.has(pk)) continue;
      seenIds.add(it.id);
      seenPhaseLabels.add(pk);
      removedSet.delete(it.id);
      items.push(it);
    }
    // 补齐未来版本新增的默认内置标签（仅补未在 items 且未在 removedBuiltins 中的）
    for (const def of defaults) {
      if (seenIds.has(def.id) || removedSet.has(def.id)) continue;
      const pk = `${def.phase}:${def.label.toLowerCase()}`;
      if (seenPhaseLabels.has(pk)) continue;
      seenIds.add(def.id);
      seenPhaseLabels.add(pk);
      items.push({ ...def, order: items.length });
    }
    const deletedIds = {};
    if (raw.deletedIds && typeof raw.deletedIds === 'object') {
      for (const [k, v] of Object.entries(raw.deletedIds)) {
        const ts = Number(v);
        if (k && Number.isFinite(ts) && ts > 0 && !seenIds.has(k)) deletedIds[k] = ts;
      }
    }
    return {
      schema: SCHEMA,
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
      items,
      removedBuiltins: [...removedSet],
      ...(Object.keys(deletedIds).length ? { deletedIds } : {}),
    };
  }

  function cloneCatalog(cat) {
    return {
      schema: SCHEMA,
      updatedAt: Number(cat?.updatedAt) || 0,
      items: (cat?.items || []).map(it => ({
        ...it,
        maLevels: it.maLevels ? [...it.maLevels] : null,
        aliases: Array.isArray(it.aliases) ? [...it.aliases] : [],
      })),
      removedBuiltins: [...(cat?.removedBuiltins || [])],
      ...(cat?.deletedIds && typeof cat.deletedIds === 'object' ? { deletedIds: { ...cat.deletedIds } } : {}),
    };
  }

  function findItem(catalog, phase, idOrLabel) {
    const target = String(idOrLabel || '').trim();
    if (!target) return null;
    const items = catalog?.items || [];
    const low = target.toLowerCase();
    const direct = items.find(it => (!phase || it.phase === phase) && (
      it.id === target ||
      it.signalId === target ||
      it.label.toLowerCase() === low ||
      (Array.isArray(it.aliases) && it.aliases.some(a => String(a).toLowerCase() === low))
    ));
    if (direct) return direct;
    // 读时通过 TagRegistry 别名回溯匹配目录项
    const reg = _reg();
    if (reg) {
      const refs = reg.normalizeTag(target, { phase: phase || undefined });
      const cid = refs[0]?.id;
      if (cid && !cid.startsWith('custom:')) {
        return items.find(it => (!phase || it.phase === phase) && it.canonicalId === cid) || null;
      }
    }
    return null;
  }

  function listGroups(catalog, phase) {
    const seen = new Set();
    const out = [];
    const seed = phase === 'exit'
      ? ['主观执行', '自动客观', '样本价值']
      : (phase === 'drill'
          ? ['行情结构', '训练焦点']
          : (phase === 'scene' ? ['标准买点', '非标入场', '执行与漏单'] : ['均线', '裸K', '结构', '动能']));
    for (const g of seed) { seen.add(g); out.push(g); }
    for (const it of (catalog?.items || [])) {
      if (it.phase !== phase) continue;
      const g = it.group || '自定义';
      if (!seen.has(g)) { seen.add(g); out.push(g); }
    }
    if (!seen.has('自定义')) out.push('自定义');
    return out;
  }

  function getDrillCatalog(catalog) {
    const drillItems = (catalog?.items || [])
      .filter(it => it.phase === 'drill')
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const struct = [];
    const focus = [];
    for (const it of drillItems) {
      const kind = it.drillKind || (it.group === '训练焦点' ? 'focus' : 'struct');
      const entry = {
        id: it.id,
        key: it.id.startsWith('drill:') ? it.id.slice(6) : it.id,
        label: it.label,
        group: it.group || (kind === 'focus' ? '训练焦点' : '行情结构'),
        tone: it.tone || 'blue',
        desc: it.desc || '',
        drillKind: kind,
        canonicalId: it.canonicalId || null,
        builtin: !!it.builtin,
      };
      if (kind === 'focus') focus.push(entry);
      else struct.push(entry);
    }
    return { struct, focus, all: [...struct, ...focus] };
  }

  function getSceneCatalog(catalog) {
    const sceneItems = (catalog?.items || [])
      .filter(it => it.phase === 'scene')
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const groupsMap = new Map();
    const all = [];
    for (const it of sceneItems) {
      const grp = it.group || '自定义';
      const entry = {
        id: it.id,
        icon: it.icon || '🏷',
        label: it.label,
        group: grp,
        tone: it.tone || 'blue',
        desc: it.desc || '',
        aliases: Array.isArray(it.aliases) ? [...it.aliases] : [],
        builtin: !!it.builtin,
      };
      if (!groupsMap.has(grp)) groupsMap.set(grp, []);
      groupsMap.get(grp).push(entry);
      all.push(entry);
    }
    return {
      groups: [...groupsMap.entries()].map(([label, items]) => ({ label, items })),
      all,
    };
  }

  function getEntryCatalogForQuickOrder(catalog) {
    const groups = new Map();
    const order = [];
    const entryItems = (catalog?.items || [])
      .filter(it => it.phase === 'entry')
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const it of entryItems) {
      const gLabel = it.group || '自定义';
      const gKey = groupKeyFor(gLabel);
      if (!groups.has(gKey)) {
        groups.set(gKey, { key: gKey, label: gLabel, items: [] });
        order.push(gKey);
      }
      groups.get(gKey).items.push({
        id: it.id,
        label: it.label,
        short: it.short || it.label,
        tone: it.tone || 'blue',
        desc: it.desc || '',
        signalId: it.signalId || null,
        maLevels: it.maLevels ? [...it.maLevels] : undefined,
        defaultLevel: it.defaultLevel || undefined,
        canonicalId: it.canonicalId || null,
        facet: it.facet || null,
        tier: it.tier || 'setup',
        builtin: !!it.builtin,
      });
    }
    // 保证四个经典分组按 均线 / 裸K / 结构 / 动能 排在前列，其余自定义分组跟在后面
    const preferred = ['ma', 'kline', 'struct', 'mom'];
    order.sort((a, b) => {
      const ia = preferred.indexOf(a);
      const ib = preferred.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return 0;
    });
    return order.map(k => groups.get(k));
  }

  function formatEntryLabel(itemOrLabel, level) {
    if (!itemOrLabel) return '';
    if (typeof itemOrLabel === 'object') {
      const base = itemOrLabel.label || itemOrLabel.id || '';
      if (itemOrLabel.maLevels && itemOrLabel.maLevels.length) {
        const lv = level && itemOrLabel.maLevels.includes(level) ? level : (itemOrLabel.defaultLevel || itemOrLabel.maLevels[0]);
        return `${base}(${lv})`;
      }
      return String(base);
    }
    const base = String(itemOrLabel);
    return level ? `${base}(${level})` : base;
  }

  // 解析存储的入场标签字符串（如 "均线突破(MA20)" → { raw, base, level, item }）。
  // 仅当括号内容属于合法 MA 级别时才拆分，避免误拆用户自带括号的自定义标签如 "二买(强)"。
  function parseEntryLabel(raw, catalog) {
    const s = cleanStr(raw, 48);
    if (!s) return { raw: '', base: '', level: null, item: null };
    const m = s.match(/^(.+?)\(([^()]+)\)$/);
    if (m) {
      const base = cleanStr(m[1], MAX_LABEL_LEN);
      const lv = cleanStr(m[2], 16);
      const item = catalog ? findItem(catalog, 'entry', base) : null;
      const isMaLv = ALL_MA_LEVELS.has(lv) || !!(item?.maLevels && item.maLevels.includes(lv));
      if (isMaLv) return { raw: s, base, level: lv, item };
    }
    const item = catalog ? findItem(catalog, 'entry', s) : null;
    return { raw: s, base: s, level: null, item };
  }

  function createTag(catalog, input, now = Date.now()) {
    const phase = input?.phase === 'exit' ? 'exit' : (input?.phase === 'drill' ? 'drill' : (input?.phase === 'scene' ? 'scene' : 'entry'));
    const label = cleanStr(input?.label, MAX_LABEL_LEN);
    if (!label) return { ok: false, error: '标签名称不能为空' };
    if (/[|]/.test(label)) return { ok: false, error: '标签名称不能包含 | 符号' };
    const next = cloneCatalog(catalog);
    const dup = next.items.find(it => it.phase === phase && it.label.toLowerCase() === label.toLowerCase());
    const phaseName = phase === 'entry' ? '开仓前' : (phase === 'drill' ? '200根行情' : (phase === 'scene' ? '决策场景' : '平仓后'));
    if (dup) return { ok: false, error: `「${label}」已存在于${phaseName}标签中` };
    const defaultGrp = phase === 'drill' ? '行情结构' : (phase === 'scene' ? '标准买点' : '自定义');
    const group = cleanStr(input?.group, MAX_GROUP_LEN) || defaultGrp;
    const tone = safeTone(input?.tone, phase === 'exit' ? 'amber' : (phase === 'scene' ? 'emerald' : 'blue'));
    const desc = cleanStr(input?.desc, MAX_DESC_LEN);
    const idPrefix = phase === 'exit' ? 'xtag' : (phase === 'drill' ? 'dtag' : (phase === 'scene' ? 'stag' : 'etag'));
    const id = cleanStr(input?.id, 64) || `${idPrefix}-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const maxOrder = next.items.reduce((m, it) => (it.phase === phase ? Math.max(m, it.order ?? 0) : m), -1);
    const cm = resolveCanonicalMeta(phase, label, id);
    const item = {
      id, phase, label, short: label, group, tone, desc,
      ...(phase === 'scene' ? { icon: cleanStr(input?.icon || '🏷', 8) || '🏷' } : {}),
      builtin: false, signalId: null, maLevels: null, defaultLevel: null,
      canonicalId: input?.canonicalId || cm.canonicalId,
      facet: input?.facet || cm.facet,
      tier: input?.tier || cm.tier,
      autoObjective: false,
      valueTag: false,
      ...(phase === 'drill' ? { drillKind: input?.drillKind || (group === '训练焦点' ? 'focus' : 'struct') } : {}),
      aliases: [],
      order: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
    };
    next.items.push(item);
    next.removedBuiltins = next.removedBuiltins.filter(x => x !== id);
    if (next.deletedIds && next.deletedIds[id]) delete next.deletedIds[id];
    next.updatedAt = now;
    return { ok: true, catalog: next, item };
  }

  function updateTag(catalog, id, patch, now = Date.now()) {
    const next = cloneCatalog(catalog);
    const idx = next.items.findIndex(it => it.id === id);
    if (idx < 0) return { ok: false, error: '未找到要编辑的标签' };
    const cur = next.items[idx];
    const phase = cur.phase; // 避免跨阶段改类型造成历史归因错乱
    const label = patch?.label !== undefined ? cleanStr(patch.label, MAX_LABEL_LEN) : cur.label;
    if (!label) return { ok: false, error: '标签名称不能为空' };
    if (/[|]/.test(label)) return { ok: false, error: '标签名称不能包含 | 符号' };
    const dup = next.items.find((it, i) => i !== idx && it.phase === phase && it.label.toLowerCase() === label.toLowerCase());
    if (dup) return { ok: false, error: `「${label}」已存在` };
    const defaultGrp = phase === 'drill' ? '行情结构' : (phase === 'scene' ? '标准买点' : '自定义');
    const group = patch?.group !== undefined ? (cleanStr(patch.group, MAX_GROUP_LEN) || defaultGrp) : cur.group;
    const tone = patch?.tone !== undefined ? safeTone(patch.tone, cur.tone) : cur.tone;
    const desc = patch?.desc !== undefined ? cleanStr(patch.desc, MAX_DESC_LEN) : cur.desc;
    const renamed = label !== cur.label;
    const oldLabel = cur.label;
    // 改名时记录旧名别名，使历史记录读时无损映射，无需破坏性重写历史
    const aliases = dedupeStrings([...(cur.aliases || []), ...(renamed ? [oldLabel] : [])]).filter(a => a !== label);
    const updated = {
      ...cur,
      label,
      short: renamed ? label : (cur.short || label),
      group,
      tone,
      desc,
      ...(phase === 'scene' && patch?.icon !== undefined ? { icon: cleanStr(patch.icon, 8) || cur.icon || '🏷' } : {}),
      ...(phase === 'drill' ? { drillKind: group === '训练焦点' ? 'focus' : 'struct' } : {}),
      aliases,
      updatedAt: now,
    };
    next.items[idx] = updated;
    next.updatedAt = now;
    return { ok: true, catalog: next, item: updated, renamed, oldLabel, newLabel: label };
  }

  function deleteTag(catalog, id, now = Date.now()) {
    const next = cloneCatalog(catalog);
    const idx = next.items.findIndex(it => it.id === id);
    if (idx < 0) return { ok: false, error: '未找到要删除的标签' };
    const [removed] = next.items.splice(idx, 1);
    if (removed.builtin && !next.removedBuiltins.includes(removed.id)) {
      next.removedBuiltins.push(removed.id);
    } else if (!removed.builtin) {
      next.deletedIds = { ...(next.deletedIds || {}), [removed.id]: now };
    }
    next.updatedAt = now;
    return { ok: true, catalog: next, removed };
  }

  function moveTag(catalog, id, dir, now = Date.now()) {
    const next = cloneCatalog(catalog);
    const target = next.items.find(it => it.id === id);
    if (!target) return { ok: false, catalog };
    const peers = next.items
      .filter(it => it.phase === target.phase && it.group === target.group)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const i = peers.findIndex(it => it.id === id);
    const j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= peers.length) return { ok: false, catalog };
    const aOrd = peers[i].order ?? i;
    const bOrd = peers[j].order ?? j;
    peers[i].order = bOrd === aOrd ? j : bOrd;
    peers[j].order = bOrd === aOrd ? i : aOrd;
    next.updatedAt = now;
    return { ok: true, catalog: next };
  }

  function restoreDefaultTags(catalog, now = Date.now(), signalCatalog) {
    const next = cloneCatalog(catalog);
    const defaults = [...defaultEntryTags(signalCatalog), ...defaultExitTags(), ...defaultDrillTags(), ...defaultSceneTags()];
    const existingIds = new Set(next.items.map(it => it.id));
    const existingLabels = new Set(next.items.map(it => `${it.phase}:${it.label.toLowerCase()}`));
    let restored = 0;
    for (const def of defaults) {
      if (existingIds.has(def.id)) continue;
      if (existingLabels.has(`${def.phase}:${def.label.toLowerCase()}`)) continue;
      next.items.push({ ...def, order: next.items.length });
      existingIds.add(def.id);
      existingLabels.add(`${def.phase}:${def.label.toLowerCase()}`);
      restored++;
    }
    next.removedBuiltins = [];
    if (restored > 0) next.updatedAt = now;
    return { catalog: next, restored };
  }

  function mergeImportedCatalog(localCatalog, importedRaw, now = Date.now(), signalCatalog) {
    const base = cloneCatalog(normalizeCatalog(localCatalog, signalCatalog));
    const incoming = normalizeCatalog(importedRaw, signalCatalog);
    const existingIds = new Set(base.items.map(it => it.id));
    const existingLabels = new Set(base.items.map(it => `${it.phase}:${it.label.toLowerCase()}`));
    const removedSet = new Set(base.removedBuiltins);
    let added = 0;
    for (const it of incoming.items) {
      if (it.builtin && removedSet.has(it.id)) continue;
      if (existingIds.has(it.id)) continue;
      const pk = `${it.phase}:${it.label.toLowerCase()}`;
      if (existingLabels.has(pk)) continue;
      base.items.push({ ...it, order: base.items.length });
      existingIds.add(it.id);
      existingLabels.add(pk);
      added++;
    }
    if (added > 0) base.updatedAt = now;
    return { catalog: base, added };
  }

  function dedupeStrings(arr) {
    const seen = new Set();
    const out = [];
    for (const x of (arr || [])) {
      const s = cleanStr(x, 48);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function mapEntryString(raw, oldLabel, newLabel, catalog) {
    const p = parseEntryLabel(raw, catalog);
    if (p.base !== oldLabel) return raw;
    if (newLabel == null) return null;
    return p.level ? `${newLabel}(${p.level})` : newLabel;
  }

  function rebuildEntryTagBuckets(entryLabels, prevTags, catalog) {
    const base = (prevTags && typeof prevTags === 'object') ? { ...prevTags } : {};
    const entry = dedupeStrings(entryLabels);
    const ma = [], kline = [], struct = [], mom = [], custom = [];
    for (const raw of entry) {
      const p = parseEntryLabel(raw, catalog);
      const gk = p.item ? groupKeyFor(p.item.group) : 'custom';
      if (gk === 'ma') ma.push(raw);
      else if (gk === 'kline') kline.push(raw);
      else if (gk === 'struct') struct.push(raw);
      else if (gk === 'mom') mom.push(raw);
      else custom.push(raw);
    }
    return {
      ...base,
      market: Array.isArray(base.market) ? [...base.market] : [],
      entry,
      ma,
      kline,
      struct,
      mom,
      custom,
      pattern: Array.isArray(base.pattern) ? [...base.pattern] : [],
      exit: Array.isArray(base.exit) ? dedupeStrings(base.exit) : [],
    };
  }

  function transformTagInRecord(rec, { phase, oldLabel, newLabel, catalog }) {
    if (!rec || typeof rec !== 'object' || !rec.tags || typeof rec.tags !== 'object') {
      return { rec, changed: false };
    }
    if (phase === 'entry') {
      const orig = Array.isArray(rec.tags.entry) ? rec.tags.entry : [];
      if (!orig.length) return { rec, changed: false };
      let changed = false;
      const mapped = [];
      for (const s of orig) {
        const next = mapEntryString(s, oldLabel, newLabel, catalog);
        if (next !== s) changed = true;
        if (next != null) mapped.push(next);
      }
      if (!changed) return { rec, changed: false };
      return {
        rec: { ...rec, tags: rebuildEntryTagBuckets(mapped, rec.tags, catalog) },
        changed: true,
      };
    }
    const origExit = Array.isArray(rec.tags.exit) ? rec.tags.exit : [];
    if (!origExit.length) return { rec, changed: false };
    let changed = false;
    const mapped = [];
    for (const s of origExit) {
      if (s === oldLabel) {
        changed = true;
        if (newLabel != null) mapped.push(newLabel);
      } else {
        mapped.push(s);
      }
    }
    if (!changed) return { rec, changed: false };
    return {
      rec: { ...rec, tags: { ...rec.tags, exit: dedupeStrings(mapped) } },
      changed: true,
    };
  }

  function renameTagInRecords(records, opts) {
    let changedCount = 0;
    const out = (records || []).map(r => {
      const res = transformTagInRecord(r, opts);
      if (res.changed) changedCount++;
      return res.rec;
    });
    return { records: out, changedCount };
  }

  function removeTagFromRecords(records, { phase, label, catalog }) {
    return renameTagInRecords(records, { phase, oldLabel: label, newLabel: null, catalog });
  }

  function renameTagInTemplates(templates, oldLabel, newLabel, catalog) {
    let changedCount = 0;
    const out = (templates || []).map(tpl => {
      if (!tpl || typeof tpl !== 'object') return tpl;
      const orig = Array.isArray(tpl.entry) ? tpl.entry : [];
      let changed = false;
      const mapped = [];
      for (const s of orig) {
        const next = mapEntryString(s, oldLabel, newLabel, catalog);
        if (next !== s) changed = true;
        if (next != null) mapped.push(next);
      }
      if (!changed) return tpl;
      changedCount++;
      return { ...tpl, entry: dedupeStrings(mapped) };
    });
    return { templates: out, changedCount };
  }

  // ---- 去重键与持仓聚合 ----
  function recKeyOf(r) {
    if (!r || typeof r !== 'object') return '';
    return [
      r.symbol ?? '',
      r.tf ?? '',
      r.pid ?? '',
      r.entry_ts ?? r.entry_time ?? '',
      r.exit_ts ?? r.exit_time ?? '',
      r.side ?? '',
      Number(r.ratio ?? 1).toFixed(4),
      Number(r.pnl_u ?? 0).toFixed(2),
    ].join('|');
  }

  function posKeyOf(r) {
    if (!r || typeof r !== 'object') return '';
    if (r.pos_key) return String(r.pos_key);
    if (r.pid == null) return `legacy|${recKeyOf(r)}`;
    return [r.pid, r.symbol ?? '', r.tf ?? '', r.entry_ts ?? r.entry_time ?? '', r.side ?? ''].join('|');
  }

  function computeGiveback(maxR, rFinal) {
    if (!Number.isFinite(maxR) || !Number.isFinite(rFinal)) return { givebackR: null, givebackPct: null };
    if (maxR <= 0) return { givebackR: 0, givebackPct: 0 };
    const gb = Math.max(0, +(maxR - rFinal).toFixed(2));
    const pct = Math.min(999, Math.max(0, +(gb / maxR * 100).toFixed(1)));
    return { givebackR: gb, givebackPct: pct };
  }

  function computeAutoExitTags(pos, dismissed = []) {
    const reg = _reg();
    if (!pos) return { refs: [], labels: [] };
    const dismissedSet = new Set(Array.isArray(dismissed) ? dismissed.map(x => String(x || '').trim()) : []);
    if (reg) {
      const all = reg.computeAutoExitRefs(pos);
      const refs = all.filter(r => !dismissedSet.has(r.id) && !dismissedSet.has(r.label) && !dismissedSet.has(reg.formatRef(r)));
      return { refs, labels: dedupeStrings(refs.map(r => reg.formatRef(r))) };
    }
    return { refs: [], labels: [] };
  }

  function suggestExitTags(pos, catalog) {
    const out = new Set();
    if (!pos) return [];
    const reg = _reg();
    if (reg) {
      for (const r of reg.computeAutoExitRefs(pos)) {
        out.add(r.label);
      }
    } else {
      const rFinal = Number.isFinite(pos.rFinal) ? pos.rFinal : null;
      const maxR = Number.isFinite(pos.maxR) ? pos.maxR : null;
      const gb = computeGiveback(maxR, rFinal);
      if (maxR != null && maxR >= 1.0 && rFinal != null && rFinal <= 0) {
        out.add('浮盈转亏');
      } else if (gb.givebackR != null && gb.givebackR >= 1.0 && rFinal != null && rFinal > 0) {
        out.add('利润回吐');
        if (gb.givebackPct != null && gb.givebackPct >= 60) out.add('大幅回吐');
      }
      const reason = String(pos.exitReason || '');
      const isLong = pos.side !== '空';
      const avg = Number(pos.entryAvg);
      const stop = Number(pos.finalStop);
      if (reason.includes('止损') && Number.isFinite(avg) && avg > 0 && Number.isFinite(stop) && stop > 0) {
        const eps = Math.max(1e-9, Math.abs(avg) * 1e-4);
        const isProt = isLong ? stop >= avg - eps : stop <= avg + eps;
        if (isProt && (rFinal == null || Math.abs(rFinal) <= 0.25)) out.add('推保本被打');
        else if (isProt && rFinal != null && rFinal > 0.25) out.add('移损锁利');
      }
      if ((pos.adds || 0) > 0 && Number.isFinite(pos.addPnl)) {
        if (pos.addPnl > 0.01) out.add('加仓成功');
        else if (pos.addPnl < -0.01) out.add('加仓拖累');
      }
    }
    // 仅保留当前目录中仍存在的标签名（若用户已改名则按 builtin id / canonicalId 映射）
    if (catalog && Array.isArray(catalog.items)) {
      const mapped = [];
      for (const label of out) {
        const hit = catalog.items.find(it => it.phase === 'exit' && (it.label === label || it.id === `exit:${label}` || (Array.isArray(it.aliases) && it.aliases.includes(label))));
        if (hit && !mapped.includes(hit.label)) mapped.push(hit.label);
      }
      return mapped;
    }
    return [...out];
  }

  function buildDualWriteTagRefs(rec, { entryTags, exitTags, dismissedAutoExit = [], regimeTag = null } = {}) {
    const reg = _reg();
    if (!reg) return [];
    const dismissedSet = new Set(Array.isArray(dismissedAutoExit) ? dismissedAutoExit.map(x => String(x || '').trim()) : []);
    const merged = {
      ...(rec || {}),
      ...(entryTags !== undefined ? { entryTags } : {}),
      ...(exitTags !== undefined ? { exitTags } : {}),
      ...(regimeTag ? { regimeTag } : {}),
    };
    const allRefs = reg.extractRecordRefs(merged, { includeAutoExit: true });
    const filtered = allRefs.filter(r => !(r.attrs?.autoDerived && (dismissedSet.has(r.id) || dismissedSet.has(r.label))));
    return filtered.map(r => {
      const compact = { id: r.id, facet: r.facet, label: r.label };
      if (r.attrs && Object.keys(r.attrs).length) compact.attrs = { ...r.attrs };
      return compact;
    });
  }

  function extractEntryTags(rec) {
    if (!rec?.tags || typeof rec.tags !== 'object') return [];
    if (Array.isArray(rec.tags.entry)) return dedupeStrings(rec.tags.entry);
    return dedupeStrings([
      ...(rec.tags.ma || []),
      ...(rec.tags.kline || []),
      ...(rec.tags.struct || []),
      ...(rec.tags.mom || []),
      ...(rec.tags.custom || []),
    ]);
  }

  function extractExitTags(rec) {
    if (!rec?.tags || typeof rec.tags !== 'object') return [];
    return dedupeStrings(rec.tags.exit || []);
  }

  function isFinalLeg(r) {
    return r.partial !== true && !(Number(r.ratio) > 0 && Number(r.ratio) < 1);
  }

  function summarizeLegs(legs, meta = {}) {
    if (!legs || !legs.length) return null;
    const sorted = legs.slice().sort((a, b) => (Number(a.exit_ts) || 0) - (Number(b.exit_ts) || 0));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    let pnlU = 0, capital = 0, addPnl = 0, noAddPnl = 0, exitW = 0, exitDen = 0;
    let r0 = null, maxR = null, minR = null, holdBars = null, closed = false;
    let bestReview = null;
    let bestTagLeg = null;
    let bestTagTs = -1;
    const recKeys = [];
    const tradeIds = [];
    for (const r of sorted) {
      const pnl = Number(r.pnl_u) || 0;
      const cap = Number(r.capital) || 0;
      pnlU += pnl;
      capital += cap;
      addPnl += Number(r.add_pnl) || 0;
      noAddPnl += Number(r.no_add_pnl) || 0;
      const epx = Number(r.exit_price);
      const w = cap > 0 ? cap : (Number(r.ratio) > 0 ? Number(r.ratio) : 1);
      if (Number.isFinite(epx) && epx > 0) { exitW += epx * w; exitDen += w; }
      if (r0 == null && Number.isFinite(Number(r.r0)) && Number(r.r0) > 0) r0 = Number(r.r0);
      if (Number.isFinite(Number(r.max_r))) maxR = maxR == null ? Number(r.max_r) : Math.max(maxR, Number(r.max_r));
      if (Number.isFinite(Number(r.min_r))) minR = minR == null ? Number(r.min_r) : Math.min(minR, Number(r.min_r));
      if (Number.isFinite(Number(r.hold_bars))) holdBars = holdBars == null ? Number(r.hold_bars) : Math.max(holdBars, Number(r.hold_bars));
      if (isFinalLeg(r)) closed = true;
      const revTs = Number(r.review?.updatedAt) || 0;
      if (r.review && (!bestReview || revTs >= (Number(bestReview.updatedAt) || 0))) {
        bestReview = r.review;
      }
      if (revTs > bestTagTs || (!bestTagLeg && isFinalLeg(r))) {
        bestTagTs = revTs;
        bestTagLeg = r;
      }
      const rk = recKeyOf(r);
      if (rk) recKeys.push(rk);
      if (r.trade_id) tradeIds.push(String(r.trade_id));
    }
    const refLeg = bestTagLeg || last;
    let entryTags = extractEntryTags(refLeg);
    if (!entryTags.length && !bestReview) {
      for (const r of sorted) {
        const et = extractEntryTags(r);
        if (et.length) { entryTags = et; break; }
      }
    }
    let exitTags = extractExitTags(refLeg);
    if (!exitTags.length && !bestReview) {
      for (let i = sorted.length - 1; i >= 0; i--) {
        const xt = extractExitTags(sorted[i]);
        if (xt.length) { exitTags = xt; break; }
      }
    }
    const rFinal = r0 ? +(pnlU / r0).toFixed(2) : (Number.isFinite(Number(last.r_final)) ? Number(last.r_final) : null);
    const { givebackR, givebackPct } = computeGiveback(maxR, rFinal);
    const entries = Array.isArray(first.entries) && first.entries.length
      ? first.entries
      : [{ t: first.entry_time, price: first.entry, capital, leverage: first.leverage || 1, logic: first.logic || '' }];
    const entryAvg = Number(first.entry) || 0;
    const exitAvg = exitDen > 0 ? +(exitW / exitDen).toPrecision(8) : (Number(last.exit_price) || 0);
    const finalStop = last.stop !== '' && last.stop != null && Number.isFinite(Number(last.stop)) ? Number(last.stop) : null;
    const initialStop = first.initial_stop !== '' && first.initial_stop != null && Number.isFinite(Number(first.initial_stop)) ? Number(first.initial_stop) : null;
    const posKey = posKeyOf(first);
    const uid = meta.sessionId != null ? `s:${meta.sessionId}:${posKey}` : `j:${posKey}`;
    const dismissedAutoExit = dedupeStrings(Array.isArray(bestReview?.dismissedAutoExit) ? bestReview.dismissedAutoExit : []);
    const regimeTag = meta.regimeTag || first.regimeTag || last.regimeTag || null;
    const reg = _reg();
    const regimeSplit = (reg && regimeTag) ? reg.splitRegime9(regimeTag) : null;

    const perTradeSym = first.sym || String(first.symbol || '').split('/')[0] || '';
    const basePos = {
      uid,
      posKey,
      recKeys,
      tradeIds,
      sessionId: meta.sessionId ?? (first.session_id ?? null),
      source: meta.source || (first.mode === 'trainer' ? 'trainer' : 'replay'),
      sessionCond: meta.sessionCond || null,
      isBlindActive: !!meta.isBlindActive,
      sym: perTradeSym || meta.sym || '',
      symbol: first.symbol || perTradeSym || meta.sym || '',
      tf: first.tf || meta.tf || '1D',
      pid: first.pid ?? null,
      side: first.side || '多',
      expect: first.expect || '中线',
      leverage: Number(first.leverage) || 1,
      adds: Math.max(0, Number(last.adds ?? first.adds) || (entries.length - 1)),
      closed,
      entryTs: Number.isFinite(Number(first.entry_ts)) ? Number(first.entry_ts) : null,
      exitTs: Number.isFinite(Number(last.exit_ts)) ? Number(last.exit_ts) : null,
      entryTime: first.entry_time || '',
      exitTime: last.exit_time || '',
      entryStep: Number.isFinite(Number(entries[0]?.step)) ? Number(entries[0].step) : null,
      holdBars,
      entryAvg,
      exitAvg,
      capital: +capital.toFixed(2),
      pnlU: +pnlU.toFixed(2),
      pnlPct: capital > 0 ? +(pnlU / capital * 100).toFixed(2) : 0,
      addPnl: +addPnl.toFixed(2),
      noAddPnl: +noAddPnl.toFixed(2),
      r0,
      rFinal,
      maxR,
      minR,
      givebackR,
      givebackPct,
      initialStop,
      finalStop,
      exitReason: last.exit_reason || '',
      logic: first.logic || '',
      entryTags,
      exitTags,
      dismissedAutoExit,
      regimeTag,
      regimeSplit,
      reviewNote: cleanStr(bestReview?.note || '', 300),
      reviewUpdatedAt: Number(bestReview?.updatedAt) || 0,
      reviewSkipped: !!bestReview?.skipped,
      entries,
      exits: sorted.map(r => ({
        tradeId: r.trade_id || null,
        recKey: recKeyOf(r),
        exitTime: r.exit_time || '',
        exitTs: r.exit_ts ?? null,
        exitPrice: Number(r.exit_price) || 0,
        ratio: Number(r.ratio) || 1,
        partial: !!r.partial,
        capital: Number(r.capital) || 0,
        pnlU: Number(r.pnl_u) || 0,
        rFinal: Number.isFinite(Number(r.r_final)) ? Number(r.r_final) : null,
        reason: r.exit_reason || '',
        logic: r.exit_logic || '',
      })),
    };

    // 客观自动平仓/路径/加仓标签自动生效（不强迫人工补打），且同步输出规范 tagRefs
    const autoOut = computeAutoExitTags(basePos, dismissedAutoExit);
    const autoExitRefs = autoOut.refs;
    const autoExitLabels = autoOut.labels;
    const effectiveExitTags = dedupeStrings([...exitTags, ...autoExitLabels]);
    const tagRefs = reg
      ? reg.extractRecordRefs({
        ...basePos,
        tagRefs: Array.isArray(refLeg.tagRefs) ? refLeg.tagRefs : [],
      }, { includeAutoExit: false })
      : [];
    const mergedRefs = reg ? reg.normalizeTags([...tagRefs, ...autoExitRefs]) : [];
    return {
      ...basePos,
      autoExitRefs,
      autoExitLabels,
      effectiveExitTags,
      tagRefs: mergedRefs,
      causalRefs: reg ? mergedRefs.filter(r => reg.isCausalFacet(r.facet)) : [],
      postRefs: reg ? mergedRefs.filter(r => !reg.isCausalFacet(r.facet)) : [],
    };
  }

  function mapOpenPositions(openPositions, activeSessionId, isBlindActive) {
    const reg = _reg();
    return (openPositions || []).filter(Boolean).map(pos => {
      const entries = Array.isArray(pos.entries) ? pos.entries : [];
      const nv = entries.reduce((a, e) => a + (Number(e.price) || 0) * (Number(e.capital) || 0) * (Number(e.leverage) || 1), 0);
      const dn = entries.reduce((a, e) => a + (Number(e.capital) || 0) * (Number(e.leverage) || 1), 0);
      const entryAvg = dn > 0 ? nv / dn : (Number(entries[0]?.price) || 0);
      const margin = Number(entries[0]?.capital) || 0;
      const entryTags = dedupeStrings(pos.tags?.entry || []);
      const tagRefs = reg ? reg.normalizeTags(entryTags, { phase: 'entry' }) : [];
      return {
        uid: `open:${pos.id}`,
        pid: pos.id,
        sessionId: activeSessionId ?? null,
        isOpen: true,
        isBlindActive: !!isBlindActive,
        sym: pos.sym || '',
        symbol: pos.symbol || pos.sym || '',
        tf: pos.tf || '1D',
        side: pos.side || '多',
        expect: pos.expect || '中线',
        leverage: Number(entries[0]?.leverage) || 1,
        adds: Math.max(0, entries.length - 1),
        margin: +margin.toFixed(2),
        entryAvg: +entryAvg.toPrecision(8),
        stop: pos.stop ?? null,
        initialStop: pos.initialStop ?? null,
        maxR: Number.isFinite(Number(pos.maxR)) ? Number(pos.maxR) : null,
        currentPnlU: Number.isFinite(Number(pos.currentPnlU)) ? +Number(pos.currentPnlU).toFixed(2) : null,
        currentR: Number.isFinite(Number(pos.currentR)) ? +Number(pos.currentR).toFixed(2) : null,
        entryTs: entries[0]?.t ?? null,
        entryStep: entries[0]?.step ?? null,
        entryTags,
        exitTags: [],
        autoExitRefs: [],
        autoExitLabels: [],
        effectiveExitTags: [],
        tagRefs,
        causalRefs: reg ? tagRefs.filter(r => reg.isCausalFacet(r.facet)) : [],
        postRefs: [],
        entries,
      };
    });
  }

  function collectPositions({
    sessions = [],
    journal = [],
    activeSession = null,
    openPositions = [],
    includeAborted = false,
  } = {}) {
    const seenTradeIds = new Set();
    const seenRecKeys = new Set();
    const markSeen = r => {
      if (r?.trade_id) seenTradeIds.add(String(r.trade_id));
      const rk = recKeyOf(r);
      if (rk) seenRecKeys.add(rk);
    };
    const isSeen = r => (r?.trade_id && seenTradeIds.has(String(r.trade_id))) || seenRecKeys.has(recKeyOf(r));

    const groups = new Map();
    const exitRows = [];
    const addLeg = (r, meta) => {
      const pk = posKeyOf(r);
      const gk = meta.sessionId != null ? `s:${meta.sessionId}:${pk}` : `j:${pk}`;
      if (!groups.has(gk)) groups.set(gk, { meta, legs: [] });
      groups.get(gk).legs.push(r);
      exitRows.push({ r, meta });
    };

    // 1. 当前进行中的练习局
    if (activeSession && Array.isArray(activeSession.trades)) {
      const meta = {
        sessionId: activeSession.id,
        source: activeSession.mode === 'crypto_intraday' ? 'crypto' : 'trainer',
        sessionCond: activeSession.cond || '进行中',
        isBlindActive: !!activeSession.isBlind,
        sym: activeSession.sym || '',
        tf: activeSession.tf || '',
        regimeTag: activeSession.regimeTag || null,
      };
      for (const r of activeSession.trades) {
        if (!r || isSeen(r)) continue;
        markSeen(r);
        addLeg(r, meta);
      }
    }

    // 2. 已归档练习局（跳过与进行中重复者；放弃/中断局也先登记 seen 避免经由 journal 回流）
    for (const s of (sessions || [])) {
      if (!s || !Array.isArray(s.trades)) continue;
      if (activeSession && s.id === activeSession.id) continue;
      const cond = s.cond || '完成';
      const keep = cond === '完成' || cond === '爆仓' || (includeAborted && cond !== '进行中');
      const meta = {
        sessionId: s.id,
        source: s.mode === 'crypto_intraday' ? 'crypto' : 'trainer',
        sessionCond: cond,
        isBlindActive: false,
        sym: s.sym || '',
        tf: s.tf || '',
        regimeTag: s.regimeTag || null,
      };
      for (const r of s.trades) {
        if (!r) continue;
        if (!keep) {
          markSeen(r);
          continue;
        }
        if (isSeen(r)) continue;
        markSeen(r);
        addLeg(r, meta);
      }
    }

    // 3. 普通复盘日志（以及未落入 PracticeStore 的遗留练习记录）
    for (const r of (journal || [])) {
      if (!r || isSeen(r)) continue;
      markSeen(r);
      addLeg(r, {
        sessionId: r.session_id ?? null,
        source: r.mode === 'trainer' ? 'trainer' : 'replay',
        sessionCond: null,
        isBlindActive: false,
        sym: r.sym || '',
        tf: r.tf || '',
        regimeTag: r.regimeTag || null,
      });
    }

    const closedPositions = [];
    for (const { meta, legs } of groups.values()) {
      const p = summarizeLegs(legs, meta);
      if (p) closedPositions.push(p);
    }
    closedPositions.sort((a, b) => (b.exitTs || 0) - (a.exitTs || 0) || (b.entryTs || 0) - (a.entryTs || 0));

    const singleExitPositions = exitRows
      .map(({ r, meta }) => summarizeLegs([r], meta))
      .filter(Boolean)
      .sort((a, b) => (b.exitTs || 0) - (a.exitTs || 0));

    const mappedOpen = mapOpenPositions(openPositions, activeSession?.id ?? null, !!activeSession?.isBlind);
    const completedClosed = closedPositions.filter(p => p.closed);
    const untaggedExitCount = completedClosed.filter(p => p.source === 'trainer' && p.exitTags.length === 0).length;
    const untaggedEntryCount = completedClosed.filter(p => p.entryTags.length === 0).length;

    return {
      closedPositions: completedClosed,
      allPositions: closedPositions,
      exitRows: singleExitPositions,
      openPositions: mappedOpen,
      untaggedExitCount,
      untaggedEntryCount,
    };
  }

  function tagKeysOfPosition(pos, { expandMaLevels = false, catalog = null, includeAutoExit = false, canonical = false } = {}) {
    const keys = [];
    const seen = new Set();
    const reg = _reg();

    for (const raw of (pos.entryTags || [])) {
      const p = parseEntryLabel(raw, catalog);
      if (!p.base) continue;
      // 读时按目录别名归一（避免历史改名后统计分裂）
      const resolvedBase = p.item ? p.item.label : p.base;
      const refs = reg ? reg.normalizeTag(raw, { phase: 'entry' }) : [];
      const firstRef = refs[0] || null;
      const baseLabel = (canonical && firstRef && !firstRef.id.startsWith('custom:')) ? firstRef.label : resolvedBase;
      const lv = p.level || firstRef?.attrs?.maLevel || null;
      const disp = (expandMaLevels && lv) ? `${baseLabel}(${lv})` : baseLabel;
      const k = `entry:${disp}`;
      if (!seen.has(k)) {
        seen.add(k);
        keys.push({
          key: k, phase: 'entry', label: disp, baseLabel, maLevel: expandMaLevels ? lv : null,
          canonicalId: firstRef?.id || p.item?.canonicalId || null,
          facet: firstRef?.facet || p.item?.facet || 'custom',
          tier: firstRef?.tier || p.item?.tier || 'setup',
          auto: false,
        });
      }
    }

    for (const raw of (pos.exitTags || [])) {
      const s = cleanStr(raw, MAX_LABEL_LEN);
      if (!s) continue;
      const catItem = catalog ? findItem(catalog, 'exit', s) : null;
      const refs = reg ? reg.normalizeTag(s, { phase: 'exit' }) : [];
      const firstRef = refs[0] || null;
      const lbl = (canonical && firstRef && !firstRef.id.startsWith('custom:'))
        ? firstRef.label
        : (catItem ? catItem.label : s);
      const k = `exit:${lbl}`;
      if (!seen.has(k)) {
        seen.add(k);
        keys.push({
          key: k, phase: 'exit', label: lbl, baseLabel: lbl, maLevel: null,
          canonicalId: firstRef?.id || catItem?.canonicalId || null,
          facet: firstRef?.facet || catItem?.facet || 'exec',
          tier: firstRef?.tier || catItem?.tier || 'review',
          auto: false,
        });
      }
    }

    if (includeAutoExit && Array.isArray(pos.autoExitRefs)) {
      for (const r of pos.autoExitRefs) {
        const lbl = reg ? reg.formatRef(r) : r.label;
        if (!lbl) continue;
        const k = `exit:${lbl}`;
        if (!seen.has(k)) {
          seen.add(k);
          keys.push({
            key: k, phase: 'exit', label: lbl, baseLabel: lbl, maLevel: null,
            canonicalId: r.id, facet: r.facet, tier: r.tier || 'auto', auto: true,
          });
        }
      }
    }

    return keys;
  }

  function applyBaseFilters(positions, filters = {}) {
    const q = cleanStr(filters.query || '', 60).toLowerCase();
    return (positions || []).filter(p => {
      if (filters.source && filters.source !== 'all' && p.source !== filters.source) return false;
      if (filters.sym && p.sym !== filters.sym && p.symbol !== filters.sym) return false;
      if (filters.side && p.side !== filters.side) return false;
      if (q) {
        const hay = [
          p.isBlindActive ? '当前盲测' : `${p.sym} ${p.symbol}`,
          p.side, p.expect, p.exitReason, p.logic, p.reviewNote, p.regimeTag || '',
          ...(p.entryTags || []), ...(p.exitTags || []), ...(p.autoExitLabels || []),
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function computeSummaryMetrics(list) {
    const arr = (list || []).slice().sort((a, b) => (a.exitTs || 0) - (b.exitTs || 0));
    const count = arr.length;
    let wins = 0, losses = 0, flats = 0;
    let totalPnl = 0, grossWin = 0, grossLoss = 0, totalAddPnl = 0;
    let rSum = 0, rCnt = 0, maxRSum = 0, maxRCnt = 0, gbSum = 0, gbCnt = 0;
    let holdSum = 0, holdCnt = 0;
    let maxWin = null, maxLoss = null;
    const equityCurve = [0];
    let cum = 0;
    for (const p of arr) {
      const pnl = Number(p.pnlU) || 0;
      totalPnl += pnl;
      totalAddPnl += Number(p.addPnl) || 0;
      cum += pnl;
      equityCurve.push(+cum.toFixed(2));
      if (pnl > 0) {
        wins++;
        grossWin += pnl;
        maxWin = maxWin == null ? pnl : Math.max(maxWin, pnl);
      } else if (pnl < 0) {
        losses++;
        grossLoss += pnl;
        maxLoss = maxLoss == null ? pnl : Math.min(maxLoss, pnl);
      } else {
        flats++;
      }
      if (Number.isFinite(p.rFinal)) { rSum += p.rFinal; rCnt++; }
      if (Number.isFinite(p.maxR)) { maxRSum += p.maxR; maxRCnt++; }
      if (Number.isFinite(p.givebackR) && Number.isFinite(p.maxR) && p.maxR > 0) { gbSum += p.givebackR; gbCnt++; }
      if (Number.isFinite(p.holdBars)) { holdSum += p.holdBars; holdCnt++; }
    }
    const winRate = count > 0 ? +(wins / count * 100).toFixed(1) : null;
    const avgPnl = count > 0 ? +(totalPnl / count).toFixed(2) : null;
    const avgWin = wins > 0 ? +(grossWin / wins).toFixed(2) : null;
    const avgLoss = losses > 0 ? +(Math.abs(grossLoss) / losses).toFixed(2) : null;
    const payoffRatio = (avgWin != null && avgLoss != null && avgLoss > 0) ? +(avgWin / avgLoss).toFixed(2) : null;
    const profitFactor = grossLoss < 0 ? +(grossWin / Math.abs(grossLoss)).toFixed(2) : null;
    return {
      count, wins, losses, flats, winRate,
      totalPnl: +totalPnl.toFixed(2),
      grossWin: +grossWin.toFixed(2),
      grossLoss: +grossLoss.toFixed(2),
      totalAddPnl: +totalAddPnl.toFixed(2),
      avgPnl, avgWin, avgLoss, payoffRatio, profitFactor,
      avgR: rCnt > 0 ? +(rSum / rCnt).toFixed(2) : null,
      avgMaxR: maxRCnt > 0 ? +(maxRSum / maxRCnt).toFixed(2) : null,
      avgGivebackR: gbCnt > 0 ? +(gbSum / gbCnt).toFixed(2) : null,
      avgHoldBars: holdCnt > 0 ? +(holdSum / holdCnt).toFixed(1) : null,
      maxWin: maxWin != null ? +maxWin.toFixed(2) : null,
      maxLoss: maxLoss != null ? +maxLoss.toFixed(2) : null,
      equityCurve,
    };
  }

  function computeTagStats({
    positions = [],
    openPositions = [],
    catalog = null,
    expandMaLevels = false,
    includeAutoExit = false,
    canonical = false,
    filters = {},
    sortBy = 'count',
    includeZero = true,
  } = {}) {
    const filtered = applyBaseFilters(positions, filters);
    const filteredOpen = applyBaseFilters(openPositions, { ...filters, source: 'all' });
    const phaseFilter = filters.phase || 'all';
    const tierFilter = filters.tier || 'all';
    const buckets = new Map();
    const openCounts = new Map();

    for (const op of filteredOpen) {
      for (const tk of tagKeysOfPosition(op, { expandMaLevels, catalog, includeAutoExit, canonical })) {
        openCounts.set(tk.key, (openCounts.get(tk.key) || 0) + 1);
      }
    }

    const ensureBucket = (key, meta) => {
      if (!buckets.has(key)) {
        buckets.set(key, {
          key,
          id: meta.id || null,
          phase: meta.phase,
          label: meta.label,
          baseLabel: meta.baseLabel || meta.label,
          maLevel: meta.maLevel || null,
          group: meta.group || '已移除',
          tone: meta.tone || 'slate',
          desc: meta.desc || '',
          canonicalId: meta.canonicalId || null,
          facet: meta.facet || null,
          tier: meta.tier || (meta.phase === 'exit' ? 'review' : 'setup'),
          autoObjective: !!meta.autoObjective,
          removed: !!meta.removed,
          builtin: !!meta.builtin,
          rows: [],
        });
      }
      return buckets.get(key);
    };

    if (includeZero && catalog && Array.isArray(catalog.items)) {
      for (const it of catalog.items) {
        if (phaseFilter !== 'all' && it.phase !== phaseFilter) continue;
        const itemTier = it.tier || (it.autoObjective ? 'auto' : (it.phase === 'exit' ? 'review' : 'setup'));
        if (tierFilter !== 'all' && itemTier !== tierFilter) continue;
        ensureBucket(`${it.phase}:${it.label}`, {
          id: it.id, phase: it.phase, label: it.label, baseLabel: it.label,
          group: it.group, tone: it.tone, desc: it.desc,
          canonicalId: it.canonicalId || null, facet: it.facet || null, tier: itemTier,
          autoObjective: !!it.autoObjective, removed: false, builtin: !!it.builtin,
        });
      }
    }

    for (const p of filtered) {
      for (const tk of tagKeysOfPosition(p, { expandMaLevels, catalog, includeAutoExit, canonical })) {
        if (phaseFilter !== 'all' && tk.phase !== phaseFilter) continue;
        const catItem = catalog ? findItem(catalog, tk.phase, tk.baseLabel) : null;
        const rowTier = tk.tier || catItem?.tier || (tk.auto || catItem?.autoObjective ? 'auto' : (tk.phase === 'exit' ? 'review' : 'setup'));
        if (tierFilter !== 'all' && rowTier !== tierFilter) continue;
        const b = ensureBucket(tk.key, {
          id: catItem?.id || null,
          phase: tk.phase,
          label: tk.label,
          baseLabel: tk.baseLabel,
          maLevel: tk.maLevel,
          group: catItem?.group || (tk.auto ? '自动客观' : '已移除'),
          tone: catItem?.tone || (tk.auto ? 'cyan' : 'slate'),
          desc: catItem?.desc || '',
          canonicalId: tk.canonicalId || catItem?.canonicalId || null,
          facet: tk.facet || catItem?.facet || null,
          tier: rowTier,
          autoObjective: !!(tk.auto || catItem?.autoObjective),
          removed: !catItem && !tk.auto,
          builtin: !!catItem?.builtin,
        });
        b.rows.push(p);
      }
    }

    const rows = [];
    for (const b of buckets.values()) {
      const m = computeSummaryMetrics(b.rows);
      const openCount = openCounts.get(b.key) || 0;
      if (!includeZero && m.count === 0 && openCount === 0) continue;
      if (filters.onlyRemoved && !b.removed) continue;
      rows.push({
        key: b.key,
        id: b.id,
        phase: b.phase,
        label: b.label,
        baseLabel: b.baseLabel,
        maLevel: b.maLevel,
        group: b.group,
        tone: b.tone,
        desc: b.desc,
        canonicalId: b.canonicalId,
        facet: b.facet,
        tier: b.tier,
        autoObjective: b.autoObjective,
        removed: b.removed,
        builtin: b.builtin,
        openCount,
        ...m,
      });
    }

    const numDesc = (a, b) => {
      const av = Number.isFinite(a) ? a : -Infinity;
      const bv = Number.isFinite(b) ? b : -Infinity;
      return bv - av;
    };
    rows.sort((a, b) => {
      if (sortBy === 'winRate') return numDesc(a.winRate, b.winRate) || (b.count - a.count);
      if (sortBy === 'totalPnl') return numDesc(a.totalPnl, b.totalPnl) || (b.count - a.count);
      if (sortBy === 'avgR') return numDesc(a.avgR, b.avgR) || (b.count - a.count);
      if (sortBy === 'payoffRatio') return numDesc(a.payoffRatio, b.payoffRatio) || (b.count - a.count);
      if (sortBy === 'avgGivebackR') return numDesc(a.avgGivebackR, b.avgGivebackR) || (b.count - a.count);
      if (sortBy === 'name') return a.label.localeCompare(b.label, 'zh-CN');
      return (b.count - a.count) || (b.openCount - a.openCount) || numDesc(a.totalPnl, b.totalPnl) || a.label.localeCompare(b.label, 'zh-CN');
    });

    const untaggedExit = filtered.filter(p => p.exitTags.length === 0).length;
    const untaggedEntry = filtered.filter(p => p.entryTags.length === 0).length;
    return { rows, filteredCount: filtered.length, untaggedExit, untaggedEntry };
  }

  function filterPositionsByTags(positions, selectedKeys, {
    expandMaLevels = false,
    includeAutoExit = false,
    canonical = false,
    catalog = null,
    filters = {},
    untaggedMode = null, // 'exit' | 'entry' | null
  } = {}) {
    const base = applyBaseFilters(positions, filters);
    if (untaggedMode === 'exit') return base.filter(p => p.exitTags.length === 0);
    if (untaggedMode === 'entry') return base.filter(p => p.entryTags.length === 0);
    const want = Array.isArray(selectedKeys) ? selectedKeys.filter(Boolean) : [];
    if (!want.length) return base;
    return base.filter(p => {
      const have = new Set(tagKeysOfPosition(p, { expandMaLevels, includeAutoExit, canonical, catalog }).map(x => x.key));
      return want.every(k => have.has(k));
    });
  }

  function countUsage(catalog, positions) {
    const counts = new Map();
    for (const p of (positions || [])) {
      for (const tk of tagKeysOfPosition(p, { expandMaLevels: false, catalog })) {
        counts.set(tk.key, (counts.get(tk.key) || 0) + 1);
      }
    }
    const byId = {};
    const orphans = [];
    const knownKeys = new Set();
    for (const it of (catalog?.items || [])) {
      const k = `${it.phase}:${it.label}`;
      knownKeys.add(k);
      byId[it.id] = counts.get(k) || 0;
    }
    for (const [k, cnt] of counts.entries()) {
      if (knownKeys.has(k)) continue;
      const sep = k.indexOf(':');
      orphans.push({ key: k, phase: k.slice(0, sep), label: k.slice(sep + 1), count: cnt });
    }
    orphans.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));
    return { byId, orphans };
  }

  // 汇总历史持仓与目录中所有未归类的 custom:<hash> 标签，供标签工作台一键归并至规范 ID
  function listUncategorizedCustomTags(positions = [], catalog = null) {
    const reg = _reg();
    if (!reg) return [];
    const map = new Map();
    const bump = (ref, phase, uid) => {
      if (!ref || ref.facet !== 'custom') return;
      const existing = map.get(ref.id);
      if (existing) {
        if (uid) existing.uids.add(uid);
        existing.count = existing.uids.size;
      } else {
        const uids = new Set();
        if (uid) uids.add(uid);
        map.set(ref.id, {
          id: ref.id,
          label: ref.label || ref.raw || ref.id,
          phase: phase || ref.attrs?.phase || 'entry',
          count: uids.size,
          uids,
        });
      }
    };
    for (const p of (positions || [])) {
      for (const raw of (p.entryTags || [])) {
        for (const r of reg.normalizeTag(raw, { phase: 'entry' })) bump(r, 'entry', p.uid);
      }
      for (const raw of (p.exitTags || [])) {
        for (const r of reg.normalizeTag(raw, { phase: 'exit' })) bump(r, 'exit', p.uid);
      }
    }
    for (const it of (catalog?.items || [])) {
      for (const r of reg.normalizeTag(it.label, { phase: it.phase })) {
        if (r.facet === 'custom' && !map.has(r.id)) {
          map.set(r.id, { id: r.id, label: it.label, phase: it.phase, count: 0, uids: new Set() });
        }
      }
    }
    return [...map.values()]
      .map(x => ({ id: x.id, label: x.label, phase: x.phase, count: x.count, uids: [...x.uids] }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));
  }

  const api = {
    STORAGE_KEY, SCHEMA, MAX_LABEL_LEN, MAX_GROUP_LEN, MAX_DESC_LEN,
    TONES, TONE_KEYS, MA_SINGLE_LEVELS, MA_MULTI_LEVELS, ALL_MA_LEVELS,
    BUILTIN_DRILL_DEFS,
    BUILTIN_SCENE_DEFS,
    groupKeyFor, defaultEntryTags, defaultExitTags, defaultDrillTags, defaultSceneTags, createDefaultCatalog,
    normalizeCatalog, cloneCatalog, findItem, listGroups,
    getEntryCatalogForQuickOrder, getDrillCatalog, getSceneCatalog, formatEntryLabel, parseEntryLabel,
    createTag, updateTag, deleteTag, moveTag, restoreDefaultTags, mergeImportedCatalog,
    dedupeStrings, rebuildEntryTagBuckets, renameTagInRecords, removeTagFromRecords, renameTagInTemplates,
    recKeyOf, posKeyOf, computeGiveback, computeAutoExitTags, suggestExitTags, buildDualWriteTagRefs,
    summarizeLegs, collectPositions, tagKeysOfPosition,
    applyBaseFilters, computeSummaryMetrics, computeTagStats, filterPositionsByTags, countUsage,
    listUncategorizedCustomTags,
  };

  root.TagCore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
