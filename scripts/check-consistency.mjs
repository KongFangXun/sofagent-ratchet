#!/usr/bin/env node
/**
 * 跨文件一致性检查 / Cross-file consistency checks
 *
 * 设计原则：只做判据确定的检查。启发式（如「N 个」后面的枚举计数）一律不做——
 * 实测误报率 5/6，因为正则不知道换行、不知道量词的语法角色。
 * Deterministic checks only. Heuristic counting is excluded by design:
 * regex cannot see line breaks or tell a counter from a quantifier.
 *
 * 检查项 / Checks（编号沿用代码内既有号；排列按代码物理顺序，代码里没有 6）
 *   1. `xxx.md §N`  引用的节号在该文件内存在（文件不存在 / 文件名歧义 / 该文件无此节分别报）
 *   1b. `NN 章 §N`  章号简写式——按 handbook/<nn>-* 文件名解析并核节号（与 1 同一循环内）
 *   2. `xxx.md:N`   引用的行号不越界
 *   3.（已撤；编号保留，防跨文件引用错位）README §3 比较表结构检查随表一并撤除
 *   5. README / README_CN 仓状态段列举的 `xxx/` 目录真实存在
 *   5b. README 宣称的顶层目录数 == 实扫数
 *   4. changelog 里的 commit hash 在本仓真实存在（浅克隆 / 无 git 环境记 not-measured，rc=1 不静默）
 *   7. 核心计数防线：02-loop「六个状态」字面在位且六状态表数据行 = 6；README 两版 templates / handbook 计数断言与实数对账
 *   9. 00-plan §3「N 篇」与 AGENTS「N 篇导航」均 = `handbook/*.md` 实数（手册地图漏记新篇即红）
 *   8. 实扫份数与 changelog 最新 `OK N 份` 读数一致（增删件未改读数即红）
 *  10. 公开件内部代号扫描：工单号 / 内部批号（`F14` `F-03` `M4-S2-02` `M4-S2-R2-01` `POST-S2-08` `POST-S2R2-03` `R1-M2-09`
 *      `R1-M2-R3-01` `R9-01` `R10-S2` `C-02` `RP-14` `RP26-K03` `RV26-K03` `R26-K03` `OD-RAT-07` `RT-01` `B-R1-01` `F23 · H4`）
 *      在公开件内容或文件名命中即红（NFKC 归一 · 剥零宽 · 大小写不敏感 · ` ?-? ?` 容分隔变体；扫全部非二进制件）；
 *      `02-loop.md` §5「内部锚零」字面缺失同红（锚失效）
 *  11. 红队卡异议表头含「状态」列且恰 7 列、分隔行与全部数据行列数 = 表头、数据行「状态」非空、多表逐张核
 *      （终止口径 §15.5 的计数分母须在可填表头里；`templates/red-team-card.md` §2）
 *
 * 不做：裸 `§N` 解析——同文件承接与跨文件承接在同一形态里，正则分不清；
 *   下版登记：中文节号（「第 N 节」）与 `§N.M` 带点子节形态暂不解析——待指针语料抽样定出抽取表再入查
 * （实测 `按 §7` 既可能指本文件、也可能承接上一句的 `flow.md`），强判会假红。
 *
 * 退出码 / Exit code: 0 通过 · 1 有错（环境不可用同归 1，不出第三档）
 */
import { readFileSync, readdirSync, existsSync, statSync, realpathSync } from 'node:fs'
import { join, relative, basename } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = process.cwd()
const SKIP = new Set(['.git', 'node_modules'])
const errs = []
const add = (file, line, msg) => errs.push({ file: relative(root, file), line, msg })

/** 中文数字 → 数值（一至十九；补十位：十=10，十N=10+N，N十=10N，N十M=10N+M）。范围外返回 NaN（调用方按「不等」即红） */
const CN_DIGITS = '一二三四五六七八九十'
const cnDigits = (zh) => {
  const at = CN_DIGITS.indexOf(zh)
  if (at >= 0) return at + 1 // 一…十 → 1…10
  if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(zh)) return NaN
  const [tens, ones] = zh.split('十')
  return (tens ? CN_DIGITS.indexOf(tens) + 1 : 1) * 10 + (ones ? CN_DIGITS.indexOf(ones) + 1 : 0)
}

/** 递归收集 Markdown 文件 / Collect markdown files recursively. */
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.md')) out.push(p)
  }
  return out
}

/** 递归计数全文件（templates 计数锚用）：点文件与子目录内件均计入；仅排 .DS_Store 类系统垃圾，断链软链跳过。
 *  软链跟随口径：statSync 判目录/文件，realpath 环 guard 防自指循环。 */
function countAllFiles(dir, out = [], seen = new Set()) {
  let rootReal
  try { rootReal = realpathSync(dir) } catch { rootReal = dir }
  if (seen.has(rootReal)) return out // 环 guard：已访问真实目录不再进入（含自指软链）
  seen.add(rootReal)
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.DS_Store') continue
    const p = join(dir, e.name)
    let isDir = e.isDirectory()
    let isFile = e.isFile()
    if (e.isSymbolicLink()) {
      try { const st = statSync(p); isDir = st.isDirectory(); isFile = st.isFile() }
      catch { continue } // 断链跳过
    }
    if (isDir) countAllFiles(p, out, seen)
    else if (isFile) out.push(p)
  }
  return out
}

const files = walk(root)
const textCache = new Map()
const text = (f) => {
  if (!textCache.has(f)) textCache.set(f, readFileSync(f, 'utf8'))
  return textCache.get(f)
}

// 文件名索引：裸名引用（如 `sop.md`）靠它定位，重名即报歧义。
// Bare-name references resolve through this index; duplicates are reported.
const byName = new Map()
for (const f of files) {
  const b = basename(f)
  if (!byName.has(b)) byName.set(b, [])
  byName.get(b).push(f)
}

const resolveRef = (ref) => {
  // 裸名优先解析到仓根：`README.md` 指根目录那份，不是 toy/README.md。
  // Bare names resolve at the repo root first.
  const atRoot = join(root, ref)
  if (files.includes(atRoot)) return [atRoot]
  if (ref.includes('/')) return []
  return byName.get(ref) ?? []
}

// ---------- 检查 1 / 2：节号与行号引用 ----------
for (const f of files) {
  const lines = text(f).split('\n')
  lines.forEach((raw, i) => {
    const l = raw.replace(/`/g, '') // 反引号包裹的引用同样要查
    for (const m of l.matchAll(/([A-Za-z0-9_.\-/]+\.md)\s*§(\d+)/g)) {
      const hits = resolveRef(m[1], f)
      if (hits.length === 0) { add(f, i + 1, `引 ${m[1]} §${m[2]}：文件不存在`); continue }
      if (hits.length > 1) { add(f, i + 1, `引 ${m[1]} §${m[2]}：文件名有 ${hits.length} 处，歧义`); continue }
      const tgt = text(hits[0])
      if (!new RegExp(`^## ${m[2]}\\.`, 'm').test(tgt)) {
        add(f, i + 1, `引 ${m[1]} §${m[2]}：该文件无此节`)
      }
    }
    // 1b. 章号简写式：「04 章 §1」「09 章 §6」——解析到 handbook/<nn>-*.md 后核节号。
    // 悬空章号指针的同型防线（曾有 03-frontier 悬空引用逃过两轮审查）；`§N.M` 带点子节不查（简写式无此形态）。
    // Chapter-number shorthand: "NN 章 §N" resolves to handbook/<nn>-*.md and checks the heading.
    for (const m of l.matchAll(/(?<!\d)(\d{2})\s*章\s*§(\d+)(?!\.\d)/g)) {
      const pat = new RegExp(`^handbook/${m[1]}-[^/]+\\.md$`)
      const hits = files.filter((p) => pat.test(relative(root, p)))
      if (hits.length === 0) { add(f, i + 1, `引 ${m[1]} 章 §${m[2]}：handbook/ 无 ${m[1]} 号章文件`); continue }
      if (hits.length > 1) { add(f, i + 1, `引 ${m[1]} 章 §${m[2]}：${m[1]} 号章文件有 ${hits.length} 个`); continue }
      if (!new RegExp(`^## ${m[2]}\\.`, 'm').test(text(hits[0]))) {
        add(f, i + 1, `引 ${m[1]} 章 §${m[2]}：该章无此节`)
      }
    }
    for (const m of l.matchAll(/([A-Za-z0-9_.\-/]+\.md):(\d+)/g)) {
      const n = Number(m[2])
      const hits = resolveRef(m[1], f)
      if (hits.length === 0) { add(f, i + 1, `引 ${m[1]}:${n}：文件不存在`); continue }
      if (hits.length > 1) continue // 行号在重名文件上无法判定，交给名称歧义那条
      const total = text(hits[0]).split('\n').length
      if (n > total) add(f, i + 1, `引 ${m[1]}:${n}：越界（该文件 ${total} 行）`)
    }
  })
}

// ---------- 检查 3：（已撤）两版 §3 比较表结构 ----------
// 所有者裁定删除 README §3 同业对比表（2026-12-23）；本检查随表一并撤除，不再对不存在的表做断言。
// 后续编号（检查 4 · 5 · 5b · 7 · 8 · 9）保持不变，避免跨文件引用错位；本文件无编号 6。

// ---------- 检查 5：README 仓状态段列举的目录真实存在 ----------
// README 宣称「九个目录全部就位」并逐一列出；把这句从自述变成可机器核的断言。
// 只取反引号内以 `/` 结尾、且形如顶层目录名的词元——形态确定，不做路径猜测。
// 锚防线：`## 5.` 节标题改名则切片为空串，零检查零命中即静默休眠——补「节存在」断言，空串即红。
for (const doc of ['README.md', 'README_CN.md']) {
  const p = join(root, doc)
  const state = text(p).split('## 5.')[1] ?? ''
  if (state === '') { add(p, 0, `${doc} 无 '## 5.' 仓状态节（检查 5 锚失效）`); continue }
  for (const m of state.matchAll(/`([\w.-]+)\//g)) {
    const d = join(root, m[1])
    if (!existsSync(d) || !readdirSync(d, { withFileTypes: true }).some((e) => e.isDirectory() || e.isFile())) {
      add(p, 0, `${doc} 仓状态列举目录 ${m[1]}/ 不存在或为空`)
    }
  }
}

// ---------- 检查 5b：README 宣称的顶层目录数 == 实扫顶层目录数（遗漏 / 多列即红）----------
// 实扫顶层目录（跳 .git 内部、node_modules 依赖与 .fdeing/.ratchet/.workbuddy 运行态残留；
// .github 是仓内件，计入）；宣称数与实数不符即报，漏列一个顶层目录会让实数比宣称多，多列反之。
const SKIP_ROOT_DIRS = new Set(['.git', 'node_modules', '.fdeing', '.ratchet', '.workbuddy'])
// 顶层目录实扫：目录软链跟随（statSync 判目录），断链跳过；跳运行态残留目录，.github 计入。
// 顶层清单按名字条目对账：真实目录直接计入；软链目标用 linkSeen 去重（两个软链指向同一真实目录只计一次），
// 指向已计真实目录的软链仍是独立顶层名字，不据此去重；单层 readdir 不递归，自指环不致死循环。
const rootDirs = []
const linkSeen = new Set()
for (const e of readdirSync(root, { withFileTypes: true })) {
  if (SKIP_ROOT_DIRS.has(e.name)) continue
  const p = join(root, e.name)
  let isDir = e.isDirectory()
  if (e.isSymbolicLink()) {
    let real
    try { isDir = statSync(p).isDirectory(); real = realpathSync(p) }
    catch { continue } // 断链软链跳过
    if (!isDir) continue
    if (linkSeen.has(real)) continue // 重复软链目标去重
    linkSeen.add(real)
  } else if (!isDir) continue
  rootDirs.push(e.name)
}
rootDirs.sort()
const EN_NUM_WORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }
const parseDeclDirs = (doc, state) => {
  const m = doc === 'README.md'
    ? state.match(/(Nine|nine|\d+)\s+top-level\s+directories/)
    : state.match(/([一二三四五六七八九十]+|\d+)\s*个目录/)
  if (!m) return undefined
  if (/^\d+$/.test(m[1])) return Number(m[1])
  return doc === 'README.md' ? EN_NUM_WORD[m[1].toLowerCase()] : cnDigits(m[1])
}
for (const doc of ['README.md', 'README_CN.md']) {
  const p = join(root, doc)
  const state = text(p).split('## 5.')[1] ?? ''
  if (state === '') continue
  const declared = parseDeclDirs(doc, state)
  if (declared === undefined || Number.isNaN(declared)) {
    add(p, 0, `${doc} 顶层目录数断言缺失（检查 5b 锚失效）`)
  } else if (declared !== rootDirs.length) {
    add(p, 0, `${doc} 顶层目录数写 ${declared}，实扫 ${rootDirs.length}（${rootDirs.join(' / ')}）`)
  }
}

// ---------- 检查 4：changelog 里的 commit hash ----------
let gitOk = true
let shallow = false
try {
  execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' })
  shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
    cwd: root,
    encoding: 'utf8',
  }).trim() === 'true'
} catch {
  gitOk = false
}
// 浅克隆只带最新一次提交，历史 hash 查不到是「没拉到」而不是「不存在」。
// A shallow clone cannot tell "absent" from "not fetched": count it as not-measured.
// 无 git 环境同理：commit 锚一项都未查，不得混进「OK」——记为未查并按 unmeasured 口径 rc=1。
let unmeasured = 0
const unmeasuredWhy = []
if (gitOk) {
  for (const f of files.filter((p) => relative(root, p).startsWith('changelog/'))) {
    for (const m of text(f).matchAll(/`([0-9a-f]{7,40})`/g)) {
      try {
        execFileSync('git', ['cat-file', '-e', `${m[1]}^{commit}`], { cwd: root, stdio: 'ignore' })
      } catch {
        if (shallow) { unmeasured++; continue }
        add(f, 0, `commit ${m[1]} 在本仓不存在`)
      }
    }
  }
} else {
  unmeasured += 1
  unmeasuredWhy.push('commit 锚（无 git 环境，未查）')
}
if (gitOk && unmeasured > 0) unmeasuredWhy.push(`浅克隆：${unmeasured} 个提交号无法验证（需要的用 fetch-depth: 0 取全历史）`)

// ---------- 检查 7：核心计数防线 ----------
// 「六个状态」「六状态表」「篇数/卡数」是流程骨架数字，正文漂移即错——与 ls 实数对账。
// sop/flow.md 九件并入 handbook/02-loop.md，锚随正本迁移（六状态表在 §2）。
{
  const flow = text(join(root, 'handbook/02-loop.md'))
  if (!flow.includes('六个状态')) add(join(root, 'handbook/02-loop.md'), 0, `「六个状态」字面缺失（检查 7 锚失效）`)
  const stateSection = (flow.split('## 2. 状态机与轮次')[1] ?? '').split(/^## /m)[0] ?? ''
  // 六状态表 = 该节第一个表块（「| 状态」表头起，连续表行止）
  const lines = stateSection.split('\n')
  const start = lines.findIndex((l) => l.trim().startsWith('| 状态'))
  let end = start
  while (end >= 0 && end < lines.length && lines[end].startsWith('|')) end++
  const stateRows = start < 0 ? [] : lines.slice(start + 2, end)
  // 表头 + 分隔行已被滤掉，剩的应是 6 行数据
  if (stateRows.length !== 6) add(join(root, 'handbook/02-loop.md'), 0, `六状态表数据行 ${stateRows.length} ≠ 6（表被增删或锚 '## 2. 状态机与轮次' 失效）`)
  // templates 计数扩到全文件递归（点文件、子目录内件均计入；仅排 .DS_Store 类系统垃圾）：
  // 非 .md 杂物无论在根层、点文件还是子目录内，诱饵都被实数对账抓住。
  const tplCount = countAllFiles(join(root, 'templates')).length
  const hbCount = readdirSync(join(root, 'handbook')).filter((f) => f.endsWith('.md')).length
  const enState = text(join(root, 'README.md')).split('## 5.')[1] ?? ''
  const cnState = text(join(root, 'README_CN.md')).split('## 5.')[1] ?? ''
  const mEn = enState.match(/`templates\/` \((\d+)\)/)
  const mEnHb = enState.match(/`handbook\/` \((\d+) chapters/)
  // README_CN 两处计数：字面为「（N 个文件」「N 篇」——旧锚写「N 张卡」「N 章」长期 null 即静默休眠；
  //   新锚失配（字面改写 / 节被删）同样即红，与 EN 分支同款，不静默。
  const mCnTpl = cnState.match(/templates\/`（(\d+) 个文件/)
  const cnNum = (zh) => zh === undefined ? undefined : (Number(zh) || cnDigits(zh))
  const mCnHb = cnState.match(/handbook\/`（([一二三四五六七八九十]+)篇/)
  if (mEn && Number(mEn[1]) !== tplCount) add(join(root, 'README.md'), 0, `templates 卡数 EN 写 ${mEn[1]}，实数 ${tplCount}`)
  if (!mEn) add(join(root, 'README.md'), 0, `templates 卡数断言缺失（检查 7 锚 'templates/ (N)' 失效）`)
  if (mEnHb && Number(mEnHb[1]) !== hbCount) add(join(root, 'README.md'), 0, `handbook 章数 EN 写 ${mEnHb[1]}，实数 ${hbCount}`)
  if (!mEnHb) add(join(root, 'README.md'), 0, `handbook 章数断言缺失（检查 7 锚 '(N chapters)' 失效）`)
  if (mCnTpl && Number(mCnTpl[1]) !== tplCount) add(join(root, 'README_CN.md'), 0, `templates 文件数 CN 写 ${mCnTpl[1]}，实数 ${tplCount}`)
  if (!mCnTpl) add(join(root, 'README_CN.md'), 0, `templates 文件数断言缺失（检查 7 锚 'templates/（N 个文件' 失效）`)
  if (mCnHb && cnNum(mCnHb[1]) !== hbCount) add(join(root, 'README_CN.md'), 0, `handbook 篇数 CN 写 ${mCnHb[1]}，实数 ${hbCount}`)
  if (!mCnHb) add(join(root, 'README_CN.md'), 0, `handbook 篇数断言缺失（检查 7 锚 'handbook/（N篇）' 失效）`)
}

// ---------- 检查 9：手册地图篇数（00-plan §3 / AGENTS §5）与 handbook/ 实数对账 ----------
// 检查 7 只核 README 两版的章数，00-plan「N 篇各回答一个问题」与 AGENTS「N 篇导航」是手册地图正本，新增一篇（02-loop-runtime）
// 而漏改即门禁盲区。两处都写中文数字，用检查 7 同款 cnDigits 解析（含十几位）；锚失效（字面缺失）同样即红，不静默休眠。
{
  const hbFiles = readdirSync(join(root, 'handbook')).filter((f) => f.endsWith('.md'))
  const hbTotal = hbFiles.length
  // 解析值 = 阿拉伯数字优先，否则中文数字；比较须整段括起来，避免 `||` 短路先于 `!==` 生效（阿拉伯输入校验被跳过）。
  const parseNum = (z) => Number(z) || cnDigits(z)
  const plan = text(join(root, 'handbook/00-plan.md'))
  const planSec3 = (plan.split('## 3. 手册地图')[1] ?? '').split(/^## /m)[0] ?? ''
  const mPlan = planSec3.match(/^([一二三四五六七八九十]+|\d+)篇各回答一个问题/m)
  if (!planSec3) add(join(root, 'handbook/00-plan.md'), 0, `无 '## 3. 手册地图' 节（检查 9 锚失效）`)
  else if (!mPlan) add(join(root, 'handbook/00-plan.md'), 0, `§3 无「N篇各回答一个问题」字面（检查 9 锚失效）`)
  else if (parseNum(mPlan[1]) !== hbTotal) add(join(root, 'handbook/00-plan.md'), 0, `§3 手册地图写 ${mPlan[1]} 篇，handbook/ 实数 ${hbTotal}`)
  const agents = text(join(root, 'AGENTS.md'))
  const mAgents = agents.match(/^## \d+\. ([一二三四五六七八九十]+|\d+)篇导航$/m)
  if (!mAgents) add(join(root, 'AGENTS.md'), 0, `无「N 篇导航」节标题（检查 9 锚失效）`)
  else if (parseNum(mAgents[1]) !== hbTotal) add(join(root, 'AGENTS.md'), 0, `「${mAgents[1]} 篇导航」写 ${parseNum(mAgents[1])}，handbook/ 实数 ${hbTotal}`)
}

// ---------- 检查 8：份数与 changelog 最新读数对账 ----------
// 门禁自己报的份数只有写进 changelog 才留得下痕迹。只报告不回写，等于「增了一件而没人知道」：
// 这里把最新一条 `OK N 份` 当断言，实扫份数与之不符即红——增删 md 必须同批改读数。
// 版本目录按名字取最后一个（v1.0.0 → v1.0.1 换代时自动跟过去，不写死文件名）。
const clDir = join(root, 'changelog')
if (existsSync(clDir)) {
  const verDirs = readdirSync(clDir).filter((d) => /^v\d/u.test(d)).sort()
  const latest = verDirs.at(-1)
  if (latest === undefined) {
    add(clDir, 0, 'changelog 无版本目录（检查 8 锚失效）')
  } else {
    const clFiles = readdirSync(join(clDir, latest)).filter((f) => f.endsWith('.md')).sort()
    const clFile = clFiles.at(-1)
    if (clFile === undefined) {
      add(join(clDir, latest), 0, `${latest} 无 changelog 文件（检查 8 锚失效）`)
    } else {
      const clPath = join(clDir, latest, clFile)
      const hits = [...text(clPath).matchAll(/OK\s+(\d+)\s*份/gu)]
      const last = hits.at(-1)
      if (last === undefined) {
        add(clPath, 0, 'changelog 无 `OK N 份` 读数（检查 8 锚失效或从未记录）')
      } else if (Number(last[1]) !== files.length) {
        add(clPath, 0, `changelog 最新读数 OK ${last[1]} 份 ≠ 实扫 ${files.length} 份（增删件须同批改读数）`)
      }
    }
  }
} else {
  add(clDir, 0, 'changelog 目录不存在（检查 8 锚失效）')
}

// ---------- 检查 10：公开件内部代号扫描 ----------
// `handbook/02-loop.md` §5 第 6 条「内部锚零」写在收口自检里，此前无机械门——靠人眼。
// 只扫判据确定的形态（工单号 / 内部批号的字面家族），不做启发式：单字母 + 数字（`H2` `T1` `Q1`）是
// Markdown 标题级别 / 测试标签 / 三问编号的合法写法，不扫；裸 `R4` 同理（`<R1 / R2 / R3>` 是占位符示例）。
// `F23 · H4` 复合形态里的 H 号只在该形态下算（前面紧跟 F 号 + 间隔号）。
// 归一三步（S2 复核 D2–D6 回修）：① NFKC（全角 ＲＰ２６ → RP26，全角空格 → 普通空格）② 剥零宽（U+200B–200D · U+2060 · U+FEFF）
// ③ 大小写不敏感（`i` 标志）。分隔变体用 ` ?-? ?` 容（`RP 26` / `RP-26` / `RP 26 K 03`）；各族以 `\b` 围边，
// `RFC-3339` / `utf-08` 的 `C-33` / `F-08` 不是独立词不算。
// 扫描面：全部跟踪文件（跳 .git / node_modules 与二进制：含 NUL 头或图片 / 字体 / 归档扩展名），**文件名也扫**；
// 无扩展名件（LICENSE · PATENTS · CODEOWNERS · .gitignore）与 .txt / .html 同在面内。
// 豁免（内部记录与数据字段，按 02-loop.md §5 第 6 条豁免清单）：changelog/ · corpus/ · scripts/neg/ · toy/ledger.json；
// 本文件自豁免——头注与注释要举例说明扫什么，例子本身就是代号字面。
const INTERNAL_CODE = /\bF-?\d{2}\b|\bM\d-S\d?-?R?\d?-?\d{2}\b|\bPOST-S\d ?R?\d?-?\d{2}\b|\bR\d-M\d-R?\d?-?\d{2}(?:-\d)?\b|\bR\d{1,2}-K\d{2}\b|\bRV\d+(?:-K\d+)?|\bR\d{0,2}-0\d\b|\bR\d{1,2}-S\d\b|\bC-\d{2}\b|\bRP ?-? ?\d{2}(?: ?-? ?K ?-? ?\d{2})?\b|\bOD-RAT-\d{2}\b|\bRT-\d{2}\b|\bB-R\d-\d{2}\b|F\d{2} · H\d\b/gi
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g
const normalizeLine = (s) => s.normalize('NFKC').replace(ZERO_WIDTH, '')
const BIN_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.woff', '.woff2', '.ttf', '.otf', '.zip', '.gz', '.tgz', '.tar', '.bz2', '.xz', '.jar', '.class', '.so', '.dylib', '.exe'])
const INTERNAL_SKIP = (rel) => rel.startsWith('changelog/') || rel.startsWith('corpus/') || rel.startsWith('scripts/neg/')
  || rel === 'toy/ledger.json' || rel === 'scripts/check-consistency.mjs'
/** 收集全部非二进制文件（内容 + 文件名都扫）。二进制判法：扩展名黑名单或头 8 KB 含 NUL；读不了的件跳过。 */
function walkPublic(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) { walkPublic(p, out); continue }
    if (!e.isFile()) continue
    const ext = (e.name.match(/\.[^.]+$/) ?? [''])[0].toLowerCase()
    if (BIN_EXT.has(ext)) continue
    let head
    try { head = readFileSync(p).subarray(0, 8192) } catch { continue }
    if (head.includes(0)) continue
    out.push(p)
  }
  return out
}
{
  const loop = text(join(root, 'handbook/02-loop.md'))
  if (!loop.includes('内部锚零')) add(join(root, 'handbook/02-loop.md'), 0, '「内部锚零」字面缺失（检查 10 锚失效）')
  const pubFiles = walkPublic(root)
  if (pubFiles.length < 10) add(root, 0, `公开件实扫仅 ${pubFiles.length} 件（检查 10 锚失效：walk 漏扫）`)
  for (const f of pubFiles) {
    const rel = relative(root, f)
    if (INTERNAL_SKIP(rel)) continue
    // 文件名：归一后同一正则
    const nameHits = normalizeLine(basename(f)).match(INTERNAL_CODE)
    if (nameHits) add(f, 0, `文件名含内部代号 ${[...new Set(nameHits)].join(' / ')}（改名；代号只许住 changelog/）`)
    // 内容：按行归一后匹配
    const lines = text(f).split('\n')
    lines.forEach((raw, i) => {
      const hits = normalizeLine(raw).match(INTERNAL_CODE)
      if (hits) add(f, i + 1, `公开件内部代号 ${[...new Set(hits)].join(' / ')}（读者解析不到；删代号或移入 changelog/）`)
    })
  }
}

// ---------- 检查 11：红队卡异议表头含「状态」列 ----------
// `handbook/02-loop.md` §15.5 终止口径按「未关闭」计数，`templates/issue-log.md` 有「状态」列而红队卡异议表此前没有——
// 计数分母不在可填表头里。表头须恰 7 列且含「状态」；「N 列齐」字面须写「七列齐」（锚失效即红）。
// 数据行同核（S2 附洞 D1 回修）：每张以 `| 编号 |` 起头的表，分隔行与其后全部数据行列数须 = 表头列数；
// 文末另加一张无「状态」列的表同样逐张核（不取首个）；数据行「状态」格非空——空格算空，填值才算填。
{
  const p = join(root, 'templates/red-team-card.md')
  const lines = text(p).split('\n')
  const heads = []
  lines.forEach((l, i) => { if (l.startsWith('| 编号 |')) heads.push(i) })
  if (heads.length === 0) add(p, 0, '异议表头「| 编号 |」缺失（检查 11 锚失效）')
  for (const at of heads) {
    const cols = lines[at].split('|').slice(1, -1).map((c) => c.trim())
    const si = cols.indexOf('状态')
    if (si < 0) add(p, at + 1, `异议表头 ${cols.length} 列无「状态」：${cols.join(' / ')}（§15.5 计数分母须在可填表头里）`)
    else if (cols.length !== 7) add(p, at + 1, `异议表头含「状态」但 ${cols.length} 列 ≠ 7：${cols.join(' / ')}`)
    const sep = lines[at + 1] ?? ''
    const sepCols = sep.split('|').length - 2
    if (!/^\|(---\|)+$/.test(sep) || sepCols !== cols.length) add(p, at + 2, `异议表分隔行列数 ${sepCols} ≠ 表头 ${cols.length}`)
    // 数据行：分隔行之后连续 `|` 起头的行为该表数据行。全空行是模板给填的占位，合法；
    // 已填任一格但「状态」格空才算半填（终止口径数不到它）。
    let r = at + 2
    while (r < lines.length && lines[r].startsWith('|')) {
      const cells = lines[r].split('|').slice(1, -1).map((c) => c.trim())
      if (cells.length !== cols.length) add(p, r + 1, `异议数据行 ${cells.length} 列 ≠ 表头 ${cols.length}`)
      else if (si >= 0 && cells[si] === '' && cells.some((c) => c !== '')) add(p, r + 1, `异议数据行已填他格但「状态」格为空（四值：已改 · 未关闭 · 不成立 · 已知限制）`)
      r++
    }
  }
  if (!lines.some((l) => /^一条异议一行，七列齐/.test(l))) add(p, 0, '「一条异议一行，七列齐」字面缺失（检查 11 锚失效）')
}

// ---------- 输出 / Report ----------
// 浅克隆未测量也是红：门禁 rc=0 必须建立在「全查过」上，「没查到」不得混进通过（CI 已设 fetch-depth: 0 不受影响）。
// 无 git 环境同口径：检查 4 整项未查即红，不静默打 OK。
// errs 明细先于任何早退打出：裸树 / 副本里未测量项之外，已定位到的红项也要可见，不能只留一个 FAIL 总数。
const dumpErrs = () => { for (const e of errs) console.log(`${e.file}${e.line ? ':' + e.line : ''}  ${e.msg}`) }
if (unmeasured > 0) {
  for (const w of unmeasuredWhy) console.log(`not-measured ${w}`)
  console.log(`FAIL ${errs.length + unmeasured} 项 · 扫描 ${files.length} 份`)
  dumpErrs()
  process.exit(1)
}
if (errs.length === 0) {
  console.log(`OK 一致性 ${files.length} 份`)
  process.exit(0)
}
console.log(`FAIL ${errs.length} 项 · 扫描 ${files.length} 份`)
dumpErrs()
process.exit(1)
