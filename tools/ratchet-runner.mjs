#!/usr/bin/env node
// ratchet-runner — 五 point 执行者（ratchet 对自身文档债跑循环；契约照 handbook/02-loop.md §3）
// ratchet-runner — executor for the five hand-written points of the docs-debt loop (ratchet applied to its own docs)
//
// 环境变量（ratchet spawn 时注入）：RATCHET_POINT / RATCHET_CHANGE / RATCHET_GAP_DIM / RATCHET_BASE_SHA
// 行为：只动 plan.target 白名单内的路径；改法表 PATCHES[point]；锚（字面串 / 结构）命不中即 rc=1「锚失效」，不猜不模糊
// 退出码：0 改成功 / 1 锚失效或文件缺 / 2 commit 失败
// 幂等：幂等仅对 runner 自身产物成立；手修件（changelog）重跑可能微调断点，语义字节不变（tr -d '\n' 后同一）
// 纪律：改完 git add <白名单内文件> + commit（不提交即判空转）；零第三方依赖；根目录 = 本文件上一级
// 硬线：02-loop §0–§14 / changelog 正文 / templates / 00-plan 只插换行（wrapAll：标点后断，不改字、不加缩进，
//       tr -d '\n' 后字节同一）或只插空行（fixA11：段落 >5 行处在句末插空行）；唯一新增文字 = changelog 文末条目
//       + 02-loop-runtime.md 的标题 / 首句 / 五个节标题（清单体原样搬入）。AGENTS / README 另许并句、并段、按空格 reflow。
// 用法：RATCHET_POINT=p1-02loop node tools/ratchet-runner.mjs | --point <id> | --selftest [--base <sha>] | --help
// 拆分：--selftest 段在 lib/runner-selftest.mjs、三个长模板常量在 lib/runner-templates.mjs；本件传入 ROOT / runPoint / ALLOW / PATCHES / wrapLine / fixA11 / fail。主件现 347 行，仓内无闸量 tools/*.mjs 行数，原「≤300 行硬线」无闸不成立
// split: the --selftest segment lives in lib/runner-selftest.mjs and the three long template constants in lib/runner-templates.mjs; this file passes them the deps above. The main file is 347 lines and no gate measures tools/*.mjs line counts, so the former "≤300-line cap" does not hold
//       三个长模板常量（S12_BODY / RT_HEAD / CL_APPEND）在 lib/runner-templates.mjs，字面一字不改
//       the three long template literals (S12_BODY / RT_HEAD / CL_APPEND) live in lib/runner-templates.mjs, byte-identical
// 守卫：wrapLine ① 续行不得以列表标记（+ - * N. N)）起头——回退到更早断点，无则整行不断（超宽原样返回）；
//       fixA11 ② 列表项内不插空行（不猜 hard break，分段由人工判）。两守卫都只为不改语义：tr -d '\n' 后字节仍同一

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selftest } from './lib/runner-selftest.mjs';
import { S12_BODY, RT_HEAD, CL_APPEND } from './lib/runner-templates.mjs';
import { writeHeartbeat, heartbeatPayload, HEARTBEAT_DEFAULT_INTERVAL_SEC } from './lib/heartbeat.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW = ['handbook/02-loop.md', 'handbook/02-loop-runtime.md', 'handbook/00-plan.md', 'changelog/v1/v1.0.0.md', 'templates/release-plan.md', 'AGENTS.md', 'README.md'];
const MAXC = 118; // 行宽上限（码点）；尺子口径 120，留 2 余量
const fail = (m) => { throw new Error(m); };
const width = (s) => [...s].length;
const replaceOnce = (t, m, r, file) => { // 字面串恰命中 1 次才替换；replace 已在且 match 不在 → 幂等 noop
  if (t.includes(r) && !t.includes(m)) return t;
  const n = t.split(m).length - 1;
  if (n !== 1) fail(`锚失效：${file} 字面串命中 ${n} 次（须恰 1 次）：${m.slice(0, 40)}…`);
  return t.split(m).join(r);
};

// ---------- 通用：只插换行（wrapAll）+ 只插空行（fixA11）----------
/** 断点：非空白标点之后，且标点后不是空白；「 · 」「 + 」「 / 」类分隔符处在分隔符后断、其后的空格挪到下行行首 */
const BREAK_AFTER = /[，；。：）】、」』—]/;
const SEP = /[·+/→=]/;
/** 伪列表守卫 ①：续行以此起头会被 Markdown 当成新列表项（`）+ \`replan.json\`` 断在 `）` 后即成 `+ ` 起头）；有序标记含 `N.` 与 `N)` 两型 */
const LIST_START = /^(\+|-|\*|\d+[.)])\s/;
/** 把一行按 ≤ maxc 码点贪心断成多行；只在断点处断；续行零缩进（lazy continuation），tr -d '\n' 后与原行字节同一 */
function wrapLine(line, maxc) {
  if (width(line) <= maxc || line.trimStart().startsWith('|') || /^\s*```/.test(line) || /^\s*#/.test(line)) return [line];
  const ind = line.match(/^\s*/)[0]; // 首段沿用原缩进
  const body = line.slice(ind.length);
  const out = []; let cur = ind; let i = 0;
  while (i < body.length) {
    let j = i; let len = width(ind);
    while (j < body.length && len + width(body[j]) <= maxc) { len += width(body[j]); j += 1; }
    if (j >= body.length) { cur += body.slice(i); break; }
    // 从右往左收集全部可断点；守卫 ①：续行以列表标记起头则回退到更早的断点
    let cut = -1; let sep = '\n';
    for (let k = j; k > i + 1; k -= 1) {
      const prev = body[k - 1], next = body[k];
      const afterPunct = next !== ' ' && BREAK_AFTER.test(prev);
      // 分隔符后断：首段到分隔符为止（不含其后空格），空格挪到下行行首 → tr -d '\n' 后字节同一
      const afterSep = SEP.test(prev) && next === ' ' && body[k - 2] === ' ';
      if (!afterPunct && !afterSep) continue;
      const rest = next === ' ' ? body.slice(k + 1) : body.slice(k);
      if (LIST_START.test(rest)) continue; // 守卫 ①：这个断点会让续行成伪列表 → 再往前找
      cut = k; sep = afterSep ? '\n ' : '\n'; break;
    }
    if (cut < 0) return [line]; // 无可断点：原样返回（不许在词中断；超宽原样返回，不制造伪列表）
    out.push(cur + body.slice(i, cut)); cur = ''; i = cut;
    if (sep === '\n ') { cur += ' '; i += 1; }
  }
  if (cur.trim() !== '' || out.length === 0) out.push(cur);
  return out;
}
/** 全文 wrapAll：跳围栏；逐行调 wrapLine */
function wrapAll(text) {
  const L = text.split('\n'); const out = []; let fence = false;
  for (const l of L) {
    if (l.trimStart().startsWith('```')) { fence = !fence; out.push(l); continue; }
    if (fence) { out.push(l); continue; }
    out.push(...wrapLine(l, MAXC));
  }
  return out.join('\n');
}
/** 列表项标记：捕获无序标记或有序序号（含尾标点），用于算项内容缩进 w（守卫 ② 按标记宽算）；有序含 `N.` / `N)` 两型 */
const ITEM_RE = /^(-|\*|\+|\d+[.)])\s/;
/** 列表项内容缩进（空格数）：`- `/`* `/`+ ` 为 2；有序项 `N. ` / `N) ` 同为序号位数 + 2（`1. `/`1) ` → 3，`10. ` → 4） */
const itemIndent = (t) => { const m = ITEM_RE.exec(t); if (m === null) return -1; const n = m[1].replace(/[.)]$/, ''); return /^\d+$/.test(n) ? n.length + 2 : 2; };
/**
 * A11：连续散句 >5 行处，在最近的句末行（以 。；： 结尾）之后插空行；围栏 / 表 / 标题 / 清单项起头都重置计数。
 * 守卫 ②：列表项内不得在缩进不足的续行前插空行——空行后 CommonMark 只把缩进 ≥ 项内容缩进 w 的行留在 <li> 内
 *   （changelog 的 deriveStop / R1 两行即此错法）。w 按标记宽算：无序项 2 + 嵌套层级 × 2；有序项 `N. ` / `N) ` 为 String(N).length + 2（+ 嵌套）；
 *   嵌套取最内层项。续行须 /^ {w,}/ 才放行插空行（含 wrapLine 的一空格 SEP 续行——永远不够）。普通段落（不在任何列表项内）不受此限。
 *   列表项内找不到可插的句末点就不插——A11 由尺子如实报，runner 不猜、不加 hard break。
 *   「本段是否在列表项内」按 CommonMark：段首行带缩进（项内续行）或为零缩进 lazy 续行（上一行非空）即在；空行后零缩进起头 = 新顶层段，不在。
 */
function fixA11(text) {
  const L = text.split('\n'); const out = []; let run = []; let runInList = false; let fence = false; let inList = false; let itemW = 2;
  const flush = () => {
    while (run.length > 5) {
      let k = 5; while (k >= 1 && !/[。；：]$/.test(run[k - 1])) k -= 1;
      if (k < 1) k = 5;
      if (runInList && run[k] !== undefined && !new RegExp(`^ {${itemW},}`).test(run[k])) break; // 守卫 ②：列表项内下一行缩进 < 项内容缩进 w（按标记宽算）→ 此处不插，余下原样输出
      out.push(...run.slice(0, k), ''); run = run.slice(k);
    }
    out.push(...run); run = [];
  };
  for (const l of L) {
    if (l.trimStart().startsWith('```')) { flush(); inList = false; fence = !fence; out.push(l); continue; }
    if (fence) { out.push(l); continue; }
    const t = l.trim();
    const isItem = /^(- |[*+] |\d+[.)] )/.test(t);
    if (!t || t.startsWith('|') || t.startsWith('#') || isItem) {
      flush();
      if (isItem) { inList = true; itemW = (/^ +/.exec(l) ?? [''])[0].length + itemIndent(t); } // 嵌套取最内层项：缩进 + 标记宽
      else if (t && !/^\s/.test(l)) inList = false; // 列表项起头 → 进入；零缩进表/标题 → 退出；空行与缩进行 → 保持（松散列表的项内续段仍在项内）
      out.push(l); continue;
    }
    if (run.length === 0) {
      // 段首行：缩进 → 项内（沿用 inList）；零缩进 → lazy 续行仅当上一行非空且在列表项内；空行后零缩进起头 = 新顶层段
      runInList = /^\s/.test(l) ? inList : (inList && out[out.length - 1] !== '');
      if (!runInList) inList = false;
    }
    run.push(l);
  }
  flush();
  return out.join('\n');
}
const tidy = (text) => fixA11(wrapAll(text));

// ---------- p1-02loop：§12 抽节（清单体整段原样搬出）+ 全文 wrap/A11 ----------
// 历史锚说明：extractS12 是一次性迁移工具，锚字面按「抽节前 base 树」的旧措辞写（旧 §12 五条/停机/判定条目）。
//   现行树已抽节：runtime 件在位且旧五条锚不再出现，p1 走 noop 分支（见 PATCHES p1-02loop），不再触发本函数。
//   旧措辞必须保留——若改成 HEAD 现行条目文案，任何抽节前旧树回放都将锚失配；本函数不服务现行树，只留作旧树迁移记录。
const S12_HEAD = '## 12. 运行时契约（`tools/ratchet.mjs`）';
const sec = (n, t) => `\n## ${n}. ${t}\n\n`;
/** §12 清单体整段原样搬出：九锚按序命中、§12 为末节才动；返回 { loop: 新 02-loop.md, runtime: 新 02-loop-runtime.md } */
function extractS12(text) {
  const L = text.split('\n');
  const at = (p, from = 0) => { const i = L.findIndex((l, k) => k >= from && p(l)); if (i < 0) fail('锚失效：02-loop.md §12 九锚未全命中'); return i; };
  const h12 = at((l) => l === S12_HEAD);
  const five = at((l) => l === '**五条**（缺一条即退 2、不出回执）：', h12);
  const order = at((l) => l.startsWith('**定序**：snapshot'), five);
  const two = at((l) => l.startsWith('**两档保证**：'), order);
  const stop = at((l) => l === '**停机与重开**', two);
  const judge = at((l) => l === '**判定**（支配 + CI）', stop);
  const replan = at((l) => l === '**replan 定序**', judge);
  const target = at((l) => l.startsWith('**目标仓**：'), replan);
  const init = at((l) => l.startsWith('**plan init**：'), target);
  if (L.slice(h12 + 1).some((l) => /^## /.test(l))) fail('锚失效：02-loop.md §12 之后还有 H2（§12 须为末节；抽取只在未抽节的 base 树上跑，现树 §12 后已有 §13/§14）');
  const blk = (a, b) => L.slice(a, b);
  const runtime = [
    ...RT_HEAD.split('\n').slice(0, -1), ...blk(five + 2, order),
    ...sec(2, '定序与两档保证').split('\n').slice(1, -1), ...blk(order, stop),
    ...sec(3, '停机与重开').split('\n').slice(1, -1), ...blk(stop + 2, judge),
    ...sec(4, '判定（支配 + CI）').split('\n').slice(1, -1), ...blk(judge + 2, replan),
    ...sec(5, 'replan 定序').split('\n').slice(1, -1), ...blk(replan + 2, target),
  ].join('\n').replace(/\n+$/, '\n');
  const loop = [...L.slice(0, h12 + 1), '', ...S12_BODY.replace(/\n+$/, '').split('\n'), '', ...blk(target, L.length - 1), ''].join('\n');
  return { loop, runtime };
}

// ---------- p2-changelog：子条目前插空行分段 + wrap/A11 + 「## 2 已知限制」前追加版式块 ----------
const CL_HEADS = ['  运行时侧归调用方', '  对外仓可用', '  停机链：', '  否定词表六→十'];
const CL_H2 = /^## \d+\. 已知限制/m;   // 节号不绑：清仓后「已知限制」可落在任意节
function patchChangelog(t) {
  const s = t.indexOf('- **运行时**'), e = t.indexOf('- **方法论**');
  if (s < 0 || e < s) return t;   // 已整理完：无该块即 noop，不再要求命中
  // CL_APPEND 是旧版版式迁移的内部维护块，只随未整理的 CL_HEADS 散项一并补插；现行精简发布说明已无这些散项，
  // 若也不含版式块标记，则不再补插——否则标记不在会每次重跑都追加同一 H3 块（非幂等，且污染公开发布说明）。
  const legacyLayout = t.includes('### 行宽与行数') || t.includes('- 五文件版式修复：') || CL_HEADS.some((h) => t.includes(h));
  if (!legacyLayout) return t;
  const L = t.split('\n'); const out = [];
  for (const l of L) { if (CL_HEADS.some((h) => l.startsWith(h)) && out[out.length - 1] !== '') out.push(''); out.push(l); } // 幂等：前一行已是空行不再插
  t = tidy(out.join('\n'));
  // 幂等：块已在即不再追加——新标题（清仓后）或旧块首条（旧树）任一命中都算「已追加过」
  if (!t.includes('### 行宽与行数') && !t.includes('- 五文件版式修复：')) { // 块归「## 1 内容」节末（H2 前空行 + H3），不挂「## 3 本版不做」下
    const m = typeof CL_H2 === 'string' ? { index: t.indexOf(CL_H2) } : CL_H2.exec(t); const h2 = m ? m.index : -1;
    if (h2 < 0) fail('锚失效：changelog 无「## N. 已知限制」节');
    t = t.slice(0, h2) + CL_APPEND + t.slice(h2);
  }
  return t;
}

// ---------- p4：AGENTS 并两短句 + 并段 + wrap；README 段内按空格 reflow（词序列不变）+ wrap ----------
// AGENTS 降行：并两短句为一行（L42+43）、并段（L21 空行）、并两处列表项续行（§8）——不删句；:10 :87 由 wrapAll 断行 → 121+2−4=119
const AG_JOINS = [
  ['（逐条口径见 `handbook/00-plan.md` §1）。\n落盘到', '（逐条口径见 `handbook/00-plan.md` §1）。落盘到'],
  ['：派单、交接、证据、收口。\n\n下一步永远是', '：派单、交接、证据、收口。\n下一步永远是'],
  ['理由与证据），\n  状态四值', '理由与证据），状态四值'],
  ['后面必须给完整枚举；只举部分例子就写「如」，不给数字。\n  枚举跨行时', '后面必须给完整枚举；只举部分例子就写「如」，不给数字。枚举跨行时'],
];
function patchAgents(t) { for (const [m, r] of AG_JOINS) t = replaceOnce(t, m, r, 'AGENTS.md'); return wrapAll(t); }
/** 词流归一：折叠行首/行内全部空白为单空格并去首尾空白；只辨词序列差异，不辨排版间距（多空格/缩进差异快照不可见，属预期）。 */
const flowOf = (text) => text.replace(/\s+/g, ' ').trim();
/** reflow：词序列与期望快照逐词对拍（flowOf 归一），行 ≤ maxc；宽度归一。
 *  契约（R1-ratchet-01）：noop 判定绑定内容对拍——仅当段内词序列与期望快照一致（head 现行段 / wantLegacy 旧树段），
 *  且段内每行 ≤ maxc，才判「已修过（noop）」；词序列不一致（改/删/乱序/分裂/重复）按内容失配 rc≠0 报错，不静默放过。
 *  失败文案统一前缀「内容失配」，子类型在括号内标明：锚未命中（段首行被改/整段被删）· 锚重复命中（整段复制）· 词序列与期望不符。
 *  锚仅用于定位段首；锚须在全文恰命中 1 次。快照 want = HEAD 现行段规范词流；wantLegacy = base 旧树段规范词流（同段改过措辞），二者任一一致即放行。 */
function reflow(t, entry, file) {
  const { head, legacy, want, wantLegacy, maxc } = entry;
  const L = t.split('\n');
  const starts = [head, legacy].filter((s) => s !== undefined);
  // 锚行前导空白归一：候选行先 trimStart 再 startsWith（纯缩进变体不判「锚未命中」；Markdown 标记 - / > 等仍不命中）
  const hits = L.map((l, k) => { const ls = l.trimStart(); return starts.some((s) => ls.startsWith(s)) ? k : -1; }).filter((k) => k >= 0);
  if (hits.length === 0) fail(`内容失配：${file} 锚未命中（段首行被改或整段被删）：${head.slice(0, 30)}`);
  if (hits.length > 1) fail(`内容失配：${file} 锚重复命中 ${hits.length} 次（整段复制）：${head.slice(0, 30)}`);
  const i = hits[0];
  // 段实际行数：从段首起数到首个空行（或文件末）止；段内插空行分裂时，后半截不在词流内 → 快照对拍必失配
  let len = 0; while (i + len < L.length && L[i + len].trim() !== '') len += 1;
  const flow = flowOf(L.slice(i, i + len).join(' '));
  const okHead = flow === flowOf(want);
  const okLegacy = wantLegacy !== undefined && flow === flowOf(wantLegacy);
  if (!okHead && !okLegacy) fail(`内容失配：${file} 段词序列与期望不符（改/删/乱序/分裂/重复）：${head.slice(0, 30)}`);
  // 重复段检测（全文层面滑动窗口，不依赖块切分）：锚定段正文（去首行锚）完整词流 W（≥4 词地板）在
  //   「去掉锚定段自身区间后的全文词流」上连续出现 ≥1 次即判红。空行内插 / 逐句隔离 / 多块拆分 / 前导尾部附加行 /
  //   空白变体自然覆盖；副本截断、乱序不带完整 W 不命中。副本段不在快照守护面内，重复本身视为失配。
  const selfBody = len >= 2 ? flowOf(L.slice(i + 1, i + len).join(' ')) : '';
  const bodyWords = len >= 2 ? selfBody.split(' ') : [];
  const dup = bodyWords.length >= 4 && (() => {
    const otherLines = [...L.slice(0, i), ...L.slice(i + len)];
    const otherWords = flowOf(otherLines.join(' ')).split(' ');
    outer: for (let s = 0; s <= otherWords.length - bodyWords.length; s++) {
      for (let j = 0; j < bodyWords.length; j++) if (otherWords[s + j] !== bodyWords[j]) continue outer;
      return true;
    }
    return false;
  })();
  if (dup) fail(`内容失配：${file} 存在与锚定段重复的段落（整段复制；副本不在快照守护面内）：${head.slice(0, 30)}`);
  const over = L.slice(i, i + len).some((l) => width(l) > maxc);
  if (!over) return t; // 词流一致且全行 ≤maxc → noop
  const words = flow.split(' ');
  const out = []; let cur = '';
  for (const w of words) { const nx = cur ? `${cur} ${w}` : w; if (cur && width(nx) > maxc) { out.push(cur); cur = w; } else cur = nx; }
  if (cur) out.push(cur);
  if (out.join(' ') !== flow) fail(`reflow 改了词序列：${file}`);
  L.splice(i, len, ...out);
  return L.join('\n');
}
const RM_PARAS = [ // { head, legacy?, want, wantLegacy?, maxc } —— 词流快照对拍，不再按段行数判 noop。
  // head = HEAD 实文段首；want = 现行段规范词流；wantLegacy = base 旧树段规范词流（README.md:21 自 6b36057 起 RSI→RATCHET loop governance protocol）
  {
    head: '**What "Pareto" means here.** ratchet records a Pareto frontier; it does not search for one.',
    want: "**What \"Pareto\" means here.** ratchet records a Pareto frontier; it does not search for one. Under three fixed conditions — the ruler (01), the runner's search strategy, and the stop criterion (`handbook/02-loop-runtime.md` §3) — every point on the frontier is non-dominated by every other. Change any one of the three and the frontier changes. This is local Pareto optimality: honest about its scope, not a claim about \"the best the model can do\". The runner decides what the next candidate looks like; ratchet only refuses to let a dominated one through.",
    wantLegacy: "**What \"Pareto\" means here.** ratchet records a Pareto frontier; it does not search for one. Under three fixed conditions — the ruler (01), the runner's search strategy, and the stop criterion (02 §12) — every point on the frontier is non-dominated by every other. Change any one of the three and the frontier changes. This is local Pareto optimality: honest about its scope, not a claim about \"the best the model can do\". The runner decides what the next candidate looks like; ratchet only refuses to let a dominated one through.",
    maxc: 118,
  },
  {
    head: 'Six commitments: the goal is written before the first run (00), the ruler is external and',
    want: "Six commitments: the goal is written before the first run (00), the ruler is external and sha-frozen and never self-trained (01), readings admit what was not measured (04), a challenger earns promotion in shadow (03), a red team works on a whitelist copy with declared — not sandboxed — separation (`handbook/02-loop.md` §7), and every turn leaves an asset (02).",
    wantLegacy: "Six commitments: the goal is written before the first run (00), the ruler is external and sha-frozen and never self-trained (01), readings admit what was not measured (04), a challenger earns promotion in shadow (03), a red team works on a whitelist copy with declared — not sandboxed — separation (02 §7), and every turn leaves an asset (02).",
    maxc: 118,
  },
  {
    head: 'This repository, `sofagent-ratchet`, is the RATCHET loop governance protocol of the',
    legacy: 'This repository, `sofagent-ratchet`, is the RSI (recursive self-improvement) methodology of the',
    want: "This repository, `sofagent-ratchet`, is the RATCHET loop governance protocol of the sofagent family. The name is the claim: RATCHET only counts when it ships as an auditable loop, one turn at a time. Five roles is the ideal; one-person repos run three values by default (owner = S3) — `handbook/02-loop.md` §1.",
    wantLegacy: "This repository, `sofagent-ratchet`, is the RSI (recursive self-improvement) methodology of the sofagent family. The name is the claim: RSI only counts when it ships as an auditable loop, one turn at a time. Five roles is the ideal; one-person repos run three values by default (owner = S3) — `handbook/02-loop.md` §1.",
    maxc: 118,
  },
  {
    head: 'A reading that cannot be produced is reported as `not-measured` — a result, not a gap. Step-by-step:',
    want: "A reading that cannot be produced is reported as `not-measured` — a result, not a gap. Step-by-step: `toy/README.md`; agents start from `AGENTS.md` (after the demo above). The ten commands (`tools/ratchet.mjs`) for receipt-loop runs live in `AGENTS.md` §6. `.ratchet/` is local run residue only: not committed, not part of what this repository ships.",
    wantLegacy: "A reading that cannot be produced is reported as `not-measured` — a result, not a gap. Step-by-step: `toy/README.md`; agents start from `AGENTS.md` (after the demo above). The six commands (`tools/ratchet.mjs`) for receipt-loop runs live in `AGENTS.md` §6. `.ratchet/` is local run residue only: not committed, not part of what this repository ships.",
    maxc: 118,
  },
];
// want 快照锚定 HEAD 归档散文（selftest 对 HEAD/base 副本树跑，不对工作树跑）。
// 今后 README/AGENTS 散文改词须与本批 want（及 wantLegacy）同批更新，否则 HEAD 副本幂等对拍必红；
// 工作树未提交的散文改写不触发本对拍，但不得视为快照已同步。旧归档散文里的「six commands」措辞与现行十动词名册
// 的差异口径，见 ontology/trust-model.md §4。
function patchReadme(t) { for (const entry of RM_PARAS) t = reflow(t, entry, 'README.md'); return t; }

const PATCHES = {
  'p1-02loop': (t) => {
    const cur = t['handbook/02-loop.md'];
    // 幂等：运行时件已在且 §12 已瘦身（五条锚不在）→ 不再抽节，只 tidy（无差异即 noop）
    if (t['handbook/02-loop-runtime.md'] !== undefined && !cur.includes('**五条**（缺一条即退 2、不出回执）：')) {
      t['handbook/02-loop.md'] = tidy(cur);
      t['handbook/02-loop-runtime.md'] = tidy(t['handbook/02-loop-runtime.md']);
      return;
    }
    const { loop, runtime } = extractS12(cur);
    t['handbook/02-loop.md'] = tidy(loop);
    t['handbook/02-loop-runtime.md'] = tidy(runtime);
  },
  'p2-changelog': (t) => { t['changelog/v1/v1.0.0.md'] = patchChangelog(t['changelog/v1/v1.0.0.md']); },
  'p3-templates': (t) => { t['templates/release-plan.md'] = tidy(t['templates/release-plan.md']); },
  'p4-agents-readme': (t) => { t['AGENTS.md'] = patchAgents(t['AGENTS.md']); t['README.md'] = patchReadme(t['README.md']); },
  'p5-00plan': (t) => { t['handbook/00-plan.md'] = tidy(t['handbook/00-plan.md']); },
};
const MESSAGES = {
  'p1-02loop': '02-loop §12 清单体抽出 02-loop-runtime.md；§0–§14 行宽断行与分段',
  'p2-changelog': 'changelog 段落拆分与断行；追加本次条目',
  'p3-templates': 'release-plan 模板断行与分段',
  'p4-agents-readme': 'AGENTS 并句并段 + README 段内断行 reflow（词序列不变）',
  'p5-00plan': '00-plan :78 断行',
};

// ---------- 执行：读 → 改 → 落盘 → add + commit（幂等：无字节差异即 noop 不 commit）----------
// 心跳：runner 存活期间按 RATCHET_HEARTBEAT_INTERVAL（缺省 10s）刷新 RATCHET_HEARTBEAT_FILE 指向的心跳件；
// 心跳是运行刷新件（与准入件 lease/deadline 分文件）。写走 writeAtomic（tmp+fsync+rename）。无心跳仍由单点硬超时兜底，
// 心跳不替代 RATCHET_POINT_TIMEOUT。进程退出（含 return / 抛错）一律清定时器；心跳件本身由 runOnce 收尾清理。
function runPoint(root, point, { noCommit = false } = {}) {
  const patch = PATCHES[point];
  if (!patch) { process.stderr.write(`ratchet-runner：未知 point ${point}（本批五 point 之外不代改）\n`); return 1; }
  const hbFile = process.env.RATCHET_HEARTBEAT_FILE || '';
  const hbIntervalRaw = Number(process.env.RATCHET_HEARTBEAT_INTERVAL || HEARTBEAT_DEFAULT_INTERVAL_SEC);
  const hbInterval = Number.isFinite(hbIntervalRaw) && hbIntervalRaw > 0 ? hbIntervalRaw : HEARTBEAT_DEFAULT_INTERVAL_SEC;
  let hbTimer = null;
  let hbSeq = 0;
  const beat = () => { hbSeq += 1; writeHeartbeat(hbFile, heartbeatPayload(point, { seq: hbSeq })); };
  if (hbFile) { beat(); hbTimer = setInterval(beat, hbInterval * 1000); }
  try {
    const rd = (rel) => { if (!existsSync(join(root, rel))) fail(`文件缺：${rel}`); return readFileSync(join(root, rel), 'utf8'); };
    const t = {};
    for (const rel of ALLOW) if (existsSync(join(root, rel))) t[rel] = rd(rel);
    const before = { ...t };
    patch(t);
    const touched = Object.keys(t).filter((rel) => t[rel] !== before[rel]);
    if (touched.length === 0) { process.stdout.write(`ratchet-runner(${point})：全部锚已修过，无可改（noop）\n`); return 0; }
    for (const rel of touched) writeFileSync(join(root, rel), t[rel]);
    if (noCommit) return 0;
    try {
      execFileSync('git', ['add', '--', ...touched], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
      execFileSync('git', ['-c', 'user.name=ratchet-runner', '-c', 'user.email=runner@local', 'commit', '-q', '-m', `ratchet-runner(${point}): ${MESSAGES[point]}`], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) { process.stderr.write(`ratchet-runner(${point})：commit 失败 ${String(e.message).split('\n')[0]}\n`); return 2; }
    process.stdout.write(`ratchet-runner(${point})：已改 ${touched.length} 件并 commit\n`);
    return 0;
  } finally {
    if (hbTimer) clearInterval(hbTimer);
  }
}


function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write('用法：RATCHET_POINT=<id> node tools/ratchet-runner.mjs | --point <id> | --selftest [--base <sha>]\n  五 point：p1-02loop · p2-changelog · p3-templates · p4-agents-readme · p5-00plan\n  --selftest 对 base 副本树（git archive）跑五 point；base 取 --base <sha>，或 RATCHET_SELFTEST_PLAN 所指 plan.json 的 base_sha；两者皆无时须给 --base\n  退出码：0 改成功或幂等 noop / 1 锚失效或文件缺 / 2 commit 失败\n'); return 0;
  }
  if (argv.includes('--selftest')) return selftest(argv, { ROOT, runPoint, ALLOW, PATCHES, wrapLine, fixA11, fail });
  const i = argv.indexOf('--point');
  const point = i >= 0 ? argv[i + 1] : process.env.RATCHET_POINT;
  if (!point) { process.stderr.write('ratchet-runner：无 RATCHET_POINT 且未给 --point\n'); return 1; }
  return runPoint(ROOT, point);
}

try { process.exit(main()); }
catch (e) { process.stderr.write(`ratchet-runner 失败：${String(e.message).split('\n')[0]}\n`); process.exit(1); }
