// Pure replay functions. Timestamps are epoch seconds, OHLC timestamps are bar opens.
(function(root){
'use strict';
const validPrice = x => Number.isFinite(x) && x > 0;
function validBars(bars, interval = null){
  return Array.isArray(bars) && bars.length > 1 && bars.every((b,i) =>
    Array.isArray(b) && Number.isSafeInteger(b[0]) && b.length >= 5 &&
    b.slice(1,5).every(validPrice) && b[3] <= Math.min(b[1],b[4]) && Math.max(b[1],b[4]) <= b[2] &&
    (!i || (interval ? b[0]-bars[i-1][0] === interval : b[0] > bars[i-1][0])));
}
function groupBars(minutes, intervalSec){
  const bars = [];
  for(const row of minutes){
    const t = row[0], o = row[1], h = row[2], l = row[3], c = row[4], v = row[5];
    const hasV = Number.isFinite(v) && v >= 0;
    const bucket = Math.floor(t/intervalSec)*intervalSec, b = bars.at(-1);
    if(!b || b[0] !== bucket) bars.push(hasV ? [bucket,o,h,l,c,v] : [bucket,o,h,l,c]);
    else {
      b[2] = Math.max(b[2],h); b[3] = Math.min(b[3],l); b[4] = c;
      if(hasV) b[5] = (Number.isFinite(b[5]) ? b[5] : 0) + v;
    }
  }
  return bars;
}
function group15(minutes){
  return groupBars(minutes, 900);
}
function normalize(c, opts = {}){
  if(!c || ![-1,1].includes(c.dir) || typeof c.sym !== 'string' || !c.sym ||
     !Number.isSafeInteger(c.opened) || !Number.isSafeInteger(c.closed) || c.closed<c.opened ||
     !validPrice(c.avg) || !validPrice(c.exit) || (c.pnl!=null && !Number.isFinite(c.pnl)))
    throw Error('案例缺少方向、时间或价格');
  if(![c.opened,c.closed].every(t=>Math.abs(t)<8e12) || (c.legs!=null &&
      (!Array.isArray(c.legs) || !c.legs.every(l=>l && Number.isSafeInteger(l.t) &&
        l.t>=c.opened && l.t<=c.closed && validPrice(l.price))))) throw Error('成交明细时间或价格无效');
  if(c.source === 'live'){
    if(!/^[A-Z0-9]{2,24}(USDT|BUSD|USDC)$/.test(c.sym)) throw Error('只接受 USDT/BUSD/USDC 合约');
    if(!validPrice(c.qty)) throw Error(c.sym+' 数量缺失');
    const hasMin = validBars(c.minutes,60) && c.minutes[0][0] <= c.opened-900 && c.minutes.at(-1)[0]+60 > c.closed;
    const hasBars15 = validBars(c.bars) && c.bars[0][0] <= Math.floor(c.opened/900)*900 && c.bars.at(-1)[0]+900 > c.closed;
    const allowNoBars = !!opts.allowNoBars || c.barsStatus === 'none';
    if(!hasMin && !hasBars15){
      if(!allowNoBars) throw Error(c.sym+' 行情不连续或未覆盖交易区间');
      return {...c,tf:'15m',barsStatus:'none',id:'live-'+c.sym+'-'+c.opened+'-'+c.dir};
    }
    const out = {...c,tf:'15m',barsStatus:'ready',id:'live-'+c.sym+'-'+c.opened+'-'+c.dir};
    delete out.barsError;
    return out;
  }
  if(c.source === 'trader'){
    const allowTraderNoBars = !!opts.allowNoBars || c.barsStatus === 'none';
    const normId = (typeof c.id === 'string' && c.id.startsWith('tr-'))
      ? c.id
      : ('tr-' + String(c.traderRef?.datasetId || 'ext') + '-' + String(c.traderRef?.tradeId || (c.sym + '-' + c.opened + '-' + c.dir)));
    if(!validBars(c.bars)){
      if(!allowTraderNoBars) throw Error('交易员行情不完整');
      return {...c, id: normId, tf: c.tf || '15m', bars: [], barsStatus: 'none'};
    }
    const out = {...c, id: normId, tf: c.tf || '15m', barsStatus: 'ready'};
    delete out.barsError;
    return out;
  }
  const allowPracticeNoBars = !!opts.allowNoBars || c.barsStatus === 'none';
  if(c.source !== 'practice' || typeof c.id !== 'string' || !c.id.startsWith('pr-'))
    throw Error('练习行情不完整');
  if(!validBars(c.bars)){
    if(!allowPracticeNoBars) throw Error('练习行情不完整');
    return {...c, bars:[], barsStatus:'none'};
  }
  const hasExact = c.bars.some(b=>b[0]===c.opened) && c.bars.some(b=>b[0]===c.closed);
  if(!hasExact) throw Error('练习行情不完整');
  return {...c, barsStatus:'ready'};
}
function _nearestBarIdx(bars, ts){
  if(!Array.isArray(bars) || !bars.length || !Number.isFinite(ts)) return -1;
  let lo = 0, hi = bars.length - 1, hit = -1;
  while(lo <= hi){
    const mid = (lo + hi) >>> 1;
    if(bars[mid][0] === ts) return mid;
    if(bars[mid][0] < ts){ hit = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  if(hit >= 0) return hit;
  return ts >= bars[0][0] - 86400 ? 0 : -1;
}
const _REGIME9_FALLBACK = {
  '上涨趋势': { rgPre: 'up', rgPost: 'up' },
  '上涨转震荡': { rgPre: 'up', rgPost: 'flat' },
  '上涨转下跌': { rgPre: 'up', rgPost: 'down' },
  '震荡趋势': { rgPre: 'flat', rgPost: 'flat' },
  '振荡趋势': { rgPre: 'flat', rgPost: 'flat' },
  '震荡转上涨': { rgPre: 'flat', rgPost: 'up' },
  '震荡转下跌': { rgPre: 'flat', rgPost: 'down' },
  '下跌趋势': { rgPre: 'down', rgPost: 'down' },
  '下跌转震荡': { rgPre: 'down', rgPost: 'flat' },
  '下跌转上涨': { rgPre: 'down', rgPost: 'up' },
};
function _splitRegime9(raw){
  const s = String(raw || '').trim();
  if(!s) return null;
  const reg = root.TagRegistry || (typeof require === 'function' ? (() => { try { return require('./06-tag-registry.js'); } catch { return null; } })() : null);
  if(reg && typeof reg.splitRegime9 === 'function'){
    const out = reg.splitRegime9(s);
    if(out) return out;
  }
  const hit = _REGIME9_FALLBACK[s];
  if(!hit) return null;
  const norm = s === '振荡趋势' ? '震荡趋势' : s;
  return { transition: norm, rgPre: hit.rgPre, rgPost: hit.rgPost, preId: 'rg.pre:' + hit.rgPre, postId: 'rg.post:' + hit.rgPost };
}
function _copyBarPreserveVol(b){
  if(!Array.isArray(b)) return b;
  return (b.length >= 6 && Number.isFinite(b[5]) && b[5] >= 0) ? b.slice(0, 6) : b.slice(0, 5);
}
function fromSessions(sessions){
  const result = [];
  for(const s of sessions || []){
    if(!s || !['完成','爆仓'].includes(s.cond)) continue;
    const isCrypto = s.mode === 'crypto_intraday';
    const hasSingleBars = validBars(s.research?.bars);
    const barsBySym = s.research?.barsBySym && typeof s.research.barsBySym === 'object' ? s.research.barsBySym : null;
    const hasStub = !!(s.research?.featureStub && typeof s.research.featureStub === 'object');
    const hasSpots = Array.isArray(s.missedSpots) && s.missedSpots.length > 0;
    if(!hasSingleBars && !barsBySym && !isCrypto && !hasStub && !hasSpots) continue;
    const regSplit = _splitRegime9(s.regimeTag);
    const regimeTag = regSplit ? regSplit.transition : '';
    const regimePre = regSplit ? regSplit.rgPre : null;
    const regimePost = regSplit ? regSplit.rgPost : null;
    const sessionStart = Number.isFinite(Number(s.startTs)) ? Number(s.startTs) : (hasSingleBars ? s.research.bars[0][0] : null);
    const sessionEnd = Number.isFinite(Number(s.endTs)) ? Number(s.endTs) : (hasSingleBars ? s.research.bars.at(-1)[0] : null);
    const groups = new Map();
    for(const t of s.trades || []){
      if(t.pid == null) continue;
      const tSym = String(t.symbol || s.sym || '').trim();
      const key = isCrypto
        ? [t.pid, tSym, t.entry_ts, t.side].join('-')
        : [t.pid, t.entry_ts, t.side].join('-');
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(t);
    }
    for(const [key,rows] of groups){
      const t = rows[0], end = rows.at(-1);
      if(end.partial || !['多','空'].includes(t.side)) continue;
      const sym = String(t.symbol || s.sym || '').trim();
      if(!sym) continue;
      const tf = String(t.tf || s.tf || '1D').trim();
      const avgPx = Number(t.entry_prices?.[0] ?? t.entries?.[0]?.price ?? t.entry);
      const exitPx = Number(end.exit_price);
      if(!validPrice(avgPx) || !validPrice(exitPx)) continue;
      const rawOpenTs = Number(t.entry_ts);
      const rawCloseTs = Number(end.exit_ts);
      if(!Number.isSafeInteger(rawOpenTs) || !Number.isSafeInteger(rawCloseTs) || rawCloseTs < rawOpenTs) continue;
      const srcBars = (barsBySym && validBars(barsBySym[sym]))
        ? barsBySym[sym]
        : (hasSingleBars ? s.research.bars : null);
      const pnl = rows.reduce((a,r)=>a+(Number(r.pnl_u)||0),0);
      const stopPx = Number(t.origin_stop ?? t.initial_stop ?? t.stop);
      const stopVal = validPrice(stopPx) ? stopPx : null;
      const rawR0 = Number(t.initial_r0 ?? t.r0);
      const plan = stopVal && Number.isFinite(rawR0) && rawR0 > 0 ? rawR0 : null;
      const rVals = rows.map(r=>r.max_r).filter(Number.isFinite);
      const maxR = rVals.length ? Math.max(...rVals) : null;
      const rFinal = (rows.length > 1 && plan > 0)
        ? +(pnl / plan).toFixed(3)
        : (Number.isFinite(end.r_final) ? end.r_final : (plan > 0 ? +(pnl / plan).toFixed(3) : null));
      const dedupeTags = arr => [...new Set((arr || []).map(x => String(x || '').trim()).filter(Boolean))];
      let bestReview = null;
      let bestTagLeg = null;
      let bestTagTs = -1;
      for(const r of rows){
        const revTs = Number(r.review?.updatedAt) || 0;
        if(r.review && (!bestReview || revTs >= (Number(bestReview.updatedAt) || 0))) bestReview = r.review;
        if(revTs > bestTagTs || (!bestTagLeg && !r.partial)){ bestTagTs = revTs; bestTagLeg = r; }
      }
      const refLeg = bestTagLeg || end;
      const readEntry = r => {
        if(!r?.tags || typeof r.tags !== 'object') return [];
        if(Array.isArray(r.tags.entry)) return dedupeTags(r.tags.entry);
        return dedupeTags([...(r.tags.ma||[]), ...(r.tags.kline||[]), ...(r.tags.struct||[]), ...(r.tags.mom||[]), ...(r.tags.custom||[])]);
      };
      const readExit = r => (r?.tags && Array.isArray(r.tags.exit)) ? dedupeTags(r.tags.exit) : [];
      let entryTags = readEntry(refLeg);
      if(!entryTags.length && !bestReview){
        for(const r of rows){ const et = readEntry(r); if(et.length){ entryTags = et; break; } }
      }
      let exitTags = readExit(refLeg);
      if(!exitTags.length && !bestReview){
        for(let k = rows.length - 1; k >= 0; k--){ const xt = readExit(rows[k]); if(xt.length){ exitTags = xt; break; } }
      }
      const marketTags = Array.isArray(t.tags?.market) ? dedupeTags(t.tags.market) : [];
      const tagRefs = Array.isArray(refLeg?.tagRefs) ? refLeg.tagRefs.slice() : undefined;
      const reviewNote = bestReview?.note ? String(bestReview.note).trim().slice(0, 300) : '';
      const reviewUpdatedAt = Number(bestReview?.updatedAt) || 0;
      const posKey = t.pos_key
        ? String(t.pos_key)
        : [t.pid, t.symbol ?? '', t.tf ?? '', t.entry_ts ?? t.entry_time ?? '', t.side ?? ''].join('|');
      const tradeIds = rows.map(r => r.trade_id).filter(Boolean).map(String);
      const exitReason = end.exit_reason || end.reason || '';
      const note = [...new Set([reviewNote, entryTags.join('、'), exitTags.join('、'), exitReason, end.exit_logic].filter(Boolean))].join(' · ');
      const rawLegs = [];
      if(Array.isArray(end.entry_ts_list) && end.entry_ts_list.length && Array.isArray(end.entry_prices)){
        end.entry_ts_list.forEach((time,k)=>{ if(validPrice(end.entry_prices[k])) rawLegs.push({t:Math.round(time),price:end.entry_prices[k],role:k?'加':'开'}); });
      } else if(Array.isArray(end.entries) && end.entries.length){
        end.entries.forEach((e,k)=>{ if(e && validPrice(e.price) && Number.isFinite(e.t)) rawLegs.push({t:Math.round(e.t),price:e.price,role:k?'加':'开'}); });
      } else {
        rawLegs.push({t:rawOpenTs,price:avgPx,role:'开'});
      }
      for(const r of rows){
        if(validPrice(r.exit_price) && Number.isFinite(r.exit_ts)) rawLegs.push({t:Math.round(r.exit_ts),price:r.exit_price,role:r.partial?'减':'平'});
      }
      const tradeStub = s.research?.featureStub?.byTrade?.[posKey] || s.research?.featureStub?.byTrade?.[key] || s.research?.featureStub?.session || null;
      const commonExtras = {
        regimeTag, regimePre, regimePost,
        sessionStart: srcBars ? srcBars[0][0] : sessionStart,
        sessionEnd: srcBars ? srcBars.at(-1)[0] : sessionEnd,
        sessionFlag: !!s.flag,
        ...(tagRefs ? { tagRefs } : {}),
        ...(tradeStub ? { featureStub: tradeStub } : {}),
      };
      if(srcBars){
        let i = srcBars.findIndex(b=>b[0]===rawOpenTs);
        let j = srcBars.findIndex(b=>b[0]===rawCloseTs);
        if(i < 0 && isCrypto) i = _nearestBarIdx(srcBars, rawOpenTs);
        if(j < 0 && isCrypto) j = _nearestBarIdx(srcBars, rawCloseTs);
        if(i < 0 || j < i) continue;
        const opened = srcBars[i][0];
        const closed = srcBars[j][0];
        const legs = rawLegs.map(l=>({...l, t: Math.min(closed, Math.max(opened, l.t))}));
        result.push(normalize({source:'practice',id:'pr-'+s.id+'-'+key,sessionId:s.id,pid:t.pid,posKey,tradeIds,sym,tf,
          opened,closed,rawOpened:rawOpenTs,avg:avgPx,exit:exitPx,
          dir:t.side==='多'?1:-1,stop:stopVal,plan,pnl,rFinal,maxR,
          flagged:!!s.flag,drill:s.drill||'',entryTags,exitTags,marketTags,reviewNote,reviewUpdatedAt,
          exitReason,sessionDd:Number.isFinite(s.ddActual)?s.ddActual:null,
          legs,tag:isCrypto?'加密盲测':'历史练习',cryptoDrill:isCrypto,
          note,...commonExtras,
          bars:srcBars.slice(Math.max(0,i-150),Math.max(i+61,j+8)).map(_copyBarPreserveVol)}));
      } else if(isCrypto || hasStub){
        const legs = rawLegs.map(l=>({...l, t: Math.min(rawCloseTs, Math.max(rawOpenTs, l.t))}));
        result.push(normalize({source:'practice',id:'pr-'+s.id+'-'+key,sessionId:s.id,pid:t.pid,posKey,tradeIds,sym,tf,
          opened:rawOpenTs,closed:rawCloseTs,rawOpened:rawOpenTs,avg:avgPx,exit:exitPx,
          dir:t.side==='多'?1:-1,stop:stopVal,plan,pnl,rFinal,maxR,
          flagged:!!s.flag,drill:s.drill||'',entryTags,exitTags,marketTags,reviewNote,reviewUpdatedAt,
          exitReason,sessionDd:Number.isFinite(s.ddActual)?s.ddActual:null,
          legs,tag:isCrypto?'加密盲测':'历史练习',cryptoDrill:isCrypto,barsStatus:'none',
          note,...commonExtras,
          bars:[]}, { allowNoBars: true }));
      }
    }
    // 同步归集本局补标的「踏空漏单 / 精彩忍手」点位（ID 与 QBankUI.importMissedSpot 一致，天然去重）
    for(const sp of s.missedSpots || []){
      if(!sp || !Number.isFinite(Number(sp.ts))) continue;
      const sym = String(sp.sym || s.sym || '').split('+')[0].trim().toUpperCase();
      const px = Number(sp.price);
      if(!sym || !validPrice(px)) continue;
      const tf = String(sp.tf || s.tf || '1D').trim();
      const rawTs = Math.round(Number(sp.ts));
      const cleanId = String(sp.id || rawTs).replace(/[^a-zA-Z0-9_-]/g, '');
      const id = 'pr-spot-' + s.id + '-' + cleanId;
      const kind = sp.kind === 'good_skip' ? 'good_skip' : 'missed';
      const kindLbl = kind === 'good_skip' ? '精彩忍手' : '踏空漏单';
      const dir = sp.side === '空' ? -1 : 1;
      const srcBars = (barsBySym && validBars(barsBySym[sym]))
        ? barsBySym[sym]
        : (hasSingleBars ? s.research.bars : null);
      const baseSpot = {
        source: 'practice',
        id,
        sessionId: s.id,
        replaySpot: true,
        spotId: sp.id || cleanId,
        spotKind: kind,
        sym,
        tf,
        dir,
        avg: px,
        exit: px,
        stop: null,
        pnl: 0,
        legs: [{ t: rawTs, price: px, role: kind === 'good_skip' ? '忍手' : '漏单' }],
        entryTags: [],
        exitTags: [],
        reviewNote: String(sp.note || '').trim(),
        note: '[' + kindLbl + '] ' + (String(sp.note || '').trim() || (sym + ' ' + tf + ' ' + (dir < 0 ? '空' : '多') + '机会点')),
        tag: kindLbl,
        cryptoDrill: isCrypto,
        regimeTag, regimePre, regimePost,
        sessionStart: srcBars ? srcBars[0][0] : sessionStart,
        sessionEnd: srcBars ? srcBars.at(-1)[0] : sessionEnd,
        sessionFlag: !!s.flag,
      };
      if(srcBars){
        let i = srcBars.findIndex(b => b[0] === rawTs);
        if(i < 0) i = _nearestBarIdx(srcBars, rawTs);
        if(i >= 0){
          const snapTs = srcBars[i][0];
          result.push(normalize({
            ...baseSpot,
            opened: snapTs,
            closed: snapTs,
            rawOpened: rawTs,
            legs: [{ t: snapTs, price: px, role: kind === 'good_skip' ? '忍手' : '漏单' }],
            bars: srcBars.slice(Math.max(0, i - 150), Math.min(srcBars.length, i + 62)).map(_copyBarPreserveVol),
          }));
          continue;
        }
      }
      result.push(normalize({
        ...baseSpot,
        opened: rawTs,
        closed: rawTs,
        rawOpened: rawTs,
        barsStatus: 'none',
        bars: [],
      }, { allowNoBars: true }));
    }
  }
  return result;
}
function fromSessionDecisions(sessions){
  const out = [];
  for(const s of sessions || []){
    if(!s || !['完成','爆仓'].includes(s.cond) || !s.research || !Array.isArray(s.research.decisions)) continue;
    const srcBars = validBars(s.research.bars) ? s.research.bars : null;
    const regSplit = _splitRegime9(s.regimeTag);
    const regimeTag = regSplit ? regSplit.transition : '';
    const regimePre = regSplit ? regSplit.rgPre : null;
    const regimePost = regSplit ? regSplit.rgPost : null;
    const sessionStart = Number.isFinite(Number(s.startTs)) ? Number(s.startTs) : (srcBars ? srcBars[0][0] : null);
    const sessionEnd = Number.isFinite(Number(s.endTs)) ? Number(s.endTs) : (srcBars ? srcBars.at(-1)[0] : null);
    for(const d of s.research.decisions){
      if(!d || !['wait','skip','unsure'].includes(d.choice) || !Number.isFinite(d.barTime)) continue;
      const sym = String(s.sym || '').trim();
      const tf = String(s.tf || '1D').trim();
      if(!sym) continue;
      const i = srcBars ? srcBars.findIndex(b => b[0] === d.barTime) : -1;
      const bars = (srcBars && i >= 3)
        ? srcBars.slice(Math.max(0, i - 150), Math.min(srcBars.length, i + 62)).map(_copyBarPreserveVol)
        : [];
      const decStub = s.research?.featureStub?.byDecision?.[d.id] || null;
      out.push({
        id: 'dec-' + s.id + '-' + String(d.id || d.barTime),
        source: 'practice_decision',
        choice: d.choice === 'unsure' ? 'skip' : d.choice,
        sessionId: s.id,
        sym, tf,
        t0: d.barTime,
        dir: d.side === '空' ? -1 : 1,
        entryPx: Number(d.reference?.price) || (srcBars && i >= 0 ? srcBars[i][4] : null),
        stop: Number(d.reference?.stop) || null,
        reason: d.reason || '',
        reasonTag: d.reasonTag || '',
        note: [d.reason, d.condition ? '等:' + d.condition : '', d.note].filter(Boolean).join(' · '),
        entryTags: Array.isArray(d.tags?.entry) ? d.tags.entry.slice() : [],
        marketTags: Array.isArray(d.tags?.market) ? d.tags.market.slice() : [],
        tagRefs: Array.isArray(d.tagRefs) ? d.tagRefs.slice() : undefined,
        flagged: !!s.flag,
        regimeTag, regimePre, regimePost,
        sessionStart, sessionEnd,
        outcomes: Array.isArray(d.outcomes) ? d.outcomes : [],
        bars,
        barsStatus: bars.length > 1 ? 'ready' : 'none',
        ...(decStub ? { featureStub: decStub } : {}),
      });
    }
  }
  return out;
}
// Never use a retrospective fill average. Remove the incomplete entry minute and
// start at the next minute open. The first post-entry 15m bar may be shorter.
function exercise(c){
  if(c.source==='live'){
    if(Array.isArray(c.minutes) && c.minutes.length){
      const start = Math.floor(c.opened/60)*60+60;
      const partial = Math.floor(start/900)*900;
      const past = group15(c.minutes.filter(b=>b[0]<partial));
      const future = group15(c.minutes.filter(b=>b[0]>=start)).slice(0,96);
      if(future.length<96 || past.length<2) throw Error('练习需要入场后 96 根行情');
      return {past,future,entry:future[0][1],start,dir:c.dir};
    }
    const entryBucket = Math.floor(c.opened/900)*900;
    const past = (c.bars||[]).filter(b=>b[0]<entryBucket);
    const future = (c.bars||[]).filter(b=>b[0]>=entryBucket+900).slice(0,96);
    if(future.length<1 || past.length<2) throw Error('练习需要入场前后有效 15 分钟行情');
    return {past,future,entry:future[0][1],start:entryBucket+900,dir:c.dir};
  }
  const i = c.bars.findIndex(b=>b[0]===c.opened);
  const future = c.bars.slice(i+1,i+61);
  if(i<1 || future.length<1) throw Error('缺少可供重练的后续 K 线');
  return {past:c.bars.slice(0,i+1),future,entry:c.bars[i][4],start:c.opened,dir:c.dir};
}
function plan(path,{equity,pct,stop,fee,limit,key=null}){
  const {entry,dir} = path;
  if(![entry,equity,stop,pct,limit].every(validPrice) || pct>100 || !(dir*(entry-stop)>0))
    throw Error('请填写有效的资金、风险比例和回吐上限。多单止损须低于入场价，空单相反。');
  if(!Number.isFinite(fee) || fee<0 || fee>=100) throw Error('请检查双边成本百分比');
  if(key!==null && (!validPrice(key) || dir*(key-entry)<=0)) throw Error('关键位应在盈利方向');
  const risk=equity*pct/100, cost=entry*fee/100, qty=risk/(Math.abs(entry-stop)+cost);
  if(![risk,qty,qty*entry].every(validPrice)) throw Error('请检查数值范围');
  return {entry,dir,equity,stop,pct,risk,fee,cost,qty,limit,key};
}
function begin(p){
  return {p,i:0,stop:p.stop,left:1,realized:0,peak:0,price:p.entry,events:[],breaches:0};
}
function metrics(s){
  const {p,left,price,stop,realized}=s;
  const pnl = realized + left*p.qty*(price-p.entry)*p.dir - p.qty*p.cost;
  const toStop = Math.max(0,(price-stop)*p.dir)*p.qty*left;
  const back = Math.max(0,s.peak-pnl);
  return {pnl,toStop,back,projected:back+toStop,over:back+toStop>p.limit*p.risk+1e-8};
}
function tighten(s,price){
  if(!s.left || !validPrice(price) || (price-s.stop)*s.p.dir <= 0 || (s.price-price)*s.p.dir<=0)
    throw Error('保护位只能收紧，且不能越过当前价');
  s.stop=price;
  s.events.push({i:s.i,action:'收紧保护',price});
}
function close(s,fraction,price,action){
  const size=s.left*fraction;
  s.realized+=size*s.p.qty*(price-s.p.entry)*s.p.dir;
  s.left-=size;
  s.price=price;
  s.events.push({i:s.i,action,price,size});
}
// Decisions are made on a closed bar. Both arms execute at the next open.
// A gap beyond a standing stop takes priority, then intrabar protective orders.
function step(s,path,action='hold'){
  if(!s.left || s.i>=path.future.length) return;
  const {dir,entry}=s.p;
  const [,open,high,low,last]=path.future[s.i++];
  if((open-s.stop)*dir<=0) close(s,1,open,'跳空越过保护');
  else if(action==='exit') close(s,1,open,'次开退出');
  else if(action==='half' || action==='ruleHalf'){
    close(s,.5,open,'次开减半');
    if(action==='ruleHalf'){
      s.stop=entry;
      if((open-entry)*dir<=0) close(s,1,open,'开盘已越过成本');
    }
  }
  if(s.left){
    if(dir===1 ? low<=s.stop : high>=s.stop) close(s,1,s.stop,'保护触发');
    else if(s.i===path.future.length) close(s,1,last,'到期收盘结算');
    else s.price=last;
  }
  s.peak=Math.max(s.peak,metrics(s).pnl);
  if(s.left && metrics(s).over) s.breaches++;
}
function benchmark(p,path){
  const s=begin(p);
  let next='hold';
  while(s.left && s.i<path.future.length){
    step(s,path,next);
    next='hold';
    if(!s.left) break;
    if(s.left===1){
      if(metrics(s).pnl>=1.5*p.risk || (p.key!==null && (s.price-p.key)*p.dir>=0)) next='ruleHalf';
    }else{
      const firstFull=path.start>path.future[0][0]?1:0;
      const prev=path.future.slice(Math.max(firstFull,s.i-3),s.i-1);
      if(prev.length===2 && prev.every(b=>p.dir===1?s.price<b[3]:s.price>b[2])) next='exit';
    }
  }
  return s;
}
const api={validBars,groupBars,group15,normalize,fromSessions,fromSessionDecisions,splitRegime9:_splitRegime9,exercise,plan,begin,metrics,tighten,step,benchmark};
root.HoldingCore=api;
if(typeof module!=='undefined') module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
