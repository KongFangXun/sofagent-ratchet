#!/usr/bin/env node
// check-assert — 尺子：可执行断言密度（含模态词的行数，含围栏行；本支尺子自持词表，见下 MODALS）
// 用法：node tools/check-assert.mjs [file] [--json] [--selftest]
// 零依赖；退出码：正常跑 0（读数在 stdout），--selftest 失败 1。
import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// 本支尺子自持这一组模态词——口径唯一，不在此另立；改词表即换尺子，走变更记录
const MODALS = ['必须', '不得', '禁止', '一律', '即拒', '视为', '判为', '记为', '不许', '不成立'];

// 词表指纹（sha256 前 16 位十六进制，按 \u0001 连接）。
// 为什么用指纹而不是字面量钉子：变形「整文件把某个词替换掉」会把字面量钉子一起换掉，selftest 照样绿。
// 指纹是算出来的，改任一词即失配 → selftest 红。（改词表须同时改本行，属换尺子。）
const MODALS_SIG = 'sha256:d7446b0891cb1467';

/** 数含模态词的行数（本支尺子的 MODALS 逐字同口径——围栏内也数）/ count modal lines, fenced included */
export function countAssertLines(text) {
  let n = 0;
  for (const line of text.split('\n')) {
    if (MODALS.some((w) => line.includes(w))) n += 1;
  }
  return n;
}

/** 跑一个文件并出读数 / measure one file */
export function measure(path) {
  const text = readFileSync(path, 'utf8');
  return { file: path, assert: countAssertLines(text), lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0) };
}

// ---- selftest：一条规则一个必违规样本（本支尺子自持的反例集，逐条断言计数）----
function selftest() {
  const cases = [
    // [名称, 输入文本, 期望计数]
    ['空文本计 0', '', 0],
    ['单行单模态词计 1', '改尺子必须走变更记录。', 1],
    ['一行多模态词仍计 1（按行不按词）', '必须冻结，不得混批。', 1],
    ['围栏内的行照数（本支尺子 MODALS 计数）', '# t\n\n说明。\n\n```sh\n必须 x\n```\n', 1],
    // 词表逐字钉死（不写 MODALS.map 自指——自指用例只验「条数」，改掉任何一个词都照样绿）
    ['全部十词各一行计 10（词表逐字钉死）',
      ['必须', '不得', '禁止', '一律', '即拒', '视为', '判为', '记为', '不许', '不成立'].map((w) => `${w}一条。`).join('\n'), 10],
  ];
  let fail = 0;
  for (const [name, text, want] of cases) {
    const got = countAssertLines(text);
    const ok = got === want;
    if (!ok) fail += 1;
    console.log(`${ok ? 'ok' : 'FAIL'} ${name}: got ${got} want ${want}`);
  }
  // 词表指纹钉死：改任一词（含整文件词替换）即失配
  const sig = `sha256:${createHash('sha256').update(MODALS.join('\u0001')).digest('hex').slice(0, 16)}`;
  const sigOk = sig === MODALS_SIG;
  if (!sigOk) fail += 1;
  console.log(`${sigOk ? 'ok' : 'FAIL'} 词表指纹与钉死值一致: got ${sig} want ${MODALS_SIG}`);
  // 必红样本：必红样本必须**调用被测函数**——旧版自己算一遍 wrongByWord 再跟 1 比，
  // 与 countAssertLines 零耦合（实测把 countAssertLines 整个换成 `return 0`，这一行仍打印 ok）。
  // 判据：被测函数与「按词数」的错误实现对同一输入必须给出不同结果，且被测函数命中期望值。
  const sample = '必须冻结，不得混批。';
  const expected = 1;
  const wrongImpl = (text) => text.split('\n').reduce((n, l) => n + MODALS.filter((w) => l.includes(w)).length, 0);
  const byLine = countAssertLines(sample);   // 被测函数
  const byWord = wrongImpl(sample);          // 错误实现
  const redCaught = byLine !== byWord && byLine === expected;
  if (!redCaught) {
    fail += 1;
    console.log(`FAIL 必红样本未红：被测函数 byLine=${byLine} 错误实现 byWord=${byWord} 期望 ${expected}（须 byLine≠byWord 且 byLine=期望）`);
  } else console.log(`ok 必红样本：被测函数 ${byLine} ≠ 按词数错误实现 ${byWord}，且命中期望值 ${expected}`);
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exitCode = fail === 0 ? 0 : 1;
}

// 主模块判定：被 import 时 argv[1] 是调用方脚本，不是本文件——此时不得执行 CLI 段，否则 import 即在调用方
// stdout 打一行读数（调用方按行 JSON.parse --json 输出会当场炸）。守卫语义是「同一文件」而非「路径相等」：
// resolve() 不解析符号链接，经 /tmp（→ /private/tmp）调用时 argv[1] 是链接侧、import.meta.url 是真身，
// 路径不等即整段 CLI 不跑、rc=0 零输出（静默空转）。realpathSync 两侧各自归一后再比（与 tools/ratchet.mjs
// 入口守卫同法）；解析失败按不等处理。
const sameFile = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
const isMain = process.argv[1] !== undefined && sameFile(process.argv[1], fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) { selftest(); process.exit(); }
  const json = argv.includes('--json');
  const file = argv.find((a) => !a.startsWith('--')) ?? 'handbook/01-ruler.md';
  const m = measure(file);
  if (json) console.log(JSON.stringify({ dim: 'assert', ...m }));
  else console.log(`${m.file}: assert ${m.assert} / ${m.lines} 行`);
}
