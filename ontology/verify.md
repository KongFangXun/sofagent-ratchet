# 自用本体证件：怎么知道这份自用本体没白建

按 `templates/verify.md` 的节序裁：用法 · 能力问题清单 · 观测表 · 反例。空表在 `templates/verify.md`。

## 1. 用法

建完验一次（第 2 节），每圈收口前验一次（第 3 节）。本件验的是「这份自用本体有没有如实反映本仓」，
不验产品本身；产品判据在 `handbook/` 与 `ratchet-check.sh`。落点列指回本体行：`objects#<节>/<行键>` 或 `actions#动作表/<动作>`。

## 2. 能力问题清单

| # | 问题 | 谁问 | 答得出吗 | 落点 | 谁执行 |
|---|---|---|---|---|---|
| 1 | 这份 plan 现在在跑还是停机、为什么停 | 编排方 | 是 | `objects#状态表/plan·停机` | 命令 `ratchet status --json` |
| 2 | 这张回执能不能被第三方复算 | 审查方 | 是 | `actions#动作表/verify` | 命令 `ratchet verify --plan --receipt --frontier` |
| 3 | 哪些维已证伪、下一批该派哪维 | 编排方 | 是 | `objects#属性表/前沿` | 命令 `ratchet status` 的 `next_dim_hint` |
| 4 | 一批 replan 有没有结论（回执 ∪ rejects） | 审查方 | 是 | `actions#动作表/replan` | 命令 `ratchet verify --replan --chain` |
| 5 | 这张回执的判决定不改得了 | 审查方 | 是 | `actions#动作表/verify` | 命令 `ratchet verify`（⑫ verdict 重算调 judge） |
| 6 | 换尺子后新旧读数能不能比 | 维护者 | 否 | — | 人读，尺子 sha 冻结不许混批 |
| 7 | 这张回执的读数是不是「真进步」（非支配且在盒内） | 审查方 | 否 | — | 人读，`03-frontier` §2 严格超集是晋级门，不是单张回执的判 |
| 8 | 真实模型端点下一圈跑成什么样 | 维护者 | 未测 | — | 命令 `toy/run.py --endpoint <url>`，本仓未配 |
| 9 | 这套本体在第三方仓上跑成什么样 | 维护者 | 未测 | — | 人读 |

第 6–7 问答「否」是设计边界：换尺归维护者、单张回执的「真进步」归 03-frontier 的晋级门而非本体。第 8–9 问未测：无端点、无第三方场景。
答「否 / 未测」不查落点行键，所以这些行的落点只是指路，不是结论。

## 3. 观测表

| # | 观测什么 | 看到什么算对 | 不对改哪条 | 谁执行 |
|---|---|---|---|---|
| 1 | 跨仓 plan 会不会被判 2 | 兄弟仓 plan 喂进来，status rc=2 且点名「属于另一个仓」 | `actions` 第 2 节「status」 | 命令 |
| 2 | 停机态三入口放不放行 | stopped / blocked 下 `loop` rc=0、`run` / `replan` rc=2 | `actions` 第 3 节停机入口闸 | 命令 |
| 3 | corpus 反例全拦 | `NEG-*.json` 几条跑几条，rc=0，逐条输出 `ok   NEG-XX 拦住` 且末行 `ratchet-check PASS` | `actions` 第 2 节各动作 `when` | 命令 |
| 4 | 结构是否仍合规 | 本体校验器 `tools/check-ontology.mjs` 不在本仓，须另取一份并排克隆后对 `--root ontology` 跑一次；单独克隆本仓时该项记 not-measured | 红了看报的哪一个门，改对应表 | 命令 |

前三条由 `bash scripts/ratchet-check.sh` 承担；第 4 条是本体的结构门（七门清单见 `README.md` §5），命令须在本仓仓根跑。

## 4. 占位符

空表在 `templates/verify.md`（能力问题与观测表都可照抄改）。本件只放本仓这一套实例。

## 5. 反例

- **拿本目录当产品验收**：它是自用记录，判不了一张回执该不该信。
- **把「答得出吗」全填「是」**：读数进步那一格现在就该是「否」，全填是等于没验。
- **只数回执不数拒签**：签了十张、`rejects/` 一张没核，全拒签批照样永拒。
- **落点写成散文**：「见 handbook」不是落点；落点必须是能解析的本体行键，否则门 7（问题有落点；清单见 `README.md` §5，校验器在仓外、单独克隆本仓时人工判读）读不出。
