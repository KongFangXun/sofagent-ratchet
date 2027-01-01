# 自用本体对象件：五个东西

按 `templates/objects.md` 的节序裁：候选表 · 属性表 · 系统绑定表 · 状态表 · 当前状态 · 关系表。
空表在 `templates/objects.md`，本件只放实例；当前状态与占位符两节为实例特有，空表无。

## 1. 用法

一个对象一节，列名不许改。判断前只读第 6 节「当前状态」五行；改状态走 `actions`，不手改。
本实例不省列：模板七张表逐列填齐——省任何一列，七门（清单见 `ontology/README.md` §5）就读不出判据载体列（省列口径见 `ontology/README.md` §4）。
运行态（`plan.json` · `frontier.json` · `receipts/`）住 `--state-dir`，缺省仓外 `<仓同级>/.ratchet/<仓名>/`，不入仓。

## 2. 对象候选表

| 候选名称 | 业务定义 | 真实实例 | 来源系统 | 状态与动作 | 负责人 |
|---|---|---|---|---|---|
| plan | 一轮循环的目标卡：dims · points · ruler · runner · policy，落 `plan.json`；运行态由 `frontier.json.plan_status` 承载（running / stopped / blocked / exhausted 四值） | `plan init --dims assert` 出的骨架 | `tools/ratchet.mjs` 写 `--state-dir/plan.json`；`plan_status` 写 `frontier.json` | 在跑 · 停机 · 穷尽 / plan init · run · loop · replan | 维护者 |
| 前沿 | 当前各维最优点的档案 `frontier.json`，含 baseline · points · dominated · counters · plan_status | `ensureMinimalFrontier` 建的最小档案 | `tools/ratchet.mjs` 写 `--state-dir/frontier.json` | 初始 · 推进 / run · loop · replan（status 只读，缺档案即 rc=2） | 维护者 |
| 回执 | 一个点跑完的判定记录 `receipts/<id>.json`，带 verdict · delta · ci · ruler | `toy/run-record.md` 记录的一圈 | `tools/ratchet.mjs` 写 `--state-dir/receipts/` | 待判 · 已判 / run · verify | 维护者 |
| 裁决 | verify 对一张回执的第三方复算结论，只读不改 | `verify --plan --receipt --frontier` 的输出 | `tools/ratchet.mjs` verify 的 stdout | 合规 · 作废 / verify | 审查方 |
| 维 | plan 里的一根坐标轴 `dims[].id`，有方向 `dir` 与范围盒 `box` | `--dims assert,length,terms` 三维 | `plan.json` 的 `dims[]` | 未证伪 · 已证伪 / plan init · replan | 维护者 |

## 3. 属性表

| 对象 | 属性名 | 类别 | 含义 | 来源与刷新 | 负责人 |
|---|---|---|---|---|---|
| plan | plan_hash | 身份 | `plan.json` 字节的 sha256，replan 链核的锚 | plan init 写一次 · replan 后重算 | 维护者 |
| plan | plan_status | 决策 | running / exhausted / stopped / blocked 四值，由 deriveStop 按 counters 推 | 每张回执按计数器重推 | 维护者 |
| 前沿 | counters | 决策 | stale · regress · undecidable · rounds 四计数器 | 每圈按判定写回 | 维护者 |
| 前沿 | falsified_dims | 决策 | dominated 点 `delta<0` 的维集，选维时不再派 | 每次 replan | 维护者 |
| 回执 | verdict | 决策 | dominated / frontier 两值，由 judge 按支配 + CI 判 | run 签发时写 | 维护者 |
| 回执 | ci.frontier_hash | 身份 | 签发时 `frontier.json` 的 sha256（首轮 null） | run 签发时快照 | 维护者 |
| 维 | box | 身份 | `[下界, 上界]`，出框即判 dominated | plan init 写 | 维护者 |

## 4. 系统绑定表

本仓不接外部业务系统：对象全部取自本仓 runtime 产物与 `toy/`，没有 HTTP 端点可绑（toy 的 OpenAI 兼容端点归演示，不是本体对象），故本表只有占位行。
有外部系统时才逐行填端点与外部主键（空表见 `templates/objects.md` 第 6 节）。

| 本体对象ID | 来源系统 | 取数端点 | 外部主键 | 字段映射 | 刷新方式 |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

## 5. 状态表

| 对象 | 状态 | 谁能改到这一状态 | 改完写回哪 | 能否回退 |
|---|---|---|---|---|
| plan | 在跑 | 首次 run / loop 建 frontier 时落 running（初始态）；loop 非停机非穷尽分支亦产出在跑 | `frontier.json` 的 `plan_status` | 可停机 |
| plan | 停机 | run / loop / replan 三入口按计数器或 stale / regress / undecidable 达阈产出停机（stopped / blocked） | `frontier.json` 的 `plan_status` | 重开唯一入口 `reopen --by <谁> --reason <为什么>`（手改半态 rc=4 拒） |
| plan | 穷尽 | loop 在 rounds 达 `max_rounds` 时产出穷尽（exhausted） | `frontier.json` 的 `plan_status` | 不拦 loop，replan 换 points 后续跑 |
| 前沿 | 初始 | run · loop 首次调 `ensureMinimalFrontier` 建档案（初始态）；status 不建，缺档案即 rc=2 | `frontier.json` | — |
| 前沿 | 推进 | run 判 frontier 产出推进；replan 换 points 产出推进 | `frontier.json` | 不删档案不可回退 |
| 回执 | 待判 | runner 跑完写出回执（初始态） | `receipts/<id>.json` | 可被 verify 作废 |
| 回执 | 已判 | run 签发产出已判 | `receipts/<id>.json` 与 `frontier.json` | 不可回退，只能 verify 作废 |
| 裁决 | 合规 | verify 复算通过产出合规 | stdout 与 rc=0 | 不可回退，只能重验 |
| 裁决 | 作废 | verify 复算不过产出作废（篡改 items / ruler / gap / ci / verdict 即判废） | stdout 与 rc≠0 | 不可回退，只能重跑该点 |
| 维 | 未证伪 | plan init 定维（初始态） | `plan.json` 的 `dims[]` | — |
| 维 | 已证伪 | replan 产出已证伪（dominated 点 `delta<0` 的维落 `falsified_dims`） | `frontier.json` | 全证伪时不排除 |

## 6. 当前状态

- **plan `plan.json`**：在跑（`plan init --dims assert` 骨架可出；`plan_status` 住 frontier，首圈才落）
- **前沿 `frontier.json`**：初始（`toy/` 演示可建最小档案；仓根无 state-dir）
- **回执 `receipts/`**：待判（演示一圈可出回执；真实点未跑）
- **裁决**：尚无（verify 只读复算、无持久件；首张回执复算后落「合规」或「作废」）
- **维 `dims[]`**：未证伪（`assert · length · terms` 三维可定；`falsified_dims` 为空）

## 7. 关系表

| 关系名 | 从 | 到 | 含义 | 是否双向可查 | 谁维护 |
|---|---|---|---|---|---|
| 留痕 | plan | 回执 | 一张回执属于哪个 plan 版本（`plan_hash` 锚） | 是（plan 查回执、回执查 plan 都要） | 维护者 |
| 归属 | 前沿 | plan | 前沿档案跟着 plan 走，换 plan 等价全新循环 | 是 | 维护者 |
| 复算 | 裁决 | 回执 | 一份裁决对应一张回执 | 否（回执不反查裁决） | 审查方 |
| 证伪 | 维 | 前沿 | 一根维的证伪状态落前沿档案 | 是 | 维护者 |
| 推进 | 回执 | 前沿 | 判 frontier 的回执推进前沿 | 否（前沿不反查回执） | 维护者 |

## 8. 占位符

本件不放空表：空表在 `templates/objects.md`（「示例：plan」行删掉即可）。要的「占位符」问的是「能不能拿到可复制的空骨架」，答案在那里，不在这里放第二份。

## 9. 反例

- **把运行时契约抄进属性表**：两处正本，改一处必漏一处；属性表只准写属性名与出处。
- **手改「当前状态」**：状态只能由 `actions` 推进；手改 `plan_status` 绕一圈，半步重开会跑完一批才停。
- **把实质写进「裁决」**：裁决是 verify 的复算结论，不是「我觉得这张回执可信」。
- **省列不登记**：模板允许省列，但省了要在本目录 `ontology/README.md` §4 逐条写明；本实例一列未省。
