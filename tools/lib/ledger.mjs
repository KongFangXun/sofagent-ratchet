#!/usr/bin/env node
// lib/ledger — Goal Engineering 台账共享底盘：台账层（parse / validate / hash / signoff / held-out）
// + 公共层（结果信封 + 原语再导出）。ledger lint / exit-check 与后续 reopen / report / status 扩字段 /
// plan init --from-ledger 共用本模块；禁各自复制解析器。
//
// 分层纪律：
//   · 台账层：parseLedger · validateLedger · lintLedger · checkEvaluable · isConstantTrueCheck ·
//     ledgerFileSha · readSignoff · readAnchor · verifySignoff · loadHeldoutSplit · heldoutAggregateSha
//   · 公共层：EXIT（退出码常量）· envelope · renderEnvelopeHuman · emitEnvelope · 原语再导出
//   · 本件不内联 writeAtomic / readJson——一律复用 ../ratchet.mjs 已 export 的同一份（循环 import 只在调用期用）。
//
// 退出码（RULES#result_envelope）：
//   0 成功 · 2 用法/校验错（参数缺 / 形状不合 schema）· 3 闸红（lint 不通过 / exit-check 未达清单 /
//   ledger_changed 不放行）· 4 拒绝 fail-closed（签收件缺失 / 非法 sha / 锚不可达 / 台账不可信 / 非法树 sha 不回落）。
//   exit-check「未达清单」≠「拒绝」：rc=3 不翻 stopped/blocked，信封 data 区分未达清单（not_met）与拒绝（refusals）。
// 信封：{ok, code, data, errors} 固定四键；信封 JSON 仅 --json 走 stdout；人读文本与错误首行走 stderr。
//
// ledger.json「任务账本」字段表（机器读件；Q6 甲命名）：
//   顶层：schema（"ledger/v1"）· rp（可选，RP 编号）· entries（数组，至少一条）
//   条目：
//     id        条目编号，全表唯一；匹配 /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
//     task      任务一句（非空字符串）
//     check     对象 { cmd: 非空命令串, expect_rc: 0–255 整数 } 或 null（缺 check 即「仍是愿望」）
//     boundary  字符串数组：只许改哪些路径（白名单）；空数组 = 边界为空（仍是愿望）
//     deps      字符串数组：依赖的条目 id；缺省 []；不得指向不存在 id、不得成环
//     kind      "done" | "metric"（两轴之一：判法）
//     tri_state "可复算" | "可配对比较" | "不可判"（两轴之二；Q2 甲：只有 可复算 可进台账）
//     status    可选字符串（六态：未开工/施工/待审/PASS/FAIL/收口；仅记录，lint / exit-check 一律不读）
//   未知键口径：顶层与条目级未知键、deps 重复项一律忽略（不拒绝，规范形里只留上表字段）；
//     check 内键仍闭集（cmd / expect_rc，多键 rc=2 拒）。
//   外部锚口径（Q10）：anchor_path 须等于 <HOME>/.sofagent/anchors/goal-engineering/<rp>/<signed_sha>.json
//     （<HOME>=os.homedir()，<rp>=签收件 rp 安全 token），且锚件须为常规文件、非符号链接（lstat 核）；不合即 Fatal(4) 拒。
import { existsSync, readFileSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname, basename, posix as pathPosix } from 'node:path';
import { readJson, writeAtomic, sha256, die, Fatal, isObj, loadPlan, loadFrontier, rejectUnknown, checkField } from '../ratchet.mjs';

export { readJson, writeAtomic, sha256, die, Fatal, isObj, loadPlan, loadFrontier, rejectUnknown, checkField };

// ---------- 公共层：退出码常量 + 结果信封 ----------
export const EXIT = Object.freeze({ OK: 0, USAGE: 2, GATE: 3, REFUSE: 4 });

/** 统一结果信封：{ok, code, data, errors} 固定四键（RULES#result_envelope） */
export function envelope(ok, code, data = {}, errors = []) {
  return { ok: Boolean(ok), code, data: data ?? {}, errors: Array.isArray(errors) ? errors : [String(errors)] };
}

/** 人读文本由同一信封渲染（脚本不解析人话） */
export function renderEnvelopeHuman(env) {
  const lines = [`ok: ${env.ok}`, `code: ${env.code}`];
  const errs = env.errors ?? [];
  if (errs.length > 0) {
    lines.push('errors:');
    for (const e of errs) lines.push(`- ${e}`);
  }
  for (const [k, v] of Object.entries(env.data ?? {})) {
    if (Array.isArray(v)) {
      lines.push(`${k}: ${v.length} 项`);
      for (const x of v) lines.push(`  - ${typeof x === 'string' ? x : JSON.stringify(x)}`);
    } else {
      lines.push(`${k}: ${v !== null && typeof v === 'object' ? JSON.stringify(v) : v}`);
    }
  }
  return lines.join('\n');
}

/** 输出分流：--json → stdout 信封 JSON（失败时错误首行另走 stderr）；非 --json → 人读文本走 stderr */
export function emitEnvelope(env, opts = {}) {
  if (opts.json) {
    process.stdout.write(JSON.stringify(env) + '\n');
    if (!env.ok) process.stderr.write(`${env.errors?.[0] ?? `失败（code=${env.code}）`}\n`);
  } else {
    process.stderr.write(`${opts.human ?? renderEnvelopeHuman(env)}\n`);
  }
}

// ---------- 台账层：常量与形状 ----------
export const LEDGER_SCHEMA = 'ledger/v1';
export const HELDOUT_SCHEMA = 'heldout-split/v1';
/** 切分记录冻结对象（钉死）：样本内容 sha——逐件样本（路径 + 内容 sha256）按路径排序后逐行拼接再整体 sha256 */
export const HELDOUT_FROZEN_OBJECT = 'sample_content_sha256';
const HEX64 = /^[0-9a-f]{64}$/;
const ENTRY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KINDS = ['done', 'metric'];
const TRI_STATES = ['可复算', '可配对比较', '不可判'];
export const isSha256Hex = (s) => typeof s === 'string' && HEX64.test(s);

// ---------- 台账层：parse / validate ----------
/** 读台账 JSON（缺件 / 坏 JSON 走 readJson 的 Fatal(2)）；exit-check 侧捕获后按「台账不可信」归 rc=4 */
export function parseLedger(p) {
  return readJson(p, '台账');
}

/** 形状校验（不合 schema = 校验错 rc=2）：根值 / entries / 条目键型；内容四查归 lintLedger（闸红 rc=3） */
export function validateLedger(raw) {
  const bad = (msg) => die(2, `台账形状不合 schema：${msg}`);
  if (!isObj(raw)) bad(`根值须为对象（现 ${raw === null ? 'null' : Array.isArray(raw) ? '数组' : typeof raw}）`);
  if (raw.schema !== undefined && raw.schema !== LEDGER_SCHEMA) bad(`schema 须为 ${JSON.stringify(LEDGER_SCHEMA)}（现 ${JSON.stringify(raw.schema)}）`);
  if (raw.rp !== undefined && (typeof raw.rp !== 'string' || raw.rp.trim() === '')) bad('rp 给了即须为非空字符串');
  if (!Array.isArray(raw.entries)) bad('entries 须为数组');
  if (raw.entries.length === 0) bad('entries 为空：任务账本至少一条（0 条无出口可判）');
  const ids = new Set();
  const entries = [];
  raw.entries.forEach((e, i) => {
    if (!isObj(e)) bad(`entries[${i}] 须为对象`);
    if (typeof e.id !== 'string' || !ENTRY_ID_RE.test(e.id)) bad(`entries[${i}].id 须为匹配 ${ENTRY_ID_RE} 的字符串（现 ${JSON.stringify(e.id)}）`);
    if (ids.has(e.id)) bad(`entries[${i}].id 重复：${e.id}（全表唯一）`);
    ids.add(e.id);
    if (typeof e.task !== 'string' || e.task.trim() === '') bad(`entries[${i}].task 须为非空字符串（任务一句）`);
    if (e.check !== undefined && e.check !== null) {
      if (!isObj(e.check)) bad(`entries[${i}].check 须为对象 {cmd, expect_rc} 或 null（现 ${JSON.stringify(e.check)}）`);
      for (const k of Object.keys(e.check)) {
        if (!['cmd', 'expect_rc'].includes(k)) bad(`entries[${i}].check 含未知键 ${JSON.stringify(k)}（闭集：cmd / expect_rc）`);
      }
    }
    if (e.boundary !== undefined && !(Array.isArray(e.boundary) && e.boundary.every((b) => typeof b === 'string'))) {
      bad(`entries[${i}].boundary 须为字符串数组（只许改哪些路径）`);
    }
    if (e.deps !== undefined && !(Array.isArray(e.deps) && e.deps.every((d) => typeof d === 'string'))) {
      bad(`entries[${i}].deps 须为字符串数组（依赖的条目 id）`);
    }
    if (e.kind !== undefined && !KINDS.includes(e.kind)) bad(`entries[${i}].kind 须为 ${KINDS.join(' / ')} 之一（现 ${JSON.stringify(e.kind)}）`);
    if (e.tri_state !== undefined && !TRI_STATES.includes(e.tri_state)) bad(`entries[${i}].tri_state 须为 ${TRI_STATES.join(' / ')} 之一（现 ${JSON.stringify(e.tri_state)}）`);
    if (e.status !== undefined && (typeof e.status !== 'string' || !['未开工', '施工', '待审', 'PASS', 'FAIL', '收口'].includes(e.status))) bad(`entries[${i}].status 须为六态之一（未开工 / 施工 / 待审 / PASS / FAIL / 收口，仅记录不参与判定；现 ${JSON.stringify(e.status)}）`);
    entries.push({
      id: e.id,
      task: e.task,
      check: e.check ?? null,
      boundary: Array.isArray(e.boundary) ? e.boundary : [],
      deps: Array.isArray(e.deps) ? e.deps : [],
      kind: e.kind ?? null,
      tri_state: e.tri_state ?? null,
      status: e.status ?? null,
    });
  });
  return { schema: raw.schema ?? LEDGER_SCHEMA, rp: raw.rp ?? null, entries };
}

// ---------- 台账层：恒真 / 不可复算检出（Q2 甲 + 判据 11 非橡皮章） ----------
// 恒真判定收口到「壳层同义写法」：true 的各种执行外壳（eval / exec / command / env / sh -c / 子壳 / 分组 /
// 前置赋值 / 重定向到 /dev/null / cat 以 /dev/null 为 stdin / 管道到 cat / 常数 test·[ 式 / shebang+换行 / # 注释 /
// 壳层选项形态 / 壳层前缀＋复合语句或分组（轮 4：文本级先剥前缀再回投完整分派）/ 反引号命令替换 / 空·纯注释脚本 /
// 复合语句 if·for·while·until / ! 否定 / 零参内建）都归为伪判据；
// 轮 5：重定向改引号/替换感知扫描（只在当前命令层剥，引号与 ( ) / { } / $( ) 内含的重定向留给内层脚本自己剥；
// 目标可带引号、路径归一 /dev/./null 等）；{piped, stdinNull} 上下文随分组/子壳/命令替换/eval·sh -c 递归透传；
// `exec 0</dev/null` 一类建立当前 shell 的持久 stdin=/dev/null（其后续段继承）；`cat -` 与 `cat /dev/null` 同判。
// 轮 6：heredoc / here-string 在每层脚本入口归一（`<<EOF … EOF` / `<<-EOF` / `<<< word` → `</dev/null`，行内其余
// 命令与后续行照常解析）；`<>` 读写重定向在 fd 空或全 0 且目标归一 /dev/null 时同输入重定向；exec 持久 stdin
// 先剥前置赋值与包装器（X=1 exec 0</dev/null · A=1 B=2 exec … · X=1 time exec …）；同段 `&&` 链中 exec-stdin-null
// 元素（其前元素皆恒真）起该链后续元素与后续 ; 段继承 stdinNull；前置赋值词内的命令替换（x=$(cat </dev/null) ·
// x=`cat </dev/null` · x=$(true)）逐个递归判内层恒真（x=$(false) · x=$(grep -q x f) 不判）；bash 常数式
// `[[ 1 == 1 ]]` / `[[ -n x ]]` / `(( 1 ))` / `let 1` 同判（`[[ -f x ]]` 仍不判）。
// 轮 7：`cat` 先剥本机 BSD cat 实测支持且无副作用的选项（-b -e -n -s -t -u -v，可合并如 -ns；`--` 结束选项）再判
// 操作数（无/`-` 读 stdin 须 piped 或 stdinNull；`/dev/null` 归一恒真；未列选项如 -A/-E/-T/-nsh 保守不判）；
// here-string 词内 `$( … )` / 反引号命令替换整段算一个词（`cat <<< \`echo hi\`` 归一为 `cat </dev/null`）；
// bash 常数式算术 (( … )) / let 支持比较与逻辑运算（== != < <= > >= && || !，整除截断，八进制；移位/位运算/赋值/自增保守不判）；
// [[ … ]] 支持 && / || / 段首 ! 复合（&& 高于 ||，同 bash；`[[ … ]]` 在顶层切段里整段不切；恒假走 constFalseScript，
// 故 `while [[ 0 == 1 ]]` / `if (( 0 ))` 恒假条件也判恒真）。仍是有限黑名单：不做语义判定，未列内建与外部包装器（nice 等）、
// case、算术 for ((…))、ANSI-C 引号、死循环、进程替换（cat <(true)）、嵌套/转义反引号、双引号内反引号不设机械闸
// （已知限制，卡面句与 NEG-25 detail 写明）。
// 轮 8：尾段恒真规则——顺序列表（; / 换行 / &）的 rc 只由末段决定：前段全部安全（不含 exit/exec/set/trap/eval/./source/return/kill，
// 且不是复合语句/分组/子壳）且末段恒真 → 整脚本恒真（`false; true` · `grep …; true` · `false\ntrue` · `false & true` ·
// `false; exit 0` · `grep …; true || false` 判；`set -e; false; true` · `exit 1; true` · `exec false; true` · `eval 'exit 1'; true` ·
// `trap 'exit 1' EXIT; true` · `. ./nonexistent.sh; true` · `return 1; true` · `kill …; true` 与嵌套复合/复合前段保守不判）；
// `test`/`[` 复合常数式（-a 与 / -o 或 / `\( \)` 分组 / 段首 `!` 可叠，优先级 ! > -a > -o，三值逻辑；未转义括号 `[ ( 1 = 1 ) ]`
// 是 sh 语法错 → 保守不判；`-f x` 等真判据/含 `$` 变量/残缺式 → 不判）；`[[ … ]]` 侧仍只认简单条件（不认 -a/-o）。
const SHELL_WRAPPERS = new Set(['env', 'command', 'exec', 'builtin', 'nohup', 'time']);
const SHELL_NAMES = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const BIN_PREFIX_RE = /^(?:\/usr\/local\/bin|\/usr\/bin|\/bin)\//;
const SHELL_META_CHARS = ';|&()<>\n';
const DEV_NULL = '/dev/null';

/** 路径归一后是否等于 /dev/null（/dev/./null · /dev//null · /dev/../dev/null 均算；/dev/null.txt 不算） */
function isDevNullPath(p) {
  if (typeof p !== 'string' || p === '') return false;
  try { return pathPosix.normalize(p) === DEV_NULL; } catch { return false; }
}

/** 去 shebang 首行（`#!/bin/sh\ntrue` → `true`） */
const stripShebang = (s) => (s.startsWith('#!') ? s.replace(/^#![^\n]*\n?/, '') : s);

/** 读 heredoc 定界词（续行感知；单引号泄漏修复 · heredoc 感知续行 · 算子后注释三批收口；`'…'`/`"…"`/反斜杠转义；
 *  `$( … )` 与反引号整段算一个词，按字面定界词处理——与 bash 3.2 实测一致：定界词只做 quote removal，不做参数/命令替换展开）。
 *  返回 {clean, text, quoted, end} 或 null（无词 / 未闭合）：
 *  - clean：自 pos 起、已删词内/词首 `\`+换行 的原文（回流进脚本，供 normalizeHeredocs 同口径复用）；
 *  - text：去引号后的字面定界词；quoted：定界词任一部分被引号/反斜杠引用（heredoc 正文按字面，不删续行）。 */
function readHeredocDelimWord(s, pos) {
  let i = pos; let clean = ''; let text = ''; let quoted = false; let saw = false;
  // 轮 11：词前空白/续行可交错（`<< \`+NL+`EOF` / `<\`+NL+`<EOF`）
  for (;;) {
    if (s[i] === '\\' && s[i + 1] === '\n') { i += 2; continue; }
    if (s[i] === ' ' || s[i] === '\t') { clean += s[i]; i++; continue; }
    break;
  }
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '\n') { i += 2; continue; } // 词内续行：删（与 shell 分词前删除一致）
    if (/\s/.test(c) || ';|&()<>\n'.includes(c)) break;
    if (c === '$' && s[i + 1] === '(') {
      const end = consumeCmdSubstEnd(s, i);
      if (end < 0) return null;
      clean += s.slice(i, end); text += s.slice(i, end); i = end; saw = true; continue;
    }
    if (c === '`') {
      let k = i + 1; let closed = -1;
      while (k < s.length) {
        if (s[k] === '\\' && k + 1 < s.length) { k += 2; continue; }
        if (s[k] === '`') { closed = k; break; }
        k++;
      }
      if (closed < 0) return null;
      clean += s.slice(i, closed + 1); text += s.slice(i, closed + 1); i = closed + 1; saw = true; continue;
    }
    if (c === "'") {
      quoted = true;
      const k = s.indexOf("'", i + 1);
      if (k < 0) { clean += s.slice(i); text += s.slice(i + 1); i = s.length; saw = true; break; }
      clean += s.slice(i, k + 1); text += s.slice(i + 1, k); i = k + 1; saw = true; continue;
    }
    if (c === '"') {
      quoted = true; clean += c; i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && s[i + 1] === '\n') { i += 2; continue; }
        if (s[i] === '\\' && i + 1 < s.length) { clean += s[i] + s[i + 1]; text += s[i + 1]; i += 2; continue; }
        clean += s[i]; text += s[i]; i++;
      }
      if (i < s.length) { clean += '"'; i++; }
      saw = true; continue;
    }
    if (c === '\\' && i + 1 < s.length) { quoted = true; clean += s[i] + s[i + 1]; text += s[i + 1]; i += 2; saw = true; continue; }
    clean += c; text += c; i++; saw = true;
  }
  if (!saw) return null;
  return { clean, text, quoted, end: i };
}

/** 轮 10：消费一个 heredoc 正文（续行感知；从命令所在行换行后的 pos 起，直到定界词行含行尾换行；`<<-` 允许定界行前导 Tab；
 *  未遇定界词则吃到串尾）。只产出文本、不触碰外层引号状态：
 *  - quoted 定界词：正文完全字面，`\`+换行 不删（正文尾 `\` 不会并掉定界词行）；
 *  - unquoted 定界词：正文内 `\`+换行 按 POSIX 删除（类双引号：`\$`/`` \` ``/`\\` 特殊，其余 `\x` 保留）；
 *    续行若把正文行与定界词行并成一行（定界词不再出现）或并出定界词行，按 /bin/sh 实测处理（前者吞到串尾、后者当定界行）。
 *  返回 {text, end}。 */
function consumeHeredocBody(s, pos, h) {
  let i = pos; let text = '';
  if (h.quoted) {
    while (i < s.length) {
      const nl = s.indexOf('\n', i);
      const lineEnd = nl < 0 ? s.length : nl;
      const rawLine = s.slice(i, lineEnd);
      let line = rawLine;
      if (h.stripTabs) line = line.replace(/^\t+/, '');
      if (line === h.delim) return { text: text + s.slice(i, nl < 0 ? s.length : nl + 1), end: nl < 0 ? s.length : nl + 1 };
      // 反引号命令替换内定界词行尾紧跟闭合反引号（`EOF\`` / `EOF\`; true`）：
      // 正文到此结束，闭合反引号不吞，留给外层扫描（不把后续脚本当 heredoc 正文）。
      if (h.inBacktick && line.startsWith(h.delim) && line[h.delim.length] === '`') {
        const prefix = rawLine.length - line.length;
        const atBt = i + prefix + h.delim.length;
        return { text: text + s.slice(i, atBt), end: atBt };
      }
      if (nl < 0) break;
      text += s.slice(i, nl + 1); i = nl + 1;
    }
    return { text: text + s.slice(i), end: s.length };
  }
  let cur = '';
  while (i < s.length) {
    const c = s[i];
    if (h.inBacktick && c === '`') { // unquoted 同口径，闭合反引号留给外层
      const cmp = h.stripTabs ? cur.replace(/^\t+/, '') : cur;
      if (cmp === h.delim) return { text: text + cur, end: i };
    }
    if (c === '\\' && s[i + 1] === '\n') { i += 2; continue; } // unquoted 正文续行：删
    if (c === '\\' && i + 1 < s.length) { cur += c + s[i + 1]; i += 2; continue; }
    if (c === '\n') {
      const cmp = h.stripTabs ? cur.replace(/^\t+/, '') : cur;
      text += cur + '\n'; i++;
      if (cmp === h.delim) return { text, end: i };
      cur = ''; continue;
    }
    cur += c; i++;
  }
  if (cur !== '') text += cur;
  return { text, end: i };
}

/** POSIX 反斜杠续行删除（续行归一；heredoc 感知；算子后注释 / 反引号命令位注释同批）：
 *  代码区：sh 在分词前删掉 `\`+换行（backslash-newline）——引号外与双引号内均删；单引号内 `\`+换行 是字面量、保留；
 *  `\` 后非换行（`\x`）原样保留（`\\`+换行 = 转义反斜杠 + 换行，不是续行）；串尾孤立 `\`（EOF 处，checkEvaluable 已 trim 掉尾换行）按续行丢弃；
 *  注释（词首 `#` 到行尾）内不删续行——/bin/sh（bash 3.2）与 dash 实测：注释行尾 `\` 不会把下一行并入注释
 *  （false; # c `\`+换行 true → rc=0；true; # c `\`+换行 false → rc=1），故注释段原样保留给 stripComments 剥。
 *  轮 11：注释起始补 `)` 算符后与反引号命令替换命令位（仅开反引号，bt 跟踪；闭合反引号后 `#` 是普通词字符）；
 *  heredoc 运算符识别容续行拆分（`<\`+换行+`<EOF`、`<<\`+换行+`-EOF`、`<<EO\`+换行+`F`、here-string `<<<` 拆开）；
 *  定界词按字面归一（含 `<<$X`/`<<${X}`、未引号 `<<$(…)`/反引号、带引号 `<<'$(…)'`，与 bash 3.2 一致）；
 *  反引号内 heredoc 定界词行尾紧跟闭合反引号（`EOF\``）时正常结束正文、闭合反引号留给外层扫描。
 *  heredoc（轮 10）：识别代码区里的 `<<word` / `<<-word`（不是 `<<<` here-string、不在引号/注释/`$(( ))`/`(( ))` 算术内），
 *  在命令所在行换行后按声明顺序整体消费各 heredoc 正文直到定界词行；正文内不触碰 sq/dq、不把正文里的 `'`/`"`/`#` 当代码
 *  （单引号泄漏修复：正文 `don't` 的单引号不再泄漏到后续脚本）；unquoted 正文内 `\`+换行 删除、quoted 正文保留（两种引号形态同口径）。
 *  轮 12 · V11-01：反引号命令替换内（bt）的注释遇未转义闭合反引号即止，闭合反引号留给外层翻转 bt。
 *  轮 13 · V12-01：`$(` 命令替换帧内、`#` 紧贴非空白字符（`(` 后与反引号后除外）时，注释遇闭合该 cmd 帧的 `)` 即止（不吞 `)`，留给外层弹栈）。
 *  在 constTrueScript / constFalseScript 入口 CRLF 归一与 stripShebang 之后、normalizeHeredocs / normalizeBackticks / stripComments 之前调用。 */
function stripLineContinuations(s) {
  if (!s.includes('\\')) return s;
  let out = ''; let sq = false; let dq = false; let bt = false; let prev = '\n';
  const n = s.length;
  let pending = []; let arith = 0; const pstack = [];
  let i = 0;
  const skipCont = (k) => { while (k + 1 < n && s[k] === '\\' && s[k + 1] === '\n') k += 2; return k; };
  while (i < n) {
    const c = s[i];
    if (arith > 0) { // $(( … )) / (( … )) 算术内 `<<` 是移位不是 heredoc；续行照删
      if (c === '\\' && s[i + 1] === '\n') { i += 2; continue; }
      out += c; i++;
      if (c === '(') arith++;
      else if (c === ')') arith--;
      prev = c;
      continue;
    }
    if (sq) { out += c; if (c === "'") { sq = false; prev = c; } i++; continue; }
    if (dq) {
      if (c === '\\' && i + 1 < n) {
        if (s[i + 1] === '\n') { i += 2; continue; } // 双引号内续行：删
        out += c + s[i + 1]; i += 2; continue;
      }
      out += c; if (c === '"') { dq = false; prev = c; } i++; continue;
    }
    if (c === '\\') {
      if (i + 1 >= n) { i++; continue; } // 串尾孤立 `\`：sh 在 EOF 处按续行丢弃
      if (s[i + 1] === '\n') { i += 2; continue; } // 续行：删 `\`+换行
      out += c + s[i + 1]; prev = s[i + 1]; i += 2; continue;
    }
    if (c === "'") { sq = true; out += c; prev = c; i++; continue; }
    if (c === '"') { dq = true; out += c; prev = c; i++; continue; }
    if (c === '`') { bt = !bt; out += c; prev = c; i++; continue; }
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(prev) || (prev === '`' && bt))) { // 注释内不删续行
      // 轮 12 · V11-01：反引号命令替换内（bt）的注释遇未转义闭合反引号即止（`\`` 是转义不结束；`\\` 转义反斜杠），
      // 闭合反引号不吞、留给外层状态机翻转 bt（shell 实测：闭合反引号结束旧式命令替换并截断注释）。
      // 轮 13 · V12-01：`$(` 命令替换帧内、`#` 紧贴非空白字符时（`;#` / `)#` / `&#` 等；`(` 后与反引号后除外，sh 仍按行尾注释），
      // bash 3.2 的 `$(` 配对扫描不把这种 `#` 当注释起点，同行闭合 `)` 正常结束命令替换；内层脚本的注释到内层脚本尾
      // （闭合该 cmd 帧的 `)`）即止，与反引号同构：遇闭合 `)` 不吞、留给外层弹栈。
      let cmdNeed = 0; let cmdIdx = -1;
      if (i > 0 && !/\s/.test(prev) && prev !== '(' && prev !== '`' && pstack.length > 0) {
        cmdIdx = pstack.lastIndexOf('cmd');
        if (cmdIdx >= 0) cmdNeed = pstack.length - cmdIdx;
      }
      let closeSeen = 0;
      while (i < n) {
        const ch = s[i];
        if (ch === '\n') break;
        if (ch === '\\' && i + 1 < n && (s[i + 1] === '`' || s[i + 1] === '\\')) { out += ch + s[i + 1]; i += 2; continue; }
        if (bt && ch === '`') break;
        if (cmdNeed > 0 && ch === ')') {
          closeSeen++;
          if (closeSeen === cmdNeed) { pstack.length = cmdIdx + 1; break; }
          i++; continue; // 注释内被吞掉的嵌套帧 `)` 不落盘、帧已由 pstack 截断对齐
        }
        out += ch; i++;
      }
      if (i < n && s[i] === '\n') {
        out += '\n'; i++;
        if (pending.length > 0) {
          for (const h of pending) { const r = consumeHeredocBody(s, i, h); out += r.text; i = r.end; }
          pending = [];
        }
        prev = '\n';
      }
      continue;
    }
    if (c === '$' && s[i + 1] === '(' && s[i + 2] === '(') { out += s.slice(i, i + 3); arith = 2; i += 3; prev = '('; continue; }
    if (c === '(' && s[i + 1] === '(' && (i === 0 || /[\s;&|({]/.test(prev))) { out += '(('; arith = 2; i += 2; prev = '('; continue; }
    // 轮 13 · V12-01：括号栈跟踪（仅用于注释分支判定 `$(` 命令替换帧闭合 `)`）
    if (c === '$' && s[i + 1] === '(') { pstack.push('cmd'); out += '$('; i += 2; prev = '('; continue; }
    if (c === '(') { pstack.push('sub'); out += c; prev = c; i++; continue; }
    if (c === ')') { if (pstack.length > 0) pstack.pop(); out += c; prev = c; i++; continue; }
    if (c === '<') {
      // `<` 后可有任意段 `\`+换行 再看第二个 `<`（`<\`+NL+`<EOF` 等）
      let p = skipCont(i + 1);
      if (s[p] === '<') {
        p = skipCont(p + 1);
        if (s[p] === '<') { out += '<<<'; i = p + 1; prev = '<'; continue; } // here-string：不是 heredoc
        let stripTabs = false; let prefix = '<<';
        if (s[p] === '-') { stripTabs = true; prefix = '<<-'; p = skipCont(p + 1); }
        const w = readHeredocDelimWord(s, p);
        if (w && w.text !== '') {
          out += prefix + w.clean;
          pending.push({ delim: w.text, stripTabs, quoted: w.quoted, inBacktick: bt });
          i = w.end; prev = 'l'; continue;
        }
        out += prefix; i = p; prev = '<'; continue;
      }
    }
    if (c === '\n') {
      out += '\n'; i++;
      if (pending.length > 0) {
        for (const h of pending) { const r = consumeHeredocBody(s, i, h); out += r.text; i = r.end; }
        pending = [];
      }
      prev = '\n'; continue;
    }
    out += c; prev = c; i++;
  }
  return out;
}

/** 去 shell 注释（引号外、词首 `#` 到行尾）：行首/空白后/算符 `; & | ( )` 后/开反引号命令位；
 *  算子后注释：`)` 算符后与反引号命令替换命令位的 `#` 起注释（闭合反引号后的 `#` 是词内字符，bt 区分）；
 *  轮 12 · V11-01：反引号命令替换内（bt）的注释遇未转义闭合反引号即止（`\`` 转义不结束；闭合反引号留给外层翻转 bt，
 *   `#` 后紧跟闭合反引号时保留空反引号对 `` `# c` `` → `` `` `` → `$()`，空命令替换 rc=0）；注释内引号不翻转状态；
 *  轮 12 · V11-02：`)` 后起注释仅当该 `)` 是独立算符/命令结束（子壳/分组 `( … )`、`(( … ))` 算术命令的闭括号）；
 *  `$( … )` / `$(( … ))` 词内命令替换/算术展开的闭括号后是词内字符（`x=$(true)# ; …` 的 `#` 不起注释）；
 *  `grep -q '# x' f` 的引号内 #、`${#x}`、`$#`、`foo#bar` 不动。
 *  轮 13 · V12-01：`$(` 命令替换帧内、`#` 紧贴非空白字符（`;#` / `)#` / `&#` 等）时，注释在闭合该 cmd 帧的 `)` 处截断，
 *  不吞 `)`、回退一格交外层弹栈（`#` 前有空白保持到行尾；`#` 前空白形 `x=$(true; # c )` 在 sh 下是语法错 rc=2 MISS）。 */
function stripComments(s) {
  let out = ''; let sq = false; let dq = false; let bt = false; let prev = ' ';
  const parens = []; let closeOp = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (sq) { out += c; if (c === "'") sq = false; prev = c; continue; }
    if (dq) { out += c; if (c === '\\' && i + 1 < s.length) { out += s[++i]; continue; } if (c === '"') dq = false; prev = c; continue; }
    if (c === '\\' && i + 1 < s.length) { out += c + s[i + 1]; prev = s[i + 1]; i++; continue; }
    if (c === "'") { sq = true; out += c; prev = c; continue; }
    if (c === '"') { dq = true; out += c; prev = c; continue; }
    if (c === '`') { bt = !bt; out += c; prev = c; closeOp = false; continue; }
    if (c === '$' && s[i + 1] === '(') { // 轮 12 · V11-02：命令替换/算术展开词内括号入栈
      if (s[i + 2] === '(') { parens.push('word', 'word'); out += '$(('; i += 2; prev = '('; closeOp = false; continue; }
      parens.push('cmd'); out += '$('; i += 1; prev = '('; closeOp = false; continue;
    }
    if (c === '(') {
      if (s[i + 1] === '(' && (i === 0 || /[\s;&|({]/.test(prev))) { parens.push('arithcmd', 'arithcmd-inner'); out += '(('; i += 1; prev = '('; closeOp = false; continue; }
      parens.push('sub'); out += c; prev = c; closeOp = false; continue;
    }
    if (c === ')') {
      const k = parens.pop();
      closeOp = k === undefined || k === 'sub' || k === 'arithcmd';
      out += c; prev = c; continue;
    }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(prev) || (prev === ')' && closeOp) || (prev === '`' && bt))) {
      // 轮 13 · V12-01：`$(` 命令替换帧内、`#` 紧贴非空白字符（`;#` / `)#` / `&#` 等；`(` 后与反引号后除外）时，
      // bash 3.2 的 `$(` 配对扫描不把该 `#` 当注释起点，同行闭合 `)` 正常结束命令替换；内层脚本注释到内层脚本尾即止——
      // 遇闭合最内层 cmd 帧的 `)` 即止并回退一格交外层弹栈（与 bt 闭合反引号同构）；`#` 前有空白（`x=$(true; # c )`）保持原行为（到行尾，sh=2）。
      let cmdNeed = 0; let cmdIdx = -1;
      if (i > 0 && !/\s/.test(prev) && prev !== '(' && prev !== '`') {
        cmdIdx = parens.lastIndexOf('cmd');
        if (cmdIdx >= 0) cmdNeed = parens.length - cmdIdx;
      }
      let closeSeen = 0;
      while (i < s.length && s[i] !== '\n') {
        if (s[i] === '\\' && i + 1 < s.length && (s[i + 1] === '`' || s[i + 1] === '\\' || s[i + 1] === '$' || s[i + 1] === ')')) { i += 2; continue; }
        if (bt && s[i] === '`') break; // 轮 12 · V11-01：注释在闭合反引号处截断，反引号留给外层
        if (cmdNeed > 0 && s[i] === ')') {
          closeSeen++;
          if (closeSeen === cmdNeed) { parens.length = cmdIdx + 1; break; } // 注释内被吞掉的嵌套帧丢弃，cmd 帧留给外层 `)`
          i++; continue;
        }
        i++;
      }
      if (i < s.length && s[i] === '\n') { out += '\n'; prev = '\n'; }
      else if (i < s.length) i--; // 停在闭合反引号：回退一格让 for 的 i++ 落在反引号上
      continue;
    }
    out += c; prev = c;
  }
  return out;
}

/** 反引号命令替换归一为 $( )：引号外的 `...` → $(...)；单/双引号内不动；内含转义反引号的嵌套形态保守不归一 */
function normalizeBackticks(s) {
  let out = ''; let sq = false; let dq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (sq) { out += c; if (c === "'") sq = false; continue; }
    if (dq) { out += c; if (c === '\\' && i + 1 < s.length) { out += s[++i]; continue; } if (c === '"') dq = false; continue; }
    if (c === "'") { sq = true; out += c; continue; }
    if (c === '"') { dq = true; out += c; continue; }
    if (c === '\\' && i + 1 < s.length) { out += c + s[++i]; continue; }
    if (c === '`') {
      let j = i + 1; let closed = -1;
      for (; j < s.length; j++) {
        if (s[j] === '\\' && j + 1 < s.length) { j++; continue; }
        if (s[j] === '`') { closed = j; break; }
      }
      if (closed > 0) {
        const inner = s.slice(i + 1, closed);
        if (!inner.includes('\\`')) { out += '$(' + inner + ')'; i = closed; continue; }
      }
      out += c; continue;
    }
    out += c;
  }
  return out;
}

/** $( … ) 命令替换的配对终点：s[i]==='$' && s[i+1]==='('；返回配对 ')' 之后的下标（含引号/转义/嵌套括号），未闭合返 -1 */
function consumeCmdSubstEnd(s, i) {
  let j = i + 2; let depth = 1; let sq = false; let dq = false;
  while (j < s.length) {
    const c = s[j];
    if (sq) { if (c === "'") sq = false; j++; continue; }
    if (dq) {
      if (c === '\\' && j + 1 < s.length) { j += 2; continue; }
      if (c === '"') dq = false;
      j++; continue;
    }
    if (c === '\\' && j + 1 < s.length) { j += 2; continue; }
    if (c === "'") { sq = true; j++; continue; }
    if (c === '"') { dq = true; j++; continue; }
    if (c === '(') { depth++; j++; continue; }
    if (c === ')') { depth--; j++; if (depth === 0) return j; continue; }
    j++;
  }
  return -1;
}

/** 吃掉 heredoc 正文（从 pos 起的后续行，直到定界词行含行尾换行；<<- 允许定界行前导 Tab）；
 *  未遇定界词（壳层按读到输入尾处理）则吃到串尾。返回正文之后的下标。 */
function skipHeredocBody(s, pos, h) {
  let i = pos;
  while (i < s.length) {
    const nl = s.indexOf('\n', i);
    const lineEnd = nl < 0 ? s.length : nl;
    let line = s.slice(i, lineEnd);
    if (h.stripTabs) line = line.replace(/^\t+/, '');
    if (line === h.delim) return nl < 0 ? s.length : nl + 1;
    if (nl < 0) return s.length;
    i = nl + 1;
  }
  return s.length;
}

/** heredoc / here-string 归一为 </dev/null（引号/算术/反引号/注释感知；轮 10：子壳 `( … )`、分组 `{ … }` 与反引号内也归一，
 *  只有 `$( … )` 命令替换内与 `$(( … ))` / `(( … ))` 算术内留给内层脚本/保守不判 —— 避免 heredoc 正文的引号泄漏到外层扫描）：
 *  - `<<[-]word`（word 可带 '…' / "…" / 反斜杠；轮 11：与 stripLineContinuations 共用 readHeredocDelimWord，定界词按字面
 *    含 `$X`/`${X}`/`$(…)`/反引号，不做 heredoc 归一保守分支已删）→ 原位换 `</dev/null`，记住定界词，行尾换行后删掉正文直到定界词行；
 *  - `<<< word`（可空引号词）→ 原位换 `</dev/null`；
 *  - 注释起始补 `)` 算符后（反引号命令位由其递归分支在 i=0/命令位处理）；
 *  - `grep -q 'a<<b' f` 等引号内 / 注释内 / `$(( … ))` 算术移位内的 `<<` 不动。 */
function normalizeHeredocs(s) {
  if (!s.includes('<<')) return s;
  let out = ''; const n = s.length;
  let i = 0; let sq = false; let dq = false; let cmdDepth = 0; let arith = 0; let prev = '';
  let pending = [];
  while (i < n) {
    const c = s[i];
    if (arith > 0) { // `$(( … ))` / `(( … ))` 算术内：`<<` 是移位，原样抄过
      out += c; i++;
      if (c === '(') arith++;
      else if (c === ')') arith--;
      prev = c; continue;
    }
    if (sq) { out += c; if (c === "'") sq = false; i++; prev = c; continue; }
    if (dq) {
      if (c === '\\' && i + 1 < n) { out += c + s[i + 1]; i += 2; prev = s[i - 1]; continue; }
      out += c; if (c === '"') dq = false; i++; prev = c; continue;
    }
    if (c === '\\' && i + 1 < n) { out += s[i] + s[i + 1]; i += 2; prev = s[i - 1]; continue; }
    if (c === "'") { sq = true; out += c; i++; prev = c; continue; }
    if (c === '"') { dq = true; out += c; i++; prev = c; continue; }
    if (c === '`') { // 反引号命令替换：其内按内层脚本递归归一（heredoc 正文不泄漏引号态）
      let j = i + 1;
      while (j < n) {
        if (s[j] === '\\' && j + 1 < n) { j += 2; continue; }
        if (s[j] === '`') { j++; break; }
        j++;
      }
      if (j > i + 1 && s[j - 1] === '`') out += '`' + normalizeHeredocs(s.slice(i + 1, j - 1)) + '`';
      else out += s.slice(i, j);
      i = j; prev = '`'; continue;
    }
    if (c === '$' && s[i + 1] === '(' && s[i + 2] === '(') { out += s.slice(i, i + 3); arith = 2; i += 3; prev = '('; continue; }
    if (c === '(' && s[i + 1] === '(' && (i === 0 || /[\s;&|({]/.test(prev))) { out += '(('; arith = 2; i += 2; prev = '('; continue; }
    if (c === '(') { if (s[i - 1] === '$') cmdDepth++; out += c; i++; prev = c; continue; }
    if (c === ')') { if (cmdDepth > 0) cmdDepth--; out += c; i++; prev = c; continue; }
    if (cmdDepth > 0) { out += c; i++; prev = c; continue; } // `$( … )` 命令替换内留给内层脚本（保守）
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(prev))) { // 注释：整行抄过，不解析其中的 <<
      while (i < n && s[i] !== '\n') { out += s[i]; i++; }
      prev = '#'; continue;
    }
    if (c === '<' && s[i + 1] === '<') {
      if (s[i + 2] === '<') { // here-string（先于 << 判）
        const w = readRedirectTarget(s, i + 3);
        if (w) { out += '</dev/null'; i = w.end; prev = 'l'; continue; }
        out += '<<<'; i += 3; prev = '<'; continue;
      }
      let j = i + 2; let stripTabs = false;
      if (s[j] === '-') { stripTabs = true; j++; }
      const d = readHeredocDelimWord(s, j);
      // 定界词一律按字面（bash 3.2：`<<$X` / `<<$(…)` / 反引号 / 带引号 `'$(…)'` 均只做 quote removal）
      if (d && d.text !== '') {
        pending.push({ delim: d.text, stripTabs });
        out += '</dev/null'; i = d.end; prev = 'l'; continue;
      }
      out += '<<'; i += 2; prev = '<'; continue;
    }
    if (c === '\n') {
      out += '\n'; i++;
      if (pending.length > 0) {
        for (const h of pending) i = skipHeredocBody(s, i, h);
        pending = [];
      }
      prev = '\n'; continue;
    }
    out += c; prev = c; i++;
  }
  return out;
}

/** 读一个 shell 词（尊重引号 / 转义，遇空白或元字符止）；返回 {raw, text, start, end, quoted, meta} 或 null（串尾） */
function nextShellToken(s, pos) {
  let i = pos;
  while (i < s.length && /\s/.test(s[i]) && s[i] !== '\n') i++;
  if (i >= s.length) return null;
  if (SHELL_META_CHARS.includes(s[i])) return { raw: s[i], text: s[i], start: i, end: i + 1, quoted: false, meta: true };
  const start = i; let raw = ''; let text = ''; let quoted = false;
  while (i < s.length && !/\s/.test(s[i]) && !SHELL_META_CHARS.includes(s[i])) {
    const c = s[i];
    if (c === "'") {
      quoted = true;
      const j = s.indexOf("'", i + 1);
      if (j < 0) { raw += s.slice(i); text += s.slice(i + 1); i = s.length; break; }
      raw += s.slice(i, j + 1); text += s.slice(i + 1, j); i = j + 1; continue;
    }
    if (c === '"') {
      quoted = true; raw += c; i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) { raw += s[i] + s[i + 1]; text += s[i + 1]; i += 2; continue; }
        raw += s[i]; text += s[i]; i++;
      }
      if (i < s.length) { raw += '"'; i++; }
      continue;
    }
    if (c === '\\' && i + 1 < s.length) { raw += s[i] + s[i + 1]; text += s[i + 1]; quoted = true; i += 2; continue; }
    raw += c; text += c; i++;
  }
  return { raw, text, start, end: i, quoted, meta: false };
}

/** 文本级壳层前缀剥离（constTrueScript / constFalseScript / simpleConstTrue 共用）：
 *  串首若为前置赋值 / time·command·exec·env·nohup·builtin（含其选项形态）→ {kind:'strip', rest}（rest=剥掉前缀后的原文本，
 *  调用方须回投 constTrueScript / constFalseScript 走完整分派——复合语句、分组、子壳、eval / sh -c 等都在那一路）；
 *  遇保守形态（未知选项 / command -v·-V / env -S / time -- / nohup 无命令）→ {kind:'stop'}（不判）；
 *  串首不是壳层前缀（含 eval / sh -c / `!` / 算符打头）→ null（交常规词级 / 切段路径）。 */
function stripLeadingWrapperText(s) {
  let stripped = false; let p = 0;
  for (let guard = 0; guard < 16; guard++) {
    const tok = nextShellToken(s, p);
    if (!tok) return stripped ? { kind: 'strip', rest: '' } : null;
    if (tok.meta) {
      if (stripped && tok.text === '(') return { kind: 'strip', rest: s.slice(tok.start) };
      return null; // 算符 / 重定向打头：交回常规切段
    }
    if (tok.quoted) return stripped ? { kind: 'strip', rest: s.slice(tok.start) } : null;
    if (ASSIGN_RE.test(tok.text)) {
      const nxt = nextShellToken(s, tok.end);
      if (!nxt) return { kind: 'strip', rest: '' };
      if (nxt.meta) return null; // 赋值后接算符（X=1; … / X=1 || …）：交回常规切段，不丢赋值恒真支
      stripped = true; p = tok.end; continue;
    }
    if (tok.text === '!') return stripped ? { kind: 'strip', rest: s.slice(tok.start) } : null;
    const head = tok.text.replace(BIN_PREFIX_RE, '');
    if (!SHELL_WRAPPERS.has(head)) return stripped ? { kind: 'strip', rest: s.slice(tok.start) } : null;
    let k = tok.end;
    const peek = () => nextShellToken(s, k);
    if (head === 'command') {
      for (;;) {
        const t = peek(); if (!t) { k = s.length; break; }
        if (t.meta || t.quoted) break;
        if (t.text === '--') { k = t.end; break; }
        if (t.text === '-p') { k = t.end; continue; }
        if (t.text === '-v' || t.text === '-V') return { kind: 'stop' };
        if (t.text.startsWith('-') && t.text !== '-') return { kind: 'stop' };
        break;
      }
    } else if (head === 'exec') {
      for (;;) {
        const t = peek(); if (!t) { k = s.length; break; }
        if (t.meta || t.quoted) break;
        if (t.text === '--') { k = t.end; break; }
        if (t.text === '-a') {
          const v = nextShellToken(s, t.end);
          if (!v || v.meta) return { kind: 'stop' };
          k = v.end; continue;
        }
        if (/^-[cl]+$/.test(t.text)) { k = t.end; continue; }
        if (t.text.startsWith('-') && t.text !== '-') return { kind: 'stop' };
        break;
      }
      // 轮 8：exec 命令后还有顶层分隔符（exec false; true / exec true; true）：exec 会替换当前 shell，后续段未必执行 → 不文本级剥，
      // 交回常规切段（尾段恒真规则的 precedingGroupSafe 见 exec 前段即保守不判）
      if (k < s.length && scanShell(s.slice(k)).cuts.length > 0) return null;
    } else if (head === 'time') {
      for (;;) {
        const t = peek(); if (!t) { k = s.length; break; }
        if (t.meta || t.quoted) break;
        if (t.text === '--') return { kind: 'stop' }; // bash 内建 time 不吃 --（sh rc=127）：保守不判
        if (t.text === '-p') { k = t.end; continue; }
        if (t.text.startsWith('-') && t.text !== '-') return { kind: 'stop' };
        break;
      }
    } else if (head === 'env') {
      for (;;) {
        const t = peek(); if (!t) { k = s.length; break; }
        if (t.meta || t.quoted) break;
        if (t.text === '--') { k = t.end; break; }
        if (!t.text.startsWith('-') || t.text === '-') break;
        if (t.text === '-u' || t.text === '-C') {
          const v = nextShellToken(s, t.end);
          if (!v || v.meta) return { kind: 'stop' };
          k = v.end; continue;
        }
        if (t.text === '-S') return { kind: 'stop' };
        k = t.end;
      }
    } else { // nohup / builtin
      const t = peek();
      if (t && !t.meta && !t.quoted && t.text === '--') k = t.end;
      if (head === 'nohup') {
        const v = nextShellToken(s, k);
        if (!v || v.meta) return { kind: 'stop' }; // nohup 无命令：sh rc=127，不判恒真
      }
    }
    const restTok = nextShellToken(s, k);
    if (!restTok) return { kind: 'strip', rest: '' };
    if (restTok.meta && restTok.text !== '(') return null; // 包装后紧跟算符：交回常规切段
    if (!restTok.meta && restTok.end < s.length && (s[restTok.end] === '<' || s[restTok.end] === '>')) return null; // 如 exec 3>&1：交回常规路径（先剥重定向）
    stripped = true; p = k;
  }
  return null;
}

/** 读重定向目标词（可带引号 / 反斜杠转义；`$( … )` 与反引号命令替换整段算一个词；遇空白或元字符止）；
 *  返回 {raw, text, end} 或 null（无目标 / 未闭合的 $( 或反引号 → 保守不认目标） */
function readRedirectTarget(s, pos) {
  let i = pos;
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
  if (i >= s.length) return null;
  const start = i; let text = ''; let saw = false;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c) || ';|&()<>\n'.includes(c)) break;
    if (c === '$' && s[i + 1] === '(') { // 命令替换 $( … )：整段吃下（<<< $(echo hi)）
      const end = consumeCmdSubstEnd(s, i);
      if (end < 0) return null;
      text += s.slice(i, end); i = end; saw = true; continue;
    }
    if (c === '`') { // 反引号命令替换：整段吃到配对反引号（词内含空白也整段算一个词：<<< `echo hi`）
      let j = i + 1; let closed = -1;
      while (j < s.length) {
        if (s[j] === '\\' && j + 1 < s.length) { j += 2; continue; }
        if (s[j] === '`') { closed = j; break; }
        j++;
      }
      if (closed < 0) return null;
      text += s.slice(i, closed + 1); i = closed + 1; saw = true; continue;
    }
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) { text += s.slice(i + 1); i = s.length; saw = true; break; }
      text += s.slice(i + 1, j); i = j + 1; saw = true; continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) { text += s[j + 1]; j += 2; continue; }
        text += s[j]; j++;
      }
      if (j >= s.length) return null;
      i = j + 1; saw = true; continue;
    }
    if (c === '\\' && i + 1 < s.length) { text += s[i + 1]; i += 2; saw = true; continue; }
    text += c; i++; saw = true;
  }
  if (!saw) return null;
  return { raw: s.slice(start, i), text, end: i };
}

/** 引号 / 替换感知地剥重定向（只在「当前命令层」剥；引号、反引号、$( )、( )、{ } 内部原样留给内层脚本自己剥）：
 *  - 输入重定向（fd 空或全 0）目标归一为 /dev/null（引号目标可）→ 剥掉并置 stdinNull；
 *  - `<>` 读写重定向在 fd 空或全 0 且目标归一 /dev/null 时同输入重定向（stdinNull=true 并剥掉），其余原样；
 *  - 输出重定向（fd 空 / 数字 / &>，含 >>）目标归一为 /dev/null → 剥掉；fd 复制（2>&1 / >&2）→ 剥掉；
 *  - 其它目标 / 形态（cat < file、cat 2</dev/null、> out、<< heredoc（已由 normalizeHeredocs 归一）、>&-）原样保留。
 *  返回 {text, stdinNull}。 */
function stripRedirects(t) {
  let stdinNull = false;
  let out = '';
  const n = t.length;
  let i = 0; let sq = false; let dq = false; let depth = 0;
  while (i < n) {
    const c = t[i];
    if (sq) { out += c; if (c === "'") sq = false; i++; continue; }
    if (dq) {
      if (c === '\\' && i + 1 < n) { out += c + t[i + 1]; i += 2; continue; }
      out += c; if (c === '"') dq = false; i++; continue;
    }
    if (c === '\\' && i + 1 < n) { out += c + t[i + 1]; i += 2; continue; }
    if (c === "'") { sq = true; out += c; i++; continue; }
    if (c === '"') { dq = true; out += c; i++; continue; }
    if (c === '`') { // 反引号命令替换：整体原样抄到配对的 `（不在其内剥）
      let j = i + 1;
      while (j < n) {
        if (t[j] === '\\' && j + 1 < n) { j += 2; continue; }
        if (t[j] === '`') { j++; break; }
        j++;
      }
      out += t.slice(i, j); i = j; continue;
    }
    if (c === '(') { depth++; out += c; i++; continue; }
    if (c === ')') { if (depth > 0) depth--; out += c; i++; continue; }
    if (c === '{' && t[i - 1] !== '$') { depth++; out += c; i++; continue; }
    if (c === '}') { if (depth > 0) depth--; out += c; i++; continue; }
    if (depth > 0) { out += c; i++; continue; }
    // 顶层：识别可选 fd 前缀 / &> 形态
    let fd = ''; let opAt = -1;
    if (c === '<' || c === '>') opAt = i;
    else if (/[0-9]/.test(c)) {
      let j = i; while (j < n && /[0-9]/.test(t[j])) j++;
      const boundary = i === 0 || /[\s;|&()<>]/.test(t[i - 1]);
      if (boundary && j < n && (t[j] === '<' || t[j] === '>')) { fd = t.slice(i, j); opAt = j; }
    } else if (c === '&' && t[i + 1] === '>') { fd = '&'; opAt = i + 1; }
    if (opAt < 0) { out += c; i++; continue; }
    const op = t[opAt];
    if (op === '<') {
      const nx = t[opAt + 1];
      if (nx === '<' || nx === '&') { // heredoc（应已被归一）/ <& fd 复制：原样保留
        out += t.slice(i, opAt + 2); i = opAt + 2; continue;
      }
      if (nx === '>') { // 读写重定向 <>：fd 空或全 0 且目标归一为 /dev/null 时同输入重定向；其余原样保留
        const tgt = readRedirectTarget(t, opAt + 2);
        if (tgt && (fd === '' || /^0+$/.test(fd)) && isDevNullPath(tgt.text)) { stdinNull = true; out += ' '; i = tgt.end; continue; }
        if (tgt) { out += t.slice(i, tgt.end); i = tgt.end; continue; }
        out += t.slice(i, opAt + 2); i = opAt + 2; continue;
      }
      const tgt = readRedirectTarget(t, opAt + 1);
      if (tgt && (fd === '' || /^0+$/.test(fd)) && isDevNullPath(tgt.text)) { stdinNull = true; out += ' '; i = tgt.end; continue; }
      if (tgt) { out += t.slice(i, tgt.end); i = tgt.end; continue; }
      out += t.slice(i, opAt + 1); i = opAt + 1; continue;
    }
    // op === '>'
    let p = opAt + 1;
    if (t[p] === '>') p++; // >>
    else if (t[p] === '|') p++; // >|
    if (t[p] === '&') { // fd 复制：>&1 / >&2 / 2>&1
      let q = p + 1;
      while (q < n && (t[q] === ' ' || t[q] === '\t')) q++;
      if (q < n && /[0-9]/.test(t[q])) {
        while (q < n && /[0-9]/.test(t[q])) q++;
        out += ' '; i = q; continue;
      }
    }
    const tgt = readRedirectTarget(t, p);
    if (tgt && isDevNullPath(tgt.text)) { out += ' '; i = tgt.end; continue; }
    if (tgt) { out += t.slice(i, tgt.end); i = tgt.end; continue; }
    out += t.slice(i, p); i = p; continue;
  }
  return { text: out.trim(), stdinNull };
}

/** 该段是否只是「(前置赋值/包装器 +) 裸 exec + 仅 stdin=/dev/null 重定向」（exec 0</dev/null · exec </dev/null ·
 *  exec -- </dev/null · { exec 0</dev/null; } · X=1 exec 0</dev/null · A=1 B=2 exec … · X=1 time exec …）：
 *  exec 仅重定向 rc=0，并使当前 shell 的后续命令继承 stdin=/dev/null。
 *  先剥重定向再按词剥前置赋值与壳层包装器（time/command/env/builtin/nohup），剩「exec（可带 --/-c/-l/-a 名）」且无命令才算。
 *  子壳 ( exec … ) 不影响父 shell，不解包 ( )。 */
function execStdinNullText(raw, depth = 0) {
  if (depth > 8) return false;
  const t = raw.trim().replace(/[;\s]+$/, '').trim();
  if (!t) return false;
  const inner = outerWrapped(t, '{', '}');
  if (inner !== null) return execStdinNullText(inner, depth + 1);
  if (t.includes(';') || t.includes('\n')) return false; // 只认单条简单命令
  const rr = stripRedirects(t);
  if (!rr.stdinNull || rr.text === '') return false;
  let w = shWords(rr.text);
  for (let guard = 0; guard < 16; guard++) {
    while (w.length > 0 && ASSIGN_RE.test(w[0])) w.shift(); // 前置赋值 X=1 / A=1 B=2
    if (w.length === 0) return false;
    const head = w[0].replace(BIN_PREFIX_RE, '');
    if (head === 'exec') {
      const rest = stripWrapperOptions('exec', w.slice(1));
      return rest !== null && rest.length === 0;
    }
    if (!SHELL_WRAPPERS.has(head)) return false;
    const rest = stripWrapperOptions(head, w.slice(1));
    if (rest === null) return false;
    w = rest;
  }
  return false;
}

/** 一个 ;-段是否就是 exec 建立持久 stdin=/dev/null */
function isExecStdinNullGroup(group, depth = 0) {
  if (!Array.isArray(group) || group.length !== 1) return false;
  const el = group[0];
  if (el.logic !== 'start' || el.stages.length !== 1) return false;
  return execStdinNullText(el.stages[0], depth);
}

// 复合语句控制字（scanShell 用）：开/合/中；关键词只认命令位（串首 / 算符后 / then·do·else·elif·! 之后）
const KW_OPEN = Object.freeze({ if: 'if', for: 'loop', while: 'loop', until: 'loop', case: 'case' });
const KW_CLOSE = Object.freeze({ fi: 'if', done: 'loop', esac: 'case' });
const KW_MID = new Set(['then', 'elif', 'else', 'do']);

/** 扫 shell 串（输入应已去注释 / 去 shebang）：
 *  - cuts：引号 / 括号 / 花括号 / 复合语句之外的顶层算符位置 [{i, len, sep}]（; && || | & 换行）
 *  - kws：控制字事件 [{w, start, end, depth, kind}]（`depth` 为所在复合层：open 记开前层、close 记合后层）
 *  复合语句（if…fi / for|while|until…done / case…esac）内部的分隔符不算顶层 cuts（整条复合语句留作一段）。 */
function scanShell(s) {
  const cuts = []; const kws = [];
  let sq = false; let dq = false; let bt = false;
  let par = 0; let brc = 0; let cdepth = 0;
  let atCmd = true;
  let wordStart = -1;
  const flush = (end) => {
    if (wordStart < 0) return;
    const start = wordStart; wordStart = -1;
    if (par > 0 || brc > 0) return;
    if (!atCmd) return;
    const w = s.slice(start, end);
    if (w === '!') return; // 否定符：命令位保留
    if (Object.hasOwn(KW_OPEN, w)) {
      kws.push({ w, start, end, depth: cdepth, kind: 'open' });
      cdepth++;
      return;
    }
    if (Object.hasOwn(KW_CLOSE, w)) {
      if (cdepth > 0) cdepth--;
      kws.push({ w, start, end, depth: cdepth, kind: 'close' });
      atCmd = false;
      return;
    }
    if (KW_MID.has(w)) {
      kws.push({ w, start, end, depth: cdepth, kind: 'mid' });
      return; // then / do / else / elif 之后仍是命令位
    }
    atCmd = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (sq) { if (c === "'") sq = false; continue; }
    if (dq) { if (c === '\\' && i + 1 < s.length) { i++; continue; } if (c === '"') dq = false; continue; }
    if (bt) { if (c === '\\' && i + 1 < s.length) { i++; continue; } if (c === '`') bt = false; continue; }
    if (c === '\\' && i + 1 < s.length) { i++; continue; }
    // `[[ … ]]` 条件命令：整段（含其内 && / || / ( ) / 引号词）算一个不切分单元 → 跳到闭合 `]]` 之后
    if (c === '[' && s[i + 1] === '[' && atCmd && wordStart < 0 && par === 0 && brc === 0) {
      let j = i + 2; let sq2 = false; let dq2 = false; let found = -1;
      while (j < s.length) {
        const ch = s[j];
        if (sq2) { if (ch === "'") sq2 = false; j++; continue; }
        if (dq2) { if (ch === '\\' && j + 1 < s.length) { j += 2; continue; } if (ch === '"') dq2 = false; j++; continue; }
        if (ch === '\\' && j + 1 < s.length) { j += 2; continue; }
        if (ch === "'") { sq2 = true; j++; continue; }
        if (ch === '"') { dq2 = true; j++; continue; }
        if (ch === ']' && s[j + 1] === ']' && /\s/.test(s[j - 1] ?? ' ')) { found = j; break; }
        j++;
      }
      if (found > 0) { i = found + 1; atCmd = false; wordStart = -1; continue; }
    }
    if (wordStart >= 0 && /[\s;&|(){}<>]/.test(c)) flush(i);
    if (c === "'") { sq = true; if (wordStart < 0) atCmd = false; continue; }
    if (c === '"') { dq = true; if (wordStart < 0) atCmd = false; continue; }
    if (c === '`') { bt = true; if (wordStart < 0) atCmd = false; continue; }
    if (c === '$' && s[i + 1] === '(') { par++; atCmd = false; i++; continue; }
    if (c === '(') { par++; atCmd = false; continue; }
    if (c === ')') { if (par > 0) par--; continue; }
    if (c === '{' && s[i - 1] !== '$') { brc++; if (brc === 1) atCmd = true; continue; }
    if (c === '}') { if (brc > 0) brc--; continue; }
    if (par === 0 && brc === 0) {
      const two = s.slice(i, i + 2);
      if (two === '&&' || two === '||') { if (cdepth === 0) cuts.push({ i, len: 2, sep: two }); atCmd = true; i++; continue; }
      if (c === ';' || c === '\n' || c === '|') { if (cdepth === 0) cuts.push({ i, len: 1, sep: c }); atCmd = true; continue; }
      if (c === '&') {
        const prev = i > 0 ? s[i - 1] : '';
        const next = s[i + 1] ?? '';
        if (!(prev === '>' || prev === '<' || next === '>')) { // 2>&1 / &> 是重定向不是后台符
          if (cdepth === 0) cuts.push({ i, len: 1, sep: '&' });
          atCmd = true;
          continue;
        }
      }
    }
    if (/\s/.test(c)) continue;
    if (c === ';' || c === '&' || c === '|' || c === '<' || c === '>') continue;
    if (wordStart < 0) wordStart = i;
  }
  flush(s.length);
  return { cuts, kws };
}

/** 顶层切段：按 ; && || | & 换行 切；引号 / 反引号 / 括号 / 花括号 / $() / 复合语句（if…fi 等）内不切。返回 [{sep, text}]（sep=该段前的算符） */
function splitTopOps(s) {
  const { cuts } = scanShell(s);
  const res = []; let from = 0; let sep = 'start';
  for (const c of cuts) {
    res.push({ sep, text: s.slice(from, c.i) });
    sep = c.sep; from = c.i + c.len;
  }
  res.push({ sep, text: s.slice(from) });
  return res;
}

/** shell 分词：引号剥离、反斜杠转义；不做 $ 展开（带 $ 的词按非字面量处理）；
 *  $( … ) 命令替换整段算一个词（其内空白不切词，括号配对含引号/转义/嵌套） */
function shWords(s) {
  const out = []; let cur = ''; let has = false; let sq = false; let dq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (sq) { if (c === "'") sq = false; else cur += c; has = true; continue; }
    if (dq) {
      if (c === '"') { dq = false; continue; }
      if (c === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) { cur += s[++i]; has = true; continue; }
      cur += c; has = true; continue;
    }
    if (c === "'") { sq = true; has = true; continue; }
    if (c === '"') { dq = true; has = true; continue; }
    if (c === '\\' && i + 1 < s.length) { cur += s[++i]; has = true; continue; }
    if (c === '$' && s[i + 1] === '(') {
      const end = consumeCmdSubstEnd(s, i);
      if (end > 0) { cur += s.slice(i, end); has = true; i = end - 1; continue; }
    }
    if (/\s/.test(c)) { if (has) { out.push(cur); cur = ''; has = false; } continue; }
    cur += c; has = true;
  }
  if (has) out.push(cur);
  return out;
}

/** 整串是否被一对 open/close 包住（`(true)` / `{ true; }`）且中间无顶层提前闭合；是则返回内部串，否则 null */
function outerWrapped(s, open, close) {
  if (!s.startsWith(open) || !s.endsWith(close)) return null;
  let depth = 0; let sq = false; let dq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (sq) { if (c === "'") sq = false; continue; }
    if (dq) { if (c === '\\') { i++; continue; } if (c === '"') dq = false; continue; }
    if (c === "'") { sq = true; continue; }
    if (c === '"') { dq = true; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0 && i < s.length - 1) return null;
    }
  }
  return depth === 0 ? s.slice(open.length, s.length - close.length) : null;
}

/** test / [ 的简单常数式求值（0–3 参，两操作数皆字面量）：恒真返 true、恒假返 false；真判据（test -f file / [ -x bin ]）返 null（不判）。
 *  轮 8：3 参补段首 `!`（! -z x → 取反 2 参结果）与 `( x )` 分组；`[[ … ]]` 侧也走本函数（不认 -a/-o/括号复合）。 */
function testSimpleConstEval(args) {
  const lit = (w) => typeof w === 'string' && !/[$`*?\[\]{}()<>|&;\s]/.test(w);
  if (args.length === 0) return false; // `test` / `[ ]`：无操作数恒返 1
  if (args.length === 1) {
    const a = args[0];
    if (!lit(a)) return null;
    if (a === '') return false;
    if (a.startsWith('-')) return null; // 保守：`test -x` 之类不判
    return true;
  }
  if (args.length === 2) {
    const [op, a] = args;
    if (!lit(a)) return null;
    if (op === '-n') return a.length > 0;
    if (op === '-z') return a.length === 0;
    if (op === '!') {
      if (a === '') return true;
      if (a.startsWith('-')) return null;
      return false;
    }
    return null;
  }
  if (args.length === 3) {
    const [a, op, b] = args;
    if (a === '(' && b === ')') return testSimpleConstEval([op]); // `( x )`
    if (a === '!') {
      if (op === '!') return null; // `! ! x`：本机 bash 3.2 的 [ 3 参报语法错 rc=2，保守不判
      const r = testSimpleConstEval(args.slice(1)); return r === null ? null : !r;
    } // `! -z x`
    if (!lit(a) || !lit(b)) return null;
    if (op === '-a' || op === '-o') { // 轮 8：3 参字符串操作数 `[ a -a b ]` / `test a -o b`（POSIX 3 参二元 -a/-o，两侧各按 1 参判）
      const x = testSimpleConstEval([a]); const y = testSimpleConstEval([b]);
      if (op === '-a') return (x === false || y === false) ? false : (x === null || y === null ? null : true);
      return (x === true || y === true) ? true : (x === null || y === null ? null : false);
    }
    if (op === '=') return a === b;
    if (op === '!=') return a !== b;
    if (['-eq', '-ne', '-lt', '-le', '-gt', '-ge'].includes(op)) {
      if (!/^-?\d+$/.test(a) || !/^-?\d+$/.test(b)) return null;
      const x = Number(a); const y = Number(b);
      if (op === '-eq') return x === y;
      if (op === '-ne') return x !== y;
      if (op === '-lt') return x < y;
      if (op === '-le') return x <= y;
      if (op === '-gt') return x > y;
      return x >= y;
    }
  }
  return null;
}

/** 轮 8：test / [ 复合常数式（-a 与 / -o 或 / \( \) 分组 / 段首 ! 可叠加），三值逻辑 true / false / null（不可判或畸形）。
 *  优先级 ! > -a > -o（同 POSIX test / bash 实测：`[ 1 = 2 -a 1 = 1 -o 1 = 1 ]` rc=0、`[ 1 = 2 -o 1 = 1 -a 1 = 2 ]` rc=1）；
 *  false AND ? = false、true AND null = null；true OR ? = true、false OR null = null；任一结构残缺（-a/-o/! 缺操作数、
 *  括号不配对或落单、原子超 3 词）→ null 保守不判。原子复用 testSimpleConstEval。 */
function testCompoundEval(args) {
  let i = 0; let bad = false;
  const isStop = (t) => t === '-a' || t === '-o' || t === ')';
  const parsePrimary = () => {
    if (i >= args.length) { bad = true; return null; }
    const t = args[i];
    if (t === '!') { i++; const r = parsePrimary(); return r === null ? null : !r; }
    if (t === '(') {
      i++;
      const v = parseOr();
      if (args[i] !== ')') { bad = true; return null; }
      i++;
      return v;
    }
    const toks = [];
    while (i < args.length && !isStop(args[i]) && args[i] !== '(' && args[i] !== '!') {
      toks.push(args[i]); i++;
      if (toks.length > 3) { bad = true; return null; }
    }
    if (toks.length === 0) { bad = true; return null; }
    return testSimpleConstEval(toks);
  };
  const parseAnd = () => {
    let v = parsePrimary();
    while (i < args.length && args[i] === '-a') {
      i++;
      const r = parsePrimary();
      v = (v === false || r === false) ? false : (v === null || r === null ? null : true);
    }
    return v;
  };
  const parseOr = () => {
    let v = parseAnd();
    while (i < args.length && args[i] === '-o') {
      i++;
      const r = parseAnd();
      v = (v === true || r === true) ? true : (v === null || r === null ? null : false);
    }
    return v;
  };
  const v = parseOr();
  if (bad || i !== args.length) return null;
  return v;
}

/** test / [ 常数式求值入口：≤3 参走简单式（含 ! 前缀）；≥4 参走 -a/-o/括号复合式。 */
function testConstEval(args) {
  if (args.length <= 3) return testSimpleConstEval(args);
  return testCompoundEval(args);
}

/** 壳层选项统一剥：返回剥完选项后的剩余词；返回 null = 保守不判（如 command -v 查存在 / 未知选项） */
function stripWrapperOptions(head, rest) {
  let i = 0;
  if (head === 'command') {
    for (; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--') { i++; break; }
      if (a === '-p') continue;
      if (a === '-v' || a === '-V') return null; // 查存在：非恒真
      if (a.startsWith('-') && a !== '-') return null; // 未知选项：保守不判
      break;
    }
    return rest.slice(i);
  }
  if (head === 'exec') {
    for (; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--') { i++; break; }
      if (a === '-a') { if (i + 1 >= rest.length) return null; i++; continue; } // -a <名> 吃一参
      if (/^-[cl]+$/.test(a)) continue; // -c / -l
      if (a.startsWith('-') && a !== '-') return null;
      break;
    }
    return rest.slice(i);
  }
  if (head === 'time') {
    for (; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--') { i++; break; }
      if (a === '-p') continue;
      if (a.startsWith('-') && a !== '-') return null;
      break;
    }
    return rest.slice(i);
  }
  if (head === 'env') {
    for (; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--') { i++; break; }
      if (!a.startsWith('-') || a === '-') break;
      if (a === '-u' || a === '-C') { if (i + 1 >= rest.length) return null; i++; continue; } // 吃一参
      if (a === '-S') return null; // -S 把参数当命令串：保守不判
      // 其余 -x（如 -i）无参跳过
    }
    return rest.slice(i);
  }
  if (head === 'nohup' || head === 'builtin') {
    if (rest[0] === '--') i = 1;
    return rest.slice(i);
  }
  return rest.slice(i);
}

/** 前置赋值词是否恒真：纯赋值（无命令替换）恒真（rc 0）；带 `$( … )` / 反引号命令替换时逐个内层脚本判恒真
 *  （x=$(true) · x=$(cat </dev/null) 恒真；x=$(false) · x=$(grep -q x f) 不判）；$(( … )) 算术展开跳过（保持纯赋值口径）。 */
function assignWordConstTrue(word, depth = 0, ctx = {}) {
  if (depth > 12) return false;
  const eq = word.indexOf('=');
  if (eq < 0) return false;
  const val = word.slice(eq + 1);
  for (let i = 0; i < val.length; i++) {
    const c = val[i];
    if (c === '\\') { i++; continue; }
    if (c === '$' && val[i + 1] === '(') {
      if (val[i + 2] === '(') { // 算术展开 $(( … ))（bash 语法，非命令替换）
        let j = i + 3; let d = 2;
        while (j < val.length && d > 0) { if (val[j] === '(') d++; else if (val[j] === ')') d--; j++; }
        if (d === 0) { i = j - 1; continue; }
        return false;
      }
      const end = consumeCmdSubstEnd(val, i);
      if (end <= 0) return false;
      if (!constTrueScript(val.slice(i + 2, end - 1), depth + 1, ctx)) return false;
      i = end - 1; continue;
    }
    if (c === '`') {
      let j = i + 1; let inner = '';
      while (j < val.length && val[j] !== '`') {
        if (val[j] === '\\' && j + 1 < val.length) { inner += val[j + 1]; j += 2; continue; }
        inner += val[j]; j++;
      }
      if (j >= val.length) return false;
      if (!constTrueScript(inner, depth + 1, ctx)) return false;
      i = j; continue;
    }
  }
  return true;
}

/** 剥壳层（前置赋值 → env/command/exec/builtin/nohup/time 及选项 → eval / sh -c 解串 / ! 否定）：
 *  返回 {kind:'constTrue'}（纯赋值）/ {kind:'neg', words} / {kind:'script', text}（eval / sh -c 串）/
 *  {kind:'cmd', words} / {kind:'stop'}（保守不判）。 */
function reduceShellWords(inputWords, depth = 0, ctx = {}) {
  let w = [...inputWords];
  for (let guard = 0; guard < 16; guard++) {
    while (w.length > 0 && ASSIGN_RE.test(w[0])) { // 前置赋值 X=1 cmd（带命令替换则递归判内层）
      if (!assignWordConstTrue(w.shift(), depth + 1, ctx)) return { kind: 'stop' };
    }
    if (w.length === 0) return { kind: 'constTrue' }; // 纯赋值：rc 0
    if (w[0] === '!') return { kind: 'neg', words: w.slice(1) };
    const head = w[0].replace(BIN_PREFIX_RE, '');
    if (SHELL_WRAPPERS.has(head)) {
      const r = stripWrapperOptions(head, w.slice(1));
      if (r === null) return { kind: 'stop' };
      w = r; continue;
    }
    if (head === 'eval') {
      let rest = w.slice(1);
      while (rest.length > 0 && rest[0] === '--') rest.shift();
      if (rest.length === 0) return { kind: 'constTrue' }; // `eval` 空串：rc 0
      return { kind: 'script', text: rest.join(' ') };
    }
    if (SHELL_NAMES.has(head)) {
      // -c 类旗标（-c / -xc / -ec …）；其前可带 --norc / -x 等前置旗标；-c 后紧跟的 -- 跳过
      let ci = -1;
      for (let i = 1; i < w.length; i++) {
        if (w[i] === '--') break; // -- 之后是脚本文件，不是 -c
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(w[i])) { ci = i; break; }
      }
      if (ci < 0 || ci + 1 >= w.length) return { kind: 'stop' };
      let j = ci + 1;
      if (w[j] === '--') j++;
      if (j >= w.length) return { kind: 'stop' };
      return { kind: 'script', text: w[j] };
    }
    return { kind: 'cmd', words: w };
  }
  return { kind: 'stop' };
}

/** 零参 / 常量内建（无副作用恒返 0 的常见形态；边界见卡面已知限制） */
function constTrueBuiltin(prog, args) {
  if (prog === 'readonly') {
    return args.length === 0 || args.every((a) => a === '-p' || /^[A-Za-z_][A-Za-z0-9_]*(?:=[\s\S]*)?$/.test(a));
  }
  if (prog === 'wait') return args.length === 0;
  if (prog === 'umask') return args.length === 0 || (args.length === 1 && (/^[0-7]{1,4}$/.test(args[0]) || args[0] === '-S'));
  if (prog === 'hash') return args.length === 0 || (args.length === 1 && args[0] === '-r');
  if (prog === 'shopt') return args.length === 0;
  if (prog === 'trap') return args.length === 0;
  if (prog === 'set') {
    return args.length === 0
      || args.every((a) => a === '--')
      || args.every((a) => /^[-+][A-Za-z]*$/.test(a) && !/o/.test(a));
  }
  return false;
}

/** 整数算术常数式求值（bash (( … )) / let 用）：严格字符白名单内支持 十进制/八进制整数、括号、一元 + - !、
 *  * / %（整除截断，除零不判）、+ -、< <= > >=、== !=、&& ||（bash/C 优先级：一元 > * / % > + - > 比较 > 相等 > && > ||；左结合）。
 *  恒真→true（非 0）；恒假→false（0）；含未列字符/运算（$、字母、引号、分号、++ --、单 = 赋值、位运算 << >> & | ^ ~、
 *  逗号、非法八进制 08/09、除零、语法残缺）→ null 保守不判。 */
function arithConstEval(expr) {
  const s = String(expr ?? '').trim();
  if (s === '' || !/^[0-9\s()+\-*/%<>=!&|]+$/.test(s)) return null;
  if (s.includes('<<') || s.includes('>>') || s.includes('++') || s.includes('--')) return null; // 移位 / 自增自减未列：保守不判
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if ((c === '&' || c === '|') && s[k + 1] !== c) return null; // 单个 & / |（位运算）未列
    if (c === '&' || c === '|') { k++; continue; }
    if (c === '=') {
      if (s[k + 1] === '=') { k++; continue; } // ==（首字符）
      if (['=', '!', '<', '>'].includes(s[k - 1] ?? '')) continue; // 第二个 = / != / <= / >=
      return null; // 单 = 赋值未列
    }
  }
  let i = 0;
  const fail = () => { throw new Error('arith'); };
  const skipWs = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  function primary() {
    skipWs();
    if (s[i] === '(') { i++; const v = orExpr(); skipWs(); if (s[i] !== ')') fail(); i++; return v; }
    const m = /^[0-9]+/.exec(s.slice(i));
    if (!m) fail();
    i += m[0].length;
    const t = m[0];
    if (t.length > 1 && t[0] === '0') { // bash：前导 0 为八进制；含 8/9 是语法错（rc=1，不判恒真）
      if (!/^0[0-7]+$/.test(t)) fail();
      return parseInt(t, 8);
    }
    return parseInt(t, 10);
  }
  function unaryExpr() {
    skipWs();
    if (s[i] === '!') { i++; return unaryExpr() === 0 ? 1 : 0; }
    if (s[i] === '-') { i++; return -unaryExpr(); }
    if (s[i] === '+') { i++; return +unaryExpr(); }
    return primary();
  }
  function mulExpr() {
    let v = unaryExpr();
    for (;;) {
      skipWs();
      const c = s[i];
      if (c === '*') { i++; v *= unaryExpr(); continue; }
      if (c === '/' || c === '%') {
        i++; const d = unaryExpr();
        if (d === 0) fail();
        v = c === '/' ? Math.trunc(v / d) : (v % d);
        continue;
      }
      break;
    }
    return v;
  }
  function addExpr() {
    let v = mulExpr();
    for (;;) {
      skipWs();
      if (s[i] === '+') { i++; v += mulExpr(); continue; }
      if (s[i] === '-') { i++; v -= mulExpr(); continue; }
      break;
    }
    return v;
  }
  function relExpr() {
    let v = addExpr();
    for (;;) {
      skipWs();
      const two = s.slice(i, i + 2);
      if (two === '<=') { i += 2; v = v <= addExpr() ? 1 : 0; continue; }
      if (two === '>=') { i += 2; v = v >= addExpr() ? 1 : 0; continue; }
      if (s[i] === '<') { i++; v = v < addExpr() ? 1 : 0; continue; }
      if (s[i] === '>') { i++; v = v > addExpr() ? 1 : 0; continue; }
      break;
    }
    return v;
  }
  function eqExpr() {
    let v = relExpr();
    for (;;) {
      skipWs();
      const two = s.slice(i, i + 2);
      if (two === '==') { i += 2; v = v === relExpr() ? 1 : 0; continue; }
      if (two === '!=') { i += 2; v = v !== relExpr() ? 1 : 0; continue; }
      break;
    }
    return v;
  }
  function andExpr() {
    let v = eqExpr();
    for (;;) {
      skipWs();
      if (s.slice(i, i + 2) !== '&&') break;
      i += 2; const r = eqExpr();
      v = (v !== 0 && r !== 0) ? 1 : 0;
    }
    return v;
  }
  function orExpr() {
    let v = andExpr();
    for (;;) {
      skipWs();
      if (s.slice(i, i + 2) !== '||') break;
      i += 2; const r = andExpr();
      v = (v !== 0 || r !== 0) ? 1 : 0;
    }
    return v;
  }
  try {
    const v = orExpr();
    skipWs();
    if (i !== s.length) return null;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return v !== 0;
  } catch { return null; }
}

/** bash 条件命令 [[ … ]] 常数式：按 bash [[ ]] 语义——|| 最低、&& 高于 ||（左结合）、括号分组、`!` 取反
 *  （`! 判据` 不可判则整式不可判）；每个简单条件复用 test / [ 的常数求值（== 同 =；[[ -f x ]] / [[ -n "$X" ]] 等真判据返 null）；
 *  OR 支任一恒真 → true；否则含不可判 → null 保守不判；否则 false；括号不配对 / 畸形 → null。 */
function bashCondEval(args) {
  if (args.length === 0) return false; // [[ ]]：语法错，非恒真
  const splitAt = (list, ops) => { // 顶层（括号外）按 ops 切；depth 非 0 = 括号不配对
    const parts = [[]]; let depth = 0;
    for (const t of list) {
      if (t === '(') depth++;
      else if (t === ')' && depth > 0) depth--;
      if (depth === 0 && ops.includes(t)) { parts.push([]); continue; }
      parts[parts.length - 1].push(t);
    }
    return { parts, depth };
  };
  const stripParens = (list) => { // 整段被一对 ( ) 包住 → 去壳；否则 null
    if (list.length < 2 || list[0] !== '(' || list[list.length - 1] !== ')') return null;
    let d = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i] === '(') d++;
      else if (list[i] === ')') { d--; if (d === 0 && i < list.length - 1) return null; }
    }
    return d === 0 ? list.slice(1, -1) : null;
  };
  const evalAtom = (part) => {
    let toks = part; let neg = false;
    while (toks.length > 1 && toks[0] === '!') { neg = !neg; toks = toks.slice(1); }
    if (toks.length === 0) return null;
    const inner = stripParens(toks);
    const r = inner !== null ? evalExpr(inner) : testSimpleConstEval(toks.map((t) => (t === '==' ? '=' : t))); // [[ ]] 侧不认 -a/-o 复合（bash 语法错）
    if (r === null) return null;
    return neg ? !r : r;
  };
  const evalAnd = (list) => {
    const { parts: ands, depth } = splitAt(list, ['&&']);
    if (depth !== 0) return null;
    if (ands.some((p) => p.length === 0)) return null; // 畸形（&& 打头/收尾/连写）
    if (ands.length === 1) return evalAtom(ands[0]);
    let chainFalse = false; let unk = false;
    for (const p of ands) {
      const r = evalAtom(p);
      if (r === null) unk = true; else if (r === false) chainFalse = true;
    }
    if (chainFalse) return false;
    return unk ? null : true;
  };
  const evalExpr = (list) => {
    const { parts: ors, depth } = splitAt(list, ['||']);
    if (depth !== 0) return null;
    if (ors.some((p) => p.length === 0)) return null; // 畸形（|| 打头/收尾/连写）
    if (ors.length === 1) return evalAnd(ors[0]);
    let anyTrue = false; let anyUnknown = false;
    for (const seg of ors) {
      const r = evalAnd(seg);
      if (r === null) anyUnknown = true; else if (r === true) anyTrue = true;
    }
    if (anyTrue) return true;
    return anyUnknown ? null : false;
  };
  return evalExpr(args);
}

/** 简单命令恒真的终段判定（prog + args）；stdinNull=该条 stdin 是 /dev/null（`cat </dev/null` → EOF 返 0） */
function cmdConstTrue(prog, args, piped, stdinNull) {
  if (prog === 'true' || prog === ':' || prog === 'echo' || prog === 'printf') {
    // `${VAR:?msg}` / `${VAR?msg}` 参数展开错误：变量未设时 sh 直接非 0（条件守卫），不判恒真
    if (args.some((a) => /\$\{[^}]*:?\?/.test(a))) return false;
    return true;
  }
  if (prog === 'exit') return args.length === 0 || /^0+$/.test(args[0]);
  if (prog === 'cat') {
    // 先剥选项（本机 BSD cat 实测支持且无副作用的 -b -e -n -s -t -u -v，短选项可合并如 -ns；`--` 结束选项；
    // 未列选项词如 -A/-E/-T/-nsh 保守不判——BSD cat 本机不认 -A/-E/-T，sh rc=1，非恒真）。
    // 剩余操作数：无 / `-` 读 stdin → 须 piped 或 stdinNull；`/dev/null` 归一 → 恒真；其余路径 → 不判。
    let i = 0;
    for (; i < args.length; i++) {
      const a = args[i];
      if (a === '--') { i++; break; }
      if (a.length > 1 && a.startsWith('-')) {
        if (!/^-[benstuv]+$/.test(a)) return false;
        continue;
      }
      break;
    }
    const ops = args.slice(i);
    if (ops.length === 0) return Boolean(piped || stdinNull);
    return ops.every((a) => (a === '-' ? Boolean(piped || stdinNull) : isDevNullPath(a)));
  }
  if (prog === 'test') return testConstEval(args) === true;
  if (prog === '[') {
    if (args.length === 0 || args[args.length - 1] !== ']') return false;
    return testConstEval(args.slice(0, -1)) === true;
  }
  if (prog === '[[') {
    if (args.length === 0 || args[args.length - 1] !== ']]') return false;
    return bashCondEval(args.slice(0, -1)) === true;
  }
  if (prog === 'let') {
    if (args.length === 0) return false; // 裸 let：rc 1
    let last = null;
    for (const a of args) {
      const m = a.match(/^[A-Za-z_][A-Za-z0-9_]*=(.*)$/);
      const r = arithConstEval(m ? m[1] : a);
      if (r === null) return false;
      last = r;
    }
    return last === true;
  }
  return constTrueBuiltin(prog, args);
}

/** 串里是否有引号外、未被反斜杠转义的 `(` 或 `)`（轮 8：`[ ( 1 = 1 ) ]` / `test ( 1 = 1 )` 在 /bin/sh 是语法错 rc=2，
 *  只有 `\( \)` 转义括号才是 test/[ 的分组操作数 → 简单命令含未转义括号保守不判） */
function hasUnescapedParen(s) {
  let sq = false; let dq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (sq) { if (c === "'") sq = false; continue; }
    if (dq) { if (c === '\\' && i + 1 < s.length) { i++; continue; } if (c === '"') dq = false; continue; }
    if (c === '\\' && i + 1 < s.length) { i++; continue; }
    if (c === "'") { sq = true; continue; }
    if (c === '"') { dq = true; continue; }
    if (c === '(' || c === ')') return true;
  }
  return false;
}

/** 单条简单命令是否恒返 0；piped=该条在管道末段（下游 stdin 是管道，裸 cat 必得 EOF 返 0）；
 *  ctx={piped, stdinNull} 供壳层前缀剥离后回投 constTrueScript 时传递上下文（分组/子壳/$( )/脚本内部继承） */
function simpleConstTrue(raw, depth, piped, stdinNull = false) {
  let t = raw.trim();
  if (t === '') return false;
  // 重定向到 /dev/null、fd 复制（2>&1）与 stdin 来自 /dev/null（cat </dev/null）不改变 / 决定了退出码：剥掉再判
  const rr = stripRedirects(t);
  t = rr.text;
  stdinNull = Boolean(stdinNull || rr.stdinNull);
  if (t === '') return false;
  const sub = { piped, stdinNull };
  if (t.startsWith('((') && t.endsWith('))')) { // bash 算术命令 (( … ))：常数求值；内容未知保守不判
    const a = arithConstEval(t.slice(2, -2));
    return a === null ? false : a;
  }
  const grp = outerWrapped(t, '(', ')') ?? outerWrapped(t, '{', '}');
  if (grp !== null) return constTrueScript(grp, depth + 1, sub);
  if (t.startsWith('$(') && t.endsWith(')')) {
    const inner = outerWrapped(t.slice(1), '(', ')');
    if (inner !== null) return constTrueScript(inner, depth + 1, sub);
  }
  // 复合语句（if / for / while / until / case）整段判定；不是单条复合语句返 null
  const comp = compoundConstTrue(t, depth, sub);
  if (comp !== null) return comp;
  // `!` 否定：`! <恒真>` → 恒假（不判恒真）；`! <恒假>` → 恒真（拦）
  if (/^!(?:\s|$)/.test(t)) return constFalseScript(t.replace(/^!\s*/, ''), depth + 1);
  // 壳层前缀（time / command / exec / env / nohup / builtin / 前置赋值）剥掉后回投完整分派：
  // 余串可能是复合语句（time if … fi）、分组（time { true; }）、子壳（time ( true )）、eval / sh -c 等
  const sw = stripLeadingWrapperText(t);
  if (sw) {
    if (sw.kind === 'stop') return false;
    return constTrueScript(sw.rest, depth + 1, sub);
  }
  let w = shWords(t);
  if (w.length === 0) return false;
  const r = reduceShellWords(w, depth + 1, sub);
  if (r.kind === 'constTrue') return true;
  if (r.kind === 'stop') return false;
  if (r.kind === 'neg') return constFalseScript(r.words.join(' '), depth + 1);
  if (r.kind === 'script') return constTrueScript(r.text, depth + 1, sub);
  w = r.words;
  const prog0 = w[0].replace(BIN_PREFIX_RE, '');
  if ((prog0 === '[' || prog0 === 'test') && hasUnescapedParen(t)) return false; // 未转义括号：sh 语法错，保守不判
  return cmdConstTrue(prog0, w.slice(1), piped, stdinNull);
}

/** 单条简单命令是否恒返非 0（恒假）：只收保守形态（false / ! 恒真 / 常数假 test·[） */
function simpleConstFalse(raw, depth, piped) {
  let t = raw.trim();
  if (t === '') return false;
  t = stripRedirects(t).text;
  if (t === '') return false;
  if (t.startsWith('((') && t.endsWith('))')) return arithConstEval(t.slice(2, -2)) === false; // (( 0 )) / (( 0 == 1 )) 恒假
  const grp = outerWrapped(t, '(', ')') ?? outerWrapped(t, '{', '}');
  if (grp !== null) return constFalseScript(grp, depth + 1);
  if (t.startsWith('$(') && t.endsWith(')')) {
    const inner = outerWrapped(t.slice(1), '(', ')');
    if (inner !== null) return constFalseScript(inner, depth + 1);
  }
  if (/^!(?:\s|$)/.test(t)) return constTrueScript(t.replace(/^!\s*/, ''), depth + 1);
  if (/^(?:if|for|while|until|case)\b/.test(t)) return false; // 复合语句恒假不判
  const sw = stripLeadingWrapperText(t);
  if (sw) {
    if (sw.kind === 'stop') return false;
    return constFalseScript(sw.rest, depth + 1);
  }
  let w = shWords(t);
  if (w.length === 0) return false;
  const r = reduceShellWords(w, depth + 1);
  if (r.kind === 'stop' || r.kind === 'constTrue') return false;
  if (r.kind === 'neg') return constTrueScript(r.words.join(' '), depth + 1);
  if (r.kind === 'script') return constFalseScript(r.text, depth + 1);
  w = r.words;
  const prog = w[0].replace(BIN_PREFIX_RE, '');
  const args = w.slice(1);
  if (prog === 'false') return true;
  if (prog === 'test') return testConstEval(args) === false;
  if (prog === '[') {
    if (args.length === 0 || args[args.length - 1] !== ']') return false;
    return testConstEval(args.slice(0, -1)) === false;
  }
  if (prog === '[[') {
    if (args.length === 0 || args[args.length - 1] !== ']]') return false;
    return bashCondEval(args.slice(0, -1)) === false;
  }
  return false;
}

/** 顶层切段 + 分组（; && || | & 换行；| 并入上一段的 stages）；返回组数组，畸形返 null。
 *  算子后期望下一命令：`|` / `&&` / `||` 后期望下一命令——算子后直接换行（含空白/空行/注释行：stripComments 已剥注释留空行）
 *  不终止算子，把换行后的下一非空段按同一算子并入；`&` 后台符仍正常断段，`;`/换行仍按顺序段。 */
function groupTopOps(s) {
  const items = splitTopOps(s);
  const groups = [[]];
  let i = 0;
  // 算符后空段是换行/空行造成时，向后寻找紧接的非空命令段（只跨 sep==='\n' 的空段）
  const nextAfterOp = (idx) => {
    let j = idx + 1;
    while (j < items.length && items[j].sep === '\n' && items[j].text.trim() === '') j++;
    if (j >= items.length || items[j].sep !== '\n') return null;
    const t = items[j].text.trim();
    return t === '' ? null : { text: t, next: j };
  };
  for (; i < items.length; i++) {
    const it = items[i];
    let text = it.text.trim();
    const sep = it.sep;
    if (sep === ';' || sep === '\n' || sep === '&') {
      if (groups[groups.length - 1].length > 0) groups.push([]);
      if (text !== '') groups[groups.length - 1].push({ logic: 'start', stages: [text] });
      continue;
    }
    if (sep === '|') {
      if (text === '') {
        const nx = nextAfterOp(i);
        if (!nx) return null;
        text = nx.text; i = nx.next;
      }
      const g = groups[groups.length - 1];
      if (g.length === 0 || text === '') return null;
      g[g.length - 1].stages.push(text);
      continue;
    }
    if (text === '') {
      if (sep === '&&' || sep === '||') {
        const nx = nextAfterOp(i);
        if (nx) { text = nx.text; i = nx.next; }
        else continue; // 尾随/连写算符残段：维持旧口径忽略
      } else {
        continue; // 前导空段
      }
    }
    groups[groups.length - 1].push({ logic: sep === 'start' ? 'start' : sep, stages: [text] });
  }
  return groups.filter((g) => g.length > 0);
}

/** 复合语句判定：整串若是一条 if / for / while / until / case，返回 true/false；不是单条复合语句返回 null。
 *  case 为可选，本轮未收（保守返 false：不判恒真）。 */
function compoundConstTrue(raw, depth, ctx = {}) {
  if (depth > 12) return null;
  const s = raw.trim().replace(/[;\s]+$/, ''); // 尾随分号不影响
  const m = s.match(/^(if|for|while|until|case)\b/);
  if (!m) return null;
  const kind = m[1];
  const { kws } = scanShell(s);
  if (kws.length === 0 || kws[0].w !== kind || kws[0].depth !== 0 || kws[0].start !== 0) return null;
  const term = kind === 'if' ? 'fi' : 'done';
  if (kind === 'case') {
    const closeCase = kws.find((e) => e.kind === 'close' && e.w === 'esac' && e.depth === 0);
    if (!closeCase || s.slice(closeCase.end).replace(/[;\s]+$/, '') !== '') return null;
    return false; // case 未收：保守不判恒真
  }
  let close = null;
  for (let i = 1; i < kws.length; i++) {
    const e = kws[i];
    if (e.kind === 'close' && e.w === term && e.depth === 0) { close = e; break; }
  }
  if (!close) return null;
  if (s.slice(close.end).replace(/[;\s]+$/, '') !== '') return null; // 终止词后还有东西：不是单条复合语句
  if (kind === 'if') {
    const mids = kws.filter((e) => e.kind === 'mid' && e.depth === 1 && e.start > kws[0].end && e.start < close.start
      && (e.w === 'then' || e.w === 'elif' || e.w === 'else'));
    let condStart = kws[0].end;
    let phase = 'cond'; // cond | body | else
    let curCond = null;
    const clauses = [];
    let elseBody = null;
    for (const ev of mids) {
      if (ev.w === 'then') {
        if (phase !== 'cond') return false;
        curCond = s.slice(condStart, ev.start);
        phase = 'body';
        condStart = ev.end;
      } else if (ev.w === 'elif') {
        if (phase !== 'body') return false;
        clauses.push({ cond: curCond, body: s.slice(condStart, ev.start) });
        phase = 'cond';
        curCond = null;
        condStart = ev.end;
      } else if (ev.w === 'else') {
        if (phase !== 'body') return false;
        clauses.push({ cond: curCond, body: s.slice(condStart, ev.start) });
        phase = 'else';
        condStart = ev.end;
      }
    }
    if (phase === 'body') clauses.push({ cond: curCond, body: s.slice(condStart, close.start) });
    else if (phase === 'else') elseBody = s.slice(condStart, close.start);
    else return false;
    if (clauses.length === 0) return false;
    for (let i = 0; i < clauses.length; i++) {
      const c = clauses[i];
      if (constTrueScript(c.cond, depth + 1, ctx)) return constTrueScript(c.body, depth + 1, ctx); // 条件恒真：只看本支体
      if (constFalseScript(c.cond, depth + 1)) continue; // 条件恒假：跳到下一支
      // 条件未知：仅当所有可能走到的分支体都恒真（无 else 的不执行 = rc 0 亦算恒真）
      const rest = clauses.slice(i).map((x) => x.body);
      if (elseBody !== null) rest.push(elseBody);
      return rest.every((b) => constTrueScript(b, depth + 1, ctx));
    }
    // 所有条件恒假
    return elseBody === null ? true : constTrueScript(elseBody, depth + 1, ctx);
  }
  // for / while / until
  const dos = kws.filter((e) => e.kind === 'mid' && e.w === 'do' && e.depth === 1 && e.start > kws[0].end && e.start < close.start);
  if (dos.length < 1) return false;
  const doEv = dos[0];
  const header = s.slice(kws[0].end, doEv.start).replace(/;\s*$/, '').trim();
  const body = s.slice(doEv.end, close.start);
  if (kind === 'for') {
    if (/^\(\(/.test(header)) return false; // 算术 for：不判
    const hm = header.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s+in\b([\s\S]*))?$/);
    if (!hm) return false;
    if (hm[2] !== undefined && hm[2].trim() === '') return true; // 空列表：零次迭代，rc 0
    // 轮 12 · V11-05：体仅无条件 break（break / break 1，含前导 0）→ 首轮即退出循环，rc 0（for i in 1; do break; done 等）
    if (/^break(?:\s+0*1)?\s*;?\s*$/.test(body.trim())) return true;
    return constTrueScript(body, depth + 1, ctx);
  }
  if (kind === 'while') {
    if (constFalseScript(header, depth + 1)) return true; // 条件恒假 → 体不跑，rc 0
    // 条件恒真且体仅无条件 break（break / break 1，含前导 0）→ 首轮退出，rc 0
    if (header.trim() !== '' && constTrueScript(header, depth + 1, ctx) && /^break(?:\s+0*1)?\s*;?\s*$/.test(body.trim())) return true;
    return false;
  }
  // until：条件恒真 → 体不跑，rc 0；轮 12 · V11-05：条件恒假且体仅无条件 break → 首轮退出，rc 0
  if (header.trim() !== '' && constTrueScript(header, depth + 1, ctx)) return true;
  if (header.trim() !== '' && constFalseScript(header, depth + 1) && /^break(?:\s+0*1)?\s*;?\s*$/.test(body.trim())) return true;
  return false;
}

/** 轮 8：可能终止当前 shell 或改变错误退出行为的内建/保留字（出现在顺序列表前段 → 「末段恒真」规则不走，保守不判） */
const SHELL_GUARD_WORDS = new Set(['exit', 'exec', 'set', 'trap', 'eval', '.', 'source', 'return', 'kill']);

/** 轮 8：前段（非末段）是否「安全」——不含可能终止 shell / 改变 errexit·nounset 行为的命令。
 *  逐元素逐管道段看命令词（shWords；引号内字样与 $( … )/反引号命令替换整段算一词，不算命令位）：
 *  先剥前置赋值、`!` 与 env/command/time/nohup/builtin 包装（剥不动 / 未知选项 → 保守不安全）；exec 一律不安全
 *  （exec 0</dev/null 由调用侧 isExecStdinNullGroup 单列安全）；命中 SHELL_GUARD_WORDS → 不安全；
 *  复合语句（if/for/while/until/case）、分组 { }、子壳 ( ) → 保守不安全（嵌套复合如 while … do exit 1; done; true 不判）。 */
function precedingGroupSafe(group, depth = 0) {
  if (depth > 12) return false;
  for (const el of group) {
    for (const stage of el.stages) {
      let t = stage.trim();
      if (t === '') continue;
      if (execStdinNullText(t, depth)) continue; // `(前置赋值/包装器 +) exec 仅 stdin=/dev/null 重定向`：只改 fd 不替换 shell，安全
      t = stripRedirects(t).text.trim();
      if (t === '') continue; // 纯重定向段（> /dev/null）不影响 shell 存续
      if (/^\(\(/.test(t)) continue; // bash 算术命令 (( … ))：普通命令，不终止 shell
      if (/^(?:if|for|while|until|case)\b/.test(t)) return false; // 复合语句：保守不判（嵌套复合含 exit 等）
      if (t.startsWith('{') || t.startsWith('(')) {
        const inner = t.startsWith('{') ? outerWrapped(t, '{', '}') : outerWrapped(t, '(', ')');
        if (inner === null) return false; // 非整段包裹的 { } / ( )：保守不安全
        const igs = groupTopOps(inner);
        if (igs === null) return false;
        for (const ig of igs) if (!precedingGroupSafe(ig, depth + 1)) return false;
        continue;
      }
      let w = shWords(t);
      for (let guard = 0; guard < 16; guard++) {
        while (w.length > 0 && ASSIGN_RE.test(w[0])) w.shift();
        let neg = false;
        while (w.length > 0 && w[0] === '!') { neg = true; w.shift(); }
        if (w.length === 0) { if (neg) return false; break; } // 纯赋值安全；裸 `!` 语法错保守不安全
        const head = w[0].replace(BIN_PREFIX_RE, '');
        if (head === 'exec') return false; // exec 可替换当前 shell：保守不安全
        if (SHELL_WRAPPERS.has(head)) {
          const r = stripWrapperOptions(head, w.slice(1));
          if (r === null) return false;
          w = r; continue;
        }
        if (SHELL_GUARD_WORDS.has(head)) return false;
        break;
      }
    }
  }
  return true;
}

/** 脚本级恒真：空 / 纯空白 / 纯注释脚本恒返 0（`sh -c ''` / `eval ''` / `bash -c '#!/bin/sh'`）；
 *  每层入口先剥 shebang、heredoc/here-string 归一为 </dev/null、再去注释与反引号归一；空串判恒真；
 *  串首壳层前缀先剥再回投本函数；每个 ; / && / 换行 连接段都恒返 0 才算恒真；|| 分支任一支恒真即整段恒真。
 *  ctx={piped, stdinNull}：管道末段 / stdin 来自 /dev/null 的上下文（stdinNull 对整段脚本生效：重定向挂在分组、
 *  子壳或 `sh -c` 脚本上时其内部每条命令都继承；piped 只对最后一段生效）。
 *  顺序段里出现「(前置赋值/包装器 +) 裸 exec + 仅 stdin=/dev/null 重定向」（exec 0</dev/null · X=1 exec … 等）→
 *  该段恒真，其后各段继承 stdinNull；同段 `&&` 链中该元素（其前元素皆恒真）起同链后续元素同样继承。 */
function constTrueScript(input, depth = 0, ctx = {}) {
  if (depth > 12) return false;
  let s = String(input ?? '').replace(/\r\n?/g, '\n');
  s = normalizeBackticks(stripComments(normalizeHeredocs(stripLineContinuations(stripShebang(s))))).trim();
  if (s === '') return true; // 空 / 纯空白 / 纯注释：sh rc=0（checkEvaluable 已先拒顶层空 cmd）
  const sw = stripLeadingWrapperText(s);
  if (sw) {
    if (sw.kind === 'stop') return false;
    return constTrueScript(sw.rest, depth + 1, ctx);
  }
  const comp = compoundConstTrue(s, depth, ctx);
  if (comp !== null) return comp;
  const gs = groupTopOps(s);
  if (gs === null || gs.length === 0) return false;
  let execPersist = false;
  const results = [];
  for (let gi = 0; gi < gs.length; gi++) {
    const g = gs[gi];
    const isLast = gi === gs.length - 1;
    if (isExecStdinNullGroup(g, depth)) { execPersist = true; results.push(true); continue; }
    const stdinNull = Boolean(ctx.stdinNull) || execPersist;
    const gctx = isLast ? { piped: ctx.piped, stdinNull, execPersistOut: false } : { stdinNull, execPersistOut: false };
    const ok = orGroupsConst(g, depth, gctx);
    if (gctx.execPersistOut) execPersist = true;
    results.push(ok);
  }
  if (results.every(Boolean)) {
    // 旧规则（各 ; 段全恒真）仍须过前段安全护栏：前段含 exit/exec/set/trap/eval/./source/return/kill 或复合/分组/子壳 → 保守不判
    // （set -u; echo $UNSET; true · exit 0 1; true · exec false; true 等：sh 实测非 0，不判恒真）
  } else if (!(gs.length >= 2 && results[results.length - 1])) {
    return false; // 既非各段全恒真，也非末段恒真
  }
  if (gs.length >= 2) {
    // 轮 8：前段全部「安全」才判；否则保守不判（含全段恒真旧路径）。
    for (let gi = 0; gi < gs.length - 1; gi++) {
      if (isExecStdinNullGroup(gs[gi], depth)) continue;
      if (!precedingGroupSafe(gs[gi], depth)) return false;
    }
  }
  return true; // 各段全恒真；或轮 8 尾段恒真规则（顺序列表 rc 只由末段决定）且前段安全
}

/** 脚本级恒假：脚本 rc = 最后一段的 rc（前段不决定）；末段按 || 全假、&& 链含恒假项即恒假 */
function constFalseScript(input, depth = 0) {
  if (depth > 12) return false;
  let s = String(input ?? '').replace(/\r\n?/g, '\n');
  s = normalizeBackticks(stripComments(normalizeHeredocs(stripLineContinuations(stripShebang(s))))).trim();
  if (s === '') return false;
  const sw = stripLeadingWrapperText(s);
  if (sw) {
    if (sw.kind === 'stop') return false;
    return constFalseScript(sw.rest, depth + 1);
  }
  if (/^!(?:\s|$)/.test(s)) return constTrueScript(s.replace(/^!\s*/, ''), depth + 1);
  const gs = groupTopOps(s);
  if (gs === null || gs.length === 0) return false;
  return orGroupsFalse(gs[gs.length - 1], depth);
}

/** 一个 ;-段内：按 || 切成 OR 组，任一 OR 组恒真则整段恒真；每个 OR 组内 && 全恒真才恒真。
 *  ctx={piped, stdinNull}：piped 只传给最后一个 OR 组的最后一个元素（不泄漏到前段）；
 *  stdinNull 是该段所在 shell 的上下文（重定向挂在分组/子壳/脚本上），对该段每个元素生效。
 *  首 OR 组的 `&&` 链里出现 exec-stdin-null 元素（其前元素经 .every 皆恒真）→ 该元素起同链后续元素继承
 *  stdinNull，并经 ctx.execPersistOut 告知调用方令后续 ; 段继承（exec 0</dev/null && cat）。 */
function orGroupsConst(group, depth, ctx = {}) {
  const runs = [[]];
  for (const el of group) {
    if (el.logic === '||' && runs[runs.length - 1].length > 0) runs.push([]);
    runs[runs.length - 1].push(el);
  }
  return runs.some((run, ri) => {
    let runExecPersist = false;
    return run.every((el, ei) => {
      const tail = ri === runs.length - 1 && ei === run.length - 1;
      const stdinNull = Boolean(ctx.stdinNull) || Boolean(ctx.execPersistOut) || runExecPersist;
      if (ri === 0 && el.stages.length === 1 && execStdinNullText(el.stages[0], depth)) {
        runExecPersist = true; ctx.execPersistOut = true; return true;
      }
      return simpleConstTrue(el.stages[el.stages.length - 1], depth, Boolean(ctx.piped) && tail || el.stages.length > 1, stdinNull);
    });
  });
}

/** 一个 ;-段内恒假：|| 各支全恒假；任一 && 链含恒假项即该链恒假 */
function orGroupsFalse(group, depth) {
  const runs = [[]];
  for (const el of group) {
    if (el.logic === '||' && runs[runs.length - 1].length > 0) runs.push([]);
    runs[runs.length - 1].push(el);
  }
  return runs.every((run) => run.some((el) => simpleConstFalse(el.stages[el.stages.length - 1], depth, el.stages.length > 1)));
}

/** 恒真形态判定（伪判据）：整条 check 命令无论任务做没做都返回 0。
 *  形态：① 分号 / && / 换行 / 管道 串接的每一段都恒真（|| 分支里任一支恒真即短路返 0）；
 *  ② 壳层同义写法：eval / exec / command / env / nohup / time / sh|bash -c（含 -- 与选项形态）/
 *  子壳 ( ) / 分组 { } / 前置赋值 / $( ) 与反引号命令替换 / 空·空白·纯注释脚本（经壳层）/
 *  常数 test·[ ] / 重定向到 /dev/null / cat 以 /dev/null 为 stdin（或管道末段）/ shebang / # 注释；
 *  壳层前缀（time 等含选项形态）文本级先剥再回投完整分派：time { true; } · time ( true ) · time if … fi 均判；
 *  ③ 复合语句：if…then…[elif…][else…]fi（条件恒真判 then 体；条件恒假判 else 体、无 else 即 rc0；
 *  条件未知但各分支体皆恒真）/ for…in…do…done（空列表或体恒真）/ while 条件恒假 / until 条件恒真；
 *  ④ `!` 否定（`! 恒假` → 恒真）；⑤ 零参 / 常量内建（readonly 赋值 / wait / umask / hash / shopt / trap / set --）；
 *  ⑥ `${VAR:?…}` / `${VAR?…}` 参数展开错误属条件守卫，: / echo / printf / true 不判恒真；
 *  ⑦ 轮 5：重定向只在当前命令层剥（引号 / ( ) / { } / $( ) 内的留给内层脚本），目标可带引号且路径归一 /dev/null；
 *  stdinNull 上下文随分组 / 子壳 / $( ) / sh -c·eval 递归透传；`exec 0</dev/null` 建立持久 stdin=/dev/null（后续段继承）；
 *  `cat -` 与 `/dev/null` 参数同判（无 stdinNull / piped 时 cat - 不判）。
 *  ⑧ 轮 6：heredoc（<<EOF … EOF / <<-EOF / <<'EOF'）与 here-string（<<< word）归一为 </dev/null（每层脚本入口，
 *  引号/括号/注释感知）；`<>` 在 fd 空或全 0 且目标归一 /dev/null 时同输入重定向；exec 持久 stdin 先剥前置赋值与
 *  包装器（X=1 exec 0</dev/null · A=1 B=2 exec … · X=1 time exec …）；同段 && 链中 exec-stdin-null 元素起后续
 *  元素与后续 ; 段继承 stdinNull（exec 0</dev/null && cat）；前置赋值词内命令替换逐个递归判内层（x=$(cat </dev/null) ·
 *  x=`cat </dev/null` · x=$(true) 判；x=$(false) · x=$(grep -q x f) 不判）；bash 常数式 [[ 1 == 1 ]] ·
 *  [[ -n x ]] · (( 1 )) · let 1 判（[[ -f x ]] · 含 $ 展开的不判）。
 *  ⑨ 轮 7：`cat` 剥选项（-b -e -n -s -t -u -v 可合并；`--` 结束选项；未列选项保守不判）后再判操作数（cat -n </dev/null ·
 *  cat -n <<EOF\nEOF · cat -- /dev/null · cat -n /dev/null · cat -n - 均判；cat -A 等 BSD 不认选项不判）；
 *  here-string 词内 `$( … )` / 反引号整段算一词（cat <<< `echo hi` 判）；`(( … ))` / `let` 常数式支持比较与逻辑
 *  （== != < <= > >= && || !，整除截断，八进制；(( 1 == 1 )) · (( 1 && 1 )) · (( ! 0 )) · let '1 == 1' 判，
 *  (( 0 || 0 )) · (( 0 && 1 )) · (( 1/2 )) · (( 1 << 2 )) 不判）；`[[ … ]]` 支持 && / || / 段首 !（&& 高于 ||；顶层切段
 *  不切其内；恒假条件走 constFalseScript：while [[ 0 == 1 ]] / if (( 0 )) / ! (( 0 == 1 )) 判；[[ -f x ]] · [[ ! -f x ]] 不判）。
 *  ⑩ 轮 8：尾段恒真规则（constTrueScript：顺序列表分号/换行/& 的 rc 只由末段决定；前段全部安全且末段恒真 → 判恒真；
 *  前段安全 = precedingGroupSafe 不含 exit/exec/set/trap/eval/./source/return/kill 且非复合/分组/子壳，exec 0</dev/null 豁免；
 *  false; true · grep -q x f; true · false\ntrue · false & true · false; exit 0 · true; true · (false; true) · { false; true; } ·
 *  sh -c 'false; true' · eval '…; true' 判；set -e; false; true · exit 1; true · exec false; true · eval 'exit 1'; true ·
 *  trap 'exit 1' EXIT; true · . ./nonexistent.sh; true · return 1; true · kill …; true · while … do exit 1; done; true 不判）；
 *  `test`/`[` 复合常数式（testCompoundEval：-a / -o / `\( \)` / 段首 ! 可叠，! > -a > -o，三值逻辑；未转义括号语法错不判；
 *  真判据/含 $ 变量/残缺式不判）；`[[ … ]]` 侧仍走 testSimpleConstEval（不认 -a/-o）。
 *  ⑪ POSIX 反斜杠续行归一（stripLineContinuations：constTrueScript / constFalseScript 入口在 stripShebang 之后、
 *  normalizeHeredocs / stripComments 之前删 `\`+换行——引号外与双引号内删、单引号内保留、`\\`+换行 不是续行保持换行；
 *  串尾孤立 `\`（EOF 处，checkEvaluable 已 trim 掉尾换行）按续行丢弃；注释（词首 `#` 到行尾）内不删续行——本机 /bin/sh（bash 3.2）
 *  与 dash 实测注释行尾 `\` 不并入下一行：false; # c `\`+换行 true → rc=0 判、true; # c `\`+换行 false → rc=1 不判）：
 *  false; \`+换行+true · grep -q x f; \`+换行+true · true; \`+换行+true · \`+换行+true · test \`+换行+1 = 1 ·
 *  [ 1 = 1 -a \`+换行+2 = 2 ] · [ 1 = 1 ] \`+换行 · [ 1 = 1 ] && \`+换行+[ 2 = 2 ] · (( 1 == 1 )) \`+换行 ·
 *  [[ 1 == 1 ]] \`+换行 · cat </dev/null \`+换行 · grep -q x f; \`+换行+exit 0 判（sh -c 'false; \`+换行+true' 经内层递归同判）；
 *  set -e; \`+换行+false; true · exit 1; \`+换行+true · false; \`+换行+false · [ 'a\`+换行' = 'b\`+换行' ] 不判。
 *  ⑫ 续行归一 heredoc 感知——stripLineContinuations 识别代码区 `<<[-]word`（非 `<<<`、非引号/注释/算术内），
 *  命令所在行换行后按声明顺序消费各 heredoc 正文：正文不触碰外层 sq/dq（正文 `don't` 的单引号不再泄漏到后续脚本：
 *  cat <<EOF\ndon't\nEOF\nfalse; \`+换行+true 判）；quoted 定界词正文完全字面、`\`+换行不删（正文尾 `\` 不并掉定界词行：
 *  cat <<'EOF'\nfoo\`+换行+EOF\nexit 1 不判）；unquoted 定界词正文内 `\`+换行 删除（类双引号），续行并掉定界词行时同 sh 实测吞到串尾
 *  （cat <<EOF\nfoo\`+换行+EOF\nfalse; true 判）；normalizeHeredocs 在子壳 `( … )`、分组 `{ … }` 与反引号内递归归一、仅 `$( … )`
 *  与 `$(( … ))`/`(( … ))` 算术内保守不归一（避免子壳/反引号内 heredoc 正文引号泄漏）；`<<<` here-string 仍走 here-string 归一。
 *  ⑬ 续行拆开的 heredoc 运算符与定界词（<\`+换行+<EOF、<<-、引号/转义、EO\`+换行+F、
 *  拆开的 <<<）在 stripLineContinuations 内按删续行后的有效邻字识别并登记 pending；② 注释起始补 `)` 算符后与反引号命令替换命令位
 *  （stripLineContinuations / stripComments 用 bt 只认开反引号，normalizeHeredocs 递归内层；闭合反引号后的 # 仍为词内字符），注释内引号/续行不泄漏；
 *  ③ 反引号内 heredoc 定界词行尾紧跟闭合反引号（EOF\`` / EOF\`; true）时正文结束、闭合反引号留给外层扫描（quoted/unquoted 同口径）；
 *  ④ 管道/与或算符后换行（夹注释行/空行/空白/多行）在 groupTopOps 合并为同一逻辑链：false |\ntrue 判、false &&\ntrue 不判（E1 反向修）；
 *  ⑤ heredoc 定界词一律按字面归一（与 bash 3.2 一致：<<$X / <<${X} / 未引号 <<$(…) / 反引号 / 带引号 <<'$(…)' 均只做 quote removal，
 *  删除 dynamic 保守分支；normalizeHeredocs 与 stripLineContinuations 共用 readHeredocDelimWord）；⑥ while 条件恒真且体仅 break 判恒真（可选收口）。
 *  ⑭ 轮 12（V11-01 / V11-02 / V11-05）：① 反引号命令替换内注释终点——stripLineContinuations 与 stripComments 的注释分支在
 *  bt（处于反引号命令替换内）时遇未转义闭合反引号即止（`\`` 是转义不结束、`\\` 转义反斜杠；注释内引号不翻转状态），
 *  闭合反引号留给外层状态机翻转 bt；`#` 后紧跟闭合反引号（`` `# c` ``）保留空反引号对 → `$()`（空命令替换 rc=0）；
 *  stripComments 改在 normalizeBackticks 之前接线（constTrueScript/constFalseScript 入口同口径：stripShebang →
 *  stripLineContinuations → normalizeHeredocs → stripComments → normalizeBackticks）；x=`true # c` · x=`# todo` ·
 *  false || `# c` · x=`cat </dev/null # c` · `# c`; true 等原样 HIT，反向 `x=`true # c`\nfalse` 等保持 MISS；
 *  ② 注释起点 `)` 收紧——stripComments 以括号栈区分：子壳/分组 `( … )`、`(( … ))` 算术命令的闭括号才算符（其后 `#` 起注释），
 *  `$( … )` / `$(( … ))` 词内命令替换/算术展开闭括号后是词内字符（`x=$(true)# ; false` · `x=$((1))# ; exit 1` ·
 *  `echo hi$(true)# ; exit 1` 等不再误当注释起点 → MISS rc=0；`(true)# c` · `(( 1 ))# c` · `echo $(echo hi)# c`（echo 恒真）等保持）；
 *  ③ until/for 恒形——until 条件恒假且体仅 break/break 1（含前导 0）→ 判恒真；for 非空列表体仅 break/break 1 → 判恒真；
 *  until 空头（`until ;`）不再误判；while break 体接受 `break 01` 前导零（shell 实测 accept）。
 *  有限黑名单：不做语义判定；已知限制（与 templates/ledger.md 卡面同口径）：语义级伪装、未列内建与包装器、
 *  case 与算术 for、ANSI-C 引号不设机械闸，未知选项保守不判，靠签收人读 check（NEG-25 detail 写明）。 */
export function isConstantTrueCheck(cmd) {
  return constTrueScript(String(cmd ?? ''), 0);
}

/** 可复算判定（lint 第②查 与 exit-check 判据 2 同一把尺）：返回 {ok} 或 {ok:false, reason} */
export function checkEvaluable(entry) {
  const c = entry?.check;
  if (!isObj(c) || typeof c.cmd !== 'string' || c.cmd.trim() === '') return { ok: false, reason: '缺 check（命令为空）' };
  const cmd = c.cmd.trim();
  if (/^manual\s*:/i.test(cmd)) return { ok: false, reason: 'manual 条目（Q2 甲：不留人判逃生格）' };
  if (isConstantTrueCheck(cmd)) return { ok: false, reason: '恒真形态（伪判据：命令恒返 0，不能证明任务达成）' };
  if (!Number.isInteger(c.expect_rc) || c.expect_rc < 0 || c.expect_rc > 255) return { ok: false, reason: '缺预期 rc（expect_rc 须为 0–255 整数）' };
  if (entry.tri_state !== '可复算') return { ok: false, reason: `三态=${entry.tri_state ?? '缺'}（Q2 甲：只有可复算条目可进台账）` };
  return { ok: true };
}

// ---------- 台账层：lint 四查 ----------
/** 四查：① 有 check ② check 可复算 ③ 有边界 ④ 依赖无环（含依赖指向不存在 id）。
 *  返回 {problems:[{id, rule, message}], wishes:[id…], counts}；wishes = 「仍是愿望」条目（缺 check 或边界为空）。 */
export function lintLedger(ledger) {
  const problems = [];
  const add = (id, rule, message) => problems.push({ id, rule, message });
  const byId = new Map(ledger.entries.map((e) => [e.id, e]));
  for (const e of ledger.entries) {
    const c = e.check;
    const hasCheck = isObj(c) && typeof c.cmd === 'string' && c.cmd.trim() !== '';
    if (!hasCheck) add(e.id, 'has_check', '缺 check：条目没有可执行 check（仍是愿望）');
    if (isObj(c)) {
      if (c.cmd !== undefined && typeof c.cmd !== 'string') add(e.id, 'evaluable', 'check 不可复算：cmd 须为字符串');
      else if (hasCheck) {
        const ev = checkEvaluable(e);
        if (!ev.ok) add(e.id, 'evaluable', `check 不可复算：${ev.reason}`);
      }
    }
    if (!KINDS.includes(e.kind)) add(e.id, 'kind', `kind 缺或非法（须 done / metric，现 ${JSON.stringify(e.kind)}）`);
    const boundaryOk = Array.isArray(e.boundary) && e.boundary.length > 0 && e.boundary.every((b) => typeof b === 'string' && b.trim() !== '');
    if (!boundaryOk) add(e.id, 'boundary', '边界为空：仍是愿望（须写只许改哪些路径）');
    for (const d of e.deps) if (!byId.has(d)) add(e.id, 'dep_missing', `依赖指向不存在 id：${d}`);
  }
  // ④ 依赖无环：DFS 三色；回边即报环（同一环去重只报一次）
  const color = new Map(ledger.entries.map((e) => [e.id, 0]));
  const stack = [];
  const seenCycle = new Set();
  const visit = (id) => {
    color.set(id, 1);
    stack.push(id);
    for (const d of (byId.get(id)?.deps ?? [])) {
      if (!byId.has(d)) continue;
      if (color.get(d) === 0) visit(d);
      else if (color.get(d) === 1) {
        const at = stack.indexOf(d);
        const cyc = stack.slice(at >= 0 ? at : 0).concat(d);
        const key = [...new Set(cyc)].sort().join(',');
        if (!seenCycle.has(key)) {
          seenCycle.add(key);
          add(d, 'dep_cycle', `依赖成环：${cyc.join(' → ')}`);
        }
      }
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const e of ledger.entries) if (color.get(e.id) === 0) visit(e.id);
  const wishes = ledger.entries
    .filter((e) => problems.some((p) => p.id === e.id && (p.rule === 'has_check' || p.rule === 'boundary')))
    .map((e) => e.id);
  return { problems, wishes, counts: { entries: ledger.entries.length, problems: problems.length, wishes: wishes.length } };
}

// ---------- 台账层：hash / 签收件 / 外部锚（判据 1 求值位） ----------
/** 台账件内容 sha256；不可达 / 非普通文件 → Fatal(4) 拒绝（fail-closed） */
export function ledgerFileSha(p) {
  let st;
  try { st = statSync(p); } catch (e) { die(4, `拒绝（fail-closed）：台账件不可达 ${p}（${e.code ?? e.message}）`); }
  if (!st.isFile()) die(4, `拒绝（fail-closed）：台账件不是普通文件 ${p}`);
  return sha256(readFileSync(p, 'utf8'));
}

const pickSha = (obj, keys) => {
  for (const k of keys) {
    if (typeof obj?.[k] === 'string' && obj[k].trim() !== '') return obj[k].trim();
  }
  return null;
};

/** Q10 约定外部锚路径：<HOME>/.sofagent/anchors/goal-engineering/<rp>/<signed_sha>.json */
const RP_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function anchorConventionPath(rp, signedSha) {
  return join(homedir(), '.sofagent', 'anchors', 'goal-engineering', rp, `${signedSha}.json`);
}

/** 两路径是否等价：两侧各自 try realpathSync(p)（解析符号链接与 macOS 挂载别名，如 /tmp ↔ /private/tmp）；
 *  文件还不存在时退一步 join(realpathSync(dirname(p)), basename(p))；仍失败回落 resolve(p)。
 *  等价判定只看路径；符号链接锚仍由 readAnchor 的 lstat 拒（此函数不放行符号链接本身）。 */
function sameResolvedPath(a, b) {
  const canon = (p) => {
    try { return realpathSync(p); } catch { /* 文件不存在 / 不可达：退一步只解析父目录 */ }
    try { return join(realpathSync(dirname(p)), basename(p)); } catch { /* 父目录也不可达：回落 resolve */ }
    return resolve(p);
  };
  return canon(a) === canon(b);
}

/** 读 state-dir 的 ledger-signoff.json（缺件 / 坏 JSON / 非法 sha / 缺字段 / anchor_path 不合 Q10 约定 → Fatal(4) 拒绝）。
 *  字段兼容现役实样：signed_sha（或 ledger_sha256）· evidence_sha（或 evidence_sha256）· signed_by ·
 *  signed_at · anchor_path · ledger_path · evidence_path；rp 须为安全 token（用于约定路径）。 */
export function readSignoff(stateDir) {
  const p = join(stateDir, 'ledger-signoff.json');
  let st;
  try { st = statSync(p); } catch (e) {
    die(4, `拒绝（fail-closed）：签收件缺失或不可读 ${p}（${e.code ?? e.message}）——须有 ledger-signoff.json 才判达成`);
  }
  if (!st.isFile()) die(4, `拒绝（fail-closed）：签收件不是普通文件 ${p}`);
  let raw;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { die(4, `拒绝（fail-closed）：签收件坏 JSON ${p}（${e.message}）`); }
  if (!isObj(raw)) die(4, `拒绝（fail-closed）：签收件根值须为对象 ${p}`);
  const signed_sha = pickSha(raw, ['signed_sha', 'ledger_sha256']);
  const evidence_sha = pickSha(raw, ['evidence_sha', 'evidence_sha256']);
  if (!isSha256Hex(signed_sha)) die(4, `拒绝（fail-closed）：签收件 signed_sha 缺失或非法（须 64 位小写 hex；现 ${JSON.stringify(signed_sha)}）`);
  if (!isSha256Hex(evidence_sha)) die(4, `拒绝（fail-closed）：签收件 evidence_sha 缺失或非法（须 64 位小写 hex；现 ${JSON.stringify(evidence_sha)}）`);
  for (const k of ['signed_by', 'signed_at', 'anchor_path', 'ledger_path', 'evidence_path']) {
    if (typeof raw[k] !== 'string' || raw[k].trim() === '') die(4, `拒绝（fail-closed）：签收件缺字段 ${k}（${p}）`);
  }
  const rp = raw.rp;
  if (typeof rp !== 'string' || !RP_TOKEN_RE.test(rp)) {
    die(4, `拒绝（fail-closed）：签收件 rp 缺失或非法（须安全 token /^[A-Za-z0-9][A-Za-z0-9._-]*$/；现 ${JSON.stringify(rp)}）——Q10 外部锚约定路径以 rp 分段`);
  }
  const anchor_path = raw.anchor_path.trim();
  const expectedAnchor = anchorConventionPath(rp, signed_sha);
  if (!sameResolvedPath(anchor_path, expectedAnchor)) {
    die(4, `拒绝（fail-closed）：签收件 anchor_path 不合 Q10 约定路径——anchor_path=${anchor_path}；约定路径=${expectedAnchor}（<HOME>/.sofagent/anchors/goal-engineering/<rp>/<signed_sha>.json）`);
  }
  return {
    path: p,
    rp,
    signed_sha,
    evidence_sha,
    signed_by: raw.signed_by,
    signed_at: raw.signed_at,
    anchor_path,
    ledger_path: raw.ledger_path.trim(),
    evidence_path: raw.evidence_path.trim(),
  };
}

/** 读外部锚（仓外 JSON）；不可达 / 符号链接 / 非普通文件 / 坏 JSON / sha 非法 → Fatal(4) 拒绝（不放行） */
export function readAnchor(anchorPath) {
  let st;
  try { st = lstatSync(anchorPath); } catch (e) {
    die(4, `拒绝（fail-closed）：外部锚不可达 ${anchorPath}（${e.code ?? e.message}）——not-measured 按未达处理，不放行`);
  }
  if (st.isSymbolicLink()) die(4, `拒绝（fail-closed）：外部锚是符号链接 ${anchorPath}——须为常规文件（lstat 核）`);
  if (!st.isFile()) die(4, `拒绝（fail-closed）：外部锚不是常规文件 ${anchorPath}`);
  let raw;
  try { raw = JSON.parse(readFileSync(anchorPath, 'utf8')); } catch (e) { die(4, `拒绝（fail-closed）：外部锚坏 JSON ${anchorPath}（${e.message}）`); }
  if (!isObj(raw)) die(4, `拒绝（fail-closed）：外部锚根值须为对象 ${anchorPath}`);
  const signed_sha = pickSha(raw, ['signed_sha', 'ledger_sha256']);
  const evidence_sha = pickSha(raw, ['evidence_sha', 'evidence_sha256']);
  if (!isSha256Hex(signed_sha) || !isSha256Hex(evidence_sha)) die(4, `拒绝（fail-closed）：外部锚 sha 字段缺失或非法 ${anchorPath}`);
  return { path: anchorPath, signed_sha, evidence_sha };
}

/** 判据 1：三处 sha 一致（两件当前 sha = signoff = 外部锚）。拒绝类走 Fatal(4)；不一致落 mismatches（ledger_changed） */
export function verifySignoff(stateDir) {
  const signoff = readSignoff(stateDir);
  const anchor = readAnchor(signoff.anchor_path);
  const curLedger = ledgerFileSha(signoff.ledger_path);
  const curEvidence = ledgerFileSha(signoff.evidence_path);
  const mismatches = [];
  const push = (which, expected, actual) => mismatches.push({ which, expected, actual });
  if (curLedger !== signoff.signed_sha) push('ledger:current≠signoff', signoff.signed_sha, curLedger);
  if (curEvidence !== signoff.evidence_sha) push('evidence:current≠signoff', signoff.evidence_sha, curEvidence);
  if (anchor.signed_sha !== signoff.signed_sha) push('ledger:anchor≠signoff', signoff.signed_sha, anchor.signed_sha);
  if (anchor.evidence_sha !== signoff.evidence_sha) push('evidence:anchor≠signoff', signoff.evidence_sha, anchor.evidence_sha);
  if (curLedger !== anchor.signed_sha) push('ledger:current≠anchor', anchor.signed_sha, curLedger);
  if (curEvidence !== anchor.evidence_sha) push('evidence:current≠anchor', anchor.evidence_sha, curEvidence);
  return {
    ok: mismatches.length === 0,
    signoff,
    anchor,
    current: { ledger_sha256: curLedger, evidence_sha256: curEvidence },
    mismatches,
  };
}

// ---------- 台账层：held-out 切分记录（判据 3 的样本口径） ----------
/** 冻结对象 = 样本内容 sha：samples [{path, sha256}] 按 path 升序，逐行 `<path>\n<sha256>\n` 拼成整串再 sha256 */
export function heldoutAggregateSha(samples) {
  const lines = [...samples]
    .map((s) => ({ path: String(s.path), sha256: String(s.sha256) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((s) => `${s.path}\n${s.sha256}\n`)
    .join('');
  return sha256(lines);
}

const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** 形状校验切分记录（与卡面 templates/heldout-split.md §2/§3 同口径）；返回 {ok} 或 {ok:false, reason} */
export function validateHeldoutSplit(raw) {
  if (!isObj(raw)) return { ok: false, reason: '切分记录根值须为对象' };
  if (raw.schema !== undefined && raw.schema !== HELDOUT_SCHEMA) return { ok: false, reason: `schema 须为 ${HELDOUT_SCHEMA}` };
  if (typeof raw.split_id !== 'string' || raw.split_id.trim() === '') return { ok: false, reason: '缺 split_id' };
  if (!Array.isArray(raw.pool_optimize) || raw.pool_optimize.length === 0 || !raw.pool_optimize.every((x) => typeof x === 'string' && x.trim() !== '')) {
    return { ok: false, reason: 'pool_optimize 须为非空数组（优化池样本路径清单，元素为非空串）' };
  }
  if (raw.frozen_object !== HELDOUT_FROZEN_OBJECT) return { ok: false, reason: `frozen_object 须为 ${HELDOUT_FROZEN_OBJECT}（冻结对象=样本内容 sha）` };
  if (!isSha256Hex(raw.sha256)) return { ok: false, reason: 'sha256 须为 64 位小写 hex（冻结的样本内容 sha）' };
  if (typeof raw.frozen_at !== 'string' || !ISO_TZ_RE.test(raw.frozen_at)) {
    return { ok: false, reason: 'frozen_at 须为带时区的 ISO 时间（如 2026-12-20T00:00:00+08:00）' };
  }
  if (typeof raw.frozen_by !== 'string' || raw.frozen_by.trim() === '') return { ok: false, reason: 'frozen_by 须为非空串（冻结人具名一人）' };
  if (!Array.isArray(raw.samples) || raw.samples.length === 0) return { ok: false, reason: 'samples 须为非空数组 [{path, sha256}]' };
  const seenPaths = new Set();
  for (const s of raw.samples) {
    if (!isObj(s) || typeof s.path !== 'string' || s.path.trim() === '' || !isSha256Hex(s.sha256)) {
      return { ok: false, reason: 'samples 每项须为 {path: 非空相对路径, sha256: 64 位小写 hex}' };
    }
    const extraKeys = Object.keys(s).filter((k) => k !== 'path' && k !== 'sha256');
    if (extraKeys.length > 0) return { ok: false, reason: `samples 每项只许两键 path、sha256（多出：${extraKeys.join('、')}）` };
    if (seenPaths.has(s.path)) return { ok: false, reason: `samples 路径重复：${s.path}（空留出集、路径重复、sha 非 64 位小写 hex 一律不合法，记录不成立）` };
    seenPaths.add(s.path);
  }
  return { ok: true, split: raw };
}

/** 读 state-dir 的 heldout-split.json（不抛：返回 {present:false} / {present:true, ok, reason, split}） */
export function loadHeldoutSplit(stateDir) {
  const p = join(stateDir, 'heldout-split.json');
  if (!existsSync(p)) return { present: false, path: p };
  let raw;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { return { present: true, path: p, ok: false, reason: `坏 JSON（${e.message}）` }; }
  const v = validateHeldoutSplit(raw);
  return v.ok ? { present: true, path: p, ok: true, split: v.split } : { present: true, path: p, ok: false, reason: v.reason };
}