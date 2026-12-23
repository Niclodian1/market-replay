import test from 'node:test';
import assert from 'node:assert/strict';
import H from '../js/holding-core.js';
import Q from '../js/06-quick-core.js';

const make=(future,dir=1,extras={})=>{
  const path={future,dir,entry:100};
  const p=H.plan(path,{equity:1000,pct:1,stop:100-dir*5,fee:0,limit:2,...extras});
  return {path,p,s:H.begin(p)};
};
test('long and short caps never enlarge orders; add and hedge exposure is summed',()=>{
  assert.equal(Q.capMargin(1000,10,100,95,10000,2),400);
  assert.equal(Q.capMargin(1000,10,100,105,10000,2),400);
  assert.equal(Q.capMargin(10,10,100,95,10000,2),10);
  assert.equal(Q.capMargin(20,10,100,null,10000,2),0);
  assert.equal(Q.capMargin(20,10,100,null,10000,0),20);
  const leg={price:100,leverage:5,capital:500};
  const pos={entries:[leg,{...leg,price:125}],side:'多',stop:105};
  assert.equal(Q.giveback([pos,{side:'空',stop:113,entries:[leg]}],110),300);
  assert.equal(Q.giveback([pos,{...pos,stop:null}],110),null);
});
test('ignore retrospective average and the incomplete entry minute for blind playback',()=>{
  const minutes=Array.from({length:1600},(_,i)=>[60*i,100,101,99,100]);
  minutes[40][2]=900;
  const c=H.normalize({source:'live',sym:'XYUSDT',dir:-1,opened:40*60+15,closed:50*60,
    avg:455,exit:100,qty:1,minutes});
  const x=H.exercise(c);
  assert.equal(x.start,41*60);assert.equal(x.entry,100);
  assert.equal(x.past.length,2);assert.equal(x.future.length,96);
  assert.equal(x.future[0][2],101);
  assert.equal(H.group15(minutes)[2][2],900);
  assert.throws(()=>H.normalize({...c,minutes:minutes.filter((_,i)=>i!==41)}));
});
test('charge one fixed cost allowance and respect the original risk at stop',()=>{
  const {s,path,p}=make([[0,100,125,94,121]],1,{fee:.1});
  assert.equal(p.qty,10/5.1);
  H.step(s,path);
  assert.ok(Math.abs(H.metrics(s).pnl+p.risk)<1e-8);
  assert.equal(s.peak,0);
  assert.equal(s.events[0].action,'保护触发');
  assert.throws(()=>H.plan(path,{equity:1,pct:1,stop:101,fee:.1,limit:1}));
});
test('gap stops override next-open orders on both sides',()=>{
  for(const dir of [1,-1]){
    const price=100-10*dir;
    const {s,path}=make([[0,price,115,85,100]],dir);
    H.step(s,path,'half');
    assert.equal(s.left,0);assert.equal(s.price,price);
    assert.equal(H.metrics(s).pnl,-20);assert.equal(s.events.length,1);
  }
});
test('locking in half changes projected giveback, original R stays fixed',()=>{
  const {s,path}=make([[0,100,111,98,110],[1,108,111,105,109],[2,108,110,106,107]]);
  H.step(s,path);
  assert.equal(s.peak,20);assert.equal(H.metrics(s).projected,30);assert.equal(s.breaches,1);
  H.step(s,path,'half');H.tighten(s,100);
  assert.equal(H.metrics(s).pnl,17);assert.equal(H.metrics(s).projected,12);
  assert.throws(()=>H.tighten(s,99));assert.throws(()=>H.tighten(s,109));
  H.step(s,path,'exit');assert.equal(s.p.risk,10);assert.equal(H.metrics(s).pnl,16);
});
test('rule waits for a close, cuts only once, trails two previous closes and exits on next open',()=>{
  const {p,path}=make([[0,100,111,97,102],[1,102,114,102,110],[2,109,113,106,110],
    [3,110,111,101,101],[4,103,106,102,105]]);
  const s=H.benchmark(p,path);
  assert.deepEqual(s.events.map(x=>[x.action,x.i,x.price]),[['次开减半',3,109],['次开退出',5,103]]);
  assert.equal(H.metrics(s).pnl,12);
});
test('short key close triggers the half order and the new breakeven stop intrabar',()=>{
  const {p,path}=make([[0,100,102,96,97],[1,96,101,94,96]],-1,{key:97});
  const s=H.benchmark(p,path);
  assert.deepEqual(s.events.map(e=>e.price),[96,100]);
  assert.equal(H.metrics(s).pnl,4);
});
test('partial exits become a single practice case; exclude unfinished sessions and pre-entry movement',()=>{
  const tx={pid:1,side:'多',entry_ts:2,exit_ts:3,entry_prices:[100],exit_price:101,pnl_u:8};
  const s={cond:'完成',id:4,sym:'A',tf:'1D',trades:[{...tx,partial:true},{...tx,exit_ts:4,pnl_u:2}],
    research:{bars:[[1,99,101,99,100],[2,100,110,92,100],[3,100,104,99,101],[4,101,103,100,101]]}};
  const cases=H.fromSessions([s,{...s,cond:'进行中'},{...s,cond:'放弃'},{...s,trades:s.trades.slice(0,1)}]);
  assert.equal(cases.length,1);assert.equal(cases[0].pnl,10);
  assert.equal(H.exercise(cases[0]).future[0][0],3);
});
test('fromSessions preserves entryTags, exitTags, reviewNote, posKey and respects explicit clearing',()=>{
  const bars=[[100,99,101,99,100],[200,100,108,98,105],[300,105,112,104,110],[400,110,115,108,112]];
  const s1={
    cond:'完成',id:101,sym:'BTC',tf:'1D',
    trades:[
      {
        pid:7,symbol:'BTC',tf:'1D',side:'多',entry_ts:200,exit_ts:300,partial:true,
        entry_prices:[100],exit_price:108,pnl_u:80,trade_id:'tr-1',
        tags:{entry:['回踩均线(MA20)'],exit:[]},
      },
      {
        pid:7,symbol:'BTC',tf:'1D',side:'多',entry_ts:200,exit_ts:400,partial:false,
        entry_prices:[100],exit_price:112,pnl_u:120,trade_id:'tr-2',exit_reason:'手动平仓',
        tags:{entry:['回踩均线(MA60)','突破结构'],exit:['顺势拿住']},
        review:{note:'15m 突破后拿住主升',updatedAt:1700000100000,skipped:false},
      },
    ],
    research:{bars},
  };
  const [c1]=H.fromSessions([s1]);
  assert.equal(c1.pid,7);
  assert.equal(c1.posKey,'7|BTC|1D|200|多');
  assert.deepEqual(c1.tradeIds,['tr-1','tr-2']);
  assert.deepEqual(c1.entryTags,['回踩均线(MA60)','突破结构']);
  assert.deepEqual(c1.exitTags,['顺势拿住']);
  assert.equal(c1.reviewNote,'15m 突破后拿住主升');
  assert.equal(c1.reviewUpdatedAt,1700000100000);
  assert.ok(c1.note.includes('15m 突破后拿住主升') && c1.note.includes('顺势拿住'));

  // Explicit clearing via review.updatedAt must not revive stale tags from earlier legs
  const sCleared={
    ...s1,id:102,
    trades:[
      {...s1.trades[0],tags:{entry:['旧标签'],exit:['旧平仓']}},
      {...s1.trades[1],tags:{entry:[],exit:[]},review:{note:'',updatedAt:1700000200000,skipped:false}},
    ],
  };
  const [cCleared]=H.fromSessions([sCleared]);
  assert.deepEqual(cCleared.entryTags,[]);
  assert.deepEqual(cCleared.exitTags,[]);

  // Multi-coin crypto drill (one coin with bars, one coin without bars)
  const sCrypto={
    cond:'完成',id:'cd-999',mode:'crypto_intraday',sym:'BTC',tf:'15m',
    trades:[
      {
        pid:1,symbol:'BTC',tf:'15m',side:'多',entry_ts:200,exit_ts:400,partial:false,
        entry_prices:[100],exit_price:112,pnl_u:50,reason:'手动平仓',exit_reason:'手动平仓',
        tags:{entry:['回踩均线(MA20)'],exit:['手动平仓']},
      },
      {
        pid:2,symbol:'ETH',tf:'15m',side:'空',entry_ts:200,exit_ts:300,partial:false,
        entry_prices:[105],exit_price:100,pnl_u:30,reason:'止盈触发',exit_reason:'止盈触发',
        tags:{entry:['假突破'],exit:['执行纪律']},
        review:{note:'ETH 弱势空单到位',updatedAt:1700000300000},
      },
    ],
    research:{barsBySym:{BTC:bars}},
  };
  const cryptoCases=H.fromSessions([sCrypto]);
  assert.equal(cryptoCases.length,2);
  const btc=cryptoCases.find(x=>x.sym==='BTC');
  const eth=cryptoCases.find(x=>x.sym==='ETH');
  assert.equal(btc.posKey,'1|BTC|15m|200|多');
  assert.deepEqual(btc.exitTags,['手动平仓']);
  assert.equal(btc.note,'回踩均线(MA20) · 手动平仓'); // dedupes identical exitTag & exitReason
  assert.equal(eth.posKey,'2|ETH|15m|200|空');
  assert.equal(eth.barsStatus,'none');
  assert.deepEqual(eth.entryTags,['假突破']);
  assert.deepEqual(eth.exitTags,['执行纪律']);
  assert.equal(eth.reviewNote,'ETH 弱势空单到位');
});

