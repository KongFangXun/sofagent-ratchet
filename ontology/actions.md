# 自用本体动作件：十个动作

按 `templates/actions.md` 的节序裁：用法 · 动作表 · 全局约束 · 占位符 · 反例。空表在 `templates/actions.md`。

## 1. 用法

一条动作一行。`when` 写准入条件，效果写「改什么并写回哪」。核心六个动作即 `tools/ratchet.mjs` 的六命令：
`plan init` · `run` · `status` · `loop` · `verify` · `replan`。`status` 作用对象是前沿：只读档案、推态不改对象。
登记扩展四个核验命令（`exit-check` · `reopen` · `report` · `ledger lint`）见 §2 末小节：`report` · `ledger lint` 只读；
`exit-check` 结局 `exit` / `ledger_changed` 才写 frontier，`reopen` 留痕重开改 counters 与 `plan_status`。
效果列必须写出**目标状态名**：写「推进一圈」这类相对说法，门 3（状态有主）与门 4（写有归宿）都读不出它改了哪一档（门清单见 `README.md` §5；校验器在仓外，单独克隆本仓时人工判读）。

## 2. 动作表

| 动作 | 作用对象 | when | 效果（改什么并写回哪） | 谁有权批 | 出错谁兜 |
|---|---|---|---|---|---|
| plan init | plan | `--dims` 给了，或 `--from-card` 读了目标卡，或 `--from-ledger` 读了台账；external 尺子须 tracked | 只写骨架：`plan.json` 落盘；维状态改为未证伪；plan 状态在首圈建 frontier 时才落，本动作不写 frontier | 维护者 | 三者皆缺即 rc=2；尺子不 tracked 即 rc=2 |
| run | 回执 | plan 在跑，runner 与尺子在本仓，宪法闸过；首轮无 frontier 档案时先建最小档案 | 回执状态改为已判；前沿状态改为初始 / 推进；计数器达阈即改停机 / 穷尽；写回 `receipts/<id>.json` 与 `frontier.json`（首轮落初始、续轮落推进） | 维护者 | 两档保证：四条必拦缺一即 rc=2 不出回执，进程回收属尽力档无退 2 闸（见 `02-loop-runtime.md` §1–§2） |
| status | 前沿 | `--state-dir` 可读 | 只读前沿档案：按 counters 重推 plan_status 与 next_action，不改任何对象、不建档案 | 任何调用方 | 无 plan 无 frontier 即 rc=2；有 plan 无 frontier 用默认态出 JSON |
| loop | plan | plan 在跑或穷尽，停机态直接返回 rc=0；stale / regress / undecidable 达阈走停机分支，rounds 达 max 走穷尽分支 | plan状态改为停机；plan状态改为穷尽；plan状态改为在跑；写回 `frontier.json` 的 `plan_status`（三分支各落一态） | 维护者 | 累加回执 wall 超 `max_wall_seconds` 即停 |
| verify | 裁决 | `--plan` · `--receipt` · `--frontier` 三件齐；`--replan` 须配 `--chain` | 裁决状态改为合规；裁决状态改为作废；写回 stdout 与 rc | 审查方 | 篡改 items / ruler / gap / ci / verdict 即判废 |
| replan | 维 | 一批跑满：本批有结论（回执 ∪ `rejects/` 拒签留痕）≥ min(points, max_points)；dominated 点 `delta<0` 的维落证伪 | 维状态改为已证伪；前沿状态改为推进；写回 `falsified_dims` · 新 `plan.json` · 正本 `replan-<n>.json`（`wx` 独占）· 副本 `replan.json` | 维护者 | 一批未跑满即拒；`wx` 拒则后三者一字节不写 |

十个动作与五个对象一一对得上：plan 有 plan init · loop，回执有 run，裁决有 verify，
前沿有 status（只读推态）与 run（首轮建档），维有 replan（选维与证伪）。`when` 合起来覆盖全部情形：三者皆缺不建 plan，不在跑不 run，三件不齐不 verify，一批未满不 replan。

### 只读 / 核验动作（登记扩展四命令）

下列命令不改量读数，只做核验、回放或留痕重开（`exit-check` 结局 `exit` / `ledger_changed` 与 `reopen` 会写 frontier 状态）；
退出码常量在 `tools/lib/ledger.mjs` 的 `EXIT`（0 过 · 2 用法错 · 3 闸拦 · 4 拒办）。

| 动作 | 作用对象 | when | 效果（改什么并写回哪） | 谁有权批 | 出错谁兜 |
|---|---|---|---|---|---|
| exit-check | 台账 / 前沿 | `--plan` 给了；台账在 state-dir 或 `--ledger` | 三判据只读核验：sha 一致 · 树与读数对上 · 读数未被挑选；结局 `exit` 才写 frontier `stopped/exit`，判据 1 sha 不符落 `blocked/ledger_changed`（rc=3，不放行），`not_met` 不翻态，`refused` 不写 frontier；`exit-report.json` 始终留痕 | 审查方 | 台账 / plan 不可信即 rc=4 拒绝；未达清单 rc=3 闸红 |
| reopen | 留痕 | 既有 stopped/blocked；`--by` · `--reason` 两必填 | 原子三动作：清 `counters`、`plan_status` 改回 running、落独占正本 `reopen-<n>.json`（谁 / 为什么 / 前态）；不自动回滚读数 | 维护者 | 缺两必填 rc=2；非停机态或手改半态即 rc=4；既有留痕不覆盖 |
| report | 台账 | state-dir 可读 | 只读台账回放：RP 三指标聚合（completion / deviation / intervention），不写任何对象 | 任何调用方 | 台账不可读即拒绝信封 |
| ledger lint | 台账 | `<ledger.json>` 位置参数或 `--ledger` 给了（无 state-dir 回落） | 只读台账形状 / 一致性核验：schema 形状（不合 rc=2）+ lint 四查（有 check · check 可复算 · 有边界 · 依赖无环；不含 sha 锚）；不写台账 | 任何调用方 | 坏 JSON / 不合 schema 即结构化失败 |

## 3. 全局约束

- 不改尺子：sha 冻结；要改先写变更记录，新旧读数不许混批。
- 不用 LLM 当裁判：toy 的信号是 exact-match，判定件优先确定性代码。
- 不报均分：晋级判据是逐任务通过集合不得缩小。
- 停机入口闸：`stopped` / `blocked` 态 `loop` 直接返回 rc=0、`run` / `replan` 拒 rc=2，不建副本、不落留痕、不换 plan。

## 4. 占位符

空表在 `templates/actions.md`（三条动作各行可删可换）。本件只放本仓这一套实例，不另给骨架。

## 5. 反例

- **跳过基线直接跑**：没拍基线就 run，回执锚不到 `base_sha`，verify 必报尺子篡改。
- **用态度代替比对**：`when` 写的是「本批有结论（回执 ∪ `rejects/` 拒签留痕）≥ min(points, max_points)」，不是「大家都觉得该 replan」。
- **手改 plan_status 重开**：只改状态不清 counters 是半步重开，遇到 noop 首点会跑完一批才停。
- **效果写相对说法**：「推进一圈」没说改成哪一档，门 3 / 门 4 读不出，等于没写。
