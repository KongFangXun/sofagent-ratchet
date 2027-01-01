#!/usr/bin/env node
// lib/stop-policy — deriveStop 停机推演自检（02-loop.md §12「停机与重开」）：
// 按计数器推 plan 级状态与停因，优先级 stale → regress → undecidable → rounds；wall 由 loop 层另判，不在此。
// 本件只跑 selftest：六场景（四停因各一 + 全零运行态 + 优先级互斥），不导出任何运行时函数。
// deriveStop selftest: four stop reasons, all-zero running state, and stale-over-regress precedence.
import { deriveStop } from '../ratchet.mjs';

// policy 五键给全，未达阈的键给大数 99——只让被测那一条达阈，避免场景之间互相串判
// full policy; unrelated keys get a large threshold (99) so only the key under test can trigger
const full = (over) => ({ stop_after_stale: 99, stop_after_regress: 99, stop_after_all_undecidable: 99, max_rounds: 99, max_wall_seconds: 99, ...over });

// ---- selftest：六场景，每场景一行 ok / FAIL，末行 selftest PASS / FAIL N ----
if (process.argv[1]?.endsWith('stop-policy.mjs') && process.argv.includes('--selftest')) {
  let fail = 0;
  // 期望停因为 null 时按严格等比（运行态 stop_reason 须是 null 而非 undefined）；展示时字串化便于读
  // expected reason is compared strictly (running must yield null, not undefined); stringified only for display
  const run = (name, counters, policy, wantStatus, wantReason) => {
    const got = deriveStop(counters, policy);
    const okNow = got.plan_status === wantStatus && got.stop_reason === wantReason;
    console.log(`${okNow ? 'ok' : 'FAIL'} ${name}（期望 ${wantStatus}/${wantReason}，实测 ${got.plan_status}/${got.stop_reason}）`);
    if (!okNow) fail += 1;
  };
  // 1. stale 达阈 → stopped/stale（并入零回执收敛批后同一条）
  run('stale 达阈', { stale: 2 }, full({ stop_after_stale: 2 }), 'stopped', 'stale');
  // 2. regress 达阈 → blocked/regress
  run('regress 达阈', { regress: 2 }, full({ stop_after_regress: 2 }), 'blocked', 'regress');
  // 3. undecidable 达阈 → blocked/undecidable
  run('undecidable 达阈', { undecidable: 3 }, full({ stop_after_all_undecidable: 3 }), 'blocked', 'undecidable');
  // 4. rounds 达阈 → exhausted/rounds
  run('rounds 达阈', { rounds: 3 }, full({ max_rounds: 3 }), 'exhausted', 'rounds');
  // 5. 全零 → running/null（无停因，stop_reason 须为 null 而非 undefined）
  run('全零运行态', {}, full({}), 'running', null);
  // 6. 优先级：stale 与 regress 同时超 → stale 先判（stopped/stale，不被 regress 抢成 blocked）
  run('优先级 stale 先于 regress', { stale: 2, regress: 9 }, full({ stop_after_stale: 2, stop_after_regress: 2 }), 'stopped', 'stale');
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}
