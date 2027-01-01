#!/usr/bin/env node
// ratchet-ruler — ratchet 对自身文档债跑循环用的 external 尺子（plan init --ruler-cmd "node tools/ratchet-ruler.mjs"）
// ratchet-ruler — external ruler for ratchet's own docs-debt loop; prints one line of JSON keyed by plan.dims[].id
//
// 四维口径（改任一维都算换尺子——须重 commit、重 plan init 冻结 / changing any dim re-freezes the ruler）：
//   docs_fail      ↓ [0,∞)  正文行 > 120 码点的行数，扫仓内全部非点 .md（含未跟踪；walk() 不读 git index）；跳**配对闭合**的 ``` 代码块与**真表格**行
//                            （真表格 = 连续 ≥2 行 `|` 起头且含 `|---|` 分隔行；孤立单行按正文行算；
//                            围栏扫到文件末尾仍未闭合 → 该未闭合段内的行不得豁免，按正文行算）。与家族文档类型上限口径一致
//   over120        ↓ [0,∞)  同上口径但只计 handbook/02-loop.md（§12 拆节靶维，与 docs_fail 分离以便看拆节进度）
//   loc_violation  ↓ [0,∞)  七路径白名单中行数 > 该件类型上限的件数（阈值表见 LOC_LIMITS；AGENTS 132 / README 99 / changelog 132 / templates 132 / handbook 660）
//   syntax_ok      ↑ [1,1]  `node --check` 过 tools/ 下全部 .mjs（含本尺子自身与 runner）→ 1；任一不过即抛错 rc≠0
//   （box 由 plan.json 定，此处 [0,∞) / [1,1] 只是本尺子的量程说明；盒须与量程同向。）
//
// 纪律 / Discipline
//  - 只读、不依赖 git、不联网、零第三方依赖（只用 node: 内建）。
//  - 扫描范围不用 git ls-files 定「已跟踪」——ratchet 在 archive 裸树里跑尺子时会注入 GIT_* 并换 cwd，
//    调 git 命令会读到错的仓；改用 walk()：扫仓内全部非点 .md（含未跟踪），只跳 node_modules 与 `.` 起头的目录 / 文件。
//  - 根目录 = 本文件所在 tools/ 的上一级（与 cwd 无关，ratchet 把 cwd 换到临时树也能量到正确对象）。
//    自检：仅核本文件上一级目录下存在 tools/ratchet-ruler.mjs（不校验 cwd，从仓外目录调用同样有效；缺失才抛错 rc≠0）。
//  - 任一维测不出即抛错 rc≠0，**不许**用 0 或 1 顶替——顶替出来的读数比没有更坏。
//  - --help 出用法，rc=0，不出读数。

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIMIT_COL = 120;

/**
 * loc_violation 只扫这七路径（白名单；不再 glob 整类目录）。
 * Why an explicit allow-list / 为什么白名单：按目录 glob 会把合法长件（02-loop 444 行属 C1 学一套 20 分钟）
 * 与非靶件（handbook/05-roles.md）一起计成「违规」，制造假回归与假收敛；只量本循环的七件 + 抽节目标件。
 */
const LOC_FILES = [
  'AGENTS.md', 'README.md',
  'handbook/02-loop.md', 'handbook/02-loop-runtime.md', 'handbook/00-plan.md',
  'changelog/v1/v1.0.0.md', 'templates/release-plan.md',
];
/**
 * 阈值表与家族文档类型上限口径一致（R = 33 行/分钟，2026-12-05 自 30 放宽 +10%；再改须同批换表并记 changelog）：
 *   README.md → B1 进门 3 分钟 × 33 = 99；AGENTS.md → B2 交付 4 分钟 × 33 = 132；
 *   changelog/v1/v1.0.0.md → D1 交付 4 分钟 × 33 = 132；templates/release-plan.md → C2 交付 4 分钟 × 33 = 132；
 *   handbook/* → C1 学一套 20 分钟 × 33 = 660（02-loop / 02-loop-runtime / 00-plan 合法长件，缺省值）。
 * 换表即换尺 / The caps follow the family doc-type limits; changing this table is a new ruler —
 * never edit in place to make a reading pass.
 */
const LOC_LIMITS = {
  'AGENTS.md': 132,                    // B2 交付 4 分钟 × 33
  'README.md': 99,                     // B1 进门 3 分钟 × 33
  'changelog/v1/v1.0.0.md': 132,       // D1 交付 4 分钟 × 33
  'templates/release-plan.md': 132,    // C2 交付 4 分钟 × 33
};
const LOC_DEFAULT = 660;               // C1 handbook/* 学一套 20 分钟 × 33

/** 递归列文件；跳 node_modules 与 `.` 起头项（.git / .github / .ratchet / .DS_Store …）/ walk, skipping dot-entries */
function walk(dir, onFile) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, onFile);
    else onFile(p, name);
  }
}

/** 根目录：本文件上一级；须是含 tools/ratchet-ruler.mjs 的仓根，否则量的是错对象 → 抛错 */
function repoRoot() {
  const root = dirname(HERE);
  if (!existsSync(join(root, 'tools', 'ratchet-ruler.mjs'))) {
    throw new Error(`ratchet-ruler：${root} 下无 tools/ratchet-ruler.mjs——cwd / 根目录不对，读数无效`);
  }
  return root;
}

const isFenceLine = (l) => l.trimStart().startsWith('```');
const isRowLine = (l) => l.trimStart().startsWith('|');
/** 表格分隔行：整行只有 | - : 与空白，且至少一个 -（`|---|` / `|:--|`）/ table delimiter row */
const isSepLine = (l) => /^\s*\|[\s:|-]*\|\s*$/.test(l) && l.includes('-');

/**
 * 逐行判定「可豁免」（在代码块里 或 在真表格里）。
 * 两条豁免都带配对校验——布尔翻转式的豁免是逃逸口：R1 实测「超长行包进一个不闭合的 ```」「孤立单行 `| … |`」
 * 都能把 docs_fail 压到 0，读数比没有更坏。
 *  - 围栏：必须成对闭合。扫到文件末尾 fence 仍为 true → 自开启行起至文末一律不豁免（按正文行算）。
 *  - 表格：连续 ≥2 行 `|` 起头且组内含分隔行才算真表格；孤立单行按正文行算。
 * 返回 { exempt: boolean[], unclosed: boolean }。
 */
function exemptMask(lines) {
  const n = lines.length;
  const exempt = new Array(n).fill(false);
  let fence = false;
  let open = -1;
  for (let i = 0; i < n; i += 1) {
    if (isFenceLine(lines[i])) {
      exempt[i] = true;                       // 围栏定界行本身不是正文行
      if (!fence) { fence = true; open = i; }
      else { for (let j = open + 1; j < i; j += 1) exempt[j] = true; fence = false; open = -1; }
    }
  }
  const unclosed = fence;                     // 文末仍开着 → 未闭合段 open+1..n-1 保持不豁免
  const limit = unclosed ? open + 1 : n;      // 未闭合段起点之后的行不再享受任何豁免
  let i = 0;
  while (i < limit) {
    if (!isRowLine(lines[i])) { i += 1; continue; }
    let j = i;
    while (j < limit && isRowLine(lines[j])) j += 1;
    const real = (j - i) >= 2 && lines.slice(i, j).some(isSepLine);
    if (real) for (let k = i; k < j; k += 1) exempt[k] = true;
    i = j;
  }
  return { exempt, unclosed };
}

/** 正文行 > 120 码点的行数（跳配对闭合的 ``` 代码块与真表格行；按 Unicode 码点计）/ over-long prose lines */
function docsFail(root, only) {
  let bad = 0;
  let seen = 0;
  walk(root, (p, n) => {
    if (extname(n) !== '.md') return;
    const rel = relative(root, p);
    if (only && rel !== only) return;
    seen += 1;
    const lines = readFileSync(p, 'utf8').split('\n');
    const { exempt } = exemptMask(lines);
    for (let i = 0; i < lines.length; i += 1) {
      if (exempt[i]) continue;
      if ([...lines[i]].length > LIMIT_COL) bad += 1;
    }
  });
  if (seen === 0) throw new Error(`ratchet-ruler：${only ?? '*.md'} 下一份 .md 都没扫到——树不对，读数无效`);
  return bad;
}

/** 该件的行数上限：阈值表命中取表值，否则取缺省 / per-file cap from the table, else the default */
function locLimit(rel) { return Object.hasOwn(LOC_LIMITS, rel) ? LOC_LIMITS[rel] : LOC_DEFAULT; }

/** loc_violation：七路径白名单中行数 > 该件类型上限的件数；白名单件缺失即抛错 / files over their type cap */
function locViolations(root) {
  let bad = 0;
  for (const rel of LOC_FILES) {
    const p = join(root, rel);
    if (!existsSync(p)) {
      // 白名单件缺了就是「量不到」，不是「没违规」：静默 continue 会把 loc_violation 读成 0（顶替），
      // 与上面「任一维测不出即抛错 rc≠0，不许用 0 或 1 顶替」直接冲突。02-loop-runtime.md 现已实存，缺了即抛错。
      throw new Error(`ratchet-ruler：白名单件缺失 ${rel}——树不对，读数无效`);
    }
    const t = readFileSync(p, 'utf8');
    const lines = t.split('\n').length - (t.endsWith('\n') ? 1 : 0);
    if (lines > locLimit(rel)) bad += 1;
  }
  return bad;
}

/** 语法门：node --check 过 tools/ 下全部 .mjs（含本尺子与 runner）；零文件或任一不过即抛错 / syntax gate */
function syntaxOk(root) {
  const files = [];
  walk(join(root, 'tools'), (p, n) => { if (extname(n) === '.mjs') files.push(p); });
  if (files.length === 0) throw new Error('ratchet-ruler：tools/ 下未找到 .mjs——语法门无输入，读数无效');
  for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: ['ignore', 'ignore', 'pipe'] });
  return 1;
}

function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write('用法：node tools/ratchet-ruler.mjs → {"docs_fail":n,"over120":n,"loc_violation":n,"syntax_ok":1}\n' +
      '  docs_fail / over120：正文行 > 120 码点的行数（over120 只计 handbook/02-loop.md）；\n' +
      '    豁免只给「配对闭合的 ``` 代码块」与「真表格行」（连续 ≥2 行 `|` 起头且含 `|---|`）；\n' +
      '    围栏未闭合 → 未闭合段内按正文行算；孤立单行 `|` 按正文行算。\n' +
      '  loc_violation：七路径白名单中 > 类型上限的件数（AGENTS.md 132 / README.md 99 / changelog/v1/v1.0.0.md 132 / templates/release-plan.md 132 / handbook/* 缺省 660）；\n' +
      '  syntax_ok：node --check 过 tools/**/*.mjs → 1。\n' +
      '  只读、不依赖 git、不联网；任一维测不出即抛错 rc≠0（不以 0/1 顶替）。\n');
    return 0;
  }
  const root = repoRoot();
  const out = {
    docs_fail: docsFail(root, null),
    over120: docsFail(root, 'handbook/02-loop.md'),
    loc_violation: locViolations(root),
    syntax_ok: syntaxOk(root),
  };
  process.stdout.write(JSON.stringify(out) + '\n');
  return 0;
}

try { process.exit(main()); }
catch (e) {
  process.stderr.write(`ratchet-ruler 失败：${e.message?.split('\n')[0] ?? e}\n`);
  process.exit(1);
}
