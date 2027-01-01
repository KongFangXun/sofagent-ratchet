#!/usr/bin/env node
// lib/runtime-loop 契约锁（§⑧ E 节 E2–E4）：上限 RangeError / 3 轮恰调 3 次 round 1..3 / stop 提前停 /
// 预算记完不再开新轮 / 坏入参逐项拒。零依赖、零落盘；`node tools/lib/runtime-loop.test.mjs` 末尾吐 node:test 汇总，rc≠0 即红。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runRuntimeLoop, RUNTIME_LOOP_CAPS } from './runtime-loop.mjs';

test('E2 maxRounds=4 超上限 3 → 抛 RangeError；budgetUnits=101 超上限 100 → 抛 RangeError', async () => {
  const onRound = async () => ({});
  await assert.rejects(runRuntimeLoop({ taskId: 't', maxRounds: 4, budgetUnits: 10, onRound }), RangeError);
  await assert.rejects(runRuntimeLoop({ taskId: 't', maxRounds: 2, budgetUnits: 101, onRound }), RangeError);
  assert.deepEqual({ ...RUNTIME_LOOP_CAPS }, { maxRounds: 3, maxBudgetUnits: 100 });
  assert.equal(Object.isFrozen(RUNTIME_LOOP_CAPS), true);
});

test('E2 坏入参逐项拒：maxRounds 0 / 非整数 / budgetUnits 0 / taskId 空 / onRound 非函数 → RangeError，且 onRound 一次都不调', async () => {
  let calls = 0;
  const onRound = async () => { calls += 1; return {}; };
  for (const bad of [
    { taskId: 't', maxRounds: 0, budgetUnits: 1, onRound },
    { taskId: 't', maxRounds: 1.5, budgetUnits: 1, onRound },
    { taskId: 't', maxRounds: 1, budgetUnits: 0, onRound },
    { taskId: 't', maxRounds: 1, budgetUnits: '5', onRound },
    { taskId: '', maxRounds: 1, budgetUnits: 1, onRound },
    { taskId: 't', maxRounds: 1, budgetUnits: 1, onRound: null },
  ]) await assert.rejects(runRuntimeLoop(bad), RangeError, JSON.stringify(bad));
  assert.equal(calls, 0);
});

test('E3 maxRounds=3 → onRound 恰被调 3 次，round 依次 1/2/3，返回 { rounds:3, spent:… }', async () => {
  const seen = [];
  const r = await runRuntimeLoop({ taskId: 'T3', maxRounds: 3, budgetUnits: 100, onRound: async (ctx) => { seen.push(ctx.round); return {}; } });
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(r.rounds, 3);
  assert.equal(typeof r.spent, 'number');
  assert.equal(r.spent, 3);
  assert.equal(r.taskId, 'T3');
  assert.equal(r.stoppedBy, 'rounds');
});

test('E4 onRound 返 { stop:true } → 循环在该轮后停，rounds < maxRounds', async () => {
  const seen = [];
  const r = await runRuntimeLoop({ taskId: 'T', maxRounds: 3, budgetUnits: 100, onRound: async (ctx) => { seen.push(ctx.round); return ctx.round === 2 ? { stop: true } : {}; } });
  assert.deepEqual(seen, [1, 2]);
  assert.equal(r.rounds, 2);
  assert.ok(r.rounds < 3);
  assert.equal(r.stoppedBy, 'stop');
  const r1 = await runRuntimeLoop({ taskId: 'T', maxRounds: 3, budgetUnits: 100, onRound: async () => ({ stop: true }) });
  assert.equal(r1.rounds, 1);
  assert.equal(r1.stoppedBy, 'stop');
});

test('预算记账：每轮 units 累计，花完不再开新轮；remaining 递减；units 非法按 1 记', async () => {
  const seen = [];
  const r = await runRuntimeLoop({ taskId: 'B', maxRounds: 3, budgetUnits: 5, onRound: async (ctx) => { seen.push(ctx.remaining); return { units: 2 }; } });
  assert.deepEqual(seen, [5, 3, 1]);
  assert.equal(r.rounds, 3);
  assert.equal(r.spent, 6);
  assert.equal(r.stoppedBy, 'budget');
  const r2 = await runRuntimeLoop({ taskId: 'B', maxRounds: 3, budgetUnits: 4, onRound: async () => ({ units: 4 }) });
  assert.equal(r2.rounds, 1, '第 1 轮花光预算，第 2 轮不再开');
  assert.equal(r2.stoppedBy, 'budget');
  const r3 = await runRuntimeLoop({ taskId: 'B', maxRounds: 2, budgetUnits: 10, onRound: async () => ({ units: -7 }) });
  assert.equal(r3.spent, 2, '非法 units 按每轮 1 记');
});

test('异步 onRound 串行等待（上一轮 resolve 后才开下一轮），返回值不带任何落盘副产物', async () => {
  const order = [];
  const r = await runRuntimeLoop({ taskId: 'A', maxRounds: 3, budgetUnits: 100, onRound: async (ctx) => {
    order.push(`start${ctx.round}`);
    await new Promise((res) => setImmediate(res));
    order.push(`end${ctx.round}`);
    return {};
  } });
  assert.deepEqual(order, ['start1', 'end1', 'start2', 'end2', 'start3', 'end3']);
  assert.deepEqual(Object.keys(r).sort(), ['rounds', 'spent', 'stoppedBy', 'taskId']);
});
