// lib/runtime-loop — 轮次编排与预算记账（§3.1）：只做「跑几轮、花多少单位」的本地计数，
// 不落盘、不签核、不改判据、不接任何数据库；零依赖（不 import 兄弟仓任何模块），只被自身测试验证契约，
// 生产链路本批不接线（契约就绪、生产接线待 L1）。
// Round orchestration and local usage accounting only: hard caps (maxRounds ≤ 3, units ≤ 100), zero dependencies.

export const RUNTIME_LOOP_CAPS = Object.freeze({ maxRounds: 3, maxBudgetUnits: 100 });

function capError(msg) { return new RangeError(msg); }

/** 上限校验：越界即抛 RangeError（不静默夹到上限——夹值会把「配错」洗成「合法」） */
function assertArgs({ taskId, maxRounds, budgetUnits, onRound }) {
  if (typeof taskId !== 'string' || taskId.trim() === '') throw capError('taskId 须为非空字串');
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > RUNTIME_LOOP_CAPS.maxRounds) throw capError(`maxRounds 须为 1..${RUNTIME_LOOP_CAPS.maxRounds} 整数`);
  if (!Number.isInteger(budgetUnits) || budgetUnits < 1 || budgetUnits > RUNTIME_LOOP_CAPS.maxBudgetUnits) throw capError(`budgetUnits 须为 1..${RUNTIME_LOOP_CAPS.maxBudgetUnits} 整数`);
  if (typeof onRound !== 'function') throw capError('onRound 须为函数');
}

/**
 * 跑一轮：按 maxRounds 逐轮调 `onRound({ round, taskId, remaining })`；每轮记 `units`（缺省 1）。
 * 停止条件（任一先到）：① 轮数到 maxRounds；② onRound 返回 `{ stop:true }`；③ 累计 spent ≥ budgetUnits（花完不再开新轮）。
 * 返回 `{ taskId, rounds, spent, stoppedBy }`，stoppedBy ∈ 'rounds' | 'stop' | 'budget'。
 * 本函数只记账：不接数据库、不签核、不改任何判据；调用方自行决定每轮做什么。
 */
export async function runRuntimeLoop({ taskId, maxRounds = 1, budgetUnits = 1, onRound } = {}) {
  assertArgs({ taskId, maxRounds, budgetUnits, onRound });
  let spent = 0;
  let rounds = 0;
  let stoppedBy = 'rounds';
  while (rounds < maxRounds) {
    if (spent >= budgetUnits) { stoppedBy = 'budget'; break; }
    rounds += 1;
    const out = await onRound({ round: rounds, taskId, remaining: budgetUnits - spent });
    const units = Number.isInteger(out?.units) && out.units >= 0 ? out.units : 1;
    spent += units;
    if (out && out.stop === true) { stoppedBy = 'stop'; break; }
  }
  // 预算优先于轮数：最后一轮恰好花光也记 budget（调用方据此决定是加预算还是加轮次）
  if (stoppedBy === 'rounds' && spent >= budgetUnits) stoppedBy = 'budget';
  return { taskId, rounds, spent, stoppedBy };
}
