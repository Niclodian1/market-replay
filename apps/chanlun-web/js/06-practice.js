// Practice decisions, evidence, and review. Future bars are attached only at the reveal boundary.
const PR_CHOICES={buy:'买入',wait:'等待',skip:'放弃机会',unsure:'不确定'};
const PR_COHORTS={random:'随机新题',special:'专项',repeat:'重练',legacy:'旧版',mixed:'包含已练区间'};
const prEl=id=>document.getElementById(id);
const prEscape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const prNumber=(v,n=1)=>Number.isFinite(v)?v.toFixed(n):'—';
const prTime=(v,tf)=>Number.isFinite(v)&&Math.abs(v)<8.64e12 ? new Date(v*1000).toISOString().slice(0,(tf==='1D'||tf==='1W')?10:16).replace('T',' ') : '—';
let prDraft=null, prPick=null, prSuppressPick=0;
const prChartPicking=()=>prPick!==null||Date.now()<prSuppressPick;
function prBars(from=-Infinity,to=Infinity,opts){
  const byAvail = !!(opts && opts.byAvail);
  const tailLimit = Number.isFinite(opts?.tailLimit) && opts.tailLimit > 0 ? Math.floor(opts.tailLimit) : 0;
  const availOf = ts => (byAvail && typeof barAvailTs === 'function') ? barAvailTs(ts) : ts;
  const level=L(), candles=level.candles||[], len=candles.length, result=[];
  if(!len) return result;
  let lo=0, hi=len;
  if(Number.isFinite(from)){
    while(lo<hi){ const mid=(lo+hi)>>>1; if(candles[mid][0]<from) lo=mid+1; else hi=mid; }
  }
  let end=len;
  if(Number.isFinite(to)){
    let l2=lo, r2=len;
    while(l2<r2){ const mid=(l2+r2)>>>1; if(availOf(candles[mid][0])<=to) l2=mid+1; else r2=mid; }
    end=l2;
  }
  const start = tailLimit ? Math.max(lo, end - tailLimit) : lo;
  for(let i=start;i<end;i++){
    const b=candles[i];
    const high=Math.max(b[2],b[3]),low=Math.min(b[2],b[3]);
    const clamp=v=>Math.max(low,Math.min(high,v));
    const vol=level.volume?.[i];
    result.push([b[0],clamp(b[1]),high,low,clamp(b[4]),Number.isFinite(vol)&&vol>=0?vol:null]);
  }
  return result;
}
function prBegin(rep, drill, avoid){
  const visible=prBars(-Infinity,replayT,{byAvail:true,tailLimit:TR.LOOKBACK+1});
  const meta=DATA.meta;
  const prior=PracticeStore.list().find(s=>s.sym===TR.sym&&s.tf===TR.tf&&Number.isFinite(s.startTs)
    &&s.startTs>=visible[0]?.[0] && s.startTs<=TR.startTs);
  const mode=rep?.mode||(prEl('prMode')?.value||'classic');
  TR.research={ schema:2, mode, cohort:rep?'repeat':drill?'special':prior?'mixed':'random',
    repeatOf:rep?.id??null, rule:(rep?.rule||prEl('prRule')?.value.trim()||'MA20-v1').slice(0,80),
    selection:{ drill:drill||null, avoidRecent:avoid, candidateSource:'free_replay' },
    market:Object.entries(MARKET_GROUPS).find(([,ss])=>ss.includes(TR.sym))?.[0]||null,
    data:{symbol:meta.symbol,source:meta.source??null,updated:meta.updated??meta.generatedAt??meta.generated_at??null,
      session:meta.session??meta.exchangeTimezone??null, timestampBasis:'UTC epoch seconds', adjustment:meta.adjustment??null},
    visibleFrom:visible[0]?.[0]??TR.startTs, visibleThrough:replayT, bars:visible, decisions:[], events:[] };
  TR.archiveId=Math.max(Date.now(),(PracticeStore.list(true)[0]?.id||0)+1);
  PracticeStore.active(TR.archiveId);
  prCheckpoint();
}
let _prCkTimer = null, _prCkDirty = false;
function prFlushCheckpoint(){
  if (_prCkTimer){ clearTimeout(_prCkTimer); _prCkTimer = null; }
  if (!_prCkDirty) return;
  _prCkDirty = false;
  if (!trLocked() || !TR.research) return;
  PracticeStore.put(trSessionRow('进行中'), { silent: true });
}
if (typeof window !== 'undefined'){
  window.addEventListener('pagehide', prFlushCheckpoint);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') prFlushCheckpoint(); });
}
function prCheckpoint(opts){
  if(!trLocked()||!TR.research||replayT==null)return;
  const r=TR.research;
  if(r.visibleThrough!==replayT){
    if(replayT>r.visibleThrough){
      const lastCaptured = r.bars.length ? r.bars[r.bars.length - 1][0] : -Infinity;
      let fastDone = false;
      const level = L(), candles = level?.candles;
      if (candles && candles.length){
        let idx = r._lastBarIdx;
        if (idx == null || idx < 0 || idx >= candles.length || candles[idx][0] !== lastCaptured){
          let lo = 0, hi = candles.length - 1, hit = -1;
          while (lo <= hi){
            const mid = (lo + hi) >>> 1;
            if (candles[mid][0] <= lastCaptured){ hit = mid; lo = mid + 1; } else hi = mid - 1;
          }
          idx = hit;
        }
        const isW = typeof activeTF !== 'undefined' && activeTF === '1W';
        for (let ni = idx + 1; ni < candles.length; ni++){
          const b = candles[ni];
          const av = isW && typeof barAvailTs === 'function' ? barAvailTs(b[0]) : b[0];
          if (av > replayT) break;
          const high = Math.max(b[2], b[3]), low = Math.min(b[2], b[3]);
          const clamp = v => Math.max(low, Math.min(high, v));
          const vol = level.volume?.[ni];
          r.bars.push([b[0], clamp(b[1]), high, low, clamp(b[4]), Number.isFinite(vol) && vol >= 0 ? vol : null]);
          idx = ni;
        }
        r._lastBarIdx = idx;
        fastDone = true;
      }
      if (!fastDone) r.bars.push(...prBars(lastCaptured + 1, replayT, { byAvail: true }));
    }
    r.visibleThrough=replayT;
  }
  if (opts && opts.throttle){
    _prCkDirty = true;
    if (!_prCkTimer) _prCkTimer = setTimeout(prFlushCheckpoint, 600);
    return;
  }
  if (_prCkTimer){ clearTimeout(_prCkTimer); _prCkTimer = null; }
  _prCkDirty = false;
  PracticeStore.put(trSessionRow('进行中'));
}
function prVisibleContext(){
  return {
    view: typeof activeView !== 'undefined' ? activeView : 'raw',
    stroke: typeof strokeStd !== 'undefined' ? strokeStd : 'new',
    pivot: typeof pivotMode !== 'undefined' ? pivotMode : 'seg',
    layers: typeof layers !== 'undefined' ? { ...layers } : {},
    maPeriods: prEl('maPeriods')?.value || '',
    overlays: [...document.querySelectorAll('button.active[data-ov]')].map(el => el.dataset.ov),
    algorithmMarkers: {
      maBreakout: prEl('cover67IndicatorToggle')?.getAttribute('aria-pressed') === 'true',
      macd3Seg: typeof MACD3SEG !== 'undefined' && !!MACD3SEG.on,
    },
  };
}
function prDefaultStop(bar,side,entry=bar.close){
  const stop=side==='空'?bar.high:bar.low;
  return stop>0&&(side==='空'?stop>entry:stop<entry)?stop:null;
}
function prEvent(action,pos,detail={}){
  if(!trLocked()||!TR.research)return;
  TR.research.events.push({action,positionId:pos.id,opportunityId:pos.opportunityId??null,
    barTime:replayT??TR.research.visibleThrough,step:TR.step,recordedAt:Date.now(),...detail});
}
function prAddDecision(choice, data, bar, side, entry, stop){
  const r=TR.research;
  const id=String(TR.archiveId)+'-'+(r.decisions.length+1);
  const last=data.parent ? PracticeCore.opportunityRows({research:r}).find(d=>d.opportunityId===data.parent&&d.choice==='wait') : null;
  const snapshot=r.bars.slice();
  const lastCaptured = snapshot.length ? snapshot[snapshot.length - 1][0] : -Infinity;
  if(bar.time>lastCaptured)snapshot.push(...prBars(lastCaptured+1,bar.time));
  const i=snapshot.findIndex(b=>b[0]===bar.time);
  const d={id,opportunityId:last?.opportunityId||id,previousDecisionId:last?.id??null,
    choice,side,barTime:bar.time,recordedAt:Date.now(),step:TR.step,
    reason:data.reason,reasonTag:data.reasonTag||null,note:data.note||null,kind:data.kind||null,condition:data.condition||null,invalid:data.invalid||null,
    confidence:data.confidence||null, anchors:data.anchors||{}, quick:data.quick||null,
    tags:{
      market: ltSelected('market'),
      entry: ltSelected('entry'),
      ma: ltSelected('entry', 'ma'),
      kline: ltSelected('entry', 'kline'),
      struct: ltSelected('entry', 'struct'),
      mom: ltSelected('entry', 'mom'),
      pattern: [],
    },
    visible:{through:bar.time,from:r.visibleFrom,revealed:false,...prVisibleContext()},
    rule:r.rule,features:PracticeCore.features(snapshot,i,data.anchors),
    reference:{price:entry,stop, basis:data.basis||'signal_close_and_extreme'}};
  r.decisions.push(d);
  try {
    const dec = choice === 'buy' ? (side === '空' ? 'short' : 'long') : (choice === 'wait' ? 'wait' : 'skip');
    window.MirrorDrawer?.notifyDecisionCommit?.({
      decision: dec,
      sym: typeof currentSym !== 'undefined' ? currentSym : '',
      tf: typeof activeTF !== 'undefined' ? activeTF : '1D',
      t0: bar?.time ?? null,
      mode: 'practice',
    });
  } catch {}
  return d;
}
function prRecordOrder(pos, bar, details, logic){
  if(!trLocked()||!TR.research)return;
  const leg=pos.entries[0];
  const d=prAddDecision('buy',details||{reason:logic,basis:'practice_order'},bar,pos.side,leg.price,pos.initialStop);
  pos.opportunityId=d.opportunityId;
  d.positionId=pos.id;
  prEvent('open',pos,{price:leg.price,initialStop:pos.initialStop,capital:leg.capital,leverage:leg.leverage,reason:logic});
}
function prFinish(){
  const r=TR.research;
  if(!r)return;
  // The reveal is about to expose the answers. No other call supplies future bars.
  const cutoff=replayT??r.visibleThrough;
  const latest=r.decisions.reduce((a,d)=>Math.max(a,d.barTime),0);
  const after=latest ? prBars(latest+1).slice(0,60) : [];
  const end=Math.max(cutoff,after.at(-1)?.[0]||0);
  const extra=prBars(r.bars.at(-1)?.[0]+1||r.visibleFrom,end);
  r.bars.push(...extra);
  r.visibleThrough=cutoff;
  r.resultsThrough=r.bars.at(-1)?.[0]??cutoff;
  r.revealedAt=Date.now();
  for(const d of r.decisions){
    d.outcomes=PracticeCore.outcomes(r.bars,d.barTime,d.reference.price,d.reference.stop,d.side);
  }
}
function prCloseDecision(){
  prDraft=null;prPick=null;
  const d=prEl('practiceDecision');
  if(d)d.hidden=true;
  if(prEl('practicePickHint'))prEl('practicePickHint').hidden=true;
}
function prOpenDecision(){
  if(!trLocked()||!TR.research)return;
  if(prDraft)return;
  const b=curBar();
  if(!b)return;
  prDraft={barTime:b.time,anchors:{}};
  const form=prEl('practiceDecisionForm');
  form.reset();
  prEl('prSide').value=prEl('jSide').value;
  const waits=PracticeCore.opportunityRows({research:TR.research}).filter(d=>d.choice==='wait');
  prEl('prParent').replaceChildren(new Option('新机会',''),...waits.map(d=>new Option(
    trLabel(d.barTime)+' · '+d.reason.slice(0,26),d.opportunityId)));
  prEl('prDecisionTime').textContent=trLabel(b.time);
  prEl('prDecisionError').textContent='';
  prEl('practiceDecision').hidden=false;
  prRenderAnchors();
  prDecisionFields();
  prEl('prChoice').focus();
}
function prRenderAnchors(){
  if(!prDraft)return;
  prEl('prAnchorText').textContent=['start','end','level'].map((k,i)=>{
    const v=prDraft.anchors[k], label=['起','止','关键'][i];
    return v==null ? label+' —' : label+' '+trLabel(typeof v==='object'?v.time:v)+(k==='level'?' @ '+prNumber(v.price,4):'');
  }).join(' · ');
}
function prStartPick(key){
  if(!prDraft||!trLocked())return;
  prPick=key;
  if(activeView!=='raw')setView('raw');
  if(typeof drawingMgr!=='undefined'&&drawingMgr){drawingMgr.setTool(null);paintDrawButtons('none');}
  if(typeof window.StructureAnnotator?.cancelTool==='function')window.StructureAnnotator.cancelTool(false);
  prEl('practiceDecision').hidden=true;
  prEl('practicePickHint').hidden=false;
  prEl('practicePickHint').textContent='请点图上已显示的原始 K 线；Esc 取消选点。';
}
function prAcceptPoint(param){
  if(!prPick||!prDraft||!trLocked()||!Number.isFinite(param.time))return;
  const b=TR.research.bars.find(b=>b[0]===param.time);
  if(!b||b[0]>prDraft.barTime||(prPick!=='level'&&b[0]>=prDraft.barTime)){
    prEl('practicePickHint').textContent='请选当前判断之前的 K 线；Esc 取消选点。';return;
  }
  const p=param.point?candleSeries.coordinateToPrice(param.point.y):null;
  prDraft.anchors[prPick]=prPick==='level'?{time:b[0],price:Number.isFinite(p)&&p>0?p:b[4]}:b[0];
  prEndPick();
  prSuppressPick=Date.now()+160;
  prRenderAnchors();
}
function prEndPick(){
  prPick=null;
  prEl('practicePickHint').hidden=true;
  prEl('practiceDecision').hidden=false;
  prEl('prDecisionError').textContent='';
}
function prSubmitDecision(event){
  event.preventDefault();
  if(!prDraft||!trLocked()||curBar()?.time!==prDraft.barTime){prCloseDecision();return;}
  const value=id=>prEl(id).value.trim(), choice=value('prChoice'), side=value('prSide');
  const data={reason:[value('prReason'),value('prNote')].filter(Boolean).join(' · '),reasonTag:value('prReason'),note:value('prNote'),kind:value('prKind'),parent:value('prParent'),
    condition:value('prCondition'),invalid:value('prInvalid'),confidence:value('prConfidence'),anchors:{...prDraft.anchors}};
  const error=msg=>{prEl('prDecisionError').textContent=msg;};
  if(!data.reason&&choice!=='unsure')return error('请选一个主要理由，或写一句说明。');
  if(choice==='wait'&&!data.condition)return error('请填写等到什么条件再决定。');
  if(choice==='buy'&&!data.invalid)data.invalid=side==='空'?'价格触及当前 K 线高点':'价格触及当前 K 线低点';
  const parent=TR.research.decisions.find(d=>d.opportunityId===data.parent);
  if(parent&&parent.side!==side)return error('延续等待时请保持原方向，或另记为新机会。');
  const a=data.anchors;
  if((a.start==null)!==(a.end==null)||a.start>a.end)return error('请成对选择顺序正确的区间起止。');
  const bar=curBar(), stop=prDefaultStop(bar,side);
  if(choice==='buy'){
    if(stop==null)return error('此 K 线没有有效的初始止损距离。');
    if(!openJournalPosition({ details:data, side, entry:bar.close, stop,
      onError:error, logic:combineEntryLogic(selectedLogicTags(),data.reason) }))return;
  }else{
    prAddDecision(choice,data,bar,side,bar.close,stop);
    prCheckpoint();
  }
  prCloseDecision();updateTrainerUI();
}
// 买入时在弹窗内直接选入场信号/形态(与快速下单条共用同一组标签; 旧右侧表单已隐藏)
function prRenderSignals(){
  const box=prEl('prSignals'); if(!box)return;
  const buy=prEl('prChoice').value==='buy';
  box.hidden=!buy; if(!buy)return;
  const row=(cat,label)=>`<div class="pr-sig-row"><span>${label}</span>`+[...document.querySelectorAll(`#jLogicTags .logic-tag[data-cat="${cat}"]`)]
    .map(b=>`<button type="button" class="qo-chip${b.classList.contains('active')?' on':''}" data-pr-sig="${prEscape(b.dataset.val)}" data-cat="${cat}">${prEscape(b.dataset.val)}</button>`).join('')+'</div>';
  box.innerHTML=row('entry','入场信号 ≥1')+row('pattern','形态');
}
function prDecisionFields(){
  const choice=prEl('prChoice').value, side=prEl('prSide').value, buy=choice==='buy';
  prRenderSignals();
  prEl('prSubmit').textContent=buy?'保存并开仓':'锁定判断';
  prEl('prCondition').required=choice==='wait';
  const b=curBar();
  prEl('prDecisionHint').textContent=buy&&b ? '按原始 K 线收盘 '+prNumber(b.close,4)+' 入场 · 初始止损 '+
    prNumber(prDefaultStop(b,side),4)+' · 保证金/杠杆沿用快速下单设置；在下方选入场信号（至少 1 个）。'
    : '保存后保留当时判断，揭示答案后再计算假设结果。';
}
function prPathText(p){
  if(!p)return '无有效初始止损';
  if(!p.resolved)return '未完成（已观察 '+prNumber(p.observed,0)+' 根）';
  const interval=(xs,digits,suffix)=>prNumber(xs?.[0],digits)+
    (p.ambiguous?'～'+prNumber(xs?.[1],digits):'')+suffix;
  return (p.stopBars==null?'未止损':'第 '+prNumber(p.stopBars,0)+' 根触发止损')+
    ' · '+interval(p.mfePct,1,'%')+' / '+interval(p.mfeR,2,'R');
}
function prSessionReview(s){
  const r=s.research;
  if(!r)return '<p class="note">旧版练习：可查看交易；缺少当时的完整判断和价格路径。</p>';
  const decisions=r.decisions||[], events=r.events||[];
  const parts=decisions.map(d=>{
    return '<li><b>'+prEscape(PR_CHOICES[d.choice]||d.choice)+'</b> · '+prEscape(prTime(d.barTime,s.tf))+
      ' · '+prEscape(d.side)+' · '+prEscape(d.reason||'未填写')+
      (d.previousDecisionId?' · 延续等待':'')+
      (d.condition?' · 等待：'+prEscape(d.condition):'')+(d.invalid?' · 失效：'+prEscape(d.invalid):'')+
      (d.features?.range?' · 整理 '+prNumber(d.features.range.bars,0)+' 根':'')+
      ' · 初始止损 '+prNumber(d.reference?.stop,4)+
      '<div>'+((d.outcomes||[]).map(p=>p.horizon+' 根：'+prPathText(p)).join(' ｜ ')||'未评估')+'</div></li>';
  }).join('');
  const eventText=events.map(e=>'<li>'+prEscape(prTime(e.barTime,s.tf))+' · '+
    prEscape(({open:'开仓',add:'加仓',exit:'平仓',stop_change:'调整止损'})[e.action]||e.action)+
    ' · 持仓 #'+prNumber(e.positionId,0)+(e.action==='stop_change'?' · '+prNumber(e.from,4)+' → '+prNumber(e.to,4):'')+
    (e.reason?' · '+prEscape(e.reason):'')+'</li>').join('');
  return '<details class="pr-review"><summary>本局复盘 · '+decisions.length+' 次判断 / '+PracticeCore.opportunityRows(s).length+' 个机会 · '+
    prEscape(PR_COHORTS[r.cohort]||r.cohort)+' · '+prEscape(r.rule)+'</summary>'+
    '<div class="note">按原始入场和止损评估。未开仓项是假设结果；区间表示同一根 K 线内先后未知。</div>'+
    (parts?'<ul>'+parts+'</ul>':'<p class="note">没有记录判断。</p>')+
    (eventText?'<details><summary>实际操作时间线</summary><ul>'+eventText+'</ul></details>':'')+'</details>';
}
function prComparablePairs(rows){
  // 优先委托 RetrievalCore 统一因果相似口径；未懒加载 qbank 或无 K 线时优雅回退轻量 4 维特征
  const ref=rows.filter(r=>r.d.choice==='buy'&&r.d.features).slice(-24).reverse();
  const other=rows.filter(r=>['wait','skip'].includes(r.d.choice)&&r.d.features);
  const key=r=>[r.s.sym,r.s.tf,r.s.research.rule,r.d.side,r.d.kind||''].join('|');
  const parts=f=>[f.bodyATR,f.closeInRange,f.ma?.[20]?.distanceATR,f.recent20?.closeInRange];
  const RC=typeof window!=='undefined'?window.RetrievalCore:null;
  const descCache=new Map();
  const descOf=r=>{
    if(!RC||typeof RC.extractQueryDescriptor!=='function')return null;
    const ck=r.s.id+':'+r.d.id;
    if(descCache.has(ck))return descCache.get(ck);
    const bars=Array.isArray(r.s.research?.bars)?r.s.research.bars:null;
    let desc=null;
    if(bars&&bars.length>=8){
      const idx=bars.findIndex(b=>b[0]===r.d.barTime);
      if(idx>=4)desc=RC.extractQueryDescriptor(bars,idx,{tf:r.s.tf,sym:r.s.sym,dir:r.d.side==='空'?-1:1});
    } else if(r.s.research?.featureStub?.byDecision?.[r.d.id]&&typeof RC.descriptorFromStub==='function'){
      desc=RC.descriptorFromStub(r.s.research.featureStub.byDecision[r.d.id],{tf:r.s.tf,t0:r.d.barTime,dir:r.d.side==='空'?-1:1});
    }
    descCache.set(ck,desc);
    return desc;
  };
  const used=new Set(), pairs=[];
  for(const a of ref){
    const da=descOf(a);
    let best=null, bestRank=-Infinity;
    for(const b of other){
      if(used.has(b.d.id)||a.d.barTime===b.d.barTime||key(a)!==key(b))continue;
      if(da){
        const db=descOf(b);
        if(db){
          const sc=RC.scorePair(da,db,{useDtw:true,skipDiffAlerts:true});
          if(sc&&sc.raw>=0.58&&sc.raw>bestRank){best=b;bestRank=sc.raw;}
          continue;
        }
      }
      const x=parts(a.d.features), y=parts(b.d.features), diffs=x.map((v,i)=>
        Number.isFinite(v)&&Number.isFinite(y[i])?Math.abs(v-y[i]):null).filter(v=>v!=null);
      if(diffs.length<3)continue;
      const dist=diffs.reduce((n,v)=>n+v,0)/diffs.length;
      if(dist<=0.65){
        const rank=1-dist;
        if(rank>bestRank){best=b;bestRank=rank;}
      }
    }
    if(best){pairs.push([a,best]);used.add(best.d.id);}
    if(pairs.length===3)break;
  }
  return pairs;
}
function prRenderBatch(){
  const root=prEl('practiceBatchResults');
  if(!root)return;
  const list=PracticeStore.list();
  for(const [id,items] of [
    ['prFilterSym',list.filter(s=>s.research).map(s=>s.sym)],
    ['prFilterTF',list.filter(s=>s.research).map(s=>s.tf)],
    ['prFilterRule',list.map(s=>s.research?.rule)],
    ['prFilterKind',list.flatMap(s=>(s.research?.decisions||[]).map(d=>d.kind))],
  ]){
    const sel=prEl(id),v=sel.value;
    const opts=[...new Set(items.filter(x=>typeof x==='string'&&x))].sort();
    sel.replaceChildren(new Option('全部',''),...opts.map(x=>new Option(x,x)));
    if(opts.includes(v))sel.value=v;
  }
  const h=+prEl('prFilterHorizon').value;
  const filters={cohort:prEl('prFilterCohort').value,sym:prEl('prFilterSym').value,tf:prEl('prFilterTF').value,
    rule:prEl('prFilterRule').value,kind:prEl('prFilterKind').value};
  const rows=PracticeCore.batchRows(list,h,filters);
  if(!rows.length){root.textContent='这个筛选条件下还没有已揭示的判断。';return;}
  const median=xs=>{
    const s=[...xs].sort((a,b)=>a-b), i=Math.floor(s.length/2);
    return !s.length?null : s.length%2?s[i]:(s[i-1]+s[i])/2;
  };
  const pct=(n,d)=>d?prNumber(n/d*100)+'%':'—';
  const groups=new Map();
  for(const row of rows){
    const {s,d}=row;
    const key=JSON.stringify([s.sym,s.tf,s.research.rule,d.choice]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  const compareLine=({s,d,path})=>prEscape(prTime(d.barTime,s.tf))+' · '+prEscape(PR_CHOICES[d.choice])+
    ' · '+prEscape(d.reason)+' · 实体 '+prNumber(d.features.bodyATR,2)+' ATR / MA20 距离 '+
    prNumber(d.features.ma?.[20]?.distanceATR,2)+' ATR · '+prPathText(path);
  const pairs=prComparablePairs(rows);
  root.innerHTML='<div class="note">同品种、周期、规则和同一入场点去重；相邻机会仍可能相关。最大运行盈利按保守值统计。等待、放弃和不确定显示假设结果。</div>'+
    '<div class="pr-table"><table><thead><tr><th>品种 / 周期 / 规则</th><th>判断</th><th>已评估 / 机会</th><th>止损率</th><th>最大运行盈利中位</th><th>先达 2R / 3R / 5R</th></tr></thead><tbody>'+
    [...groups].map(([key,rs])=>{
      const [sym,tf,rule,choice]=JSON.parse(key), ps=rs.map(r=>r.path).filter(p=>p?.resolved);
      return '<tr><td>'+prEscape([sym,tf,rule].join(' / '))+'</td><td>'+prEscape(PR_CHOICES[choice]||choice)+'</td><td>'+
        ps.length+' / '+rs.length+'</td><td>'+pct(ps.filter(p=>p.stopBars!=null).length,ps.length)+'</td><td>'+
        (ps.length?prNumber(median(ps.map(p=>p.mfePct[0])))+'% / '+prNumber(median(ps.map(p=>p.mfeR[0])),2)+'R':'—')+'</td><td>'+
        [2,3,5].map(r=>pct(ps.filter(p=>p.targets.some(t=>t.r===r&&t.certain)).length,ps.length)).join(' / ')+'</td></tr>';
    }).join('')+'</tbody></table></div>'+
    (pairs.length?'<details class="pr-review"><summary>相似案例对照</summary><p class="note">同品种、周期、规则与机会类型内，按当时因果形态与结构寻找相似的买入和等待／放弃。</p><ul>'+
      pairs.map(([a,b],pi)=>'<li>'+compareLine(a)+'<br>'+compareLine(b)+' <button type="button" class="btn btn-ghost" style="padding:1px 6px;font-size:11px;margin-top:3px" data-pr-mirror-pair="'+pi+'">🪞 历史镜像对照</button></li>').join('')+'</ul></details>':'')+
    '<details class="pr-review"><summary>近期判断（按时间取最近 12 条）</summary><ul>'+
    rows.slice(-12).reverse().map(({s,d,path})=>'<li>'+prEscape(s.sym)+' · '+prEscape(PR_CHOICES[d.choice])+' · '+
      prEscape(d.reason)+' · '+prPathText(path)+'</li>').join('')+'</ul></details>';
  root.querySelectorAll('[data-pr-mirror-pair]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const pair=pairs[Number(btn.dataset.prMirrorPair)];
      if(!pair)return;
      const a=pair[0], bars=Array.isArray(a.s.research?.bars)?a.s.research.bars:[];
      const idx=bars.findIndex(b=>b[0]===a.d.barTime);
      const slice=idx>=3?bars.slice(Math.max(0,idx-180),idx+1):[];
      try{
        if(typeof LazyFeatures!=='undefined')await LazyFeatures.ensure('qbank');
        window.MirrorDrawer?.open?.({
          mode:'practice', sym:a.s.sym, tf:a.s.tf, bars:slice,
          barIdx:Math.max(0,slice.length-1), t0:a.d.barTime,
          dir:a.d.side==='空'?-1:1, blind:false, revealed:true, autoRun:true,
        });
      }catch{}
    });
  });
}
function prExport(){
  if(trLocked())return;
  const tagCatalog=window.TagStore?.getStoredCatalogForSync?.()||window.TagStore?.getCatalog?.()||null;
  const json={format:'opportunity-practice-v2',exported_at:new Date().toISOString(),schema:2,sessions:PracticeStore.list(true),...(tagCatalog?{tagCatalog}:{})};
  const url=URL.createObjectURL(new Blob([JSON.stringify(json,null,2)],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=url;a.download='practice-research-'+new Date().toISOString().slice(0,10)+'.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function prReadImport(doc){
  const decode=v=>typeof v==='string'?JSON.parse(v):v;
  const source=doc?.format==='opportunity-practice-v2'?doc.sessions:
    doc?.format==='opportunity-practice-v1'?decode(doc.payload?.local?.chan_trainer_sessions_v1):
    Array.isArray(doc)?doc:null;
  if(!Array.isArray(source)||!source.length)throw new Error('没有找到练习局；请选择练习工作区或练习研究 JSON。');
  const num=v=>typeof v==='number'&&Number.isFinite(v)?v:0;
  const str=v=>typeof v==='string'?v:'';
  const arr=v=>Array.isArray(v)?v:[];
  return source.map(s=>{
    if(!s||!Number.isSafeInteger(s.id)||!Number.isFinite(s.ts)||!Array.isArray(s.trades))throw new Error('包含无效的练习局。');
    const out={...s, ts:s.ts, sym:str(s.sym),tf:str(s.tf),cond:str(s.cond),drill:str(s.drill),
      desc:str(s.desc),transition:str(s.transition),pnl:num(s.pnl),capital:num(s.capital),endCapital:num(s.endCapital),
      addGain:num(s.addGain),ddActual:num(s.ddActual),ddCf:num(s.ddCf),steps:num(s.steps),durSec:num(s.durSec),
      marks:arr(s.marks).filter(m=>m&&Number.isFinite(m.step)),curve:arr(s.curve).filter(p=>p&&Number.isFinite(p.eq)&&Number.isFinite(p.step)),
      trades:s.trades.filter(Boolean).map(t=>({...t,exit_time:str(t.exit_time),side:str(t.side),entry:num(t.entry),
        exit_price:num(t.exit_price),adds:num(t.adds),ratio:num(t.ratio),pnl_u:num(t.pnl_u),add_pnl:num(t.add_pnl),
        r_final:Number.isFinite(t.r_final)?t.r_final:null,max_r:Number.isFinite(t.max_r)?t.max_r:null,entries:arr(t.entries).filter(Boolean)}))};
    const r=s.research;
    if(r){
      if(r.schema!==2||!Array.isArray(r.decisions)||!Array.isArray(r.events)||!Array.isArray(r.bars)||
        !r.bars.every(PracticeCore.validBar)||!r.events.every(e=>e&&Number.isFinite(e.barTime))||
        !r.decisions.every(d=>d&&Object.hasOwn(PR_CHOICES,d.choice)&&Number.isFinite(d.barTime)&&
          Array.isArray(d.outcomes||[])&&(d.outcomes||[]).every(p=>p&&PracticeCore.HORIZONS.includes(p.horizon)&&
            Array.isArray(p.mfePct)&&Array.isArray(p.mfeR)&&Array.isArray(p.targets)&&p.targets.every(t=>t&&Number.isFinite(t.r)))))
        throw new Error('包含无效的练习研究数据。');
    }
    return out;
  });
}
function setupPracticeResearch(){
  prEl('trainerDecision')?.addEventListener('click',prOpenDecision);
  prEl('prCancel')?.addEventListener('click',prCloseDecision);
  prEl('prChoice')?.addEventListener('change',prDecisionFields);
  prEl('prSide')?.addEventListener('change',prDecisionFields);
  prEl('prParent')?.addEventListener('change',()=>{
    if(!prDraft||!TR.research)return;
    const parent=PracticeCore.opportunityRows({research:TR.research})
      .find(d=>d.opportunityId===prEl('prParent').value&&d.choice==='wait');
    if(!parent)return;
    prEl('prSide').value=parent.side;
    if(!prEl('prKind').value&&parent.kind)prEl('prKind').value=parent.kind;
    if(!Object.keys(prDraft.anchors).length)prDraft.anchors={...parent.anchors};
    prRenderAnchors();prDecisionFields();
  });
  prEl('practiceDecisionForm')?.addEventListener('submit',prSubmitDecision);
  prEl('prSignals')?.addEventListener('click',e=>{
    const c=e.target.closest('[data-pr-sig]'); if(!c)return;
    const b=document.querySelector(`#jLogicTags .logic-tag[data-cat="${c.dataset.cat}"][data-val="${c.dataset.prSig}"]`);
    if(b){b.classList.toggle('active'); if(typeof updateLtCounts==='function')updateLtCounts();}
    prRenderSignals();
  });
  document.querySelectorAll('[data-pr-pick]').forEach(el=>el.addEventListener('click',()=>prStartPick(el.dataset.prPick)));
  prEl('prClearAnchors')?.addEventListener('click',()=>{
    if(!prDraft)return;prDraft.anchors={};prPick=null;if(prEl('prDecisionError'))prEl('prDecisionError').textContent='';prRenderAnchors();
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    if(prPick){e.preventDefault();prEndPick();return;}
    const dec=prEl('practiceDecision');
    if(dec&&!dec.hidden){e.preventDefault();prEl('prCancel')?.click();}
  });
  prEl('chart').addEventListener('pointerup',e=>{
    if(!prPick||e.button!==0||e.target.tagName!=='CANVAS')return;
    const plot=e.target.getBoundingClientRect(), x=e.clientX-plot.left, y=e.clientY-plot.top;
    if(x<0||x>=chart.timeScale().width())return;
    const time=chart.timeScale().coordinateToTime(x);
    if(!Number.isFinite(time)){
      prEl('practicePickHint').textContent='请点击有 K 线的位置。';
      return;
    }
    // Stop the separate price-line and annotation click handlers during an anchor pick.
    prAcceptPoint({time,point:{x,y}});
    e.stopPropagation();
  },true);
  async function _readIdbStoreSafe(dbName, storeName) {
    if (typeof indexedDB === 'undefined') return [];
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(dbName);
        req.onupgradeneeded = () => { try { req.transaction?.abort?.(); } catch {} };
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) { try { db.close(); } catch {} return resolve([]); }
          try {
            const tx = db.transaction(storeName, 'readonly');
            const g = tx.objectStore(storeName).getAll();
            g.onsuccess = () => { const r = Array.isArray(g.result) ? g.result : []; try { db.close(); } catch {} resolve(r); };
            g.onerror = () => { try { db.close(); } catch {} resolve([]); };
          } catch { try { db.close(); } catch {} resolve([]); }
        };
        req.onerror = () => resolve([]);
      } catch { resolve([]); }
    });
  }
  async function _putIdbRowsSafe(dbName, storeName, keyPath, rows) {
    if (typeof indexedDB === 'undefined' || !Array.isArray(rows) || !rows.length) return;
    const MS = window.MarketShared;
    if (MS?.createIdbKv) {
      const kv = MS.createIdbKv(dbName, 1, [{ name: storeName, keyPath }]);
      await kv.putMany(storeName, rows).catch(() => {});
    }
  }
  async function prExportFullBackup(){
    try{
      await PracticeStore.ready;
      const MS = window.MarketShared;
      const sessions = typeof PracticeStore.getAllFull === 'function'
        ? await PracticeStore.getAllFull()
        : PracticeStore.list(true);
      const storage = Object.create(null);
      let keyCount = 0;
      for (let i = 0; i < localStorage.length; i++){
        const k = localStorage.key(i);
        if (!MS?.isSafeBackupStorageKey?.(k)) continue;
        const v = localStorage.getItem(k);
        if (typeof v === 'string' && v.length){
          storage[k] = v;
          keyCount++;
        }
      }
      const rawQbankCases = window.QBankUI?.getSyncSnapshot
        ? ((await window.QBankUI.getSyncSnapshot({ includeBars: false }))?.cases || [])
        : (await _readIdbStoreSafe('chan_holding_library', 'cases')).map(c => {
            const slim = { ...c }; delete slim.bars; delete slim.minutes; slim.barsStatus = 'none'; return slim;
          });
      const traderSnap = window.TraderReplaySync?.getSyncSnapshot
        ? await window.TraderReplaySync.getSyncSnapshot()
        : await (async () => {
            let annotations = {};
            try { annotations = JSON.parse(localStorage.getItem('chan.trader_replay.annotations.v1') || '{}') || {}; } catch {}
            const idbRows = await _readIdbStoreSafe('chan_trader_replay_db_v1', 'annotations');
            for (const r of idbRows) {
              if (r && r.id) {
                const cur = annotations[r.id];
                if (!cur || (Number(r.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) annotations[r.id] = r;
              }
            }
            let customEntryTags = [];
            try { customEntryTags = JSON.parse(localStorage.getItem('chan.trader_replay.custom_tags.v1') || '[]') || []; } catch {}
            return { schema: 'trader-ann/1', annotations, customEntryTags };
          })();
      const payload = {
        format: MS?.WORKSPACE_BACKUP_FORMAT || 'chanlun-full-backup-v1',
        version: 1,
        exportedAt: new Date().toISOString(),
        sessions: sessions || [],
        tagCatalog: window.TagStore?.getCatalog?.() || null,
        qbankCases: rawQbankCases,
        traderAnnotations: traderSnap,
        storage,
      };
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
      const name = `chanlun-full-backup-${stamp}.json`;
      MS?.downloadText?.(name, JSON.stringify(payload, null, 2), 'application/json');
      prEl('practiceStorageStatus').textContent = `已导出全量备份：${sessions.length} 局练习 · ${rawQbankCases.length} 条题库案例 · ${keyCount} 项本地数据（不含同步 Token）。`;
      window.showToast?.(`📦 已导出全量备份（${sessions.length} 局 · ${rawQbankCases.length} 题库案例 · ${keyCount} 项数据）`, 'ok', 2800);
    }catch(err){
      prEl('practiceStorageStatus').textContent = '全量备份失败：' + (err?.message || err);
    }
  }
  window.exportFullWorkspaceBackup = prExportFullBackup;
  prEl('prExport').addEventListener('click',prExport);
  prEl('prFullBackup')?.addEventListener('click',prExportFullBackup);
  prEl('prImport').addEventListener('change',async e=>{
    const file=e.target.files[0];e.target.value='';
    if(!file||trLocked())return;
    try{
      const doc=JSON.parse(await file.text());
      const MS = window.MarketShared;
      if (doc?.format === (MS?.WORKSPACE_BACKUP_FORMAT || 'chanlun-full-backup-v1')){
        const v = MS?.validateWorkspaceBackup?.(doc);
        if (!v || !v.ok) throw new Error(v?.error || '全量备份校验失败');
        await PracticeStore.ready;
        if(trLocked())return;
        const existing=new Set(PracticeStore.list(true).map(s=>s.id));
        let sessAdded = 0, sessUpdated = 0;
        for (const s of v.sessions){
          const row = s.cond === '进行中' ? { ...s, cond: '中断' } : s;
          if (!existing.has(s.id)) {
            await PracticeStore.put(row);
            existing.add(s.id);
            sessAdded++;
          } else if (MS?.mergeSessionFields) {
            const curFull = typeof PracticeStore.getFull === 'function' ? await PracticeStore.getFull(s.id) : PracticeStore.list(true).find(x => x.id === s.id);
            const merged = MS.mergeSessionFields(curFull, row);
            if (merged && JSON.stringify(merged) !== JSON.stringify(curFull)) {
              await PracticeStore.put(merged);
              sessUpdated++;
            }
          }
        }
        let keysMerged = 0;
        const mergedKeys = new Set();
        for (const [k, incoming] of Object.entries(v.storage)){
          if (k === 'chanlun.tags.catalog.v1') continue;
          const cur = localStorage.getItem(k);
          const res = MS.mergeStorageValue(k, cur, incoming);
          if (res.changed){
            try { localStorage.setItem(k, res.value); keysMerged++; mergedKeys.add(k); } catch {}
          }
        }
        let qbAdded = 0, qbUpdated = 0;
        if (Array.isArray(v.qbankCases) && v.qbankCases.length) {
          const localCases = await _readIdbStoreSafe('chan_holding_library', 'cases');
          const localById = new Map(localCases.filter(c => c && c.id).map(c => [c.id, c]));
          let caseTb = {};
          try {
            const prog = JSON.parse(localStorage.getItem('chan.holding.progress.v1') || 'null');
            if (prog?.tombstones?.cases && typeof prog.tombstones.cases === 'object') caseTb = prog.tombstones.cases;
          } catch {}
          const caseTsOf = c => Math.max(Number(c?._editedAt) || 0, Number(c?.updatedAt) || 0);
          const toPut = [];
          for (const inc of v.qbankCases) {
            if (!inc || !inc.id) continue;
            const incTs = caseTsOf(inc);
            const tbTs = Number(caseTb[inc.id]) || 0;
            if (tbTs > 0 && tbTs >= incTs) continue;
            const cur = localById.get(inc.id);
            if (!cur) {
              toPut.push(inc);
              qbAdded++;
            } else if (incTs > caseTsOf(cur)) {
              const mergedCase = { ...cur, ...inc };
              if (cur.bars?.length && !inc.bars?.length) mergedCase.bars = cur.bars;
              if (cur.minutes?.length && !inc.minutes?.length) mergedCase.minutes = cur.minutes;
              if (cur.barsStatus === 'ready' && mergedCase.bars?.length) mergedCase.barsStatus = 'ready';
              toPut.push(mergedCase);
              qbUpdated++;
            }
          }
          if (toPut.length) {
            await _putIdbRowsSafe('chan_holding_library', 'cases', 'id', toPut);
            await window.QBankUI?.syncStore?.(true)?.catch?.(() => {});
          }
        }
        let traderMerged = false;
        if (v.traderAnnotations && typeof v.traderAnnotations === 'object') {
          const sc = window.PracticeSyncCore;
          if (sc?.mergeTraderAnnotations) {
            let localAnns = {}, localCustom = [];
            try { localAnns = JSON.parse(localStorage.getItem('chan.trader_replay.annotations.v1') || '{}') || {}; } catch {}
            const idbRows = await _readIdbStoreSafe('chan_trader_replay_db_v1', 'annotations');
            for (const r of idbRows) {
              if (r && r.id && (!localAnns[r.id] || (Number(r.updatedAt) || 0) >= (Number(localAnns[r.id].updatedAt) || 0))) {
                localAnns[r.id] = r;
              }
            }
            try { localCustom = JSON.parse(localStorage.getItem('chan.trader_replay.custom_tags.v1') || '[]') || []; } catch {}
            const m = sc.mergeTraderAnnotations({ annotations: localAnns, customEntryTags: localCustom }, v.traderAnnotations);
            traderMerged = true;
            if (window.TraderReplaySync?.applySyncSnapshot) {
              await window.TraderReplaySync.applySyncSnapshot(m);
            } else {
              try { localStorage.setItem('chan.trader_replay.annotations.v1', JSON.stringify(m.annotations)); } catch {}
              try { localStorage.setItem('chan.trader_replay.custom_tags.v1', JSON.stringify(m.customEntryTags)); } catch {}
              const rows = Object.entries(m.annotations || {}).map(([k, val]) => ({ ...val, id: k }));
              if (rows.length && MS?.createIdbKv) {
                try {
                  const kv = MS.createIdbKv('chan_trader_replay_db_v1', 1, [
                    { name: 'klines', keyPath: 'key' },
                    { name: 'datasets', keyPath: 'id' },
                    { name: 'annotations', keyPath: 'id' },
                  ]);
                  await kv.putMany('annotations', rows).catch(() => {});
                } catch {}
              }
            }
          }
        }
        const tagRes = v.tagCatalog && window.TagStore?.mergeImportedCatalog
          ? window.TagStore.mergeImportedCatalog(v.tagCatalog)
          : { added: 0 };
        // Mark cloud sync dirty so next Gist sync pushes restored state instead of overwriting it
        const ps = window.PracticeSync;
        if (ps) {
          if (qbAdded || qbUpdated || mergedKeys.has('chan.holding.progress.v1') || mergedKeys.has('chan.qbank.questions.v1') || mergedKeys.has('chan.qbank.logicTags.v1')) {
            ps.markDirty?.('qbank');
          }
          if (traderMerged) ps.markDirty?.('trader');
          if (mergedKeys.has('chan_trainer_recent_v1')) ps.markPrefsDirty?.('recent');
          if (mergedKeys.has('chanlun.quick.templates.v1')) ps.markPrefsDirty?.('templates');
          if (mergedKeys.has('chanlun.journal.sizing.v1')) ps.markPrefsDirty?.('sizing');
          if (mergedKeys.has('chan_replay_coverage_v1')) ps.markPrefsDirty?.('coverage');
          if (mergedKeys.has('mr_practice_goals_v1')) ps.markPrefsDirty?.('goals');
          if (tagRes.added > 0) ps.markPrefsDirty?.('tags');
        }
        const sessMsg = `新增 ${sessAdded} 局${sessUpdated ? `、更新 ${sessUpdated} 局` : ''}`;
        const qbMsg = (qbAdded || qbUpdated) ? ` · 题库 ${qbAdded ? `+${qbAdded}` : ''}${qbUpdated ? ` ↻${qbUpdated}` : ''}` : '';
        prEl('practiceStorageStatus').textContent = `全量合并恢复完成：练习 ${sessMsg}${qbMsg} · 合并 ${keysMerged} 项工作区数据${tagRes.added > 0 ? ` · 新增 ${tagRes.added} 个标签` : ''}（已安全深度合并，未丢弃本机记录）。`;
        window.showToast?.(`✓ 已合并恢复：${sessMsg}${qbMsg} · ${keysMerged} 项数据`, 'ok', 3200);
        window.dispatchEvent(new CustomEvent('chanlun:qbank-changed'));
        renderTrainerSessions(); renderTrainerStats();
        if (typeof renderJournal === 'function') renderJournal();
        window.CoverageUI?.scheduleRefresh?.();
        window.HomeHub?.refresh?.();
        window.PracticeGoals?.refresh?.();
        return;
      }
      const rows=prReadImport(doc);
      await PracticeStore.ready;
      if(trLocked())return;
      const existing=new Set(PracticeStore.list(true).map(s=>s.id));
      let count=0;
      for(const s of rows){
        if(existing.has(s.id))continue;
        if(s.cond==='进行中')s.cond='中断';
        await PracticeStore.put(s);existing.add(s.id);count++;
      }
      const tagRes=doc?.tagCatalog&&window.TagStore?.mergeImportedCatalog ? window.TagStore.mergeImportedCatalog(doc.tagCatalog) : {added:0};
      prEl('practiceStorageStatus').textContent='已导入 '+count+' 局'+(tagRes.added>0?' · 新增 '+tagRes.added+' 个标签':'')+'；已有记录按局号跳过。';
      renderTrainerSessions();renderTrainerStats();
    }catch(err){prEl('practiceStorageStatus').textContent='导入失败：'+err.message;}
  });
  prEl('practiceBatch').addEventListener('toggle',()=>{if(prEl('practiceBatch').open)prRenderBatch();});
  prEl('practiceBatch').addEventListener('change',prRenderBatch);
}
