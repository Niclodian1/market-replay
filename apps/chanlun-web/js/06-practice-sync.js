// js/06-practice-sync.js — 基于 GitHub Private Gist 的纯前端多设备练习数据同步
// Token 仅存于当前浏览器 localStorage，仅直连 https://api.github.com，永不写入 Gist 或外泄。
(function () {
  'use strict';

  const API_BASE = 'https://api.github.com';
  const CFG_KEY = 'chanlun.gist.sync.v1';
  const RECENT_KEY = 'chan_trainer_recent_v1';
  const TPL_KEY = 'chanlun.quick.templates.v1';
  const SIZE_KEY = 'chanlun.journal.sizing.v1';
  const TOKEN_CREATE_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=chanlun-practice-sync';

  const Core = () => window.PracticeSyncCore;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function genDeviceId() {
    return 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function loadCfg() {
    try {
      const raw = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return {
          token: String(raw.token || ''),
          gistId: String(raw.gistId || ''),
          htmlUrl: String(raw.htmlUrl || ''),
          lastSyncAt: Number(raw.lastSyncAt) || 0,
          lastEtag: String(raw.lastEtag || ''),
          dirty: !!raw.dirty,
          deviceId: String(raw.deviceId || genDeviceId()),
          tombstones: (raw.tombstones && typeof raw.tombstones === 'object') ? { ...raw.tombstones } : {},
          prefsUpdatedAt: {
            recent: Number(raw.prefsUpdatedAt?.recent) || 0,
            templates: Number(raw.prefsUpdatedAt?.templates) || 0,
            sizing: Number(raw.prefsUpdatedAt?.sizing) || 0,
            tags: Number(raw.prefsUpdatedAt?.tags) || 0,
            coverage: Number(raw.prefsUpdatedAt?.coverage) || 0,
          },
        };
      }
    } catch {}
    return {
      token: '', gistId: '', htmlUrl: '', lastSyncAt: 0, lastEtag: '',
      dirty: false, deviceId: genDeviceId(), tombstones: {},
      prefsUpdatedAt: { recent: 0, templates: 0, sizing: 0, tags: 0, coverage: 0 },
    };
  }

  let cfg = loadCfg();
  let panelOpen = false;
  let showSecret = false;
  let status = cfg.token && cfg.gistId ? (cfg.dirty ? 'dirty' : 'ok') : 'idle'; // idle | syncing | ok | dirty | error
  let statusMsg = '';
  let lastStats = null;
  let syncInFlight = null;
  let syncPending = false;
  let debounceTimer = null;
  let initialized = false;

  function saveCfg() {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch {}
  }

  function isConnected() {
    return !!(cfg.token && cfg.gistId);
  }

  function readJsonLS(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      return v == null ? fallback : v;
    } catch { return fallback; }
  }

  function fmtRelTime(ts) {
    if (!ts) return '尚未同步';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 20) return '刚刚';
    if (diff < 60) return `${diff}秒前`;
    if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function friendlyHttpError(code, fallbackText) {
    if (code === 401) return 'Token 无效或已过期，请重新粘贴';
    if (code === 403) return '权限不足（需 gist 权限）或触发 GitHub 限流';
    if (code === 404) return '未找到云端 Gist（可能已在 GitHub 删除）';
    if (code === 422) return 'Gist 写入被拒绝，请稍后重试';
    return fallbackText || `请求失败 (HTTP ${code})`;
  }

  async function ghFetch(pathname, { method = 'GET', token, body, etag } = {}) {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (etag) headers['If-None-Match'] = etag;
    const url = pathname.startsWith('https://') ? pathname : `${API_BASE}${pathname}`;
    let resp;
    try {
      resp = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new Error('网络不可用，数据已保存在本机');
    }
    if (resp.status === 304) return { notModified: true, etag: resp.headers.get('etag') || etag };
    if (!resp.ok) {
      let msg = '';
      try { const j = await resp.json(); msg = j?.message || ''; } catch {}
      const err = new Error(friendlyHttpError(resp.status, msg));
      err.status = resp.status;
      throw err;
    }
    const isJson = (resp.headers.get('content-type') || '').includes('json');
    const data = isJson ? await resp.json() : await resp.text();
    return { notModified: false, data, etag: resp.headers.get('etag') || '' };
  }

  async function readGistFileText(file, token) {
    if (!file) return '';
    if (!file.truncated && typeof file.content === 'string') return file.content;
    if (file.raw_url && file.raw_url.startsWith('https://gist.githubusercontent.com/')) {
      const r = await ghFetch(file.raw_url, { token });
      return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    }
    return typeof file.content === 'string' ? file.content : '';
  }

  async function parseRemoteGist(gist, token) {
    const c = Core();
    const files = gist?.files || {};
    let manifest = null;
    if (files[c.MANIFEST_FILE]) {
      try { manifest = JSON.parse(await readGistFileText(files[c.MANIFEST_FILE], token)); } catch {}
    }
    const bucketNames = new Set(Object.keys(manifest?.buckets || {}));
    for (const fname of Object.keys(files)) {
      const m = /^sessions_(.+)\.json$/.exec(fname);
      if (m) bucketNames.add(m[1].replace(/_/g, '-'));
    }
    const sessions = [];
    const bucketContents = {};
    for (const b of bucketNames) {
      const fname = c.bucketFileName(b);
      const f = files[fname];
      if (!f) continue;
      const text = await readGistFileText(f, token);
      bucketContents[b] = text;
      try {
        const arr = JSON.parse(text);
        if (Array.isArray(arr)) sessions.push(...arr);
      } catch {}
    }
    return {
      manifest,
      sessions,
      bucketContents,
      tombstones: manifest?.tombstones || {},
      recent: manifest?.recent || { updatedAt: 0, items: [] },
      templates: manifest?.templates || { updatedAt: 0, items: [] },
      sizing: manifest?.sizing || { updatedAt: 0, value: null },
      tags: manifest?.tags || { updatedAt: 0, value: null },
      coverage: manifest?.coverage || { updatedAt: 0, value: null },
    };
  }

  async function findExistingGist(token) {
    const c = Core();
    const res = await ghFetch('/gists?per_page=50', { token });
    const list = Array.isArray(res.data) ? res.data : [];
    const matches = list.filter(g =>
      typeof g?.description === 'string' && g.description.includes(c.GIST_MARKER) && g?.files?.[c.MANIFEST_FILE],
    );
    if (!matches.length) return null;
    matches.sort((a, b) => Number(!!a.public) - Number(!!b.public) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    return matches[0];
  }

  async function collectLocalSnapshot() {
    await PracticeStore.ready;
    const allFull = typeof PracticeStore.getAllFull === 'function'
      ? await PracticeStore.getAllFull()
      : PracticeStore.list(true);
    const recentItems = readJsonLS(RECENT_KEY, []);
    const tplItems = readJsonLS(TPL_KEY, []);
    const sizingVal = readJsonLS(SIZE_KEY, null);
    const tagsVal = window.TagStore?.getStoredCatalogForSync?.() || null;
    const covVal = window.ReplayCoverage?.getRawForSync?.() || null;
    return {
      allFull,
      deviceId: cfg.deviceId,
      sessions: allFull,
      tombstones: { ...cfg.tombstones },
      recent: { updatedAt: cfg.prefsUpdatedAt.recent || 0, items: Array.isArray(recentItems) ? recentItems : [] },
      templates: { updatedAt: cfg.prefsUpdatedAt.templates || 0, items: Array.isArray(tplItems) ? tplItems : [] },
      sizing: { updatedAt: cfg.prefsUpdatedAt.sizing || 0, value: sizingVal },
      tags: { updatedAt: cfg.prefsUpdatedAt.tags || (tagsVal?.updatedAt || 0), value: tagsVal },
      coverage: { updatedAt: cfg.prefsUpdatedAt.coverage || (covVal?.updatedAt || 0), value: covVal },
    };
  }

  async function applyLocalUpdates(res, localById) {
    let changedSessions = false;
    for (const s of res.toWriteLocal) {
      const prev = localById.get(s.id);
      let row = s;
      // 保留本机已有的完整 K 线快照（避免远端瘦身版覆盖本机原始 research.bars）
      if (prev?.research?.bars?.length && row?.research && (!row.research.bars || !row.research.bars.length)) {
        row = { ...row, research: { ...row.research, bars: prev.research.bars } };
      }
      await PracticeStore.put(row, { preserveSavedAt: true, silent: true });
      changedSessions = true;
    }
    for (const id of res.toDeleteLocal) {
      if (typeof PracticeStore.remove === 'function') {
        await PracticeStore.remove(id, { silent: true });
        changedSessions = true;
      }
    }
    const upd = res.localPrefsUpdates || {};
    if (upd.recent) {
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(upd.recent.items)); } catch {}
      cfg.prefsUpdatedAt.recent = upd.recent.updatedAt || Date.now();
    }
    if (upd.templates) {
      try { localStorage.setItem(TPL_KEY, JSON.stringify(upd.templates.items.slice(0, 9))); } catch {}
      cfg.prefsUpdatedAt.templates = upd.templates.updatedAt || Date.now();
    }
    if (upd.sizing) {
      try {
        if (upd.sizing.value) localStorage.setItem(SIZE_KEY, JSON.stringify(upd.sizing.value));
      } catch {}
      cfg.prefsUpdatedAt.sizing = upd.sizing.updatedAt || Date.now();
      const levEl = document.getElementById('jLeverage');
      if (levEl && upd.sizing.value?.leverage >= 1 && !(typeof trLocked === 'function' && trLocked())) {
        levEl.value = String(upd.sizing.value.leverage);
      }
      const expEl = document.getElementById('jExpect');
      if (expEl && upd.sizing.value?.expect) expEl.value = upd.sizing.value.expect;
      window.syncQuickOrderPrefs?.(upd.sizing.value);
    }
    if (upd.tags && upd.tags.value) {
      cfg.prefsUpdatedAt.tags = upd.tags.updatedAt || Date.now();
      window.TagStore?.applyRemoteCatalog?.(upd.tags.value);
    }
    if (upd.coverage && upd.coverage.value) {
      cfg.prefsUpdatedAt.coverage = upd.coverage.updatedAt || Date.now();
      window.ReplayCoverage?.applyRemoteSync?.(upd.coverage.value);
    }
    cfg.tombstones = res.tombstones || {};
    if (changedSessions) {
      window.refreshPracticeUI?.();
      window.TagStore?.refreshTagBadges?.();
      window.CoverageUI?.refresh?.();
    }
  }

  async function runSyncOnce({ force = false, silent = true, suppressPullToast = false } = {}) {
    if (!isConnected()) return { skipped: true };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      status = cfg.dirty ? 'dirty' : 'error';
      statusMsg = '离线中，联网后自动同步';
      render();
      if (!silent) window.showToast?.('⚠ 当前离线，数据已保存在本机', 'warn');
      return { offline: true };
    }
    const c = Core();
    if (!c) return { skipped: true };

    status = 'syncing';
    statusMsg = '同步中…';
    render();

    const useEtag = !force && !cfg.dirty && cfg.lastEtag ? cfg.lastEtag : '';
    try {
      const got = await ghFetch(`/gists/${encodeURIComponent(cfg.gistId)}`, { token: cfg.token, etag: useEtag });
      if (got.notModified) {
        cfg.lastSyncAt = Date.now();
        cfg.dirty = false;
        saveCfg();
        status = 'ok';
        statusMsg = `已同步 · ${fmtRelTime(cfg.lastSyncAt)}`;
        render();
        if (!silent) window.showToast?.('✓ 云端已是最新，无需更新', 'ok', 1800);
        return { unchanged: true };
      }

      const gist = got.data;
      if (gist?.html_url) cfg.htmlUrl = gist.html_url;
      const remote = await parseRemoteGist(gist, cfg.token);
      const local = await collectLocalSnapshot();
      const localById = new Map(local.allFull.map(s => [s.id, s]));
      const merged = c.merge(local, remote, Date.now());

      await applyLocalUpdates(merged, localById);

      let nextEtag = got.etag || '';
      if (merged.needsPush) {
        const patched = await ghFetch(`/gists/${encodeURIComponent(cfg.gistId)}`, {
          method: 'PATCH',
          token: cfg.token,
          body: { description: c.GIST_DESC, files: merged.patchFiles },
        });
        nextEtag = patched.etag || '';
        if (patched.data?.html_url) cfg.htmlUrl = patched.data.html_url;
      }

      cfg.lastSyncAt = Date.now();
      cfg.lastEtag = nextEtag;
      cfg.dirty = false;
      saveCfg();

      lastStats = merged.stats;
      status = 'ok';
      statusMsg = `已同步 ${merged.stats.total} 局 · ${fmtRelTime(cfg.lastSyncAt)}`;
      render();

      if (!silent) {
        const parts = [];
        if (merged.stats.pulled) parts.push(`拉取 ${merged.stats.pulled} 局`);
        if (merged.stats.pushed) parts.push(`上传 ${merged.stats.pushed} 局`);
        if (merged.stats.deletedLocal) parts.push(`同步删除 ${merged.stats.deletedLocal} 局`);
        window.showToast?.(`✓ 云同步完成${parts.length ? '（' + parts.join('，') + '）' : '（已是最新）'}`, 'ok', 2400);
      } else if (!suppressPullToast && merged.stats.pulled > 0) {
        window.showToast?.(`☁ 已从云端同步 ${merged.stats.pulled} 局练习记录`, 'ok', 2600);
      }
      return { ok: true, stats: merged.stats };
    } catch (err) {
      status = 'error';
      statusMsg = err?.message || '同步失败';
      render();
      if (!silent) window.showToast?.(`⚠ 云同步失败：${statusMsg}`, 'err', 3600);
      return { error: err };
    }
  }

  function syncNow(opts = {}) {
    if (syncInFlight) {
      syncPending = true;
      return syncInFlight;
    }
    syncInFlight = (async () => {
      try {
        return await runSyncOnce(opts);
      } finally {
        syncInFlight = null;
        if (syncPending) {
          syncPending = false;
          scheduleSync(600);
        }
      }
    })();
    return syncInFlight;
  }

  function scheduleSync(delayMs = 1500) {
    if (!isConnected()) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      syncNow({ force: false, silent: true });
    }, delayMs);
  }

  async function connect(rawInput) {
    const c = Core();
    if (!c) return;
    let cred;
    try {
      cred = c.parseCredentialInput(rawInput);
    } catch (err) {
      status = 'error';
      statusMsg = err.message;
      render();
      window.showToast?.(`⚠ ${err.message}`, 'warn', 3000);
      return;
    }

    status = 'syncing';
    statusMsg = cred.fromPairing ? '正在验证配对码…' : '正在连接 GitHub…';
    render();

    try {
      let gistId = cred.gistId || '';
      let htmlUrl = '';
      let created = false;
      if (gistId) {
        const check = await ghFetch(`/gists/${encodeURIComponent(gistId)}`, { token: cred.token });
        htmlUrl = check.data?.html_url || '';
      } else {
        const found = await findExistingGist(cred.token);
        if (found) {
          gistId = found.id;
          htmlUrl = found.html_url || '';
        } else {
          const initManifest = {
            format: c.FORMAT, schema: c.SCHEMA, updatedAt: Date.now(), deviceId: cfg.deviceId,
            buckets: {}, tombstones: {},
            recent: { updatedAt: 0, items: [] },
            templates: { updatedAt: 0, items: [] },
            sizing: { updatedAt: 0, value: null },
          };
          const made = await ghFetch('/gists', {
            method: 'POST',
            token: cred.token,
            body: {
              description: c.GIST_DESC,
              public: false,
              files: { [c.MANIFEST_FILE]: { content: JSON.stringify(initManifest) } },
            },
          });
          gistId = made.data?.id || '';
          htmlUrl = made.data?.html_url || '';
          created = true;
        }
      }
      if (!gistId) throw new Error('未能获取云端 Gist ID');
      cfg.token = cred.token;
      cfg.gistId = gistId;
      cfg.htmlUrl = htmlUrl;
      cfg.lastEtag = '';
      cfg.dirty = true;
      saveCfg();
      panelOpen = false;
      const res = await syncNow({ force: true, silent: true, suppressPullToast: true });
      if (res?.ok || res?.unchanged) {
        const st = res.stats;
        const detail = created ? '已创建私密 Gist 并上传本机记录'
          : (st?.pulled ? `已连接并合并云端 ${st.pulled} 局` : '已连接并完成双向合并');
        window.showToast?.(`☁ ${detail}`, 'ok', 3000);
      }
    } catch (err) {
      status = 'error';
      statusMsg = err?.message || '连接失败';
      render();
      window.showToast?.(`⚠ ${statusMsg}`, 'err', 3600);
    }
  }

  function disconnect() {
    clearTimeout(debounceTimer);
    cfg.token = '';
    cfg.gistId = '';
    cfg.htmlUrl = '';
    cfg.lastSyncAt = 0;
    cfg.lastEtag = '';
    cfg.dirty = false;
    cfg.tombstones = {};
    saveCfg();
    status = 'idle';
    statusMsg = '';
    lastStats = null;
    panelOpen = false;
    render();
    window.showToast?.('已断开云同步（本机与云端数据均保留）', 'info', 2400);
  }

  async function copyPairingCode() {
    const c = Core();
    if (!c || !isConnected()) return;
    const code = c.encodePairingCode(cfg.token, cfg.gistId);
    try {
      await navigator.clipboard.writeText(code);
      window.showToast?.('✓ 已复制配对码（含 Token，请仅发给自己并勿公开）', 'ok', 3400);
    } catch {
      window.prompt('复制下方配对码并在另一台设备粘贴（含 Token，请勿公开）：', code);
    }
  }

  function markPrefsDirty(kind) {
    if (!kind || !(kind in cfg.prefsUpdatedAt)) return;
    cfg.prefsUpdatedAt[kind] = Date.now();
    cfg.dirty = true;
    saveCfg();
    if (isConnected()) {
      if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
      scheduleSync(2500);
    }
  }

  function handleStoreChange(ev) {
    if (!ev || ev.silent) return;
    const now = Date.now();
    if (ev.type === 'put') {
      if (ev.session?.cond === '进行中') return;
      const key = String(ev.id);
      if (cfg.tombstones[key]) delete cfg.tombstones[key];
      cfg.dirty = true;
      saveCfg();
      if (isConnected()) {
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
        scheduleSync(1500);
      }
    } else if (ev.type === 'remove') {
      cfg.tombstones[String(ev.id)] = now;
      cfg.dirty = true;
      saveCfg();
      if (isConnected()) {
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
        scheduleSync(1500);
      }
    } else if (ev.type === 'clear') {
      for (const id of (ev.ids || [])) cfg.tombstones[String(id)] = now;
      cfg.dirty = true;
      saveCfg();
      if (isConnected()) {
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步（稍后上传清零）'; render(); }
        // 留出 6.5 秒窗口，若用户点「撤销清零」则不会上传删除标记
        scheduleSync(6500);
      }
    }
  }

  function render() {
    const host = document.getElementById('practiceSyncCard');
    if (!host) return;
    const connected = isConnected();
    const dotCls = status === 'syncing' ? 'is-syncing'
      : status === 'ok' ? 'is-ok'
      : status === 'dirty' ? 'is-dirty'
      : status === 'error' ? 'is-err' : 'is-idle';
    const sub = status === 'syncing' ? (statusMsg || '同步中…')
      : status === 'error' ? (statusMsg || '同步失败')
      : connected
        ? (cfg.dirty ? '有本地变更待同步' : `已同步${lastStats ? ` ${lastStats.total} 局` : ''} · ${fmtRelTime(cfg.lastSyncAt)}`)
        : '未连接 · 仅保存在本机';
    const shortGist = connected ? cfg.gistId.slice(0, 8) + '…' : '';
    const gistHref = cfg.htmlUrl || (connected ? `https://gist.github.com/${encodeURIComponent(cfg.gistId)}` : '');

    host.innerHTML = `
      <div class="ps-head">
        <span class="ps-dot ${dotCls}" aria-hidden="true"></span>
        <div class="ps-title-wrap">
          <b class="ps-title">多端云同步</b>
          <span class="ps-sub" title="${esc(sub)}">${esc(sub)}</span>
        </div>
        <div class="ps-acts">
          ${connected ? `<button type="button" class="btn btn-ghost ps-btn" data-ps-act="sync" ${status === 'syncing' ? 'disabled' : ''}>${status === 'syncing' ? '同步中' : '立即同步'}</button>` : ''}
          <button type="button" class="btn btn-ghost ps-btn${panelOpen ? ' active' : ''}" data-ps-act="toggle">${panelOpen ? '收起' : (connected ? '设置' : '开启同步')}</button>
        </div>
      </div>
      ${panelOpen ? `
        <div class="ps-body">
          ${connected ? `
            <div class="ps-meta">私密 Gist：<code class="tnum">${esc(shortGist)}</code> · 仅本人可见</div>
            <div class="ps-btn-row">
              <button type="button" class="btn ps-btn ps-btn-accent" data-ps-act="pair">复制配对码</button>
              <a class="btn btn-ghost ps-btn" href="${esc(gistHref)}" target="_blank" rel="noopener noreferrer">查看 Gist ↗</a>
              <button type="button" class="btn btn-ghost btn-danger ps-btn" data-ps-act="disconnect">断开</button>
            </div>
            <div class="ps-divider"></div>
          ` : ''}
          <label class="ps-field">
            <span>${connected ? '更换 Token 或配对码' : 'GitHub Token（gist 权限）或配对码'}</span>
            <div class="ps-inp-wrap">
              <input type="${showSecret ? 'text' : 'password'}" class="ps-inp" data-ps-input autocomplete="off" spellcheck="false" placeholder="${connected ? '留空不变；粘贴新 Token / CLSYNC1:...' : '粘贴 ghp_... / github_pat_... 或 CLSYNC1:...'}">
              <button type="button" class="btn btn-ghost ps-eye" data-ps-act="eye" title="${showSecret ? '隐藏' : '显示'}">${showSecret ? '隐' : '显'}</button>
            </div>
          </label>
          <div class="ps-btn-row">
            <button type="button" class="btn ps-btn ps-btn-primary" data-ps-act="connect" ${status === 'syncing' ? 'disabled' : ''}>${connected ? '更新并同步' : '连接并同步'}</button>
            <a class="ps-link" href="${TOKEN_CREATE_URL}" target="_blank" rel="noopener noreferrer">去 GitHub 生成 Token ↗</a>
          </div>
          <p class="ps-hint">纯前端直连你自己的私密 GitHub Gist（0 服务器）。Token 仅存本机浏览器；配对码含 Token，仅限发给自己用于快速绑定手机/电脑。自动同步：练习局明细、错题标星、战绩统计、已练避重、自定义标签与下单模板。</p>
        </div>
      ` : ''}
    `;
  }

  function onHostClick(e) {
    const btn = e.target.closest('[data-ps-act]');
    if (!btn) return;
    const act = btn.dataset.psAct;
    if (act === 'toggle') {
      panelOpen = !panelOpen;
      render();
      if (panelOpen) document.querySelector('#practiceSyncCard [data-ps-input]')?.focus();
    } else if (act === 'eye') {
      const inp = document.querySelector('#practiceSyncCard [data-ps-input]');
      const cur = inp ? inp.value : '';
      showSecret = !showSecret;
      render();
      const next = document.querySelector('#practiceSyncCard [data-ps-input]');
      if (next) { next.value = cur; next.focus(); }
    } else if (act === 'sync') {
      syncNow({ force: true, silent: false });
    } else if (act === 'pair') {
      copyPairingCode();
    } else if (act === 'disconnect') {
      if (window.confirm('确定断开云同步吗？本机与 GitHub Gist 上的已有记录都不会被删除。')) disconnect();
    } else if (act === 'connect') {
      const val = document.querySelector('#practiceSyncCard [data-ps-input]')?.value || '';
      connect(val);
    }
  }

  function setup() {
    if (initialized) { render(); return; }
    initialized = true;
    const host = document.getElementById('practiceSyncCard');
    if (host) {
      host.addEventListener('click', onHostClick);
      host.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.matches('[data-ps-input]')) {
          e.preventDefault();
          connect(e.target.value);
        }
      });
    }
    if (typeof PracticeStore !== 'undefined' && typeof PracticeStore.onChange === 'function') {
      PracticeStore.onChange(handleStoreChange);
    }
    window.addEventListener('online', () => {
      if (isConnected()) scheduleSync(800);
    });
    document.addEventListener('visibilitychange', () => {
      if (!isConnected()) return;
      if (document.visibilityState === 'hidden' && cfg.dirty) {
        syncNow({ force: false, silent: true });
      } else if (document.visibilityState === 'visible') {
        const stale = Date.now() - (cfg.lastSyncAt || 0) > 60_000;
        if (cfg.dirty || stale) scheduleSync(500);
      }
    });
    render();
    if (isConnected()) {
      PracticeStore.ready.then(() => scheduleSync(400));
    }
  }

  window.PracticeSync = {
    setup,
    syncNow,
    connect,
    disconnect,
    markPrefsDirty,
    isConnected,
    getStatus: () => ({ connected: isConnected(), status, statusMsg, lastSyncAt: cfg.lastSyncAt, dirty: cfg.dirty, gistId: cfg.gistId, lastStats }),
  };
})();
