// tests/tag-registry.test.mjs — TagRegistry (Canonical Registry v2) & 跨模块规范化单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TagRegistry = require('../js/06-tag-registry.js');
const TagCore = require('../js/06-tag-core.js');
const CryptoDrillCore = require('../js/31-crypto-drill-core.js');
const TraderReplayCore = require('../js/30-trader-replay-core.js');
const AnnotationForm = require('../js/13-annotation-form.js');

test('Frozen Contract A: 导出完整字段、分面与因果隔离集合', () => {
  assert.equal(TagRegistry.VERSION, 2);
  assert.deepEqual([...TagRegistry.FACETS], [
    'ctx', 'rg.pre', 'rg.post', 'vol', 'loc', 'trg', 'cfm', 'xa', 'play',
    'path', 'exit', 'exec', 'pm', 'rule', 'judg', 'value', 'skip', 'custom',
  ]);
  for (const f of ['ctx', 'rg.pre', 'vol', 'loc', 'trg', 'cfm', 'xa', 'play']) {
    assert.equal(TagRegistry.isCausalFacet(f), true, `${f} should be causal`);
    assert.equal(TagRegistry.CAUSAL_FACETS.has(f), true);
  }
  for (const f of ['rg.post', 'path', 'exit', 'exec', 'pm', 'rule', 'judg', 'value', 'skip', 'custom']) {
    assert.equal(TagRegistry.isCausalFacet(f), false, `${f} must be non-causal`);
  }
  assert.ok(TagRegistry.listByTier('auto').length >= 20);
  assert.ok(TagRegistry.listByTier('setup').length >= 18);
  assert.ok(TagRegistry.listByTier('review').length >= 20);
  assert.ok(TagRegistry.listByFacet('loc').length >= 10);
  assert.ok(TagRegistry.getEntry('loc:ma_pullback'));
});

test('12 套历史词表别名归一化：同义词收敛到同一 Canonical ID', () => {
  // 1) Pinbar 三套写法归一
  for (const raw of ['Pinbar', 'Pinbar反转', 'Pinbar 反转']) {
    const refs = TagRegistry.normalizeTag(raw);
    assert.equal(refs.length, 1);
    assert.equal(refs[0].id, 'trg:pinbar');
    assert.equal(refs[0].facet, 'trg');
  }

  // 2) 假突破收回 / 扫流动性收回 / 假突破/扫流动性 归一
  for (const raw of ['假突破收回', '扫流动性收回', '假突破/扫流动性']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'loc:ma_reclaim');
  }

  // 3) 背离 / MACD背离 / 抗跌底背离 归一
  for (const raw of ['背离', 'MACD背离', '抗跌底背离']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'cfm:divergence');
  }

  // 4) 严格执行 / 纪律执行 归一
  for (const raw of ['严格执行', '纪律执行']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'exec:strict');
  }

  // 5) 推保本被打 / 推保本离场 / 移动止损/保本 归一
  for (const raw of ['推保本被打', '推保本离场', '移动止损/保本', '保本止损']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'exit:be_hit');
  }

  // 6) 卖飞两套写法归一；扛单回本 / 死扛回本归一
  assert.equal(TagRegistry.normalizeTag('卖飞(平后大走)')[0].id, 'path:sold_early');
  assert.equal(TagRegistry.normalizeTag('趋势延续卖飞')[0].id, 'path:sold_early');
  assert.equal(TagRegistry.normalizeTag('死扛回本')[0].id, 'path:held_dd');
  assert.equal(TagRegistry.normalizeTag('扛单回本')[0].id, 'path:held_dd');
  assert.equal(TagRegistry.normalizeTag('神逃顶(平后反转)')[0].id, 'path:top_exit');
  assert.equal(TagRegistry.normalizeTag('扫损即反转')[0].id, 'path:stop_reversal');

  // 7) 4 套样本价值词表统一归一到 value:*
  for (const raw of ['star', '★ 核心样本', '高价值复盘', '典型好机会', '典型行情', '精选练习', '值得复盘']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'value:core', `failed for ${raw}`);
  }
  for (const raw of ['noise', '✕ 噪音/运气', '噪音单']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'value:noise', `failed for ${raw}`);
  }
  for (const raw of ['错题局', '经典错题', '典型错误']) {
    assert.equal(TagRegistry.normalizeTag(raw)[0].id, 'value:mistake', `failed for ${raw}`);
  }

  // 8) 四象限（QBank + LogicCore）归一
  assert.equal(TagRegistry.normalizeTag('rr')[0].id, 'judg:rr');
  assert.equal(TagRegistry.normalizeTag('逻辑对 + 赚钱')[0].id, 'judg:rr');
  assert.equal(TagRegistry.normalizeTag('☠️ 高危毒药单')[0].id, 'judg:wr');
  assert.equal(TagRegistry.normalizeTag('认知/违纪错单')[0].id, 'judg:wl');

  // 9) 规则 & 市场环境复合串
  assert.equal(TagRegistry.normalizeTag('cl:cooldown')[0].id, 'rule:cooldown');
  assert.equal(TagRegistry.normalizeTag('冷却期未过')[0].id, 'rule:cooldown');
  const envRefs = TagRegistry.normalizeTag('MA120向上 · 线上');
  assert.deepEqual(envRefs.map(r => r.id), ['rg.pre:ma120_up', 'rg.pre:above_ma120']);

  // 10) QBank logicTags / CryptoDrill / Annotate reasons
  assert.equal(TagRegistry.normalizeTag('BTC领涨共振')[0].id, 'xa:btc_resonance');
  assert.equal(TagRegistry.normalizeTag('多品种共振')[0].id, 'xa:btc_resonance');
  assert.equal(TagRegistry.normalizeTag('急跌后追空')[0].id, 'play:chase_dump');
  assert.equal(TagRegistry.normalizeTag('平仓后反手')[0].id, 'play:flip_after_close');
  assert.equal(TagRegistry.normalizeTag('调整幅度不足')[0].id, 'skip:depth_short');
  assert.equal(TagRegistry.normalizeTag('区域成立，触发不足')[0].id, 'skip:weak_trigger');
  assert.equal(TagRegistry.normalizeTag('exit:提前止盈')[0].id, 'exec:early_tp');
});

test('MA 级别结构化属性与 MA20/60 拆解，不误拆自定义括号标签', () => {
  // 单级 MA
  const r1 = TagRegistry.normalizeTag('均线回踩(MA20)');
  assert.equal(r1.length, 1);
  assert.equal(r1[0].id, 'loc:ma_pullback');
  assert.equal(r1[0].attrs.maLevel, 'MA20');
  assert.equal(TagRegistry.formatRef(r1[0]), '均线回踩(MA20)');

  // TraderReplay 的 均线回踩(MA20/60) → 拆成两条单级均线 ref
  const rSplit = TagRegistry.normalizeTag('均线回踩(MA20/60)');
  assert.equal(rSplit.length, 2);
  assert.deepEqual(rSplit.map(r => `${r.id}@${r.attrs.maLevel}`), [
    'loc:ma_pullback@MA20',
    'loc:ma_pullback@MA60',
  ]);
  assert.deepEqual(rSplit.map(TagRegistry.formatRef), ['均线回踩(MA20)', '均线回踩(MA60)']);

  // 多均线组合标签保持单条并保留 20/60 组合属性
  const rMulti = TagRegistry.normalizeTag('粘合后突破(20/60)');
  assert.equal(rMulti.length, 1);
  assert.equal(rMulti[0].id, 'loc:ma_cluster');
  assert.equal(rMulti[0].attrs.maLevel, '20/60');
  assert.equal(TagRegistry.formatRef(rMulti[0]), '粘合后突破(20/60)');

  // 空格写法 "突破 MA60"
  const rSpace = TagRegistry.normalizeTag('突破 MA60');
  assert.equal(rSpace.length, 1);
  assert.equal(rSpace[0].id, 'loc:ma_break');
  assert.equal(rSpace[0].attrs.maLevel, 'MA60');

  // 非 MA 括号自定义标签不被误拆
  const rCust = TagRegistry.normalizeTag('二买(强)', { phase: 'entry' });
  assert.equal(rCust.length, 1);
  assert.equal(rCust[0].facet, 'custom');
  assert.ok(rCust[0].id.startsWith('custom:'));
  assert.equal(rCust[0].label, '二买(强)');
});

test('9 类行情标签拆分（含错别字别名）与因果边界', () => {
  const cases = [
    ['上涨趋势', 'up', 'up'],
    ['上涨转震荡', 'up', 'flat'],
    ['上涨转下跌', 'up', 'down'],
    ['震荡趋势', 'flat', 'flat'],
    ['振荡趋势', 'flat', 'flat'],
    ['震荡转上涨', 'flat', 'up'],
    ['震荡转下跌', 'flat', 'down'],
    ['下跌趋势', 'down', 'down'],
    ['下跌转震荡', 'down', 'flat'],
    ['下跌转上涨', 'down', 'up'],
  ];
  for (const [raw, expPre, expPost] of cases) {
    const sp = TagRegistry.splitRegime9(raw);
    assert.ok(sp, `splitRegime9 failed for ${raw}`);
    assert.equal(sp.rgPre, expPre);
    assert.equal(sp.rgPost, expPost);
    assert.equal(sp.preId, `rg.pre:${expPre}`);
    assert.equal(sp.postId, `rg.post:${expPost}`);

    const refs = TagRegistry.normalizeTag(raw);
    assert.equal(refs.length, 2);
    assert.equal(refs[0].id, sp.preId);
    assert.equal(refs[1].id, sp.postId);
    assert.equal(TagRegistry.isCausalFacet(refs[0].facet), true);
    assert.equal(TagRegistry.isCausalFacet(refs[1].facet), false);
  }
  assert.equal(TagRegistry.splitRegime9('不存在行情'), null);
});

test('tagPairSimilarity: 1.0 完全一致 / 0.55 同 MA 不同级别 / 0.45 共享 loc 或 trg / 0 无关', () => {
  const maPull20 = TagRegistry.normalizeTag('均线回踩(MA20)')[0];
  const maPull60 = TagRegistry.normalizeTag('均线回踩(MA60)')[0];
  const maBreak20 = TagRegistry.normalizeTag('均线突破(MA20)')[0];
  const tlPull = TagRegistry.normalizeTag('趋势线回踩')[0];
  const pinbar = TagRegistry.normalizeTag('Pinbar')[0];

  assert.equal(TagRegistry.tagPairSimilarity(maPull20, maPull20), 1.0);
  assert.equal(TagRegistry.tagPairSimilarity(maPull20, maPull60), 0.55);
  assert.equal(TagRegistry.tagPairSimilarity(maPull20, maBreak20), 0.45);
  assert.equal(TagRegistry.tagPairSimilarity(maPull20, tlPull), 0.45);
  assert.equal(TagRegistry.tagPairSimilarity(maBreak20, pinbar), 0);
  assert.equal(TagRegistry.tagPairSimilarity('Pinbar反转', 'Pinbar'), 1.0);
});

test('迁移幂等性：normalizeTags 二次归一化与 formatRef 往返完全稳定', () => {
  const mixed = [
    '均线突破(MA20)',
    '均线回踩(MA20/60)',
    'Pinbar反转',
    'Pinbar',
    '扫流动性收回',
    '假突破收回',
    '粘合后突破(20/60)',
    '上涨转震荡',
    'BTC领涨共振',
    '卖飞(平后大走)',
    '高价值复盘',
    '典型好机会',
    '严格执行',
    '纪律执行',
    '自定义测试标',
  ];
  const pass1 = TagRegistry.normalizeTags(mixed);
  const pass2 = TagRegistry.normalizeTags(pass1);
  assert.deepEqual(
    pass2.map(r => `${r.id}@${r.attrs?.maLevel || ''}`),
    pass1.map(r => `${r.id}@${r.attrs?.maLevel || ''}`),
  );
  // 通过 formatRef 再走一遍 normalizeTags，所有 id/maLevel 仍保持一致
  const roundtrip = TagRegistry.normalizeTags(pass1.map(TagRegistry.formatRef));
  assert.deepEqual(
    roundtrip.map(r => `${r.id}@${r.attrs?.maLevel || ''}`),
    pass1.map(r => `${r.id}@${r.attrs?.maLevel || ''}`),
  );
});

test('computeAutoExitRefs: 自动推导客观 path / exit / pm 规范标签', () => {
  // 浮盈转亏 + 触发止损
  const r1 = TagRegistry.computeAutoExitRefs({
    maxR: 2.0, rFinal: -0.6, side: '多', entryAvg: 100, finalStop: 95, exitReason: '触发止损',
  });
  assert.ok(r1.some(x => x.id === 'path:win_to_loss'));
  assert.ok(r1.some(x => x.id === 'exit:stop_hit'));

  // 大幅回吐 + 加仓成功
  const r2 = TagRegistry.computeAutoExitRefs({
    maxR: 4.0, rFinal: 1.0, side: '多', adds: 1, addPnl: 120, exitReason: '手动平仓',
  });
  assert.ok(r2.some(x => x.id === 'path:giveback'));
  assert.ok(r2.some(x => x.id === 'path:giveback_heavy'));
  assert.ok(r2.some(x => x.id === 'pm:add_good'));

  // 推保本被打 + 止损后反转（pathInfo 提供 postFavR）
  const r3 = TagRegistry.computeAutoExitRefs(
    { maxR: 0.9, rFinal: -0.05, side: '多', entryAvg: 100, finalStop: 100, exitReason: '触发止损' },
    { postFavR: 2.6 },
  );
  assert.ok(r3.some(x => x.id === 'exit:be_hit'));
  assert.ok(r3.some(x => x.id === 'path:stop_reversal'));

  // 顺势拿住 + 移损锁利 + 卖飞
  const r4 = TagRegistry.computeAutoExitRefs(
    { maxR: 3.0, rFinal: 2.5, side: '空', entryAvg: 100, finalStop: 92, exitReason: '触发止损' },
    { postFavR: 2.3 },
  );
  assert.ok(r4.some(x => x.id === 'path:trend'));
  assert.ok(r4.some(x => x.id === 'exit:trail_lock'));
  assert.ok(r4.some(x => x.id === 'path:sold_early'));
});

test('自定义标签归类（custom:* 一键归并）与 TagCore 改名无损别名映射', () => {
  const customRaw = '我的独门破位信号';
  const before = TagRegistry.normalizeTag(customRaw, { phase: 'entry' })[0];
  assert.equal(before.facet, 'custom');
  assert.ok(before.id.startsWith('custom:'));

  // 通过 listUncategorizedCustomTags 识别未归类标签
  const uncat = TagCore.listUncategorizedCustomTags([
    { uid: 'u1', entryTags: [customRaw, '均线突破(MA20)'], exitTags: [] },
    { uid: 'u2', entryTags: [customRaw], exitTags: [] },
  ]);
  assert.equal(uncat.length, 1);
  assert.equal(uncat[0].id, before.id);
  assert.equal(uncat[0].count, 2);

  // 一键归并至 loc:ma_break（不修改历史记录）
  assert.equal(TagRegistry.setCustomAlias(customRaw, 'loc:ma_break'), true);
  assert.equal(TagRegistry.setCustomAlias(before.id, 'loc:ma_break'), true);
  const after = TagRegistry.normalizeTag(customRaw, { phase: 'entry' })[0];
  assert.equal(after.id, 'loc:ma_break');
  assert.equal(TagRegistry.normalizeTag(before)[0].id, 'loc:ma_break');
  assert.equal(TagCore.listUncategorizedCustomTags([{ uid: 'u1', entryTags: [customRaw], exitTags: [] }]).length, 0);

  // 清理测试别名
  TagRegistry.removeCustomAlias(customRaw);
  TagRegistry.removeCustomAlias(before.id);

  // TagCore 改名自动记录旧名别名：不改写历史记录也能正确聚合统计
  const cat = TagCore.createDefaultCatalog(100);
  const upd = TagCore.updateTag(cat, 'Pinbar', { label: '针形反转' }, 200);
  assert.equal(upd.ok, true);
  assert.ok(upd.item.aliases.includes('Pinbar'));
  const hitByOld = TagCore.findItem(upd.catalog, 'entry', 'Pinbar');
  assert.equal(hitByOld?.label, '针形反转');
});

test('跨模块统一规范化集成：CryptoDrillCore / TraderReplayCore / AnnotationForm / TagCore', () => {
  // 1) CryptoDrillCore 双写 tagRefs + 自动客观离场
  const pf = CryptoDrillCore.createPortfolio({ capital: 10000 });
  const op = pf.openPosition({
    sym: 'BTC', tf: '1H', side: '多', price: 50000, t: 1700000000, step: 1,
    capital: 1000, leverage: 5, stop: 49000, tags: ['BTC领涨共振', '均线回踩(MA20)'],
  });
  assert.equal(op.ok, true);
  assert.deepEqual(op.pos.tagRefs.map(r => r.id), ['xa:btc_resonance', 'loc:ma_pullback']);
  const cl = pf.closePosition(op.pos.id, { price: 53000, t: 1700003600, step: 5, reason: '目标位止盈', exitTags: ['纪律执行'] });
  assert.equal(cl.ok, true);
  assert.ok(cl.trade.tagRefs.some(r => r.id === 'xa:btc_resonance'));
  assert.ok(cl.trade.tagRefs.some(r => r.id === 'exec:strict'));
  assert.ok(cl.trade.tagRefs.some(r => r.id === 'exit:target_hit'));

  // 2) TraderReplayCore MA20/60 规范拆解 + canonicalEntryTags 汇总（保留旧 entryTags 兼容）
  const tr = TraderReplayCore.normalizeTradeRecord({ id: 't1', ds: 'd', trader: 'test', seq: 1, sym: 'BTCUSDT', side: 1, openSec: 1000, closeSec: 2000, openPx: 100, closePx: 110, pnl: 500, roi: 50, holdMin: 16 });
  const prof = TraderReplayCore.computeTraderLogicProfile([tr], {
    t1: { primaryTf: '1H', entryTags: ['均线回踩(MA20/60)', '假突破/扫流动性'], exitTags: ['卖飞(平后大走)'], rating: 'star' },
  });
  assert.ok(prof.entryTags.some(x => x.tag === '均线回踩(MA20/60)'));
  assert.ok(prof.canonicalEntryTags.some(x => x.tag === '均线回踩(MA20)'));
  assert.ok(prof.canonicalEntryTags.some(x => x.tag === '均线回踩(MA60)'));
  assert.ok(prof.canonicalEntryTags.some(x => x.canonicalId === 'loc:ma_reclaim'));
  assert.ok(prof.canonicalExitTags.some(x => x.canonicalId === 'path:sold_early'));

  // 3) AnnotationForm deriveTagRefs
  const formRefs = AnnotationForm.deriveTagRefs({
    regime: '趋势回调',
    primaryReason: '调整幅度不足',
    contraction: '明显收窄',
  }, 'no');
  assert.ok(formRefs.some(r => r.id === 'loc:trendline_pullback'));
  assert.ok(formRefs.some(r => r.id === 'skip:depth_short'));
  assert.ok(formRefs.some(r => r.id === 'vol:squeeze'));

  // 4) TagCore.extractRecordRefs / summarizeLegs 自动客观平仓生效 + 9类行情透传拆分
  const snap = TagCore.collectPositions({
    sessions: [{
      id: 99, sym: 'BTC', tf: '1D', cond: '完成', regimeTag: '上涨转震荡',
      trades: [{
        trade_id: 'tr-99', pid: 1, session_id: 99, sym: 'BTC', symbol: 'BTC/USD', tf: '1D', mode: 'trainer',
        side: '多', entry: 100, exit_price: 110, stop: 100, initial_stop: 95,
        entry_ts: 1000, exit_ts: 2000, capital: 1000, pnl_u: 500, r0: 500, r_final: 1.0, max_r: 3.5,
        exit_reason: '手动平仓', partial: false, ratio: 1,
        tags: { entry: ['Pinbar反转'], exit: [] },
      }],
    }],
  });
  const pos = snap.closedPositions[0];
  assert.equal(pos.regimeTag, '上涨转震荡');
  assert.equal(pos.regimeSplit.rgPre, 'up');
  assert.equal(pos.regimeSplit.rgPost, 'flat');
  assert.ok(pos.autoExitRefs.some(r => r.id === 'path:giveback'));
  assert.ok(pos.autoExitRefs.some(r => r.id === 'path:giveback_heavy'));
  assert.ok(pos.causalRefs.some(r => r.id === 'trg:pinbar'));
  assert.ok(pos.postRefs.some(r => r.id === 'rg.post:flat'));
  assert.equal(pos.causalRefs.some(r => r.facet === 'rg.post' || r.facet === 'path'), false);
});
