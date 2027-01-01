#!/usr/bin/env node
// lib/constraint-dir — 维方向推断自检（02-loop.md §14 第十项「约束句模糊量词」）：
// 约束句 → { dir, source }，层 1 已知维名表 → 层 2 语义规则（十否定词 + 变差词）→ 默认（双重否定另标）。
// 本件只跑 selftest：三十用例表驱动，不导出任何运行时函数。
// constraintDir selftest: known-name layer, semantic layer (ten negation words), default and double-negation tagging.
import { constraintDir, constraintDimId } from '../ratchet.mjs';

// ---- selftest：三十用例，每条 [句, 期望方向, 期望来源]，一行 ok / FAIL，末行 selftest PASS / FAIL N ----
if (process.argv[1]?.endsWith('constraint-dir.mjs') && process.argv.includes('--selftest')) {
  let fail = 0;
  const cases = [
    // 1-10 · 六词基线（R1 已固化）
    ['不得低于 0.9', 'up', '语义规则'], ['低于 0.9', 'down', '语义规则'], ['不得上升', 'down', '语义规则'],
    ['不许涨', 'down', '语义规则'], ['不可增加', 'down', '语义规则'], ['不上升', 'down', '语义规则'],
    ['弃权率不上升', 'down', '语义规则'], ['应为 0', 'down', '语义规则'], ['应为 0.5', 'up', '默认'],
    ['不低于 0.8', 'up', '语义规则'],
    // 11-15 · 混合句 + UP 分支
    ['≥ 0.9 且 p95 ≤ 3s', 'down', '语义规则'], ['不许低于 0.8', 'up', '语义规则'], ['不跌', 'up', '默认'],
    ['不得下跌', 'up', '语义规则'], ['不准上升', 'down', '语义规则'],
    // 16-21 · 双重否定落默认层并标「默认（双重否定）」
    ['不许不得超过 0.5', 'up', '默认（双重否定）'], ['禁止不超过 3', 'up', '默认（双重否定）'],
    ['不可不高于 1', 'up', '默认（双重否定）'], ['不得不得超过 1', 'up', '默认（双重否定）'],
    ['不可不超过 3', 'up', '默认（双重否定）'], ['禁止不得上升', 'up', '默认（双重否定）'],
    // 22-26 · 词表六 → 十（不允许 / 不能 / 勿）+ down 词表补（超出 / 大于）
    ['不允许超过 3', 'down', '语义规则'], ['不能超过 3', 'down', '语义规则'], ['勿超过 3', 'down', '语义规则'],
    ['不得超出 3', 'down', '语义规则'], ['不可大于 5', 'down', '语义规则'],
    // 27-28 · UP 分支后顾 + 词表内叠加
    ['不许不得低于 1', 'up', '默认（双重否定）'], ['不允许不得超过 1', 'up', '默认（双重否定）'],
    // 29-30 · 上限词 + 层 1 已知维名表（id 从句中英文词推出）
    ['上限 5', 'down', '语义规则'], ['("not_measured", "任意识别")', 'down', '已知维名表'],
  ];
  // id 按实码路径从句中首个英文词推；推不出为空串，走层 2
  cases.forEach(([sentence, wantDir, wantSource], i) => {
    const got = constraintDir(constraintDimId(sentence), sentence);
    const okNow = got.dir === wantDir && got.source === wantSource;
    console.log(`${okNow ? 'ok' : 'FAIL'} ${i + 1} ${sentence}（期望 ${wantDir}/${wantSource}，实测 ${got.dir}/${got.source}）`);
    if (!okNow) fail += 1;
  });
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}
