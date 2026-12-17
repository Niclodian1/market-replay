// Matched, 60-bar, gross-R comparison on original practice snapshots only.
import fs from 'node:fs';
import H from '../apps/chanlun-web/js/holding-core.js';
const {sessions}=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const pairs=[];
for(const session of sessions){
  if(session.tf!=='1D' || !session.research || session.cond!=='完成') continue;
  const rows=H.fromSessions([session]);
  for(const c of rows){
    if(c.legs.length!==2 || !c.stop || !c.plan)continue;
    const path=H.exercise(c);
    if(path.future.length<60)continue;
    const index=c.bars.findIndex(b=>b[0]===c.closed)-c.bars.findIndex(b=>b[0]===c.opened);
    if(index<=0) continue;
    const trade=session.trades.find(t=>'pr-'+session.id+'-'+[t.pid,t.entry_ts,t.side].join('-')===c.id);
    // Exclude a stop unreachable before exhausting margin or an observed liquidation.
    if(c.plan>=trade.entries[0].capital || trade.exit_reason.includes('爆仓'))continue;
    const p=H.plan(path,{equity:c.plan*100,pct:1,stop:c.stop,limit:2,fee:0});
    const actual=index<=60?c.pnl/c.plan:(path.future.at(-1)[4]-p.entry)/(p.entry-p.stop);
    const fixed=H.metrics(H.benchmark(p,path)).pnl/p.risk;
    pairs.push({id:c.id,symbol:c.sym,breakout:c.note.includes('突破') && trade.tags?.entry?.some(k=>k.includes('突破')),
      actual,fixed,delta:fixed-actual,cut:index>60});
  }
}
const avg=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
function stats(xs){
  if(!xs.length)return null;
  return {n:xs.length,cut:xs.filter(x=>x.cut).length,actual:avg(xs.map(x=>x.actual)),fixed:avg(xs.map(x=>x.fixed)),
    winsActual:xs.filter(x=>x.actual>0).length,winsFixed:xs.filter(x=>x.fixed>0).length,
    better:xs.filter(x=>x.delta>.001).length,worse:xs.filter(x=>x.delta<-.001).length,
    worstActual:Math.min(...xs.map(x=>x.actual)),worstFixed:Math.min(...xs.map(x=>x.fixed))};
}
const summary={all:stats(pairs),breakout:stats(pairs.filter(x=>x.breakout))};
console.log(summary);
if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify({summary,pairs},null,2));
