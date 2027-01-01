# Goal Engineering 产出契约卡

用于： GE（Goal Engineering，目标工程）侧对 RP（发布计划）产出的合格声明。一份合格的 RP 必须满足四项。四项：六项齐、dims 有 box、尺子 tracked、签收齐。
对表：`handbook/schema/plan.schema.json`。本卡不进 schema，也不改 schema。
术语白话：dims 是各维读数；box 是上下限区间；state-dir 是运行状态目录。

## 1. 四项合格线

| 项 | 合格线 | 对表现役 schema 字段 |
|---|---|---|
| 六项齐 | goal / dims / target 三项。runner / policy / ruler 三项。六项全有才算 RP，缺一不算。 | 六项：goal·dims·target。另三项：runner·policy·ruler。required 另含四项，前两项：base_sha / epoch。后两项：ruler_version / points。 |
| dims 有 box | 每个 metric 落一维；每维 `id` / `dir` / `box` 三键齐。box 是 `[下限, 上限]` 两数数组。 | `dims[].id`。`dims[].dir`（up / down）。`dims[].box`（2 数数组） |
| 尺子 tracked | 尺子本体是仓内 git 跟踪文件。这是 GE 侧加严，不属 schema 强制。schema 只对外置模式强制：`external: true`。该模式下 `cmd` 首路径 token 须为仓内 tracked 文件。内建模式 schema 未写此要求。 | `ruler.cmd` · `ruler.file`。`ruler.external` · `ruler.items_sha256`。`ruler.scorer_sha256` |
| 签收齐 | 台账签收人 + 签收 sha 齐。`ledger-signoff.json` 字段齐：`signed_sha`（或 `ledger_sha256`）· `evidence_sha`（或 `evidence_sha256`）· `signed_by` · `signed_at` · `anchor_path` · `ledger_path` · `evidence_path` · `rp`（`anchor_path` 须为 `~/.sofagent/anchors/goal-engineering/<rp>/<signed_sha>.json`）。且与仓外锚同值。 | 不进 plan schema；住 state-dir 与仓外锚 |

两 hash 分两模式：内置是 check-assert.mjs / check-terms.mjs 文件 sha256；外置（external: true）是 blob hash 的 sha256。

## 2. 对表（现役字段逐项核）

| schema 字段 | 现役要求 | 本契约怎么核 |
|---|---|---|
| `target` | glob（通配路径）数组，minItems 1 | 边界并集非空；越界判据以它唯一白名单 |
| `goal` | 人定字符串 | 来自台账签收后的愿望原文 + 边界 |
| `dims` | 数组 1–12 项。每项 required 是 id / dir / box。另设 additionalProperties: false。 | 每个 metric 落一维；box 上下界由人给 |
| `ruler` | object。required：cmd、items_sha256、scorer_sha256。additionalProperties: false。 | 尺子本体须仓内 tracked。这是 GE 侧加严，不属 schema 强制。schema 仅对外置模式强制首路径 token tracked。内置模式：items_sha256 是 check-assert.mjs 文件 sha256；scorer_sha256 是 check-terms.mjs 文件 sha256。外置模式（external: true）：两 hash 是 blob hash 的 sha256，不是 blob hash 本身；算法先跑 git rev-parse <base_sha>:<path>，取所得 blob hash 的 sha256。 |
| `runner` | object，required cmd | 执行者命令由人写 |
| `policy` | object。required 八键。additionalProperties: false。 | 八键全有；不加新键 |
| `points` | 数组，maxItems 12；每项 required id / change | 首批候选点齐全 |

## 3. 不进 schema（硬线）

- 本卡是 GE 侧的消费方声明。本卡不改 `handbook/schema/plan.schema.json`。
- 六项、dims 三键、ruler 五键、policy 八键全部是现役字段，零新增。
- 台账签收件住 state-dir（运行状态目录）与仓外锚。不写进 plan.json。
- plan schema 仍禁附加字段。additionalProperties: false 不动。
- 宪法六项只有人能改；本卡不新增字段、不改枚举、不动四态取值。

## 4. CV1–CV5 自检

切句口径：按 。；？！ 断句；表格逐格断句；一句 ≤40 字。计字法：去行首列表符与反引号后，汉字逐字计 1，连续英文、数字、命令串计 1 字，标点与空格不计；如 `a-b`、`v1.38` 各计 1 字。

| # | 自检项 | 过线 |
|---|---|---|
| CV1 | 一眼可见：定稿前过验收者读者测试。验收者只读卡，不翻 handbook。答出「签什么 / 依据哪条 / 谁签」三事。三事写进读者测试记录。 | 答不出即不合格 |
| CV2 | 一格一义：表格一格只放一件填写项。填法、判据、例外移到格外正文或脚注。「路径或 sha256」二选一拆两格或写进正文。 | 一格只填一件 |
| CV3 | 短句白话：单句 ≤40 字。术语首次出现给一句白话解释。禁「口径见 §x.y」裸指针，须附一句人话。 | 超长改短 |
| CV4 | 读者测试：每张核签卡定稿前过「验收者」一轮。读者测试见 `handbook/02-loop.md:378`（§11 验收者行）。要求写出三条要问下属的问题（各写节号）。 | 写不出即重写 |
| CV5 | 不靠记忆：核签人不必读 handbook 就能签。需要翻手册的判据前置到卡面一行摘要。 | 判据前置到卡面一行 |

CV1 与 CV4 同轮一次跑：答出三事与三条问题都要写。CV1 三事属 GE（目标工程）卡级增补，不进读者测试判级。

终止口径：致命 = 0 且重要 = 0。

用法：GE 交 RP 前逐项对表：四项合格线全过才交。任一项不过即退回台账或尺子工序。

反例：签收件只放嘴边，没落 state-dir。exit-check 核签收 sha，查无即整份 RP 退回重签。
