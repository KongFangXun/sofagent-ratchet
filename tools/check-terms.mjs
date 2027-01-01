#!/usr/bin/env node
// check-terms — 尺子：同义混用违例行数（本支尺子自持术语表，见下 SIBLINGS）
// 用法：node tools/check-terms.mjs [file] [--json] [--selftest] [--hit]
// 零依赖；--hit 额外打印命中行（取证用）。
// 亦可作模块 import：`import { countTermLines } from './check-terms.mjs'`——ratchet 的基线读数与点读数须走同一函数，
// 不许各自内联一份词表（两处口径分裂实测 5 个文件、最多差 6 行）。CLI 段只在直接执行时跑。
import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// 同义混用词组——本支尺子自持的一组；仓内术语正本是「判定件」（正术语不在此列，不计违例）
// 取复合词「度量器」而非裸词「度量」：裸「度量」在正文中是普通名词（度量、度量可复算、度量没有分母），
// 计它会把合法行报成违例（00-plan 曾 3 条全假阳性），真回归被掩盖。复合词才是术语混用信号。
// 已知盲点：术语维只测「判定件」的别名（裁判 / 评分器 / 度量器）；裸「度量」作普通名词不计，
// 故「把判定件写成度量」不可测，需人工判。（「度量器」全语料 0 命中，是死词槽；不补「度量工具 / 度量指标」——
// 那是普通短语，会再造噪声。）
const SIBLINGS = ['裁判', '评分器', '度量器'];

// 词表指纹（sha256 前 16 位十六进制，按 \u0001 连接）。
// 为什么用指纹而不是字面量钉子：变形「整文件把某个词替换掉」会把字面量钉子一起换掉，selftest 照样绿。
// 指纹是算出来的，改任一词即失配 → selftest 红。（改词表须同时改本行，属换尺子。）
const SIBLINGS_SIG = 'sha256:308b26d53efeecfa';

/** 数含同义混用词的行 / count lines carrying a sibling-term hit */
export function countTermLines(text) {
  let n = 0;
  for (const line of text.split('\n')) {
    if (SIBLINGS.some((w) => line.includes(w))) n += 1;
  }
  return n;
}

/** 命中行明细 / hit detail for evidence */
export function hitLines(text) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((l, i) => { if (SIBLINGS.some((w) => l.includes(w))) out.push({ no: i + 1, line: l }); });
  return out;
}

export function measure(path) {
  const text = readFileSync(path, 'utf8');
  return { file: path, terms: countTermLines(text), lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0) };
}

// ---- selftest：每条规则一个必违规样本 ----
function selftest() {
  const cases = [
    ['空文本计 0', '', 0],
    ['单行单混用词计 1', '生成式裁判会写理由。', 1],
    ['一行多词仍计 1（按行不按词）', '评分器与裁判不同。', 1],
    ['三词各一行计 3（词表逐字钉死，不写 SIBLINGS.map 自指）', '裁判一行。\n评分器一行。\n度量器一行。', 3],
    ['正术语「判定件」不计违例', '判定件用 encoder。', 0],
    ['三同义词各计 1 · 裁判', '裁判一行。', 1],
    ['三同义词各计 1 · 评分器', '评分器一行。', 1],
    ['三同义词各计 1 · 度量器', '度量器一行。', 1],
    ['裸词「度量」是普通名词不计（00-plan 曾 3 条假阳性）', '度量可复算，度量没有分母。', 0],
    ['负例误导样本：裸「度量」不中、复合「度量器」中', '度量一行。\n度量器一行。', 1],
  ];
  let fail = 0;
  for (const [name, text, want] of cases) {
    const got = countTermLines(text);
    const ok = got === want;
    if (!ok) fail += 1;
    console.log(`${ok ? 'ok' : 'FAIL'} ${name}: got ${got} want ${want}`);
  }
  // 词表指纹钉死：改任一词（含整文件词替换）即失配
  const sig = `sha256:${createHash('sha256').update(SIBLINGS.join('\u0001')).digest('hex').slice(0, 16)}`;
  const sigOk = sig === SIBLINGS_SIG;
  if (!sigOk) fail += 1;
  console.log(`${sigOk ? 'ok' : 'FAIL'} 词表指纹与钉死值一致: got ${sig} want ${SIBLINGS_SIG}`);
  // 必红样本：必红样本必须**调用被测函数**——旧版自己算一遍 wrongByWord 再跟 1 比，与 countTermLines 零耦合
  // （实测把 countTermLines 整个换成 `return 0`，这一行仍打印 ok）。
  // 判据：被测函数与「按词数」的错误实现对同一输入必须给出不同结果，且被测函数命中期望值。
  const sample = '评分器与裁判不同。';
  const expected = 1;
  const wrongImpl = (text) => text.split('\n').reduce((n, l) => n + SIBLINGS.filter((w) => l.includes(w)).length, 0);
  const byLine = countTermLines(sample);   // 被测函数
  const byWord = wrongImpl(sample);        // 错误实现
  const redCaught = byLine !== byWord && byLine === expected;
  if (!redCaught) {
    fail += 1;
    console.log(`FAIL 必红样本未红：被测函数 byLine=${byLine} 错误实现 byWord=${byWord} 期望 ${expected}（须 byLine≠byWord 且 byLine=期望）`);
  } else console.log(`ok 必红样本：被测函数 ${byLine} ≠ 按词数错误实现 ${byWord}，且命中期望值 ${expected}`);
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exitCode = fail === 0 ? 0 : 1;
}

// 主模块判定：被 import 时 argv[1] 是调用方脚本（ratchet.mjs），不是本文件——此时不得执行 CLI 段，
// 否则 import 即在调用方 stdout 打一行读数，污染 --json 输出（调用方按行 JSON.parse 会当场炸）。
// 守卫语义是「同一文件」而非「路径相等」：resolve() 不解析符号链接，经 /tmp（→ /private/tmp）调用时
// argv[1] 是链接侧、import.meta.url 是真身，路径不等即整段 CLI 不跑、rc=0 零输出（静默空转，外层只查 rc 仍绿）。
// realpathSync 两侧各自归一后再比（与 tools/ratchet.mjs 入口守卫同法）；解析失败按不等处理。
const sameFile = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
const isMain = process.argv[1] !== undefined && sameFile(process.argv[1], fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) { selftest(); process.exit(); }
  const json = argv.includes('--json');
  const showHit = argv.includes('--hit');
  const file = argv.find((a) => !a.startsWith('--')) ?? 'handbook/01-ruler.md';
  const m = measure(file);
  if (json) console.log(JSON.stringify({ dim: 'terms', ...m }));
  else console.log(`${m.file}: terms ${m.terms} / ${m.lines} 行`);
  if (showHit) for (const h of hitLines(readFileSync(file, 'utf8'))) console.log(`  L${h.no}: ${h.line}`);
}
