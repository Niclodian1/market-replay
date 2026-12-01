// apps/perpsim-mobile/tests/persist-and-publish.test.mjs
// 验证 P2-4 备份恢复单调 revision（IDB 中断时不会回滚旧账本 + 坏副本回退）与 P2-8 publish_perpsim.sh 防误删校验
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const PUBLISH_SH = path.join(APP_DIR, 'tools/publish_perpsim.sh');
const require = createRequire(import.meta.url);

console.log('Running persist-and-publish.test.mjs...');

// ---- Test 1 [P2-4]: 模拟导入旧时间戳备份时 IDB 写入失败，重载后 localStorage 的新恢复账本必须胜出 ----
{
  const lsStore = new Map();
  let idbStore = null;
  let idbShouldFail = false;

  globalThis.localStorage = {
    getItem: k => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
  };
  globalThis.indexedDB = {
    open() {
      const req = {};
      setTimeout(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction(_name, _mode) {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            tx.objectStore = () => ({
              get() {
                const r = {};
                setTimeout(() => { r.result = idbStore; r.onsuccess?.(); }, 0);
                return r;
              },
              put(val) {
                setTimeout(() => {
                  if (idbShouldFail) tx.onerror?.();
                  else { idbStore = val; tx.oncomplete?.(); }
                }, 0);
              },
            });
            return tx;
          },
        };
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };

  const C = require('../js/sim-core.js');
  globalThis.SimCore = C;
  const Persist = require('../js/persist.js');

  // 先写入一份“较新时间戳”的运行态 (cash=1234, updatedAt=now)
  const current = C.createInitialState({ initialCapital: 1234 });
  const r1 = await Persist.saveState(current);
  assert.deepEqual(r1, { lsOk: true, idbOk: true });

  // 再导入一份“更老时间戳”的备份 (cash=8888, updatedAt=1_600_000_000_000)，且模拟 IDB 事务中断！
  idbShouldFail = true;
  const oldBackup = C.createInitialState({ initialCapital: 8888 }, 1_600_000_000_000);
  const r2 = await Persist.saveState(oldBackup, { forceFreshTimestamp: true });
  assert.deepEqual(r2, { lsOk: true, idbOk: false });

  // 重新加载：localStorage 里的恢复账本因拥有更高 persistRev 必须胜过滞留在 IDB 里的旧账本！
  const loaded = await Persist.loadState();
  assert.equal(loaded.cashBalance, 8888, 'restored backup must win over interrupted IDB state');

  // 损坏 localStorage 后再加载：必须自动回退到完好的 IDB 副本！
  lsStore.set('perpsim_state_v1', JSON.stringify({ cashBalance: -999, persistRev: 99999 }));
  const fallback = await Persist.loadState();
  assert.equal(fallback.cashBalance, 1234, 'corrupted newer copy must fall back to valid IDB copy');
  console.log('  ✓ [P2-4] monotonic persistRev & dual-copy validation verified');
}

// ---- Test 2 [P2-8]: publish_perpsim.sh 拒绝危险目标目录（祖先目录、非空无关目录），允许空目录并写入标记 ----
{
  const repoRoot = path.resolve(APP_DIR, '../..');
  let blockedAncestor = false;
  try {
    execFileSync('bash', [PUBLISH_SH, repoRoot], { stdio: 'pipe' });
  } catch {
    blockedAncestor = true;
  }
  assert.equal(blockedAncestor, true, 'must reject source ancestor directory');

  const tmpUnrelated = fs.mkdtempSync(path.join(os.tmpdir(), 'perpsim-unrelated-'));
  fs.writeFileSync(path.join(tmpUnrelated, 'important.txt'), 'keep me');
  let blockedNonEmpty = false;
  try {
    execFileSync('bash', [PUBLISH_SH, tmpUnrelated], { stdio: 'pipe' });
  } catch {
    blockedNonEmpty = true;
  }
  assert.equal(blockedNonEmpty, true, 'must reject unrelated non-empty directory');
  assert.equal(fs.readFileSync(path.join(tmpUnrelated, 'important.txt'), 'utf8'), 'keep me');
  fs.rmSync(tmpUnrelated, { recursive: true, force: true });

  const tmpDest = fs.mkdtempSync(path.join(os.tmpdir(), 'perpsim-pub-'));
  execFileSync('bash', [PUBLISH_SH, tmpDest], { stdio: 'pipe' });
  assert.equal(fs.existsSync(path.join(tmpDest, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(tmpDest, '.nojekyll')), true);
  assert.equal(fs.existsSync(path.join(tmpDest, '.perpsim-publish-target')), true);
  assert.equal(fs.existsSync(path.join(tmpDest, 'tests')), false, 'tests must be excluded');
  // 二次同步到已带标记的目录应直接放行
  execFileSync('bash', [PUBLISH_SH, tmpDest], { stdio: 'pipe' });
  fs.rmSync(tmpDest, { recursive: true, force: true });
  console.log('  ✓ [P2-8] publish_perpsim.sh safety guards verified');
}

console.log('All persist-and-publish tests passed.');
