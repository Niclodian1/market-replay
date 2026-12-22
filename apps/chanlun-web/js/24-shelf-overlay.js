// js/24-shelf-overlay.js — 全品种「极窄走平箱体」可视化 + 调参确认 + 逐框样本标注层
// 支持全市场全部品种（练习盲测中 HUD 脱敏：不显示品种/绝对日期/样本库，也不改视口）；提供参数草稿校验→应用确认、逐框确认/排除、原因标签与 JSON 导出/导入。
(function (root) {
  'use strict';

  const STORAGE_ON = 'chanlun.shelf.on.v1';
  const STORAGE_CFG = 'chanlun.shelf.cfg.v4';
  const STORAGE_REVIEWS = 'chanlun.shelf.reviews.v1';
  const STORAGE_AUTONEXT = 'chanlun.shelf.autonext.v1';
  const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
  const DRAFT_FIELDS = ['minBars', 'maxCloseAtr', 'maxCoreBoxAtr', 'maxMeanBodyAtr', 'maxDriftAtr'];

  const SHELF = {
    on: false,
    filter: 'all', // 'all' | 'unreviewed' | 'confirmed' | 'rejected' | 'up' | 'down'
    cfgOpen: false,
    autoNext: false,
    cfg: {},
    draftCfg: null,
    _draftRaw: null,
    _draftInvalid: false,
    reviews: Object.create(null),
    blindReviews: Object.create(null), // 盲测练习期独立的本局内存核对表（绝不读取/暴露历史样本库）
    _blindSessionKey: '',
    items: [],
    filtered: [],
    _revByBoxId: new Map(),
    _counts: { all: 0, unreviewed: 0, confirmed: 0, rejected: 0, up: 0, down: 0 },
    selIdx: -1,
    _pinKey: '',       // 刚标记「误报排除」时临时钉住当前箱体，便于继续点选排除原因标签
    _frame: null,      // 产生当前 items 的精确 K 线帧：{ sym, tf, cutoffTime, len, replay }
    _loading: false,   // 分片周期异步切换期间置 true，禁止误保存旧帧箱体
    _cacheKey: '',
    _prim: null,
    _hud: null,
    _ready: false,
    _clearArmTimer: null,
    _clearArmedScope: '',
  };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  const curSym = () => (typeof currentSym !== 'undefined' ? String(currentSym).toUpperCase() : 'BTC');
  const curTf = () => (typeof activeTF !== 'undefined' ? String(activeTF) : '1D');
  const curReplay = () => (typeof inReplay === 'function' && inReplay());
  const isBlind = () => (typeof trLocked === 'function' && trLocked());
  const isAllowed = () => typeof ShelfCore !== 'undefined' && ShelfCore.isSupportedSymbol(curSym());
  const isActive = () => SHELF.on && isAllowed();

  function isFrameSynced() {
    if (SHELF._loading || !SHELF._frame) return false;
    return SHELF._frame.sym === curSym() && SHELF._frame.tf === curTf();
  }

  function activeCfg() {
    return typeof ShelfCore !== 'undefined' ? ShelfCore.normalizeCfg(SHELF.cfg) : { ...SHELF.cfg };
  }

  function activeCfgKey() {
    return typeof ShelfCore !== 'undefined' ? ShelfCore.cfgKey(SHELF.cfg) : '';
  }

  function draftCfg() {
    const base = activeCfg();
    return SHELF.draftCfg ? { ...base, ...SHELF.draftCfg } : base;
  }

  function draftFieldDisplay(k) {
    if (SHELF._draftRaw && Object.prototype.hasOwnProperty.call(SHELF._draftRaw, k)) {
      return SHELF._draftRaw[k];
    }
    return String(draftCfg()[k]);
  }

  function isDraftDirty() {
    if (!SHELF.draftCfg || typeof ShelfCore === 'undefined') return false;
    return ShelfCore.cfgKey(SHELF.draftCfg) !== ShelfCore.cfgKey(SHELF.cfg);
  }

  function cloneReviewMap(src) {
    const out = Object.create(null);
    if (!src) return out;
    for (const k of Object.keys(src)) out[k] = src[k];
    return out;
  }

  function hydrate() {
    try {
      SHELF.on = localStorage.getItem(STORAGE_ON) === '1';
      SHELF.autoNext = localStorage.getItem(STORAGE_AUTONEXT) === '1';
      const rawCfg = localStorage.getItem(STORAGE_CFG);
      if (rawCfg) SHELF.cfg = ShelfCore.normalizeCfg(JSON.parse(rawCfg));
      const rawRev = localStorage.getItem(STORAGE_REVIEWS);
      if (rawRev) SHELF.reviews = ShelfCore.sanitizeReviewMap(JSON.parse(rawRev), ShelfCore.MAX_REVIEWS);
    } catch {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_ON, SHELF.on ? '1' : '0');
      localStorage.setItem(STORAGE_AUTONEXT, SHELF.autoNext ? '1' : '0');
      localStorage.setItem(STORAGE_CFG, JSON.stringify(activeCfg()));
      return true;
    } catch {
      window.showToast?.('保存箱体偏好失败：本地存储空间不足', 'err', 2600);
      return false;
    }
  }

  // 先持久化成功再提交内存态：杜绝 QuotaExceededError / 超上限时界面误报「已保存」
  function commitReviews(nextMap) {
    const maxCap = typeof ShelfCore !== 'undefined' ? ShelfCore.MAX_REVIEWS : 5000;
    const keys = Object.keys(nextMap);
    if (keys.length > maxCap) {
      window.showToast?.(`样本库上限 ${maxCap} 条（当前需写入 ${keys.length} 条），请先导出并清理部分样本`, 'err', 3200);
      return { ok: false, reason: 'cap' };
    }
    const plain = {};
    for (let i = 0; i < keys.length; i++) plain[keys[i]] = nextMap[keys[i]];
    try {
      localStorage.setItem(STORAGE_REVIEWS, JSON.stringify(plain));
    } catch {
      window.showToast?.('保存失败：浏览器本地存储空间不足，本次标注未写入', 'err', 3200);
      return { ok: false, reason: 'quota' };
    }
    SHELF.reviews = nextMap;
    return { ok: true };
  }

  function fmtPx(p) {
    if (!Number.isFinite(p)) return '—';
    const a = Math.abs(p);
    if (a === 0) return '0';
    const d = a >= 1000 ? 1 : a >= 1 ? 2 : a >= 0.01 ? 4 : 8;
    return p.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function fmtDate(ts, tfOverride) {
    if (!Number.isFinite(ts)) return '—';
    const tf = tfOverride || SHELF._frame?.tf || curTf();
    const d = new Date(ts * 1000);
    const ymd = d.toISOString().slice(0, 10);
    return (tf !== '1D' && tf !== '1W') ? ymd + ' ' + d.toISOString().slice(11, 16) : ymd;
  }

  function fmtBoxTime(ts, tfOverride) {
    if (!Number.isFinite(ts)) return '—';
    if (isBlind() && typeof fmtTime === 'function') return fmtTime(ts);
    return fmtDate(ts, tfOverride);
  }

  const curBlindSessionKey = () => {
    if (!isBlind()) return '';
    if (typeof TR !== 'undefined' && TR) {
      if (TR.archiveId != null) return `id:${TR.archiveId}`;
      if (TR.startWallTs) return `ts:${TR.startWallTs}`;
    }
    return 'blind';
  };

  function syncBlindReviewSession() {
    const k = curBlindSessionKey();
    if (k !== SHELF._blindSessionKey) {
      SHELF._blindSessionKey = k;
      SHELF.blindReviews = Object.create(null);
    }
  }

  const activeReviewMap = () => (isBlind() ? SHELF.blindReviews : SHELF.reviews);

  function reviewForBox(box) {
    if (!box) return { state: 'none', record: null, reason: '' };
    const cached = SHELF._revByBoxId.get(box.id);
    if (cached) return cached;
    if (typeof ShelfCore === 'undefined') return { state: 'none', record: null, reason: '' };
    const sym = SHELF._frame?.sym || curSym();
    const tf = SHELF._frame?.tf || curTf();
    const opts = SHELF._frame?.replay ? { maxEndTime: SHELF._frame.cutoffTime } : {};
    return ShelfCore.findBoxReview(activeReviewMap(), sym, tf, box, activeCfgKey(), opts);
  }

  function rebuildReviewIndex() {
    syncBlindReviewSession();
    const map = new Map();
    const counts = { all: SHELF.items.length, unreviewed: 0, confirmed: 0, rejected: 0, up: 0, down: 0 };
    if (typeof ShelfCore === 'undefined' || !SHELF.items.length || !SHELF._frame) {
      SHELF._revByBoxId = map;
      SHELF._counts = counts;
      return;
    }
    const { sym, tf, replay, cutoffTime } = SHELF._frame;
    const ck = activeCfgKey();
    const idx = ShelfCore.createReviewIndex(activeReviewMap(), sym, tf, replay ? { maxEndTime: cutoffTime } : {});
    for (let i = 0; i < SHELF.items.length; i++) {
      const box = SHELF.items[i];
      const rev = idx.match(box, ck);
      map.set(box.id, rev);
      if (rev.state === 'exact' && rev.record?.verdict === 'confirmed') counts.confirmed++;
      else if (rev.state === 'exact' && rev.record?.verdict === 'rejected') counts.rejected++;
      else counts.unreviewed++;
      if (box.breakDir === 1) counts.up++;
      else if (box.breakDir === -1) counts.down++;
    }
    SHELF._revByBoxId = map;
    SHELF._counts = counts;
  }

  function syncToolbarBtn() {
    const btn = document.querySelector('#overlayToggle button[data-ov="shelf"]');
    if (!btn) return;
    const allowed = isAllowed();
    btn.hidden = !allowed;
    btn.classList.toggle('active', allowed && SHELF.on);
    btn.setAttribute('aria-pressed', String(allowed && SHELF.on));
  }

  function applyFilter(keepKey) {
    const sym = SHELF._frame?.sym || curSym();
    const tf = SHELF._frame?.tf || curTf();
    const prevBox = SHELF.filtered[SHELF.selIdx];
    const targetKey = keepKey ?? (prevBox ? ShelfCore.boxKey(sym, tf, prevBox) : null);
    rebuildReviewIndex();

    SHELF.filtered = SHELF.items.filter(box => {
      if (SHELF.filter === 'all') return true;
      if (SHELF.filter === 'up') return box.breakDir === 1;
      if (SHELF.filter === 'down') return box.breakDir === -1;
      const rev = SHELF._revByBoxId.get(box.id) || { state: 'none', record: null };
      if (SHELF.filter === 'confirmed') return rev.state === 'exact' && rev.record?.verdict === 'confirmed';
      if (SHELF.filter === 'rejected') return rev.state === 'exact' && rev.record?.verdict === 'rejected';
      if (SHELF.filter === 'unreviewed') {
        if (SHELF._pinKey && ShelfCore.boxKey(sym, tf, box) === SHELF._pinKey) return true;
        return rev.state !== 'exact';
      }
      return true;
    });

    if (!SHELF.filtered.length) {
      SHELF.selIdx = -1;
      return;
    }
    const found = targetKey != null
      ? SHELF.filtered.findIndex(x => ShelfCore.boxKey(sym, tf, x) === targetKey)
      : -1;
    SHELF.selIdx = found >= 0 ? found : SHELF.filtered.length - 1;
  }

  function resetClearArm() {
    clearTimeout(SHELF._clearArmTimer);
    SHELF._clearArmTimer = null;
    SHELF._clearArmedScope = '';
  }

  function setLoading(flag) {
    const next = !!flag;
    if (SHELF._loading === next) return;
    SHELF._loading = next;
    if (next) {
      SHELF._pinKey = '';
      resetClearArm();
    }
    renderHud();
  }

  function recompute(force = false) {
    SHELF._loading = false;
    syncToolbarBtn();
    const sym = curSym(), tf = curTf(), replay = curReplay();
    const scope = `${sym}|${tf}`;
    if (SHELF._clearArmedScope && SHELF._clearArmedScope !== scope) resetClearArm();
    if (!isActive() || typeof candlesFor !== 'function') {
      SHELF.items = [];
      SHELF.filtered = [];
      SHELF._revByBoxId = new Map();
      SHELF._counts = { all: 0, unreviewed: 0, confirmed: 0, rejected: 0, up: 0, down: 0 };
      SHELF.selIdx = -1;
      SHELF._pinKey = '';
      SHELF._frame = null;
      SHELF._cacheKey = '';
      renderHud();
      requestRedraw();
      return;
    }
    const cs = candlesFor('raw');
    const first = cs.length ? cs[0].time : 0;
    const last = cs.length ? cs[cs.length - 1].time : 0;
    syncBlindReviewSession();
    const practiceKey = (typeof TR !== 'undefined' && TR.active)
      ? (TR.revealed ? 'rev' : (`tr:${SHELF._blindSessionKey}:${TR.step}`))
      : 'live';
    const key = `${sym}|${tf}|${replay ? 1 : 0}|${practiceKey}|${cs.length}|${first}|${last}|${activeCfgKey()}`;
    if (!force && key === SHELF._cacheKey) {
      renderHud();
      requestRedraw();
      return;
    }
    SHELF._pinKey = '';
    SHELF._cacheKey = key;
    SHELF._frame = { sym, tf, replay, cutoffTime: last, len: cs.length };
    SHELF.items = ShelfCore.scan(cs, activeCfg());
    applyFilter();
    renderHud();
    requestRedraw();
  }

  // 将时间戳二分映射到当前活动视图（raw 或 merged）的逻辑下标，修复包含处理视图定位偏移
  function findActiveBarIdx(cs, ts) {
    if (!cs || !cs.length) return 0;
    let lo = 0, hi = cs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cs[mid].time < ts) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(cs[lo - 1].time - ts) < Math.abs(cs[lo].time - ts)) return lo - 1;
    return lo;
  }

  function focusSelected(scroll = true) {
    const b = SHELF.filtered[SHELF.selIdx];
    renderHud();
    requestRedraw();
    if (!b || !scroll || isBlind() || typeof chart === 'undefined' || typeof candlesFor !== 'function') return;
    const view = typeof activeView !== 'undefined' ? activeView : 'raw';
    const cs = candlesFor(view);
    if (!cs || !cs.length) return;
    const iStart = findActiveBarIdx(cs, b.startTime);
    const iEnd = findActiveBarIdx(cs, b.breakTime ?? b.endTime);
    const from = Math.max(0, iStart - 22);
    const to = Math.min(cs.length + 6, Math.max(iStart, iEnd) + 26);
    try {
      if (typeof setVisibleAbsLogicalRange === 'function') setVisibleAbsLogicalRange(from, to);
      else chart.timeScale().setVisibleLogicalRange({ from, to });
    } catch {}
  }

  function stepSel(delta) {
    if (!SHELF.filtered.length) return;
    const hadPin = !!SHELF._pinKey;
    const curBox = SHELF.filtered[SHELF.selIdx];
    const curKey = curBox && SHELF._frame ? ShelfCore.boxKey(SHELF._frame.sym, SHELF._frame.tf, curBox) : null;
    if (hadPin) {
      SHELF._pinKey = '';
      const prevIdx = SHELF.selIdx;
      applyFilter(curKey);
      if (!SHELF.filtered.length) { renderHud(); requestRedraw(); return; }
      const stillThere = curKey && SHELF.filtered[SHELF.selIdx] &&
        ShelfCore.boxKey(SHELF._frame.sym, SHELF._frame.tf, SHELF.filtered[SHELF.selIdx]) === curKey;
      if (!stillThere) {
        SHELF.selIdx = Math.min(Math.max(0, delta > 0 ? prevIdx : prevIdx - 1), SHELF.filtered.length - 1);
        focusSelected(true);
        return;
      }
    }
    const n = SHELF.filtered.length;
    SHELF.selIdx = (SHELF.selIdx + delta + n) % n;
    focusSelected(true);
  }

  function setOn(on, jump = false) {
    SHELF.on = !!on;
    savePrefs();
    recompute(true);
    if (SHELF.on && jump && SHELF.filtered.length) focusSelected(true);
  }

  function validateLiveDraftInputs() {
    if (!SHELF.cfgOpen || !SHELF._hud) return !SHELF._draftInvalid;
    const inputs = SHELF._hud.querySelectorAll('[data-sh-param]');
    if (!inputs.length) return !SHELF._draftInvalid;
    const nextDraft = SHELF.draftCfg ? { ...SHELF.draftCfg } : activeCfg();
    const rawMap = {};
    let invalid = false;
    for (const inp of inputs) {
      const key = inp.dataset.shParam;
      const str = String(inp.value ?? '');
      rawMap[key] = str;
      const trimmed = str.trim();
      const v = trimmed === '' ? NaN : Number(trimmed);
      const min = inp.min !== '' ? Number(inp.min) : -Infinity;
      const max = inp.max !== '' ? Number(inp.max) : Infinity;
      const ok = Number.isFinite(v) && v >= min && v <= max;
      inp.classList.toggle('is-invalid', !ok);
      if (!ok) invalid = true;
      else nextDraft[key] = v;
    }
    SHELF._draftRaw = rawMap;
    SHELF._draftInvalid = invalid;
    if (!invalid) SHELF.draftCfg = nextDraft;
    return !invalid;
  }

  function syncDraftUiState() {
    const applyBtn = SHELF._hud?.querySelector('[data-sh="apply-cfg"]');
    const cfgBtn = SHELF._hud?.querySelector('[data-sh="cfg"]');
    const hint = SHELF._hud?.querySelector('.sh-cfg-hint');
    const invalid = SHELF._draftInvalid;
    const dirty = !invalid && isDraftDirty();
    if (applyBtn) {
      applyBtn.classList.toggle('is-dirty', dirty);
      applyBtn.disabled = invalid || !dirty || !isFrameSynced();
    }
    if (cfgBtn) cfgBtn.classList.toggle('is-dirty', dirty || invalid);
    if (hint) {
      hint.hidden = !(dirty || invalid);
      hint.classList.toggle('is-err', invalid);
      hint.textContent = invalid
        ? '存在空值或超范围参数，请修正后再点击「应用参数」'
        : '参数已修改，点击「应用参数」刷新全图后再逐框确认';
    }
  }

  function applyDraftCfg() {
    if (!isFrameSynced()) {
      window.showToast?.('周期数据加载中，请稍后再应用参数', 'info', 1800);
      return;
    }
    if (!validateLiveDraftInputs()) {
      syncDraftUiState();
      window.showToast?.('存在无效参数输入，请先修正红框字段', 'warn', 2200);
      return;
    }
    if (!SHELF.draftCfg || !isDraftDirty()) return;
    SHELF.cfg = ShelfCore.normalizeCfg(SHELF.draftCfg);
    SHELF.draftCfg = null;
    SHELF._draftRaw = null;
    SHELF._draftInvalid = false;
    savePrefs();
    recompute(true);
    if (SHELF.filtered.length) focusSelected(true);
    window.showToast?.(`✓ 参数已应用，检出 ${SHELF.items.length} 个箱体，请逐个确认`, 'ok', 2400);
  }

  function stageDefaultCfg() {
    const def = ShelfCore.normalizeCfg({});
    const rawMap = {};
    for (const k of DRAFT_FIELDS) rawMap[k] = String(def[k]);
    SHELF.draftCfg = def;
    SHELF._draftRaw = rawMap;
    SHELF._draftInvalid = false;
    renderHud();
    if (!isDraftDirty()) {
      window.showToast?.('当前已是默认箱体参数', 'info', 1600);
    } else {
      window.showToast?.('已填入默认参数草稿，点击「应用参数」生效', 'info', 2200);
    }
  }

  function setBoxVerdict(verdict, reasonOverride) {
    if (!isFrameSynced()) {
      window.showToast?.('周期切换加载中，请等待新周期渲染完成再标注', 'info', 2000);
      return;
    }
    const box = SHELF.filtered[SHELF.selIdx];
    if (!box || typeof ShelfCore === 'undefined') return;
    const { sym, tf, replay, cutoffTime } = SHELF._frame;
    const key = ShelfCore.boxKey(sym, tf, box);
    const prev = reviewForBox(box);

    const blind = isBlind();
    syncBlindReviewSession();
    const storeMap = activeReviewMap();

    // 同一参数下再次点击相同状态 → 取消标注（可逆操作）
    if (reasonOverride === undefined && prev.state === 'exact' && prev.record?.verdict === verdict) {
      const nextMap = cloneReviewMap(storeMap);
      delete nextMap[key];
      if (blind) SHELF.blindReviews = nextMap;
      else if (!commitReviews(nextMap).ok) return;
      if (SHELF._pinKey === key) SHELF._pinKey = '';
      applyFilter(key);
      renderHud();
      requestRedraw();
      window.showToast?.(`已撤销 #${box.id} 的标注`, 'info', 1600);
      return;
    }

    const reason = reasonOverride !== undefined
      ? reasonOverride
      : (verdict === 'rejected' ? (prev.record?.verdict === 'rejected' ? prev.record.reason : '') : '');

    const rec = ShelfCore.buildReviewRecord({
      sym, tf, box, verdict, reason, cfg: activeCfg(),
    });
    if (!rec) return;

    const nextMap = cloneReviewMap(storeMap);
    // 同品种/同周期下（复盘按 cutoff 过滤）存在 IoU > 0.5 的重叠旧记录时统一替换，杜绝双份样本
    const idx = ShelfCore.createReviewIndex(nextMap, sym, tf, replay ? { maxEndTime: cutoffTime } : {});
    for (const { rec: oldRec } of idx.findOverlappingRecords(box.startTime, box.endTime)) {
      if (oldRec.key !== rec.key) delete nextMap[oldRec.key];
    }
    nextMap[rec.key] = rec;

    if (blind) SHELF.blindReviews = nextMap;
    else if (!commitReviews(nextMap).ok) return;

    // 标记「误报排除」时保持停留在当前箱体，确保用户能立即点击排除原因标签，不会在选原因前跳走
    if (verdict === 'rejected') {
      SHELF._pinKey = rec.key;
      applyFilter(rec.key);
      renderHud();
      requestRedraw();
      if (reasonOverride === undefined) {
        window.showToast?.(`✕ 已标记箱体 #${box.id} 为误报排除，可顺手点选原因标签`, 'info', 2000);
      }
      return;
    }

    // 标记「确认有效」无需补充原因：正常支持「未审」推进与「自动下个」
    SHELF._pinKey = '';
    const prevIdx = SHELF.selIdx;
    const hadUnreviewedFilter = SHELF.filter === 'unreviewed';
    applyFilter(hadUnreviewedFilter ? null : rec.key);

    if (hadUnreviewedFilter && SHELF.filtered.length) {
      SHELF.selIdx = Math.min(prevIdx, SHELF.filtered.length - 1);
      focusSelected(true);
    } else if (SHELF.autoNext && reasonOverride === undefined && SHELF.filtered.length > 1) {
      SHELF.selIdx = (SHELF.selIdx + 1) % SHELF.filtered.length;
      focusSelected(true);
    } else {
      renderHud();
      requestRedraw();
    }

    if (reasonOverride === undefined) {
      window.showToast?.(`✓ 已确认箱体 #${box.id} 为有效样本`, 'ok', 1800);
    }
  }

  function toggleRejectReason(tag) {
    if (!isFrameSynced()) return;
    const box = SHELF.filtered[SHELF.selIdx];
    if (!box) return;
    const prev = reviewForBox(box);
    const curReason = (prev.state === 'exact' && prev.record?.verdict === 'rejected') ? (prev.record.reason || '') : '';
    const parts = curReason ? curReason.split('、').filter(Boolean) : [];
    const idx = parts.indexOf(tag);
    if (idx >= 0) parts.splice(idx, 1); else parts.push(tag);
    setBoxVerdict('rejected', parts.join('、'));
  }

  function exportReviewsJson() {
    if (isBlind()) return;
    const records = Object.values(SHELF.reviews).sort((a, b) => (b.reviewedAt || 0) - (a.reviewedAt || 0));
    if (!records.length) {
      window.showToast?.('暂无已确认的箱体样本可导出', 'info', 2000);
      return;
    }
    const sym = SHELF._frame?.sym || curSym();
    const tf = SHELF._frame?.tf || curTf();
    const payload = {
      schemaVersion: ShelfCore.REVIEW_SCHEMA_VERSION,
      detectorVersion: ShelfCore.VERSION,
      exportedAt: new Date().toISOString(),
      activeCfg: activeCfg(),
      summary: ShelfCore.summarizeReviews(SHELF.reviews, sym, tf),
      records,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flat-box-reviews-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    window.showToast?.(`✓ 已导出 ${records.length} 条箱体确认样本`, 'ok', 2200);
  }

  async function importReviewsFile(file) {
    if (isBlind() || !file) return;
    if (Number.isFinite(file.size) && file.size > MAX_IMPORT_BYTES) {
      window.showToast?.('导入失败：文件超过 10 MB 上限', 'err', 2800);
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const { records, truncated } = ShelfCore.sanitizeReviewList(parsed);
      if (!records.length) {
        window.showToast?.('未找到有效的箱体标注记录', 'warn', 2400);
        return;
      }
      if (truncated || records.length > ShelfCore.MAX_REVIEWS) {
        window.showToast?.(`导入已拦截：文件记录超过单库 ${ShelfCore.MAX_REVIEWS} 条上限`, 'err', 3200);
        return;
      }
      const nextMap = cloneReviewMap(SHELF.reviews);
      let added = 0, updated = 0, overwritten = 0;
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (Object.prototype.hasOwnProperty.call(nextMap, rec.key)) {
          if (nextMap[rec.key]?.verdict !== rec.verdict) overwritten++;
          updated++;
        } else {
          added++;
        }
        nextMap[rec.key] = rec;
      }
      if (!commitReviews(nextMap).ok) return;
      applyFilter();
      renderHud();
      requestRedraw();
      const extra = overwritten ? `，覆盖原有结论 ${overwritten} 条` : '';
      window.showToast?.(`✓ 已导入样本（新增 ${added} / 更新 ${updated}${extra}）`, 'ok', 2800);
    } catch {
      window.showToast?.('导入失败：JSON 文件格式无效', 'err', 2600);
    }
  }

  function clearCurrentSymReviews() {
    if (isBlind()) return;
    if (!isFrameSynced()) {
      window.showToast?.('周期切换加载中，请稍后再操作', 'info', 1800);
      return;
    }
    const { sym, tf } = SHELF._frame;
    const scope = `${sym}|${tf}`;
    const removed = [];
    for (const k of Object.keys(SHELF.reviews)) {
      const r = SHELF.reviews[k];
      if (r && r.symbol === sym && r.tf === tf) removed.push(r);
    }
    if (!removed.length) {
      resetClearArm();
      window.showToast?.(`当前 ${sym} ${tf} 没有已标注样本`, 'info', 1800);
      return;
    }
    if (SHELF._clearArmedScope !== scope) {
      SHELF._clearArmedScope = scope;
      clearTimeout(SHELF._clearArmTimer);
      SHELF._clearArmTimer = setTimeout(() => {
        SHELF._clearArmedScope = '';
        renderHud();
      }, 3500);
      renderHud();
      return;
    }
    resetClearArm();
    const backup = removed.map(r => JSON.parse(JSON.stringify(r)));
    const nextMap = cloneReviewMap(SHELF.reviews);
    for (const r of removed) delete nextMap[r.key];
    if (!commitReviews(nextMap).ok) return;
    SHELF._pinKey = '';
    applyFilter();
    renderHud();
    requestRedraw();

    window.showToast?.(`已清空 ${sym} ${tf} 的 ${backup.length} 条标注`, 'info', {
      ms: 5500,
      action: {
        label: '撤销',
        onClick: () => {
          // 安全合并撤销：保留清空后新做的标注（按精确 key 与 IoU > 0.5 双重防冲突）
          const merged = cloneReviewMap(SHELF.reviews);
          const idx = ShelfCore.createReviewIndex(merged, sym, tf);
          let restored = 0;
          for (const rec of backup) {
            if (Object.prototype.hasOwnProperty.call(merged, rec.key)) continue;
            if (idx.findOverlappingRecords(rec.startTime, rec.endTime).length > 0) continue;
            merged[rec.key] = rec;
            restored++;
          }
          if (!commitReviews(merged).ok) return;
          applyFilter();
          renderHud();
          requestRedraw();
          window.showToast?.(`✓ 已恢复 ${sym} ${tf} 的 ${restored} 条标注`, 'ok', 1800);
        },
      },
    });
  }

  // ---- 绘图与点击命中共用同一投影几何，确保视觉与点选完全一致 ----
  function projectBoxRect(box, series, X) {
    if (!box || !series || typeof X !== 'function') return null;
    const x1 = X(box.startTime), x2 = X(box.endTime);
    const yHi = series.priceToCoordinate(box.hBox), yLo = series.priceToCoordinate(box.lBox);
    if (x1 == null || x2 == null || yHi == null || yLo == null) return null;
    return {
      bx: Math.min(x1, x2) - 3,
      bw: Math.max(8, Math.abs(x2 - x1) + 6),
      by: Math.min(yHi, yLo),
      bh: Math.max(4, Math.abs(yLo - yHi)),
    };
  }

  function visibleSliceIndices(boxes) {
    if (!boxes.length) return [0, 0];
    try {
      const vr = typeof chart !== 'undefined' && chart?.timeScale ? chart.timeScale().getVisibleRange() : null;
      if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
        // boxes 按 startTime/endTime 严格递增（互不重叠），二分定位首个 endTime >= vr.from
        let lo = 0, hi = boxes.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if ((boxes[mid].breakTime ?? boxes[mid].endTime) < vr.from) lo = mid + 1;
          else hi = mid;
        }
        const start = Math.max(0, lo - 1);
        let end = start;
        while (end < boxes.length && boxes[end].startTime <= vr.to) end++;
        return [start, Math.min(boxes.length, end + 1)];
      }
    } catch {}
    return [0, boxes.length];
  }

  // ---- Lightweight Charts Canvas Overlay Primitive（纯箱体 + 确认状态徽标）----
  class ShelfRenderer {
    constructor(prim) { this._prim = prim; }
    draw(target) {
      if (!isActive() || !SHELF.filtered.length || !isFrameSynced()) return;
      if (typeof timeToX !== 'function') return;
      const series = this._prim._series;
      const th = typeof themeKey === 'function' ? themeKey() : 'dark';
      const dark = th !== 'light';
      const sel = SHELF.filtered[SHELF.selIdx] || null;
      const [visStart, visEnd] = visibleSliceIndices(SHELF.filtered);

      target.useMediaCoordinateSpace(scope => {
        const ctx = scope.context;
        const W = scope.mediaSize?.width || 1600;
        const H = scope.mediaSize?.height || 600;
        const X = ts => timeToX(ts);
        const Y = p => series.priceToCoordinate(p);

        const colNeutral = dark ? '#38bdf8' : '#0284c7';
        const colUp = dark ? '#10b981' : '#059669';
        const colDn = dark ? '#ef4444' : '#dc2626';
        const colWarn = dark ? '#f59e0b' : '#d97706';
        const colMuted = dark ? '#94a3b8' : '#64748b';
        const font = typeof FONT !== 'undefined' ? FONT : 'sans-serif';

        for (let idx = visStart; idx < visEnd; idx++) {
          const box = SHELF.filtered[idx];
          const rect = projectBoxRect(box, series, X);
          if (!rect) continue;
          const { bx, bw, by, bh } = rect;
          if (bx + bw < -60 || bx > W + 60) continue;

          const isSel = sel && box.id === sel.id;
          const rev = reviewForBox(box);
          const isConfirmed = rev.state === 'exact' && rev.record?.verdict === 'confirmed';
          const isRejected = rev.state === 'exact' && rev.record?.verdict === 'rejected';
          const isStale = rev.state === 'stale_cfg' || rev.state === 'stale_overlap';

          const accent = isConfirmed
            ? colUp
            : isRejected
              ? colMuted
              : (box.breakDir === 1 ? colUp : (box.breakDir === -1 ? colDn : colNeutral));

          ctx.save();
          if (isRejected) {
            ctx.fillStyle = isSel ? 'rgba(148,163,184,0.12)' : 'rgba(148,163,184,0.05)';
          } else if (isConfirmed || box.breakDir === 1) {
            ctx.fillStyle = isSel ? 'rgba(16,185,129,0.18)' : (isConfirmed ? 'rgba(16,185,129,0.13)' : 'rgba(16,185,129,0.08)');
          } else if (box.breakDir === -1) {
            ctx.fillStyle = isSel ? 'rgba(239,68,68,0.16)' : 'rgba(239,68,68,0.08)';
          } else {
            ctx.fillStyle = isSel ? 'rgba(56,189,248,0.16)' : 'rgba(56,189,248,0.08)';
          }
          ctx.fillRect(bx, by, bw, bh);

          ctx.strokeStyle = isStale && !isSel ? colWarn : accent;
          ctx.globalAlpha = isSel ? 0.96 : (isConfirmed ? 0.85 : isRejected ? 0.35 : 0.50);
          ctx.lineWidth = isSel ? 1.8 : (isConfirmed ? 1.4 : 1);
          ctx.setLineDash(isSel || isConfirmed ? [] : (isRejected ? [2, 4] : [3, 3]));
          ctx.strokeRect(bx, by, bw, bh);
          ctx.setLineDash([]);

          // 编号 + 根数 + 审核态小标
          const badge = isConfirmed ? ' ✓' : isRejected ? ' ✕' : (isStale ? (rev.record?.verdict === 'confirmed' ? ' ↻✓' : ' ↻✕') : '');
          ctx.globalAlpha = isSel ? 1 : (isRejected ? 0.55 : 0.85);
          ctx.font = `${isSel || isConfirmed ? '700 ' : ''}10px ${font}`;
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = isStale ? colWarn : accent;
          ctx.fillText(`#${box.id} · ${box.bars}根${badge}`, bx + 2, Math.max(12, by - 3));

          if (isSel) {
            const yMid = Y(box.midBox);
            if (yMid != null) {
              ctx.globalAlpha = 0.45;
              ctx.strokeStyle = accent;
              ctx.lineWidth = 1;
              ctx.setLineDash([2, 3]);
              ctx.beginPath();
              ctx.moveTo(bx, yMid);
              ctx.lineTo(bx + bw, yMid);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            const xt = X(box.triggerTime);
            if (xt != null) {
              ctx.globalAlpha = 0.85;
              ctx.fillStyle = colNeutral;
              ctx.beginPath();
              ctx.arc(xt, by, 3, 0, Math.PI * 2);
              ctx.fill();
            }

            const drawEdgeTag = (y, text) => {
              ctx.globalAlpha = 0.95;
              ctx.font = `600 10px ${font}`;
              ctx.textBaseline = 'middle';
              const tw = ctx.measureText(text).width;
              const lx = Math.min(bx + bw + 5, W - tw - 8);
              ctx.fillStyle = dark ? 'rgba(15,23,42,0.90)' : 'rgba(255,255,255,0.94)';
              ctx.fillRect(lx - 3, y - 7, tw + 6, 14);
              ctx.fillStyle = accent;
              ctx.fillText(text, lx, y);
            };
            // 上下沿价格标签保持 ≥ 16px 最小间距，避免窄箱体时标签互相重叠
            let yTopTag = by;
            let yBotTag = by + bh;
            if (yBotTag - yTopTag < 16) {
              const yc = Math.max(16, Math.min(H - 16, (yTopTag + yBotTag) / 2));
              yTopTag = yc - 8;
              yBotTag = yc + 8;
            }
            drawEdgeTag(Math.max(8, yTopTag), `上 ${fmtPx(box.hBox)}`);
            drawEdgeTag(Math.min(H - 8, yBotTag), `下 ${fmtPx(box.lBox)}`);

            if (box.breakTime != null && box.breakPrice != null) {
              const xb = X(box.breakTime), yb = Y(box.breakPrice);
              if (xb != null && yb != null) {
                ctx.globalAlpha = 1;
                ctx.fillStyle = box.breakDir === 1 ? colUp : colDn;
                ctx.beginPath();
                const d = box.breakDir === 1 ? -1 : 1;
                ctx.moveTo(xb, yb + d * 6);
                ctx.lineTo(xb - 4.5, yb - d * 3.5);
                ctx.lineTo(xb + 4.5, yb - d * 3.5);
                ctx.closePath();
                ctx.fill();
              }
            }
          }
          ctx.restore();
        }
      });
    }
  }

  class ShelfView {
    constructor(prim) { this._prim = prim; this._renderer = new ShelfRenderer(prim); }
    update() {}
    renderer() { return this._renderer; }
  }

  class ShelfPrimitive {
    constructor(series) { this._series = series; this._view = new ShelfView(this); this._req = null; }
    attached(p) { this._req = p.requestUpdate; }
    updateAllViews() {}
    paneViews() { return [this._view]; }
  }

  function requestRedraw() {
    if (SHELF._prim && SHELF._prim._req) SHELF._prim._req();
  }

  // ---- 紧凑底部纯箱体核对与确认条 ----
  function ensureHud() {
    if (SHELF._hud) return SHELF._hud;
    const host = document.querySelector('.chart-box');
    if (!host) return null;
    const el = document.createElement('div');
    el.id = 'shelfHud';
    el.className = 'shelf-hud';
    el.hidden = true;
    host.appendChild(el);
    el.addEventListener('click', onHudClick);
    el.addEventListener('input', onHudInput);
    el.addEventListener('change', onHudChange);
    el.addEventListener('keydown', onHudKeydown);
    SHELF._hud = el;
    return el;
  }

  function onHudClick(e) {
    const btn = e.target.closest('[data-sh]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.sh;
    if (act === 'prev') stepSel(-1);
    else if (act === 'next') stepSel(1);
    else if (act === 'focus') focusSelected(true);
    else if (act === 'filter') {
      SHELF._pinKey = '';
      SHELF.filter = btn.dataset.val || 'all';
      applyFilter();
      focusSelected(true);
    } else if (act === 'cfg') {
      SHELF.cfgOpen = !SHELF.cfgOpen;
      if (SHELF.cfgOpen && !SHELF.draftCfg) {
        SHELF.draftCfg = activeCfg();
        SHELF._draftRaw = null;
        SHELF._draftInvalid = false;
      }
      renderHud();
    } else if (act === 'apply-cfg') {
      applyDraftCfg();
    } else if (act === 'reset-cfg') {
      stageDefaultCfg();
    } else if (act === 'verdict') {
      setBoxVerdict(btn.dataset.val);
    } else if (act === 'reason') {
      toggleRejectReason(btn.dataset.val || '');
    } else if (act === 'done-reject') {
      stepSel(1);
    } else if (act === 'to-struct') {
      const box = SHELF.filtered[SHELF.selIdx];
      if (box && typeof window.StructureAnnotator?.importShelfBox === 'function') {
        const rev = reviewForBox(box);
        const verdict = rev.state === 'exact' ? (rev.record?.verdict || '') : '';
        window.StructureAnnotator.importShelfBox(box, verdict);
      }
    } else if (act === 'export') {
      exportReviewsJson();
    } else if (act === 'clear-reviews') {
      clearCurrentSymReviews();
    } else if (act === 'close') {
      setOn(false);
    }
  }

  function onHudInput(e) {
    const inp = e.target.closest('[data-sh-param]');
    if (!inp) return;
    validateLiveDraftInputs();
    syncDraftUiState();
  }

  function onHudChange(e) {
    if (e.target.matches('[data-sh-autonext]')) {
      SHELF.autoNext = !!e.target.checked;
      savePrefs();
      return;
    }
    if (e.target.matches('[data-sh-import]')) {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (f) importReviewsFile(f);
    }
  }

  function onHudKeydown(e) {
    if (e.key === 'Enter' && e.target.matches('[data-sh-param]')) {
      e.preventDefault();
      applyDraftCfg();
    }
  }

  function renderHud() {
    const el = ensureHud();
    if (!el) return;
    if (!isActive()) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const synced = isFrameSynced();
    const blind = isBlind();
    el.dataset.blind = blind ? '1' : '0';
    const dirty = !SHELF._draftInvalid && isDraftDirty();
    const total = SHELF.filtered.length;
    const b = synced ? (SHELF.filtered[SHELF.selIdx] || null) : null;
    const sym = SHELF._frame?.sym || curSym();
    const tf = SHELF._frame?.tf || curTf();
    const replayHint = blind ? ' · 练习因果' : (SHELF._frame?.replay ? ' · 复盘因果' : '');
    const title = blind
      ? `纯箱体 · 练习 · ${esc(tf)}${replayHint}`
      : `纯箱体 · ${esc(synced ? sym : curSym())} ${esc(synced ? tf : curTf())}${replayHint}`;
    const sum = blind ? { allTotal: 0, allConfirmed: 0, allRejected: 0, curTotal: 0 }
      : ShelfCore.summarizeReviews(SHELF.reviews, sym, tf);

    const fBtn = (val, lbl) =>
      `<button type="button" class="sh-pill${SHELF.filter === val ? ' active' : ''}" data-sh="filter" data-val="${val}" ${synced ? '' : 'disabled'}>${lbl}</button>`;

    const numInput = (key, label, step, min, max) => {
      const valStr = draftFieldDisplay(key);
      const t = valStr.trim();
      const num = t === '' ? NaN : Number(t);
      const bad = !Number.isFinite(num) || num < min || num > max;
      return `<label>${label}<input type="number" step="${step}" min="${min}" max="${max}" value="${esc(valStr)}" class="${bad ? 'is-invalid' : ''}" data-sh-param="${key}"></label>`;
    };

    const cfgHtml = SHELF.cfgOpen ? `
      <div class="sh-cfg">
        ${numInput('minBars', '最少根数', 1, 4, 25)}
        ${numInput('maxCloseAtr', '收盘带≤A60', 0.05, 0.3, 3.0)}
        ${numInput('maxCoreBoxAtr', '核心箱≤A60', 0.1, 0.6, 5.0)}
        ${numInput('maxMeanBodyAtr', '均实体≤A60', 0.05, 0.15, 1.5)}
        ${numInput('maxDriftAtr', '重心偏≤A60', 0.05, 0.05, 1.0)}
        <div class="sh-cfg-actions">
          <button type="button" class="sh-btn sh-apply${dirty ? ' is-dirty' : ''}" data-sh="apply-cfg" ${(dirty && synced && !SHELF._draftInvalid) ? '' : 'disabled'}>应用参数</button>
          <button type="button" class="sh-btn" data-sh="reset-cfg" ${synced ? '' : 'disabled'}>填入默认</button>
        </div>
        <div class="sh-cfg-hint${SHELF._draftInvalid ? ' is-err' : ''}" ${(dirty || SHELF._draftInvalid) ? '' : 'hidden'}>${SHELF._draftInvalid ? '存在空值或超范围参数，请修正后再点击「应用参数」' : '参数已修改，点击「应用参数」刷新全图后再逐框确认'}</div>
      </div>` : '';

    let bodyHtml = !synced
      ? `<div class="sh-empty sh-loading">${blind ? '正在加载练习窗口的箱体…' : `正在切换至 ${esc(curSym())} ${esc(curTf())}，等待 K 线加载完成后开放标注…`}</div>`
      : '<div class="sh-empty">当前筛选下暂无箱体，可切换筛选标签或点 ⚙ 调整参数。</div>';

    if (b) {
      const rev = reviewForBox(b);
      const isOk = rev.state === 'exact' && rev.record?.verdict === 'confirmed';
      const isNo = rev.state === 'exact' && rev.record?.verdict === 'rejected';
      const isStale = rev.state === 'stale_cfg' || rev.state === 'stale_overlap';
      const stCls = b.breakDir === 1 ? 'up' : (b.breakDir === -1 ? 'down' : '');
      const activeReasons = isNo && rev.record?.reason ? new Set(rev.record.reason.split('、').filter(Boolean)) : new Set();

      const stalePrefix = rev.reason === 'bounds_shifted' ? '相近区间曾标为' : '旧参数/旧版本下曾标为';
      const staleHtml = isStale
        ? `<div class="sh-stale">↻ ${stalePrefix}「${rev.record?.verdict === 'confirmed' ? '确认有效' : '误报排除'}」，请按当前箱体再次确认</div>`
        : '';

      const showDoneNext = isNo && (SHELF.autoNext || SHELF.filter === 'unreviewed') && total > 1;
      const reasonHtml = isNo ? `
        <div class="sh-reasons">
          <span class="sh-reason-lbl">排除原因：</span>
          ${ShelfCore.REJECT_REASONS.map(r => `<button type="button" class="sh-pill${activeReasons.has(r) ? ' active' : ''}" data-sh="reason" data-val="${esc(r)}">${esc(r)}</button>`).join('')}
          ${showDoneNext ? '<button type="button" class="sh-btn sh-done-next" data-sh="done-reject">下个 →</button>' : ''}
        </div>` : '';

      bodyHtml = `
        <div class="sh-meta">
          <b class="${stCls}">#${b.id}</b>
          <span>${esc(fmtBoxTime(b.startTime, tf))} ~ ${esc(fmtBoxTime(b.endTime, tf))}</span>
          <span>共 ${b.bars} 根</span>
          <span class="sh-status ${stCls}">${esc(b.statusLabel)}</span>
          ${blind ? '' : '<button type="button" class="sh-link" data-sh="focus" title="把图表视角重新居中到该箱体">定位</button>'}
        </div>
        <div class="sh-grid">
          <span>收盘带 <b>${b.closeSpanAtr}A</b> (${b.closeSpanPct}%)</span>
          <span>核心箱宽 <b>${b.boxAtr}A</b> (${b.boxPct}%)</span>
          <span>均实体 <b>${b.meanBodyAtr}A</b> · 单根≤${b.maxBodyAtr}A</span>
          <span>重心偏移 <b>${b.driftAtr}A</b></span>
          <span>上沿 <b>${esc(fmtPx(b.hBox))}</b></span>
          <span>下沿 <b>${esc(fmtPx(b.lBox))}</b></span>
          <span>多单止损参考 <b class="down">${esc(fmtPx(b.stopLongRef))}</b></span>
          <span>空单止损参考 <b class="up">${esc(fmtPx(b.stopShortRef))}</b></span>
        </div>
        ${staleHtml}
        <div class="sh-review">
          <button type="button" class="sh-act sh-act-ok${isOk ? ' active' : ''}" data-sh="verdict" data-val="confirmed" title="确认这个框符合你的箱体逻辑（再次点击可撤销）">${isOk ? '✓ 已确认有效' : '✓ 确认有效'}</button>
          <button type="button" class="sh-act sh-act-no${isNo ? ' active' : ''}" data-sh="verdict" data-val="rejected" title="标记为误报排除，用于后续算法过滤优化（再次点击可撤销）">${isNo ? '✕ 已排除误报' : '✕ 误报排除'}</button>
          <button type="button" class="sh-btn sh-to-struct" data-sh="to-struct" title="一键转存到右侧「结构」标注库，参与后续行情统计与 AI 算法导出">转存结构库</button>
          <label class="sh-autonext" title="确认有效后自动跳到下一个箱体（排除误报时停留以便选原因）"><input type="checkbox" data-sh-autonext ${SHELF.autoNext ? 'checked' : ''}>自动下个</label>
        </div>
        ${reasonHtml}`;
    }

    const counts = SHELF._counts || { all: SHELF.items.length, unreviewed: 0, confirmed: 0, rejected: 0, up: 0, down: 0 };
    const isClearArmed = synced && SHELF._clearArmedScope === `${sym}|${tf}`;

    el.innerHTML = `
      <div class="sh-head">
        <span class="sh-title">${title}</span>
        <div class="sh-nav">
          <button type="button" class="sh-btn" data-sh="prev" ${synced && total ? '' : 'disabled'} title="上一个箱体">◀</button>
          <span class="sh-idx">${synced && total ? `${SHELF.selIdx + 1}/${total}` : '0/0'}</span>
          <button type="button" class="sh-btn" data-sh="next" ${synced && total ? '' : 'disabled'} title="下一个箱体">▶</button>
          <button type="button" class="sh-btn${SHELF.cfgOpen ? ' active' : ''}${(dirty || SHELF._draftInvalid) ? ' is-dirty' : ''}" data-sh="cfg" title="调整箱体参数（需点应用生效）">⚙</button>
          <button type="button" class="sh-btn" data-sh="close" title="关闭箱体检测">✕</button>
        </div>
      </div>
      <div class="sh-filters-row">
        ${fBtn('all', `全 ${counts.all}`)}
        ${fBtn('unreviewed', `未审 ${counts.unreviewed}`)}
        ${fBtn('confirmed', `✓${counts.confirmed}`)}
        ${fBtn('rejected', `✕${counts.rejected}`)}
        ${fBtn('up', `上破 ${counts.up}`)}
        ${fBtn('down', `下破 ${counts.down}`)}
      </div>
      ${cfgHtml}
      ${bodyHtml}
      ${blind ? '' : `<div class="sh-foot">
        <span class="sh-corpus" title="已确认与排除样本保存在本地，可导出用于全市场参数/算法优化">样本库 全市场 <b>${sum.allTotal}</b> (✓${sum.allConfirmed}/✕${sum.allRejected})</span>
        <div class="sh-foot-acts">
          <button type="button" class="sh-btn" data-sh="export" ${sum.allTotal ? '' : 'disabled'}>导出 JSON</button>
          <label class="sh-btn sh-imp-lbl">导入<input type="file" accept=".json,application/json" data-sh-import hidden></label>
          <button type="button" class="sh-btn sh-btn-danger${isClearArmed ? ' is-armed' : ''}" data-sh="clear-reviews" ${(synced && sum.curTotal) ? '' : 'disabled'}>${isClearArmed ? '再点确认清空' : '清本品种'}</button>
        </div>
      </div>`}`;
  }

  function setupShelfDetector() {
    if (SHELF._ready) return;
    SHELF._ready = true;
    hydrate();
    if (typeof candleSeries !== 'undefined' && candleSeries && !SHELF._prim) {
      SHELF._prim = new ShelfPrimitive(candleSeries);
      candleSeries.attachPrimitive(SHELF._prim);
    }
    if (typeof chart !== 'undefined' && chart && typeof chart.subscribeClick === 'function') {
      chart.subscribeClick(param => {
        if (!isActive() || !SHELF.filtered.length || !isFrameSynced()) return;
        if (!param || !param.point || typeof timeToX !== 'function' || !SHELF._prim?._series) return;
        const px = param.point.x;
        const py = param.point.y;
        const series = SHELF._prim._series;
        const [visStart, visEnd] = visibleSliceIndices(SHELF.filtered);
        let hit = -1;
        let bestDist = Infinity;
        for (let i = visStart; i < visEnd; i++) {
          const rect = projectBoxRect(SHELF.filtered[i], series, timeToX);
          if (!rect) continue;
          const { bx, bw, by, bh } = rect;
          // 与绘制矩形 + 顶部编号标签区完全一致的 2D 命中判定
          if (px >= bx - 4 && px <= bx + bw + 4 && py >= by - 14 && py <= by + bh + 4) {
            const cx = bx + bw / 2;
            const cy = by + bh / 2;
            const dist = Math.hypot(px - cx, py - cy);
            if (dist < bestDist) {
              bestDist = dist;
              hit = i;
            }
          }
        }
        if (hit >= 0) {
          SHELF._pinKey = '';
          SHELF.selIdx = hit;
          renderHud();
          requestRedraw();
        }
      });
    }
    recompute(true);
  }

  root.ShelfDetector = {
    setup: setupShelfDetector,
    refresh: () => recompute(false),
    recompute: () => recompute(true),
    setLoading,
    setOn,
    toggle: () => setOn(!SHELF.on, true),
    isOn: () => isActive(),
    applyDraftCfg,
    setBoxVerdict,
    exportReviewsJson,
    state: () => SHELF,
  };
  root.shelfDetectorRefresh = () => recompute(false);

  if (root.document) {
    if (root.document.readyState === 'loading') {
      root.document.addEventListener('DOMContentLoaded', setupShelfDetector, { once: true });
    } else {
      setupShelfDetector();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
