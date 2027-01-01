# 信任模型与锚边界（TRUST-MODEL）

本件是信任模型两组边界的仓内落点：写清仓内闸门能做什么、不能做什么，给出可执行入口与仓外人工核验最小清单。

## 1. 两组信任模型边界

### 回执与签收锚链

- 仓内可做：exit-check 判据 1 把两件 sha256 与签收件比对，再按 anchor_path 读外部锚（~/.sofagent/anchors/ 下按 rp 与 signed_sha 分段、只读不写）。
- signoff 字段：`signed_sha` / `evidence_sha` / `signed_by` / `signed_at` / `anchor_path`。
- 拒绝口径两档：缺签收件、sha 字段非法、锚不可达、坏 JSON → rc=4 拒绝（不回落）；现算 sha 与签收 / 锚**不符** → rc=3 闸红，落 `blocked/ledger_changed`。

仓内不能做：证明签收件 / 外部锚未被同写者改写。这两者与仓内闸门同域，仓内自洽比对只能发现当下不一致，发现不了当下一致但曾被改写；闭环依赖仓外只读基线与人工双签（见 §3）。

证据命令独立复跑：回执 evidence 槽记录的命令须可在隔离 state-dir 复跑；复跑结果与台账读数不符即 ledger_changed / 未达，不替原命令背书。

### 冻结件自洽锚

- 仓内可做：三方比对——现算 `RULES.json` sha256 ↔ `FILL-CHECKLIST.json#rules_sha256` ↔ `HISTORY.md` 最新版本行缩写。
- 版本比对：`RULES.version` ↔ `RELEASE-PLAN` 标题版本；入口 `tools/anchor-check.mjs`（见 §2，兄弟仓件的 preflight `rules_sha` 闸同口径复跑）。

仓内不能做：保证 RULES / FILL / HISTORY 未被同写者篡改。三方比对是同域自洽，篡改者可同改三处。

最小防线（已落地）：sidecar 记 plan 指纹，不符即不注入台账映射；心跳未来戳判假；whitelist 幽灵闸在兄弟仓，仓内 not-measured。外部基线 + 人工双签见 §3；不写 `~/.sofagent`、不代签。

## 2. 仓内可执行入口

> 本节引用 `RULES.json` / `FILL-CHECKLIST.json` / `HISTORY.md` / `RELEASE-PLAN.md` 与 preflight 为兄弟仓件：单克隆不可达，记 not-measured。

| 入口 | 口径 | 落点 |
|---|---|---|
| `tools/anchor-check.mjs` | 三方锚自洽 + 外部锚清单（`RATCHET_EXTERNAL_ANCHOR=<json>`）逐项现算比对；rc 0 全符 / 3 不符 / 2 仅缺旗标（坏件、坏 JSON 同归 3，见 `anchor-check.mjs` 的 issues 归口） | 纯函数可 import；CLI 守卫同 lib 口径；`--release-plan` 可选：不给即跳过版本比对（rc 不因此为 2）；给了则标题须 `RELEASE-PLAN · vX ·` 格式，格式不符静默跳过 |
| `exit-check` 判据 1 | 两件现算 sha = signoff = 外部锚；拒绝类 rc=4，sha 不符 rc=3 落 `blocked/ledger_changed` | `tools/ratchet.mjs` `exitCheck()` |
| `whitelist` 幽灵名单闸 | 在册条目既不在 porcelain 也不在磁盘（豁免条件由执行方 preflight 定义）→ `WHITELIST_GHOST`；**仓内无实现，not-measured**（由兄弟仓 preflight 判） | —（仓外件，不可达） |
| sidecar plan 指纹 | `points-ledger.json` 记 `plan_sha256`；run 读时比对，不符即空串 + stderr 点名 | `tools/ratchet.mjs` `planInit` / `runOnce` |
| 心跳未来戳 | `at > now` 按无心跳处理，不放宽硬超时兜底 | `tools/lib/heartbeat.mjs` `heartbeatFresh()` |

用法（cwd = 本仓根；`<sibling>/` 为兄弟仓占位，单独克隆时不可达，按 not-measured 记）：

```sh
node <sibling>/preflight.mjs
node tools/anchor-check.mjs \
  --rules <sibling>/RULES.json \
  --fill <sibling>/FILL-CHECKLIST.json \
  --history <sibling>/HISTORY.md \
  --release-plan <sibling>/RELEASE-PLAN.md
```

反例边界：仓内闸读数仅作线索，不作闭环证明；跨克隆 / 跨会话复核先对仓外基线，再对台账。

## 3. 仓外人工核验最小清单（owner 外部动作；仓内已给入口与判定）

以下动作不由仓内工具代做；仓内入口与判定口径见 §2。逐项打勾后方可宣称回执 / 冻结件锚闭环。

1. 仓外只读基线钉锚：在仓外只读位置（独立克隆、制品库、签名清单）记录 RULES / FILL / HISTORY / 各回执件的 sha256 与行数；基线生成后仓内改动不得回写该基线。
2. 每轮比对：用 §2 入口复跑，现算 sha 与仓外基线逐项比对；不一致即阻断，不补登记、不放宽断言。
3. 人工双签：放行回执 / 冻结件变更前，两名独立核验人各签一次（谁、何时、核了哪几件、读数多少）；签收件留痕进 state-dir，不进仓内 git 历史。
4. 外部锚归档：锚 JSON 归档到仓外只读位置（落点 ~/.sofagent/anchors/ 下按 rp 与 signed_sha 分段）；仓内只记 `anchor_path` 与签署信息，不复制锚正文。
5. 漂移复核：跨克隆 / 跨会话复核时先对仓外基线再对台账；仓内闸门读数仅作线索，不作闭环证明。

待办口径：若后续要求把坏 lease / 坏锚即拒由 fail-open 收紧为 fail-closed，须先补对应负例与隔离夹具，再改代码；仓内注释自留 fail-closed 文案（见 `tools/lib/reaper.mjs`）。

## 4. 历史措辞归档口径

归档件（旧回执 / 旧裁决 / 旧历史记录）按红线不改写；其中「六个命令 / six commands」等措辞是当时名册的快照。

- 现行命令名册为十动词：核心六 `plan init` · `run` · `status` · `loop` · `verify` · `replan`。
- 登记扩展四 `exit-check` · `reopen` · `report` · `ledger lint`；名册正本 `AGENTS.md` §6，本体表 `ontology/actions.md` §2 及其只读小节。

归档散文与现行名册的差异不回填旧件；今后 README / AGENTS 散文改词须与 runner `want` 快照同批更新（口径注释见 `tools/ratchet-runner.mjs` `RM_PARAS` 段尾）。

`CLOSURE.md` v1.39 时点快照、`RELEASE-PLAN` 旧基线读数（19 ok/6 null、负例 30 vs 实测 31）均为历史快照；
版本演进以 `HISTORY.md` / `RELEASE-PLAN.md`（兄弟仓件）为准，不据旧快照判现行计数。旧快照仅作历史时点留痕，不作现行判据。
