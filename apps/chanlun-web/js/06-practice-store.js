// Sessions live in IndexedDB; the old localStorage archive remains readable.
const PracticeStore = (() => {
  const oldKey='chan_trainer_sessions_v1', fallbackKey='chan_practice_fallback_v2';
  const parse=k=>{try{const v=JSON.parse(localStorage.getItem(k));return Array.isArray(v)?v:[];}catch{return [];}};
  const cache=new Map([...parse(oldKey),...parse(fallbackKey)].filter(s=>s&&s.id!=null).map(s=>[s.id,s]));
  const touched=new Set();
  const listeners=new Set();
  const emit=ev=>{ for(const fn of listeners){ try{ fn(ev); }catch(e){ console.warn('[PracticeStore]',e); } } };
  let db, serial=Promise.resolve(), ownActive=null, cleared=false;
  const notify=msg=>{
    const el=document.getElementById('practiceStorageStatus');
    if(el)el.textContent=msg;
  };
  function fallback(error){
    try{
      localStorage.setItem(fallbackKey,JSON.stringify([...cache.values()]));
      notify('已保存到浏览器备用存档。');
    }catch{
      notify('浏览器未能保存练习。请立即导出 JSON 备份。');
      console.warn('练习存档写入失败',error);
    }
  }
  function transact(mode, fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('sessions',mode), store=tx.objectStore('sessions');
      let request=fn(store);
      tx.oncomplete=()=>resolve(request?.result);
      tx.onabort=tx.onerror=()=>reject(tx.error||new Error('练习存档事务失败'));
    });
  }
  // 内存瘦身: 对已结束的旧练习存档仅在内存保留轻量摘要(释放大体积 rawMarket 快照), 完整对象始终存于 IndexedDB 可按需 getFull(id)
  const slimForMem = s => {
    if (!s || typeof s !== 'object' || s.id === ownActive || s.cond === '进行中') return s;
    if (!s.market || !Array.isArray(s.market.candles) || s.market.candles.length <= 40) return s;
    const { market, ...rest } = s;
    return {
      ...rest,
      market: { symbol: market.symbol, tf: market.tf, count: market.candles.length, _deferred: true },
    };
  };
  const ready=(async()=>{
    try{
      db=await new Promise((resolve,reject)=>{
        const req=indexedDB.open('chan_practice_archive',1);
        req.onupgradeneeded=()=>req.result.createObjectStore('sessions',{keyPath:'id'});
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>reject(req.error);
        req.onblocked=()=>reject(new Error('练习存档被其他页面占用'));
      });
      const rows=await transact('readonly',store=>store.getAll());
      if(cleared)return;
      const byId=new Map(rows.map(s=>[s.id,s]));
      const missing=[...cache.values()].filter(s=>!touched.has(s.id)&&(!byId.has(s.id)||(s.savedAt||0)>(byId.get(s.id).savedAt||0)));
      for(const s of rows)if(!touched.has(s.id)&&(s.savedAt||0)>=(cache.get(s.id)?.savedAt||0))cache.set(s.id,slimForMem(s));
      if(missing.length)await transact('readwrite',store=>missing.forEach(s=>store.put(s)));
    }catch(error){ db=null; fallback(error); }
  })();
  function run(fn){
    serial=serial.then(()=>ready).then(async()=>{
      if(!db){fallback();return;}
      try{await transact('readwrite',fn);}
      catch(error){fallback(error);}
    });
    return serial;
  }
  function put(s, opts){
    const keepTs=!!(opts&&opts.preserveSavedAt&&Number.isFinite(s?.savedAt));
    const row=structuredClone({...s,savedAt:keepTs?s.savedAt:Date.now()});
    cache.set(row.id,slimForMem(row));touched.add(row.id);
    const p=run(store=>store.put(row));
    emit({type:'put',id:row.id,session:row,silent:!!(opts&&opts.silent)});
    return p;
  }
  function remove(id, opts){
    const had=cache.has(id);
    cache.delete(id);touched.add(id);
    const p=run(store=>store.delete(id));
    if(had)emit({type:'remove',id,silent:!!(opts&&opts.silent)});
    return p;
  }
  async function getFull(id){
    await ready;
    if(db){
      try{ const full=await transact('readonly',store=>store.get(id)); if(full) return full; }catch{}
    }
    return cache.get(id) || null;
  }
  async function getAllFull(){
    await ready;
    if(db){
      try{ const rows=await transact('readonly',store=>store.getAll()); if(Array.isArray(rows)) return rows; }catch{}
    }
    return [...cache.values()];
  }
  function list(includeActive=false){
    return [...cache.values()].filter(s=>includeActive||s.id!==ownActive||s.cond!=='进行中')
      .map(s=>s.cond==='进行中'&&s.id!==ownActive ? {...s,cond:'中断'} : s)
      .sort((a,b)=>b.ts-a.ts||b.id-a.id);
  }
  function clear(opts){
    cleared=true;
    const ids=[...cache.keys()];
    cache.forEach((_,id)=>touched.add(id));cache.clear();
    try{localStorage.removeItem(oldKey);localStorage.removeItem(fallbackKey);}catch{}
    const p=run(store=>store.clear());
    if(ids.length)emit({type:'clear',ids,silent:!!(opts&&opts.silent)});
    return p;
  }
  function onChange(fn){
    if(typeof fn==='function')listeners.add(fn);
    return ()=>listeners.delete(fn);
  }
  return {ready,put,remove,getFull,getAllFull,list,clear,onChange,active:id=>{ownActive=id;}};
})();
