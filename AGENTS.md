# 进仓操作手册

你是被叫来「跑一遍这个仓」的 agent。本文件是你的下一步，不是背景介绍：正文中文，命令带行内注记。建循环的，读完 §1 该开口问用户，不先动手改代码。

## 1. 进仓先选角色：建循环或跑循环

进仓先判你是哪种：

- **建循环**：用户还没有循环，你帮他建——你即循环设计者，按下表三步走，先问目标卡。
- **跑循环**：循环已在（plan.json + 尺子 + 判据都在），你接棒跑它——按 `handbook/02-loop.md` §7 载体三档选档：有 subagent、判据机器可判且产物可 revert 即自动跑完；
撞七项任一即闸停问人；满足自动档三条件时宿主顶层不亲跑，三步启动常驻协调官（§7.1，派单方即协调官）；无 subagent 或调用零产出即换 session 吐 prompt。

建循环的，你就是循环设计者：帮用户给他的 LLM 系统建可治理的自迭代循环——你不调 prompt，你建一个能自己转、且翻车能被发现的循环。三步，顺序不能跳。

| 步 | 做什么 | 做完的判据 |
|---|---|---|
| 1 | 向用户要目标卡（§2） | 四要素齐；缺一条不开工 |
| 2 | 按 handbook 01→04 建尺子与读数（§3） | 尺子 sha 已冻结（操作见 01-ruler 篇）；逐题三值读数出得来（逐题三值 = 真实通过/not-measured/FAIL；晋级门另出四态口径，见 04-reading） |
| 3 | 用 toy 演示一圈（§4） | `--demo mock` 跑出逐题三值读数 + 晋级门四态口径 |

三步的流程细节见 `handbook/02-loop.md`：派单、交接、证据、收口。
下一步永远是第 1 步。**先问这四个问题**，一次问完，不要替用户假设：

1. 要改进的结果是什么？一句话，指向一个可交付物。
2. 用什么度量它？阈值多少？
3. 哪些指标不许变差？
4. 改进后的结果从哪里回流成证据？

用户答不全，就帮他把目标说清；说不清就先别开跑——没有目标卡就没有循环。表单见 `toy/goal-card.yaml`（四要素 yaml 形态）。

## 2. 目标卡：四要素，缺一不开跑

四要素：**结果**（要改进什么）/ **度量**（怎么算改进）/ **约束**（什么不许变差）/ **反馈路径**（证据从哪回流，人审能不能指出是哪一类判断错）。示例：

```yaml
goal: 20 题判定卷答对 12 题以上            # 结果
metric: exact-match 命中数 / 20            # 度量
constraints: [弃权率不上升, 单题成本不上升]  # 不得变差的约束
feedback: 逐题 gold 与预测回流为下一轮语料，每题可指认判对判错    # 从现实回流证据的路径
```

四条判据：结果可交付 · 度量可复算 · 约束可观测 · 反馈路径真实存在（逐条口径见 `handbook/00-plan.md` §1）。落盘到 `toy/goal-card.yaml`（已就位，可照抄改）；目标改写后，
尺子要重新冻结。

## 3. 建循环的篇序：00 前置门，02 骨架，01/04 判读，03 晋级门，05 划界

| 篇 | 回答什么 | 你要产出的东西 |
|---|---|---|
| 02 loop | 一圈怎么走 | 角色表与流程判据：谁改、谁审、谁收口；运行时细则见 `02-loop-runtime` |
| 01 ruler | 量什么、信什么 | 尺子 + 常量基线 + sha |
| 04 reading | 怎么读 | 逐题三值读数表 + 晋级门四态口径，基线并列 |
| 03 frontier | 怎么晋级 | 影子期 + 配对晋级 |
| 05 roles | 谁来转、边界在哪 | 角色指名；三重试纸判该不该用 |

00 §1 是开跑前置门（目标卡四要素齐才开跑，见 §2），不列入建循环时序。没有目标卡与冻结的尺子（00、01），后面的篇不用读。

## 4. toy：一刻钟跑通一圈

```sh
python3 toy/run.py --demo mock     # 无端点；逐题三值读数 + 晋级门四态口径
python3 toy/run.py --help          # 全部参数与接真实端点的用法
```

期望：逐题三值齐（真实通过 / not-measured / FAIL），晋级门另出一个结论值，取通过 / 部分通过 /
not-measured / FAIL 之一，或第五值「被支配」（= 通过集合的真子集；判决 `handbook/02-loop-runtime.md` §4，检验 `handbook/03-frontier.md` §2）。
「部分通过」只作晋级门读数，不落单题（`handbook/04-reading.md` §1）；只报涨、不报「量不到」的输出，视为演示失败。

## 5. 七篇导航

| 篇 | 文件 | 一句话 |
|---|---|---|
| 00 | 00-plan | 目标与上手：四要素、十五分钟路径 |
| 01 | 01-ruler | 量什么、信什么：尺子外置冻结，信号五档 |
| 02 | 02-loop | 一轮循环：派单到收口（含审查、载体、取材、读者测试）；运行时细则 `02-loop-runtime`（02 的细则篇，编号仍属 02；七篇 = 六编号 + 一附篇） |
| 03 | 03-frontier | 怎么晋级：影子 → 收割 → 配对晋级 → 终止 |
| 04 | 04-reading | 怎么读：四态 / 常量基线 / 静默失效 |
| 05 | 05-roles | 谁来转：四执行位、边界、长期运营 |

读法按 §3 的时序，不按编号通读。逐篇一句话见 `README.md` §4。

## 6. tools 与运行时契约

命令（`tools/ratchet.mjs`）：核心六命令 plan init / run / status / loop / verify / replan；
登记扩展命令 exit-check / reopen / report / ledger lint；运行痕迹住 `--state-dir` 不入仓，反例语料 `corpus/*.json` 一例一攻击。
反例的断言表（期望拒绝形态 + 独立验证命令）住 `scripts/neg-assertions.json` 与 `scripts/neg/<ID>.sh`，与 `corpus/` 分文件；
`ratchet-check.sh` 运行期装载；`how_to_feed` 核非空 + 工具形态 + `mktemp -d`，不执行、不判逐字节；
加第 N 条反例须补 corpus/NEG-N.json、断言表、scripts/neg/NEG-N.sh、neg_tool（ratchet-check.sh），按 selfcheck.yml 回刷 h2/h5 记 changelog。

`plan init`：`--from-card <目标卡>` 把四要素翻成骨架（goal / dims / points 预填），`--dims` 手给维名，或 `--from-ledger [--ledger]` 读台账直出；卡照
`templates/release-plan.md` 填。本体在 `ontology/`（五个对象：plan · 前沿 · 回执 · 裁决 · 维），空表在 `templates/`（五件空表文件：objects ·
actions · verify · bots · graph）。`replan`：一批跑满后读前沿写新 plan.json + 留痕；一批未跑满即拒。

`run --point <id>` 单跑 plan.points 内一点（不在内即 rc=2）：runner 在 worktree 副本内执行，改动须自行 git add && git commit（无新 commit 即空转闸）；
verdict=frontier 的点 commit cherry-pick 回流主树并推进 last_good_sha，dominated / 拒收不回流、副本清掉。

runner p4 词流快照边界：只钉 README 四段（Pareto 段 · Six commitments 段 · This repository 段 · A reading 段）；其余散文段不在 noop 词流对拍范围。
锚定段的整段复制由重复段检测报红：检测在全文层面滑动窗口——锚定段正文（去首行锚）完整词流 W（≥4 词地板）在去掉锚定段自身区间后的全文词流上连续出现 ≥1 次即判重复，不依赖块切分；
空行内插、逐句隔离、多块拆分、前导/尾部附加行、空白变体自然覆盖；副本截断、乱序不带完整 W 不命中。仅复用部分措辞的他处段落不带完整正文，不误伤。
HEAD 文档实测无同词流段落被误报（五 point 幂等、六件字节不变）。残余理论误伤仅限他处合法段落整段复用锚定段完整正文——本仓语境下即重复文档，判红符合守护意图。
改这四段散文须同批更新 `tools/ratchet-runner.mjs` 的 `want`（及旧树 `wantLegacy`）快照，双份维护不得只改一份；扩到其余散文段须同批补 `RM_PARAS` 条目与变体回归。

**运行时五条与两档保证：入口在 `handbook/02-loop.md` §12，细则正本在 `02-loop-runtime.md`**：worktree 隔离 · 进程回收 ·
基线三查·越界即拒 · 宪法/尺子 hash；verify 非首轮取 frontier.snapshots/<ci.frontier_hash>.json；首轮 null 取 frontier.json，已跑后续点取紧接下一轮回执快照。

```sh
node tools/ratchet.mjs plan init --dims assert --state-dir /tmp/st # 骨架 points 为空、runner 占位，先填 goal/target/runner.cmd/points 再跑
node tools/ratchet.mjs run --plan /tmp/st/plan.json --state-dir /tmp/st
node tools/ratchet.mjs status --state-dir /tmp/st --plan /tmp/st/plan.json --json
node tools/ratchet.mjs loop --plan /tmp/st/plan.json --state-dir /tmp/st
node tools/ratchet.mjs verify --plan /tmp/st/plan.json --receipt <r.json> --frontier /tmp/st/frontier.snapshots/<ci.frontier_hash>.json
node tools/ratchet.mjs replan --plan /tmp/st/plan.json --state-dir /tmp/st
node tools/ratchet-runner.mjs --selftest   # 默认解压随仓夹具旧文档树快照（docs_fail>0）；--base <sha> 仅本地调试
```

## 7. Don't

- 不改尺子。sha 冻结；要改先写变更记录，新旧读数不许混批。
- 不用 LLM 当裁判。toy 的信号是 exact-match，判定件优先确定性代码。
- 不报均分。晋级判据是逐任务通过集合不得缩小。
- 不在影子期替换在役。挑战者先同卷跑，只落痕。
- 不跳过 not-measured。量不到就写量不到；「应该」「大概」不许进读数。
- 不自审。你为用户建的循环，改动者与审查者必须不同上下文——默认开 fresh subagent 审；载体三档选档见本文 §1 开头与 `handbook/02-loop.md` §7，角色见 05-roles。

## 8. 改动与提交

- 一次一变量：一次只改一件事，改完立刻跑 `python3 toy/run.py --demo mock`。
- 读者测试：对外发布前跑三型各一轮（人数与降级后果见 `handbook/02-loop.md` §11）；改总览篇或边界节后，概念者重跑。
- 文档改动按 `handbook/02-loop.md` §6 审一轮；取素材按 §10；读者测试按 §11；施工读法按 §9。
- 问题单每条六项（编号 · 位置 · 现象与后果 · 级别 · 状态 · 理由与证据），状态四值（已改 · 不成立 · 已知限制 · 未关闭）。
- 写「N 个 / 类 / 篇 / 件」后面必须给完整枚举；只举部分例子就写「如」，不给数字。枚举跨行时下一行接着数完，不许省项——数字与枚举不符是本仓最常见的错。
- 提交信息写清改了什么、破了什么契约；判级与版本见 `changelog/`。
- 改判据、改篇架、改标准：先提案，维护者批了再改；不批不改。
