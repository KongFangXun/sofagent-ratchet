# 一轮循环 · 运行时契约细则

本篇是 `handbook/02-loop.md` §12「运行时契约」的清单体正本，按五节排列：五条、定序与两档保证、停机与重开、判定（支配 + CI）、replan 定序。
02-loop.md §12 留一行式摘要与指针；判据语义一字不移，只挪正文。跑、审、复算时读本篇对应节；失败形态与错法见 02-loop.md §13。

## 1. 五条

四条必拦缺一即退 2、不出回执——第 2 条是尽力档，无 rc=2 闸（单点有硬超时闸，缺省
min(policy.max_wall_seconds, 600) 秒、`RATCHET_POINT_TIMEOUT` 可覆盖；跨轮只有回执累加的预算闸，挂死批无闸），
其失效形态记 02-loop.md §14「跨轮挂死批无闸」。
另：**尺子故障退出码 `rc=3`**（fail-closed）：内置尺子加载失败或缺少导出（`E-ruler:`），或尺子文件有未提交改动（未传 `--allow-dirty-rulers`），
均退 3 并停跑，不以旧尺继续读数（对应 `tools/ratchet.mjs` 的 `loadBaselineTermsRuler` / `assertRulersClean`）。

1. **污染隔离**：`git worktree`（分支 `ratchet/p<point>`）里跑，基线取 `.ratchet/last_good_sha`，
   首轮取 `plan.base_sha`，**每轮推进**。
2. **进程回收**（尽力，非保证）：spawn 用独立进程组；`reap()` 可传 `scope:'group'` 只收自身进程组，
selftest 用之，多实例同机并行不互杀。
   `run` 路径正常退出以 `spawn(detached)` + await exit 回收；**单点超时与 SIGINT/SIGTERM 钩子两处调 `reap(scope:'group')`** 收自身进程组。
   `kill -TERM -$pgid` + 同 uid 两轮轮询（200ms）为 `reap()` 的备用能力，`scope:'uid'` 补刀无生产调用方（selftest 用 `'group'`）。
   单点硬超时缺省 min(policy.max_wall_seconds, 600) 秒，`RATCHET_POINT_TIMEOUT` 覆盖；

   超时落 `rejects/<point>.json` 退 2，`loop` 记 failed 续跑、批末 0。
   跨轮墙钟只看预算：每轮 `cost.wall_seconds` 累加 ≥ `policy.max_wall_seconds`
   即写 `stopped/wall` 不进下一轮；无回执的挂死批不累加、无超时无 kill，整批挂死即卡死。归容器 / cgroup（02-loop.md §14）。

   墙钟是下界估计；强制预算只有 `max_rounds`（轮数由 ratchet 自己数）。
3. **基线三查**：`git diff --name-only --no-renames <base>...HEAD` + `git status --porcelain` +
   `git ls-files --others --exclude-standard`；并集须全在 `plan.target` 内，越界整轮作废。
4. **越界即拒、不还原**：回流只搬干净 commit；要合法就把路径写进 `plan.target`。
5. **宪法与尺子**：`plan.json` / `frontier.json` 两处 hash 跑前跑后比；内置尺 `items_sha256` 为 `tools/check-assert.mjs` 文件内容 sha256、
   `scorer_sha256` 为 `tools/check-terms.mjs` 文件内容 sha256（两者各自计算、一般不等）；external 尺两 hash 才相等，均为入口
   `git rev-parse <commit>:<ruler-path>` blob id 的 sha256。签发前对副本树内尺子本体重算比对，verify 对 candidate 内尺子比。
   external 尺子须 tracked；伪内容必伪 hash，伪造须写 `.git`，归 02-loop.md §14 第三条档。

## 2. 定序与两档保证

**定序**：snapshot → worktree add → spawn(detached) → await exit → 三查 → 验尺子 → exec 判分 →
再验 → 比宪法 → 写回执 → cherry-pick 回流 → 推进 `last_good_sha`。

**两档保证**：重放 · 空 diff/`delta` 全零 · 改 `items` · 改目标外文件 · 改宪法 · external 尺子 blob 不符 · 候选树读数与回执不符 · 伪档案抹支配者 ·
拒签留痕删/塞/伪造（首批与零回执前序批均核 `rejects/` 实物，分型核树锚不实不计）· 停机态再调 loop/run/replan（三入口不放行）= **必拦**；
后台活逃逸 · 写 `.git` 改对象读数（`git replace`）/ 改 ref / 直写主树 · state-dir 手改（见下「停机与重开」）= **依赖调用方**（uid / 容器 / 只读挂载），
写进已知限制，不参与记分卡。

**闸编号表**（`tools/ratchet.mjs` `verify()` 注释里的 ①–⑬；编号是代码定位符，非执行序——表按编号序，执行序见 `verify()` 注释；正文引「verify ⑬」即查此表）：

| 号 | 闸 | 核什么 |
|---|---|---|
| ① | 篡改 items | 回执 `ruler.items` 与 `plan.ruler.items_sha256` 不符即判废 |
| ② | 篡改 ruler | 回执 `ruler.scorer` 与 `plan.ruler.scorer_sha256` 不符即判废 |
| ③ | gap 重算 | `dominated_by` 与支配者按前沿档案重算（box 合成支配者并入），集合不等即废 |
| ④ | delta 全零 | `delta` 逐维全零的回执与「非空闸」互斥，存在即废 |
| ⑤ | 链背书 | `--chain` 给出时，回执 hash 须在 `chain.txt` 中；不在即重放或断链 |
| ⑥ | at 区间 | `at` 须可解析且不晚于 verify 当刻；超前即伪造 |
| ⑦ | change 非空 | `change` 为空的回执不该存在 |
| ⑧ | claim 与读数一致 | `claim` 的升降叙述与 `delta` 符号矛盾即判废 |
| ⑨ | measured_states 复算 | 回执 `measured_states` 与尺子现算逐维比（候选树可用时转 ⑯ 口径） |
| ⑩ | ci 三方一致 | `pool_size<2` ⇔ `kind=none` ⇔ `authority=local`，任一分叉即拒 |
| ⑪ | CI 复算 | 读回执 `ci.seed`，同 seed 重放 bootstrap，与 `delta.<dim>.ci95` 逐维比 |
| ⑫ | verdict 重算 | 复用 `judge()` 按支配 > frontier 推应然判决，≠ 回执即拒 |
| ⑬ | replan 留痕 | `--replan` 给出时核 `plan_hash_after` · `receipts_read` 实物与 hash · 集合相等 · `new_points` deep equal · `archived_points` 结构与链式真值 |

另有 ⑭–⑱ 五闸在 `verify()` 内无独立编号入口、按同一注释体命名（external 尺子篡改 · 候选树现算 · 候选树读数 · 父树隐藏支配者 · 尺子现算），正文不单独引用，读码即得。
⑱ 与 `base_sha` 同根：plan init 与 verify 都取 `--repo` 目标仓（缺省即 cwd / 本仓）的对象库，不另换根。
verify 默认 `--strict-ruler`：`not-measured` 收紧为判废（rc≠0），candidate 须与 plan 同仓（同一对象库）；本地排查可 `--no-strict-ruler`。
跨克隆候选（candidate 不在目标仓对象库）量不出时，`--no-strict-ruler` 下 ⑱ 记 not-measured 不判废，
但须明示「尺子变更不受此闸保护」，并在 verify 末行记 `ruler_gate: not-measured`——不留静默绿。

## 3. 停机与重开

- 停机值枚举（以 `frontier.schema.json` `stop_reason` 为准）：`stale` / `regress` / `undecidable` / `rounds`（计数器阈）、
  `wall` / `noop`（loop 层）、`exit`（至终）、`ledger_changed`（台账变更）、`hang`（看门狗判死）。达阈即写 `plan_status` + `stop_reason`。
  `stale` 的「有进步」对前沿各维最优算（`archive` = P0 + 前沿点，按 `dir` 取最优），不对直接基线算——前沿推进后劣于前沿但优于 P0 的候选照计 stale。
- `stale` 兼计两种无进步：签 dominated 回执的轮（runOnce）+1、判 frontier 归 0；replan 时本批零回执且留痕含 noop / dup_of（候选树锚核过）亦 +1，有回执的批不动，
留痕全为故障型（runner_failed / out_of_scope / degenerate / already_issued）不动。
  连续 `stop_after_stale` 次即 `stopped/stale`——零回执那条的语义是「搜索无产出」，不是「已最优」；ratchet 记前沿不求解。
- 停机入口闸：`stopped` / `blocked` 态下 `loop` 直接返回（rc=0）、`run` / `replan` 拒（rc=2），不建副本、不落留痕、不换 plan；`exhausted` 不拦。
  闸按字面比较：`running` / `exhausted` 放行，`stopped` / `blocked` 拦，缺失视同 `running` 放行；**非四合法值（含 `[]`、`true`、`null`、数字、大小写变体）
一律 rc=2 拒**，防手改非法值后被空转闸洗回 running。
- 重开唯一入口 `reopen --state-dir <d> --by <谁> --reason <为什么>`（停机态→running；原子清 `counters`+改回 running+落 `reopen-<n>.json`）。
**前提是首点被支配且无一维变好**；首点若为 noop（worktree 无新 commit），loop 翻回 running 跑完整批，不算一圈——半步重开（只改 plan_status 未清 counters）
遇到 noop 首点会跑完一批才停，status 与 archive 中间态不一致：首张回执按计数器重推写回 stopped 后 loop 即 break，同批剩余点不跑，streak 不归零。
首点若判 frontier 则不是绕一圈而是真正重开——`stale` 归 0（`regress` / `undecidable` 不动），三点全签、状态回 running；重开前核 `regress` 余量，
不足一张劣回执即等于没重开。只清 `counters` 三入口照拦（闸只读 `plan_status` 字面）。
  删 `frontier.json` 等价全新循环：`ensureMinimalFrontier` 重建时前沿与 baseline 一并重置。重开不改动历史回执与留痕。

## 4. 判定（支配 + CI）

- 支配 = `judge()` 三条件：候选对档案各点（档案含 P0 基线点，任何轮次同式）逐维归一（`down` 维取负）后，全维不差且任一维严格优即为支配者；
  `gap` = 支配者目标值 − 被支配者目标值按 `dir` 归一。
- 判决只有 `dominated` / `frontier` 两值（`undecidable` 由 replan 接管，`degenerate` 由删减闸出）。
- box 先于支配：任一维读数落在 `dims[].box` 外即判 `dominated`，与被谁支配无关——`judge` 只比「比基线好」，
  某维涨出上界在 `judge` 眼里是变好，在 box 眼里是违约。出框点签回执、不回流（与 dominated 同路径）；
  `dominated_by` 首条是合成支配者 `box:<dim>`，`gap` = 读数 − 所越边界（下界出框为负、上界出框为正），真支配者随后照记；verify 同式重算。
  box 缺省 `[0, Number.MAX_SAFE_INTEGER]`（即「人未定上界」）；内置尺子三维（assert / length / terms）是计数型，写 `[0,1]` 会把所有正常点判出框。
  非数组 / 长度不足视同无闸，不因 plan 未填而拒。
- CI = bootstrap95 跨点重采样：样本池 = 前沿非支配点各自对**直接基线**（`plan.base_sha`）的逐维差，
  基线点自身差值恒 0 不入池；有放回抽 n 个取均值重复 2000 次，取 2.5% / 97.5% 分位。
- `seed` = `sha256(point + '\n' + candidate)` 前 8 字节（16 hex），verify 同式重放复算。
- 池 <2 或该维池全零 → `ci95: null`（无信息不是含零）；区间落 `delta.<dim>.ci95: [low, high]`。
- `ci.pool_size` = 签发时池大小；`ci.frontier_hash` = 签发时 `frontier.json` 的 sha256（首轮无档案为 null）。
- verify 据此拒「拿后来档案验旧回执」。

## 5. replan 定序

- 仅在 `loop` 返回后调用；拒条件 = 本批有结论（回执 ∪ `rejects/` 拒签留痕）< `min(points.length, max_points)`。
- 本批 = `plan.points` 的 id 集合；回执以 `receipts/<id>.json` 实物计。
- 读前沿 + 回执 → 新 `plan.json` = 原 plan 浅拷贝**只换 `points`**，覆盖原路径。
- 新点数 = `min(max_points, 12)`，按前沿缺口维机器生成；`id` 为 `r<批号n>-<i>`，跳过 archived 已有 id。
- `epoch` / `base_sha` / `dims` / `ruler` / `runner` / `policy` 六项逐字节不动。
- 留痕 `<state-dir>/replan-<n>.json`（`wx` 独占；批号 n = 已有 `replan-*.json` 实物数，与 `counters.rounds` 解耦，
全空转批也单调递增）+ `replan.json` 最新副本。
  **每调一次 replan 多一个文件，批号恒递增，`wx` 独占闸对「同批二次 replan」不触发**——它只拦「批号被并发占用」；同批二次 replan 的防线不在 `wx`，
在 `verify --replan` 的 plan_hash 链（plan_hash 链核）。
  写入定序：正本 → 副本 → `frontier.json` → `plan.json`；正本 `wx` 拒则后三者一个字节不写。state-dir 不得并发调 `replan` / `loop`——
state-dir 写点走同目录 tmp + fsync + rename，并发读不到半写件；SIGKILL 在 rename 前会留 `.tmp-*`，下次写同路径时清（正本 `wx` 直写不经此路径）。

  记 `inputs` / `new_points` / `receipts_read` / `archived_points` / `rejected_points` / `plan_hash_before` /
 `plan_hash_after` / `at`。`inputs[]` 逐张带 `delta` / `dominated_by`（研究记忆：与回执实物逐字相等；schema 层 optional，
verify ⑬②（本篇 §2 表）对实物核：`dominated` 条目要求两键必在）。同批把证伪维集（dominated 点 `delta<0` 的维）落 `frontier.json.falsified_dims`——
 `frontierGapHint` 四处调用（replan · run 注入 `RATCHET_GAP_DIM` · status · next.md）同源读它选下一维，证伪方向不再派；全证伪则不排除。
- 本批「有结论」= 回执 ∪ `rejects/` 留痕（noop / runner_failed / out_of_scope / degenerate / already_issued / dup_of / 已含点七形态同待遇）；
只认回执时全拒签批永拒。
- 每张 `rejects/<id>.json` 落 `candidate` + `tree` 锚；replan 计 `stale` 前现算候选树比对，不实不计。
- `verify --replan <path>`（须配 `--chain`）核：`plan_hash_after` 对当前 plan · `receipts_read`对 `receipts/` 实物 ·
  `receipts_read` 集 = `inputs` 集 · `new_points` = `plan.points` · 前后批 id 不重合 · 前序链逐层递归到首批 · 本批有结论点 = 回执 ∪ rejects 实物。
- 递归每层核：`new_points` 接 `archived_points` + `plan_hash` 链 + 前序 inputs 锚实物（零回执批改核其 rejects 实物）+ 本批回执点双向归位；孤批即拒。
