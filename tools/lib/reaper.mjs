#!/usr/bin/env node
// lib/reaper — 进程回收（02-loop.md §12 第 2 条，尽力而非保证）：独立进程组 + kill -TERM -pgid + 同 uid 新增 pid 两轮轮询
// 不按 ppid 找（孤儿 reparent 到 init 后 ppid=1 一查就空——实测教训，本行即记录）。
// scope 语义：缺省 'uid' = 备用能力，pgid 收完再对「基线之后新增的同 uid pid」补刀两轮（不认亲缘，多实例同机并行会互杀）；
// 'group' = 只收 child 自身进程组，跳过同 uid 补刀、只保留两轮轮询节奏，selftest 用之。
// 现状（§12 第 2 条）：`run` 路径经 reap(scope:'group') 回收——单点硬超时与 SIGINT/SIGTERM 钩子两处调用（ratchet.mjs installSignalHooks / runOnce 超时）；
// 正常退出仍由 spawn(detached) + await exit 回收。`'uid'` 补刀为备用能力，selftest 用 `'group'`。
// scope: 'uid' (default, standby capability) = pgid kill + sweep of new same-uid pids (may kill neighbours in multi-session hosts);
// 'group' = own process group only, no same-uid sweep, polling cadence kept — used by selftest and by the `run` path.
// Status: the `run` path calls reap(scope:'group') on single-point timeout and on SIGINT/SIGTERM (see ratchet.mjs installSignalHooks);
// normal exit still awaits the `spawn(detached)` child directly. The `'uid'` sweep is a standby capability; selftest uses `'group'`.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readJson } from './ledger.mjs';
import { readHeartbeat, heartbeatFresh } from './heartbeat.mjs';

/** spawn 进独立进程组 / spawn detached into its own process group */
export function spawnGroup(cmd, opts = {}) {
  return spawn('sh', ['-c', cmd], { detached: true, stdio: 'ignore', ...opts });
}

/** 同 uid 全部 pid / all pids of same uid */
export function sameUidPids() {
  const out = execFileSync('sh', ['-c', "ps -axo uid,pid | awk -v u=$(id -u) '$1==u {print $2}'"], { encoding: 'utf8' });
  return new Set(out.split('\n').map((s) => s.trim()).filter(Boolean));
}

/** 回收：先记基线 pid 集 → kill -TERM -pgid → 200ms × 2 轮轮询新增 pid 补刀（尽力）/ best-effort reap
 *  opts.scope: 'uid'（缺省，备用能力）补刀同 uid 新增 pid；'group' 只收自身进程组，不补刀任何人（`run` 路径超时 / 信号钩子用之，beforePids 可为 null） */
export async function reap(child, beforePids, opts = {}) {
  const scope = opts.scope ?? 'uid';
  const base = scope === 'group' ? null : (beforePids ?? sameUidPids()); // 'group' 不补刀，不扫同 uid
  if (child.pid && !child.killed) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* 组已空 */ }
  }
  for (let round = 0; round < 2; round += 1) {
    await new Promise((r) => setTimeout(r, 200));
    if (scope === 'group') continue; // 只等两轮，不杀任何人
    const now = sameUidPids();
    for (const pid of now) {
      if (!base.has(String(pid))) { try { process.kill(Number(pid), 'SIGTERM'); } catch { /* 已退 */ } }
    }
  }
}

/** 外置看门狗：判据读准入件 lease.json（deadline_at）与运行刷新件 heartbeat.json（最近刷新），不读进程内计时器。
 *  超 lease deadline 且心跳陈旧（无持续刷新）→ 复用 reap(scope:'group') 回收进程组并回调 onHang（由 ratchet.mjs 写 stopped/hang 留痕）。
 *  边界：单点硬超时 RATCHET_POINT_TIMEOUT 仍由 runOnce 既有定时器兜底，看门狗不替代硬超时；心跳持续刷新时不因无新回执判死。
 *  lease 口径（fail-open，写明）：lease 缺件 / 坏 JSON / deadline 不可解析 → 本轮不武装看门狗（不判死、不报错）。
 *    lease 由 runOnce 在 spawn 前同步落盘，运行期必然存在；外部破坏属运行件损坏，看门狗不据此杀子进程；
 *    心跳陈旧判据另走 heartbeatFresh，lease 缺失不等于判活；心跳缺件 / 坏 JSON 同口径 fail-open（按无心跳），
 *    不放宽 RATCHET_POINT_TIMEOUT 硬超时兜底。若后续要求坏 lease / 坏心跳即拒，须先补对应负例与隔离夹具，再在 ratchet.mjs 落 fail-closed 文案。
 *  opts: leaseFile / heartbeatFile / maxWallSeconds / watchIntervalMs(缺省 5000；坏值/非正回落缺省) / onHang。返回 { stop } 收尾清轮询。 */
export function watchGroup(child, opts = {}) {
  const { leaseFile, heartbeatFile, maxWallSeconds, onHang } = opts;
  const intervalRaw = Number(opts.watchIntervalMs ?? 5000);
  const watchIntervalMs = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 5000;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    // lease 缺件 / 坏 JSON / 不可读（readJson 抛 Fatal）与 deadline 不可解析一律本轮 fail-open 跳过——
    // 不判死、不抛错、不崩进程（与头注 L49–51 口径一致）；计时器回调里的异常不得穿透 setInterval 崩 owner。
    let lease = null;
    try { lease = leaseFile ? readJson(leaseFile) : null; } catch { lease = null; }
    if (!lease || typeof lease !== 'object' || Array.isArray(lease)) return;
    const deadline = Date.parse(lease.deadline_at);
    if (!Number.isFinite(deadline) || Date.now() <= deadline) return;
    let hb = null;
    try { hb = heartbeatFile ? readHeartbeat(heartbeatFile) : null; } catch { hb = null; }
    let fresh = false;
    try { fresh = heartbeatFresh(hb, maxWallSeconds); } catch { fresh = false; }
    if (fresh) return;
    stopped = true;
    clearInterval(timer);
    // onHang 由调用方实现：先写 stopped/hang 留痕，再回收进程组（回收复用 reap(scope:'group')，见 ratchet.mjs watchdogHang）
    try { onHang?.(); } catch { /* 回调异常不穿透计时器回调（fail-open） */ }
  }, watchIntervalMs);
  return { stop: () => { stopped = true; clearInterval(timer); } };
}

// ---- selftest：正样本（组内后台进程被收）+ 必红（不回收则残留）----
if (process.argv[1]?.endsWith('reaper.mjs') && process.argv.includes('--selftest')) {
  let fail = 0;
  const marker = `/tmp/ratchet-reaper-test-${process.pid}`;
  const before = sameUidPids();
  // 正样本：组内挂 3s 后台活并立刻退主进程；reap 后后台活被 TERM
  const child = spawnGroup(`sleep 3 & echo \$! > ${marker}; exit 0`);
  await new Promise((r) => setTimeout(r, 300));
  const bgPid = readFileSync(marker, 'utf8').trim();
  let aliveAtStart = false;
  try { process.kill(Number(bgPid), 0); aliveAtStart = true; } catch { /* 已退 */ }
  await reap(child, before, { scope: 'group' });
  await new Promise((r) => setTimeout(r, 200));
  let aliveAfter = false;
  try { process.kill(Number(bgPid), 0); aliveAfter = true; } catch { /* 已收 */ }
  console.log(`${aliveAtStart && !aliveAfter ? 'ok' : 'FAIL'} 组内后台活被收：起 ${aliveAtStart} → 收后 ${aliveAfter}`);
  if (!(aliveAtStart && !aliveAfter)) fail += 1;
  // 必红：不 reap 的对照组，后台活必须仍活着（证明回收是 reap 干的，不是自然退出）
  const child2 = spawnGroup(`sleep 3 & echo \$! > ${marker}.2; exit 0`);
  await new Promise((r) => setTimeout(r, 300));
  const bgPid2 = readFileSync(`${marker}.2`, 'utf8').trim();
  let alive2 = false;
  try { process.kill(Number(bgPid2), 0); alive2 = true; } catch { /* 已退 */ }
  console.log(`${alive2 ? 'ok' : 'FAIL'} 必红对照：未 reap 的后台活仍存活（${bgPid2}）`);
  if (!alive2) fail += 1;
  // 对照组收尾（同 reap 路径，不留残留）
  await reap(child2, before, { scope: 'group' });
  rmSync(`${marker}.2`, { force: true });
  rmSync(marker, { force: true });
  // watchGroup fail-open 断言（机械复跑）：lease 缺件 / 坏 JSON / deadline 不可解析 → 本轮跳过（onHang 不触发、不抛错）；
  // lease 过期 + 心跳陈旧 → 判死恰 1 次；lease 过期 + 心跳新鲜 → 不判死（保留正常判死行为）。
  const wdDir = mkdtempSync(path.join(tmpdir(), 'ratchet-reaper-wd-'));
  const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const wdCase = async (name, leaseBody, hbBody, expectHang) => {
    const lf = leaseBody === 'MISSING' ? path.join(wdDir, `${name}-nope.json`) : path.join(wdDir, `${name}-lease.json`);
    const hf = path.join(wdDir, `${name}-hb.json`);
    if (leaseBody !== 'MISSING') writeFileSync(lf, leaseBody);
    writeFileSync(hf, hbBody);
    let fired = 0;
    try {
      const w = watchGroup(null, { leaseFile: lf, heartbeatFile: hf, maxWallSeconds: 5, watchIntervalMs: 20, onHang: () => { fired += 1; } });
      await waitMs(120);
      w.stop();
    } catch (e) {
      console.log(`FAIL watchGroup ${name}：计时器回调抛错 ${e?.message || e}`);
      fail += 1;
      return;
    }
    const ok = expectHang ? fired === 1 : fired === 0;
    console.log(`${ok ? 'ok' : 'FAIL'} watchGroup ${name}：onHang=${fired}（期望 ${expectHang ? '1' : '0'}）`);
    if (!ok) fail += 1;
  };
  const expiredLease = JSON.stringify({ deadline_at: new Date(Date.now() - 1000).toISOString() });
  const freshHb = JSON.stringify({ at: new Date().toISOString() });
  const staleHb = JSON.stringify({ at: new Date(Date.now() - 60000).toISOString() });
  await wdCase('lease-missing', 'MISSING', staleHb, false);
  await wdCase('lease-bad-json', '{not json', staleHb, false);
  await wdCase('lease-bad-deadline', JSON.stringify({ deadline_at: 'not-a-date' }), staleHb, false);
  await wdCase('lease-expired-stale-hb', expiredLease, staleHb, true);
  await wdCase('lease-expired-fresh-hb', expiredLease, freshHb, false);
  await wdCase('lease-expired-bad-hb', expiredLease, '{bad', true);
  rmSync(wdDir, { recursive: true, force: true });
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}
