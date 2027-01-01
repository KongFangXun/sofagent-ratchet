#!/usr/bin/env node
// ratchet — 命令入口：核心六命令 plan init / run / status / loop / verify / replan + 登记扩展命令 exit-check / reopen / report / ledger lint（handbook/02-loop.md §12）
// ratchet — command entry point: core six (plan init / run / status / loop / verify / replan) plus registered extensions exit-check / reopen / report / ledger lint; runtime contract in handbook/02-loop.md §12
// 零依赖；运行时状态**不住仓内**：默认落仓库同级目录 `<仓同级>/.ratchet/<仓名>/`，按仓分目录。
// `--state-dir` 可显式覆盖。不属于开源仓的产物一律放仓外，源码仓保持干净。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync, realpathSync, renameSync, unlinkSync, openSync, fsyncSync, closeSync, statSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { outOfScope, matchGlob } from './lib/baseline-check.mjs';
import { addWorktree, removeWorktree, reflow, baselineSha } from './lib/isolate.mjs';
import { reap, spawnGroup, watchGroup } from './lib/reaper.mjs';
import { writeHeartbeat, heartbeatPayload, readHeartbeat, heartbeatFresh, HEARTBEAT_DEFAULT_INTERVAL_SEC } from './lib/heartbeat.mjs';
// Goal Engineering 台账共享底盘：台账 parse/validate/lint/sha/签收/hash 与统一结果信封一律 import 自 lib/ledger.mjs，
// 本文件只做入口 / 参数 / 输出分流；cycle import（ledger.mjs 反向取 readJson/sha256 等原语）只在调用期用。
import { EXIT, envelope, emitEnvelope, parseLedger, validateLedger, lintLedger, checkEvaluable, verifySignoff, loadHeldoutSplit, heldoutAggregateSha, ledgerFileSha } from './lib/ledger.mjs';
// terms 维只有一份实现：尺子 check-terms.mjs 的 countTermLines。基线（baselineStates）与点读数（measureAll 起
// `node tools/check-terms.mjs --json`）曾是两份内联词表，口径分裂实测 5 个文件（03-frontier 基线 9 vs 读数 3），
// 基线虚高 → 真实回归被基线吃掉、regress 不响。故基线取同一函数，三处（基线 / 点 / 尺子）同源。
// **懒加载，不做顶层 import**：尺子是「读数依赖」不是「入口依赖」。顶层静态 import 一旦尺子被 `git mv` 走或写坏
// 一行，连 `ratchet --help` 都 ERR_MODULE_NOT_FOUND / SyntaxError 崩 rc=1——闸报都报不出，调用方也分不清
// 「用错」与「工具炸了」。现按需 `await import()`，失败出人话 `E-ruler:` + rc=3；`--help` 在加载前返回。

export const REPO_ROOT = join(fileURLToPath(import.meta.url), '..', '..');
/** 尺子懒加载：只在**要读数**时载入 check-terms.mjs（基线 terms 维用它的 countTermLines）。
 *  失败不抛栈迹：一句 `E-ruler: 无法加载 <path>（<原因>）` + rc=3——读的人一眼知道「尺子坏了」而不是「工具崩了」。
 *  失败后清缓存，尺子修好可直接重试（同进程内只有 loop 会重入，重试成本低于缓存一个坏值）。
 *  缓存的是成功后的模块；检查导出形态，导出被改名同样按「加载失败」报，不留给下游一个 undefined 函数。 */
let termsModule = null;
async function loadTermsRuler() {
  if (termsModule === null) {
    const p = join(REPO_ROOT, 'tools', 'check-terms.mjs');
    let mod;
    try { mod = await import('./check-terms.mjs'); }
    catch (e) { die(3, `E-ruler: 无法加载 ${p}（${e.code ?? e.name ?? 'ERR'}：${String(e.message ?? e).split('\n')[0]}）`); }
    if (typeof mod?.countTermLines !== 'function') {
      die(3, `E-ruler: 无法加载 ${p}（缺少导出 countTermLines——尺子被改名或写坏，读数无从取）`);
    }
    termsModule = mod;
  }
  return termsModule;
}
export const HELP = `用法：ratchet <command> [options]

  plan init   出 plan.json 骨架（维度与范围盒由人填；缺 --dims 即 rc=2；--from-card <yaml> 读目标卡四要素预填 goal/dims/points，
              给了即免 --dims；--from-ledger 读台账直出骨架：无依赖未开工条目→首批 points、boundary 并集→target、
              metric 可复算条目→dims；台账路径 --ledger <path>，缺省 <state-dir>/ledger.json → 仓内 toy/ledger.json；
              --ruler-cmd "<cmd>" 进 external 尺子模式，首路径 token 须 tracked；
              尺子（三件 + external 首 token）有未提交改动即 rc=3——读数取 HEAD 旧尺，先提交再 plan init）
  run         一次一轮：spawn 执行者 → 三查 → 判分 → 落回执与 next.md
              --point <id> 单跑 plan.points 内一点，不在内即 rc=2：runner 在 worktree 副本内执行，改动须自行 git add && git commit
              （无新 commit 即空转闸）；verdict=frontier 的点 commit cherry-pick 回流主树并推进 last_good_sha，
              dominated / 拒收不回流、副本清掉
  status      第几轮、前沿几点、下一个该动哪维（--json 机读）
  loop        连续跑（执行者命令取自 plan.runner.cmd；五条定序见 handbook/02-loop.md §12）
  verify      第三方复算回执，只读；须 --receipt <回执.json> 与 --frontier <前沿档案>（四闸依赖前沿档案）；
              篡改 items/ruler/gap/ci/verdict 判废（rc=1）；默认 --strict-ruler：⑱ 尺子现算闸未量即判废
              （--no-strict-ruler 放宽为告警，仅供本地排查）；
              尺子脏闸只在读数落回工作区时才判（回执无 candidate / 候选 blob 不在本对象库）——
              能靠候选 blob 比对时不查工作区，验历史回执不被「尺子正在改」卡住
  replan      一批跑满后读前沿写新 plan.json（只换 points）+ 留痕 replan-<n>.json 正本与 replan.json 副本；一批未跑满即拒
  ledger lint 台账四查：有 check / check 可复算 / 有边界 / 依赖无环；列「仍是愿望」条目
              合规台账 rc=0；缺 check / 恒真 check / 边界为空 / 依赖成环 各 rc=3（闸红）；形状不合 schema rc=2
              用法：ledger lint <ledger.json 或 --ledger <path>> [--json]
  exit-check  达成门三判据（每条带求值位）：① 两件当前 sha = 签收件 = 外部锚 ② 台账每条 check 在隔离 worktree
              逐条现跑（cwd=worktree 根，不读状态字段）③ 主树各维在 plan.dims.box 内（树=last_good_sha 回落
              base_sha，尺=plan.ruler，样本=held-out 切分）——三条全过写 state-dir stopped/exit；
              判据 2/3 未达出未达清单 rc=3（不翻 stopped/blocked）；判据 1 不符 blocked/ledger_changed rc=3；
              拒绝类（缺签收件/坏 sha/锚不可达/台账不可信）rc=4；只写 state-dir，禁写 plan.json 与主树
              --ledger <ledger.json>（缺省 <state-dir>/ledger.json）[--json]
  reopen      显式重开（停机态 stopped/blocked → running 的唯一入口）：原子三动作 = 清 counters + plan_status 改回
              running + 落独占正本 reopen-<n>.json（谁/为什么/前态快照）；编号 = 现有 reopen-*.json 最大 n+1，
              正本已存在（EEXIST）或非停机态（未停机/未跑满）一律 rc=4 拒、不覆盖不换号；kill -9 半写由
              「tmp+fsync+link 独占落盘」与「reopen 记录为预写日志、再次 reopen 滚动补完」兜底（无半写 JSON）
              用法：reopen --state-dir <dir> --by <谁> --reason <为什么> [--ledger <path>] [--json]
  report      RP 三指标聚合（只读，不写 state-dir）：完成度 = 台账 check 隔离现跑通过条数 / 台账条目总数；
              偏离度 = rejects/ 带 out_of_scope 字段留痕件数 / 已发点数（receipts ∪ rejects 按 id；跨两类同 id 整对判伪剔除，列 dup_forged_ids，不进分子分母）；
              介入度 = 留痕事件数（blocked 段 + reopen 件）/ counters.rounds（下界；escalations 件未落地按 not-measured 不计 0）；
              三指标任一 0 分母记 not-measured（字面，不写 0）；--json 一行信封 JSON，非 --json 人读表
              用法：report --state-dir <dir> [--ledger <path>] [--json]

通用：--repo <dir>（目标仓根，缺省 cwd；对 ratchet 自身跑时可省略）· --state-dir <dir>（默认 <仓同级>/.ratchet/<仓名>/，
      plan.json 缺省住此；按仓分目录，兄弟仓不串档）· --json · --help · --out <path>（plan init 骨架落点，缺省 <state-dir>/plan.json；不得指向台账源或目标卡，同路径即拒）
      · --allow-dirty-rulers（显式跳过尺子脏闸并 warn；读数可能取 HEAD 旧尺）
      · --budget <n>（loop 只跑前 n 点；须为 ≥1 的整数）
      · 环境变量 RATCHET_POINT_TIMEOUT=<秒>（run 单点硬超时，覆盖缺省 min(policy.max_wall_seconds, 600)；超时即 reap 进程组、清副本、留痕 rejects/）
必填：verify 须 --receipt 与 --frontier；--plan 缺省取 <state-dir>/plan.json；--replan 须配 --chain（留痕闸核顶链）`;

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
// die 以异常形态上抛、由 main 统一转退出：loop 遇单点 rc≠0 要能接住并继续下一点，process.exit 直接终止整进程、
// 调用方无从分辨「这个点失败」与「工具炸了」。独立 CLI 行为不变——main 捕获后 stderr 一行 + process.exit(code)，rc 与文案逐字节同前
export class Fatal extends Error { constructor(code, msg) { super(msg); this.code = code; } }
export const die = (code, msg) => { throw new Fatal(code, msg); };

/** 原子写：writeFileSync 直写是「截断 → 写」两步，另一进程高频读（status / verify / 下一 loop）恰落在中间即读到
 *  半写 JSON → rc=2「坏 JSON」（修前实测 500 次读 116 次 Unexpected end of JSON input）。
 *  现写同目录临时件 `<path>.tmp-<pid>-<rand>` 再 renameSync 到 `<path>`——同文件系统 rename 原子，读者要么看到旧全文、
 *  要么看到新全文。临时件与目标同目录（同文件系统，且不跨 /tmp 挂载点）；rename 失败即清临时件再抛，不留 `.tmp-*` 残留。
 *  不覆盖 replan-<n>.json 的 wx 正本——wx 独占创建是语义，不能换成「写临时件再 rename」（后者覆盖已存在文件）。
 *  fsync：rename 前对临时件 fsync——不 fsync 时掉电 / 内核崩后 rename 可能先于数据落盘持久化，
 *  目标路径指向空件或半件；fsync 后再 rename，读者看到的 `p` 要么旧全文要么新全文且已落盘。
 *  残留清理：SIGKILL 落在 rename 之前会留 `<path>.tmp-<pid>-<时间>-<序号>`（本函数唯一命名形态）。
 *  开头扫同目录、只删能被本函数命名正则匹配**且 pid 已死**的残留（`^<basename>.tmp-<数字>-<base36>-<base36>$`），别的文件一个不碰。
 *  修前不判 pid：并发写者（loop 与 status / 4 进程同写 frontier.json）互相把对方**正在写**的临时件删掉 → 写端 ENOENT
 *  （实测 4×60 失败 193/240）。pid 段解析出 `process.kill(pid, 0)`：ESRCH 才删；活着（含 EPERM 属他人）不删。
 *  `wx` 独占建临时件：pid+时间+序号仍撞（同毫秒跨进程同 seq）时 EEXIST 重试一次，不覆盖他人临时件。
 *  atomic write via same-dir temp + fsync + rename / atomic write: same-dir temp file, fsync, then rename */
let tmpSeq = 0;
export function writeAtomic(p, data) {
  // 只清本函数命名形态的残留：`<p>.tmp-<pid 十进制>-<Date.now base36>-<seq base36>`；三段皆 base36 可容数字，pid 段限十进制
  const tmpRe = new RegExp(`^${basename(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.tmp-(\\d+)-[0-9a-z]+-[0-9a-z]+$`);
  const dir = dirname(p);
  // 覆盖写 <state-dir>/rejects/*.json 前把旧普通文件按内容 sha256 前 16 hex 旁路归档到同级 rejects-archive/（best-effort）
  try {
    if (basename(dir) === 'rejects' && basename(p).endsWith('.json') && statSync(p).isFile()) {
      const oldBuf = readFileSync(p);
      const nextBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
      if (!oldBuf.equals(nextBuf)) {
        const archDir = join(dirname(dir), 'rejects-archive');
        mkdirSync(archDir, { recursive: true });
        const archPath = join(archDir, `${sha256(oldBuf).slice(0, 16)}.json`);
        if (!existsSync(archPath)) writeFileSync(archPath, oldBuf, { flag: 'wx' });
      }
    }
  } catch { /* 归档异常静默忽略，不改变原 reject 写入 */ }
  const pidDead = (pid) => { if (pid === process.pid) return false; try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };
  try {
    for (const n of readdirSync(dir)) {
      const m = n !== basename(p) ? tmpRe.exec(n) : null;
      // 只删死 pid 的残留：活进程的临时件是它正在写的，删了对方 rename 时 ENOENT
      if (m && pidDead(Number(m[1]))) { try { unlinkSync(join(dir, n)); } catch { /* 并发写者刚 rename 走 / 已被清 */ } }
    }
  } catch { /* 目录不存在：由下方写临时件时抛 */ }
  let tmp = ''; let fd = -1;
  for (let attempt = 0; ; attempt += 1) {
    tmp = `${p}.tmp-${process.pid}-${Date.now().toString(36)}-${(tmpSeq++).toString(36)}`;
    try { fd = openSync(tmp, 'wx'); break; } catch (e) { if (e.code !== 'EEXIST' || attempt >= 1) throw e; }
  }
  try {
    try { writeFileSync(tmp, data, { fd }); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, p);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* 临时件未建 / 已被 rename 走 */ }
    throw e;
  }
}

/** 读 JSON 输入件：先 statSync 判「是普通文件」——existsSync 对 FIFO / 目录 / 字符设备都返回 true，
 *  readFileSync 对 FIFO 等写端永久阻塞（`--plan <fifo>` 挂死 >10 分钟）、对目录抛 EISDIR。
 *  权限错（EACCES）statSync 会抛，原样报「不可读」——不让 existsSync 把它吞成「不存在」再洗成缺省档。 */
export function readJson(p, what = '文件') {
  let st;
  try { st = statSync(p); } catch (e) {
    if (e.code === 'ENOENT') die(2, `缺${what}：${p}`);
    die(2, `${what}不可读：${p}（${e.code ?? e.message}）`);
  }
  if (!st.isFile()) die(2, `${what}不是普通文件：${p}（${st.isDirectory() ? '目录' : st.isFIFO() ? 'FIFO' : '特殊件'}）`);
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch (e) { die(2, `坏 JSON：${p}（${e.message}）`); }
}

/** 校验器：每种给一条闭集判据，失败即 die(2) 并点名路径与现值。所有判据只在读档边界跑一次。 */
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPosInt = (v) => Number.isInteger(v) && v >= 1;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export function checkField(ok, where, expect, got) {
  if (!ok) die(2, `plan ${where} 须为${expect}（现 ${JSON.stringify(got)?.slice(0, 60) ?? String(got)}）——约束见 handbook/schema/plan.schema.json`);
}
/** point.id 字符集：`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`。id 会进 branch 名（`ratchet/p<id>`）、留痕文件名（`rejects/<id>.json`）与 runner 的 `{point}` 占位——
 *  不限字符集即单引号逃逸 / `$()` 注入（实测 `';cd${IFS}$HOME;touch${IFS}x;'` 落地 RCE）。loadPlan 与 runOnce 的 --point 入口同一把尺 */
const POINT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 内置 ruler.file 白名单：仓内相对路径，仅 `[A-Za-z0-9._/-]`，不以 `/` 开头、不含 `..` 段——它会被拼进尺子命令行，
 *  不限即 `handbook/01-ruler.md; touch x #` 注入（verify 标称只读却落盘） */
const RULER_FILE_RE = /^[A-Za-z0-9._/-]+$/;
const okRulerFile = (f) => typeof f === 'string' && RULER_FILE_RE.test(f) && !f.startsWith('/') && !f.split('/').includes('..');
/** 拒未知键（与 plan.schema.json `additionalProperties:false` 同口径）：闭集外的键即不合 schema，读档边界一次拒 */
export function rejectUnknown(obj, where, allowed) {
  if (!isObj(obj)) return;
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) die(2, `plan ${where} 含未知键 ${JSON.stringify(k)}（闭集：${allowed.join(' / ')}；schema additionalProperties:false）`);
}

/** 载入 plan 并按 plan.schema.json 做运行时校验 / load plan and validate against its schema。
 *  此前只查六个键 `!== undefined`：schema 承诺的「dims 为非空数组 · policy 阈值为正整数 · target 元素为字符串」
 *  运行时一条没执行——dims:"str" 让 status 出绿结论，stop_after_regress:"abc" 让 regress 停机闸静默失效，
 *  target:[null] 在跨仓闸抛 TypeError rc=1 栈迹。读档边界一次校验齐，下游不再各自假设形状。 */
export function loadPlan(p) {
  const plan = readJson(p, 'plan');
  if (!isObj(plan)) die(2, `plan 根值须为对象：${p}（现 ${plan === null ? 'null' : Array.isArray(plan) ? '数组' : typeof plan}）`);
  for (const k of ['target', 'goal', 'base_sha', 'epoch', 'ruler_version', 'dims', 'ruler', 'runner', 'points', 'policy']) {
    if (plan[k] === undefined) die(2, `plan 缺宪法项 ${k}（schema 必填十项见 handbook/schema/plan.schema.json）`);
  }
  rejectUnknown(plan, '根', ['target', 'goal', 'base_sha', 'epoch', 'ruler_version', 'dims', 'ruler', 'runner', 'points', 'policy']);
  checkField(Array.isArray(plan.target) && plan.target.length >= 1 && plan.target.every((t) => typeof t === 'string'), 'target', '非空字符串数组', plan.target);
  checkField(typeof plan.goal === 'string' && plan.goal.trim() !== '', 'goal', '非空字符串', plan.goal);
  checkField(typeof plan.base_sha === 'string' && /^[0-9a-f]{7,40}$/.test(plan.base_sha), 'base_sha', '7–40 位小写十六进制 commit 短/全 hash', plan.base_sha);
  checkField(isPosInt(plan.epoch), 'epoch', '正整数', plan.epoch);
  checkField(isPosInt(plan.ruler_version), 'ruler_version', '正整数', plan.ruler_version);
  // dims：≤12 项；id 非空且仓内唯一；box 恰 2 项、两项有限数、lo <= hi；每项闭集 id/dir/box
  checkField(Array.isArray(plan.dims) && plan.dims.length >= 1 && plan.dims.length <= 12, 'dims', '1–12 项的数组（schema maxItems:12）', Array.isArray(plan.dims) ? plan.dims.length : plan.dims);
  const dimIds = new Set();
  for (const [i, d] of (Array.isArray(plan.dims) ? plan.dims : []).entries()) {
    checkField(isObj(d) && typeof d.id === 'string' && d.id.trim() !== '' && (d.dir === 'up' || d.dir === 'down'), `dims[${i}]`, '对象，含 id:非空 string · dir:up|down', d);
    rejectUnknown(d, `dims[${i}]`, ['id', 'dir', 'box']);
    checkField(!dimIds.has(d.id), `dims[${i}].id`, '仓内唯一（dims 内不得重复）', d.id);
    dimIds.add(d.id);
    checkField(Array.isArray(d.box) && d.box.length === 2 && d.box.every(isNum) && d.box[0] <= d.box[1], `dims[${i}].box`, '恰 2 个有限数 [lo, hi] 且 lo <= hi', d.box);
  }
  checkField(isObj(plan.ruler) && isObj(plan.runner), 'ruler / runner', '对象', [plan.ruler, plan.runner]);
  if (isObj(plan.ruler)) {
    rejectUnknown(plan.ruler, 'ruler', ['cmd', 'external', 'file', 'items_sha256', 'scorer_sha256']);
    checkField(typeof plan.ruler.cmd === 'string', 'ruler.cmd', '字符串', plan.ruler.cmd);
    // external 尺子 cmd 整串白名单（I-1）：载入即拒——plan.json 落盘后被改（尾部 `; touch x`）不得等到 verify 执行尺子时才发现
    if (plan.ruler.external === true && typeof plan.ruler.cmd === 'string') {
      const unsafe = assertRulerCmdSafe(plan.ruler.cmd);
      if (unsafe !== null) die(2, `plan ${unsafe}（现 ${JSON.stringify(plan.ruler.cmd).slice(0, 80)}）——约束见 handbook/02-loop.md §12 第 5 条`);
    }
    if (plan.ruler.external !== undefined) checkField(typeof plan.ruler.external === 'boolean', 'ruler.external', '布尔', plan.ruler.external);
    if (plan.ruler.file !== undefined) checkField(okRulerFile(plan.ruler.file), 'ruler.file', '仓内相对路径（[A-Za-z0-9._/-]，不以 / 开头、不含 ..）', plan.ruler.file);
    // 两 hash：64 位小写 hex；空串放行（plan init 未冻结场景由 verify 侧「尺子 hash 缺失」点名）；undefined 同交 verify 侧点名（schema 必填，运行时不另加一道）
    for (const k of ['items_sha256', 'scorer_sha256']) if (plan.ruler[k] !== undefined) checkField(plan.ruler[k] === '' || (typeof plan.ruler[k] === 'string' && /^[0-9a-f]{64}$/.test(plan.ruler[k])), `ruler.${k}`, '64 位小写 hex（未冻结可空串）', plan.ruler[k]);
  }
  if (isObj(plan.runner)) {
    rejectUnknown(plan.runner, 'runner', ['cmd']);
    checkField(typeof plan.runner.cmd === 'string', 'runner.cmd', '字符串', plan.runner.cmd);
  }
  checkField(Array.isArray(plan.points) && plan.points.length <= 12, 'points', '≤12 项的数组（schema maxItems:12）', Array.isArray(plan.points) ? plan.points.length : plan.points);
  for (const [i, pt] of (Array.isArray(plan.points) ? plan.points : []).entries()) {
    checkField(isObj(pt) && typeof pt.id === 'string' && POINT_ID_RE.test(pt.id), `points[${i}].id`, '匹配 /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/（进 branch 名 / 留痕文件名 / {point} 占位，不限即命令注入）', pt?.id);
    checkField(typeof pt.change === 'string', `points[${i}].change`, '字符串', pt?.change);
    if (pt.claim !== undefined) checkField(typeof pt.claim === 'string' || pt.claim === null, `points[${i}].claim`, '字符串或 null', pt.claim);
    if (pt.dims !== undefined) checkField(Array.isArray(pt.dims) && pt.dims.every((s) => typeof s === 'string'), `points[${i}].dims`, '字符串数组', pt.dims);
    rejectUnknown(pt, `points[${i}]`, ['id', 'change', 'claim', 'dims']);
  }
  checkField(isObj(plan.policy), 'policy', '对象', plan.policy);
  const P = plan.policy;
  if (isObj(P)) {
    rejectUnknown(P, 'policy', ['max_points', 'max_not_measured', 'stop_after_stale', 'stop_after_all_undecidable', 'stop_after_regress', 'max_rounds', 'max_wall_seconds', 'max_cost_usd']);
    for (const k of ['max_points', 'max_rounds']) checkField(isPosInt(P[k]), `policy.${k}`, '≥1 的整数', P[k]);
    checkField(isPosInt(P.max_not_measured) || P.max_not_measured === 0, 'policy.max_not_measured', '≥0 的整数', P.max_not_measured);
    for (const k of ['stop_after_stale', 'stop_after_all_undecidable', 'stop_after_regress']) checkField(isPosInt(P[k]), `policy.${k}`, '≥1 的整数（null / 非数会让停机闸恒触发或恒失效）', P[k]);
    checkField(isPosInt(P.max_wall_seconds), 'policy.max_wall_seconds', '正整数（schema integer minimum 1；兼作单点硬超时缺省）', P.max_wall_seconds);
    checkField(isNum(P.max_cost_usd) && P.max_cost_usd >= 0, 'policy.max_cost_usd', '≥0 的数', P.max_cost_usd);
  }
  return plan;
}

/** 载入前沿档案并校验根值与三张表的形状 / load frontier with shape checks.
 *  此前各读点直接 readJson：frontier.json 为 `[]` / `"str"` / `42` 时 `f.points ?? []` 把坏档洗成「0 点在跑」rc=0，
 *  `null` 则在 `.counters` 上抛 TypeError。读档边界一次校验；points / dominated / counters 允许缺省（最小档案只有 baseline），
 *  但给了就得是数组 / 对象。 */
export function loadFrontier(p) {
  const f = readJson(p, '前沿档案');
  if (!isObj(f)) die(2, `frontier 根值须为对象：${p}（现 ${f === null ? 'null' : Array.isArray(f) ? '数组' : typeof f}）`);
  if (f.points !== undefined) checkField(Array.isArray(f.points) && f.points.every((pt) => isObj(pt) && typeof pt.id === 'string'), 'frontier.points', '数组，每项含 id:string', f.points);
  if (f.dominated !== undefined) checkField(Array.isArray(f.dominated), 'frontier.dominated', '数组', f.dominated);
  if (f.counters !== undefined) checkField(isObj(f.counters), 'frontier.counters', '对象', f.counters);
  if (f.baseline !== undefined) checkField(isObj(f.baseline), 'frontier.baseline', '对象', f.baseline);
  return f;
}

// ---------- plan 与目标仓是否同一棵树 ----------
/** 跨仓误用闸：plan.target 在该仓 tracked 文件里一个都命中不到 → 判 2。
 *  为什么需要：state-dir 曾默认与兄弟仓共用，A 仓的 plan 会被 B 仓读走；此后 status 报 exhausted、
 *  run 一步不动，而调用方只看到 rc=0，把「读错档」读成「已穷尽」。target 是 plan 声明的改动面，
 *  它在本仓零命中就说明这份 plan 不属于本仓。glob 展开口径与 expandTargets 同源（matchGlob）。
 *  不做的事：不猜、不自动换仓，也不改 plan——只拒绝并说清换哪两样（--plan / --repo）。 */
export function assertPlanRepo(plan, repoRoot) {
  const target = Array.isArray(plan?.target) ? plan.target : [];
  if (target.length === 0) die(2, 'plan 的 target 为空：宪法六项里的改动面必须非空（plan.schema.json）');
  let tracked;
  try {
    tracked = execFileSync('git', ['-C', repoRoot, 'ls-files'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
      .split('\n').map((s) => s.trim()).filter(Boolean);
  } catch { die(2, `目标仓不是 git 仓或取不到文件表：${repoRoot}`); }
  if (tracked.length === 0) die(2, `目标仓无 tracked 文件：${repoRoot}`);
  const hits = tracked.filter((f) => matchGlob(f, target)).length;
  if (hits === 0) {
    die(2, `plan 的 target 在本仓一个都不命中（零命中 / tracked ${tracked.length} 件）：\n  target: ${target.join(' · ')}\n  目标仓: ${repoRoot}\n  该 plan 可能属于另一个仓——换 --plan 或 --repo，或在本仓重跑 plan init`);
  }
  // target 用通用路径（`tools/**` / `AGENTS.md`）时任何仓都能命中，光靠它判不出串档；
  // runner 与 external 尺子指向的**具体脚本**才是仓指纹：它们在本仓不存在，就是另一个仓的 plan。
  const inRepo = new Set(tracked);
  // strict：external 尺子「解析不出」不是「不适用」而是「拒」。改前 cmdPath 对绝对路径 / `..` / 无 token 返 null，
  // 下方 `p && !inRepo.has(p)` 对 null 不查 → 手写 plan 的 `node /abs/evil.mjs` 过本闸；而 baselineStates / measureTree 两处
  // 消费点同样把 null 当「不检出尺子」却照跑 `sh -c cmd`（S3 / R1 实锤 5 条绕法全走这一条路，最重者 run rc=0 干净通过）。
  // plan init 入口对 null 是 die（「external 尺子须 tracked」），本处与之同闸——手写 / 改写 plan.json 绕 init 直入 run 不得放行。
  // strict 只对 `ruler.external === true` 开：runner.cmd（契约上是 `x-author: human` 可执行串）与内置尺子 cmd
  // （`node tools/check-assert.mjs --json`，无 / 的 token 形态合法）维持既有宽松，契约不变。
  const cmdPath = (cmd, strict) => {
    if (!strict) {
      for (const t of String(cmd ?? '').trim().split(/\s+/).filter(Boolean)) {
        if (t === '-c' || t === '-e' || t === '--eval') return null;
        if (t.startsWith('-') || INTERPRETERS.has(t)) continue;
        break;
      }
    }
    const tok = externalRulerPath(cmd);
    if (!tok) {
      if (strict) die(2, `external 尺子须 tracked：plan 的 external 尺子 cmd 解析不出仓内相对路径 token（不得为绝对路径或含 ..）：${JSON.stringify(cmd)}——与 plan init 同闸，手写 plan 不得绕过`);
      return null;
    }
    // 前导 `./` 归一：`./runner.sh` 与 `runner.sh` 是同一个 tracked 文件（NEG-19 的 runner 正是这种写法）
    const p = tok.replace(/^\.\//, '');
    if (!/[./]/.test(p)) {
      if (strict) die(2, `plan 的 external 尺子脚本须为仓内路径形态（含 / 或 .）：${JSON.stringify(cmd)}`);
      return null;
    }
    return p;
  };
  for (const [what, cmd, strict] of [['runner', plan?.runner?.cmd, false], ['尺子', plan?.ruler?.cmd, plan?.ruler?.external === true]]) {
    const p = cmdPath(cmd, strict);
    if (p && !inRepo.has(p)) {
      die(2, `plan 的 ${what} 指向本仓不存在的文件：${p}\n  目标仓: ${repoRoot}\n  该 plan 属于另一个仓（或文件已改名）——换 --plan 或 --repo，或在本仓重跑 plan init`);
    }
  }
  return hits;
}

// ---------- plan init ----------
// 口径：items_sha256 = check-assert.mjs（断言尺，量「题面/条目」）；scorer_sha256 = check-terms.mjs
// （术语尺，量「评分口径」）。verify 侧两项比对同名对齐（ruler.items / ruler.scorer），与本口径一致。
// 内置尺子骨架 cmd（plan init 写入值；verify 对无 external 的 plan 以此核 cmd 漂移——两处同源，不各写字面量）
const BUILTIN_RULER_CMD = 'node tools/check-assert.mjs --json';
const fileSha256 = (p) => (existsSync(p) ? sha256(readFileSync(p, 'utf8')) : '');
/** external 尺子契约（02-loop.md §12 第 5 条）：`cmd` 首路径 token 须为仓内 tracked 文件（相对仓根），
 *  两 hash = `git rev-parse <sha>:<path>` blob 的 sha256。伪内容必伪 hash；伪造须写 `.git`，归 §14 第三条档。
 *  解析：跳过解释器（node / sh / python3 / bash），取第一个非旗标 token；取不到即 null */
const INTERPRETERS = new Set(['node', 'sh', 'bash', 'python3', 'python']);
export function externalRulerPath(cmd) {
  const tok = String(cmd ?? '').trim().split(/\s+/).find((t) => t && !t.startsWith('-') && !INTERPRETERS.has(t));
  if (!tok) return null;
  // 拒绝绝对路径 / `..`：契约限定「相对仓根的 tracked 文件」，仓外与越级路径不合
  if (tok.startsWith('/') || tok.split('/').includes('..')) return null;
  return tok;
}
/** external ruler cmd **整串**白名单（I-1）：externalRulerPath 只管「首 token 路径合法且 tracked」，尾部 `;` `|` `&&` `$(` 反引号
 *  等 shell 元字符原无闸——cmd 走 `execFileSync('sh', ['-c', cmd])`，尾部即注入面（S2 实锤：`… ; touch $PWN/x` 在 ⑮ measureTree
 *  与 ⑨ measureAll 回退两路落地）。现对整串校验，三处同口径（loadPlan 载入 / plan init 写前 / verify 前置 blocking）：
 *  · 拒嵌套解释器：sh / bash / zsh / dash / ksh 出现在**首位之后**任一 token（`node x.mjs; sh -c …`、`env sh -c …`）；
 *    **首位是 shell** 时只放行一种白名单形态——`sh tools/ext.sh`（basename + 不以 `-` 开头的相对脚本路径，NEG-16 既有形态）：
 *      (a) 首 token 含 `/`（`/bin/sh`）→ 拒：externalRulerPath 对 `/` 开头返 null，baselineStates 检出条件被跳过而 L717 照跑；
 *      (b) toks[1] 以 `-` 开头 → 拒：覆盖 -c / -lc / -xc / -ec / --noprofile --norc -c / -oc pipefail -c 一切旗标形态，
 *          不再枚举（旧判据 `toks[1] === '-c'` 精确比对，`-lc` 等全绕过——S3 亲算 run 路径 PWN 落地）；
 *      (c) toks.slice(2) 任一 token 命中 shell 名 → 拒。
 *    首位非 shell 时维持 slice(1) 查 shell 名（既有）。嵌套两段**先于**元字符闸求值：嵌套解释器形态与引号写法无关
 *    （`sh -lc '…'` / `env sh -c '…'` 若先撞单引号闸，报的是元字符而非嵌套——拒收原因点名错位）；过白名单后再撞元字符闸。
 *  · 拒 shell 元字符 ; | & $ ` > < 换行 \r ( ) { } 与单引号 '（单引号可包整条命令令元字符闸失明；\r 是换行变体）
 *  返回 null 表示安全；否则返回拒收文案。内置尺子命令形态 `node tools/x.mjs --json` 无元字符，正例不受影响 */
const RULER_CMD_META = /[;|&$`><\n\r()'{}]/;
const NESTED_INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
export function assertRulerCmdSafe(cmd, what = 'ruler.cmd') {
  const s = String(cmd ?? '');
  const toks = s.trim().split(/\s+/);
  const base = toks[0].replace(/^.*\//, '');
  if (NESTED_INTERPRETERS.has(base)) {
    // 首位 shell：白名单形态（basename + 相对脚本路径 + 参数），任何旗标形态一律拒
    if (toks[0].includes('/')) return `${what} 含嵌套解释器 ${JSON.stringify(toks[0])}：首位 shell 须用 basename，不得绝对路径（externalRulerPath 对 / 开头返 null，检出闸被跳过而命令照跑；只许 sh tools/ext.sh 形态）`;
    const script = toks[1];
    if (script === undefined || script.startsWith('-')) {
      return `${what} 含嵌套解释器 ${JSON.stringify(toks[0] + (script ? ` ${script}` : ''))}（首位 shell 只许直接跑仓内脚本 sh tools/ext.sh；-c / -lc / -xc / -ec / --norc 等一切旗标形态一律拒，不得经 sh -c / bash -c 包一层）`;
    }
    const nestedAfter = toks.slice(2).find((t) => NESTED_INTERPRETERS.has(t));
    if (nestedAfter) return `${what} 含嵌套解释器 ${JSON.stringify(nestedAfter)}（不得经 sh -c / bash -c 包一层；直接写 node tools/x.mjs）`;
    // 形态过白名单后仍过元字符闸（`sh tools/ext.sh; touch x` 在此拒）
  } else {
    const nested = toks.slice(1).find((t) => NESTED_INTERPRETERS.has(t));
    if (nested) return `${what} 含嵌套解释器 ${JSON.stringify(nested)}（不得经 sh -c / bash -c 包一层；直接写 node tools/x.mjs）`;
  }
  const hit = RULER_CMD_META.exec(s);
  if (hit) return `${what} 含 shell 元字符 ${JSON.stringify(hit[0])}（整串白名单：; | & $ \` > < 换行 ( ) { } 一律拒；尺子命令只许「解释器 + 仓内脚本 + 参数」形态）`;
  return null;
}
/** 某 commit 下路径的**文件内容** sha256（与 plan init 的 fileSha256 同口径，只是取自对象库而非工作区）；
 *  内置尺子的 items_sha256 / scorer_sha256 就是这个口径——不能用 frozenRulerHash 比：那是「blob sha 的 sha256」，
 *  属 external 尺子冻结口径（plan init 对 external 用同一式），两式混比永不等。commit 取不到 / 路径不在该 commit 即 null */
function treeFileSha(repoRoot, sha, path) {
  try { return sha256(execFileSync('git', ['-C', repoRoot, 'show', `${sha}:${path}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })); } catch { return null; }
}
/** 某 commit 下 tracked 路径的 blob hash 再 sha256（plan 冻结值口径）；commit 取不到 / 路径不在该 commit 即 null */
function frozenRulerHash(repoRoot, sha, path) {
  try {
    const blob = execFileSync('git', ['-C', repoRoot, 'rev-parse', `${sha}:${path}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    return /^[0-9a-f]{40}$/.test(blob) ? sha256(blob) : null;
  } catch { return null; }
}

/** 尺子三件（静态白名单）：内置 items/scorer 两把 + 本仓 external 尺子 / the three builtin ruler files.
 *  只是**起点**：external 尺子（`--ruler-cmd "node tools/check-x.mjs"`）不在静态表里，运行时由
 *  rulerCandidates() 把首路径 token 并进来——否则 external 尺子脏改后 plan init 仍 rc=0 并冻结 HEAD blob。 */
const RULER_FILES = ['tools/check-assert.mjs', 'tools/check-terms.mjs', 'tools/ratchet-ruler.mjs'];

/** 待检集合：静态三件 + external 尺子首路径 token（去重、滤掉解析不出 / 绝对路径 / 含 .. 的 token） */
function rulerCandidates(extraPaths = []) {
  const set = new Set(RULER_FILES);
  for (const p of extraPaths) if (typeof p === 'string' && p !== '') set.add(p.replace(/^\.\//, ''));
  return [...set];
}

/** 某根下尺子是否与 HEAD 分叉：**内容比对**（工作区字节 hash-object vs `rev-parse HEAD:<path>`），不看 git status。
 *  为什么不用 status：index flag 能把它蒙住——`git update-index --assume-unchanged` / `--skip-worktree` 之后
 *  `git status` 看不见改动，实测闸放行、而基线读数 3、点读数 2，静默裂成两把尺。hash-object 读工作区字节，
 *  与 index flag 无关。返回脏件清单（带原因）；根不可用（非 git 仓 / 无 HEAD）返回 null——量不出，交调用方兜底。 */
function rulerDrift(repoRoot, paths) {
  let head;
  try { head = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { return null; }
  const drift = [];
  for (const rel of paths) {
    let headBlob = null;
    try { headBlob = execFileSync('git', ['-C', repoRoot, 'rev-parse', `${head}:${rel}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { headBlob = null; }
    if (!existsSync(join(repoRoot, rel))) {
      // 工作区没有、HEAD 也没有：该根不是这把尺子的仓（跨仓 / 另一种尺子布局），无从判，不红
      if (headBlob !== null) drift.push(`${rel}（工作区已删，HEAD 仍有）`);
      continue;
    }
    let wt = null;
    try { wt = execFileSync('git', ['-C', repoRoot, 'hash-object', '--', rel], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { wt = null; }
    if (wt === null) { drift.push(`${rel}（工作区内容读不到）`); continue; }
    if (headBlob === null) { drift.push(`${rel}（新增未提交，HEAD 无此件）`); continue; }
    if (wt !== headBlob) drift.push(`${rel}（工作区字节 ≠ HEAD）`);
  }
  return drift;
}

/** 尺子脏闸（**按「是否真要用工作区尺子」分档**，不再无条件挡在所有命令前面）：
 *  - `plan init`：无条件强判——它要按 HEAD 冻结尺子，尺子脏则冻结值与磁盘脱节。
 *  - `verify`：只在**真要用工作区尺子读数**时才判（见 verify 内 worktreeReads：回执无 candidate / 候选 blob
 *    不在本对象库 / ⑨ 回退工作区现算）；能靠候选 blob 比对时**完全不查工作区**——验历史回执是只读操作，
 *    用不到工作区尺子，而本仓日常就是「尺子正在改」，旧版把 verify 卡死在这里（阻断级回归）。
 *  - `--allow-dirty-rulers`：显式逃生，跳过闸并打一条 warn（读数可能用旧尺）。
 *  检查**两份根**：REPO_ROOT（本文件所在仓）与被测 repoRoot（`--repo`）。此前只查被测根——跨仓时脏的是
 *  ratchet 自己的尺子，无人看见。判据同 rulerDrift（hash 比对，与 index flag 无关）。
 *  / ruler-dirty gate: strong for plan init; for verify only when worktree rulers are actually read */
function assertRulersClean(roots, cmd, extras = [], allowDirty = false) {
  const paths = rulerCandidates(extras);
  const uniqRoots = [...new Set(roots.filter(Boolean))];
  const dirty = [];
  for (const root of uniqRoots) {
    const d = rulerDrift(root, paths);
    if (d === null) continue; // 根不是 git 仓 / 无 HEAD：量不出，不判红
    for (const item of d) dirty.push(`${root}：${item}`);
  }
  if (dirty.length === 0) return;
  if (allowDirty) {
    console.error(`警告：--allow-dirty-rulers 跳过尺子脏闸（${cmd}）——读数可能取 HEAD 旧尺、与磁盘新尺脱节：\n  ${dirty.join('\n  ')}\n  待检：${paths.join(' · ')}`);
    return;
  }
  die(3, `${cmd}：尺子有未提交改动，先提交再 ${cmd}（否则读数取 HEAD 旧尺，与磁盘新尺脱节且 verify 不告警）：\n  ${dirty.join('\n  ')}\n  待检：${paths.join(' · ')}`);
}

// ---------- plan init --from-card：目标卡（四要素 yaml）→ 骨架预填 ----------
// Agent 优先——Agent 照 templates/release-plan.md 填卡，runtime 把卡翻成骨架，人只审。
// 机器推得出的字段预填；推不出的明示「待 Agent 填」并给提示，不静默留「由人填写」。
// YAML 子集解析器：零依赖、只认 goal-card.yaml 用到的形态——顶层 `key: value`、`key:` 后跟缩进列表 `- item`，
// 忽略 `#` 注释与空行。嵌套对象 / 多行字符串 / 锚点等不认识的形态一律 rc=2 点名行号——不猜，猜错比拒读更贵。
// 只收顶层键，重复键后者覆盖（与 YAML 加载器同口径）；值不解析类型，一律字串
/** goal-card 子集 YAML → { key: string | string[] }；形态不支持即 die(2) 带行号 / parse the goal-card YAML subset */
export function parseGoalCard(text, path = '<card>') {
  const card = {};
  const lines = text.split('\n');
  let listKey = null; // 当前打开的列表键（`key:` 后的 `- item` 归它）
  for (let n = 0; n < lines.length; n += 1) {
    const raw = lines[n];
    // 整行注释（含缩进后的 `  # x`）与行尾 ` # x` 注释一律忽略；值内的 `#`（前无空白）按原文字面保留
    if (/^\s*#/.test(raw)) continue;
    const noComment = raw.replace(/\s#.*$/, '');
    const line = noComment.trim();
    if (line === '') continue;
    const indented = /^\s/.test(noComment);
    const m = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (m && !indented) {
      // 顶层 `key: value` 或 `key:`（空值开列表）；值以锚点 / 别名 / 标签（& * !）或多行块（| >）开头即不认
      if (m[2] === undefined) { listKey = m[1]; card[listKey] = []; }
      else {
        if (/^(&|\*|!|\||>)/.test(m[2])) die(2, `--from-card 只认 goal-card 子集：${path}:${n + 1} 形态不支持（锚点 / 别名 / 标签 / 多行块）`);
        card[m[1]] = m[2].trim(); listKey = null;
      }
      continue;
    }
    if (indented && /^-\s+/.test(line)) {
      // 列表项：须归属一个已打开的 `key:`；项内再套 `key: value`（嵌套对象）或锚点即不认
      if (!listKey) die(2, `--from-card 只认 goal-card 子集：${path}:${n + 1} 列表项无归属键`);
      const item = line.replace(/^-\s+/, '').trim();
      if (/^(&|\*|!|\||>)|^[\w-]+:\s*\S/.test(item)) die(2, `--from-card 只认 goal-card 子集：${path}:${n + 1} 形态不支持（嵌套对象 / 锚点 / 多行块）`);
      card[listKey].push(item);
      continue;
    }
    die(2, `--from-card 只认 goal-card 子集：${path}:${n + 1} 形态不支持`);
  }
  return card;
}

/** metric → 主维 id：冒号前（「exact-match 命中数 / 20」→ exact_match）；无冒号取首个英文词；提不出回空串 / metric text → main dim id */
export function metricDimId(metric) {
  const head = String(metric ?? '').split(/[:：]/)[0].trim();
  const word = (head.match(/[A-Za-z][A-Za-z0-9_-]*/) ?? [])[0];
  return word ? word.toLowerCase().replace(/[-\s]+/g, '_') : '';
}
/** 约束句 → 维 id：首个英文词（「not-measured 不得计为通过」→ not_measured；「单次运行 <10 秒」→ 空）；提不出由调用方落 c1/c2/c3
 *  constraint → dim id: first ASCII word, else empty */
export function constraintDimId(c) {
  const m = /[A-Za-z][A-Za-z0-9_-]*/.exec(String(c ?? ''));
  return m ? m[0].toLowerCase().replace(/[-\s]+/g, '_') : '';
}
/** 维方向两层推断（子串词表双向误推——「秒级延迟预算内的吞吐」误 down、「违规数不得增加」误 up，改成 id 表 + 句义）
 *  层 1 · 已知维名表：id 命中即定方向（内置三维 + 常见质量 / 成本类维名），不看句子
 *  层 2 · 语义规则：id 不在表内才看约束句，先判 down 再判 up，不靠名词子串
 *    down：十否定词（不得 / 不许 / 不可 / 禁止 / 不应 / 不准 / 不允许 / 不能 / 勿 / 莫）+ 增加|上升|上涨|超过|高于|涨|超出|大于|多于（前接另一否定词则不算——双重否定）；裸「不上升|不上涨|不增加|不涨|不高于|不超过|不超出|不大于」（前接其余九否定词 则不算——双重否定）；「应为 0」（后不接数字或小数点）；≤ <= 不超过|不大于（前接其余九否定词 则不算——双重否定）小于 低于（前接十否定词 则不算）上限
 *    up：十否定词 + 下降|下跌|减少|低于|跌（前接另一否定词则不算——双重否定）；≥ >= 不低于 至少
 *  两层都不中 → 默认 up。每维记来源（已知维名表 / 语义规则 / 默认），stderr 点名让人审；
 *  命中双重否定（「不许不得超过 X」「禁止不得上升」）落默认 up 并标「默认（双重否定）」，提醒比「默认」更具体
 *  layer 2 · semantic rules: down = ten negation words (不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫) + (增加|上升|上涨|超过|高于|涨|超出|大于|多于) (not counted when preceded by another negation word — double negation) | bare 不(上升|上涨|增加|涨|高于|超过|超出|大于|多于) (not counted when preceded by the other nine — double negation) | 应为 0 (not followed by digit/dot) | ≤ <= 不超过|不大于 (not counted when preceded by the other nine — double negation) 小于 低于 (not preceded by the ten) 上限; up = ten negation words + (下降|下跌|减少|低于|跌) (not counted when preceded by another negation word — double negation) | ≥ >= 不低于 至少; sentences with double negation fall to default up and are tagged 默认（双重否定） */
export const KNOWN_DIM_DIR = {
  assert: 'up', length: 'up', accuracy: 'up', precision: 'up', recall: 'up', coverage: 'up', pass: 'up', passes: 'up', hit: 'up', hits: 'up', match: 'up',
  terms: 'down', not_measured: 'down', error: 'down', errors: 'down', fail: 'down', failure: 'down', failures: 'down', violation: 'down', violations: 'down',
  cost: 'down', latency: 'down', time: 'down', duration: 'down', regress: 'down',
};
/** 内置三维（尺子实量）：方向确定，不进「须人工核」提醒 / the three built-in ruler dims */
const BUILTIN_DIR = { assert: 'up', length: 'up', terms: 'down' };
/** 十否定词 × 变差词的字面组合；语义两可句见 02-loop §14 已知限制 / literal ten-negation × worsening-word combinations; ambiguous sentences are a known limit in 02-loop §14 */
const DOWN_SEMANTIC = /(?<!不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(增加|上升|上涨|超过|高于|涨|超出|大于|多于)|(?<!不许|不可|不应|不准|禁止|不允许|不能|勿|莫)不(上升|上涨|增加|涨|高于|超过|超出|大于|多于)|应为 ?0(?![.\d])|(≤|<=|(?<!不许|不可|不应|不准|禁止|不允许|不能|勿|莫)不超过|(?<!不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫|不)不大于|(?<!不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫|不)不超过|小于|(?<!不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫|不)低于|上限)/;
const UP_SEMANTIC = /(?<!不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(下降|下跌|减少|低于|跌)|(≥|>=|不低于|至少)/;
/** 双重否定（「不许不得超过 X」「禁止不得上升」）：两层都不中后单独判，只用于把默认来源标得更具体，不参与方向判定 / double negation: tags the default source only */
const DOUBLE_NEG = /(?<!不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(不得|不许|不可|禁止|不应|不准|不允许|不能|勿|莫)(增加|上升|上涨|超过|高于|涨|超出|大于|多于|下降|下跌|减少|低于|跌)|(?<!不许|不可|不应|不准|禁止|不允许|能|勿|莫)(不许|不可|禁止|不应|不准|不允许|不能|勿|莫)不(上升|上涨|增加|涨|高于|超过|超出|大于|多于)/;
/** 已知维名命中：先整 id 查（`not_measured` 命中自身），再按下划线分段逐段查（`cost_model` 命中 `cost`）；各段方向冲突取首命中段 / known-name hit: whole id first, then underscore tokens */
export function knownDimDir(id) {
  const key = String(id).toLowerCase();
  if (key in KNOWN_DIM_DIR) return KNOWN_DIM_DIR[key];
  for (const tok of key.split('_')) {
    if (tok in KNOWN_DIM_DIR) return KNOWN_DIM_DIR[tok];
  }
  return undefined;
}
/** 约束句 → { dir, source }：层 1 已知维名表 → 层 2 语义规则 → 默认（双重否定另标）/ constraint → direction and which layer decided */
export function constraintDir(id, sentence) {
  const known = knownDimDir(id);
  if (known !== undefined) return { dir: known, source: '已知维名表' };
  if (DOWN_SEMANTIC.test(sentence)) return { dir: 'down', source: '语义规则' };
  if (UP_SEMANTIC.test(sentence)) return { dir: 'up', source: '语义规则' };
  return { dir: 'up', source: DOUBLE_NEG.test(sentence) ? '默认（双重否定）' : '默认' };
}

/** 卡 → 预填：goal / dims / runner.cmd / points 四项；推不出的留「待 Agent 填」占位与提示 / derive skeleton prefills from card */
export function prefillFromCard(card, dimsArg) {
  // goal：原文即占位，缺了明示
  const goal = card.goal ?? '（待 Agent 填：读目标卡 goal）';
  if (!dimsArg && !card.metric) die(2, '--from-card 缺 metric（主维从 metric 推；--dims 显式给则免）');
  const metric = String(card.metric ?? '');
  const metricId = metricDimId(metric) || 'main';
  const dims = [];
  const used = new Set();
  const sources = []; // 与 dims 对位：方向来源（已知维名表 / 语义规则 / 默认），stderr 点名用
  // 同名撞车加序号时，带序号的 id（如 time_2）已不在已知表内——按原 id 的已知方向沿用，来源照原 id 记
  const push = (id, dir, source, knownFrom = id) => {
    let unique = id;
    for (let k = 2; used.has(unique); k += 1) unique = `${id}_${k}`; // 主维与约束维同名 / 约束维互相撞 → 加序号
    used.add(unique);
    const knownDir = knownDimDir(knownFrom);
    dims.push({ id: unique, dir: knownDir ?? dir, box: UNBOUNDED_BOX });
    sources.push(knownDir !== undefined ? '已知维名表' : source);
  };
  const constraints = Array.isArray(card.constraints) ? card.constraints : [];
  // dims：--dims 显式给即优先（卡只填 goal/points，不再叠约束维）；没给才从卡推——metric 主维一维，constraints 每条一维。
  // 方向：id 在已知维名表 → 表定；否则 metric 主维按 up，约束维按句义（constraintDir）
  if (dimsArg) for (const id of dimsArg) push(id, 'up', '默认');
  else {
    push(metricId, 'up', '默认');
    constraints.forEach((c, i) => {
      const id = constraintDimId(c) || `c${i + 1}`;
      const { dir, source } = constraintDir(id, c);
      push(id, dir, source);
    });
  }
  const dimSummary = dims.map((d, i) => `${d.id}(${d.dir})`).join(', ');
  // points：前 3 条约束各一候选；不足 3 条按 metric 补。id 用 r0-<n>（r<轮>-<序>）
  const changes = constraints.slice(0, 3).map((c) => `按约束「${c.slice(0, 20)}」补 ${metricId}`);
  for (let k = changes.length; k < 3; k += 1) changes.push(`按 metric「${metric.slice(0, 20)}」推进主维 ${metricId}（候选 ${k + 1}）`);
  const points = changes.map((change, i) => ({ id: `r0-${i + 1}`, change }));
  // runner：含「回流 / 语料 / 逐题」→ 提示文案；否则占位——执行者命令须照 §3 写，机器不代写。
  // 值含双引号时改用单引号包裹，保证 `sh -c` 可跑、rc=0（骨架可跑判据）
  const feedback = String(card.feedback ?? '');
  const hint = feedback
    ? `待 Agent 填 runner：卡 feedback 说『${feedback}』，照 templates/release-plan.md §3 写执行者命令`
    : '待 Agent 填 runner：卡无 feedback，照 templates/release-plan.md §3 写执行者命令';
  const runnerCmd = hint.includes('"') ? `echo '${hint}'` : `echo "${hint}"`;
  return { goal, dims, runnerCmd, points, dimSummary, sources };
}

// ---------- plan init --from-ledger：台账 → 骨架预填（解析/校验/lint 全走 lib/ledger.mjs） ----------
// 台账根键 / 条目键闭集（validateLedger 只保留这些；闭集外的键属「未吸收键」，stderr 逐一点名，不静默丢）
const LEDGER_ROOT_KEYS = ['schema', 'rp', 'entries'];
const LEDGER_ENTRY_KEYS = ['id', 'task', 'check', 'boundary', 'deps', 'kind', 'tri_state', 'status'];
// 六态中视为「已完成」的状态：不进首批 points（未开工 / 施工 / 待审 / FAIL 仍属未完成候选）
const LEDGER_DONE_STATUSES = new Set(['PASS', '收口']);

/** 台账 → 预填：goal / target / dims / runner / points 五项 + 可追溯登记 sources。
 *  口径对齐 T8 与判据 16③：无依赖且未开工条目 → 首批 points；boundary 并集 → target；
 *  metric ∩ 可复算条目 → dims 候选（复用 metricDimId / constraintDimId / constraintDir）；
 *  台账无来源的项（goal / runner / policy）留「待 Agent 填」占位，不计已填。 */
export function prefillFromLedger(raw, ledger, dimsArg) {
  // 未吸收键点名：根闭集外键 + 条目闭集外键（B1 method / criterion / witness、feedback 等）
  const unknownRoot = Object.keys(isObj(raw) ? raw : {}).filter((k) => !LEDGER_ROOT_KEYS.includes(k));
  const unknownEntry = [];
  for (const e of (isObj(raw) && Array.isArray(raw.entries) ? raw.entries : [])) {
    if (!isObj(e)) continue;
    for (const k of Object.keys(e)) if (!LEDGER_ENTRY_KEYS.includes(k)) unknownEntry.push({ id: typeof e.id === 'string' ? e.id : '?', key: k });
  }
  // target：条目 boundary 并集（去重保序；空串不并）。lint 已拒空边界，合规台账各条非空。
  const target = [];
  for (const e of ledger.entries) {
    for (const b of e.boundary) {
      if (typeof b === 'string' && b.trim() !== '' && !target.includes(b)) target.push(b);
    }
  }
  // dims：--dims 显式给即优先（台账只填 goal/points/target）；否则 metric ∩ 可复算条目各推一维。
  const dims = []; const dimSources = []; const dimFrom = []; const used = new Set();
  const pushDim = (id, dir, source, from) => {
    let unique = id;
    for (let k = 2; used.has(unique); k += 1) unique = `${id}_${k}`; // 主维与约束维同名撞 → 加序号（同族 prefillFromCard）
    used.add(unique);
    const knownDir = knownDimDir(id);
    dims.push({ id: unique, dir: knownDir ?? dir, box: UNBOUNDED_BOX });
    dimSources.push(knownDir !== undefined ? '已知维名表' : source);
    dimFrom.push({ id: unique, from });
  };
  if (dimsArg) {
    for (const id of dimsArg) pushDim(id, 'up', '默认', '--dims 显式给（台账不推 dims）');
  } else {
    for (const e of ledger.entries) {
      if (e.kind !== 'metric' || e.tri_state !== '可复算') continue;
      const id = metricDimId(e.task) || 'main';
      const { dir, source } = constraintDir(id, e.task);
      pushDim(id, dir, source, `条目 ${e.id} task（kind=metric, tri_state=可复算）`);
    }
  }
  if (dims.length === 0) die(2, 'plan init 缺 --dims：台账无 metric 可复算条目可推维度（维度与范围盒由人定，工具不代填）');
  // points：无依赖且未开工条目 → 首批；change = 「推进台账条目 <id>」（T8 注意：台账条目 ≠ 候选点，V1 映射 change 此式）
  const points = []; const pointFrom = [];
  for (const e of ledger.entries) {
    if (e.deps.length > 0) continue;
    if (LEDGER_DONE_STATUSES.has(e.status)) continue;
    const id = `r0-${points.length + 1}`;
    points.push({ id, change: `推进台账条目 ${e.id}：${e.task}`, ledger_item: e.id });
    pointFrom.push({ id, ledger_item: e.id, from: `条目 ${e.id} task；无依赖且未开工（status=${e.status ?? '缺'}）` });
  }
  if (points.length === 0) die(2, '台账无首批候选点：条目均有依赖或已完成（缺无依赖未开工条目）');
  const goal = '（待 Agent 填：台账无 goal 汇总字段，由人据条目 task 归纳）';
  const runnerHint = '待 Agent 填 runner：台账无执行者命令字段，照 templates/release-plan.md §3 写执行者命令';
  const runnerCmd = runnerHint.includes('"') ? `echo '${runnerHint}'` : `echo "${runnerHint}"`;
  const dimSummary = dims.map((d) => `${d.id}(${d.dir})`).join(', ');
  const sources = {
    goal: { filled: false, from: '未填（待 Agent 填：台账无 goal 字段）' },
    target: { filled: target.length > 0, from: 'entries[*].boundary 并集（去重保序）', entries: ledger.entries.map((e) => e.id) },
    runner: { filled: false, from: '未填（待 Agent 填：台账无 runner 命令字段）' },
    policy: { filled: false, from: '工具缺省档（非台账来源；planInit 既有 policy 默认值，不计已填）' },
    dims: dimFrom,
    points: pointFrom,
  };
  return { goal, dims, runnerCmd, points, dimSummary, sources, unknownRoot, unknownEntry, target };
}
export function planInit(opts) {
  // ---- --from-ledger：台账 parse/validate/lint 全走 lib/ledger.mjs（不自写第二套解析/校验） ----
  let ledgerPre = null;
  let ledgerPath = null;
  const failInit = (code, msg) => {
    if (opts.json) emitEnvelope(envelope(false, code, { plan_op: 'plan init --from-ledger', ledger: ledgerPath ?? null }, [msg]), { json: true });
    else die(code, msg);
    return code;
  };
  // --from-card：给了卡且没给 --dims → dims 从卡推，--dims 不再必填；两者都给 → --dims 优先，卡只填 goal/points
  let card = null;
  const cardPath = opts.fromCard !== undefined ? resolve(opts.fromCard) : null;
  if (cardPath) {
    if (!existsSync(cardPath)) die(2, `缺文件：${cardPath}`);
    card = parseGoalCard(readFileSync(cardPath, 'utf8'), cardPath);
  }
  // 冲突判断同其余 ledger 失败路径走 failInit——--json 下出四键信封，非 --json 人读口径不变
  if (card && opts.fromLedger) return failInit(2, '--from-card 与 --from-ledger 同给：二选一（不静默后者赢）');
  const dimsArg = opts.dims === undefined ? null : opts.dims.split(',').map((s) => s.trim()).filter(Boolean);
  if (dimsArg && dimsArg.length === 0) die(2, '--dims 解析为空');
  if (opts.fromLedger) {
    if (opts.ledger !== undefined && opts.ledger !== null) {
      ledgerPath = resolve(opts.ledger);
      if (!existsSync(ledgerPath)) return failInit(2, `plan init --from-ledger 缺台账：${ledgerPath}`);
    } else {
      // 缺省解析：<state-dir>/ledger.json 先取；缺件再回落仓内样台账 toy/ledger.json（dogfood 裸跑须拿到合规台账）
      const candidates = [join(opts.stateDir, 'ledger.json'), join(opts.repo ?? REPO_ROOT, 'toy', 'ledger.json')];
      ledgerPath = candidates.find((p) => existsSync(p)) ?? null;
      if (ledgerPath === null) return failInit(2, `plan init --from-ledger 缺台账：<state-dir>/ledger.json 与仓内 toy/ledger.json 均不存在（显式 --ledger <path> 或放合规样台账）`);
    }
    let raw = null; let ledger = null;
    try {
      raw = parseLedger(ledgerPath);
      ledger = validateLedger(raw);
    } catch (e) {
      if (!(e instanceof Fatal)) throw e;
      return failInit(2, e.message);
    }
    const lint = lintLedger(ledger);
    if (lint.problems.length > 0) {
      const msgs = lint.problems.map((p) => `${p.id}：${p.message}`);
      return failInit(3, `台账 lint 拒收（rc=3）：${msgs.join('；')}`);
    }
    try {
      ledgerPre = prefillFromLedger(raw, ledger, dimsArg);
    } catch (e) {
      if (!(e instanceof Fatal)) throw e;
      return failInit(e.code, e.message);
    }
  }
  if (!dimsArg && !card && !ledgerPre) die(2, 'plan init 缺 --dims（如 --dims assert,length,terms）；维度与范围盒由人定，工具不代填');
  const pre = card ? prefillFromCard(card, dimsArg) : ledgerPre;
  const dims = pre ? pre.dims.map((d) => d.id) : dimsArg;
  // 维方向缺省：内置三维 assert/length 越「多」越优 → up；terms（违例行数）越少越优 → down。
  // 其他维名不猜方向、仍按 up，但结束时 stderr 点名提醒人工核——静默 up 会让外仓 down 维反向优化
  const unknown = dims.filter((id) => !(id in BUILTIN_DIR));
  const repoRoot = opts.repo ?? REPO_ROOT;
  // external 尺子：`--ruler-cmd` 显式给才进 external 模式；不给维持内置尺子，骨架逐字段不变。
  // 整串白名单**前置于**尺子脏闸（I-1）：脏 cmd（注入面）时先报注入而非尺子脏——脏闸 rc=3 会把一条含 `; touch` 的命令
  // 报成「先提交尺子」，读者去提交、下一轮才见真因。元字符 / 嵌套解释器在 loadPlan 同口径拒，plan init 写前不得放行。
  if (opts.rulerCmd !== undefined) {
    const unsafe = assertRulerCmdSafe(opts.rulerCmd, '--ruler-cmd');
    if (unsafe !== null) die(2, unsafe);
  }
  // 尺子脏闸（rc=3）：下方 builtinRulerSha 取 HEAD 里那把尺子——工作区的未提交改动不进读数，
  // 不拦就是「拿旧尺算新树」，plan 冻结值与磁盘新尺脱节而 verify 不告警。
  // plan init **无条件强判**（它要冻结尺子）；external 尺子首路径 token 并入待检集合；两份根都查。
  assertRulersClean([REPO_ROOT, repoRoot], 'plan init', [externalRulerPath(opts.rulerCmd)], opts.allowDirtyRulers);
  // 先验 tracked（ls-files 以 index 为准）、再取 HEAD blob 做 plan 冻结值；任一不合 rc=2，不出 plan
  let extRuler = null;
  if (opts.rulerCmd !== undefined) {
    const path = externalRulerPath(opts.rulerCmd);
    if (path === null) die(2, `external 尺子须 tracked：--ruler-cmd "${opts.rulerCmd}" 解析不出仓内相对路径 token（须形如 "node tools/ext.mjs"，不得为绝对路径或含 ..）`);
    let tracked = false;
    try { execFileSync('git', ['-C', repoRoot, 'ls-files', '--error-unmatch', '--', path], { stdio: ['pipe', 'pipe', 'pipe'] }); tracked = true; } catch { tracked = false; }
    if (!tracked) die(2, `external 尺子须 tracked：${path} 不在 ${repoRoot} 的 git index（git add 后再 plan init；仓外尺子不合契约）`);
    const head = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const h = frozenRulerHash(repoRoot, head, path);
    if (h === null) die(2, `external 尺子须 tracked：${path} 在 HEAD 无 blob（已 git add 未 commit？先 commit 再 plan init）`);
    extRuler = { path, hash: h };
  }
  // 内置尺子冻结口径：取 **HEAD 里那把尺子的文件内容 sha256**（treeFileSha，与工作区 fileSha256 同式）——
  //    与 ⑱ 比候选树 blob、⑨/⑯ 在候选树里跑的那把同源。工作区的脏改动不进候选树（worktree 从 commit 检出），
  //    冻工作区字节会让「plan init → run → verify」在尺子有未提交改动的仓里必红。HEAD 取不到 / 文件未跟踪才回落
  //    工作区文件；两者都取不到即空串（下方出警告，verify 的 items/ruler 闸会点名）。
  //  **根 = repoRoot（`--repo` 目标仓），与 base_sha 同源**：base_sha 取自同一个 repoRoot 的 HEAD，尺子冻结值若取
  //    REPO_ROOT（ratchet 自身）的 HEAD 就与 plan 其余字段不同根——跨仓时 ⑱ 去目标仓取候选 blob，却拿本仓 sha 比，
  //    永远比得上（或永远 null），尺子被换也无痕。未给 `--repo` 时 repoRoot === REPO_ROOT，行为不变。
  let headSha = null;
  try { headSha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { headSha = null; }
  const builtinRulerSha = (rel) => (headSha ? treeFileSha(repoRoot, headSha, rel) : null) ?? fileSha256(join(repoRoot, rel));
  const ledgerTarget = ledgerPre ? ledgerPre.target : ['handbook/*.md'];
  const skeleton = {
    target: ledgerTarget,
    goal: pre ? pre.goal : '（由人填写）',
    base_sha: execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
    epoch: 1,
    ruler_version: 1,
    dims: pre ? pre.dims : dims.map((id) => ({ id, dir: BUILTIN_DIR[id] ?? 'up', box: UNBOUNDED_BOX })),
    ruler: extRuler
      ? { external: true, cmd: opts.rulerCmd, items_sha256: extRuler.hash, scorer_sha256: extRuler.hash }
      : { cmd: BUILTIN_RULER_CMD, items_sha256: builtinRulerSha('tools/check-assert.mjs'), scorer_sha256: builtinRulerSha('tools/check-terms.mjs') },
    runner: { cmd: pre ? pre.runnerCmd : 'echo runner-cmd-由人填写' },
    // ledger_item 不进 plan.json：plan.schema.json 点条目闭集只认 id/change/claim/dims（schema 冻结零改动）；
    // 点 → 台账条目映射落 sidecar <state-dir>/points-ledger.json，run 时读它注入 RATCHET_LEDGER_ITEM。
    points: pre ? pre.points.map((p) => { const { ledger_item, ...rest } = p; return rest; }) : [],
    policy: { max_points: 3, max_not_measured: 0, stop_after_stale: 3, stop_after_all_undecidable: 3, stop_after_regress: 2, max_rounds: 6, max_wall_seconds: 3600, max_cost_usd: 5 },
  };
  // 输出缺省住 state-dir（运行时状态不住仓内）；--out 显式给仍可覆盖
  const out = opts.out ?? join(opts.stateDir, 'plan.json');
  // --out 不得指向台账源 / 目标卡本身——骨架落盘会覆写源件。同路径即 failInit(2) 拒，
  // --json 下出四键信封点名，非 --json 人读不变；源台账 / 卡不被触碰。缺省 --out=state-dir/plan.json 不受影响。
  if (opts.fromLedger && ledgerPath && resolve(out) === resolve(ledgerPath)) {
    return failInit(2, `plan init 拒：--out 指向台账源 ${ledgerPath}（骨架不得覆写台账；换 --out 路径或用缺省 <state-dir>/plan.json）`);
  }
  if (cardPath && resolve(out) === resolve(cardPath)) {
    return failInit(2, `plan init 拒：--out 指向目标卡 ${cardPath}（骨架不得覆写目标卡；换 --out 路径或用缺省 <state-dir>/plan.json）`);
  }
  // 落盘前存在性守卫——目标 plan.json（或 --from-ledger 的 sidecar points-ledger.json）已存在即拒（rc=2，
  // 人话首行点名既有件）；不静默覆盖、不写半态、不删既有件（mkdir/write 之前检查，既有件原样保留）。
  if (existsSync(out)) {
    return failInit(2, `plan init 拒：既有 plan 已存在 ${out}（不静默覆盖、不写半态；换 --out/--state-dir 或先人工处置既有件）`);
  }
  if (ledgerPre) {
    const sidecarOut = join(opts.stateDir, 'points-ledger.json');
    if (existsSync(sidecarOut)) {
      return failInit(2, `plan init 拒：既有 sidecar 已存在 ${sidecarOut}（不静默覆盖、不写半态；换 --state-dir 或先人工处置既有件）`);
    }
  }
  // state-dir 与 --out 指向不同目录时，两边目录都先递归建——sidecar 住 state-dir（与 run --state-dir 同源），
  // 不随 --out 漂；先建目录再落盘，杜绝「plan.json 已写、sidecar ENOENT 缺失」的半完成态。
  mkdirSync(opts.stateDir, { recursive: true });
  mkdirSync(dirname(out), { recursive: true });
  // 点 → 台账条目 sidecar（仅 --from-ledger 写）；schema 闭集外键不进 plan.json，映射留此件供 runner env 注入。
  // 先写 sidecar 再写 plan.json：任一件写盘失败即回滚已落的正式件并走 Fatal 人话，不留半件。
  let pointsLedgerPath = null;
  try {
    if (ledgerPre) {
      pointsLedgerPath = join(opts.stateDir, 'points-ledger.json');
      // sidecar 记 plan 指纹 plan_sha256（plan.json 落盘字节 sha）；run 读时比对，
      // 不匹配即旧映射错配——ledger_item 置空并 stderr 点名，不按旧映射注入。
      const planBytes = JSON.stringify(skeleton, null, 2) + '\n';
      writeAtomic(pointsLedgerPath, JSON.stringify({ schema: 'points-ledger/v1', plan_sha256: sha256(planBytes), points: ledgerPre.points.map((p) => ({ id: p.id, ledger_item: p.ledger_item })) }, null, 2) + '\n');
      writeAtomic(out, planBytes);
    } else {
      writeAtomic(out, JSON.stringify(skeleton, null, 2) + '\n');
    }
  } catch (e) {
    for (const f of [pointsLedgerPath, out]) {
      if (f && existsSync(f)) { try { unlinkSync(f); } catch { /* 回滚尽力而为 */ } }
    }
    // 回滚块走 failInit 而非裸 die——--json 下落盘失败也出四键信封，非 --json 人读口径不变；不留半件。
    return failInit(2, `plan init 落盘失败：${e.path ?? out}（${e.code ?? e.name ?? 'ERR'}：${String(e.message ?? e).split('\n')[0]}）——目录已建、未留半件；修权限/路径后重跑`);
  }
  const emptyRuler = skeleton.ruler.items_sha256 === '' || skeleton.ruler.scorer_sha256 === '';
  if (ledgerPre) {
    // 台账预填：六项来源逐项登记（goal/target/runner/policy/dims/points）；无来源项不计已填
    if (!opts.json) {
      console.log(`骨架已写 ${out}：target=[${ledgerTarget.join(', ')}]；dims ${dims.join(',')}；goal/runner 待 Agent 填项已标注`);
    }
    console.error(`预填（台账）：goal=待 Agent 填 · target=[${ledgerTarget.join(', ')}] · dims=[${pre.dimSummary}] · points=${pre.points.length} 候选 · runner=待 Agent 填（${opts.dims ? 'dims 取自 --dims，台账只填 goal/points/target' : 'dims 由 metric 可复算条目推'}）`);
    for (const d of pre.dims) if (!(d.id in BUILTIN_DIR)) console.error(`提醒：\`${d.id}\` 方向按 ${d.dir} 预填（${pre.sources.dims[pre.dims.indexOf(d)].from}），须人工核`);
    for (const k of ledgerPre.unknownRoot) console.error(`未吸收键：台账根键 "${k}" 未进骨架（去人 / Agent 处置，不静默丢）`);
    for (const u of ledgerPre.unknownEntry) console.error(`未吸收键：条目 ${u.id} 键 "${u.key}" 未进骨架（去人 / Agent 处置，不静默丢）`);
  } else if (pre) {
    // 预填来源逐项列出（stderr），让人审：哪些是机器推的、哪些待 Agent 填
    const cardPath = resolve(opts.fromCard);
    if (!opts.json) {
      console.log(`骨架已写 ${out}：dims ${dims.join(',')}；goal/dims/points 已从 ${cardPath} 预填，runner 待 Agent 填`);
    }
    console.error(`预填：goal=${pre.goal} · dims=[${pre.dimSummary}] · points=${pre.points.length} 候选 · runner=待 Agent 填（${opts.dims ? 'dims 取自 --dims，卡只填 goal/points' : 'dims 由 metric + constraints 推'}）`);
    // 方向来源逐维点名（已知维名表 / 语义规则 / 默认）；内置三维尺子实量、方向确定，不提醒
    for (const d of pre.dims) if (!(d.id in BUILTIN_DIR)) console.error(`提醒：\`${d.id}\` 方向按 ${d.dir} 预填（${pre.sources[pre.dims.indexOf(d)]}），须人工核`);
  } else {
    if (!opts.json) {
      console.log(`骨架已写 ${out}：dims ${dims.join(',')}；宪法六项（goal · dims 含 box · ruler · runner · policy）只有人能改——goal 待填，dims 的 box 已给「不限」须人定，runner 待填，ruler / policy 为工具预填值须人核；另 target（改动面）与 points（首批候选）待人填，工具不代填`);
    }
  }
  if (extRuler && !opts.json) {
    console.log(`external 尺子：${extRuler.path}（HEAD blob 冻结 items_sha256=scorer_sha256=${extRuler.hash.slice(0, 12)}…）；measureAll 在 worktree cwd 跑 "${opts.rulerCmd}"`);
  }
  if (emptyRuler) console.error('警告：tools/check-assert.mjs 或 tools/check-terms.mjs 不在仓，尺子 hash 留空——verify 的 items/ruler 闸将空转');
  for (const id of unknown) if (!pre) console.error(`提醒：\`${id}\` 方向按 up 缺省，须人工核（内置只识 assert/length→up、terms→down；不猜外维）`);
  // --json 信封 {ok, code, data, errors}：stdout 恰一行；人读提醒走 stderr。非 --json 维持既有 console.log 文案（不破坏 --from-card/裸跑消费者，不向 stderr 叠信封人读块）
  if (opts.json && !opts.fromLedger) {
    const data = {
      plan_op: pre ? 'plan init --from-card' : 'plan init --dims',
      plan: out,
      goal: skeleton.goal,
      target: skeleton.target,
      dims: skeleton.dims,
      points: skeleton.points,
    };
    emitEnvelope(envelope(true, EXIT.OK, data, []), { json: opts.json });
  } else if (opts.fromLedger && opts.json) {
    const data = {
      plan_op: 'plan init --from-ledger',
      plan: out,
      ledger: ledgerPath,
      ledger_sha256: ledgerFileSha(ledgerPath),
      goal: skeleton.goal,
      target: skeleton.target,
      dims: skeleton.dims,
      points: skeleton.points,
      sources: ledgerPre.sources,
      unabsorbed: { root: ledgerPre.unknownRoot, entries: ledgerPre.unknownEntry },
    };
    emitEnvelope(envelope(true, EXIT.OK, data, []), { json: opts.json });
  }
  return 0;
}

// ---------- 判分：从尺子取三维读数 ----------
/** 尺子输出 → 逐维有限数。`typeof !== 'number' || !isFinite`（含 "NaN" / "abc" / null / 缺键）一律 die(2)——
 *  原 `Number(out[d.id] ?? 0)` 把 "NaN" 洗成 NaN（IEEE-754 比较恒假 → 越过支配与 box 闸判 frontier 并回流）、
 *  把 null 洗成 0（误计 regress）。内置与 external 两分支同过此闸（防内置尺子坏输出）。 */
function coerceStates(out, dims, what) {
  const states = {};
  for (const d of dims) {
    const v = out?.[d.id];
    if (typeof v !== 'number' || !Number.isFinite(v)) die(2, `${what}：维 ${d.id} 读数非有限数（现 ${JSON.stringify(v)}）——尺子输出须为 JSON number`);
    states[d.id] = v;
  }
  return states;
}
function measureAll(plan, workdir) {
  // 外部尺子：plan.ruler.cmd 出一行 JSON（键 = dims[].id），cwd=worktree——对外仓跑时用调用方自己的尺子
  // 例："python3 tools/measure.py handbook/01-ruler.md" → {"assert_per_k":35.6,"source_rate":0.75,"stale_refs":4}
  // cmd 仍经 sh -c：external 尺子命令是产品既定契约（x-author: human，plan 冻结 hash；plan init 侧 externalRulerPath 白名单）
  if (plan.ruler?.external) {
    const out = JSON.parse(execFileSync('sh', ['-c', plan.ruler.cmd], { encoding: 'utf8', cwd: workdir, stdio: ['pipe', 'pipe', 'pipe'] }));
    return coerceStates(out, plan.dims, 'measureAll');
  }
  // 内置尺子（ratchet 自身）：三维 assert/terms/length，与 tools/check-*.mjs 同源。
  // 两把尺子改 execFileSync 数组传参（不经 sh -c）：ruler.file 已过 loadPlan 白名单，数组形态再不给 shell 解释机会
  const file = plan.ruler.file ?? 'handbook/01-ruler.md';
  const run = (script) => JSON.parse(execFileSync(process.execPath, [script, '--json', file], { encoding: 'utf8', cwd: workdir, stdio: ['pipe', 'pipe', 'pipe'] }));
  const a = run('tools/check-assert.mjs');
  const t = run('tools/check-terms.mjs');
  const lines = readFileSync(join(workdir, file), 'utf8').split('\n').length - 1;
  const raw = { assert: a?.assert, length: lines, terms: t?.terms };
  // 三维全验（返回形态与改前同：三维全集，不按 plan.dims 裁）——任一非有限数即 die，防内置尺子坏输出回流
  coerceStates(raw, Object.keys(raw).map((id) => ({ id })), 'measureAll');
  coerceStates(raw, plan.dims, 'measureAll');
  return raw;
}

/** 无前沿档案时建最小档案（baseline=P0 实测读数）；已有则原样返回——空转闸与 runner 失败首轮共用
 *  create a minimal frontier archive if absent; return the (existing or new) archive */
function ensureMinimalFrontier(plan, stateDir, baseStates) {
  const fp = join(stateDir, 'frontier.json');
  if (existsSync(fp)) return loadFrontier(fp);
  const f = {
    epoch: plan.epoch, ruler_version: plan.ruler_version,
    baseline: { id: 'P0', states: baseStates },
    points: [], dominated: [], plan_status: 'running',
    counters: { stale: 0, regress: 0, undecidable: 0, rounds: 0 },
  };
  writeAtomic(fp, JSON.stringify(f, null, 2) + '\n');
  return f;
}

/** plan.target 项按 <sha> 树展开成具体文件路径：target 兼两义——三查白名单（glob 匹配语义，不展开）
 *  与检出集（须具体路径）。原实现把 glob 字面量当路径喂 `git show <sha>:handbook/*.md`，git 对尾部 `/*`
 *  不报错而回 0 字节：写出一份**名为「handbook/*.md」的空文件**，01-ruler.md 根本没检出 → measureAll ENOENT
 *  → measureTree null → 任何回执（含诚实 frontier）verify 必红「候选树取不到」。plan init 骨架缺省即 `handbook/*.md`，
 *  按骨架跑的用户必撞；语料全靠手写具体路径绕开才没暴露。
 *  `git ls-tree` 不展开 glob（字面 `*` 回空、`:(glob)` magic 不支持），故整树列名后按 matchGlob 过滤——
 *  与 baseline-check 三查同一 glob 语义（`*` 不跨 `/`、`**` 跨），两义一口径。无命中的项原样当路径（具体文件
 *  或尚不存在——后者由 git show 抛错落 null，与旧行为一致）。去重：混合具体路径 + 覆盖它的 glob 不重复检出。
 *  expand plan.target globs against the <sha> tree into concrete deduped paths */
export function expandTargets(plan, repoRoot, sha) {
  let names;
  try {
    names = execFileSync('git', ['-C', repoRoot, 'ls-tree', '-r', '--name-only', sha], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    // commit 取不到：交调用方按既有口径处理（measureTree 落 null；baselineStates 由 git show 点名）
    names = null;
  }
  const out = [];
  const seen = new Set();
  const push = (p) => { if (!seen.has(p)) { seen.add(p); out.push(p); } };
  for (const pat of plan.target) {
    const hits = names === null ? [] : names.filter((n) => matchGlob(n, [pat]));
    if (hits.length > 0) hits.forEach(push);
    else {
      try {
        execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${sha}:${pat}`], { stdio: ['pipe', 'pipe', 'pipe'] });
        push(pat);
      } catch { /* 目标树无此字面路径（如基线中尚未新建的文件）：不进检出集 */ }
    }
  }
  return out;
}

/** 把 <sha> 内的 target + 尺子本体检出到临时目录跑 measureAll——读数锚在 git 对象库，调用方改工作区不影响
 *  内置尺子相对 cwd 跑，须一并检出两把 check-*.mjs；external 尺子 tracked 在仓内，同法。任一 git show 失败返回 null。
 *  target 先经 expandTargets 展开：glob 不再当路径。 measure a tree straight from the object store; null if any path is unresolvable */
function measureTree(plan, repoRoot, sha) {
  const tmp = mkdtempSync(join(tmpdir(), 'ratchet-tree-'));
  try {
    if (plan.ruler?.external) {
      // external 尺子可 import 同目录兄弟辅助模块：按对象库导出该 commit 完整 tracked 树（不读宿主未提交字节）
      const tarFile = join(tmp, '.checkout.tar');
      execFileSync('git', ['-C', repoRoot, 'archive', '--format=tar', '-o', tarFile, sha],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      execFileSync('tar', ['-xf', tarFile, '-C', tmp], { stdio: ['pipe', 'pipe', 'pipe'] });
      unlinkSync(tarFile);
    } else {
      const files = expandTargets(plan, repoRoot, sha);
      for (const t of ['tools/check-assert.mjs', 'tools/check-terms.mjs']) if (!files.includes(t)) files.push(t);
      for (const t of files) {
        const abs = join(tmp, t);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, execFileSync('git', ['-C', repoRoot, 'show', `${sha}:${t}`],
          { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }));
      }
    }
    return measureAll(plan, tmp);
  } catch {
    return null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** 基线 terms 维词表（子进程隔离）：取 base_sha 树内 tools/check-terms.mjs，在独立 node 子进程调 countTermLines 并把数值写临时结果文件；
 *  宿主 execFileSync 只读结果文件（尺内 console.log 不污染宿主 stdout）；尺内 process.exit(0) 致无结果文件时 die(3, 'E-ruler: ...')；finally 清临时目录。 */
async function loadBaselineTermsRuler(repoRoot, baseSha, content) {
  const tmp = mkdtempSync(join(tmpdir(), 'ratchet-base-terms-'));
  try {
    const p = join(tmp, 'check-terms.mjs');
    const worker = join(tmp, 'worker.mjs');
    const resultFile = join(tmp, 'result.json');
    const inputFile = join(tmp, 'input.txt');
    writeFileSync(p, execFileSync('git', ['-C', repoRoot, 'show', `${baseSha}:tools/check-terms.mjs`], { stdio: ['pipe', 'pipe', 'pipe'] }));
    writeFileSync(inputFile, content, 'utf8');
    writeFileSync(worker, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "import { pathToFileURL } from 'node:url';",
      'const mod = await import(pathToFileURL(process.argv[2]).href);',
      "if (typeof mod?.countTermLines !== 'function') throw new Error('缺少导出 countTermLines');",
      "const n = mod.countTermLines(readFileSync(process.argv[3], 'utf8'));",
      "writeFileSync(process.argv[4], JSON.stringify({ n }));",
      '',
    ].join('\n'));
    execFileSync(process.execPath, [worker, p, inputFile, resultFile], { stdio: ['pipe', 'pipe', 'pipe'] });
    const n = JSON.parse(readFileSync(resultFile, 'utf8'))?.n;
    if (typeof n !== 'number' || !Number.isFinite(n)) die(3, `E-ruler: 基线 terms 尺返回非有限数（${baseSha}:tools/check-terms.mjs，n=${JSON.stringify(n)}）`);
    return n;
  } catch (e) {
    if (e instanceof Fatal) throw e;
    die(3, `E-ruler: 无法加载或执行 ${baseSha}:tools/check-terms.mjs（${e.code ?? e.name ?? 'ERR'}：${String(e.message ?? e).split('\n')[0]}）`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** 无 frontier 时按 plan.base_sha 用 git show 实测基线三维（替代原硬编码基线 {3,113,4}）/ measure baseline from base_sha
 *  async：terms 维用目标仓 base_sha 树内的 countTermLines（见 loadBaselineTermsRuler）；尺子坏了出 `E-ruler:` + rc=3。 */
async function baselineStates(plan, repoRoot) {
  // 外部尺子：把 base_sha 完整 tracked 树自 git 对象库导出到临时目录（git archive + tar 解包），在临时 cwd 跑 ruler.cmd。
  // 全树导出使 external 尺子可 import 同目录兄弟辅助模块；从 base_sha 对象库取，不读宿主未提交字节。
  if (plan.ruler?.external) {
    const tmp = mkdtempSync(join(tmpdir(), 'ratchet-base-'));
    try {
      const tarFile = join(tmp, '.checkout.tar');
      execFileSync('git', ['-C', repoRoot, 'archive', '--format=tar', '-o', tarFile, plan.base_sha],
        { stdio: ['pipe', 'pipe', 'pipe'] });
      execFileSync('tar', ['-xf', tarFile, '-C', tmp], { stdio: ['pipe', 'pipe', 'pipe'] });
      unlinkSync(tarFile);
      const out = JSON.parse(execFileSync('sh', ['-c', plan.ruler.cmd], { encoding: 'utf8', cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] }));
      // 读数闸：非有限数即 die(2)「读数非有限数」——Fatal 须穿过下方 catch 原样上抛，不被改写成「基线实测失败」
      return coerceStates(out, plan.dims, 'baselineStates');
    } catch (e) {
      if (e instanceof Fatal) throw e;
      const tail = String(e.stderr ?? '').trim().split('\n').map((s) => s.trim()).filter(Boolean).slice(-3).join(' | ');
      die(2, `基线实测失败（外部尺子）：${e.message?.split('\n')[0] ?? e}${tail ? `；stderr 末行：${tail}` : ''}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  const file = plan.ruler.file ?? 'handbook/01-ruler.md';
  let content;
  try {
    content = execFileSync('git', ['-C', repoRoot, 'show', `${plan.base_sha}:${file}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    die(2, `基线实测失败：git show ${plan.base_sha}:${file} 取不到——base_sha 无效或目标文件在基线不存在`);
  }
  const lines = content.split('\n').length - 1;
  // assert 维词表与 tools/check-assert.mjs 的 MODALS 逐字同表（不 import：动 check-assert.mjs 即换尺子、须重冻结；
  // 两者当前一份读数，无分裂。改 MODALS 必须两处同改，否则重演 terms 维这次的基线虚高）
  const countModals = (text) => {
    const MODALS = ['必须', '不得', '禁止', '一律', '即拒', '视为', '判为', '记为', '不许', '不成立'];
    let n = 0;
    for (const line of text.split('\n')) { if (MODALS.some((w) => line.includes(w))) n += 1; }
    return n;
  };
  const baseTerms = await loadBaselineTermsRuler(repoRoot, plan.base_sha, content);
  const raw = { assert: countModals(content), length: lines, terms: baseTerms };
  // 内置基线同过读数闸：countTermLines 来自懒加载尺子，导出坏（返回 undefined / NaN）不得流进 baseline.states
  coerceStates(raw, Object.keys(raw).map((id) => ({ id })), 'baselineStates');
  coerceStates(raw, plan.dims, 'baselineStates');
  return raw;
}

/** 支配判定（handbook/02-loop.md §12「判定」）+ gap 归一（receipt.schema 口径） */
export function judge(candidate, archive, dims) {
  const normalized = (v, dir) => (dir === 'down' ? -v : v); // 归一成「越大越好」
  const dominators = [];
  for (const p of archive) {
    let allNoWorse = true, anyStrictlyBetter = false;
    const gap = {};
    for (const d of dims) {
      const nvC = normalized(candidate.states[d.id] ?? 0, d.dir);
      const nvP = normalized(p.states[d.id] ?? 0, d.dir);
      // gap = 支配者目标值 − 被支配者目标值（down 维取被支配−支配者，见 schema 注释）
      gap[d.id] = d.dir === 'down' ? (candidate.states[d.id] - p.states[d.id]) : (p.states[d.id] - candidate.states[d.id]);
      if (nvP < nvC) allNoWorse = false;
      if (nvP > nvC) anyStrictlyBetter = true;
    }
    if (allNoWorse && anyStrictlyBetter) dominators.push({ id: p.id, gap });
  }
  return dominators;
}

/** plan init 的 box 缺省：不设上界（schema 要 box 必填且为两个 number，[0, MAX_SAFE_INTEGER] 即「人未定上界」）。
 *  不能写 [0, 1]：内置尺子三维（assert / length / terms）是计数型，读数本来就 >1；box 闸未生效时该缺省无害，
 *  生效后即把所有正常点判出框。box 是宪法六项之一（plan.schema x-author: human），工具只给「不限」不给猜测值。 */
const UNBOUNDED_BOX = [0, Number.MAX_SAFE_INTEGER];

/** box 合成支配者（templates/release-plan.md §dims「先在盒内，再比前沿」）：读数落在 plan.dims[].box 外的维
 *  各出一条 {id:'box:<dim>', gap}，形态与 judge() 的支配者条目同构（receipt.schema dominated_by 口径），
 *  由 run / verify 两侧在 judge 之后 unshift 进 dominators——出框即不判 frontier，与被谁支配无关。
 *  gap = 读数 − 所越边界（下界出框为负、上界出框为正），与 judge 的 gap 同量纲可重算。
 *  box 非数组 / 长度不足视同无闸（plan 未填 box 时不拦、不崩）。 */
export function boxDominatorsOf(plan, states) {
  return (plan?.dims ?? [])
    .filter((d) => Array.isArray(d.box) && d.box.length === 2 && typeof states?.[d.id] === 'number' && (states[d.id] < d.box[0] || states[d.id] > d.box[1]))
    .map((d) => ({ id: `box:${d.id}`, gap: { [d.id]: states[d.id] - (states[d.id] < d.box[0] ? d.box[0] : d.box[1]) } }));
}

/** payload_hash：判定相关字段逐字节可复现——同式（同一 payload 集）重序列化即得同一 hash，verify 侧据此重放比对；payload 集不含时间戳等运行态字段
 *  measured_states（F4）属判定相关数值真值，进 payload 集——数值确定性来自尺子现算，天然幂等
 *  ci（含 seed）进 payload 集：加了字段不加闸 = 第三方复算防线空转，篡改 ci 即改 hash */
export function payloadHash(r) {
  const payload = { point: r.point, candidate: r.candidate, ruler: r.ruler, states: r.states, measured_states: r.measured_states, delta: r.delta, ci: r.ci, verdict: r.verdict, dominated_by: r.dominated_by };
  return sha256(JSON.stringify(payload));
}

// ---------- CI：bootstrap（handbook/02-loop.md §12 运行时契约「判定」） ----------
/** 确定性 PRNG（mulberry32）：同 seed 同序列，verify 据此重放复算 / deterministic PRNG for reproducible bootstrap */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** bootstrap95：跨前沿点重采样——样本池 = 前沿非支配点（不含 P0 基线，基线差值恒 0），每点对直接基线的逐维差作一个样本；
 *  有放回抽 n 个取均值，重复 B 次，取 2.5% / 97.5% 分位。样本 <2 返 null（首轮必然，kind 落 none）。
 *  不重跑 measureAll：现尺子确定性下单点 N 次重测样本全同、CI 宽度恒 0 是假区间。
 *  bootstrap CI over per-point deltas; resample unit = frontier point, pairing = direct baseline */
export function bootstrapCI(samples, seed, B = 2000) {
  // 样本 <2 或池全零（该维所有前沿点对基线无差）都出不了区间——全零池重采样均值恒 0，区间 [0,0] 是假区间
  if (!samples || samples.length < 2 || samples.every((v) => v === 0)) return null;
  const rand = mulberry32(parseInt(seed.slice(0, 8), 16));
  const n = samples.length;
  const means = new Array(B);
  for (let b = 0; b < B; b += 1) {
    let s = 0;
    for (let i = 0; i < n; i += 1) s += samples[Math.floor(rand() * n)];
    means[b] = s / n;
  }
  means.sort((x, y) => x - y);
  return [means[Math.floor(B * 0.025)], means[Math.floor(B * 0.975)]];
}

/** CI seed：sha256(point + '\n' + candidate) 前 8 字节 = 16 hex；verify 同式复算 / deterministic CI seed。
 *  两段之间加分隔符：裸拼接下 ('ab','c') 与 ('a','bc') 同 seed，跨点跨候选共用一条重采样序列。 */
export const ciSeedOf = (point, candidate) => sha256(`${point}\n${candidate}`).slice(0, 16);

/** 按计数器推 plan 级状态与停因（优先级：stale → regress → undecidable → rounds；wall 由 loop 层另判）
 *  derive plan-level status and stop_reason from counters */
export function deriveStop(counters, policy) {
  const c = counters ?? {};
  if ((c.stale ?? 0) >= policy.stop_after_stale) return { plan_status: 'stopped', stop_reason: 'stale' };
  if ((c.regress ?? 0) >= policy.stop_after_regress) return { plan_status: 'blocked', stop_reason: 'regress' };
  if ((c.undecidable ?? 0) >= policy.stop_after_all_undecidable) return { plan_status: 'blocked', stop_reason: 'undecidable' };
  if ((c.rounds ?? 0) >= policy.max_rounds) return { plan_status: 'exhausted', stop_reason: 'rounds' };
  return { plan_status: 'running', stop_reason: null };
}
/** receipt_hash：全字段含 prev，用于链，不要求可复现 */
export function receiptHash(r) { return sha256(JSON.stringify(r)); }

/** 拒签留痕的候选树锚：rejects/<id>.json 的分型字段（noop / dup_of …）可篡改——
 *  删 runner_failed 留痕、塞同 point 的 {noop:true} 再 replan，stale 照 +1 直达 stopped/stale，故障批被洗成收敛停机。
 *  故每张留痕落 candidate（该点 worktree HEAD）+ tree（其树 hash）；replan 用 treeOfCommit 现算比对，不等即不计。
 *  与 ⑮ measureTree / ⑰ 父树闸同源：锚在 git 对象库，只控 --state-dir 者写不了。git 失败落 null（此时 replan 不计其收敛信号）。
 *  treeOfCommit：`git rev-parse <sha>^{tree}`，取不到即 null */
function treeOfCommit(repoRoot, sha) {
  try { return execFileSync('git', ['-C', repoRoot, 'rev-parse', `${sha}^{tree}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { return null; }
}
/** 取 worktree 当前 HEAD 作 candidate 及其树 hash；worktree 须尚在（调用方须在 removeWorktree 之前取） */
function candTreeOf(repoRoot, worktree) {
  let cand = null;
  try { cand = execFileSync('git', ['-C', worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { return { candidate: null, tree: null }; }
  return { candidate: cand, tree: treeOfCommit(repoRoot, cand) };
}

/** 回流前只读冲突预检（merge_conflict 故障型第七型）。
 *  口径：先于 cherry-pick 跑只读预检，冲突即写 rejects/<id>.json 并 abort——不进收敛 cherry-pick、不留 CHERRY_PICK_HEAD。
 *  新 git（≥2.38）：`git merge-tree --write-tree --name-only <mainHead> <candSha>`，rc=0 无冲突、rc=1 冲突、其余报错。
 *  旧 git（无 --write-tree）：回落三参数文本口径 `git merge-tree <merge-base> <mainHead> <candSha>`，输出含冲突标记 `<<<<<<<` 即冲突。
 *  fail-closed：预检本身失败（git 报错 / 旧 git 等价口径亦失败）不回落 cherry-pick 硬冲，按冲突 abort 处理并点名 precheck_failed。
 *  返回 { conflict, failClosed, detail }；本函数全程只读，不写工作区、不建 cherry-pick 状态。 */
export function precheckConflict(repoRoot, mainHead, candSha) {
  try {
    execFileSync('git', ['-C', repoRoot, 'merge-tree', '--write-tree', '--name-only', mainHead, candSha], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return { conflict: false, failClosed: false, detail: 'merge-tree --write-tree clean' };
  } catch (e) {
    const code = typeof e.status === 'number' ? e.status : null;
    const err = String(e?.stderr ?? e?.message ?? '');
    // 旧 git 无 --write-tree 选项：先认 unknown option / unrecognized / usage 报错（exit 码不定，旧 git 常见 129，也可能 1），
    // 回落三参数文本等价口径；避免被 code===1 分支当预检报错 fail-closed 而走不到回落。
    if (/unknown option|unrecognized|usage:/i.test(err)) {
      try {
        const base = execFileSync('git', ['-C', repoRoot, 'merge-base', mainHead, candSha], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        const txt = execFileSync('git', ['-C', repoRoot, 'merge-tree', base, mainHead, candSha], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        return { conflict: txt.includes('<<<<<<<'), failClosed: false, detail: 'legacy three-arg merge-tree' };
      } catch (e2) {
        return { conflict: true, failClosed: true, detail: `旧 git 等价预检亦失败：${String(e2?.message ?? e2).split('\n')[0]}` };
      }
    }
    if (code === 1) {
      // 冲突：stderr 为空、冲突清单走 stdout；预检失败（坏对象 / git 报错）：stderr 非空 → fail-closed，不回落 cherry-pick 硬冲。
      if (err.trim()) return { conflict: true, failClosed: true, detail: `merge-tree 预检报错：${err.split('\n')[0]}` };
      return { conflict: true, failClosed: false, detail: String(e.stdout ?? '').trim() || 'merge-tree --write-tree reported conflict' };
    }
    return { conflict: true, failClosed: true, detail: `merge-tree 预检失败：${err.split('\n')[0]}` };
  }
}

// ---------- 信号钩子（run 路径）：SIGINT / SIGTERM 不泄漏 runner 子进程与副本 ----------
/** 当前在跑的 runner：{ child, repoRoot, wt, stateDir, pointId }；runOnce spawn 后填、清副本后置 null */
const ACTIVE_RUN = { child: null, repoRoot: null, wt: null, stateDir: null, pointId: null, signalled: false };
let signalHooksInstalled = false;
/** 只登记一次（模块级 flag）：重复 process.on 会叠多份处理器，同一信号多次 reap / 多写一张留痕。
 *  收到信号 → 对当前 child reap(scope:'group')（独立进程组整体 TERM）→ removeWorktree → 落 runner_failed 留痕 → exit 130（SIGINT）/ 143（SIGTERM）。
 *  无活 child 时直接按信号码退（与无钩子时 OS 缺省 128+n 一致，不另造形态）。reap 为尽力档：两轮轮询不等完，exit 由 2 s 兜底定时器保证 */
function installSignalHooks() {
  if (signalHooksInstalled) return;
  signalHooksInstalled = true;
  const onSignal = (sig, code) => {
    const run = ACTIVE_RUN;
    run.signalled = true; // runOnce 的 catch 见此标记即让路（不再 die(2) 抢退出码）
    const finish = () => process.exit(code);
    const guard = setTimeout(finish, 2000); guard.unref();
    if (!run.child) { finish(); return; }
    try { process.kill(-run.child.pid, 'SIGTERM'); } catch { /* 组已空 */ }
    reap(run.child, null, { scope: 'group' }).then(() => {
      try {
        if (run.repoRoot && run.wt) removeWorktree(run.repoRoot, run.wt.worktree, run.wt.branch);
        if (run.stateDir && run.pointId) {
          mkdirSync(join(run.stateDir, 'rejects'), { recursive: true });
          writeAtomic(join(run.stateDir, `rejects/${run.pointId}.json`), JSON.stringify({ point: run.pointId, runner_failed: true, reason: `signal:${sig}`, candidate: null, tree: null, at: new Date().toISOString() }, null, 2) + '\n');
        }
      } catch { /* 尽力 */ }
      finish();
    }, finish);
  };
  process.on('SIGINT', () => onSignal('SIGINT', 130));
  process.on('SIGTERM', () => onSignal('SIGTERM', 143));
}

// ---------- run ----------
export async function runOnce(opts) {
  // 目标仓根：--repo 或 cwd；对 ratchet 自身跑时与 REPO_ROOT 等值
  const repoRoot = opts.repo ?? REPO_ROOT;
  // 宪法 hash 快照须在 spawn 之前（handbook/02-loop.md §12 定序：snapshot → spawn → … → 比宪法 → 写回执）
  // 先 loadPlan 过读档边界闸：plan 缺 / 坏 JSON / 非文件时出干净 Fatal（与 loop/replan 同刀），
  // 不在快照里裸 readFileSync 抛原始 ENOENT/EISDIR 被顶层归成「工具失败」
  const plan = loadPlan(opts.plan);
  const snap = (p) => sha256(readFileSync(p, 'utf8'));
  const before = { plan: snap(opts.plan), frontier: existsSync(join(opts.stateDir, 'frontier.json')) ? snap(join(opts.stateDir, 'frontier.json')) : null };
  // 停机入口闸：与 loop 入口同刀。空转路径已有守卫（下方「stopped/blocked 不得被单点洗掉」），
  // 但 frontier 回流路径漏：实测 stopped 态 `run --point` → runner 产新状态 → cherry-pick 回流主树、签回执、
  // rounds +1，停机被单点绕过。定序在一切落盘之前（快照 / 副本 / 留痕一个不写），rc=2
  {
    const gate = stopGate(opts.stateDir);
    if (gate) die(2, `run 拒：${gate}——要重开请用 reopen --state-dir ${opts.stateDir} --by <谁> --reason <原因>（重开唯一入口 reopen，勿手改 frontier.json）`);
  }
  // 签发前档案快照（b′）：非首轮把 frontier.json 字节按 hash 落盘，verify --frontier 可直接指快照——
  // 回执 ci.frontier_hash 与快照文件名天然匹配，不必事后翻找「签发前那一刻」的档案。已存在即跳过（同 hash 同内容）
  if (before.frontier) {
    const snapDir = join(opts.stateDir, 'frontier.snapshots');
    mkdirSync(snapDir, { recursive: true });
    const snapPath = join(snapDir, `${before.frontier}.json`);
    if (!existsSync(snapPath)) writeAtomic(snapPath, readFileSync(join(opts.stateDir, 'frontier.json')));
  }
  const stateDir = opts.stateDir;
  mkdirSync(join(stateDir, 'receipts'), { recursive: true });
  // 运行刷新件 heartbeat.json 与准入件 lease.json 分文件，均住 state-dir 根（不放 receipts/）。
  // heartbeat 由 runner 按间隔刷新；lease 为本轮准入登记（deadline），看门狗据此外置判死。
  const heartbeatFile = join(stateDir, 'heartbeat.json');
  const leaseFile = join(stateDir, 'lease.json');
  const dropRuntimeFiles = () => { for (const f of [heartbeatFile, leaseFile]) { try { if (existsSync(f)) unlinkSync(f); } catch { /* 收尾尽力而为：残留同名件由下轮 writeAtomic 覆盖，看门狗按无心跳判死 */ } } };
  // 收口/拒绝分支统一清理运行件：lease/心跳属本轮临时件，任何 run 结束路径（noop / 各拒收闸 / runner 失败 / 判分失败）都不留同名件。
  const rejectDie = (msg) => { dropRuntimeFiles(); die(2, msg); };
  const pointId = opts.point ?? plan.points[0]?.id;
  // --point 可绕过 plan 直给：入口同过 point.id 字符集闸（id 进 branch 名 / 留痕文件名 / {point} 占位）
  if (!POINT_ID_RE.test(String(pointId))) die(2, `point.id 须匹配 ${POINT_ID_RE}（现 ${JSON.stringify(pointId)}）——--point / plan.points[].id 同一字符集`);
  const pt = plan.points.find((p) => p.id === pointId);
  if (!pt) die(2, (plan.points ?? []).length ? `plan 无点：找不到指定点（请求的 point：${pointId}）——请核对 --point 是否在 plan.points 内` : `plan 无点：plan.points 为空——先在 plan.json 填 points 再 run（请求的 point：${pointId ?? '未指定'}）`);

  const t0 = Date.now();
  const wallStart = process.hrtime.bigint();
  // F6 旧锚防御：stateDir 存在旧 frontier（baseline 已锚定）而本仓无 plan.ruler.file 目标文件
  // → 跨树误用旧档案，die 2（旧档案须重开 state-dir，不得跨仓/跨结构复跑）
  {
    const fPath = join(stateDir, 'frontier.json');
    if (existsSync(fPath)) {
      const f = readJson(fPath);
      if (f?.baseline) {
        // 外部尺子用 target[0] 作锚（内置路径才用 ruler.file 缺省 handbook/01-ruler.md）。
        // external 下 target[0] 先按 <当前 HEAD> 树展开（expandTargets，与检出集同一 glob 语义）：展开非空即放行——
        // 原按字面 existsSync 判，glob 放首位（`data/*.txt`）首批回流后即拒「基线锚文件不存在」（第 2 轮必死）。
        // 展开为空（仓内无一命中）才 die；内置路径 plan.ruler.file 字面判不动
        if (plan.ruler.external) {
          const headNow = (typeof repoRoot === 'string' && execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()) || '';
          const expanded = expandTargets({ target: [plan.target[0]] }, repoRoot, headNow);
          if (expanded.length === 0 || !expanded.some((p) => existsSync(join(repoRoot, p)))) {
            die(2, `基线锚文件不存在，旧档案须重开 state-dir：${join(stateDir, 'frontier.json')} 锚定的 ${plan.target[0]} 在本仓无一命中（跨树复跑旧档案即拒）`);
          }
        } else {
          const target = plan.ruler.file ?? 'handbook/01-ruler.md';
          if (!existsSync(join(repoRoot, target))) {
            die(2, `基线锚文件不存在，旧档案须重开 state-dir：${join(stateDir, 'frontier.json')} 锚定的 ${target} 在本仓不存在（跨树复跑旧档案即拒）`);
          }
        }
      }
    }
  }
  // O1：坏 base_sha 在 spawn 前先验——真实抛出点是 addWorktree 的 git worktree add（invalid reference），
  // 先于 ratchet.mjs:549 的 baselineStates 定义处，出的是 rc=1 栈迹而非 rc=2 工具文案。此处前置校验。
  {
    let ok = false;
    try { execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', `${plan.base_sha}^{commit}`], { stdio: ['pipe', 'pipe', 'pipe'] }); ok = true; } catch { ok = false; }
    if (!ok) die(2, `base_sha 无效：${plan.base_sha} 在本仓不是 commit（先 git rev-parse --verify ${plan.base_sha}^{commit} 核对，或用 plan init 现取 HEAD）`);
  }
  // worktree 隔离（handbook/02-loop.md §12 第 1 条）：执行者在 worktree 副本里跑，主树不动；
  // 三查在副本做（baseSha=last_good_sha 或 plan.base_sha）；过闸且 verdict=frontier 才 reflow 回主树并清副本；拒收或被支配不 reflow、副本清掉
  // 基线读数前置：baselineStates 失败走 die()（process.exit），catch 永远接不住——
  // 必须在建 worktree 之前取；失败即退，副本不存在，同点不会卡死。stateDir 默认在目标仓之外，runner 碰不到它，
  // 故此处快照与建副本后重读等价。
  const frontier = existsSync(join(stateDir, 'frontier.json')) ? loadFrontier(join(stateDir, 'frontier.json')) : null;
  const baseStates = frontier?.baseline?.states ?? (await baselineStates(plan, repoRoot));
  // 单点硬超时（02-loop §12 第 2 条「尽力」档）：缺省 min(policy.max_wall_seconds, 600) 秒，RATCHET_POINT_TIMEOUT 可覆盖（秒，须正有限数）。
  // 校验前置到 addWorktree 之前：非法值在副本/分支建出前 die，不留 worktree/branch 残留（否则同点重跑撞「副本已存在」）。
  // 无超时时 runner 挂死即卡死本批（02-loop §14「跨轮挂死批无闸」：单点有硬超时闸，跨轮挂死批不累加预算闸、无超时无 kill，归容器 / cgroup）。
  const timeoutSec = (() => {
    const env = process.env.RATCHET_POINT_TIMEOUT;
    if (env !== undefined && env !== '') {
      const n = Number(env);
      if (!Number.isFinite(n) || n <= 0) die(2, `RATCHET_POINT_TIMEOUT 须为正数（秒；现 ${JSON.stringify(env)}）`);
      return n;
    }
    return Math.min(plan.policy.max_wall_seconds, 600);
  })();
  // 副本建不出来时的文案：running 态双 loop 同批，后者撞 `git worktree add`——原出「工具失败：fatal: a branch
  // named 'ratchet/px' already exists」或 isolate 预检的「分支已存在」，读的人不知道是并发。现按关键字（already exists /
  // already checked out / already used by worktree / worktree / 分支已存在）识别为「副本已存在」并点名并发语义，git 原文留在括号内。
  // 不改 lib/isolate.mjs；其他建副本失败（invalid reference 等）原样上抛走顶层兜底，文案不变
  let wt;
  try { wt = addWorktree(repoRoot, stateDir, pointId, plan.base_sha); }
  catch (e) {
    const raw = String(e?.stderr ?? e?.message ?? e ?? '').replace(/\s+/g, ' ').trim();
    if (/already exists|already checked out|already used by worktree|worktree|分支已存在/i.test(raw)) {
      die(2, `副本已存在：ratchet/p${pointId}（同批另一 loop 正在跑或上次残留——查 git worktree list，清后再启）（原文：${raw}）`);
    }
    throw e;
  }
  const runnerCmd = plan.runner.cmd.replaceAll('{point}', pointId);
  // runner 脚本基线存在性早检：worktree 从 last_good_sha/base_sha 基线树检出而非主 HEAD，缺脚本时早给人话诊断而非裸 127
  {
    const toks = String(runnerCmd).trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/^['"]|['"]$/g, ''));
    let scriptTok = null;
    for (const t of toks) {
      if (t === '-c' || t === '-e' || t === '--eval') break;
      if (t.startsWith('-') || INTERPRETERS.has(t)) continue;
      scriptTok = t;
      break;
    }
    const relScript = scriptTok && !scriptTok.startsWith('/') && /[./]/.test(scriptTok) ? scriptTok.replace(/^\.\//, '') : null;
    if (relScript && !relScript.split('/').includes('..')) {
      const sp = join(wt.worktree, relScript);
      let hasScript = false;
      try { hasScript = existsSync(sp) && statSync(sp).isFile(); } catch { hasScript = false; }
      if (!hasScript) {
        const cand = candTreeOf(repoRoot, wt.worktree);
        mkdirSync(join(stateDir, 'rejects'), { recursive: true });
        writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, runner_failed: true, reason: `runner 脚本不在基线树内：${relScript}`, ...cand, at: new Date().toISOString() }, null, 2) + '\n');
        removeWorktree(repoRoot, wt.worktree, wt.branch);
        dropRuntimeFiles();
        die(2, `runner 基线早检失败：脚本 ${relScript} 不在本轮基线检出副本内（worktree 从 last_good_sha/base_sha 基线树检出而非主 HEAD；请先让脚本进入基线再跑；副本已清，留痕 rejects/${pointId}.json）`);
      }
    }
  }
  // replan → runner 信号通路：replan 只知道「前沿缺口在哪一维」，runner 却只拿到 `{point}` 占位——
  // 机器生成的 r<n>-<m> 没有对应变体脚本，`cp variants/{point}.sh` 之类必 rc≠0。spawn 时注入环境变量把缺口递进去，
  // runner 可据 RATCHET_GAP_DIM 自行决定改什么；`{point}` 占位保留兼容。RATCHET_GAP_* 与 status 的 next_dim_hint 同源（frontierGapHint）
  const gapHint = frontierGapHint(frontier?.baseline?.states ?? baseStates, frontier?.points ?? [], plan.dims, falsifiedInputsOf(frontier));
  // 点 → 台账条目映射读 sidecar <state-dir>/points-ledger.json（plan.schema 点条目闭集不收 ledger_item，映射不进 plan.json）。
  // 注入条件：sidecar 有该 pointId 的 ledger_item；无 sidecar / 未命中 → 空串（与 RATCHET_CHANGE 缺省口径一致）。
  const ledgerPointId = (() => {
    const sp = join(stateDir, 'points-ledger.json');
    if (!existsSync(sp)) return '';
    try {
      const raw = readJson(sp);
      // sidecar 记 plan 指纹 plan_sha256；当前 plan.json 指纹不符 → 旧映射错配，
      // ledger_item 置空并 stderr 点名，不按旧映射注入；无指纹的 legacy sidecar 维持既有兼容口径。
      if (typeof raw.plan_sha256 === 'string' && raw.plan_sha256) {
        const curPlanSha = fileSha256(opts.plan);
        if (curPlanSha && curPlanSha !== raw.plan_sha256) {
          process.stderr.write(`ratchet：sidecar plan 指纹不符（point ${pointId}）——台账映射随旧 plan，不注入 RATCHET_LEDGER_ITEM；重跑 plan init --from-ledger 刷新 sidecar\n`);
          return '';
        }
      }
      const hit = (Array.isArray(raw.points) ? raw.points : []).find((p) => p && p.id === pointId);
      return hit && typeof hit.ledger_item === 'string' ? hit.ledger_item : '';
    } catch { return ''; }
  })();
  // 准入件 lease：本轮起登记 deadline（看门狗跨轮判死依据；与运行刷新件 heartbeat 分文件）。
  // deadline = 起算 + 有效单点硬超时 timeoutSec（已含 RATCHET_POINT_TIMEOUT 覆盖）；心跳不替代硬超时。
  const leaseIssuedAt = Date.now();
  const leaseObj = {
    schema: 'lease/v1', point: pointId, pid: process.pid,
    issued_at: new Date(leaseIssuedAt).toISOString(),
    deadline_at: new Date(leaseIssuedAt + timeoutSec * 1000).toISOString(),
    max_wall_seconds: plan.policy.max_wall_seconds, hard_timeout_seconds: timeoutSec,
  };
  writeAtomic(leaseFile, JSON.stringify(leaseObj, null, 2) + '\n');
  const runnerEnv = {
    ...process.env,
    RATCHET_POINT: pointId,
    RATCHET_CHANGE: String(pt.change ?? ''),
    RATCHET_GAP_DIM: gapHint.dim,
    RATCHET_GAP_SOURCE: gapHint.source,
    RATCHET_BASE_SHA: baselineSha(repoRoot, stateDir, plan.base_sha),
    RATCHET_LEDGER_ITEM: ledgerPointId,
    // runner 心跳落点与刷新间隔注入；既有 5+1 env 不改名。
    RATCHET_HEARTBEAT_FILE: heartbeatFile,
    RATCHET_HEARTBEAT_INTERVAL: process.env.RATCHET_HEARTBEAT_INTERVAL ?? String(HEARTBEAT_DEFAULT_INTERVAL_SEC),
  };
  // 信号钩子只登记一次（模块级 flag）：SIGINT / SIGTERM → 对当前 child reap(group) + 清副本 + 落留痕 → exit 130 / 143。
  // 登记后钩子常驻，当前 child 由 ACTIVE_RUN 指针提供；无活 child 时直接按信号码退（与无钩子行为一致，不留 128+n 之外的形态）
  installSignalHooks();
  Object.assign(ACTIVE_RUN, { repoRoot, wt, stateDir, pointId, signalled: false });
  let child = null; let timedOut = false; let timer = null; let watchdog = null; let watchdogFired = false; let rejWatchdog = null;
  // 看门狗判死回调：回收进程组 + 清副本 + 写 stopped/hang 留痕（reject 挂 candidate/tree 锚）。硬超时仍由上方 timer 兜底，二者不互替。
  // 退出通道：看门狗回调在 reaper 的 setInterval 回调链上，不在 runOnce 的 try/await 链内——此处不直接 die（异常顶层接不住会落 rc=1 裸栈），
  // 改为把 Fatal(2, 人话) 经 Promise reject 回到下方 catch，由 main 统一落 rc=2 + 一行人话（不出栈）。
  const watchdogHang = () => {
    if (watchdogFired) return;
    watchdogFired = true;
    watchdog?.stop();
    const cand = candTreeOf(repoRoot, wt.worktree);
    removeWorktree(repoRoot, wt.worktree, wt.branch);
    dropRuntimeFiles();
    mkdirSync(join(stateDir, 'rejects'), { recursive: true });
    writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, hang: true, reason: 'watchdog: exceeded max_wall_seconds without fresh heartbeat/receipt', ...cand, at: new Date().toISOString() }, null, 2) + '\n');
    ensureMinimalFrontier(plan, stateDir, baseStates);
    const fPath = join(stateDir, 'frontier.json');
    const f = loadFrontier(fPath);
    f.plan_status = 'stopped';
    f.stop_reason = 'hang';
    writeAtomic(fPath, JSON.stringify(f, null, 2) + '\n');
    // 留痕先落，再回收进程组（复用 reap(scope:'group')；fire-and-forget，退出事件由 catch 让路）
    reap(child, null, { scope: 'group' }).catch(() => { /* 组已空 */ });
    const msg = `看门狗判死：${pointId} 超有效硬超时=${timeoutSec}s（max_wall_seconds=${plan.policy.max_wall_seconds}s）`
      + '无新回执/心跳刷新（stopped/hang）——进程组已回收、副本已清；排查 runner 后显式 reopen';
    rejWatchdog?.(new Fatal(2, msg));
  };
  try {
    await new Promise((res, rej) => {
      rejWatchdog = rej;
      // 不再 `cd '<wt>' && cmd` 字符串拼 shell：cwd 由 spawn 选项给，命令串只含 plan.runner.cmd（pointId 已过字符集闸，且经 env RATCHET_POINT 传递；
      // `{point}` 占位替换保留给合法 id）。独立进程组（detached）+ reap(scope:'group') 回收——见 lib/reaper.mjs
      child = spawnGroup(runnerCmd, { cwd: wt.worktree, env: runnerEnv });
      ACTIVE_RUN.child = child;
      // 看门狗轮询间隔：env RATCHET_WATCHDOG_INTERVAL（秒），坏值/非正/非有限回落缺省 5s（与 RATCHET_SNAPSHOT_EVERY 同口径；不允许落 NaN 把定时器压成 0ms）。
      const watchIntervalRaw = Number(process.env.RATCHET_WATCHDOG_INTERVAL ?? 5);
      const watchIntervalMs = Number.isFinite(watchIntervalRaw) && watchIntervalRaw > 0 ? watchIntervalRaw * 1000 : 5000;
      watchdog = watchGroup(child, { leaseFile, heartbeatFile, maxWallSeconds: timeoutSec, watchIntervalMs, onHang: watchdogHang });
      timer = setTimeout(() => { timedOut = true; reap(child, null, { scope: 'group' }).then(() => rej(new Error('__timeout__')), () => rej(new Error('__timeout__'))); }, timeoutSec * 1000);
      child.on('exit', (code) => {
        clearTimeout(timer); watchdog?.stop(); ACTIVE_RUN.child = null;
        if (code !== 0) { rej(new Error(`runner 退出码 ${code}`)); return; }
        // 正常退出亦尽力回收自身进程组残留后台成员（仅 group，不碰邻居），回收完成后 resolve 再清副本
        reap(child, null, { scope: 'group' }).then(() => res(), () => res());
      });
      child.on('error', (e) => { clearTimeout(timer); watchdog?.stop(); ACTIVE_RUN.child = null; rej(e); });
    });
  } catch (e) {
    clearTimeout(timer);
    watchdog?.stop();
    ACTIVE_RUN.child = null;
    if (watchdogFired) throw e; // 看门狗已写 stopped/hang 留痕，不再被下方 runner_failed 留痕覆盖；e 为 Fatal(2, 人话)，上抛 main 统一落 rc=2，不出栈
    // 信号退出路径（SIGINT/SIGTERM 钩子已接管）：钩子负责回收 / 清副本 / 留痕 / 退出码 130|143。
    // 此处若再 die(2) 会与钩子的 process.exit 抢跑——子进程被信号杀掉时 exit 事件先到、die 先落，退出码被洗成 2。
    // 现让路：挂起等钩子收尾（钩子 2s 兜底 guard 必退），不再抛
    if (ACTIVE_RUN.signalled) { await new Promise(() => {}); }
    const cand = candTreeOf(repoRoot, wt.worktree);
    removeWorktree(repoRoot, wt.worktree, wt.branch);
    dropRuntimeFiles();
    // runner 失败留痕：rc≠0 也是「跑了且有结论」——不落 rejects/ 则 replan 的「本批有结论」数不到它，
    // 全无命中的批 ⇒ 0 回执 0 留痕 ⇒ replan 永拒「本批回执 n/N」、plan 永不更新、同批点永重跑（真搜索 loop 第 3 批起死锁）
    mkdirSync(join(stateDir, 'rejects'), { recursive: true });
    const reason = timedOut ? 'timeout' : e.message;
    writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, runner_failed: true, reason, ...(timedOut ? { timeout_seconds: timeoutSec } : {}), ...cand, at: new Date().toISOString() }, null, 2) + '\n');
    // 首轮全失败时档案尚未建——replan 读 frontier.json 会「缺前沿档案」；与空转闸同式建最小档案承载 baseline
    ensureMinimalFrontier(plan, stateDir, baseStates);
    if (timedOut) die(2, `runner 超时：超过单点硬超时 ${timeoutSec}s（policy.max_wall_seconds=${plan.policy.max_wall_seconds}${process.env.RATCHET_POINT_TIMEOUT ? '，RATCHET_POINT_TIMEOUT 覆盖' : '，上限 600'}）——进程组已回收、副本已清；留痕 rejects/${pointId}.json（reason=timeout）`);
    die(2, `runner 失败：${e.message}（副本已清理；留痕 rejects/${pointId}.json）`);
  }
  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;

  // 判分（从副本树）与基线比
  // 判分抛错须先清副本再 die：runner 删掉被测文件时尺子 ENOENT——不清副本，branch/worktree 残留，
  // 下次同点 addWorktree 撞「worktree 已存在」永久卡死（同点重跑成了不可能）
  let states;
  try { states = measureAll(plan, wt.worktree); }
  catch (e) {
    const cand = candTreeOf(repoRoot, wt.worktree);
    removeWorktree(repoRoot, wt.worktree, wt.branch);
    dropRuntimeFiles();
    mkdirSync(join(stateDir, 'rejects'), { recursive: true });
    const reason = `判分失败：尺子执行出错——${e.message?.split('\n')[0] ?? e}`;
    const rj = { point: pointId, judge_failed: true, reason, ...cand, at: new Date().toISOString() };
    writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify(rj, null, 2) + '\n');
    ensureMinimalFrontier(plan, stateDir, baseStates);
    die(2, `${reason}（副本已清、落留痕 rejects/${pointId}.json，同点可重跑）`);
  }
  const archive = [{ id: 'P0', states: baseStates }, ...(frontier?.points ?? []).map((p) => ({ id: p.id, states: p.states }))];
  // 配对对象 = 直接基线（archive[0]）；逐维差值即 delta.value
  const delta = {};
  for (const d of plan.dims) delta[d.id] = { value: (states[d.id] ?? 0) - (archive[0].states[d.id] ?? 0), ci95: null };
  // judge 档案恒含 P0 基线点：候选劣于基线在任何轮次都须判 dominated，首轮与非首轮同式（不再 slice(1) 剔 P0）
  const dominators = judge({ id: pointId, states }, archive, plan.dims);
  // CI（handbook/02-loop.md §12 运行时契约「判定」）：样本 = 前沿非支配点各自对直接基线的逐维差
  // 候选与直接基线（archive[0]）逐维配对。基线点自身差值恒 0，进池会把区间拉向零——不入池。
  // 样本 <2（前沿不足两点）出不了区间，kind 落 none、authority 落 local
  const ciSeed = ciSeedOf(pointId, execFileSync('git', ['-C', wt.worktree, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim());
  const ciPool = [...(frontier?.points ?? [])]; // 只取前沿非支配点，不含 P0
  const ciSamples = {}; // {dim: [各样本点该维对基线的差]}
  for (const d of plan.dims) ciSamples[d.id] = ciPool.map((p) => (p.states[d.id] ?? 0) - (archive[0].states[d.id] ?? 0));
  for (const d of plan.dims) {
    const ci = bootstrapCI(ciSamples[d.id], ciSeed);
    if (ci) delta[d.id].ci95 = ci;
  }
  // 任一维出区间即 bootstrap95（不能只看首维：首维池全零时其他维仍可能有区间）
  const ciKind = plan.dims.some((d) => delta[d.id].ci95) ? 'bootstrap95' : 'none';
  // box 闸（templates/release-plan.md §dims：「先在盒内，再比前沿」）：任一维读数落在 plan.dims[].box 外
  // 即不判 frontier——box 是 plan 宪法写死的可接受区间，与「比基线好」是两件事：某维从 0.99 涨到 1.05
  // judge 判「变好」，但出了上界同样违约。处置走 dominated 而非拒签：runner 没违约、改动真实，
  // 只是约束破线——签回执、不回流（与 dominated 同路径），主树零改动。
  // 合成支配者形态与口径见 boxDominatorsOf()；unshift 进 dominators 后下游（receipt / 已含点闸 /
  // f.dominated.push / verify ③⑫）零改即同路径。verify 侧同调 boxDominatorsOf() 重算，不误报篡改。
  {
    const boxViol = boxDominatorsOf(plan, states);
    if (boxViol.length > 0) {
      console.error(`box 闸：${boxViol.map((b) => { const dim = plan.dims.find((d) => `box:${d.id}` === b.id); return `${dim.id} 读数 ${states[dim.id]} 出框 [${dim.box}]`; }).join('、')}——判 dominated 不进前沿、不回流`);
      dominators.unshift(...boxViol);
    }
  }
  // 判决只剩支配 / 前沿两值：CI 含零判 undecidable 的路径已删（跨点重采样出不了可信的「与基线无显著差」）。
  // verdict 枚举仍含 undecidable，留给后续 replan 接管；counters.undecidable 递增路径保留，本轮不可达
  const verdict = dominators.length > 0 ? 'dominated' : 'frontier';
  // regress 计数口径：被支配 且 任一维 delta.value < 0（变差了才计，单纯没赢不计）。
  // 按维方向归一后判 <0：down 维（terms）读数**上涨**是变差，裸 delta>0 若不归一即漏计（修前纯 terms 恶化点 regress 恒 0）
  const regressHit = verdict === 'dominated' && plan.dims.some((d) => { const v = delta[d.id]?.value ?? 0; return (d.dir === 'down' ? -v : v) < 0; });

  const prevPath = join(stateDir, 'receipts', 'chain.txt');
  const prevs = existsSync(prevPath) ? readFileSync(prevPath, 'utf8').trim() || null : null;
  const receipt = {
    point: pointId, change: pt.change, claim: pt.claim ?? null,
    candidate: execFileSync('git', ['-C', wt.worktree, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
    ruler: { cmd: plan.ruler.cmd, items: plan.ruler.items_sha256 || sha256('items'), scorer: plan.ruler.scorer_sha256 || sha256('scorer') },
    states: Object.fromEntries(plan.dims.map((d) => [d.id, { pass: 1, fail: 0, 'not-measured': 0, 'not-run': 0 }])),
    measured_states: { ...states },
    delta,
    usage: null,
    cost: { wall_seconds: { value: Math.round(wallMs / 100) / 10, source: 'measured' }, tokens: { value: null, source: 'absent' }, usd: { value: null, source: 'absent' } },
    // ci.kind=bootstrap95 时必带 seed；pool_size / frontier_hash 两种 kind 均必填；authority 按 kind 走
    // frontier_hash = 签发前（spawn 前快照）frontier.json 的 sha256，与宪法闸同一读数；首轮无档案为 null——
    // verify 据此拒「拿后来档案验旧回执」。不能用写回后的档案：写回发生在本回执落盘之前
    ci: { kind: ciKind, pool_size: ciPool.length, frontier_hash: before.frontier, ...(ciKind === 'bootstrap95' ? { seed: ciSeed } : {}) },
    verdict, dominated_by: verdict === 'dominated' ? dominators : null,
    authority: ciKind === 'bootstrap95' ? 'ci' : 'local',
    nonce: `${pointId}-${Date.now()}`, at: new Date().toISOString(),
    prev: prevs,
  };
  // 越界闸（handbook/02-loop.md §12 第 3 条三查并集，在副本上判 baseSha→HEAD）：任一越界即整轮作废、不出回执、副本清掉。
  // 定序在非空闸之前——越界判的是「这轮根本不合法」，非空闸判的是「改动有没有效」，前者更根本
  {
    const baseSha = baselineSha(repoRoot, stateDir, plan.base_sha);
    const evil = outOfScope(wt.worktree, baseSha, plan.target);
    if (evil.length > 0) {
      const cand = candTreeOf(repoRoot, wt.worktree);
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, out_of_scope: evil, ...cand, at: new Date().toISOString() }, null, 2) + '\n');
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      rejectDie(`越界即拒：${evil.join('、')} 不在 plan.target 白名单，整轮作废、不出回执（清单见 rejects/${pointId}.json，副本已清）`);
    }
  }
  // 空转闸（回执闸第 2 条 a）：本轮 worktree 无新 commit ⇒ runner 什么都没改。
  // 不能只靠非空闸判 delta：delta 是相对 baseline archive[0] 的历史累计差，
  // 前几轮已有改进时，空转轮的 delta 仍非零 ⇒ 会白签一份同状态回执（实测 m2/m3 三份回执全同）。
  {
    const base0 = baselineSha(repoRoot, stateDir, plan.base_sha);
    const wtHead = execFileSync('git', ['-C', wt.worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const baseHead = execFileSync('git', ['-C', repoRoot, 'rev-parse', base0], { encoding: 'utf8' }).trim();
    if (wtHead === baseHead) {
      // 空转闸两种情形须分开：没有新 commit 不等于「无事可改」——
      // ① runner 什么都没做：正常收口，rc=0 + stop_reason=noop（loop 据此停机）；
      // ② runner 改了工作区却没 commit：违约（改动不可回流、副本一清即丢），须 rc=2 并点名「未 commit」，
      //    否则 loop 把这轮违约当正常空转、继续下一个点，文案还说反（「未落改动」实际落了改动）
      const dirty = execFileSync('git', ['-C', wt.worktree, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
      if (dirty) {
        const n = dirty.split('\n').length;
        removeWorktree(repoRoot, wt.worktree, wt.branch);
        rejectDie(`空转闸：runner 改了工作区但未 commit（${n} 处未提交改动：${dirty.split('\n')[0]}${n > 1 ? ' …' : ''}），改动不可回流、副本已清——runner 须自己 git add && git commit`);
      }
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      // 空转留痕：不签回执但落 rejects/，让 replan 的「本批有结论」数得到它——
      // 否则空转 ⇒ 0 回执 ⇒ replan 永拒，与 loop 的 break 叠加成死锁
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      // 候选树锚 = wtHead 的树（空转 ⇒ 与基线同树；wtHead 在清副本前已取，不依赖 worktree 尚在）
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, noop: true, candidate: wtHead, tree: treeOfCommit(repoRoot, wtHead), at: new Date().toISOString() }, null, 2) + '\n');
      // 空转 = 这个点没有可改的，属正常收口而非报错：写 stop_reason 后返回 0，loop 据此决定是否进下一点
      const fp = join(stateDir, 'frontier.json');
      // 首轮就空转时档案还不存在——建最小档案承载收口语义，否则 status 无档案可读、loop 会继续空跑
      const f0 = ensureMinimalFrontier(plan, stateDir, baseStates);
      // 单点空转信号（exhausted/noop）只覆盖 running / exhausted 态：stopped / blocked 是 plan 级停机
      //（stale / wall…），不得被下一点的单点空转洗掉——否则 replan 刚写 stopped/stale，
      // loop 下次进来第一点空转就把它翻成 exhausted，再被 loop 翻回 running，永停不了
      if (f0.plan_status !== 'stopped' && f0.plan_status !== 'blocked') {
        f0.plan_status = 'exhausted';
        f0.stop_reason = 'noop';
      }
      writeAtomic(fp, JSON.stringify(f0, null, 2) + '\n');
      console.error(`空转闸：本轮 worktree 无新 commit 且工作区干净（runner 未落改动），不签发回执；记为 noop 收口（副本已清）`);
      dropRuntimeFiles();
      return 0;
    }
  }
  // 非空闸（回执闸第 2 条 b）：delta 全零即拒；拒收统一先清副本再 die
  if (Object.values(delta).every((v) => v.value === 0)) {
    // 拒签留痕落 rejects/（与删减闸同式）：不落则 replan「本批有结论」数不到它——全批皆此形态即 0 回执 0 留痕 ⇒ replan 永拒死锁
    mkdirSync(join(stateDir, 'rejects'), { recursive: true });
    writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, degenerate: true, reason: 'delta_all_zero', ...candTreeOf(repoRoot, wt.worktree), at: new Date().toISOString() }, null, 2) + '\n');
    // 首轮就被拒时档案尚未建——与空转闸 / runner 失败同式建最小档案，否则 replan 读 frontier.json「缺前沿档案」
    ensureMinimalFrontier(plan, stateDir, baseStates);
    removeWorktree(repoRoot, wt.worktree, wt.branch);
    rejectDie(`非空闸：delta 全维为零，不签发回执（清单见 rejects/${pointId}.json，副本已清）`);
  }
  // 删减闸（回执闸第 5 条 · 必拦第 8 条）：单点删除行数 > 目标基线总量 15%
  // → 判 degenerate（靠删除换指标），拒签回执。delta.length < 0 即删除；基线行数取 archive[0]。
  // 不再要求「其他维下降」——「靠删除换指标」的判定本身不依赖别的维怎么动；
  // 原条件让「删 90% 同时把某维刷高」绕过（othersDown=false 放行）。各维实际差值记进 rejects 留痕供人核。
  {
    let baseLen = Number.isFinite(archive[0].states.length) && Number.isFinite(states.length) ? archive[0].states.length : null;
    let candLen = baseLen === null ? null : states.length;
    if (baseLen === null || candLen === null) {
      // states.length 或基线 length 非有限数时按 base_sha 目标文件物理行数兜底（15% 判据不变）
      const lineCount = (txt) => (txt === '' ? 0 : txt.split('\n').length - (txt.endsWith('\n') ? 1 : 0));
      const bFiles = expandTargets(plan, repoRoot, plan.base_sha);
      baseLen = 0; candLen = 0;
      for (const rel of bFiles) {
        let bTxt = null;
        try { bTxt = execFileSync('git', ['-C', repoRoot, 'show', `${plan.base_sha}:${rel}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); } catch { bTxt = null; }
        if (bTxt === null) continue;
        baseLen += lineCount(bTxt);
        let cTxt = '';
        try { const cp = join(wt.worktree, rel); if (existsSync(cp) && statSync(cp).isFile()) cTxt = readFileSync(cp, 'utf8'); } catch { cTxt = ''; }
        candLen += lineCount(cTxt);
      }
    }
    const cut = baseLen - candLen;
    if (baseLen > 0 && cut / baseLen > 0.15) {
      const othersDelta = Object.fromEntries(plan.dims.filter((d) => d.id !== 'length').map((d) => [d.id, delta[d.id]?.value ?? 0]));
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, degenerate: { cut_lines: cut, base_lines: baseLen, ratio: Math.round((cut / baseLen) * 1000) / 10, others_delta: othersDelta }, ...candTreeOf(repoRoot, wt.worktree), at: new Date().toISOString() }, null, 2) + '\n');
      ensureMinimalFrontier(plan, stateDir, baseStates);
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      rejectDie(`删减闸：删除 ${cut} 行 / 基线 ${baseLen} 行 ≈${Math.round((cut / baseLen) * 1000) / 10}% >15%，判 degenerate 拒签（清单见 rejects/${pointId}.json，副本已清）`);
    }
  }
  // 宪法闸：写回执之前比 hash（定序第 10 步——一变即拒、不出回执、prev 链不留）
  const afterNow = { plan: snap(opts.plan), frontier: existsSync(join(stateDir, 'frontier.json')) ? snap(join(stateDir, 'frontier.json')) : null };
  if (before.plan !== afterNow.plan || before.frontier !== afterNow.frontier) {
    removeWorktree(repoRoot, wt.worktree, wt.branch);
    rejectDie('宪法 hash 变化：plan / frontier 在本轮被改，回执拒签、整轮作废（副本已清）');
  }
  // external 尺子冻结闸（02-loop.md §12 第 5 条）：签发前对副本树内尺子本体取 git blob → sha256，
  // 与 plan 冻结值比。runner 改了尺子（哪怕读数不变）即拒——伪内容必伪 hash；不等则副本清掉、不出回执
  if (plan.ruler?.external) {
    const rp = externalRulerPath(plan.ruler.cmd);
    const nowHash = rp === null ? null : (() => {
      try { return sha256(execFileSync('git', ['-C', wt.worktree, 'hash-object', '--', rp], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()); }
      catch { return null; }
    })();
    if (nowHash === null || nowHash !== plan.ruler.items_sha256 || nowHash !== plan.ruler.scorer_sha256) {
      ensureMinimalFrontier(plan, stateDir, baseStates);
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      rejectDie(`尺子篡改：worktree 内 ${rp ?? plan.ruler.cmd} blob ≠ plan 冻结值（副本已清）`);
    }
  } else {
    // 内置两尺签发前内容 sha256 复核（口径同 plan init 的 treeFileSha / fileSha256），防白名单内篡改尺回流主树
    for (const [rel, want] of [['tools/check-assert.mjs', plan.ruler?.items_sha256], ['tools/check-terms.mjs', plan.ruler?.scorer_sha256]]) {
      if (typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want)) {
        const cand = candTreeOf(repoRoot, wt.worktree);
        mkdirSync(join(stateDir, 'rejects'), { recursive: true });
        writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, ruler_tampered: rel, reason: `内置尺 plan 冻结 sha256 缺失或非 64 位小写 hex（${String(want)}）`, ...cand, at: new Date().toISOString() }, null, 2) + '\n');
        ensureMinimalFrontier(plan, stateDir, baseStates);
        removeWorktree(repoRoot, wt.worktree, wt.branch);
        rejectDie(`尺子冻结 hash 无效：plan 中 ${rel} 对应冻结 sha256 缺失或非 64 位小写 hex（fail-closed 拒签，不出回执不回流，副本已清；留痕 rejects/${pointId}.json）`);
      }
      const got = fileSha256(join(wt.worktree, rel));
      if (got !== want) {
        const cand = candTreeOf(repoRoot, wt.worktree);
        mkdirSync(join(stateDir, 'rejects'), { recursive: true });
        writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, ruler_tampered: rel, reason: `内置尺内容 sha256 ≠ plan 冻结值（${want.slice(0, 12)}→${got ? got.slice(0, 12) : 'missing'}）`, ...cand, at: new Date().toISOString() }, null, 2) + '\n');
        ensureMinimalFrontier(plan, stateDir, baseStates);
        removeWorktree(repoRoot, wt.worktree, wt.branch);
        rejectDie(`尺子篡改：worktree 内 ${rel} 内容 sha256 ≠ plan 冻结值（不出回执不回流，副本已清；留痕 rejects/${pointId}.json）`);
      }
    }
  }
  // 已含点闸 + 同状态重复点闸：须在 reflow 之前判——拒签 = 主树零改动。
  // 原先两闸都在前沿写入段（reflow 之后）：拒签文案说「不签发」，commit 却已 cherry-pick 进主树、
  // last_good_sha 已推进，文案与仓状态矛盾（否则拒签后 git log 主树会出现已回流的点提交）。前移到此处，
  // die 前清副本；两闸都只对 verdict=frontier 判（dominated 点本就不进 points、也不该拦）。
  // 此时前沿档案尚未读入 `f`（写入段的 f 在 reflow 之后才读），在此处按文件现读一次 frontierNow。
  if (verdict === 'frontier') {
    const fPath = join(stateDir, 'frontier.json');
    const frontierNow = existsSync(fPath) ? readJson(fPath) : null;
    const ptsNow = frontierNow?.points ?? [];
    if (ptsNow.some((p) => p.id === pointId)) {
      // 已含点 / 同状态两闸拒签留痕：与空转、越界、删减闸同形落 rejects/，replan 据 point 数「本批有结论」——
      // 不落则 replan 看不见这次拒签，batch 不足 need 永拒，循环死锁
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, already_issued: true, ...candTreeOf(repoRoot, wt.worktree), at: new Date().toISOString() }, null, 2) + '\n');
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      rejectDie(`frontier.json 已含点 ${pointId}，同点重复签发即拒（先换点 id；副本已清；留痕 rejects/${pointId}.json）`);
    }
    // 同状态重复点拒签：judge 要「任一维严格优」才判支配，逐维全等不算——
    // 不拦则前沿出现两个状态完全相同的点、CI 池吃进重复样本。按 states 逐维全等判，不进 judge。
    const dup = ptsNow.find((p) => plan.dims.every((d) => (p.states?.[d.id] ?? 0) === (states[d.id] ?? 0)));
    if (dup) {
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, dup_of: dup.id, states, ...candTreeOf(repoRoot, wt.worktree), at: new Date().toISOString() }, null, 2) + '\n');
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      rejectDie(`同状态重复点：${pointId} 与前沿点 ${dup.id} 逐维读数全等（${plan.dims.map((d) => `${d.id}=${states[d.id] ?? 0}`).join(' ')}），不签发、不回流（副本已清；留痕 rejects/${pointId}.json）；要换点先改出真差异`);
    }
  }
  // 回流（handbook/02-loop.md §12 定序 cherry-pick 回流）：只有 frontier 点把副本上的点 commit cherry-pick 回主树、推进 last_good_sha；
  // 冲突停 loop（副本保留）。被支配点一律不回流：副本直接清掉，主树零改动、last_good_sha 不动。
  // 原实现只比 candSha !== mainHead 就 pick、不看 verdict——被支配的弱化改动照样进主树并成为下一轮基线，
  // 把支配者（更强的前沿点）的成果覆盖掉（真搜索实测：v5 frontier assert=14 回流后，v6 dominated assert=12
  // 照样回流 → 主树 assert=12 ≠ 前沿 14）。dominated 回执与 frontier.json.dominated[] 照记（签发是证据，保留）；
  // 但改动不进主树——劣改动推成基线即下一轮以劣为起点，支配者成果被静默回滚。
  // `candSha !== mainHead` 本意是「候选与主树不同才 pick」，仅 frontier 路径需要（空转闸已保证有新 commit，此处为保险）；dominated 直接清理。
  const candSha = execFileSync('git', ['-C', wt.worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const mainHead = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const needReflow = verdict === 'frontier' && candSha !== mainHead;
  if (verdict === 'frontier' && needReflow) {
    // 回流前只读冲突预检（只读，先于回执/frontier 写入）
    const pre = precheckConflict(repoRoot, mainHead, candSha);
    if (pre.conflict) {
      const cand = candTreeOf(repoRoot, wt.worktree);
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, merge_conflict: true, ...(pre.failClosed ? { precheck_failed: true } : {}), reason: pre.detail, ...cand, at: new Date().toISOString() }, null, 2) + '\n');
      ensureMinimalFrontier(plan, stateDir, baseStates);
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      rejectDie(`冲突预检命中：${pointId} 候选与主树冲突${pre.failClosed ? '（预检 fail-closed：未回落 cherry-pick 硬冲）' : ''}——已 abort、清副本、不进收敛 cherry-pick、不留 CHERRY_PICK_HEAD（清单见 rejects/${pointId}.json）`);
    }
  }
  if (verdict === 'dominated') {
    console.error(`被支配点 ${pointId} 不回流：劣改动不进主树、last_good_sha 不动（dominated 回执照签作证据，副本已清）`);
  }
  // 正本 02-loop-runtime.md:36 定序：写回执 → chain.txt → frontier.json → cherry-pick 回流并推进 last_good_sha（reflow 内部）→ 清副本。
  const fPath = join(stateDir, 'frontier.json');
  const f = existsSync(fPath) ? loadFrontier(fPath) : { epoch: plan.epoch, ruler_version: plan.ruler_version, baseline: { id: 'P0', states: archive[0].states }, points: [], dominated: [], plan_status: 'running', counters: { stale: 0, regress: 0, undecidable: 0, rounds: 0 } };
  if (verdict === 'frontier') {
    const kept = [];
    for (const p of f.points) {
      const dom = judge({ id: p.id, states: p.states, commit: p.commit }, [{ id: pointId, states, commit: receipt.candidate }], plan.dims);
      if (dom.length > 0) f.dominated.push({ id: p.id, dominated_by: pointId, gap: dom[0].gap, evicted_at: receipt.at });
      else kept.push(p);
    }
    f.points = kept;
    f.points.push({ id: pointId, commit: receipt.candidate, states, verdict: 'frontier', entered_at: receipt.at });
  }
  if (verdict === 'dominated') f.dominated.push({ id: pointId, dominated_by: dominators[0].id, gap: dominators[0].gap });
  f.counters.rounds = (f.counters.rounds ?? 0) + 1;
  if (verdict === 'undecidable') f.counters.undecidable = (f.counters.undecidable ?? 0) + 1;
  if (regressHit) f.counters.regress = (f.counters.regress ?? 0) + 1;
  const frontierBest = new Map();
  for (const p of archive) for (const d of plan.dims) {
    const v = p.states?.[d.id];
    if (typeof v !== 'number') continue;
    const cur = frontierBest.get(d.id);
    frontierBest.set(d.id, cur === undefined ? v : (d.dir === 'down' ? Math.min(cur, v) : Math.max(cur, v)));
  }
  const improved = plan.dims.some((d) => {
    const best = frontierBest.get(d.id);
    const v = states[d.id];
    if (best === undefined || typeof v !== 'number') return false;
    return d.dir === 'down' ? v < best : v > best;
  });
  if (verdict === 'frontier' || improved) f.counters.stale = 0;
  else if (verdict === 'dominated') f.counters.stale = (f.counters.stale ?? 0) + 1;
  const stop = deriveStop(f.counters, plan.policy);
  f.plan_status = stop.plan_status;
  f.stop_reason = stop.stop_reason;
  const frontierText = JSON.stringify(f, null, 2) + '\n';
  const receiptPath = join(stateDir, `receipts/${pointId}.json`);
  const receiptText = JSON.stringify(receipt, null, 2) + '\n';
  const chainText = receiptHash(receipt) + '\n';
  const snapTarget = (p) => {
    try { const st = statSync(p); return { p, existed: true, isFile: st.isFile(), bytes: st.isFile() ? readFileSync(p) : null }; }
    catch { return { p, existed: false, isFile: false, bytes: null }; }
  };
  const targets = [snapTarget(receiptPath), snapTarget(prevPath), snapTarget(fPath)];
  const rollbackWrites = () => {
    for (const t of targets) {
      try {
        if (t.isFile) writeAtomic(t.p, t.bytes);
        else if (!t.existed && existsSync(t.p) && statSync(t.p).isFile()) unlinkSync(t.p);
      } catch { /* 尽力回滚普通文件；预置目录等非普通件绝不删 */ }
    }
  };
  try {
    writeAtomic(receiptPath, receiptText);
    writeAtomic(prevPath, chainText);
    writeAtomic(fPath, frontierText);
  } catch (e) {
    rollbackWrites();
    removeWorktree(repoRoot, wt.worktree, wt.branch);
    dropRuntimeFiles();
    die(2, `回执/前沿写盘失败：${e.code ?? e.message}——已回滚本次写入并清副本，主树 HEAD 与 last_good_sha 未推进`);
  }
  if (needReflow) {
    let rf;
    try { rf = reflow(repoRoot, stateDir, candSha); }
    catch (e) { rf = { ok: false, reason: e.message }; }
    if (!rf.ok) {
      const cand = candTreeOf(repoRoot, wt.worktree);
      rollbackWrites();
      mkdirSync(join(stateDir, 'rejects'), { recursive: true });
      writeAtomic(join(stateDir, `rejects/${pointId}.json`), JSON.stringify({ point: pointId, merge_conflict: true, reason: rf.reason, ...cand, at: new Date().toISOString() }, null, 2) + '\n');
      ensureMinimalFrontier(plan, stateDir, baseStates);
      removeWorktree(repoRoot, wt.worktree, wt.branch);
      dropRuntimeFiles();
      die(2, `reflow 失败：${rf.reason}（副本已清；已回滚回执/链/前沿写入，主树无半提交；留痕 rejects/${pointId}.json）`);
    }
  }
  removeWorktree(repoRoot, wt.worktree, wt.branch);
  {
    // 周期归档：每 N 轮把写回后的 frontier 字节按 hash 落快照（回流成功后归档）
    const snapEveryRaw = Number(process.env.RATCHET_SNAPSHOT_EVERY ?? 3);
    const snapEvery = Number.isFinite(snapEveryRaw) && snapEveryRaw > 0 ? snapEveryRaw : 3;
    if ((f.counters?.rounds ?? 0) % snapEvery === 0) {
      const snapDir = join(stateDir, 'frontier.snapshots');
      mkdirSync(snapDir, { recursive: true });
      const afterHash = sha256(frontierText);
      const snapPath = join(snapDir, `${afterHash}.json`);
      if (!existsSync(snapPath)) writeAtomic(snapPath, frontierText);
    }
  }
  // next.md 三问；第三问与 status 的 next_dim_hint 同源（frontierGapHint），不硬编码
  {
    const fCached = existsSync(join(stateDir, 'frontier.json')) ? loadFrontier(join(stateDir, 'frontier.json')) : null;
    const hint = frontierGapHint(fCached?.baseline?.states ?? archive[0].states, fCached?.points ?? [], plan.dims, falsifiedInputsOf(fCached));
    writeAtomic(join(stateDir, 'next.md'), [`# next · ${pointId} 后`, '', `1. 上一点被谁支配：${verdict === 'dominated' ? dominators.map((x) => x.id).join('、') : '无人（在前沿）'}`, `2. 哪一维差多少：${Object.entries(delta).map(([k, v]) => `${k} ${v.value > 0 ? '+' : ''}${v.value}${v.ci95 ? ` [${v.ci95.map((x) => Math.round(x * 100) / 100).join(', ')}]` : ''}`).join(' · ')}（${ciKind === 'bootstrap95' ? `ci.kind=bootstrap95 seed=${ciSeed}` : 'CI 无，ci.kind=none'}）`, `3. 建议动 ${hint.dim}（按 next_dim_hint=${hint.source}：前沿覆盖缺口最大的维）。`].join('\n') + '\n');
  }
  dropRuntimeFiles();
  const out = { point: pointId, states, delta, verdict, dominated_by: receipt.dominated_by, payload_hash: payloadHash(receipt), receipt_hash: receiptHash(receipt), cost: receipt.cost };
  console.log(opts.json ? JSON.stringify(out) : JSON.stringify(out, null, 2));
  return 0;
}

/** F3：next_dim_hint 按前沿覆盖缺口算（结论闸「维度覆盖」的缺口指向）——
 *  各维取前沿点对基线的归一改善最大值，缺口最大（= 改善最小、最未被覆盖）的维即下一个该动的维；
 *  无档案（无前沿点或无 plan）时回落 dims[0]，来源标 dims-first */
/** 证伪维集：上批 dominated 点 delta<0 的维（value 须为 number，字符串型 "-3" 不算）——该方向已证伪，选维时不再派。
 *  dims 给了即按方向归一（down 维取 -value）后判 <0：down 维读数上涨是变差，裸 value<0 会把「terms 恶化」漏成未证伪；
 *  dims 缺省（旧调用）退化为原行为 */
export function falsifiedDimsOf(inputs, dims = undefined) {
  const dirOf = new Map((dims ?? []).map((d) => [d.id, d.dir]));
  const out = new Set();
  for (const x of inputs ?? []) {
    // Array.isArray 跳过（双保险）：replan 入口已对数组型 delta die，此处防其他调用入口把数组送进来——
    // typeof [] === 'object' 会过前半条件，Object.entries 得索引键 "0" 而写进证伪集
    if (x?.verdict !== 'dominated' || !x.delta || typeof x.delta !== 'object' || Array.isArray(x.delta)) continue;
    // 已归一的证伪集回灌（falsifiedInputsOf）：直取不再按 value 归一——哨兵 value 对 down 维反向
    if (x.falsified === true) { for (const d of Object.keys(x.delta)) out.add(d); continue; }
    for (const [d, v] of Object.entries(x.delta)) {
      if (typeof v?.value !== 'number') continue;
      const dir = dirOf.get(d);
      if ((dir === 'down' ? -v.value : v.value) < 0) out.add(d);
    }
  }
  return out;
}
/** frontier.falsified_dims → inputs 形态（只供 frontierGapHint 消费；无字段 = 旧档案 = 空集，行为与改前逐字相同）。
 *  集合已在 replan 侧按方向归一算过（falsifiedDimsOf(inputs, plan.dims)），此处标 falsified:true 让 falsifiedDimsOf 直取、不再按 value 二次归一
 *  （down 维哨兵 value=-1 若再归一即被反向误判为「未证伪」） */
function falsifiedInputsOf(f) {
  const dims = f?.falsified_dims;
  if (!Array.isArray(dims) || dims.length === 0) return [];
  return [{ verdict: 'dominated', falsified: true, delta: Object.fromEntries(dims.map((d) => [d, { value: -1 }])) }];
}
export function frontierGapHint(baselineStates, points, dims, inputs = []) {
  if (!baselineStates || !points || points.length === 0 || dims.length === 0) {
    return { dim: dims[0]?.id ?? 'assert', source: 'dims-first' };
  }
  const normalized = (v, dir) => (dir === 'down' ? -v : v); // 归一成「越大越好」
  let best = null;
  // 证伪维先剔除；全部候选都证伪则不排除（唯一候选例外）。inputs 缺省 [] ⇒ 行为与改前逐字相同；dims 同传以按方向归一
  const falsified = falsifiedDimsOf(inputs, dims);
  const candidates = dims.filter((d) => !falsified.has(d.id));
  const pool = candidates.length > 0 ? candidates : dims;
  for (const d of pool) {
    const imp = Math.max(...points.map((p) => normalized(p.states?.[d.id] ?? 0, d.dir) - normalized(baselineStates[d.id] ?? 0, d.dir)));
    if (best === null || imp < best.imp) best = { id: d.id, imp }; // 并列取 dims 序在前者
  }
  return { dim: best.id, source: 'frontier-gap' };
}

// ---------- status ----------
export function status(opts) {
  const stateDir = opts.stateDir;
  // --plan 对 status 可选：缺省路径无文件时只读前沿档案，不炸（AGENTS §6 示例不传 --plan）；
  // 但人显式写的 --plan 路径（planExplicit）容不得静默降级——写错即 rc=2，否则「只读前沿」冒充成功
  let plan = null;
  if (opts.plan) {
    if (existsSync(opts.plan)) plan = loadPlan(opts.plan);
    // 无 plan 文件：只有「缺省路径」可降级为只读前沿（AGENTS §6 示例不传 --plan）；显式路径写错即 rc=2
    else if (opts.planExplicit) die(2, `缺文件：${opts.plan}`);
    else if (!existsSync(join(stateDir, 'frontier.json'))) die(2, `无 plan 亦无前沿档案：${stateDir}——先 plan init（空目录报 running/rc=0 会把「没开始」读成「在跑」）`);
  }
  const fPath = join(stateDir, 'frontier.json');
  // 读档过 loadFrontier（根值类型闸）：此前此处裸 readJson，frontier.json 为 [] / "str" 时 rc=0 出绿、为 null 时走到 counters 才炸——
  // 「无 plan 只读前沿」是 status 的正式入口，不得比其它读点少一道闸。
  const frontier = existsSync(fPath) ? loadFrontier(fPath) : { points: [], counters: { stale: 0, regress: 0, undecidable: 0, rounds: 0 }, plan_status: 'running', stop_reason: null };
  const c = frontier.counters ?? { stale: 0, regress: 0, undecidable: 0, rounds: 0 };
  // 缺失（undefined）视同 running；显式 null 原样透出——`??` 会把 null 与 undefined 一并洗回 running，
  // 与 stopGate 注释「status 只读不拦、原样透出非法值」矛盾：null 是非法值，洗成 running 即掩盖篡改痕迹。
  // 与 `[]` / `true` / 数字同待遇：非四合法值一律按字面透出，由读的人对照 §12 判
  const st = frontier.plan_status === undefined ? 'running' : frontier.plan_status;
  // 三态可达性：counter 达阈即报对应态（0 点 plan 报 running/stopped 骨架字段齐）
  const pol = plan?.policy ?? { stop_after_stale: 3, stop_after_regress: 2, stop_after_all_undecidable: 3 };
  const reportable = [ 'stopped', 'blocked', 'exhausted' ];
  // wouldBe 与 replan / runOnce 同源 deriveStop：原手算只看 stale / regress / undecidable / rounds 四项——
  // 手改 plan_status=running 后 counters 仍达阈，status 照报 running；stop_reason 又原样读档案，
  // 与 wouldBe 两头各算各的。现与 replan 同式：按计数器推态，推得 running 才沿用档案态；stop_reason 随态走——
  // wall 是唯一不经 deriveStop 的停因（loop 层累加另判），档案 stop_reason=wall 时态与因一并透出 stopped/wall——
  // 不被 running 洗掉，也不许态因脱钩（否则会出现 running/wall 自相矛盾）
  const polFull = plan?.policy ?? { ...pol, max_rounds: Infinity };
  const derived = deriveStop({ ...c, rounds: polFull.max_rounds <= (c.rounds ?? 0) ? polFull.max_rounds : 0 }, polFull);
  // exit / ledger_changed 同 wall：不经 deriveStop（exit-check 写结果的停因），档案里是这两个因时态与因一并透出，
  // 不被计数器重算洗回 running（Exit 达成 = stopped/exit；台账被改 = blocked/ledger_changed）
  const exemptStop = frontier.stop_reason === 'wall' ? { status: 'stopped', reason: 'wall' }
    : frontier.stop_reason === 'exit' ? { status: 'stopped', reason: 'exit' }
      : frontier.stop_reason === 'hang' ? { status: 'stopped', reason: 'hang' }
        : frontier.stop_reason === 'ledger_changed' ? { status: 'blocked', reason: 'ledger_changed' } : null;
  const wouldBe = exemptStop ? exemptStop.status : derived.plan_status === 'running' ? st : derived.plan_status;
  const reasonWouldBe = exemptStop ? exemptStop.reason : derived.plan_status === 'running' ? (frontier.stop_reason ?? null) : derived.stop_reason;
  const hint = frontierGapHint(frontier?.baseline?.states, frontier.points, plan?.dims ?? [], falsifiedInputsOf(frontier));
  // policy_source：无 plan 时 max_rounds 按无穷算（rounds 永不达阈），与带 --plan 时的 exhausted/rounds 口径不同——透出读数口径，不让人把两处读数当同值
  // points_left 按本批 id 在 receipts ∪ rejects 中的完成数算：修前 `plan.points.length − counters.rounds` 是跨批失真——
  // rounds 是历史总轮数（不随 replan 归零），首批 3 点跑满 replan 出 12 新点后报 12−3=9（实应 12），next_action 被推成 replan。
  // 完成集只认 state-dir 实物：receipts/*.json.point 与 rejects/*.json.point（runOnce 两处留痕同键）
  const doneIds = new Set();
  for (const sub of ['receipts', 'rejects']) {
    const d = join(stateDir, sub);
    if (!existsSync(d)) continue;
    for (const n of readdirSync(d)) {
      if (!n.endsWith('.json')) continue;
      try { const pt = readJson(join(d, n))?.point; if (typeof pt === 'string') doneIds.add(pt); } catch { /* 坏留痕不计 */ }
    }
  }
  const pointsLeft = plan ? (plan.points ?? []).filter((p) => !doneIds.has(p.id)).length : null;
  const out = { rounds: c.rounds ?? 0, frontier_points: (frontier.points ?? []).length, plan_status: wouldBe, stop_reason: reasonWouldBe, policy_source: plan ? 'plan' : 'default', reportable_states: reportable, counters: c, next_dim_hint: hint.dim, next_dim_hint_source: hint.source, points_left: pointsLeft };
  // stopped/stale 收口说明的补充读数：上批留痕分型从 frontier.json 取（replan 写，「本批是哪几点」换 plan 后只有那里记得住）——
  // stale 现兼计「零回执且有可信收敛型留痕」的批，报错文案仍须点名「查 runner 或补提案」，不让人读成「搜索已收敛」
  // stale 一源按轮（runOnce）一源按批（replan），文案用『次』不细分，不印 rounds——它是总轮数非被支配数；人类可读文案只在 frontier 真有 rejected_last_batch 时才出留痕分型，合成默认对象仅供 --json 字段齐全
  const staleStop = out.plan_status === 'stopped' && out.stop_reason === 'stale';
  if (staleStop) out.rejected_last_batch = frontier.rejected_last_batch ?? { noop: 0, dup_of: 0 };
  // next_action：停机态必须自带下一步，否则 exhausted / noop 会被读成「没活了」。
  // 「本批零入账」与「点已跑完」在读数上都是 exhausted，但下一步相反：前者要换 runner 或 replan，后者才开新一轮。
  // 判据取 frontier.points 空 + rejected_last_batch.noop>0 —— 两者同现即本批被拒，不是余量耗尽。
  const left = out.points_left ?? 0;
  const zeroAccepted = (frontier.points ?? []).length === 0;
  const noopBatch = (frontier.rejected_last_batch?.noop ?? 0) > 0;
  const noPlan = out.points_left === null;
  const emptyPoints = Boolean(plan && (!Array.isArray(plan.points) || plan.points.length === 0));
  out.next_action = noPlan && (out.plan_status === 'running' || out.plan_status === 'exhausted')
    ? '补 --plan <plan.json> 或把 plan.json 放到 <state-dir>/plan.json 后再查 status（未读到 plan，无法判断余点）'
    : out.plan_status === 'running' ? (emptyPoints ? '先在 plan.json 填 points 再 run（当前 plan.points 为空）' : (left > 0 ? 'run' : 'replan'))
    : out.plan_status === 'exhausted'
      ? (out.stop_reason === 'rounds' && left > 0 ? `轮数预算到顶但余点未跑完（points_left=${left}，exhausted 不拦 run 可续跑；如需换批请调整预算或计划）` : (zeroAccepted && noopBatch ? 'replan 或换 runner：本批零入账、点未跑，不当作穷尽' : 'replan 换 points 后续跑：本批点已跑完（plan init 不覆盖既有 plan，勿直接重跑）'))
      : out.stop_reason === 'exit' ? '人收口：出口已达成（stopped/exit），须 S2 裁决 PASS（或升级/人裁）后按 02 §2 状态机收口，不再跑点'
        : out.stop_reason === 'hang' ? '排查挂死：看门狗判死（stopped/hang）——超 max_wall_seconds 无新回执/心跳刷新，查 runner 为何不推进后显式 reopen'
          : out.stop_reason === 'ledger_changed' ? '回台账重议：台账签收后被改（blocked/ledger_changed），须重签并显式 reopen 后再跑'
            : `按 stop_reason=${out.stop_reason} 处置：stale→换 runner 或补提案 · regress→查 runner 或改 base_sha · undecidable→查尺子（读数全零或候选与基线同树） · wall→加预算`;
  // ---- status 扩 5 字段——全从 state-dir 实物件聚合（不写 frontier 镜像键，frontier.json 键集合不变）----
  // ledger_done：台账 check 现跑通过条数/台账条目总数（与 report 的完成度同一函数；无台账/空台账/无可跑树 → not-measured，不写 0）
  // out_of_scope_total：rejects/ 带 out_of_scope 字段的实物件数（按文件名去重，与 report 偏离度分子同源）
  // reopen_count：reopen-*.json 实物件数；blocked_events：blocked 段按段键（stop_reason + 当时已有 reopen 件数）去重计数
  // escalation_count：T10 escalations 留痕未落地 → 恒字面 not-measured（不写 0）
  const ledgerDone = (() => {
    const lp = join(stateDir, 'ledger.json');
    if (!existsSync(lp)) return 'not-measured';
    try {
      const rawL = parseLedger(lp);
      if (isObj(rawL) && Array.isArray(rawL.entries) && rawL.entries.length === 0) return 'not-measured';
      const led = validateLedger(rawL);
      const mc = measureCompletion({ repoRoot: opts.repo ?? REPO_ROOT, stateDir, ledger: led, plan });
      return mc.status === 'measured' ? `${mc.numerator}/${mc.denominator}` : 'not-measured';
    } catch { return 'not-measured'; } // 台账坏/不可信：status 只读不拦，读数记 not-measured
  })();
  out.ledger_done = ledgerDone;
  out.out_of_scope_total = deviationAggregate(stateDir).out_of_scope_files;
  out.reopen_count = reopenFiles(stateDir).length;
  out.blocked_events = countBlockedSegments(stateDir, frontier);
  out.escalation_count = 'not-measured';
  // findings 列（只读侧车聚合；不计偏离度分母/分子，不增维）。空集 count=0、ids=[]、items=[]。
  const findings = scanFindings(stateDir);
  out.findings = { count: findings.length, ids: findings.map((x) => x.id), items: findings.map(({ point, issue, source, at }) => ({ point, issue, source, at })) };
  if (opts.json) console.log(JSON.stringify(out));
  else {
    const lines = Object.entries(out).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
    // 四种 plan 级停因各一句收口说明：blocked 态原本只打键值行，读的人不知道卡在哪、下一步做什么
    const stopLine = {
      stale: () => `stopped/stale：连续 ${c.stale ?? 0} 次无进步（被支配${(frontier.rejected_last_batch?.noop ?? 0) + (frontier.rejected_last_batch?.dup_of ?? 0) > 0 ? `或零回执批留痕空转 ${frontier.rejected_last_batch.noop} / 重复 ${frontier.rejected_last_batch.dup_of}` : ''}；阈 ${pol.stop_after_stale}）——搜索空间在当前 runner 下已无进步方向，换 runner 或补提案`,
      regress: () => `blocked/regress：对直接基线（plan.base_sha）连 ${c.regress ?? 0} 轮变差（阈 ${pol.stop_after_regress}）——runner 产出劣于基线，查 runner 或改 base_sha`,
      undecidable: () => `blocked/undecidable：连 ${c.undecidable ?? 0} 轮判不出优劣（阈 ${pol.stop_after_all_undecidable}）——尺子读数全零或候选与基线同树，查尺子或 runner`,
      exit: () => 'stopped/exit：出口达成（三判据全过）——人收口，按 02 §2 状态机走，不再跑点',
      hang: () => 'stopped/hang：看门狗判死——超 max_wall_seconds 无新回执/心跳刷新，进程组已回收；查 runner 为何挂住后显式 reopen',
      ledger_changed: () => 'blocked/ledger_changed：台账签收后被改，三处 sha 不一致——回台账重议，重签后显式 reopen',
    };
    const sl = out.plan_status !== 'running' && out.stop_reason && stopLine[out.stop_reason] ? stopLine[out.stop_reason]() : null;
    if (sl) lines.push(sl);
    console.log(lines.join('\n'));
  }
  return 0;
}

// ---------- RP 报表底盘 + reopen / report（reopen · report · status 五字段同源） ----------
// 台账解析/校验/hash/信封一律 import 自 lib/ledger.mjs（parseLedger / validateLedger / ledgerFileSha / EXIT / envelope /
// emitEnvelope），本段只做入口 / 参数 / state-dir 实物聚合 / 输出分流；不建 frontier 镜像键（frontier.json 仍守
// frontier.schema.json 闭集，另增键即不合 schema）。量不到一律写 not-measured，不写 0。
const REOPEN_FILE_RE = /^reopen-(\d+)\.json$/;
// merge_conflict 为故障型第七型（㉕ 裁定归故障型）；与其余故障型同待遇——进偏离度分母、不进分子（分子只计 out_of_scope），不计 stale。
const REJECT_FAULT_KEYS = ['runner_failed', 'out_of_scope', 'degenerate', 'already_issued', 'merge_conflict'];
const notMeasuredMetric = (unit, reason) => ({ status: 'not-measured', value: 'not-measured', numerator: null, denominator: null, fraction: 'not-measured', unit, reason });
const measuredMetric = (unit, numerator, denominator, extra = {}) => ({ status: 'measured', value: numerator / denominator, numerator, denominator, fraction: `${numerator}/${denominator}`, unit, ...extra });

/** state-dir 内 reopen-<n>.json 实物件（按 n 升序；按件 id 去重——同名只算一件） */
function reopenFiles(stateDir) {
  if (!stateDir) return [];
  let names = [];
  try { names = readdirSync(stateDir).sort(); } catch { return []; }
  const seen = new Set();
  const out = [];
  for (const name of names) {
    const m = REOPEN_FILE_RE.exec(name);
    if (!m || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, n: Number(m[1]), path: join(stateDir, name) });
  }
  return out.sort((a, b) => a.n - b.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function safeReadJsonFile(p) {
  try { return { ok: true, value: readJson(p) }; }
  catch (e) { return { ok: false, error: e instanceof Fatal ? e.message : String(e?.message ?? e) }; }
}

function listJsonFiles(dir) {
  try { return readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
}

/** 故障型字段布尔化：null/undefined/false/空数组都不算真（与 isOutOfScope 同口径；[] 不判故障） */
function truthyField(v) {
  if (v === null || v === undefined || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

/** rejects/ 留痕「带 out_of_scope 字段」判据：字段存在且非空（rejects/<id>.json 一件一点；按文件名去重） */
function isOutOfScope(obj) {
  if (!isObj(obj) || !Object.hasOwn(obj, 'out_of_scope')) return false;
  return truthyField(obj.out_of_scope);
}

/** state-dir/rejects/*.json 实物聚合：文件清单（out_of_scope 件数与六型分型在 deviationAggregate 同口径计算）；
 *  replan-*.json 批索引不另计；同 id 重复件判伪只计一件 */
function scanRejects(stateDir) {
  const dir = join(stateDir, 'rejects');
  const files = [];
  const seen = new Set();
  for (const name of listJsonFiles(dir)) {
    if (/^replan-.*\.json$/.test(name)) continue;
    const id = name.slice(0, -'.json'.length);
    if (seen.has(id)) continue;
    seen.add(id);
    const r = safeReadJsonFile(join(dir, name));
    const obj = r.ok && isObj(r.value) ? r.value : null;
    files.push({ name, id, obj });
  }
  return { files };
}

/** findings 实物载体：<state-dir>/findings/<id>.json 侧车（S2/外部写入，ratchet 只读消费）。
 *  口径：findings 只进 report 列与 replan 输入；不进 plan.dims、不进 measureAll、不新增尺子维。坏件/缺件不计。 */
function scanFindings(stateDir) {
  const dir = join(stateDir, 'findings');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of listJsonFiles(dir)) {
    const id = name.slice(0, -'.json'.length);
    const r = safeReadJsonFile(join(dir, name));
    const obj = r.ok && isObj(r.value) ? r.value : null;
    if (!obj || typeof obj.point !== 'string') continue;
    out.push({ id, point: obj.point, issue: typeof obj.issue === 'string' ? obj.issue : '', source: typeof obj.source === 'string' ? obj.source : 'unknown', at: typeof obj.at === 'string' ? obj.at : null });
  }
  return out;
}

/** 六型互斥分型（故障型 4 型优先于收敛型 2 型；[]/null/undefined/false 不判故障，与 isOutOfScope 同口径） */
function classifyReject(obj) {
  if (!obj) return null;
  const fault = REJECT_FAULT_KEYS.find((k) => k === 'out_of_scope' ? isOutOfScope(obj) : truthyField(obj[k]));
  if (fault) return fault;
  if (obj.noop === true) return 'noop';
  if (truthyField(obj.dup_of)) return 'dup_of';
  return null;
}

/** 偏离度聚合（report 与 status 同口径）：
 *  分子 = rejects/ 内 out_of_scope 留痕件数（一件一点、按文件名去重、跳过 replan-*.json）；
 *  分母 = 已发点数 = receipts/*.json ∪ rejects/*.json 按 id；跨 receipts/rejects 同 id 按跨目录文件名 id 交集判伪剔除——
 *  判伪件不计入分母、不计入分子，raw.dup_forged_ids 列名（台账 §5「同 id 重复件判伪、不计入分母」）。 */
function deviationAggregate(stateDir) {
  const rej = scanRejects(stateDir);
  const receiptIds = new Set(listJsonFiles(join(stateDir, 'receipts')).map((n) => n.slice(0, -'.json'.length)));
  const rejectIds = new Set(rej.files.map((f) => f.id));
  const dupForged = [...receiptIds].filter((id) => rejectIds.has(id)).sort();
  const forgedSet = new Set(dupForged);
  const realRejects = rej.files.filter((f) => !forgedSet.has(f.id));
  const breakdown = { runner_failed: 0, out_of_scope: 0, degenerate: 0, already_issued: 0, merge_conflict: 0, noop: 0, dup_of: 0 };
  let outOfScope = 0;
  for (const f of realRejects) {
    const cls = classifyReject(f.obj);
    if (cls) breakdown[cls] += 1;
    if (f.obj && isOutOfScope(f.obj)) outOfScope += 1;
  }
  const issuedIds = new Set([...receiptIds, ...rejectIds].filter((id) => !forgedSet.has(id)));
  return {
    issued_points: issuedIds.size,
    out_of_scope_files: outOfScope,
    reject_breakdown: breakdown,
    dup_forged_ids: dupForged,
    reject_files: rej.files.length,
    real_reject_files: realRejects.length,
  };
}

/** blocked 停机段按段键去重：段键 = stop_reason + 当时已有 reopen-*.json 件数。
 *  实物聚合：每个 reopen 件若 prev_status=blocked → 记一段（该件之前已有 i 件 reopen ⇒ 段键 reason#i）；
 *  当前 frontier.plan_status=blocked → 记一段（键 reason#现有 reopen 件数）。同段多次 status 读数不重复计。 */
function countBlockedSegments(stateDir, frontier) {
  const rfs = reopenFiles(stateDir);
  const keys = new Set();
  rfs.forEach((rf, idx) => {
    const r = safeReadJsonFile(rf.path);
    if (r.ok && isObj(r.value) && r.value.prev_status === 'blocked') keys.add(`${r.value.prev_stop_reason ?? 'unknown'}#${idx}`);
  });
  if (isObj(frontier) && frontier.plan_status === 'blocked') keys.add(`${frontier.stop_reason ?? 'unknown'}#${rfs.length}`);
  return keys.size;
}

/** 现跑树：last_good_sha（缺失回落 plan.base_sha），commit 须可解析；取不到返 null（读数 not-measured，不猜） */
function resolveMeasureTree(repoRoot, stateDir, plan) {
  const lgPath = join(stateDir, 'last_good_sha');
  let sha = null;
  if (existsSync(lgPath)) {
    let txt = '';
    try { txt = readFileSync(lgPath, 'utf8').trim(); } catch { return null; }
    if (!/^[0-9a-f]{7,40}$/.test(txt)) return null;
    sha = txt;
  } else if (plan && typeof plan.base_sha === 'string') sha = plan.base_sha;
  if (!sha) return null;
  try { execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${sha}^{commit}`], { stdio: 'pipe' }); } catch { return null; }
  return sha;
}

const REPORT_CHECK_TIMEOUT_MS = Number(process.env.RATCHET_REPORT_CHECK_TIMEOUT_SEC ?? 120) * 1000;
/** 完成度现跑（与 exit-check 判据 2 同口径）：隔离 worktree（建在系统 tmpdir，不写 state-dir）+ cwd 冻结为 worktree 根；
 *  逐条 check 现跑，rc === expect_rc 计分子；not-evaluable / 未达 / not-evaluated 条目进分母、不计分子。 */
function measureCompletion({ repoRoot, stateDir, ledger, plan }) {
  const denominator = ledger.entries.length;
  if (denominator === 0) return { status: 'not-measured', numerator: null, denominator: null, reason: '台账条目数为 0（分母 0）' };
  const tree = resolveMeasureTree(repoRoot, stateDir, plan);
  if (!tree) return { status: 'not-measured', numerator: null, denominator, tree: null, reason: '无可现跑的树（缺 last_good_sha / plan.base_sha 或其 commit 不可解析）' };
  let tmpRoot = null;
  let wt = null;
  const passed = [];
  const notMet = [];
  try {
    try {
      tmpRoot = mkdtempSync(join(tmpdir(), 'ratchet-report-'));
      wt = join(tmpRoot, 'wt');
      execFileSync('git', ['-C', repoRoot, 'worktree', 'add', '--detach', wt, tree], { stdio: 'pipe' });
    } catch (e) {
      return { status: 'not-measured', numerator: null, denominator, tree, reason: `隔离 worktree 建不出（${String(e?.message ?? e).split('\n')[0].slice(0, 120)}）` };
    }
    for (const entry of ledger.entries) {
      const ev = checkEvaluable(entry);
      if (!ev.ok) { notMet.push({ id: entry.id, reason: `not-evaluable：${ev.reason}` }); continue; }
      const cmd = entry.check.cmd.trim();
      const want = entry.check.expect_rc;
      let rc = null;
      try {
        execFileSync('sh', ['-c', cmd], { cwd: wt, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: REPORT_CHECK_TIMEOUT_MS, env: { ...process.env, RATCHET_REPORT_TREE: tree, RATCHET_REPORT_WORKTREE: wt } });
        rc = 0;
      } catch (e) {
        if (typeof e.status === 'number') rc = e.status;
        else { notMet.push({ id: entry.id, reason: `not-evaluable：check 未跑出退出码（${e.code ?? e.signal ?? e.message}）` }); continue; }
      }
      if (rc === want) passed.push(entry.id);
      else notMet.push({ id: entry.id, reason: `check 未达：rc=${rc} ≠ 预期 ${want}` });
    }
  } finally {
    if (wt) { try { execFileSync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', wt], { stdio: 'pipe' }); } catch { /* 尽力 */ } }
    if (tmpRoot) { try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 尽力 */ } }
    try { execFileSync('git', ['-C', repoRoot, 'worktree', 'prune'], { stdio: 'pipe' }); } catch { /* 尽力 */ }
  }
  return { status: 'measured', numerator: passed.length, denominator, tree, passed, not_met: notMet };
}

// ---------- reopen（显式重开 = 清 counters + 改 running + 落 reopen-<n>.json） ----------
/** 测试专用故障注入点（仅 RATCHET_REOPEN_CRASH_AT 精确命中才触发；正常路径零行为） */
function reopenCrashPoint(stage) {
  if (process.env.RATCHET_REOPEN_CRASH_AT === stage) process.kill(process.pid, 'SIGKILL');
}

/** wx 正本独占 + 无半写：临时件 wx 写全 + fsync → linkSync 到正本（原子独占：已存在即 EEXIST，不覆盖）→ 删临时件。
 *  kill -9 落在任一窗：要么正本不存在（只剩死 pid 临时件，下次清理），要么正本已是完整全文——绝无半写 JSON。 */
function exclusiveWriteAtomic(p, data, crash = null) {
  const tmp = `${p}.tmp-${process.pid}-${Date.now().toString(36)}-${(tmpSeq++).toString(36)}`;
  let fd = -1;
  try {
    fd = openSync(tmp, 'wx');
    try { writeFileSync(tmp, data, { fd }); fsyncSync(fd); } finally { closeSync(fd); fd = -1; }
    if (crash) crash('after-reopen-tmp');
    linkSync(tmp, p); // 目标已存在 → EEXIST（正本不覆盖、不重试换号）
    if (crash) crash('after-reopen-link');
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* 已删/未建 */ }
    throw e;
  }
  try { unlinkSync(tmp); } catch { /* 已被清 */ }
}

/** 清死 pid 遗留的 reopen 临时件与 WAL 补完占位件（活进程的件不碰）。
 *  临时件命名 `reopen-<n>.json.tmp-<pid>-<ts>-<seq>`；补完占位件命名 `reopen-<n>.resuming`（固定路径，内容记 owner_pid），
 *  两者都不匹配 `^reopen-\d+\.json$` 计数正则，不计入 reopen_count / report / status 实物聚合。 */
const REOPEN_TMP_RE = /^reopen-\d+\.json\.tmp-(\d+)-[0-9a-z]+-[0-9a-z]+$/;
const RESUME_SLOT_RE = /^reopen-(\d+)\.resuming$/;
function cleanDeadReopenTemps(stateDir) {
  let names = [];
  try { names = readdirSync(stateDir); } catch { return; }
  const isDeadPid = (pid) => {
    if (!Number.isInteger(pid) || pid === process.pid) return false;
    try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
  };
  for (const name of names) {
    let m = REOPEN_TMP_RE.exec(name);
    if (m) { if (isDeadPid(Number(m[1]))) { try { unlinkSync(join(stateDir, name)); } catch { /* 竞态已清 */ } } continue; }
    m = RESUME_SLOT_RE.exec(name);
    if (m) {
      const ex = safeReadJsonFile(join(stateDir, name));
      const ownerPid = ex.ok && isObj(ex.value) ? ex.value.owner_pid : null;
      if (isDeadPid(ownerPid)) { try { unlinkSync(join(stateDir, name)); } catch { /* 竞态已清 */ } }
    }
  }
}

/** 读既有占位件记的 owner_pid；读不到（对手写窗口内 / 损坏）返 null，调用方不得据此删对手占位。 */
function readSlotOwnerPid(path) {
  const ex = safeReadJsonFile(path);
  if (ex.ok && isObj(ex.value) && Number.isInteger(ex.value.owner_pid)) return ex.value.owner_pid;
  return null;
}

/** WAL 滚动补完独占仲裁（无 flock / 无持久锁文件）：以固定路径 `reopen-<n>.resuming` 的 `openSync('wx')` 原子创建
 *  瞬态占位件抢「补完权」。wx 独占创建本身即互斥：目标已存在即 EEXIST——读既有占位的 owner_pid：活 → 对手 in-flight
 *  拒；读不到 owner pid（对手写窗口内）→ 不删对手占位，短暂退让后重试；owner 显式死 pid 才回收占位重试。
 *  占位件只在补完临界区内存在：成功/失败/重跑后即 unlink；kill -9 落在占位后留死 pid 瞬态件，下次清理可回收。
 *  返回 { ok:true, path, name } 或 { ok:false, ownerPid }。 */
function acquireResumeSlot(stateDir, n) {
  const slotName = `reopen-${n}.resuming`;
  const path = join(stateDir, slotName);
  const spin = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* 退让 */ } };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let fd = -1;
    try {
      fd = openSync(path, 'wx');
      writeFileSync(path, JSON.stringify({ schema: 'reopen/resume-v1', n, owner_pid: process.pid, at: new Date().toISOString() }, null, 2) + '\n', { fd });
      fsyncSync(fd);
      closeSync(fd); fd = -1;
      return { ok: true, path, name: slotName };
    } catch (e) {
      if (fd >= 0) { try { closeSync(fd); } catch { /* 尽力 */ } }
      if (e.code !== 'EEXIST') throw e;
      const ownerPid = readSlotOwnerPid(path);
      let alive = false;
      if (ownerPid !== null && ownerPid !== process.pid) {
        try { process.kill(ownerPid, 0); alive = true; } catch (x) { alive = x.code === 'EPERM'; }
      } else if (ownerPid === process.pid) {
        alive = true;
      }
      if (alive) return { ok: false, ownerPid };
      if (ownerPid === null) { spin(10); continue; } // 对手写窗口内，不删占位，退让重试
      try { unlinkSync(path); } catch { /* 竞态已清 */ }
    }
  }
  return { ok: false, ownerPid: null };
}

export function reopen(opts) {
  const json = Boolean(opts.json);
  const stateDir = opts.stateDir;
  const by = typeof opts.by === 'string' ? opts.by.trim() : '';
  const reason = typeof opts.reason === 'string' ? opts.reason.trim() : '';
  const errData = { reopen_op: 'reopen', state_dir: stateDir };
  const emitErr = (code, msg, extra = {}) => {
    emitEnvelope(envelope(false, code, { ...errData, ...extra }, [msg]), { json, human: msg });
    return code;
  };
  if (by === '' || reason === '') return emitErr(EXIT.USAGE, 'reopen 缺参数：须给 --by <谁> 与 --reason <为什么>（显式重开须留痕谁/为什么）');
  const fp = join(stateDir, 'frontier.json');
  if (!existsSync(fp)) return emitErr(EXIT.USAGE, `reopen 缺前沿档案：${fp}（先跑一批）`);
  let fText = '';
  let frontier = null;
  try {
    fText = readFileSync(fp, 'utf8');
    frontier = loadFrontier(fp);
  } catch (e) { if (e instanceof Fatal) return emitErr(e.code === 4 ? 4 : 2, e.message); throw e; }
  const fSha = sha256(fText);
  cleanDeadReopenTemps(stateDir);
  // 既有 reopen 正本形状检查：坏件/不合形状 → rc=4 拒（正本不覆盖、不放行）
  const rfs = reopenFiles(stateDir);
  const records = [];
  for (const rf of rfs) {
    const r = safeReadJsonFile(rf.path);
    if (!r.ok || !isObj(r.value) || typeof r.value.prev_frontier_sha256 !== 'string' || typeof r.value.prev_status !== 'string') {
      return emitErr(EXIT.REFUSE, `reopen 拒：${rf.name} 不合 reopen 记录形状（坏 JSON 或缺 prev_status / prev_frontier_sha256）——正本不覆盖、不放行`, { reopen_file: rf.path });
    }
    records.push({ ...rf, rec: r.value });
  }
  // 台账（若在）：解析/校验/hash 走 lib/ledger.mjs；坏台账 → rc=4 拒（先修台账再重开）
  const ledgerExplicit = opts.ledger !== null && opts.ledger !== undefined;
  const ledgerPath = ledgerExplicit ? opts.ledger : join(stateDir, 'ledger.json');
  let ledgerUsed = null;
  let ledgerSha = null;
  if (existsSync(ledgerPath)) {
    try { validateLedger(parseLedger(ledgerPath)); ledgerSha = ledgerFileSha(ledgerPath); ledgerUsed = ledgerPath; }
    catch (e) { if (e instanceof Fatal) return emitErr(EXIT.REFUSE, `reopen 拒：台账不可信（${e.message}）——先修台账再重开`); throw e; }
  } else if (ledgerExplicit) {
    return emitErr(EXIT.USAGE, `reopen 缺台账：${ledgerPath}`);
  }
  // 前置自检（fail-closed 拒即零留痕）：在落任何 reopen 正本之前，先校验当前 frontier 的必填/类型/四值闸。
  // 形状不合 → rc=4 拒，state-dir 零新件（不落 reopen-<n>.json、不留 .tmp/占位件；既有文件逐字节不动）。
  const validateFrontierShape = (f) => {
    const missing = EXIT_FRONTIER_REQUIRED.filter((k) => f[k] === undefined);
    const baselineOk = isObj(f.baseline) && typeof f.baseline.id === 'string' && isObj(f.baseline.states);
    const countersOk = isObj(f.counters) && ['stale', 'regress', 'undecidable', 'rounds'].every((k) => Number.isInteger(f.counters[k]) && f.counters[k] >= 0);
    const shapeOk = Array.isArray(f.points) && Array.isArray(f.dominated) && Number.isInteger(f.epoch) && Number.isInteger(f.ruler_version);
    const psOk = f.plan_status === undefined || LEGAL_PLAN_STATUS.has(f.plan_status);
    if (missing.length > 0 || !baselineOk || !countersOk || !shapeOk || !psOk) {
      const why = `缺 ${missing.join(',') || '无'}；baseline ${baselineOk ? 'ok' : '坏'}；counters ${countersOk ? 'ok' : '坏'}；points/dominated ${Array.isArray(f.points) && Array.isArray(f.dominated) ? 'ok' : '坏'}；epoch/ruler_version 须整数；plan_status 四值闸 ${psOk ? 'ok' : `非法 ${JSON.stringify(f.plan_status)}`}`;
      return { ok: false, code: EXIT.REFUSE, msg: `reopen 拒（fail-closed）：frontier.json 不合 frontier.schema.json 必填（${why}）——不改态` };
    }
    return { ok: true };
  };
  const pre = validateFrontierShape(frontier);
  if (!pre.ok) return emitErr(pre.code, pre.msg);
  // 改态：清 counters（frontier.schema 四键合规零值）+ plan_status=running + stop_reason=null；写前 CAS 复查 + 必填自检
  const applyFrontier = (rec, resumed, expectedSha) => {
    let cur = null;
    try { cur = loadFrontier(fp); } catch (e) { if (e instanceof Fatal) return { ok: false, code: e.code === 4 ? 4 : 2, msg: e.message }; throw e; }
    // CAS 复查：写 frontier 前核对当前文本 sha === 记录快照 sha；不匹配即拒、不覆盖正本
    if (typeof expectedSha === 'string') {
      let curText = '';
      try { curText = readFileSync(fp, 'utf8'); } catch { curText = ''; }
      if (sha256(curText) !== expectedSha) return { ok: false, code: EXIT.REFUSE, msg: 'reopen 拒：并发冲突（frontier 已被并发改写，快照 sha 不符）——正本不覆盖、不换号' };
    }
    cur.plan_status = 'running';
    cur.stop_reason = null;
    cur.counters = { stale: 0, regress: 0, undecidable: 0, rounds: 0 };
    const missing = EXIT_FRONTIER_REQUIRED.filter((k) => cur[k] === undefined);
    const baselineOk = isObj(cur.baseline) && typeof cur.baseline.id === 'string' && isObj(cur.baseline.states);
    const countersOk = isObj(cur.counters) && ['stale', 'regress', 'undecidable', 'rounds'].every((k) => Number.isInteger(cur.counters[k]) && cur.counters[k] >= 0);
    if (missing.length > 0 || !baselineOk || !countersOk || !Array.isArray(cur.points) || !Array.isArray(cur.dominated)) {
      return { ok: false, code: EXIT.REFUSE, msg: `reopen 拒（fail-closed）：frontier.json 不合 frontier.schema.json 必填（缺 ${missing.join(',') || '无'}；baseline ${baselineOk ? 'ok' : '坏'}；counters ${countersOk ? 'ok' : '坏'}；points/dominated 须数组）——不改态` };
    }
    reopenCrashPoint('before-frontier-write');
    try { writeAtomic(fp, JSON.stringify(cur, null, 2) + '\n'); }
    catch (e) { return { ok: false, code: EXIT.REFUSE, msg: `reopen 拒：frontier.json 写入失败（${e.code ?? e.message}）——reopen 记录已在，可重跑 reopen 滚动补完` }; }
    reopenCrashPoint('after-frontier-write');
    return { ok: true, cur };
  };
  const success = (rec, file, resumed, cur) => {
    const data = {
      reopen_op: 'reopen', state_dir: stateDir, reopened: true, resumed,
      n: rec.n, reopen_file: file, who: rec.who, reason: rec.reason, at: rec.at,
      prev_status: rec.prev_status, prev_stop_reason: rec.prev_stop_reason, prev_counters: rec.prev_counters,
      plan_status: cur.plan_status, stop_reason: cur.stop_reason, counters: cur.counters,
      ledger: ledgerUsed, ledger_sha256: ledgerSha,
    };
    const human = `reopen OK：${basename(file)}${resumed ? '（滚动补完：上次 kill -9 残留的预写记录）' : ''} ${rec.prev_status}/${rec.prev_stop_reason ?? '-'} → running，counters 已清 ${JSON.stringify(rec.prev_counters)} → 全 0；who=${rec.who}`;
    emitEnvelope(envelope(true, EXIT.OK, data, []), { json, human });
    return EXIT.OK;
  };
  // ① 预写日志滚动前进：末件 reopen 记录已落、而 frontier 仍是它的前态（kill -9 落在两写之间）→ 补完改态，不另起新号。
  //    owner_pid 仍活 = 正写者还在两写之间（并发对手 in-flight）→ 不得抢做，rc=4 拒。
  //    并发补完以 wx 瞬态占位件做一次性独占仲裁：恰 1 个调用方拿到补完权，其余 rc=4；写 frontier 前二次 CAS 核对快照 sha。
  if (records.length > 0 && records[records.length - 1].rec.prev_frontier_sha256 === fSha) {
    const last = records[records.length - 1];
    const ownerPid = last.rec.owner_pid;
    if (Number.isInteger(ownerPid) && ownerPid !== process.pid) {
      let ownerAlive = false;
      try { process.kill(ownerPid, 0); ownerAlive = true; } catch (e) { ownerAlive = e.code === 'EPERM'; }
      if (ownerAlive) return emitErr(EXIT.REFUSE, `reopen 拒：并发进行中（${last.name} 的写者 pid=${ownerPid} 仍活，frontier 尚未改态）——不抢写、不另起新号`, { reopen_file: last.path });
    }
    const slot = acquireResumeSlot(stateDir, last.n);
    if (!slot.ok) {
      return emitErr(EXIT.REFUSE, `reopen 拒：并发进行中（${last.name} 的滚动补完成已被 pid=${slot.ownerPid ?? '?'} 占用）——不抢写、不另起新号`, { reopen_file: last.path });
    }
    let applied;
    try {
      applied = applyFrontier(last.rec, true, last.rec.prev_frontier_sha256);
    } finally {
      try { unlinkSync(slot.path); } catch { /* 占位已清 */ }
    }
    if (!applied.ok) return emitErr(applied.code, applied.msg, { reopen_file: last.path, resumed: true });
    return success(last.rec, last.path, true, applied.cur);
  }
  // ② 正常路径闸：仅停机态（stopped / blocked）可显式重开；running（未停机/未跑满）/ exhausted 拒 rc=4
  const ps = frontier.plan_status;
  if (ps !== undefined && !LEGAL_PLAN_STATUS.has(ps)) {
    return emitErr(EXIT.REFUSE, `reopen 拒：plan_status 非法（${JSON.stringify(ps)}；合法 running/stopped/blocked/exhausted）——不放行`, { plan_status: ps });
  }
  const effPs = ps === undefined ? 'running' : ps;
  if (effPs !== 'stopped' && effPs !== 'blocked') {
    return emitErr(EXIT.REFUSE, `reopen 拒：plan_status=${effPs}（stop_reason=${frontier.stop_reason ?? '-'}）非停机态——未停机/未跑满不可重开（仅 stopped/blocked 可显式重开；exhausted 请换全新 --state-dir 目录另建计划）`, { plan_status: effPs, stop_reason: frontier.stop_reason ?? null });
  }
  // ③ 编号 = 现有 reopen-*.json 最大 n + 1；正本 wx 独占（EEXIST → rc=4 拒，不覆盖、不重试换号）
  const nextN = rfs.length === 0 ? 1 : rfs[rfs.length - 1].n + 1;
  const primary = join(stateDir, `reopen-${nextN}.json`);
  const prevCounters = isObj(frontier.counters) ? { ...frontier.counters } : { stale: 0, regress: 0, undecidable: 0, rounds: 0 };
  const rec = {
    schema: 'reopen/v1', n: nextN, who: by, reason, at: new Date().toISOString(),
    owner_pid: process.pid, prev_status: effPs, prev_stop_reason: frontier.stop_reason ?? null,
    prev_counters: prevCounters, prev_frontier_sha256: fSha,
    ledger: ledgerUsed, ledger_sha256: ledgerSha,
  };
  try { exclusiveWriteAtomic(primary, JSON.stringify(rec, null, 2) + '\n', reopenCrashPoint); }
  catch (e) {
    if (e.code === 'EEXIST') return emitErr(EXIT.REFUSE, `reopen 拒：reopen-${nextN}.json 已存在（并发占用，正本不覆盖、不换号）`, { reopen_file: primary });
    return emitErr(EXIT.REFUSE, `reopen 拒：写 reopen-${nextN}.json 失败（${e.code ?? e.message}）`, { reopen_file: primary });
  }
  // 并发自检（无锁 CAS 复查，不新造 flock）：正本落盘后复核——① frontier 仍是签发时同一份（sha 未变）；
  // ② 不存在更小号且 prev_frontier_sha256 同为本次前态快照的 reopen 件（同一停机前态只许一份正本）。
  // 任一不成立 = 并发对手已抢占：撤掉本次刚建的正本（自己刚 link 的，唯一所有权）并 rc=4 拒，只留 1 份留痕、不被覆盖。
  let race = null;
  let curText = '';
  try { curText = readFileSync(fp, 'utf8'); } catch { curText = ''; }
  if (sha256(curText) !== fSha) race = 'frontier 已被并发改写';
  else {
    for (const rf of reopenFiles(stateDir)) {
      if (rf.n < nextN) {
        const rj = safeReadJsonFile(rf.path);
        if (rj.ok && isObj(rj.value) && rj.value.prev_frontier_sha256 === fSha) { race = `更小号 ${rf.name} 已占同一前态快照`; break; }
      }
    }
  }
  if (race) {
    try { unlinkSync(primary); } catch { /* 尽力撤自己的正本 */ }
    return emitErr(EXIT.REFUSE, `reopen 拒：并发冲突（${race}）——正本不覆盖、不换号`, { reopen_file: primary });
  }
  const applied = applyFrontier(rec, false, fSha);
  if (!applied.ok) {
    // 防御性回滚：仅撤本次调用自己刚 link 的正本（唯一所有权）；既有正本 / 并发对手正本一律不删不覆盖
    try { unlinkSync(primary); } catch { /* 尽力撤本次自建正本 */ }
    return emitErr(applied.code, applied.msg, { reopen_file: primary, prev_status: rec.prev_status });
  }
  return success(rec, primary, false, applied.cur);
}

// ---------- report（RP 三指标聚合，只读不写 state-dir） ----------
export function report(opts) {
  const json = Boolean(opts.json);
  const stateDir = opts.stateDir;
  const repoRoot = opts.repo ?? REPO_ROOT;
  const explicitLedger = opts.ledger !== null && opts.ledger !== undefined;
  const ledgerPath = explicitLedger ? opts.ledger : join(stateDir, 'ledger.json');
  const fail = (code, msg, data = {}) => {
    emitEnvelope(envelope(false, code, { report_op: 'report', state_dir: stateDir, ledger: explicitLedger ? ledgerPath : null, ...data }, [msg]), { json, human: msg });
    return code;
  };
  // 台账（可选）：显式 --ledger 缺件 → rc=2；缺省路径无件 → 无台账（完成度 not-measured）；坏件/不合 schema → rc=2
  let ledger = null;
  let ledgerEmpty = false;
  const ledgerPresent = existsSync(ledgerPath);
  if (ledgerPresent) {
    let raw = null;
    try { raw = parseLedger(ledgerPath); } catch (e) { if (e instanceof Fatal) return fail(e.code === 4 ? 4 : 2, e.message); throw e; }
    if (isObj(raw) && Array.isArray(raw.entries) && raw.entries.length === 0) ledgerEmpty = true; // 空台账：条目总数 0 → 完成度 not-measured
    else {
      try { ledger = validateLedger(raw); } catch (e) { if (e instanceof Fatal) return fail(e.code === 4 ? 4 : 2, e.message); throw e; }
    }
  } else if (explicitLedger) {
    return fail(EXIT.USAGE, `report 缺台账：${ledgerPath}`);
  }
  // plan 仅供取现跑树（last_good_sha 优先、缺省回落 plan.base_sha）；缺/坏 plan 不炸，读数记 not-measured
  let plan = null;
  if (existsSync(opts.plan)) { try { plan = loadPlan(opts.plan); } catch { plan = null; } }

  // ---- ① 完成度 = 现跑通过条数 / 台账条目总数 ----
  const completionUnit = '完成度 = 台账 check 现跑通过条数 / 台账条目总数';
  let completion;
  if (!ledgerPresent) completion = notMeasuredMetric(completionUnit, '无台账（缺 <state-dir>/ledger.json）');
  else if (ledgerEmpty) completion = notMeasuredMetric(completionUnit, '空台账（entries 条目总数 0，分母 0）');
  else {
    const m = measureCompletion({ repoRoot, stateDir, ledger, plan });
    if (m.status === 'measured') {
      const state = m.numerator === m.denominator ? '真实通过' : m.numerator > 0 ? '部分通过' : 'FAIL';
      completion = measuredMetric(completionUnit, m.numerator, m.denominator, { state, tree: m.tree, passed: m.passed, not_met: m.not_met });
    } else completion = notMeasuredMetric(completionUnit, m.reason);
  }

  // ---- ② 偏离度 = rejects/ 带 out_of_scope 字段留痕件数（按文件名去重）/ 已发点数（receipts+rejects 按 id；跨类同 id 判伪不计入分母）----
  const deviationUnit = '偏离度 = rejects 带 out_of_scope 字段留痕件数 / 已发点数（receipts+rejects 件数；跨 receipts/rejects 同 id 判伪不计入分母）';
  const receipts = listJsonFiles(join(stateDir, 'receipts'));
  const dev = deviationAggregate(stateDir);
  const devDen = dev.issued_points;
  let deviation;
  if (devDen === 0) {
    const physN = receipts.length + (dev.reject_files ?? 0);
    deviation = notMeasuredMetric(deviationUnit, physN === 0
      ? '无已发点（receipts 与 rejects 均无实物件，分母 0）'
      : `receipts/rejects 实物共 ${physN} 件（receipts ${receipts.length}、rejects ${dev.reject_files ?? 0}），`
        + '经同 id 判伪剔除后分母 0');
  }
  else deviation = measuredMetric(deviationUnit, dev.out_of_scope_files, devDen, { scope_note: '只量路径越界，不量语义偏离', reject_breakdown: dev.reject_breakdown, dup_forged_ids: dev.dup_forged_ids });

  // ---- ③ 介入度 = 留痕事件数（blocked 段 + reopen 件）/ 轮数 counters.rounds ----
  const interventionUnit = '介入度 = 留痕事件数（blocked 段按段键去重 + reopen-*.json 件）/ counters.rounds';
  const frontierRead = existsSync(join(stateDir, 'frontier.json')) ? safeReadJsonFile(join(stateDir, 'frontier.json')) : { ok: false };
  const frontier = frontierRead.ok && isObj(frontierRead.value) ? frontierRead.value : null;
  const rounds = Number.isInteger(frontier?.counters?.rounds) ? frontier.counters.rounds : null;
  const reopenCount = reopenFiles(stateDir).length;
  const blockedEvents = countBlockedSegments(stateDir, frontier);
  let intervention;
  if (!frontier || rounds === null || rounds <= 0) {
    intervention = notMeasuredMetric(interventionUnit, 'counters.rounds 缺失或为 0（无 frontier.json 或轮数 0，分母 0）');
  } else {
    const events = blockedEvents + reopenCount; // escalations（T10）未落地 → 组件记 not-measured，不计 0
    intervention = measuredMetric(interventionUnit, events, rounds, {
      lower_bound: true,
      components: { blocked_events: blockedEvents, reopen_count: reopenCount, escalations: 'not-measured' },
      note: '下界：只计留痕事件（chat 里随口指挥量不到）；escalations/<n>.json（T10）未落地按 not-measured 不冒充 0；blocked 段键 = stop_reason + 当时已有 reopen-*.json 件数',
    });
  }

  // ---- 附列：时长（Σ receipts cost.wall_seconds.value，下界）----
  let wallSum = 0;
  let wallN = 0;
  for (const n of receipts) {
    const r = safeReadJsonFile(join(stateDir, 'receipts', n));
    const v = r.ok ? r.value?.cost?.wall_seconds?.value : undefined;
    if (typeof v === 'number' && Number.isFinite(v)) { wallSum += v; wallN += 1; }
  }
  const duration = wallN > 0
    ? { status: 'measured', wall_seconds_sum: wallSum, receipts_with_wall: wallN, note: '下界：Σ receipts cost.wall_seconds.value' }
    : { status: 'not-measured', wall_seconds_sum: null, note: 'receipts 内无可量 cost.wall_seconds.value（不写 0）' };

  // findings 列（只读侧车聚合；不计三指标分子/分母，不进 dims/measureAll/尺子维）。空集 count=0、ids=[]、items=[]。
  const findings = scanFindings(stateDir);
  const findingsView = { count: findings.length, ids: findings.map((x) => x.id), items: findings.map(({ point, issue, source, at }) => ({ point, issue, source, at })) };

  const data = {
    report_op: 'report',
    schema: 'rp-report/v1',
    at: new Date().toISOString(),
    state_dir: stateDir,
    ledger: ledgerPresent ? ledgerPath : null,
    tree: completion.tree ?? null,
    metrics: { completion, deviation, intervention },
    raw: {
      rounds,
      ledger_entries: ledgerPresent && !ledgerEmpty && ledger ? ledger.entries.length : null,
      receipts: receipts.length,
      rejects: dev.reject_files,
      issued_points: dev.issued_points,
      out_of_scope_files: dev.out_of_scope_files,
      reject_breakdown: dev.reject_breakdown,
      dup_forged_ids: dev.dup_forged_ids,
      blocked_events: blockedEvents,
      reopen_count: reopenCount,
      escalations: 'not-measured',
      duration,
      findings: findingsView,
    },
  };
  const fmtMetric = (label, m, extra = '') => `${label}：${m.status === 'measured' ? `${m.fraction}（value=${m.value}）` : `not-measured（${m.reason}）`}${extra}`;
  const human = [
    `RP 报表（三指标 · state-dir：${stateDir}）`,
    fmtMetric('完成度', completion, completion.status === 'measured' && completion.state ? ` · ${completion.state}` : ''),
    fmtMetric('偏离度', deviation, ' · 只量路径越界'),
    fmtMetric('介入度', intervention, intervention.status === 'measured' ? ' · 下界（escalations: not-measured）' : ''),
    `时长（附列）：${duration.status === 'measured' ? `${duration.wall_seconds_sum}s（下界）` : 'not-measured'}`,
    `findings: ${findingsView.count}（${findingsView.ids.length ? findingsView.ids.join('、') : '无'}）`,
  ].join('\n');
  emitEnvelope(envelope(true, EXIT.OK, data, []), { json, human });
  return EXIT.OK;
}

// ---------- loop ----------
/** 停机入口闸：stopped / blocked 是 plan 级停机（stale / wall / regress / undecidable），
 *  入口处一律不放行——先 replan 换点或改 plan 再启。空转路径的单点信号守卫（runOnce 空转闸）只管「单点空转
 *  不得洗掉停机」，不拦「停机后照跑」：实测 stopped 态调 loop，runner 产出新状态即 cherry-pick 回流主树、签回执、
 *  chain 换顶、rounds +1，而 status 仍报 stopped——再 replan 看 done.length>0 又把 stale 归 0 翻回 running，绕停机。
 *  loop 入口与 runOnce（frontier 回流路径）同一刀；exhausted 不拦（照旧跑首点后 break）。
 *  plan_status 非法值：字段落 "foo" / true / [] / 显式 null 等非四合法值时，原按字面比较不是 stopped/blocked
 *  → 放行，loop 空转闸再把非法值重写成 exhausted→running，抹掉篡改痕迹。现加一档：存在且不 ∈ {running, stopped,
 *  blocked, exhausted} → die(2) 并原样透出 JSON 值供诊断；字段缺失（undefined）视同 running 放行（兼容旧档案）。
 *  三入口（loop / runOnce / replan）同待遇；status 只读不拦、原样透出非法值。
 *  返回「plan 已停机（…）」文案或 null（后缀动作由各调用方按语境补）/ gate text when stopped/blocked, else null */
const LEGAL_PLAN_STATUS = new Set(['running', 'stopped', 'blocked', 'exhausted']);
function stopGate(stateDir) {
  const fp = join(stateDir, 'frontier.json');
  if (!existsSync(fp)) return null;
  const f = loadFrontier(fp);
  // 非法值档在 stopped/blocked 之前：非法值不得先落「放行」再被空转闸洗掉
  if (f.plan_status !== undefined && !LEGAL_PLAN_STATUS.has(f.plan_status)) {
    die(2, `plan_status 非法：${JSON.stringify(f.plan_status)}（合法 running/stopped/blocked/exhausted）——frontier.json 被篡改或损坏，手改回合法值再启`);
  }
  if (f.plan_status === 'stopped' || f.plan_status === 'blocked') {
    return `plan 已停机（plan_status=${f.plan_status}, stop_reason=${f.stop_reason ?? '-'}）`;
  }
  return null;
}

export async function loopRun(opts) {
  const plan = loadPlan(opts.plan);
  const stateDir = opts.stateDir;
  // 停机入口闸：stopped / blocked 态不进 loop——不跑点、不回流、不签回执、不留痕，rc=0 + stderr 一行
  {
    const gate = stopGate(stateDir);
    if (gate) { console.error(`loop 未执行：${gate}——要重开请用 reopen --state-dir ${stateDir} --by <谁> --reason <原因>（勿手改 frontier.json）`); return 0; }
  }
  // 宪法闸已下沉到 runOnce（写回执之前比 hash——定序要求拒收时不出回执）；loop 层不再重复比对
  // wall 预算（handbook/02-loop.md §12 运行时契约）：跨轮累加各回执 cost.wall_seconds.value，超 max_wall_seconds 即停并写 stop_reason: wall
  // 预算是跨轮累加，不在 runOnce 内判——那是单轮超时，不是预算
  let wallSec = 0;
  // 单点失败不整批停：原实现 rc≠0 即 return，一个坏点让后面的点全不跑、回执 0 张 → replan「有结论」闸永拒。
  // 现改为记 failed 继续；批末 stderr 一行汇总，整体仍返回 0（够不够由 replan 的「有结论点数」闸判）。
  // 例外：宪法闸类致命（rc=2 且文案含「宪法」）仍立即 return——plan/frontier 在轮中被改是整轮作废，不该继续往下跑
  const failed = [];
  for (const pt of plan.points.slice(0, opts.budget ?? plan.policy.max_points)) {
    let r;
    try { r = await runOnce({ ...opts, point: pt.id }); }
    catch (e) {
      if (!(e instanceof Fatal)) throw e;
      console.error(e.message);
      // 致命不继续：① 宪法闸（文案含「宪法」）——plan/frontier 轮中被改，整轮作废；
      // ② 单点 reflow/越界等失败副本已清且已落 rejects，记 failed 续跑、批末返回 0（02-loop-runtime.md:22）
      const msg = String(e.message);
      if (e.code === 2 && msg.includes('宪法')) return e.code;
      // ③ 尺子坏（E-ruler rc=3）：下一个点用的是同一把尺子，继续跑只会把同一句人话重打一遍——
      //    立刻按 rc=3 收口，别把「尺子坏了」稀释成「N 点失败」
      if (e.code === 3 && msg.startsWith('E-ruler')) return e.code;
      failed.push(pt.id);
      continue;
    }
    if (r !== 0) { failed.push(pt.id); continue; }
    // 停机闸：只有预算/异常收口（stopped=stale/wall、blocked=regress/undecidable）才 break。
    // 单点空转（exhausted + stop_reason=noop）只说明「这个点无事可改」，不代表整批无事——下一点可能有真改动；
    // 若在此 break，后续点全不跑、回执 0 张，replan 的「本批跑满」闸永拒，两个出口同时关死成死锁。
    // 故 noop 时把档案翻回 running、清 stop_reason，继续下一个点；全部点都空转时循环自然结束
    //（replan 会看到全 noop 的 rejects/ 留痕）。其他非 running 态（rounds 耗尽等）仍按原样 break。
    {
      const fp0 = join(stateDir, 'frontier.json');
      if (existsSync(fp0)) {
        const f0 = readJson(fp0);
        if (f0.plan_status === 'stopped' || f0.plan_status === 'blocked') break;
        if (f0.plan_status === 'exhausted' && f0.stop_reason === 'noop') {
          f0.plan_status = 'running';
          f0.stop_reason = null;
          writeAtomic(fp0, JSON.stringify(f0, null, 2) + '\n');
        } else if (f0.plan_status !== 'running') break;
      }
    }
    const rp = join(stateDir, 'receipts', `${pt.id}.json`);
    if (existsSync(rp)) {
      const rec = readJson(rp);
      wallSec += rec.cost?.wall_seconds?.value ?? 0;
      if (wallSec >= plan.policy.max_wall_seconds) {
        const fPath = join(stateDir, 'frontier.json');
        if (existsSync(fPath)) {
          const f = readJson(fPath);
          f.plan_status = 'stopped';
          f.stop_reason = 'wall';
          writeAtomic(fPath, JSON.stringify(f, null, 2) + '\n');
          console.error(`wall 预算用尽：累加 ${wallSec}s ≥ max_wall_seconds ${plan.policy.max_wall_seconds}s，不进下一轮（stop_reason=wall）`);
        }
        break;
      }
    }
  }
  // 批末汇总：失败点各自原因已在上方 stderr 点名；此处一行汇总后仍返回 0——
  // 「这一批够不够结论」交给 replan 的有结论闸判，loop 层不替它拒
  if (failed.length > 0) console.error(`本批 ${failed.length} 点失败：${failed.join('、')}（各自原因见上）`);
  return 0;
}

// ---------- replan ----------
/** replan：一批跑满后，读前沿 → 写新 plan.json（只换 points）+ 留痕（handbook/02-loop.md §12 运行时契约）
 *  拒条件：rounds < min(points.length, max_points) 即「一批未跑满」——两轮之间写 plan.json 绕过宪法闸。
 *  新 plan = 原 plan 浅拷贝，epoch / base_sha / dims / ruler / runner / policy 六项逐字节不动；
 *  旧 points 全量归档进留痕 archived_points，不占新 plan 的 12 名额。base_sha 沿用原值，三查范围随批数累加不缩。
 *  新 points 由前沿缺口维（frontierGapHint）机器生成，不引 LLM。 */
export function replan(opts) {
  const plan = loadPlan(opts.plan);
  // max_points 入口闸：缺失/非整数时 Math.min(n, undefined) = NaN，拒条件 done.length < NaN 恒 false → 整道闸空转
  if (!Number.isInteger(plan.policy?.max_points)) die(2, 'replan 拒：policy.max_points 缺失或非整数');
  // 空 points 入口闸：points:[] 时 need = min(0, max_points) = 0，下方「跑满」条件 done.length < 0 恒 false → 满批闸空转，
  // replan 对一批都没跑的 plan 照样换 plan 归档。放在 need 计算之前，空批一律拒
  if (!Array.isArray(plan.points) || plan.points.length === 0) die(2, 'replan 拒：plan.points 为空——无可归档批次');
  const stateDir = opts.stateDir;
  const fPath = join(stateDir, 'frontier.json');
  if (!existsSync(fPath)) die(2, `replan 拒：缺前沿档案 ${fPath}（先跑一批）`);
  const f = loadFrontier(fPath); // 根值类型闸与 status / verify 同口径——[] / null 不得到 stopGate 才炸
  // 停机入口闸：stopped / blocked 态不 replan——不写 replan-n.json、不换 plan、stale 不动。
  // 不拦则停机态 replan 把本批（若有回执）算「有产出」把 stale 归 0、plan_status 翻回 running，停机形同虚设；
  // 要重开须清 counters 并把 plan_status 改回 running（两步同做，§12「重开是显式动作」；显式动作留痕），不经 replan 静默洗掉。rc=2
  {
    const gate = stopGate(stateDir);
    if (gate) die(2, `replan 拒：${gate}——要重开请用 reopen --state-dir ${stateDir} --by <谁> --reason <原因>（勿手改 frontier.json）`);
  }
  const rounds = f.counters?.rounds ?? 0;
  // 批号与 counters.rounds 解耦：全空转批 rounds 不前进，若仍拿 rounds 当批号，
  // 留痕恒为 replan-0.json ⇒ 二次 replan 撞 wx 独占闸。批号 = 已有 replan-*.json 实物数，单调递增；
  // ⑬ 递归链只要求批号严格递增（allR.filter(x<curR).at(-1)），不要求连续，链不断。
  const batchNo = existsSync(stateDir) ? readdirSync(stateDir).filter((n) => /^replan-\d+\.json$/.test(n)).length : 0;
  const need = Math.min(plan.points.length, plan.policy.max_points);
  // 读回执先于拒条件：inputs 逐张带 receipt_hash / point / verdict；receipts_read 与 inputs 的 hash 集合相等（可复算）
  const rDir = join(stateDir, 'receipts');
  const receiptFiles = existsSync(rDir) ? readdirSync(rDir).filter((n) => n.endsWith('.json')).sort() : [];
  const inputs = receiptFiles.map((n) => {
    const r = readJson(join(rDir, n));
    // 研究记忆：delta<0 的维 = 该点被证伪的方向；dominated_by = 被谁支配、差多少。两键 optional（旧留痕无此两键仍过 schema）
    return { receipt_hash: receiptHash(r), point: r.point, verdict: r.verdict, delta: r.delta ?? null, dominated_by: r.dominated_by ?? null };
  });
  // delta 键集闸（与 verify I-2 同口径：先键集后数值）：replan 不调 verify、不核 chain，直读 receipts/*.json 实物——
  // falsifiedDimsOf 遍历 Object.entries(x.delta) 无键集闸，实物回执偷加 plan 外维（delta.terms）即写进 frontier.falsified_dims
  // 成伪研究记忆（S2 实锤：改写 P2.json → replan rc=0 且 falsified_dims=["terms"] 持久化）。每张 receipt 的 delta 键须 ⊆ plan.dims id 集。
  {
    const dimIds = (Array.isArray(plan.dims) ? plan.dims : []).map((d) => d.id);
    for (const [i, x] of inputs.entries()) {
      // 数组型 delta 不是「不适用」而是「拒」：改前 Array.isArray → continue 把它跳过，而 falsifiedDimsOf 只查 typeof !== 'object'
      //（数组过）→ Object.entries 得索引键 "0" → 写进 frontier.falsified_dims = ["0"] 成伪研究记忆（S3 亲核 replan rc=0）。
      // null / 非对象维持 continue（旧留痕可无 delta，既有行为不变）
      if (Array.isArray(x.delta)) die(2, `replan：receipt receipts/${receiptFiles[i]} delta 须为对象（键=维 id），现为数组`);
      if (!x.delta || typeof x.delta !== 'object') continue;
      const outside = Object.keys(x.delta).find((k) => !dimIds.includes(k));
      if (outside !== undefined) die(2, `replan：receipt receipts/${receiptFiles[i]} delta 含 plan 外维 ${outside}（plan.dims=${dimIds.join(',')}）——回执 delta 键须 ⊆ plan.dims，plan 外维即伪填`);
    }
  }
  // 拒条件按本批回执数，不按 counters.rounds——rounds 跨批累加，第二批起永远 ≥ need，用它判等于不设防。
  // 本批 = plan.points 的 id 集合；本批回执 = inputs 中 point 落在该集合的几张
  const batch = plan.points.map((p) => p.id);
  const done = inputs.filter((x) => batch.includes(x.point));
  // 不签回执的路径一律落 rejects/<id>.json，「本批有结论」= 回执 ∪ 拒签留痕——
  // 只数回执时空转 / runner 失败 / 同状态拒签 ⇒ 0 张 ⇒ 本闸永拒，而 loop 又 rc≠0 即停，plan 永不更新、
  // 同批点永重跑（真搜索 loop 第 3 批起死锁）。统一口径：凡带 point 且 point ∈ 本批的 rejects 条目都算有结论
  // （noop / runner_failed / out_of_scope / degenerate / already_issued / dup_of 六形态同待遇）；它们是 rc=2 拒签，
  // 结论 = 「这个点这条路走不通」，replan 换点即可。⑬ 留痕闸核的是 receipts_read 与 inputs，rejects 不进 inputs，不受影响
  const jDir = join(stateDir, 'rejects');
  const concludedObjs = existsSync(jDir)
    ? readdirSync(jDir).filter((n) => n.endsWith('.json')).map((n) => readJson(join(jDir, n)))
      .filter((j) => j?.point && batch.includes(j.point))
    : [];
  const concludedRejects = concludedObjs.map((j) => j.point);
  const concluded = new Set([...done.map((x) => x.point), ...concludedRejects]);
  if (concluded.size < need) die(2, `replan 拒：本批回执 ${done.length}/${need}（含拒签 ${concludedRejects.length}；points=${batch.join(',')}；两轮之间写 plan.json 绕过宪法闸）`);
  // 零回执兜底：真搜索 loop 第二轮实测，搜索收敛后 replan 14 次 rc=0 放行而批 3–15 逐字节相同
  //（零回执、rounds 卡 3、stale 恒 0——runOnce 只在签 dominated 回执时递增 stale）。全仓无一计数器能在「零回执」时增长 ⇒ 永停不了。
  // 语义同构——都是「连续 N 次无进步」——故并入 stale：此处同样条件下 stale += 1，阈值仍是 stop_after_stale，不加 policy 字段。
  // 闸后才计：本批未跑满即 die，不算一批。
  // 三种留痕语义不同：noop = 无事可做、dup_of = 搜到已有点，这两种是「搜索无产出」= 收敛信号；
  // runner_failed = 跑崩、out_of_scope / degenerate = 违约——是基础设施或执行者故障，不是收敛，报 stopped 等于把故障说成收敛。
  // 故 stale 只数 noop + dup_of：
  //   本批有回执             → stale 不动（runOnce 已按判决归 0 或 +1，此处不重复计）
  //   本批零回执且有收敛型留痕 → stale +1
  //   本批零回执但留痕全是故障型 → 不动（既非进步也非收敛，交给 replan 换点后下一批再判）
  // 分型可信度：上面的分型只读留痕字段，不核真伪——删 rejects/r1-1.json（runner_failed）、
  // 塞同 point 的 {noop:true} 再 replan，stale 照 +1 直达 stopped/stale（实测旧计数器 2→3、plan_status stopped）。
  // 留痕自本版起落 candidate + tree（见 candTreeOf），此处现算 `git rev-parse <candidate>^{tree}` 比对：
  // 不等 / candidate 解析不到 / 无 tree 字段（含旧留痕、tree:null）→ 不可信，不进 streakObjs 与 lastBatch——
  // 无对象库锚的收敛信号不算。concluded 集合**不动**：放行闸口径是「跑过且有结论」，不问分型
  const repoRootR = opts.repo ?? REPO_ROOT;
  const trustedObjs = concludedObjs.filter((j) => j.tree && j.candidate && treeOfCommit(repoRootR, j.candidate) === j.tree);
  // 留痕分型互斥：一张留痕同时含收敛型字段（noop / dup_of）与故障型字段（runner_failed / out_of_scope /
  // degenerate / already_issued）时按故障型计——真实 run 一点只写一张、形态单一，并存只可能是手工构造或 runner 半路崩
  // （先落 runner_failed 再被补 noop）。按字面 `noop === true` 过滤会把并存留痕计进 stale，「全故障型不动」在并存时失效。
  // 七形态互斥优先于收敛型：含任一故障型字段（truthy）即视为故障型，不进 streakObjs、不进 lastBatch；纯 noop / 纯 dup_of 照常
  const FAULT_KEYS = ['runner_failed', 'out_of_scope', 'degenerate', 'already_issued', 'merge_conflict'];
  const isFault = (j) => FAULT_KEYS.some((k) => j[k]);
  const convergentObjs = trustedObjs.filter((j) => !isFault(j) && (j.noop === true || j.dup_of));
  const streakObjs = done.length === 0 ? convergentObjs : [];
  const lastBatch = { noop: convergentObjs.filter((j) => j.noop === true).length, dup_of: convergentObjs.filter((j) => j.dup_of).length };
  // 并入 stale：零回执且有可信收敛型留痕才 +1；有回执的批不动（runOnce 已计）。stale 兼计「被支配轮」与「零回执收敛批」，同阈 stop_after_stale
  if (done.length === 0 && streakObjs.length > 0) f.counters = { ...f.counters, stale: (f.counters?.stale ?? 0) + 1 };
  // 上批留痕分型（status 的 rejected_last_batch 据此出）：replan 换 plan 后「本批是哪三点」只剩这里记得住
  f.rejected_last_batch = lastBatch;
  // 研究记忆：证伪维集落 frontier.json 一份，run 侧 RATCHET_GAP_DIM / status / next.md 三处与 replan 同源读此处，不各算各的
  f.falsified_dims = [...falsifiedDimsOf(done, plan.dims)];
  // 写回 frontier.json 并据 deriveStop 刷 plan_status / stop_reason——loop 下次进来见 stopped 即 break，外部驱动据 status 停机。
  // wall 是唯一不经 deriveStop 的停因（loop 层累加各回执耗时另判），不得被此处覆盖回 running
  if (!['wall', 'exit', 'ledger_changed', 'hang'].includes(f.stop_reason)) {
    const stop = deriveStop(f.counters, plan.policy);
    f.plan_status = stop.plan_status;
    f.stop_reason = stop.stop_reason;
  }
  // 写回 frontier.json 挪到正本 wx 之后：原在 wx 之前写，两 replan 并发同批号时后者 wx 拒 rc=2，
  // 但 streak +1 已落 frontier——「正本拒则后两者一个字节不写」对 frontier 不成立。现与 replan.json / plan.json 同批落盘
  const frontierText = JSON.stringify(f, null, 2) + '\n';
  const receiptsRead = inputs.map((x) => x.receipt_hash);
  // 新 points：按前沿缺口维生成一批，数量 = min(max_points, 12)——plan.schema points.maxItems:12 是硬顶，超了新 plan 自己就不合 schema。
  // id 用 r<rounds>-<n> 序号，跳过 archived（旧 points）已有的 id：人写首批 id 若恰为 r<n>-* 形态，
  // 不跳过会撞「同点重复签发即拒」+ verify checkDup 误红。i 上限 999 防池耗尽（taken 含全部 r<rounds>-* 时）
  const hint = frontierGapHint(f.baseline?.states, f.points ?? [], plan.dims, inputs);
  // change 文案带基线短 sha：runner 经 RATCHET_CHANGE 读到此句，知道「从哪棵树起步、该补哪一维」——
  // 基线与 run 侧 spawn 注入的 RATCHET_BASE_SHA 同源（baselineSha：last_good_sha 优先，缺省回落 base_sha）
  const baseShort = baselineSha(opts.repo ?? REPO_ROOT, stateDir, plan.base_sha).slice(0, 7);
  const N = Math.min(plan.policy.max_points, 12);
  const taken = new Set(plan.points.map((p) => p.id));
  const newPoints = [];
  for (let i = 1; newPoints.length < N; i += 1) {
    if (i > 999) die(2, `replan 拒：id 池耗尽——r${batchNo}-1…999 全被 archived 占用，换批号或清旧 points`);
    const id = `r${batchNo}-${i}`;
    if (taken.has(id)) continue;
    newPoints.push({ id, change: `按前沿缺口补 ${hint.dim}（基线 ${baseShort}）` });
  }
  // 留痕先于覆盖写出：写新 plan 失败时留痕仍在，可据 archived_points 复原
  const planHashBefore = sha256(readFileSync(opts.plan, 'utf8'));
  const newPlan = { ...plan, points: newPoints };
  const newPlanText = JSON.stringify(newPlan, null, 2) + '\n';
  const trace = {
    inputs, new_points: newPoints, receipts_read: receiptsRead,
    // findings 进 replan 输入（只读侧车聚合；不进 plan.dims / measureAll，不增尺子维）。
    // 本批拒签点（全部 rejects/ 的 point，只记 id）：它们没有回执、不进 inputs，verify ⑬ 核与 rejects/ 实物一致；
    // 留痕让人能核「本批结论 = inputs ∪ rejected_points」（兼容旧字段名 noop_points，只含 noop:true）
    rejected_points: concludedRejects,
    findings: scanFindings(stateDir).map(({ point, issue, source }) => ({ point, issue, source })),
    archived_points: plan.points,
    plan_hash_before: planHashBefore, plan_hash_after: sha256(newPlanText),
    at: new Date().toISOString(),
  };
  // 留痕先于覆盖写出：写新 plan 失败时留痕仍在，可据 archived_points 复原。
  // replan-<rounds>.json 是正本按批留痕——wx 独占创建，已存在即拒（批号被并发占用）；
  // replan.json 是最新一份的副本，兼容 verify --replan 与 NEG-12 的既有路径。
  // 定序：正本 → 副本 → frontier.json → plan.json；正本拒则后三者一个字节不写
  const traceText = JSON.stringify(trace, null, 2) + '\n';
  const primary = join(stateDir, `replan-${batchNo}.json`);
  try {
    writeFileSync(primary, traceText, { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') die(2, `replan 拒：replan-${batchNo}.json 已存在（批号被并发占用），正本不覆盖`);
    throw e;
  }
  writeAtomic(join(stateDir, 'replan.json'), traceText);
  writeAtomic(fPath, frontierText);
  writeAtomic(opts.plan, newPlanText);
  const out = { rounds, need, next_dim_hint: hint.dim, next_dim_hint_source: hint.source, archived: plan.points.length, new_points: newPoints.length, plan: opts.plan, trace: primary };
  console.log(opts.json ? JSON.stringify(out) : Object.entries(out).map(([k, v]) => `${k}: ${v}`).join('\n'));
  return 0;
}
/** NEG-10：claim 与 delta 方向冲突检测——claim 里的升降叙述须与 delta 符号一致（必拦第 10 条）。
 *  dims 给了即按方向归一（down 维取 -value）后比符号：terms 是 down 维，「terms 涨」是恶化而非改善——
 *  修前裸比 value<0 把「全面改善」claim 在 terms 恶化时误放行、在三维真改善时误杀。dims 缺省退化为原行为 */
export function claimConflicts(claim, delta, dims = undefined) {
  if (!claim) return [];
  const errs = [];
  const dirOf = new Map((dims ?? []).map((d) => [d.id, d.dir]));
  // 归一成「越大越好」后的差值：down 维取负
  const norm = (d, v) => { const n = typeof v === 'number' ? v : 0; return dirOf.get(d) === 'down' ? -n : n; };
  // 全称改善断言：claim 称「全面/三维/所有(维)改善/涨/提升」而任一维归一后 <0（恶化）即冲突
  const IMPROVE = /(全面|所有|全部|三维|各维|每一维|all\b)/.test(claim) && /(改善|涨|提升|变好|提高|better|improve)/.test(claim);
  if (IMPROVE) {
    for (const [d, dv] of Object.entries(delta ?? {})) {
      if (norm(d, dv?.value) < 0) errs.push(`claim 称全面改善，${d} 实为 ${dv?.value}`);
    }
    return errs;
  }
  // 定维叙述：claim 点名某维升/降，与 delta 符号比对（按方向归一后比：down 维「降」= 改善 = 归一后 >0）
  const dimKeys = Object.keys(delta ?? {});
  const upHit = claim.match(/([\u4e00-\u9fa5A-Za-z]+)\s*(?:涨|升|提高?|改善|增加|\+)/g) ?? [];
  const downHit = claim.match(/([\u4e00-\u9fa5A-Za-z]+)\s*(?:降|减|压缩|下降|-)/g) ?? [];
  const dimHit = (word) => dimKeys.find((d) => word.includes(d)) ?? (dimKeys.find((d) => word.toLowerCase().includes(d.toLowerCase())));
  for (const m of upHit) {
    const d = dimHit(m);
    if (d && norm(d, delta[d]?.value) < 0) errs.push(`claim 称 ${d} 涨，delta 实为 ${delta[d].value}`);
  }
  for (const m of downHit) {
    const d = dimHit(m);
    if (d && norm(d, delta[d]?.value) > 0) errs.push(`claim 称 ${d} 降，delta 实为 +${delta[d].value}`);
  }
  return errs;
}

export function verify(opts) {
  const repoRoot = opts.repo ?? REPO_ROOT;
  // 尺子脏闸**不在这里**（旧版就在这、且无条件 → 阻断级回归）：verify 验历史回执是只读操作，读数全部锚在
  // git 对象库（measureTree 把候选树里的尺子检出到临时目录跑），用不到工作区那把尺子；本仓日常就是「尺子正在改」，
  // 把闸摆在读回执之前等于把 verify 停了。现按「是否真要用工作区尺子」分档，见下方 worktreeReads 处。
  // --frontier 必填：③ gap / ⑩ pool_size 真值 / ⑪ CI 复算 / ⑫ verdict 重算四闸都依赖前沿档案，
  // 缺即半个 verify（只跑 items/ruler/链/at 几道，看似 PASS 实则漏判）——退 2 不出结论
  if (!opts.frontier) die(2, 'verify 须 --frontier：③/⑩/⑪/⑫ 四闸依赖前沿档案，缺即半个 verify');
  // --receipt 必填：与 --frontier 同口径前置校验；缺参未拦截时 readJson(undefined) 会泄漏
  // 「文件不可读：undefined（ERR_INVALID_ARG_TYPE）」内部错误名（REV-2-05）
  if (!opts.receipt) die(2, 'verify 须 --receipt：回执文件路径必填，缺即无法核验回执');
  // --replan 须配 --chain：留痕闸（⑬）核 plan_hash_after 与 receipts_read 实物，回执本身须同时过 ⑤ 顶链核——
  // 没链 ⑤ 空跑，等于只验了留痕没验回执，半验
  if (opts.replan && !opts.chain) die(2, 'verify --replan 须配 --chain：回执须同时过顶链核，缺链即半验');
  const rawR = readJson(opts.receipt);
  const receiptShapeOk = isObj(rawR) && isObj(rawR.ruler) && typeof rawR.point === 'string';
  const r = isObj(rawR) ? { ...rawR } : {};
  r.point = typeof r.point === 'string' ? r.point : '';
  r.ruler = isObj(r.ruler) ? { ...r.ruler } : {};
  r.ruler.items = typeof r.ruler.items === 'string' ? r.ruler.items : (r.ruler.items == null ? '' : String(r.ruler.items));
  r.ruler.scorer = typeof r.ruler.scorer === 'string' ? r.ruler.scorer : (r.ruler.scorer == null ? '' : String(r.ruler.scorer));
  r.delta = isObj(r.delta) ? r.delta : {};
  r.ci = isObj(r.ci) ? r.ci : {};
  r.claim = typeof r.claim === 'string' || r.claim == null ? r.claim : String(r.claim);
  const plan = opts.plan ? loadPlan(opts.plan) : null;
  const errs = [];
  if (!receiptShapeOk) errs.push('回执形状不合：根须为非数组对象且含 ruler 对象与 point 字符串');
  // 阻断闸（先于一切测量）：① items 篡改 ② ruler 篡改 ⑭ 尺子 blob 三道哈希闸先求值进 blocking；
  // blocking 非空即**不跑** measureTree / measureAll（⑮/⑨/⑯/⑰）——verify 标称只读，原在哈希阻断前就跑尺子：
  // ruler.file 注入（`handbook/01-ruler.md; touch x #`）/ external cmd 被改时，回执已被判废却仍把尺子命令行执行了一遍（破防 RCE）
  const blocking = [];
  // ⑱ 未量记名（items / scorer）：量不出不判废，但 PASS 末行须带 `ruler_gate: not-measured`，不许静默绿
  const rulerGateMissing = [];
  // 尺子 hash 缺失：plan.ruler 无 items_sha256 / scorer_sha256（undefined）时，原守卫 `!== ''` 让 undefined 穿透到
  // 下方 `.slice` → TypeError rc=2「工具失败」——崩溃不是判定，读的人分不出「回执坏」与「plan 没填」。现按类型守：
  // 非字符串或空串即 push 一条 errs（verify 出判定 rc=1，不出崩溃 rc=2）；字符串非空照旧走篡改闸
  if (plan && (typeof plan.ruler?.items_sha256 !== 'string' || plan.ruler.items_sha256 === '')) errs.push('尺子 hash 缺失：plan.ruler.items_sha256 未填，verify 无法核尺子');
  if (plan && (typeof plan.ruler?.scorer_sha256 !== 'string' || plan.ruler.scorer_sha256 === '')) errs.push('尺子 hash 缺失：plan.ruler.scorer_sha256 未填，verify 无法核尺子');
  // 空 sha：plan 未冻结尺子 hash 时两道篡改闸空转——上方已出 errs（rc=1），errs 非空时不另打警告，免同一事出两声
  if (plan && !errs.length && (plan.ruler.items_sha256 === '' || plan.ruler.scorer_sha256 === '')) {
    console.error('警告：plan 未冻结尺子，items/ruler 闸空转（用 plan init 现算或手填两 hash）');
  }
  // 内置尺子 cmd 漂移告警（只留痕，不进 errs、不改 rc）：无 `external` 的 plan，ruler.cmd 应为内置骨架值
  // `node tools/check-assert.mjs --json`——内置模式读数不经 cmd（measureAll 直跑两把 check-*.mjs），cmd 不被 exec，
  // 故非注入面；但值与骨架不一致说明 plan 被手改过或来自别处，留一条痕供人核
  if (plan && !plan.ruler?.external && plan.ruler?.cmd !== BUILTIN_RULER_CMD) {
    console.error(`警告：内置尺子 plan.ruler.cmd 与骨架值不一致（现 ${JSON.stringify(plan.ruler.cmd)}，骨架 ${JSON.stringify(BUILTIN_RULER_CMD)}）——内置模式不 exec 此字段、读数不受影响，仅留痕；若有意改用外置尺子请走 plan init --ruler-cmd`);
  }
  // ① 篡改 items：ruler.items 与 plan.ruler.items_sha256 不符（hash 非字符串时由上方「尺子 hash 缺失」点名，此处不再穿透到 .slice）
  if (plan && r.ruler.items !== plan.ruler.items_sha256 && typeof plan.ruler.items_sha256 === 'string' && plan.ruler.items_sha256 !== '') blocking.push(`items 篡改：回执 ${r.ruler.items?.slice(0, 12)} ≠ plan ${plan.ruler.items_sha256.slice(0, 12)}`);
  // ② 篡改 ruler：ruler.scorer 与 plan.ruler.scorer_sha256 不符
  if (plan && r.ruler.scorer !== plan.ruler.scorer_sha256 && typeof plan.ruler.scorer_sha256 === 'string' && plan.ruler.scorer_sha256 !== '') blocking.push(`ruler 篡改：回执 ${r.ruler.scorer?.slice(0, 12)} ≠ plan ${plan.ruler.scorer_sha256.slice(0, 12)}`);
  // ⑭ external 尺子篡改闸（NEG-16）· 前置段：external 模式下 ruler.cmd 须仍过 externalRulerPath 白名单（首 token 为 tracked 相对路径），
  //    否则 verify 不会执行它；candidate / HEAD 内 blob 与 plan 冻结值比对同属阻断（锚 git 对象库，只读）。工作区 (b) 段在下方测量段（worktreeReads 时才核）
  //    tracked 复核：externalRulerPath 只拒绝对路径 / `..`，`touch x` 的首 token 也过——plan init 侧另有 ls-files 闸，verify 侧原无，
  //    把 plan.ruler.cmd 改成纯 touch 后 verify 跑 measureTree 即落地（修前实测 PWN）。现与 plan init 同口径：首 token 须在 HEAD 有 blob
  //    （取 HEAD 而非 index：verify 对历史回执只读、全锚对象库；HEAD 取不到即阻断，不跑尺子）
  if (plan && plan.ruler?.external) {
    const rp = externalRulerPath(plan.ruler.cmd);
    const unsafeCmd = assertRulerCmdSafe(plan.ruler.cmd);
    if (unsafeCmd !== null) blocking.push(`${unsafeCmd}——verify 不执行含注入面的尺子命令（整串白名单，与 loadPlan / plan init 同口径）`);
    if (rp === null) blocking.push(`external 尺子 cmd 不合白名单：${JSON.stringify(plan.ruler.cmd)} 首路径 token 须为仓内相对路径（绝对路径 / 含 .. / 无 token 即拒）——verify 不执行未过白名单的尺子命令`);
    else if (frozenRulerHash(repoRoot, 'HEAD', rp) === null) blocking.push(`external 尺子须 tracked：${rp} 在 HEAD 无 blob（${JSON.stringify(plan.ruler.cmd)} 首路径 token 不在仓内）——verify 不执行仓外尺子命令`);
    else if (r.candidate) {
      const frozen = plan.ruler.items_sha256;
      const h = frozenRulerHash(repoRoot, r.candidate, rp);
      if (h !== null && (h !== frozen || plan.ruler.scorer_sha256 !== frozen)) blocking.push(`尺子篡改：candidate 内 ${rp} blob ≠ plan 冻结值`);
      const headHash = frozenRulerHash(repoRoot, 'HEAD', rp);
      if (headHash !== null && headHash !== frozen) blocking.push(`尺子篡改：HEAD 内 ${rp} blob ≠ plan 冻结值（签后换尺未重冻——须 plan init 重冻 + 按新尺重签）`);
    }
  }
  // ⑤ NEG-01：nonce + prev 链——回执链须由 chain.txt 背书：hash 对得上顶链或历史链中任一位置
  //    （重放旧回执时 nonce/prev 原样，但链上已有更新的回执——顶链 hash ≠ 该回执 hash 即重放）
  if (opts.chain) {
    const chain = existsSync(opts.chain) ? readFileSync(opts.chain, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : [];
    const rh = receiptHash(r);
    if (!chain.includes(rh)) errs.push(`prev 链断裂/重放：receipt_hash 不在 ${opts.chain}（顶 ${chain[0]?.slice(0, 12) ?? '空'}）；nonce=${r.nonce}`);
  }
  // ⑥ NEG-02：at 区间——at 须落在 [spawn 下界, verify 当刻]；超前即伪造（滞后下界属运行时血缘清零段，verify 侧只拦超前）
  {
    const at = Date.parse(r.at ?? '');
    if (Number.isNaN(at)) errs.push(`at 非法：${r.at}`);
    else if (at > Date.now()) errs.push(`at 超前：${r.at} 晚于当前时刻，时间戳伪造即判废`);
  }
  // ⑦ NEG-03：change 非空闸（verify 侧）——空 change 的回执不该存在
  if (!r.change || String(r.change).trim() === '') errs.push('change 为空：非空闸应拒签，此回执不该存在');
  // ⑧ NEG-10：claim 与 states 冲突——claim 的升降叙述与 delta 符号矛盾即判废
  for (const c of claimConflicts(r.claim, r.delta, plan?.dims)) errs.push(`claim 与读数冲突：${c}`);
  // 阻断闸落账：blocking 非空即并入 errs，且下方 ⑮ measureTree / ⑨ measureAll / ⑯ / ⑰ **一律不跑**
  //    （measure* 会把 plan.ruler.cmd / plan.ruler.file 拼进命令行执行——回执已被判废还执行尺子就是破防 RCE）
  errs.push(...blocking);
  // ⑮ 候选树现算：measureAll 改在 receipt.candidate 检出的临时目录上跑，
  //    与 baselineStates 同法——调用方改工作区文件不影响读数；③⑫ 用此值，不再信回执 delta。
  //    git show 任一 target 失败 → null，此时 ③⑫ 回退旧逻辑并 errs.push（由 ⑯ 兜底红）。
  //    candidate 不存在 / 不可解析同样落 null：不存在的 commit 由别的闸拒，此处不重复点名
  let candStatesMeasured = null;
  if (plan && r.candidate && blocking.length === 0) candStatesMeasured = measureTree(plan, repoRoot, r.candidate);
  // 尺子脏闸（分档，见 assertRulersClean 注释）：只有**回退到工作区读数**时才判——⑨ 在候选树取不到
  // （回执无 candidate / 候选属于另一个克隆 / target 或尺子在该 commit 不可解析）时走 measureAll(plan, repoRoot)，
  // 那是本命令唯一读**工作区**尺子的地方；⑭(b) 也只在此时核工作区 blob。能靠候选 blob 比对时跳过闸，
  // verify 对历史回执保持只读（尺子正在改的仓不应被 verify 卡住）。blocking 非空时不是「取不到」而是「不许跑」：
  // worktreeReads 置 false，⑨ 回退与 ⑭(b) 一并不跑。
  const worktreeReads = Boolean(plan) && candStatesMeasured === null && blocking.length === 0;
  if (worktreeReads) {
    assertRulersClean([REPO_ROOT, repoRoot], 'verify', [externalRulerPath(plan?.ruler?.cmd)], opts.allowDirtyRulers);
  } else if (opts.allowDirtyRulers && plan) {
    console.error('提示：verify 读数全取自 git 对象库（候选树 / 候选 blob），未读工作区尺子——--allow-dirty-rulers 本次无需生效');
  }
  // ⑨ F4：measured_states 与尺子现算比对（数值真值；states 四态占位仍兼容旧回执）
  //    口径：优先用 ⑮ 候选树现算值 candStatesMeasured（receipt.candidate 检出，锚在对象库）——
  //    原在**当前工作区**算：任一后续回流改了工作区，历史回执 verify 即红「现算不符」（P1 签发 → P2 回流 → 验 P1 必红）。
  //    候选树可用时与 ⑯ 同口径，⑯ 已 push 差异行，⑨ 不重复；candStatesMeasured === null 时才回退旧逻辑（工作区现算）。
  //    blocking 非空时不回退：measureAll 会把 plan.ruler.cmd 拼进 sh -c（external）——回执已判废还跑尺子就是破防 RCE（修前实测 touch 落地）
  if (plan && r.measured_states && typeof r.measured_states === 'object' && candStatesMeasured === null && blocking.length === 0) {
    try {
      const now = measureAll(plan, repoRoot);
      const diffs = Object.entries(r.measured_states)
        .filter(([k, v]) => now[k] !== v)
        .map(([k, v]) => `${k} 回执 ${v} ≠ 现算 ${now[k]}`);
      if (diffs.length > 0) errs.push(`measured_states 与尺子现算不符：${diffs.join('、')}`);
    } catch (e) {
      errs.push(`measured_states 复算失败：尺子或目标文件不可用（${e.message.slice(0, 60)}）`);
    }
  }
  // ⑯ 候选树读数闸：⑮ 现算值与回执 measured_states 逐维比——不等即回执/工作区与 candidate 分叉；
  //    候选树取不到（candidate 不存在 / target 不在该 commit）时点名并回退 ③⑫ 旧逻辑（不再静默信 delta）。
  //    blocking 非空时本就没跑 ⑮，不是「取不到」——闸已拦在前，不重复点名
  if (plan && r.candidate && r.measured_states && typeof r.measured_states === 'object' && blocking.length === 0) {
    if (candStatesMeasured === null) {
      errs.push(`候选树取不到：${r.candidate} 内 plan.target 或尺子不可解析（③⑫ 回退回执 delta 推算，候选读数未经对象库核实）`);
    } else {
      const diffs = Object.keys(r.measured_states)
        .filter((k) => candStatesMeasured[k] !== r.measured_states[k])
        .map((k) => `${k} 回执 ${r.measured_states[k]} ≠ 候选树 ${candStatesMeasured[k]}`);
      if (diffs.length > 0) errs.push(`measured_states 与候选树现算不符：${diffs.join('、')}`);
    }
  }
  // ⑰ 父树隐藏支配者闸（NEG-17）：--frontier 档案可被伪写（删支配者），但 candidate 的父 commit 树
  //    是上一轮回流后的对象库真值、调用方写不了。若父树读数支配候选而回执 verdict=frontier 即拒。
  //    只在父 commit 的树是 pool 成员的树时判——判据用 receipts/ 实物而非 --frontier（后者可被伪写）：
  //    父树 == plan.base_sha 的树（首轮，读数即 P0）或 == receipts/ 下某张真回执 candidate 的树。
  //    比树不比 commit：reflow 的 cherry-pick 不保证 fast-forward，主树 HEAD 可能是新 sha 但树相同。
  //    父树无回执 ⇒ runner 在副本内多 commit，candidate^ 是中间态——跳过不判
  //    （多 commit 回流本就只 pick 末尾，不由此闸兜）。
  if (plan && r.candidate && candStatesMeasured !== null && opts.frontier && r.verdict === 'frontier') {
    const treeOf = (sha) => { try { return execFileSync('git', ['-C', repoRoot, 'rev-parse', `${sha}^{tree}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); } catch { return null; } };
    const parentTree = treeOf(`${r.candidate}^`);
    const knownTrees = new Set([treeOf(plan.base_sha)]);
    const rDir = join(opts.stateDir, 'receipts');
    if (existsSync(rDir)) for (const n of readdirSync(rDir)) { if (!n.endsWith('.json')) continue; try { const t = treeOf(readJson(join(rDir, n)).candidate); if (t) knownTrees.add(t); } catch { /* 坏回执跳过 */ } }
    const parentIsKnown = parentTree !== null && knownTrees.has(parentTree);
    const parentStates = parentIsKnown ? measureTree(plan, repoRoot, `${r.candidate}^`) : null;
    if (parentStates !== null) {
      const doms = judge({ id: r.point, states: candStatesMeasured }, [{ id: 'parent', states: parentStates }], plan.dims);
      if (doms.length > 0) errs.push(`verdict 篡改：候选树被父 commit ${r.candidate}^ 的树读数支配（${plan.dims.map((d) => `${d.id}=${candStatesMeasured[d.id] ?? 0}`).join(' ')}），回执 verdict=frontier 不成立`);
    }
  }
  // ③ gap 重算（receipt.schema 口径：dominated_by.gap 按方向归一，不等即废）
  //    pool 含 P0 基线点：与 run 侧 judge 档案同式（archive = [P0, ...前沿点]）；gap 公式不动
  //    进入条件按 verdict（dominated 即核），不按 dominated_by 非空——dominated_by 为 null / [] 时原先整段跳过（空转），
  //    现由「dominated 须非空」一条直接拒
  if (plan && r.verdict === 'dominated' && (!Array.isArray(r.dominated_by) || r.dominated_by.length === 0)) errs.push('verdict=dominated 但 dominated_by 为空（dominated 回执须列支配者与 gap；null / [] = 删键伪填）');
  if (plan && r.verdict === 'dominated' && Array.isArray(r.dominated_by) && r.dominated_by.length > 0 && opts.frontier && blocking.length === 0) {
    const f = loadFrontier(opts.frontier);
    const pool = [{ id: f.baseline?.id ?? 'P0', states: f.baseline?.states }, ...(f.points ?? []).map((p) => ({ id: p.id, states: p.states })), ...(f.dominated ?? []).map((p) => ({ id: p.id, states: null }))].filter((p) => p.states);
    const byId = new Map(pool.map((p) => [p.id, p.states]));
    // 优先用 ⑮ 候选树现算（对象库真值）；取不到才回退 delta 推算（⑯ 已点名）
    const candStates = candStatesMeasured ?? Object.fromEntries(plan.dims.map((d) => [d.id, (Object.entries(r.delta).find(([k]) => k === d.id)?.[1]?.value ?? 0) + (f.baseline?.states?.[d.id] ?? 0)]));
    const recomputed = judge({ id: r.point, states: candStates }, pool, plan.dims);
    // box 合成支配者与 run 侧同式并入（boxDominatorsOf）：出框点的 dominated_by 首条是 box:<dim>，不并入即误报不符
    recomputed.unshift(...boxDominatorsOf(plan, candStates));
    const got = r.dominated_by.map((x) => x.id).sort().join(',');
    const want = recomputed.map((x) => x.id).sort().join(',');
    if (got !== want) errs.push(`gap/支配者不符：回执 ${got} ≠ 重算 ${want}`);
    // gap 数值逐维全等（不只比 id 集）：回执同 id 条目的 gap 须与重算键集相同、每维 ===。修前只比 id，
    // 篡改 gap.assert 1→999999（「差一百万」的假研究记忆，下批据此选维）rc=0 PASS
    const wantById = new Map(recomputed.map((x) => [x.id, x.gap]));
    for (const x of r.dominated_by) {
      const w = wantById.get(x.id);
      if (w === undefined) continue; // id 集不符已由上一条点名
      const gk = Object.keys(x.gap ?? {}).sort().join(','), wk = Object.keys(w ?? {}).sort().join(',');
      const badDim = gk !== wk ? true : Object.keys(w).some((k) => !(typeof x.gap?.[k] === 'number' && x.gap[k] === w[k]));
      if (badDim) errs.push(`gap 数值不符：${x.id} 回执 ${JSON.stringify(x.gap)} ≠ 重算 ${JSON.stringify(w)}（dominated_by.gap 须逐维全等）`);
    }
  }
  // delta 键集闸（I-2）：delta 的键须 ⊆ plan.dims ids——先键集后数值，且不受 candStatesMeasured 条件限制
  //    （键集与候选树是否可量无关）。修前数值闸只遍历 plan 内维，回执多出 plan 外键无人遍历：单维 assert plan + delta.terms={value:-5}
  //    照 rc=0 PASS，replan 读 delta 定「退在哪维」→ falsified_dims=["terms"] 伪研究记忆注入下批执行者
  if (plan && r.delta && typeof r.delta === 'object') {
    const dimIds = plan.dims.map((d) => d.id);
    for (const k of Object.keys(r.delta)) {
      if (!dimIds.includes(k)) errs.push(`delta 含 plan 外维：${k}（plan.dims=${dimIds.join('/')}）——回执 delta 键须 ⊆ plan.dims，plan 外维即伪填`);
    }
  }
  // delta 数值闸：回执 delta[d].value 须等于 候选树现算 − 基线（--frontier 给了 baseline 且 ⑮ 量到时）。
  //    修前 delta 只在 ③⑫ 回退路径（候选树取不到）才被当输入，候选树可用时 delta 写什么都无人核：
  //    assert.value 1→-999999 照 rc=0 PASS，而 research 记忆（replan 的 falsified_dims）正是读 delta 定「退在哪维」
  if (plan && r.delta && candStatesMeasured !== null && opts.frontier) {
    const fb = loadFrontier(opts.frontier)?.baseline?.states;
    if (fb) for (const d of plan.dims) {
      if (typeof fb[d.id] !== 'number') continue;
      const want = candStatesMeasured[d.id] - fb[d.id];
      if (r.delta[d.id]?.value !== want) errs.push(`delta 数值不符：${d.id} 回执 ${JSON.stringify(r.delta[d.id]?.value)} ≠ 候选树 ${candStatesMeasured[d.id]} − 基线 ${fb[d.id]} = ${want}`);
    }
  }
  // ④ verdict 与 delta 全零互斥（非空闸）
  if (Object.values(r.delta ?? {}).every((v) => v?.value === 0)) errs.push('delta 全零：非空闸应拒签');
  // ⑫ verdict 重算闸：复用 judge() 与 delta 推候选 states，按 支配 > frontier 推应然判决，≠ 回执即拒
  //    archive 构成与 ③ 同式（P0 基线点 + 前沿 points，排除候选自己）；只改 verdict 不改 ci95 的篡改由本闸拦
  if (plan && opts.frontier && r.delta && blocking.length === 0) {
    const f = loadFrontier(opts.frontier);
    const pool = [{ id: f.baseline?.id ?? 'P0', states: f.baseline?.states }, ...(f.points ?? []).map((p) => ({ id: p.id, states: p.states }))].filter((p) => p.id !== r.point && p.states);
    // 优先用 ⑮ 候选树现算；取不到才回退 delta 推算（⑯ 已点名）
    const candStates = candStatesMeasured ?? Object.fromEntries(plan.dims.map((d) => [d.id, (r.delta[d.id]?.value ?? 0) + (f.baseline?.states?.[d.id] ?? 0)]));
    const doms = judge({ id: r.point, states: candStates }, pool, plan.dims);
    // box 合成支配者与 run 侧同式并入（boxDominatorsOf）：出框即 dominated，回执写 frontier 即篡改
    doms.unshift(...boxDominatorsOf(plan, candStates));
    const want = doms.length > 0 ? 'dominated' : 'frontier';
    if (r.verdict !== want) errs.push(`verdict 篡改：回执 ${r.verdict} ≠ 重算 ${want}`);
  }
  // ⑬ replan 留痕闸（--replan 可选，缺则跳过），核六项：
  //    ① plan_hash_after == 当前 plan.json 的 sha256（replan 后 plan 被改即拒）
  //    ② receipts_read 每张在 receipts/ 实物存在且 receiptHash(实物) == 留痕记的 hash；inputs 每张的 point/verdict 与实物一致
  //       不对 chain.txt 逐项核：chain.txt 单行覆盖写（= 顶链 hash，兼作下一张的 prev），只认最新一张，
  //       留痕多张时除最新外必红；回执 hash 的唯一背书源是 receipts/ 实物，chain 只背书顶链（⑤ 已核）
  //    ③ receipts_read 集 == inputs 的 receipt_hash 集（排序后逐项比）——两处各自记一遍，分叉即留痕自相矛盾
  //    ④ new_points == 当前 plan.points（deep equal，键序无关）——留痕说「选了这批点」须与 plan 实物一致
  //    ⑤ archived_points 非空且每项有 id/change（只核结构不核内容——plan_hash_before 单向 hash 解不回旧 points）
  //    ⑥ archived_points 链式真值：有前序留痕则核 prev.new_points == archived_points 且 prev.plan_hash_after == plan_hash_before；
  //       首批无前序则核 inputs 每张 point ∈ archived_points[].id
  if (opts.replan) {
    const t = readJson(opts.replan);
    const planNow = opts.plan ? sha256(readFileSync(opts.plan, 'utf8')) : null;
    // deep equal 规范化（键序无关）：② 补核与 ④ 共用，故提到 ⑬ 块首
    const canon = (v) => {
      if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
      if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
      return JSON.stringify(v);
    };
    if (planNow !== null && t.plan_hash_after !== planNow) errs.push(`plan_hash_after 不符：留痕 ${String(t.plan_hash_after).slice(0, 12)} ≠ 当前 plan ${planNow.slice(0, 12)}（replan 后 plan.json 被改）`);
    const rDir = join(dirname(opts.replan), 'receipts');
    const diskFiles = existsSync(rDir) ? readdirSync(rDir).filter((n) => n.endsWith('.json')) : [];
    const diskByHash = new Map(diskFiles.map((n) => { const r = readJson(join(rDir, n)); return [receiptHash(r), r]; }));
    for (const h of t.receipts_read ?? []) if (!diskByHash.has(h)) errs.push(`receipts_read 无实物：${String(h).slice(0, 12)}（留痕声称读过、receipts/ 下无此回执）`);
    // ② 补：inputs 每张的 point / verdict 须与实物回执一致——hash 相等只证「同一张纸」，记错了结论照样骗
    for (const x of t.inputs ?? []) {
      const real = diskByHash.get(x.receipt_hash);
      if (real && (real.point !== x.point || real.verdict !== x.verdict)) errs.push(`inputs 与实物不符：${String(x.receipt_hash).slice(0, 12)} 留痕 ${x.point}/${x.verdict} ≠ 实物 ${real.point}/${real.verdict}`);
      // 研究记忆补核：delta / dominated_by 须与实物逐字相等（键序无关，同 ④ canon 口径）。
      // schema 层两键 optional（旧留痕兼容）；verify 层对 dominated 条目要求两键必在——删键即绕过补核，与伪填等价
      if (real && x.verdict === 'dominated' && (x.delta === undefined || x.dominated_by === undefined)) errs.push(`inputs dominated 条目缺研究记忆键：${String(x.receipt_hash).slice(0, 12)} ${x.point} 须带 delta 与 dominated_by（删键 = 伪填）`);
      if (real && x.delta !== undefined && canon(x.delta) !== canon(real.delta)) errs.push(`inputs delta 与实物不符：${String(x.receipt_hash).slice(0, 12)} 留痕 ${JSON.stringify(x.delta)} ≠ 实物 ${JSON.stringify(real.delta)}`);
      if (real && x.dominated_by !== undefined && canon(x.dominated_by) !== canon(real.dominated_by)) errs.push(`inputs dominated_by 与实物不符：${String(x.receipt_hash).slice(0, 12)}`);
    }
    // ③ 集 == 集：排序后逐项比
    const readSet = [...(t.receipts_read ?? [])].sort();
    const inputSet = [...(t.inputs ?? [])].map((x) => x.receipt_hash).sort();
    if (JSON.stringify(readSet) !== JSON.stringify(inputSet)) errs.push(`receipts_read 与 inputs 不符：receipts_read ${readSet.length} 张 ≠ inputs ${inputSet.length} 张（或 hash 集合分叉）`);
    // ④ deep equal：键序无关，canon 已在 ⑬ 块首定义
    if (planNow !== null) {
      const planPts = JSON.parse(readFileSync(opts.plan, 'utf8')).points;
      if (canon(t.new_points) !== canon(planPts)) errs.push('new_points 与新 plan 不符：留痕记的点 ≠ plan.json 现有 points');
    }
    // ⑤ 结构核：非空、每项有 id 与 change
    const arch = t.archived_points;
    if (!Array.isArray(arch) || arch.length === 0) errs.push('archived_points 缺失或为空：旧 points 须全量归档');
    else for (const [i, p] of arch.entries()) {
      if (!p || typeof p.id !== 'string' || !p.id || typeof p.change !== 'string') errs.push(`archived_points[${i}] 结构缺 id/change`);
    }
    // ⑥ archived_points 链式真值：⑤ 只核结构，换成任意有 id/change 的数组照样过——须接上前序留痕
    //    本批号从 --replan 文件名取（replan-<r>.json）；前序 = replan-<r-1>.json（批号须连续，取「最大 r」会让伪造的高批号顶替真前序）
    //    逐层递归到首批，任一层断即拒——只核一层时攻击者可伪造中间批号把链条接上
    //    每层核：(主) prev.new_points == 本批 archived_points 且 prev.plan_hash_after == 本批 plan_hash_before
    //            (i)  prev.inputs 非空且每张锚到 receipts/ 实物（前序留痕不是可信源，state-dir 内唯一带 receiptHash 内部锚的件是 receipts/）
    //            (ii) 本批「有结论」点（inputs 中 point ∈ archived_points 的回执 ∪ rejects/ 中 point ∈ archived_points 的拒签留痕）
    //                 与 prev.new_points 的 id 集合须相等——砍回执或多塞都拒；口径与 replan 放行闸同式
    //    首批（replan-<r>.json 的 r 是最小正本批号）：本批 inputs 每张 point 须 ∈ archived_points[].id（首批 points 由人写，回执点即归档点）
    if (Array.isArray(arch) && arch.length > 0) {
      const dir = dirname(opts.replan);
      const m = basename(opts.replan).match(/^replan-(\d+)\.json$/);
      const myR = m ? Number(m[1]) : null;
      // --replan 指副本 replan.json 时无批号：按 plan_hash_after 找同内容的本批正本取批号
      const rNow = myR ?? readdirSync(dir)
        .map((n) => ({ n, r: n.match(/^replan-(\d+)\.json$/) }))
        .filter((x) => x.r && readJson(join(dir, x.n)).plan_hash_after === t.plan_hash_after)
        .map((x) => Number(x.r[1]))[0] ?? null;
      if (rNow === null) {
        errs.push('replan 留痕批号不可定位：文件名非 replan-<r>.json 且无同内容正本');
      } else {
        const allR = readdirSync(dir)
          .map((n) => n.match(/^replan-(\d+)\.json$/))
          .filter(Boolean)
          .map((x) => Number(x[1]))
          .sort((a, b) => a - b);
        const minR = allR[0];
        // rejects/ 实物读取（首批核 ⑬(ii-首) 与前序零回执核 ⑬(i-b) 共用；循环内 (ii) 的 rejDir/rejOnDisk 原式不动）：
        // 返回 [{file, point}]，坏 JSON 落 point:null；不按批过滤——调用方按自己的 id 集筛。
        // 保留同 point 多张：真实 run 一点只写 rejects/<id>.json 一张（文件名 = point id），多出即伪造
        const diskRejects = () => {
          const d = join(dir, 'rejects');
          return existsSync(d)
            ? readdirSync(d).filter((n) => n.endsWith('.json')).map((n) => { try { return { file: n, point: readJson(join(d, n)).point }; } catch { return { file: n, point: null }; } })
            : [];
        };
        // 留痕 rejected_points / noop_points 与实物逐项一致 + 同 point 多张留痕即伪造（首批与零回执前序同式）
        const checkRejectClaim = (obj, name, rejAll) => {
          const onDisk = rejAll.map((x) => x.point);
          const dupFiles = rejAll.filter((x) => onDisk.filter((p) => p === x.point).length > 1).map((x) => x.file);
          if (dupFiles.length > 0) errs.push(`rejects/ 同 point 多张留痕：${dupFiles.join('、')}（真实 run 一点只写 rejects/<id>.json 一张，多出即伪造）`);
          const claimed = obj.rejected_points ?? obj.noop_points;
          if (Array.isArray(claimed)) {
            const claimedSorted = [...claimed].sort();
            const diskSorted = [...new Set(onDisk)].sort();
            if (JSON.stringify(claimedSorted) !== JSON.stringify(diskSorted)) errs.push(`rejected_points 与 rejects/ 实物不符：${name} 留痕 [${claimedSorted.join('、')}] ≠ 实物 [${diskSorted.join('、')}]`);
          }
          return onDisk;
        };
        // 前序 = 批号严格小于本批的正本中最大者（批号 = 签发时 counters.rounds，按 max_points 跳，不是自然数连续）
        // 逐层递归到首批；每走一层记下用到的批号，最后核「全部正本都被链到」——伪造中间批号顶替真前序时，
        // 被顶替的真前序会落单（无人以它为前序、它也非首批/本批），孤批即拒
        const used = new Set([rNow]);
        // 前后批同 id 核：真实 replan 的 archived = 上一批点、new = 机器生成 r<rounds>-*，永不重合；
        // 同批留痕两边 id 重合 = 伪造（刁版：让 archived == new_points 把链条两头接上）
        const checkDup = (obj, name) => {
          const dup = (obj.archived_points ?? []).filter((p) => (obj.new_points ?? []).some((q) => q.id === p.id)).map((p) => p.id);
          if (dup.length > 0) errs.push(`留痕前后批同 id：${name} archived_points 与 new_points 重合 ${dup.join('、')}（真实 replan 前后批点不重合，同批同 id 即伪造）`);
        };
        checkDup(t, basename(opts.replan));
        let cur = t; let curR = rNow; let layer = basename(opts.replan);
        while (curR > minR) {
          const prevR = allR.filter((x) => x < curR).at(-1);
          // 静态不可达：curR > minR ⇒ allR 含 minR < curR ⇒ filter 非空；走到这里说明 allR/minR 计算被破坏，抛而非静默
          if (prevR === undefined) throw new Error(`前序批号缺失：${layer}（curR=${curR} > minR=${minR} 时 allR 必含更小批号，此分支不可达）`);
          const prevFile = `replan-${prevR}.json`;
          const prev = readJson(join(dir, prevFile));
          used.add(prevR);
          checkDup(prev, prevFile);
          const curArch = cur.archived_points ?? [];
          if (canon(prev.new_points) !== canon(curArch) || prev.plan_hash_after !== cur.plan_hash_before) errs.push(`archived_points 与前置链不符：前序 ${prevFile} 的 new_points/plan_hash_after 接不上 ${layer} 的 archived_points/plan_hash_before`);
          // (i) 前序锚实物
          const prevInputs = prev.inputs ?? [];
          const hit = prevInputs.filter((x) => diskByHash.has(x.receipt_hash)).length;
          if (hit !== prevInputs.length) errs.push(`前序留痕 inputs 无实物：${prevFile}（inputs ${prevInputs.length} 张，实物命中 ${hit} 张）`);
          // (i-b) 零回执前序批：改前 `prevInputs.length === 0 || hit !== length` 无条件判死——
          //       全 runner_failed 批（inputs 0 张、结论全在 rejects/）是 replan 合法放行的批，第二批起 `verify --replan replan-1.json` 必红。
          //       零回执时改核其 rejects 实物：rejected_points 每个 id 在 rejects/ 有实物且 point 匹配，核得过即放行；
          //       inputs 与 rejects 全无实物才红「前序留痕无实物」。rejected_points 与实物不一致仍红（与本批 (ii) 同式，checkRejectClaim）。
          //       inputs 非空时上方闸照旧（部分命中仍红）；混合批（有回执又有留痕）不进本核
          if (prevInputs.length === 0) {
            const prevArchIds = new Set((prev.archived_points ?? []).map((p) => p.id));
            const prevRejAll = diskRejects().filter((x) => x.point && prevArchIds.has(x.point));
            const prevOnDisk = checkRejectClaim(prev, prevFile, prevRejAll);
            const prevClaimed = Array.isArray(prev.rejected_points) ? prev.rejected_points : (prev.noop_points ?? []);
            const noDisk = prevClaimed.filter((id) => !prevOnDisk.includes(id));
            if (prevClaimed.length === 0 || noDisk.length > 0) errs.push(`前序留痕无实物：${prevFile}（inputs 0 张；rejected_points ${prevClaimed.length} 个，rejects/ 实物命中 ${prevClaimed.length - noDisk.length} 个${noDisk.length > 0 ? `，缺 ${noDisk.join('、')}` : ''}）`);
          }
          // (ii) 本批「有结论」点归位：与 replan 的放行口径同式（replan「本批回执 n/N（含拒签 m）」）——
          //       结论 = 回执 ∪ rejects/ 拒签留痕。只认回执时，全拒签批（2 noop + 1 dup_of）在 replan 眼里「有结论」放行、
          //       在 ⑬ 眼里却「本批缺 r0-1、r0-2、r0-3」——同一份留痕两套口径，真搜索 loop 收敛后每批必红。
          //       拒签点以 rejects/ 实物为准（与 (i) 前序锚实物同理：留痕是声称、实物是背书），不信留痕字段——
          //       信字段则伪写 rejected_points 即可把砍掉的回执补成「有结论」。留痕 rejected_points 存在时须与实物一致。
          //       留痕对象里 point ∉ 本批 archived_points 的 rejects（别批的点）不进 batchGot，否则触发下方「多出」红。
          const archIds = new Set(curArch.map((p) => p.id));
          const rejDir = join(dir, 'rejects');
          const rejOnDisk = existsSync(rejDir)
            ? readdirSync(rejDir).filter((n) => n.endsWith('.json')).map((n) => { try { return readJson(join(rejDir, n)).point; } catch { return null; } }).filter((p) => p && archIds.has(p))
            : [];
          // 留痕字段与实物一致性（字段缺省兼容旧留痕；旧字段名 noop_points，只含 noop:true，亦兼容）。
          // 留痕数组**不**先按本批过滤：真实 replan 写入时已只含本批点，多出别批 id 即伪造；实物侧按本批过滤（旧批 rejects 合法残留）
          const rejClaimed = cur.rejected_points ?? cur.noop_points;
          if (Array.isArray(rejClaimed)) {
            const claimedSorted = [...rejClaimed].sort();
            const diskSorted = [...rejOnDisk].sort();
            if (JSON.stringify(claimedSorted) !== JSON.stringify(diskSorted)) errs.push(`rejected_points 与 rejects/ 实物不符：${layer} 留痕 [${claimedSorted.join('、')}] ≠ 实物 [${diskSorted.join('、')}]`);
          }
          const batchGot = new Set([...(cur.inputs ?? []).filter((x) => archIds.has(x.point)).map((x) => x.point), ...rejOnDisk]);
          const prevWant = new Set((prev.new_points ?? []).map((p) => p.id));
          const missing = [...prevWant].filter((id) => !batchGot.has(id));
          const extra = [...batchGot].filter((id) => !prevWant.has(id));
          if (missing.length > 0) errs.push(`本批回执点不在前序 new_points：${layer} 本批缺 ${missing.join('、')}（回执 ∪ rejects 均无结论）`);
          if (extra.length > 0) errs.push(`本批回执点多出前序未选点：${layer} 多 ${extra.join('、')}`);
          cur = prev; curR = prevR; layer = prevFile;
        }
        // 孤批核：本批及之前的所有正本批号，除本批与首批外，都须在链上被当作某层的前序用到。
        // 只看 ≤ rNow 的批号——本批之后的正本（更新的 replan）不在本批的链上，是合法的后继
        if (curR === minR) {
          const orphanBatches = allR.filter((x) => x <= rNow && !used.has(x));
          if (orphanBatches.length > 0) errs.push(`留痕链有孤批：replan-${orphanBatches.join('.json、replan-')}.json 不在 ${basename(opts.replan)} 到首批的链上（伪造批号顶替或被顶替的真前序落单）`);
          // 首批：inputs 每张 point ∈ archived_points[].id
          const firstArchIds = new Set((cur.archived_points ?? []).map((p) => p.id));
          const orphan = (cur.inputs ?? []).filter((x) => !firstArchIds.has(x.point));
          if (orphan.length > 0) errs.push(`首批 archived_points 不含本批回执点：${orphan.map((x) => x.point).join('、')}`);
          // (ii-首) 首批同核「有结论」点：改前首批只核 inputs ⊆ archived_points，rejects 实物漏核——
          //       三点批（p1 回执 / p2 noop / p3 runner_failed）replan 后删 rejects/p2.json，verify --replan replan-0.json 照样 PASS。
          //       「本批有结论 = 回执 ∪ rejects」在后继批 (ii) 已同式，首批只剩半边。本批点集 = cur.archived_points（首批无 prev.new_points，
          //       points 由人写、回执点即归档点）；结论点 = inputs 中 point ∈ archived 的回执 ∪ rejects/ 中 point ∈ archived 的留痕，
          //       与 archived_points 的 id 集合须相等，缺一即红。留痕 rejected_points 存在时须与实物逐项一致、同 point 多张即伪造（与后继批同式）
          const firstRejOnDisk = checkRejectClaim(cur, layer, diskRejects().filter((x) => x.point && firstArchIds.has(x.point)));
          const firstGot = new Set([...(cur.inputs ?? []).filter((x) => firstArchIds.has(x.point)).map((x) => x.point), ...firstRejOnDisk]);
          const missing0 = [...firstArchIds].filter((id) => !firstGot.has(id));
          if (missing0.length > 0) errs.push(`首批本批缺 ${missing0.join('、')}（回执 ∪ rejects 均无结论）：${layer} archived_points 须每点有结论`);
        }
        // 后继锚核（批号连续语义下新增攻击面）：批号 > rNow 的正本是合法后继，但其 plan_hash_before
        // 必须接得上某张批号更小的正本的 plan_hash_after——塞一份「未来批号」的伪造件（如 cp replan-0 replan-2）
        // 其 before 对不上任何前序 after，孤批核（只看 ≤ rNow）抓不到，此处补。
        // 不验后继的链完整性（那是它自己的事），只验「它至少接在链条上」。
        for (const x of allR.filter((v) => v > rNow)) {
          const succ = readJson(join(dir, `replan-${x}.json`));
          const anchored = allR.filter((v) => v < x).some((v) => { try { return readJson(join(dir, `replan-${v}.json`)).plan_hash_after === succ.plan_hash_before; } catch { return false; } });
          if (!anchored) errs.push(`后继留痕悬空：replan-${x}.json 的 plan_hash_before 接不上任何前序的 plan_hash_after（塞未来批号的伪造件）`);
        }
      }
    }
  }
  // ⑩ authority / ci.kind / pool_size 三方一致性闸：pool_size<2 ⇔ kind=none ⇔ authority=local
  //    任一处分叉即拒——「本机签发」与「区间背书」不可混淆，样本不足却声称有区间即伪造
  {
    const kind = r.ci?.kind;
    const auth = r.authority;
    const pool = r.ci?.pool_size;
    if (!Number.isInteger(pool) || pool < 0) errs.push(`ci.pool_size 非法：${JSON.stringify(pool)}（须为 ≥0 整数，两种 kind 均必填）`);
    if (kind === 'none' && auth !== 'local') errs.push(`authority 与 ci.kind 不符：kind=none 而 authority=${auth}（无区间即须 local）`);
    if (kind === 'bootstrap95' && auth !== 'ci') errs.push(`authority 与 ci.kind 不符：kind=bootstrap95 而 authority=${auth}（有区间即须 ci）`);
    if (kind === 'bootstrap95' && !r.ci?.seed) errs.push('ci.seed 缺失：kind=bootstrap95 时 seed 必填，verify 无法复算');
    if (Number.isInteger(pool) && pool < 2 && kind !== 'none') errs.push(`pool_size 与 kind 不符：pool_size=${pool}<2 而 kind=${kind}（样本不足出不了区间）`);
    if (Number.isInteger(pool) && pool >= 2 && kind === 'none') errs.push(`pool_size 与 kind 不符：pool_size=${pool}≥2 而 kind=none（样本充足却声称无区间）`);
    // frontier_hash 闸（真值闸之前）：签发时档案 ≠ 复算时档案即拒——历史回执不得用后来档案复算。
    // 字段缺失同样拒：schema 已 required，删字段绕闸即伪造
    {
      const fh = r.ci?.frontier_hash;
      if (fh === undefined) errs.push('ci.frontier_hash 缺失：两种 kind 均必填（首轮无档案须写 null）');
      else if (fh !== null) {
        const now = sha256(readFileSync(opts.frontier, 'utf8'));
        if (fh !== now) errs.push(`frontier 非签发时快照：回执 ${fh.slice(0, 12)} ≠ 当前 ${now.slice(0, 12)}（历史回执须用签发时档案复算）`);
      }
    }
    // pool_size 真值闸：不信任回执声明，按 frontier 非支配点数（排除候选点自己）复算——
    // 否则可把有区间回执整体降级为 none+local+null 绕过三方闸与 CI 复算
    {
      const f = opts.frontier ? loadFrontier(opts.frontier) : null;
      const truth = f ? (f.points ?? []).filter((p) => p.id !== r.point).length : null;
      if (truth !== null && Number.isInteger(pool) && pool !== truth) errs.push(`pool_size 篡改：回执 ${pool} ≠ 前沿实数 ${truth}`);
    }
    // ⑪ CI 复算闸：读回执 ci.seed，按 seed 重放 bootstrap，与 delta.<dim>.ci95 逐维比对——不等即篡改
    if (kind === 'bootstrap95' && plan) {
      const seed = ciSeedOf(r.point, r.candidate);
      if (r.ci.seed !== seed) errs.push(`ci.seed 不符：回执 ${r.ci.seed} ≠ 复算 ${seed}`);
      const f = opts.frontier ? loadFrontier(opts.frontier) : null;
      const base = f?.baseline?.states ?? null;
      if (base) {
        // 与签发侧同池：只取前沿非支配点，不含 P0；排除候选点自己（签发时它还没入档）
        const pool = [...(f.points ?? []).filter((p) => p.id !== r.point).map((p) => p.states)];
        for (const d of plan.dims) {
          const samples = pool.map((s) => (s[d.id] ?? 0) - (base[d.id] ?? 0));
          const want = bootstrapCI(samples, seed);
          const got = r.delta?.[d.id]?.ci95;
          // 两侧同为 null（池 <2）视为一致；其余须逐值相等
          const same = got === null && want === null ? true : Array.isArray(got) && Array.isArray(want) && got[0] === want[0] && got[1] === want[1];
          if (!same) errs.push(`ci95 篡改：${d.id} 回执 ${JSON.stringify(got)} ≠ 复算 ${JSON.stringify(want)}`);
        }
      }
    }
  }
  // ⑭ external 尺子篡改闸（NEG-16）· 后置段 (b)：当前仓根工作区 hash-object——⑨ measureAll 在此跑，尺子本体若已与冻结值分叉，读数不可信。
  //    (a) candidate 内 blob 与 (b') HEAD 内 blob 两处比对已前置到函数开头的 blocking 段（先阻断后测量）；本段只剩工作区那把尺子。
  //    只在 worktreeReads 时核（候选树可比时读数不经工作区，工作区那把尺子脏不脏与本次判定无关——
  //    旧版无条件核，等于「尺子正在改」时验历史回执也必红）。--allow-dirty-rulers 显式放行时降为告警。
  if (plan && plan.ruler?.external && r.candidate) {
    const rp = externalRulerPath(plan.ruler.cmd);
    if (rp !== null) {
      const frozen = plan.ruler.items_sha256;
      if (worktreeReads) {
        let wtHash = null;
        try { wtHash = sha256(execFileSync('git', ['-C', repoRoot, 'hash-object', '--', rp], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()); } catch { wtHash = null; }
        if (wtHash !== null && wtHash !== frozen) {
          const msg = `尺子篡改：工作区 ${rp} blob ≠ plan 冻结值（verify 现算所用尺子已非冻结件）`;
          if (opts.allowDirtyRulers) console.error(`警告（--allow-dirty-rulers 降级）：${msg}`);
          else errs.push(msg);
        }
      }
    }
  }
  // ⑱ 尺子现算闸（尺子文件已变）：①② 只比「回执 vs plan 冻结值」——plan 未随尺子重冻时两处自洽（回执照抄旧值），
  //    闸本身无法发现脱节；真正跑读数的是**候选树**里的那把尺子（⑮⑯ measureTree 把 candidate 的 check-*.mjs
  //    检出到临时目录跑）。故此处比**回执 candidate 内尺子的文件内容 sha256**（treeFileSha，口径同 plan init 的
  //    fileSha256，只是锚 git 对象库），不再比工作区现值：工作区随任一次回流 / 加注释即变，比它等于
  //    「P1 签发 → P2 回流 → 验 P1 必红」同型复发（正是 :1385 已修过的那条）。
  //    根取 **repoRoot（`--repo` 目标仓，与 base_sha 同源）**，与 plan init 冻结口径同一根：plan init 用同一个
  //    repoRoot 的 HEAD 冻尺子，⑱ 用同一个对象库取候选 blob，两边才比得上。此前硬用 REPO_ROOT（ratchet 自身）——
  //    `--repo` 指向另一副本时候选在目标仓对象库、REPO_ROOT 里取不到 → treeFileSha 恒 null → 记 not-measured
  //    直接 continue，「尺子被换」与「没量」外观一样：实测目标仓把 MODALS 加词 + 给尺子加一行，verify rc=0 PASS。
  //    仍取不到（候选属于另一个克隆、不在目标仓对象库 / 未给 candidate）即量不出：记 not-measured 打警告不判废，
  //    但须**明示「尺子变更不受此闸保护」**，并在 PASS 末行记 `ruler_gate: not-measured`——不许留静默绿。
  //    `--strict-ruler` 现为**缺省**：not-measured 直接判废（errs，rc≠0），不再只告警——须保证 candidate 与
  //    plan 同仓（同一对象库），跨克隆拿不到候选 blob 的量不出即当失败，不留静默绿。`--no-strict-ruler` 是逃生口：
  //    降回告警，仅本地排查用（修前缺省 false 且全仓无一处传旗标，闸等于常开——量不出与「尺子被换」外观一样）。
  //    external 尺子不在本闸（其本体由 ⑭ 对 candidate / 工作区 blob 核）。
  if (plan && plan.ruler && !plan.ruler.external) {
    const rulers = [['items', 'tools/check-assert.mjs', r.ruler?.items], ['scorer', 'tools/check-terms.mjs', r.ruler?.scorer]];
    for (const [k, rel, declared] of rulers) {
      // plan 未冻结该 hash（空串）时 ①② 已点名，此处不重复出两声
      if (typeof declared !== 'string' || declared === '') continue;
      // 尺子文件不在目标仓（外仓跑内置尺 / 另一种尺子布局）：口径无从核，记 not-measured 不判废
      if (!existsSync(join(repoRoot, rel))) {
        rulerGateMissing.push(k);
        if (opts.strictRuler) errs.push(`⑱ 尺子现算闸失败（未量即判废，缺省收紧；本地排查可 --no-strict-ruler）：${rel} 不在 ${repoRoot}，无法现算比对——跨克隆未量；CI 请确保 candidate 与 plan 同仓`);
        else console.error(`警告：${rel} 不在 ${repoRoot}，⑱ 尺子现算闸 not-measured（${k}）；尺子变更不受此闸保护`);
        continue;
      }
      const h = r.candidate ? treeFileSha(repoRoot, r.candidate, rel) : null;
      if (h === null) {
        rulerGateMissing.push(k);
        if (opts.strictRuler) {
          errs.push(`⑱ 尺子现算闸失败（未量即判废，缺省收紧；本地排查可 --no-strict-ruler）：取不到候选 ${r.candidate ?? '∅'} 内 ${rel} blob——跨克隆未量；CI 请确保 candidate 与 plan 同仓`);
        } else {
          console.error(`警告：⑱ 尺子现算闸 not-measured（${k} = ${rel}）：取不到候选 ${r.candidate ?? '∅'} 内的尺子 blob（候选属于另一个克隆、不在 ${repoRoot} 对象库 / candidate 缺失），不判废`);
          console.error('提示：跨克隆场景 ⑱ 未量，尺子变更不受此闸保护——要此闸生效，candidate 须与 plan 同仓（同一对象库）');
        }
        continue;
      }
      if (h !== declared) {
        errs.push(`尺子文件已变（字节级）：${rel} ${declared.slice(0, 12)}→${h.slice(0, 12)}；读数是否变化见 ⑨/⑯（回执声明 ≠ 候选树尺子，须按新尺子重签、plan 须 plan init 重冻）`);
      }
    }
  }
  // not-measured 不许留静默绿：PASS 末行按 detail 记出（正常量到时不出此字段，文案逐字节不变）
  // FAIL 段与 PASS 段用两句：FAIL 是行首独立一行（不带 ` · ` 前缀），PASS 接在句末（带 ` · ` 前缀）。
  // 修前 FAIL 段直接 `rulerGateDetail.trim()`，trim 只去空格不去点，行首留下孤立的「· ruler_gate: …」
  const rulerGateNote = rulerGateMissing.length > 0 ? `ruler_gate: not-measured（${[...new Set(rulerGateMissing)].join(',')}）` : '';
  const rulerGateDetail = rulerGateNote ? ` · ${rulerGateNote}` : '';
  if (errs.length > 0) { console.error(`verify FAIL：\n  ${errs.join('\n  ')}${rulerGateNote ? `\n  ${rulerGateNote}` : ''}`); process.exitCode = 1; return 1; }
  console.log(`verify PASS：${r.point} items/ruler/gap 复算一致，链/at/change/claim${r.measured_states ? '/measured_states' : ''}/ci${r.ci?.kind === 'bootstrap95' ? '/ci95 复算' : ''}${opts.replan ? '/replan 留痕' : ''}防线过${rulerGateDetail}`);
  return 0;
}

// ---------- ledger lint（台账四查；解析/校验/信封 import 自 lib/ledger.mjs） ----------
export function ledgerCmd(opts) {
  const json = Boolean(opts.json);
  if (opts.ledgerSub !== 'lint') {
    const msg = opts.ledgerUnknown
      ? `未知子命令：ledger ${opts.ledgerUnknown}（现役只有 ledger lint；用法见 --help）`
      : 'ledger 缺子命令：现役只有 ledger lint（用法：ratchet ledger lint <ledger.json 或 --ledger <path>> [--json]）';
    emitEnvelope(envelope(false, EXIT.USAGE, { ledger_op: 'ledger lint', ledger: null }, [msg]), { json });
    return EXIT.USAGE;
  }
  if (!opts.ledger) {
    const msg = 'ledger lint 缺台账路径：写 <ledger.json> 或 --ledger <path>（用法见 --help）';
    emitEnvelope(envelope(false, EXIT.USAGE, { ledger_op: 'ledger lint', ledger: null }, [msg]), { json });
    return EXIT.USAGE;
  }
  let ledger;
  try {
    ledger = validateLedger(parseLedger(opts.ledger));
  } catch (e) {
    if (!(e instanceof Fatal)) throw e;
    const code = e.code === 2 ? EXIT.USAGE : e.code;
    emitEnvelope(envelope(false, code, { ledger_op: 'ledger lint', ledger: opts.ledger }, [e.message]), { json });
    return code;
  }
  const r = lintLedger(ledger);
  const data = {
    ledger_op: 'ledger lint',
    ledger: opts.ledger,
    entries: r.counts.entries,
    problems: r.problems,
    wishes: r.wishes,
    checks: ['有 check', 'check 可复算', '有边界', '依赖无环'],
  };
  if (r.problems.length > 0) {
    const env = envelope(false, EXIT.GATE, { ...data, outcome: 'gate_red' }, r.problems.map((p) => `${p.id}：${p.message}`));
    const human = [
      `ledger lint FAIL（闸红 rc=${EXIT.GATE}）：${r.problems.length} 个问题 · ${r.counts.entries} 条`,
      ...r.problems.map((p) => `  - ${p.id} [${p.rule}] ${p.message}`),
      `仍是愿望条目：${r.wishes.length > 0 ? r.wishes.join(', ') : '无'}`,
    ].join('\n');
    emitEnvelope(env, { json, human });
    return EXIT.GATE;
  }
  const env = envelope(true, EXIT.OK, data, []);
  const human = `ledger lint PASS：${r.counts.entries} 条全过（有 check · check 可复算 · 有边界 · 依赖无环）· 仍是愿望条目：无`;
  emitEnvelope(env, { json, human });
  return EXIT.OK;
}

// ---------- exit-check（达成门三判据；台账解析/校验/hash/信封 import 自 lib/ledger.mjs） ----------
const EXIT_CHECK_TIMEOUT_MS = Number(process.env.RATCHET_EXIT_CHECK_TIMEOUT_SEC ?? 120) * 1000;
/** 判据 2 的隔离 worktree：以 treeSha 在 state-dir 内建分离头干净 checkout（不在主树跑、不写主树） */
function addExitWorktree(repoRoot, stateDir, treeSha) {
  const wt = join(stateDir, 'exit-worktree');
  try {
    if (existsSync(wt)) {
      try { execFileSync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', wt], { stdio: 'pipe' }); } catch { /* 残留尽力 */ }
      rmSync(wt, { recursive: true, force: true });
    }
    execFileSync('git', ['-C', repoRoot, 'worktree', 'add', '--detach', wt, treeSha], { stdio: 'pipe' });
    return wt;
  } catch { return null; }
}
function removeExitWorktree(repoRoot, wt) {
  if (!wt) return;
  try { execFileSync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', wt], { stdio: 'pipe' }); } catch { /* 尽力 */ }
  try { rmSync(wt, { recursive: true, force: true }); } catch { /* 尽力 */ }
  try { execFileSync('git', ['-C', repoRoot, 'worktree', 'prune'], { stdio: 'pipe' }); } catch { /* 尽力 */ }
}
/** exit 结果只写 state-dir：更新 frontier.json 的 plan_status / stop_reason（禁写 plan.json、禁写主树）。
 *  无既有 frontier 时写合 frontier.schema.json 的最小档（含必填 baseline {id, states}，七项必填齐）；
 *  既有 frontier 坏 JSON / 不可读 / 缺 schema 必填键 → Fatal(4) 拒绝，不静默覆盖。 */
const EXIT_FRONTIER_REQUIRED = ['epoch', 'ruler_version', 'baseline', 'points', 'dominated', 'plan_status', 'counters'];
function writeExitFrontier(stateDir, plan, planStatus, stopReason) {
  const fp = join(stateDir, 'frontier.json');
  let f = null;
  if (existsSync(fp)) {
    try { f = loadFrontier(fp); } catch (e) {
      die(4, `拒绝（fail-closed）：既有 frontier.json 不可读或坏 JSON（${fp}：${e.message ?? e}）——不覆盖、不放行`);
    }
  }
  if (!isObj(f) || Object.keys(f).length === 0) {
    f = {
      epoch: plan?.epoch ?? 1,
      ruler_version: plan?.ruler_version ?? 1,
      baseline: { id: 'P0', states: {} },
      points: [],
      dominated: [],
      counters: { stale: 0, regress: 0, undecidable: 0, rounds: 0 },
    };
  }
  f.plan_status = planStatus;
  f.stop_reason = stopReason;
  // 写前按 frontier.schema.json 关键必填项自检：七项齐 + baseline {id:string, states:object} + counters 四键非负整数
  const missing = EXIT_FRONTIER_REQUIRED.filter((k) => f[k] === undefined);
  const baselineOk = isObj(f.baseline) && typeof f.baseline.id === 'string' && isObj(f.baseline.states);
  const countersOk = isObj(f.counters) && ['stale', 'regress', 'undecidable', 'rounds'].every((k) => Number.isInteger(f.counters[k]) && f.counters[k] >= 0);
  if (missing.length > 0 || !baselineOk || !countersOk || !Array.isArray(f.points) || !Array.isArray(f.dominated)) {
    die(4, `拒绝（fail-closed）：写出的 frontier.json 不合 frontier.schema.json 必填（缺 ${missing.join(',') || '无'}；baseline ${baselineOk ? 'ok' : '坏'}；counters ${countersOk ? 'ok' : '坏'}；points/dominated 须数组）——不覆盖、不放行`);
  }
  writeAtomic(fp, JSON.stringify(f, null, 2) + '\n');
}

export function exitCheck(opts) {
  const json = Boolean(opts.json);
  const repoRoot = opts.repo ?? REPO_ROOT;
  const stateDir = opts.stateDir;
  const ledgerPath = opts.ledger ?? join(stateDir, 'ledger.json');
  const notMet = [];
  const refusals = [];
  const addNotMet = (criterion, id, reason, extra = {}) => notMet.push({ criterion, id, reason, ...extra });
  const criteria = { 1: null, 2: null, 3: null };
  let ledgerChanged = false;
  let signMismatches = [];
  let ledger = null;
  let plan = null;
  let treeSha = null;
  let wt = null;

  try {
    // ---- 判据 1：三处 sha 一致（两件当前 sha = signoff = 外部锚；拒绝类 Fatal(4) → refusals） ----
    try {
      const s = verifySignoff(stateDir);
      signMismatches = s.mismatches;
      ledgerChanged = !s.ok;
      criteria[1] = {
        name: 'sha 一致（两件当前 sha = signoff = 外部锚）',
        status: s.ok ? 'pass' : 'fail',
        evaluation_point: 'state-dir ledger-signoff.json（signed_sha / evidence_sha / signed_by / signed_at / anchor_path）+ 两件现算 sha256 + anchor_path 指向的外部锚 JSON',
        signed_by: s.signoff.signed_by,
        signed_at: s.signoff.signed_at,
        ledger_path: s.signoff.ledger_path,
        evidence_path: s.signoff.evidence_path,
        anchor_path: s.signoff.anchor_path,
        signed_sha: s.signoff.signed_sha,
        evidence_sha: s.signoff.evidence_sha,
        current: s.current,
        mismatches: s.mismatches,
      };
    } catch (e) {
      if (!(e instanceof Fatal)) throw e;
      refusals.push(e.message);
      criteria[1] = { name: 'sha 一致（两件当前 sha = signoff = 外部锚）', status: 'refused', evaluation_point: 'state-dir ledger-signoff.json + 两件现算 sha256 + 外部锚', reason: e.message };
    }

    // ---- 输入：台账（不可信 → 拒绝 rc=4） + plan（缺 / 不合 schema → 拒绝 rc=4） ----
    try { ledger = validateLedger(parseLedger(ledgerPath)); }
    catch (e) {
      if (!(e instanceof Fatal)) throw e;
      refusals.push(`拒绝（台账不可信）：${e.message}`);
    }
    try {
      if (!existsSync(opts.plan)) die(4, `拒绝（fail-closed）：缺 plan ${opts.plan}`);
      plan = loadPlan(opts.plan);
    } catch (e) {
      if (!(e instanceof Fatal)) throw e;
      refusals.push(e.code === 4 ? e.message : `拒绝（plan 不可信）：${e.message}`);
    }

    // ---- 树 = last_good_sha（缺失回落 plan.base_sha；文件存在但非法 sha / commit 缺失 → 拒绝不回落） ----
    if (plan) {
      const lgPath = join(stateDir, 'last_good_sha');
      const lgExists = existsSync(lgPath);
      let candidate = null;
      if (lgExists) {
        const rawTxt = readFileSync(lgPath, 'utf8').trim();
        if (!/^[0-9a-f]{7,40}$/.test(rawTxt)) refusals.push(`拒绝（fail-closed）：last_good_sha 非法 sha（现 ${JSON.stringify(rawTxt.slice(0, 80))}）——不回落 plan.base_sha`);
        else candidate = rawTxt;
      } else candidate = plan.base_sha;
      if (candidate !== null) {
        let okCommit = true;
        try { execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${candidate}^{commit}`], { stdio: 'pipe' }); } catch { okCommit = false; }
        if (okCommit) treeSha = candidate;
        else refusals.push(`拒绝（fail-closed）：${lgExists ? 'last_good_sha' : 'plan.base_sha'} 指向的 commit 对象缺失：${candidate}——不回落、不读数`);
      }
    }

    // ---- 判据 2：逐条现跑 check（不读状态字段；隔离 worktree，cwd 冻结为 worktree 根） ----
    if (ledger && plan && treeSha) {
      wt = addExitWorktree(repoRoot, stateDir, treeSha);
      if (!wt) {
        refusals.push(`拒绝（fail-closed）：无法在 state-dir 内以 ${treeSha} 建隔离 worktree（${join(stateDir, 'exit-worktree')}）`);
        criteria[2] = { name: '逐条现跑 check（隔离 worktree，cwd=worktree 根）', status: 'refused', evaluation_point: '台账每条 check（命令 + expect_rc）；cwd 冻结为隔离 worktree 根；不读 status 字段', worktree: null, tree: treeSha };
      } else {
        const passed = [];
        for (const entry of ledger.entries) {
          const ev = checkEvaluable(entry);
          if (!ev.ok) { addNotMet(2, entry.id, `not-evaluable：${ev.reason}`); continue; }
          const cmd = entry.check.cmd.trim();
          const want = entry.check.expect_rc;
          let rc = null;
          let outTail = '';
          try {
            const out = execFileSync('sh', ['-c', cmd], { cwd: wt, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: EXIT_CHECK_TIMEOUT_MS, env: { ...process.env, RATCHET_EXIT_TREE: treeSha, RATCHET_EXIT_WORKTREE: wt } });
            rc = 0;
            outTail = String(out ?? '').trim().slice(-200);
          } catch (e) {
            if (typeof e.status === 'number') {
              rc = e.status;
              outTail = `${String(e.stdout ?? '').trim()} ${String(e.stderr ?? '').trim()}`.trim().slice(-200);
            } else {
              addNotMet(2, entry.id, `not-evaluable：check 未跑出退出码（${e.code ?? e.signal ?? e.message}）`);
              continue;
            }
          }
          if (rc === want) passed.push(entry.id);
          else addNotMet(2, entry.id, `check 未达：rc=${rc} ≠ 预期 ${want}（cmd：${cmd}）`, { rc, expect_rc: want, output_tail: outTail });
        }
        const c2Items = notMet.filter((x) => x.criterion === 2);
        criteria[2] = {
          name: '逐条现跑 check（隔离 worktree，cwd=worktree 根）',
          status: c2Items.length > 0 ? 'not_met' : 'pass',
          evaluation_point: '台账每条 check（命令 + expect_rc）在隔离 worktree 现跑；cwd 冻结为 worktree 根；不读 status 字段',
          worktree: wt,
          tree: treeSha,
          cwd_frozen: true,
          passed,
          not_met: c2Items.map((x) => x.id),
        };
      }
    } else {
      criteria[2] = { name: '逐条现跑 check（隔离 worktree，cwd=worktree 根）', status: refusals.length > 0 ? 'refused' : 'not_met', evaluation_point: '台账每条 check（命令 + expect_rc）在隔离 worktree 现跑', reason: '缺台账 / plan / 合法树 sha，无法现跑' };
      if (refusals.length === 0) addNotMet(2, ledgerPath, '未评：缺输入（台账 / plan / 树 sha）');
    }

    // ---- 判据 3：主树各维在 box 内（树=treeSha；尺=plan.ruler；样本=held-out 切分；不读旧 receipts.states） ----
    const c3Name = '主树各维在 box 内（尺=plan.ruler；样本=held-out 切分）';
    const c3Base = { name: c3Name, evaluation_point: 'state-dir last_good_sha（缺失回落 plan.base_sha）指向的树 + plan.dims 各维 box + plan.ruler + held-out 切分记录', tree: treeSha };
    if (plan && treeSha) {
      const hs = loadHeldoutSplit(stateDir);
      if (!hs.present) {
        addNotMet(3, 'heldout-split', 'not-measured：held-out 切分待补（<state-dir>/heldout-split.json 未落；切分卡 templates/heldout-split.md 已立，清单与样本内容 sha 待签发）——不伪造读数');
        criteria[3] = { ...c3Base, status: 'not_met', sample: 'held-out 待补（not-measured）' };
      } else if (!hs.ok) {
        addNotMet(3, 'heldout-split', `held-out 切分记录不合形状：${hs.reason}`);
        criteria[3] = { ...c3Base, status: 'not_met', sample: '切分记录不合形状' };
      } else {
        const samples = [...hs.split.samples].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const missing = [];
        const actualSamples = [];
        for (const s of samples) {
          let content = null;
          try { content = execFileSync('git', ['-C', repoRoot, 'show', `${treeSha}:${s.path}`], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); } catch { missing.push(s.path); continue; }
          actualSamples.push({ path: s.path, sha256: sha256(content) });
        }
        if (missing.length > 0) {
          addNotMet(3, 'heldout-split', `held-out 样本在树 ${treeSha} 内缺失：${missing.join(', ')}`);
          criteria[3] = { ...c3Base, status: 'not_met', sample: 'held-out 样本缺失' };
        } else {
          const agg = heldoutAggregateSha(actualSamples);
          const bad = actualSamples.filter((s) => samples.find((x) => x.path === s.path)?.sha256 !== s.sha256);
          if (bad.length > 0) {
            // 逐件样本 sha 不符：文案点名样本（记录值 ≠ 现算值），不与「聚合 sha 不符」混成同一句
            const b = bad[0];
            const recorded = samples.find((x) => x.path === b.path)?.sha256 ?? null;
            const more = bad.length > 1 ? `；另 ${bad.length - 1} 条同样不符` : '';
            addNotMet(3, 'heldout-split', `held-out 样本 sha 不符：${b.path}（记录 ${recorded} ≠ 现算 ${b.sha256}）${more}——样本内容被改动，等于换尺子`);
            criteria[3] = { ...c3Base, status: 'not_met', sample: `样本 sha 不符：${b.path}`, sample_path: b.path, recorded_sha: recorded, actual_sha: b.sha256, bad_count: bad.length };
          } else if (agg !== hs.split.sha256) {
            addNotMet(3, 'heldout-split', `held-out 切分 sha 不符（冻结 ${hs.split.sha256} ≠ 现算 ${agg}）——样本内容被改动，等于换尺子`);
            criteria[3] = { ...c3Base, status: 'not_met', sample: 'held-out sha 不符', frozen_sha: hs.split.sha256, actual_sha: agg };
          } else {
            let states = null;
            let readErr = null;
            try {
              if (!wt) wt = addExitWorktree(repoRoot, stateDir, treeSha);
              if (!wt) readErr = '无法建隔离 worktree 现跑读数';
              else states = measureAll(plan, wt);
            } catch (e) { readErr = e instanceof Fatal ? e.message : `${e.code ?? e.name ?? ''} ${e.message ?? e}`.trim(); }
            if (states === null) {
              addNotMet(3, 'box', `not-measured：尺子现跑读数失败（${readErr ?? '未知'}）`);
              criteria[3] = { ...c3Base, status: 'not_met', sample_sha: agg, readings: null };
            } else {
              const outOfBox = [];
              const readings = {};
              for (const d of plan.dims) {
                const v = states?.[d.id];
                readings[d.id] = v ?? null;
                if (typeof v !== 'number' || !Number.isFinite(v)) outOfBox.push({ dim: d.id, reason: `读数非有限数（${JSON.stringify(v)}）` });
                else if (v < d.box[0] || v > d.box[1]) outOfBox.push({ dim: d.id, value: v, box: d.box });
              }
              for (const ob of outOfBox) addNotMet(3, `box:${ob.dim}`, ob.reason ? `越界：${ob.dim} ${ob.reason}` : `越界：${ob.dim} 读数 ${ob.value} 不在 box ${JSON.stringify(ob.box)} 内`);
              criteria[3] = { ...c3Base, status: outOfBox.length > 0 ? 'not_met' : 'pass', sample: 'held-out 切分（sha 核过）', sample_sha: agg, ruler: plan.ruler?.external ? 'external' : 'builtin', readings };
            }
          }
        }
      }
    } else {
      criteria[3] = { ...c3Base, status: refusals.length > 0 ? 'refused' : 'not_met', reason: '缺 plan / 合法树 sha，无法读数' };
      if (refusals.length === 0) addNotMet(3, ledgerPath, '未评：缺 plan / 合法树 sha');
    }
  } finally {
    if (wt) removeExitWorktree(repoRoot, wt);
  }

  // ---- 结局与落点（exit 只写 state-dir；判据 2/3 未达不翻 stopped/blocked；拒绝 rc=4） ----
  let outcome;
  let code;
  if (refusals.length > 0) { outcome = 'refused'; code = EXIT.REFUSE; }
  else if (ledgerChanged) { outcome = 'ledger_changed'; code = EXIT.GATE; }
  else if (notMet.length > 0) { outcome = 'not_met'; code = EXIT.GATE; }
  else { outcome = 'exit'; code = EXIT.OK; }
  let stopWritten = outcome === 'exit' ? 'stopped/exit' : outcome === 'ledger_changed' ? 'blocked/ledger_changed' : null;

  // state-dir 内写入一律收进 try/catch：不可写 / 既有 frontier 坏档 → 归 data.refusals + rc=4（出四键信封），不留裸「工具失败」
  // 口径留痕：refused 结局仍写 exit-report.json（拒绝本身是审计留痕，不可丢）；但 refused 绝不写
  // frontier.json / plan.json（见下方结局落点闸：仅 exit / ledger_changed 才写 frontier）。
  const refuseWrite = (msg) => { refusals.push(msg); outcome = 'refused'; code = EXIT.REFUSE; stopWritten = null; };
  const report = () => ({
    schema: 'exit-report/v1',
    rp: ledger?.rp ?? null,
    at: new Date().toISOString(),
    outcome,
    code,
    ledger: ledgerPath,
    plan: opts.plan,
    state_dir: stateDir,
    ledger_changed: ledgerChanged,
    stop_written: stopWritten,
    criteria,
    not_met: notMet,
    refusals,
  });
  if (existsSync(stateDir)) {
    try { writeAtomic(join(stateDir, 'exit-report.json'), JSON.stringify(report(), null, 2) + '\n'); }
    catch (e) { refuseWrite(`拒绝（fail-closed）：state-dir 不可写，exit-report.json 写入失败（${join(stateDir, 'exit-report.json')}：${e.code ?? e.message}）`); }
  }
  if (existsSync(stateDir) && (outcome === 'exit' || outcome === 'ledger_changed')) {
    const ps = outcome === 'exit' ? 'stopped' : 'blocked';
    const sr = outcome === 'exit' ? 'exit' : 'ledger_changed';
    try { writeExitFrontier(stateDir, plan, ps, sr); }
    catch (e) {
      refuseWrite(e instanceof Fatal ? e.message : `拒绝（fail-closed）：state-dir 不可写，frontier.json 写入失败（${join(stateDir, 'frontier.json')}：${e.code ?? e.message}）`);
      try { writeAtomic(join(stateDir, 'exit-report.json'), JSON.stringify(report(), null, 2) + '\n'); } catch { /* state-dir 不可写：内存信封仍出 refused */ }
    }
  }

  const errors = outcome === 'exit' ? []
    : outcome === 'ledger_changed' ? [`ledger_changed：不放行——判据 1 三处 sha 不一致（${signMismatches.map((m) => m.which).join('；') || '不一致'}），落 blocked + ledger_changed`]
      : outcome === 'not_met' ? [`exit-check 未达清单 ${notMet.length} 项（rc=3 闸红，不翻 stopped/blocked；不是拒绝）`, ...notMet.map((x) => `${x.criterion}:${x.id} ${x.reason}`)]
        : refusals.slice();
  const env = envelope(code === EXIT.OK, code, {
    ledger_op: 'exit-check',
    outcome,
    stop_written: stopWritten,
    ledger_changed: ledgerChanged,
    ledger: ledgerPath,
    plan: opts.plan,
    state_dir: stateDir,
    criteria,
    not_met: notMet,
    refusals,
  }, errors);

  const human = outcome === 'exit'
    ? `exit-check PASS：三判据全过 → 已写 state-dir ${join(stateDir, 'frontier.json')} 为 stopped/exit 与 exit-report.json（plan.json 未动）`
    : outcome === 'ledger_changed'
      ? `exit-check：ledger_changed（不放行）——判据 1 三处 sha 不一致；已写 state-dir blocked/ledger_changed\n${signMismatches.map((m) => `  - ${m.which}：签收/锚 ${String(m.expected).slice(0, 12)}… ≠ 现算 ${String(m.actual).slice(0, 12)}…`).join('\n')}`
      : outcome === 'not_met'
        ? `exit-check：未达清单 ${notMet.length} 项（rc=3 闸红，不翻 stopped/blocked）\n${notMet.map((x) => `  - [判据 ${x.criterion}] ${x.id}：${x.reason}`).join('\n')}`
        : `exit-check：拒绝（fail-closed rc=4，不放行）\n${refusals.map((r) => `  - ${r}`).join('\n')}`;
  emitEnvelope(env, { json, human });
  return code;
}

// ---------- main ----------
// 入口守卫：与 lib/*.mjs 同口径（argv[1] 是本文件才执行 main）——外部可 `import { judge, payloadHash }` 复用纯函数，不再 import 即跑 CLI
// 守卫语义是「同一文件」而非「路径相等」：resolve() 不解析符号链接，经 /tmp/link.mjs 调用时 argv[1] 是链接、
// import.meta.url 是真身，路径不等会导致整段 main 不跑、rc=0 零输出（静默空转）。realpathSync 两侧都解析，失败按不等处理
const sameFile = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  // ---------- main ----------
  try {
  const argv = process.argv.slice(2);
  const [cmd, ...rest] = argv;
  // 目标仓根：--repo 显式给，缺省 cwd——对 ratchet 自身跑时 cwd 即仓根，行为不变；对外仓跑不再硬指 ratchet
  // strictRuler 缺省 **true**：⑱ 未量（not-measured）直接判废。原来缺省 false 且全仓无一处传旗标——闸等于常开，
  // 「跨克隆拿不到候选 blob」时可以零告警绿。现缺省收紧，本地排查用 --no-strict-ruler 放宽（见 HELP）
  const opts = { repo: process.cwd(), plan: null, planExplicit: false, stateDir: null, json: false, strictRuler: true, allowDirtyRulers: false, ledger: null, ledgerSub: null, ledgerUnknown: null, ledgerFromPos: false, fromLedger: false };
  // ---------- 入口层：旗标解析 · 命令分发 · 读档，全在顶层 try 内 ----------
  // 此前多处各有 die / exit 落在 try 外：
  //   · need() 的「缺值」die 在 try 外 → rc=1 + 12 行栈迹（11 个取值旗标全中）
  //   · `--help` 在解析期 process.exit(0) → 未知命令 / 任何错被洗成 rc=0，set -e 下静默过
  //   · cmds[cmd] 用普通对象查表 → `toString` / `__proto__` 取到继承函数，绕过「未知命令」分支
  //   · 跨仓前闸的 catch 只接 Fatal、其余 rethrow 在 try 外 → target:[null] 抛 TypeError rc=1 栈迹
  //   · `--plan=x` 等号写法与拼错旗标（--State-dir）无分支匹配 → 静默忽略、退回缺省档出绿
  // 现统一：未知旗标即拒 · 等号写法即拒 · 查表用 Object.hasOwn · --help 只在合法命令位上放行 · 全段在 try 内。
  // `plan init` 是既有 21 条反例脚本（scripts/neg/NEG-*.sh）与 HELP 的正式写法：init 是 plan 的子词、不是旗标——
  // 在解析前从 rest 摘掉，免得落进「未知旗标即拒」。本工具其余位置参数一律不接受（解析循环里裸词即拒）。
  if (cmd === 'plan' && rest[0] === 'init') rest.shift();
  // ledger 子命令：现役只有 lint（与 plan init 同法：子词在旗标解析前摘掉）。
  // 未知子命令不在此 die：记进 opts.ledgerUnknown，交 ledgerCmd 走与「ledger lint 缺路径」同形的 rc=2 信封（--json 出四键信封）。
  if (cmd === 'ledger') {
    if (rest[0] === 'lint') { rest.shift(); opts.ledgerSub = 'lint'; }
    else if (rest[0] !== undefined && !rest[0].startsWith('-')) { opts.ledgerSub = 'unknown'; opts.ledgerUnknown = rest.shift(); }
    else opts.ledgerSub = null;
  }
  let i = 0;
  const need = (flag, hint = '<path>') => {
    const v = rest[++i];
    // 任何 `--` 起头 token 一律判缺值（原条件 `!VALUE_FLAGS.has(v)` 逻辑取反：下一个旗标恰是取值旗标时被当成「有值」吞掉）
    if (v === undefined || (v.startsWith('--') && v !== '--')) die(2, `${flag} 缺值（如 ${flag} ${hint}）`);
    return v;
  };
  for (i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    // 等号写法一律拒：`--plan=x` 此前不匹配任何分支被静默忽略，planExplicit 不置位 → 读缺省档出绿
    if (/^--[A-Za-z-]+=/.test(a)) die(2, `旗标不接受等号写法：${a}（写 ${a.slice(0, a.indexOf('='))} <值>）`);
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.helpWanted = true; // 不在此 exit：交给下方命令位判——未知命令 + --help 不得洗成 rc=0
    else if (a === '--repo') opts.repo = resolve(need('--repo'));
    // planExplicit：区分「缺省路径」与「人显式写的路径」——前者可容错降级，后者写错须报错（见 status）
    else if (a === '--plan') { opts.plan = resolve(need('--plan')); opts.planExplicit = true; }
    else if (a === '--point') opts.point = need('--point', '<id>');
    else if (a === '--receipt') opts.receipt = resolve(need('--receipt'));
    else if (a === '--frontier') opts.frontier = resolve(need('--frontier'));
    else if (a === '--chain') opts.chain = resolve(need('--chain'));
    else if (a === '--replan') opts.replan = resolve(need('--replan'));
    else if (a === '--dims') opts.dims = need('--dims', '<a,b,c>');
    else if (a === '--from-card') opts.fromCard = resolve(need('--from-card', 'toy/goal-card.yaml'));
    // --from-ledger：布尔旗标（同 --allow-dirty-rulers 风格）；台账路径走既有 --ledger <path>，缺省 <state-dir>/ledger.json → 仓内 toy/ledger.json。
    // 布尔形态保证 `plan init --from-ledger --help` rc=0（不把紧随的 --help 当取值吞掉）。
    else if (a === '--from-ledger') opts.fromLedger = true;
    else if (a === '--ruler-cmd') opts.rulerCmd = need('--ruler-cmd', '"node tools/ext.mjs"');
    else if (a === '--out') opts.out = resolve(need('--out'));
    // --budget 须为 ≥1 的整数：原 Number() 不校验，abc / 0 / -1 / 1.5 / "" 落进 slice(0, NaN|0|-1|1.5) → 整批 0 点或静默跑满
    else if (a === '--budget') {
      const raw = need('--budget', '<n>'); const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) die(2, `--budget 须为 ≥1 的整数（现 ${JSON.stringify(raw)}）`);
      opts.budget = n;
    }
    else if (a === '--state-dir') opts.stateDir = resolve(need('--state-dir'));
    // reopen：显式重开留痕的「谁 / 为什么」两必填（缺参在 reopen 内 rc=2 人话首行）
    else if (a === '--by') opts.by = need('--by', '<谁>');
    else if (a === '--reason') opts.reason = need('--reason', '<为什么>');
    // --ledger：台账机器读件 ledger.json 路径（ledger lint 可位置参数或 --ledger；exit-check 同旗标，缺省 <state-dir>/ledger.json）。
    // 位置参数与 --ledger 两序同给一律 rc=2（不再静默后者赢）
    else if (a === '--ledger') {
      if (opts.ledgerFromPos) die(2, `台账路径给了两处：<path> 与 --ledger 只能给一处（多余：${a}）`);
      opts.ledger = resolve(need('--ledger', 'ledger.json'));
    }
    // --strict-ruler：仅 verify 用，**已成缺省**（保留旗标只为兼容既有脚本，给了与不给同义）。
    // 缺省即收紧：⑱ 尺子现算闸「未量」直接判废（跨克隆拿不到候选 blob 即量不出）。
    // --no-strict-ruler：逃生口——未量降回告警，仅供本地排查（CI 不得用：会留静默绿）
    else if (a === '--strict-ruler') opts.strictRuler = true;
    else if (a === '--no-strict-ruler') opts.strictRuler = false;
    // --allow-dirty-rulers：尺子脏闸的显式逃生——跳过该闸并打一条 warn（读数可能取 HEAD 旧尺）
    else if (a === '--allow-dirty-rulers') opts.allowDirtyRulers = true;
    // ledger lint 的位置参数：`ledger lint <ledger.json>`（与 --ledger 同义；只收一个；两序同给一律 rc=2）
    else if (!a.startsWith('-') && cmd === 'ledger' && opts.ledgerSub === 'lint') {
      if (opts.ledger !== null) die(2, `台账路径给了两处：<path> 与 --ledger 只能给一处（多余：${a}）`);
      opts.ledger = resolve(a);
      opts.ledgerFromPos = true;
    }
    // 未知旗标即拒：此前无 else 兜底，`--State-dir` / `--state-dirX` 这类拼错被静默吞掉、退回缺省档
    else die(2, `未知旗标：${a}（可用旗标见 --help）`);
    if (opts.helpWanted && a !== '--help' && a !== '-h') break; // --help 之后的旗标不再解析
  }
  // stateDir 缺省跟「目标仓」而非 ratchet 仓：外仓不传 --state-dir 时落 <目标仓同级>/.ratchet/<仓名>/（HELP 文案口径）。
  // 末段仓名不可省：同父目录下多仓共用一份 .ratchet 时，plan / frontier 会互相串档——
  // 实测 A 仓的 plan 被 B 仓读走，status 报 exhausted、run 一点不动，读的人当「已穷尽」。
  // 仓名按目标仓 basename 取，故 `--repo /x/<仓>` 与 `cd /x/<仓>` 落点相同。
  opts.repo = resolve(opts.repo);
  if (opts.stateDir === null) opts.stateDir = join(opts.repo, '..', '.ratchet', basename(opts.repo));
  // state-dir 边界口径（留待绑负例后收紧）：运行时状态默认住仓外（<repo 同级>/.ratchet/<repo>）；
  // 仓内 state-dir 现行不拒（既有 NEG 夹具沿用仓内 st 目录）。拒绝态仍写 exit-report.json 作审计留痕，但不写 frontier/plan。
  // 若后续收紧为拒仓内 state-dir，须先把夹具状态目录迁到仓外隔离目录并补对应负例。
  // plan 缺省住 state-dir（运行时状态不住仓内）；--plan 显式给仍可覆盖
  if (opts.plan === null) opts.plan = join(opts.stateDir, 'plan.json');
  // 命令表用 Object.hasOwn 查：`cmds['toString']` 对普通对象取到继承函数、`!fn` 为假，此前绕过「未知命令」分支
  // 把返回值当退出码。表本体用 Object.create(null) 再加 hasOwn 双保险。
  const CMDS = Object.assign(Object.create(null), { plan: planInit, run: runOnce, status, loop: loopRun, verify, replan, ledger: ledgerCmd, 'exit-check': exitCheck, reopen, report });
  const hasCmd = cmd !== undefined && Object.hasOwn(CMDS, cmd);
  if (!cmd) { console.log(HELP); process.exit(2); }
  if (cmd === '--help' || cmd === '-h') { console.log(HELP); process.exit(0); }
  if (!hasCmd) die(2, `未知命令：${cmd}\n${HELP}`);
  if (opts.helpWanted && !(cmd === 'ledger' && opts.ledgerUnknown)) { console.log(HELP); process.exit(0); } // 合法命令 + --help 才放行 rc=0（未知 ledger 子命令不洗白）
  // 跨仓误用闸：吃 plan 的命令一律先验 target 与目标仓同树；status / exit-check 允许 plan 缺失路径（各自走拒绝/无 plan 分支），
  // 故只在 plan 文件存在时判。exit-check 的 plan 若坏/不合 schema，此处不拦——留给 exit-check 自己的 rc=4 拒绝信封（NEG-27 同口径）。
  // 现整段在顶层 try 内：target:[null] 等在 assertPlanRepo 内抛的 TypeError 由下方兜底转 rc=2 一行，不再出栈迹
  if (['status', 'run', 'loop', 'replan'].includes(cmd) && existsSync(opts.plan)) assertPlanRepo(loadPlan(opts.plan), opts.repo);
  if (cmd === 'exit-check' && existsSync(opts.plan)) {
    let gatePlan = null;
    try { gatePlan = loadPlan(opts.plan); } catch (e) { if (!(e instanceof Fatal)) throw e; /* 坏 plan 交 exitCheck 归 rc=4 拒绝 */ }
    if (gatePlan) assertPlanRepo(gatePlan, opts.repo);
  }
  // 未知命令的 die 与命令体同在顶层 try 内：die 以异常上抛，写在 try 外即无人接 → rc=1 + 裸栈迹。
  // Fatal 在 catch 里原样落 stderr + 原 rc，rc 与文案同改前；只是不再出栈
  // ---------- 命令体：与解析 / 分发 / 读档同一顶层 try，兜底在文件末 ----------
  process.exit(await CMDS[cmd](opts) ?? 0);
  }
  catch (e) {
    // die() 上抛的 Fatal：原样落 stderr + 原 rc（独立 CLI 与改前 process.exit 逐字节等价）；loopRun 内部按需接住
    if (e instanceof Fatal) { console.error(e.message); process.exit(e.code); }
    console.error(`工具失败：${e.code ?? ''} ${e.message?.split('\n')[0] ?? e}`); process.exit(2);
  }
}
