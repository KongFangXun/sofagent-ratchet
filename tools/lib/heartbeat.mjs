#!/usr/bin/env node
// lib/heartbeat — runner 运行心跳：准入件 lease/deadline 与运行刷新件 heartbeat 分文件。
// 心跳写复用 writeAtomic（tmp+fsync+rename，原子语义与 lib/ledger.mjs 同一份；不内联第二套）。
// 口径：heartbeat.json 是运行刷新件——runner 存活期间按间隔刷新；看门狗/超时判活读「最近刷新时间」，
// 不读进程内计时器。硬超时仍沿用 RATCHET_POINT_TIMEOUT，心跳不替代硬超时；无心跳仍按硬超时兜底。
// 环境变量（runOnce 注入，不得改名既有 5+1 env）：
//   RATCHET_HEARTBEAT_FILE  心跳件落点（<state-dir>/heartbeat.json）；空串/缺省 = 不写心跳
//   RATCHET_HEARTBEAT_INTERVAL  刷新间隔秒数，缺省 10；须为正有限数
import { existsSync, readFileSync } from 'node:fs';
import { writeAtomic } from './ledger.mjs';

export const HEARTBEAT_SCHEMA = 'heartbeat/v1';
export const HEARTBEAT_DEFAULT_INTERVAL_SEC = 10;

/** 心跳载荷（落 heartbeat.json 正文；at 为 ISO 时间戳，看门狗据此判最近刷新） */
export function heartbeatPayload(point, extra = {}) {
  return {
    schema: HEARTBEAT_SCHEMA,
    point: typeof point === 'string' ? point : null,
    pid: process.pid,
    seq: 1,
    at: new Date().toISOString(),
    ...extra,
  };
}

/** 原子写心跳件（tmp+fsync+rename；无 .tmp-* 残留语义同 writeAtomic） */
export function writeHeartbeat(file, payload) {
  writeAtomic(file, JSON.stringify(payload, null, 2) + '\n');
}

/** 读心跳件：坏 JSON / 缺件 / 形状不合 → null（调用方按「无心跳」处理） */
export function readHeartbeat(file) {
  if (!file || !existsSync(file)) return null;
  try {
    const obj = JSON.parse(readFileSync(file, 'utf8'));
    if (!obj || typeof obj !== 'object' || typeof obj.at !== 'string') return null;
    return obj;
  } catch { return null; }
}

/** 判活：心跳存在且最近刷新距现在 ≤ thresholdSec（秒）。at 不可解析按无心跳处理（不误判活）。
 *  未来戳判假：`at > now` 视为无心跳——差值为负会让旧口径恒真，伪造未来时间戳即可绕过看门狗；
 *  未来戳不放宽硬超时 `RATCHET_POINT_TIMEOUT` 兜底口径。 */
export function heartbeatFresh(hb, thresholdSec) {
  if (!hb || typeof hb.at !== 'string') return false;
  const t = Date.parse(hb.at);
  if (!Number.isFinite(t)) return false;
  const thresholdMs = Number(thresholdSec) * 1000;
  if (!Number.isFinite(thresholdMs) || thresholdMs <= 0) return false;
  if (t > Date.now()) return false; // 未来戳：按无心跳处理（防负差值恒真绕过）
  return (Date.now() - t) <= thresholdMs;
}

// ---- selftest：载荷成形 / 写读回环 / 新鲜判据（新件 tools/lib 计入 ratchet-check lint 与 selftest 清单）----
if (process.argv[1]?.endsWith('heartbeat.mjs') && process.argv.includes('--selftest')) {
  let fail = 0;
  const tmp = await import('node:os').then((os) => import('node:fs').then((fs) => {
    const d = fs.mkdtempSync(`${os.tmpdir()}/ratchet-heartbeat-`);
    return { d, fs };
  }));
  const file = `${tmp.d}/heartbeat.json`;
  const payload = heartbeatPayload('P1', { seq: 3 });
  writeHeartbeat(file, payload);
  const back = readHeartbeat(file);
  const okRead = back && back.point === 'P1' && back.seq === 3 && back.schema === HEARTBEAT_SCHEMA;
  console.log(`${okRead ? 'ok' : 'FAIL'} 心跳写读回环：${JSON.stringify(back)}`);
  if (!okRead) fail += 1;
  const freshNow = heartbeatFresh(back, 10);
  const staleOld = heartbeatFresh({ ...back, at: new Date(Date.now() - 60_000).toISOString() }, 10);
  const badAt = heartbeatFresh({ at: 'not-a-date' }, 10);
  const futureAt = heartbeatFresh({ ...back, at: new Date(Date.now() + 3_600_000).toISOString() }, 10);
  console.log(`${freshNow && !staleOld && !badAt && !futureAt ? 'ok' : 'FAIL'} 新鲜判据：现心跳=${freshNow} 60s 前=${staleOld} 坏时间=${badAt} 未来戳=${futureAt}`);
  if (!(freshNow && !staleOld && !badAt && !futureAt)) fail += 1;
  const missing = readHeartbeat(`${tmp.d}/nope.json`);
  console.log(`${missing === null ? 'ok' : 'FAIL'} 缺件读回 null`);
  if (missing !== null) fail += 1;
  tmp.fs.rmSync(tmp.d, { recursive: true, force: true });
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}
