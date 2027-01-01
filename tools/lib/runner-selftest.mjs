// runner-selftest — ratchet-runner 的 --selftest 段（从 tools/ratchet-runner.mjs 拆出，独立维护自测断言与守卫对拍）
// runner-selftest — the --selftest segment of ratchet-runner (split out to hold selftest assertions and guard checks)
//
// 用途 / Purpose
//   对 base 副本树（默认解压随仓夹具 tar.gz；--base <sha> 为本地调试可换 git archive）跑五 point；断解包成功、
//   ruler docs_fail 单调不升、syntax_ok=1、终值 0/0/0/1、幂等；另核 wrapLine / fixA11 两守卫与 HEAD 副本幂等。
//   Runs the five points against a base-tree copy (bundled fixture tar.gz by default; --base <sha> debug-only git archive)
//   and asserts: unpack succeeds, docs_fail never rises, syntax_ok=1, final reading 0/0/0/1, idempotence, both guards, HEAD-copy idempotence.
//
// 与 runner 的接口 / Interface with the runner
//   export function selftest(argv, { ROOT, runPoint, ALLOW, PATCHES, wrapLine, fixA11, fail })
//     ROOT      仓根（git archive / rev-parse 的 cwd） / repo root (cwd for git archive / rev-parse)
//     runPoint  runner 的执行函数 (root, point, { noCommit })，selftest 对副本树逐 point 调用 / the runner's executor
//     ALLOW     runner 的白名单路径表 / runner's allow-list of paths
//     PATCHES   runner 的改法表（键序 = point 序）/ runner's patch table (key order = point order)
//     wrapLine / fixA11  runner 的两个文本原语（守卫 ① ② 用例直接调）/ the two text primitives
//     fail       runner 的抛错助手 / the runner's throw helper
//   返回 rc：0 全过 / 1 任一 FAIL。本件只被 runner import，不单独执行。
//   Returns 0 on pass, 1 on any FAIL. Import-only; never run standalone.
//
// 旧法对当前树（已修完）跑 → 基线 docs_fail=0，断言「>0」必红；改为对旧文档树快照跑，文档面是未修的原树。
//   tools/ 用当前仓的（含本 runner 与 ruler——base 树里还没有它们）；默认解压随仓夹具
//   tools/lib/fixtures/selftest-base.tar.gz，不依赖本仓 git 历史；--base <sha> 或 RATCHET_SELFTEST_PLAN 仅留作本地调试可选参数。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function selftest(argv, { ROOT, runPoint, ALLOW, PATCHES, wrapLine, fixA11, fail }) {
  const STATE_PLAN = process.env.RATCHET_SELFTEST_PLAN; // 可选调试：一份 plan.json 的路径，取其 base_sha 作「文档面有债」的起点；不给则解压随仓夹具 selftest-base.tar.gz / optional debug base source
  const tmp = mkdtempSync(join(tmpdir(), 'ratchet-runner-st-')); const fails = [];
  const check = (n, ok) => { if (!ok) fails.push(n); process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${n}\n`); };
  const ruler = () => JSON.parse(execFileSync(process.execPath, [join(tmp, 'tools/ratchet-ruler.mjs')], { cwd: tmp, encoding: 'utf8' }));
  try {
    const bi = argv.indexOf('--base');
    let base = bi >= 0 ? argv[bi + 1] : undefined;
    let baseLabel = base;
    let fromFixture = false;
    if (!base) {
      if (STATE_PLAN && existsSync(STATE_PLAN)) {
        base = JSON.parse(readFileSync(STATE_PLAN, 'utf8')).base_sha;
        if (!base) fail('selftest：plan.json 无 base_sha——本地调试请显式 --base <sha>');
      } else {
        // 未传 --base：默认解压随仓夹具（旧文档树快照，docs_fail>0）到 tmp；不读本仓 git 历史
        const fixture = join(ROOT, 'tools/lib/fixtures/selftest-base.tar.gz');
        if (!existsSync(fixture)) fail('selftest：随仓夹具缺失 tools/lib/fixtures/selftest-base.tar.gz（本地调试可用 --base <旧提交 sha>）');
        execFileSync('tar', ['-xzf', fixture, '-C', tmp], { stdio: ['ignore', 'ignore', 'pipe'] });
        baseLabel = 'fixture:selftest-base.tar.gz';
        fromFixture = true;
      }
    }
    // 文档面取 base 树（默认随仓夹具解包；调试路径走 git archive）；tools/ 取当前仓（含本 runner / ruler）
    if (!fromFixture) {
      const tar = join(tmp, 'base.tar');
      execFileSync('git', ['archive', '--format=tar', '--output', tar, base, 'handbook', 'changelog', 'templates', 'AGENTS.md', 'README.md'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
      execFileSync('tar', ['-xf', tar, '-C', tmp], { stdio: ['ignore', 'ignore', 'pipe'] });
      rmSync(tar, { force: true });
    }
    cpSync(join(ROOT, 'tools'), join(tmp, 'tools'), { recursive: true });
    check(`base ${baseLabel} 解包成功，副本树无规范校验工具（维护侧工具不可用）`, !existsSync(join(tmp, '..', 'STANDARD', 'check-docs.mjs')));
    // 守卫 ① 产物核（跑前快照）：五 point 跑**之前**先记下 base 副本树里已有的 `^+ ` 行——按「行内容」计次（不看行号），
    //   跑完只报**新增**的那些。旧法量「base 副本树里绝对存在 `^+ ` 行」，量错了对象：base 历史提交自带的存量伪列表行
    //   （如早期已修复的 `+ \`replan.json\` 最新副本。`）会恒红，而它与 runner 产物无关。计次而非集合：
    //   跑前 1 条、跑后 2 条同内容也是新增（集合差会漏判这种复制型伪列表）。
    //   扫描范围 = runner 白名单 ALLOW 全件（旧法只扫 02-loop-runtime.md + changelog 两件，point 在其余件里新造伪列表会漏判）。
    //   **不跳代码块**：wrapAll / fixA11 本身就跳围栏内容（围栏内行永不被断行），故围栏内不可能由 runner 产出伪列表；
    //   且 base 与 HEAD 的 ALLOW 全件里围栏内 `^+ ` 行实测为 0 条，跳围栏只会平白开一个逃逸口。内容相同即视为存量，
    //   所以 point 把围栏块原样搬动（extractS12 抽节）也不会误红。
    const PLUS_FILES = ALLOW;
    const plusCount = () => PLUS_FILES.map((f) => { const p = join(tmp, f); const m = new Map(); if (existsSync(p)) for (const l of readFileSync(p, 'utf8').split('\n')) if (/^\+ /.test(l)) m.set(l, (m.get(l) ?? 0) + 1); return m; });
    const plusBefore = plusCount();
    let prev = ruler().docs_fail;
    check(`基线 syntax_ok=1 且 docs_fail>0（${prev}）`, ruler().syntax_ok === 1 && prev > 0);
    // base 块同样逐 point 独立 try/catch：任一 point 抛异常不得吞掉其后全部 check（幂等 / 终值 / 守卫 ①② / HEAD 块）；
    //   抛异常的 point 记 rc=-1，并把 point 名 + 异常 message 并入该 point 那条 check 的读数，让它必红。无异常时读数与旧法逐字相同。
    for (const pt of Object.keys(PATCHES)) {
      let rc, err = '';
      try { rc = runPoint(tmp, pt, { noCommit: true }); }
      catch (e) { rc = -1; err = `（${pt} 抛异常：${e.message}）`; }
      const now = ruler();
      check(`${pt} rc=0 · docs_fail ${prev}→${now.docs_fail} 不升 · syntax_ok=${now.syntax_ok}${err}`, rc === 0 && now.docs_fail <= prev && now.syntax_ok === 1);
      prev = now.docs_fail;
    }
    // 幂等行不用 Array.every（它遇首个 false 即短路，后面的 point 根本不重跑；抛异常更会整块中断）——逐 point 跑满并收集非零/异常
    const idem = []; const idemThrown = [];
    for (const pt of Object.keys(PATCHES)) {
      try { if (runPoint(tmp, pt, { noCommit: true }) !== 0) idem.push(pt); }
      catch (e) { idem.push(pt); idemThrown.push(`${pt} 抛异常：${e.message}`); }
    }
    check(`幂等：五 point 各重跑无字节差异 rc=0${idem.length ? `（非零：${idem.join(',')}${idemThrown.length ? `；${idemThrown.join('；')}` : ''}）` : ''}`, idem.length === 0);
    const end = ruler();
    check(`终值 docs_fail=${end.docs_fail} over120=${end.over120} loc_violation=${end.loc_violation} syntax_ok=${end.syntax_ok}（期望 0/0/0/1）`, end.docs_fail === 0 && end.over120 === 0 && end.loc_violation === 0 && end.syntax_ok === 1);
    // 守卫 ① 产物核：只报五 point **新增**的 `^+ ` 伪列表行（跑后计数 − 跑前计数，行内容相同即视为存量、不看行号）
    const plusAfter = plusCount(); const added = [];
    PLUS_FILES.forEach((f, i) => { for (const [l, n] of plusAfter[i]) { const extra = n - (plusBefore[i].get(l) ?? 0); for (let k = 0; k < extra; k += 1) added.push(`${f}: ${l}`); } });
    check(`守卫 ①：五 point 新增的 \`^+ \` 伪列表行（新增 ${added.length} 条${added.length ? `：${added.join('；')}` : ''}）`, added.length === 0);
    // 守卫 ②：有序列表项内容缩进按标记宽算——`1. ` 项 2 空格续行、`10. ` 项 3 空格续行，均为缩进不足，fixA11 不得插空行
    const six = (ind) => Array.from({ length: 6 }, (_, i) => `${ind}第${i + 1}句续行；`).join('\n');
    const ordered1 = `1. 首句：\n${six('  ')}`; // `1. ` 项 + 6 行 2 空格续行（w=3，不足）
    const ordered10 = `10. 首句：\n${six('   ')}`; // `10. ` 项 + 6 行 3 空格续行（w=4，不足）
    const blankAfterItem = (s) => { const L = fixA11(s).split('\n'); return L.slice(1).includes(''); };
    check('守卫 ②：`1. ` 项 + 6 行 2 空格续行 → 不插空行', !blankAfterItem(ordered1));
    check('守卫 ②：`10. ` 项 + 6 行 3 空格续行 → 不插空行', !blankAfterItem(ordered10));
    // 守卫 ②：括号型有序标记 `N) ` 同为列表项，标记宽算法同 `N. `（`1) ` → w=3）；未纳入 isItem 时第 5 句前会被插空行
    const orderedParen = `1) 首句：\n${six('  ')}`; // `1) ` 项 + 6 行 2 空格续行（w=3，不足）
    check('守卫 ②：`1) ` 项 + 6 行 2 空格续行 → 不插空行', !blankAfterItem(orderedParen));
    // 守卫 ①：断点后以 `1) ` 起头 → 该断点弃用回退到更早断点；续行不得呈 `N) ` 伪列表
    const parenLine = `${'甲'.repeat(100)}，1) 乙${'丙'.repeat(30)}`;
    const wrappedParen = wrapLine(parenLine, 118);
    check('守卫 ①：断点后 `1) ` 起头 → 回退，续行不以 `N) ` 起头', wrappedParen.slice(1).every((l) => !/^\d+\)\s/.test(l)) && wrappedParen.join('') === parenLine);
    // 守卫 ② 对照：`1. ` 项 + 6 行 3 空格续行（w=3，足）→ 允许插（证明阈值没写成「永不插」）；`10. ` 项 + 4 空格续行同
    check('守卫 ② 对照：`1. ` 项 + 6 行 3 空格续行 → 允许插', blankAfterItem(`1. 首句：\n${six('   ')}`));
    check('守卫 ② 对照：`10. ` 项 + 6 行 4 空格续行 → 允许插', blankAfterItem(`10. 首句：\n${six('    ')}`));
    // HEAD 副本幂等：对当前 HEAD 副本重跑五 point——runner 自身产物（02-loop / runtime / templates / 00-plan / AGENTS / README）须全 noop；
    //   手修件（changelog）重跑允许只微调断点：差异须满足 tr -d '\n' 后字节同一，否则 FAIL（语义被改）。比对基准 = HEAD archive 副本自身（非工作树）
    const hd = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const tmpH = mkdtempSync(join(tmpdir(), 'ratchet-runner-head-'));
    try {
      const tarH = join(tmpH, 'head.tar');
      execFileSync('git', ['archive', '--format=tar', '--output', tarH, hd, 'handbook', 'changelog', 'templates', 'AGENTS.md', 'README.md'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
      execFileSync('tar', ['-xf', tarH, '-C', tmpH], { stdio: ['ignore', 'ignore', 'pipe'] });
      const snap = {}; for (const f of ALLOW) if (existsSync(join(tmpH, f))) snap[f] = readFileSync(join(tmpH, f), 'utf8');
      cpSync(join(ROOT, 'tools'), join(tmpH, 'tools'), { recursive: true });
      // 逐 point 独立 try/catch：任一 point 抛异常（如 p4-agents-readme 的 AGENTS.md 存量锚失效）不得中断
      //   后续 point，也不得中断下面三条 check——否则「某件失去 runner 幂等」只会表现为输出一行 noop 静默消失，
      //   门禁恒绿（假绿）。抛异常的 point 记为该 point 失败（rc 记 -1）并把 point 名 + 异常 message 写进
      //   「五 point rc=0」那条 check 的读数里，让它必红。
      const rcs = []; const thrown = [];
      for (const pt of Object.keys(PATCHES)) {
        try { rcs.push([pt, runPoint(tmpH, pt, { noCommit: true })]); }
        catch (e) { thrown.push(`${pt} 抛异常：${e.message}`); rcs.push([pt, -1]); }
      }
      const selfMade = ['handbook/02-loop.md', 'handbook/02-loop-runtime.md', 'templates/release-plan.md', 'handbook/00-plan.md', 'AGENTS.md', 'README.md'];
      const dirty = selfMade.filter((f) => existsSync(join(tmpH, f)) && readFileSync(join(tmpH, f), 'utf8') !== snap[f]);
      // changelog 件在 archive 副本里缺失（或被重跑删掉）不再靠 TypeError 中断三条 check——改为显式具名 FAIL：
      //   缺失即该条 check 红且读数点名「changelog 缺失」，不静默跳过
      const CL = 'changelog/v1/v1.0.0.md';
      const clMissing = snap[CL] === undefined || !existsSync(join(tmpH, CL));
      const clHead = (snap[CL] || '').replace(/\n/g, ''), clRun = (clMissing ? '' : readFileSync(join(tmpH, CL), 'utf8')).replace(/\n/g, '');
      const rerun = rcs.filter(([, rc]) => rc !== 0).map(([pt]) => pt);
      check(`HEAD 副本幂等：五 point rc=0（非零：${rerun.join(',') || '无'}${thrown.length ? `；${thrown.join('；')}` : ''}）`, rerun.length === 0);
      check(`HEAD 副本幂等：runner 自身产物六件字节不变（变：${dirty.join(',') || '无'}）`, dirty.length === 0);
      check(`HEAD 副本幂等：changelog 重跑差异仅断点（tr -d '\\n' 后字节同一）${clMissing ? `——changelog 缺失：${CL} 不在 archive 副本里` : ''}`, !clMissing && clHead === clRun);
    } finally { rmSync(tmpH, { recursive: true, force: true }); }
    // 守卫 ③：reflow noop 词序列/内容对拍（R1-ratchet-01）——noop 须与期望快照绑定；
    //   改词/删词/加词/乱序/分裂/重复 rc≠0；超宽行重排后全行 ≤maxc。基线 HEAD 副本幂等由上面 HEAD 块覆盖。
    const headShaR1 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const mkR1Tree = () => {
      const d = mkdtempSync(join(tmpdir(), 'ratchet-runner-r1-'));
      const tar = join(d, 'r1.tar');
      execFileSync('git', ['archive', '--format=tar', '--output', tar, headShaR1, 'handbook', 'changelog', 'templates', 'AGENTS.md', 'README.md'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
      execFileSync('tar', ['-xf', tar, '-C', d], { stdio: ['ignore', 'ignore', 'pipe'] });
      rmSync(tar, { force: true });
      cpSync(join(ROOT, 'tools'), join(d, 'tools'), { recursive: true });
      return d;
    };
    // 条目：[标签, 变换, 期望 rc（1=失配 / 0=noop 或重排）, 失配文案须含的子类型串]；间距变体（多空格/缩进）期望 rc=0。
    const r1Cases = [
      ['段中改词', (t) => t.replace('readings admit what was not measured', 'readingshide what was measured'), 1, '词序列与期望不符'],
      ['删词', (t) => t.replace('and never\nself-trained', 'and self-trained'), 1, '词序列与期望不符'],
      ['段尾加词', (t) => t.replace('leaves an asset (02).', 'leaves an asset (02) today.'), 1, '词序列与期望不符'],
      ['两词乱序', (t) => t.replace('readings admit what was not measured', 'what was not measured readings admit'), 1, '词序列与期望不符'],
      ['段内空行分裂', (t) => t.replace('never\nself-trained', 'never\n\nself-trained'), 1, '词序列与期望不符'],
      ['整段重复', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); return m ? t.replace(m[0], m[0] + m[0]) : t; }, 1, '锚重复命中'],
      ['锚内段首行被改', (t) => t.replace('Six commitments:', 'Six commitmentsX:'), 1, '锚未命中'],
      ['整段复制+改锚+空行隔离', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:'); return t.replace(m[0], m[0] + '\n' + dup); }, 1, '重复的段落'],
      ['复制段内插空行（T6）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:').replace('never\nself-trained', 'never\n\nself-trained'); return t.replace(m[0], m[0] + '\n' + dup); }, 1, '重复的段落'],
      ['复制段首加前导行（T7）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = 'Note: copied commitment list.\n' + m[0].replace('Six commitments:', 'Seven commitments:'); return t.replace(m[0], m[0] + '\n' + dup); }, 1, '重复的段落'],
      ['复制段尾附加行（T7b）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:').replace(/\n?$/, ' trailing note.\n'); return t.replace(m[0], m[0] + '\n' + dup); }, 1, '重复的段落'],
      ['副本两处插空行（D 三块）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:').replace('never\nself-trained', 'never\n\nself-trained').replace('a red team\nworks', 'a red team\n\nworks'); return t.replace(m[0], m[0] + '\n' + dup); }, 1, '重复的段落'],
      ['副本逐句空行隔离（E 四块）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:').replace(/\n/g, '\n\n'); return t.replace(m[0], m[0] + '\n' + dup); }, 1, '重复的段落'],
      ['他处段落复用短语（不误伤）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const extra = 'Aside: readings admit when a demo skips a step; see the toy README for a walkthrough.\n'; return t.replace(m[0], m[0] + '\n' + extra); }, 0, ''],
      ['副本尾部截断（不误报）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:').replace(/\n?leaves an asset \(02\)\.\n?$/, ''); return t.replace(m[0], m[0] + '\n' + dup + '\n'); }, 0, ''],
      ['副本两词乱序（不误报）', (t) => { const m = t.match(/Six commitments:[\s\S]*?asset \(02\)\.\n/); if (!m) return t; const dup = m[0].replace('Six commitments:', 'Seven commitments:').replace('readings admit what was not measured', 'what was not measured readings admit'); return t.replace(m[0], m[0] + '\n' + dup); }, 0, ''],
      ['段内多空格（间距变体）', (t) => t.replace('readings admit', 'readings  admit'), 0, ''],
      ['续行缩进（间距变体）', (t) => { const L = t.split('\n'); const k = L.findIndex((l) => l.startsWith('self-trained')); L[k] = `  ${L[k]}`; return L.join('\n'); }, 0, ''],
      ['锚行缩进（间距变体）', (t) => t.replace('Six commitments:', '  Six commitments:'), 0, ''],
      ['段内超宽（词流不变）', (t) => { const L = t.split('\n'); const k = L.findIndex((l) => l.startsWith('Six commitments:')); L[k] = `${L[k]} ${L[k + 1]}`; L.splice(k + 1, 1); return L.join('\n'); }, 0, ''],
    ];
    for (const [label, tx, expRc, mustMsg] of r1Cases) {
      const d = mkR1Tree(); let rc = 0; let err = '';
      try { writeFileSync(join(d, 'README.md'), tx(readFileSync(join(d, 'README.md'), 'utf8'))); rc = runPoint(d, 'p4-agents-readme', { noCommit: true }); }
      catch (e) { rc = -1; err = String(e.message).split('\n')[0]; }
      if (expRc === 1) {
        const msgOk = err.includes(mustMsg);
        check(`守卫 ③：reflow ${label} → 内容失配 rc≠0 且文案含「${mustMsg}」（rc=${rc}${err ? `：${err}` : ''}）`, rc !== 0 && msgOk);
      } else {
        const L = readFileSync(join(d, 'README.md'), 'utf8').split('\n');
        const k = L.findIndex((l) => l.trimStart().startsWith('Six commitments:'));
        let n = 0; while (k + n < L.length && L[k + n].trim() !== '') n += 1;
        const over = L.slice(k, k + n).some((l) => [...l].length > 118);
        check(`守卫 ③：reflow ${label} → noop/重排后段内全行 ≤118 rc=0（rc=${rc}）`, rc === 0 && !over);
      }
      rmSync(d, { recursive: true, force: true });
    }
  } catch (e) { fails.push(e.message); process.stdout.write(`FAIL ${e.message}\n`); }
  finally { rmSync(tmp, { recursive: true, force: true }); }
  process.stdout.write(fails.length === 0 ? 'selftest PASS（base 副本 · 五 point · docs_fail 单调不升 · syntax_ok=1 · 终值 0/0/0/1 · 幂等 · 守卫 ② 有序项 · 守卫 ③ reflow 词流对拍 · HEAD 副本幂等）\n' : `selftest FAIL ${fails.length} 条：${fails.join('、')}\n`);
  return fails.length === 0 ? 0 : 1;
}
