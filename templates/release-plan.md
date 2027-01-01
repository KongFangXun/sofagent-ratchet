# 发布计划卡

三事：签 plan init 骨架待人填六项答案；依据：§1 速填格 + §4 三步验收；谁签：S3 发卡预检。
用于： `handbook/00-plan.md` §1 目标卡四要素 + `AGENTS.md` §2。一张卡填完 = 骨架里待填的六项
（goal / dims 各维 `id`·`dir`·`box` / target / runner / policy / 首批 points）全有答案；`ruler` 用内置尺子时骨架已冻结，不改不填。

## 1. 速填

| 字段 | 填什么 | 反例 |
|---|---|---|
| goal | 一句话，指向一个可交付物 | 「让文档更好」——不可交付 |
| metric | 怎么算改进，须可复算：分母、算法、时点写死 | 「读者觉得清楚」——不可复算 |
| constraints | 哪些指标不许变差，须可观测：每项有现成读数 | 「不要变慢」——哪个指标、慢多少 |
| feedback | 证据从哪回流：谁在何时把什么放回哪里，人审能否指出哪类判断错 | 「跑完看结果」——路径不存在；「人工看」——路径在但人说不出哪题错，同样空转 |
| dims | metric + constraints 落成维度表，每维 `id` / `dir`（up 或 down）/ `box` | 维名写了、方向不写 |
| target | 改动只许落哪些路径：白名单，越界整轮作废 | 写仓根或写 `**`——等于不设界 |
| ruler | 量具命令，出一行 JSON，键 = `dims[].id`；内置 assert / terms / length 三维可直接用 | 尺子输出给人看的表格，不出 JSON |
| runner | 执行者命令，`{point}` 占位；它拿 `RATCHET_POINT` / `RATCHET_CHANGE` / `RATCHET_GAP_DIM` / `RATCHET_BASE_SHA` | 命令里没有 `{point}`，每个点跑同一件事 |
| policy | 八键：`max_points` / `stop_after_stale` / `stop_after_regress` / `max_rounds` / `max_wall_seconds` / `max_not_measured` / `stop_after_all_undecidable` / `max_cost_usd`（骨架已带默认，删/漏任一即 rc=2） | 全部留缺省不核——缺省按别人的循环定的 |
| points | 首批 3 个候选，每个 `id` + 一句 `change` | 三个 `change` 写成同一句 |

## 2. 四要素怎么落成 dims

metric 是主维：一个 metric 一个 `id`，`dir` 按「越大越好 up、越小越好 down」写，不写「好」。
constraints 每条一维，`dir` 按「不许变差」定：成本类（钱、时延、调用数）不许涨，`down`；质量类（通过数、覆盖率）不许跌，`up`。
`box` 是可接受区间 `[下限, 上限]`：区间外读数不算通过，与「比基线好」是两件事——先在盒内，再比前沿。出框判 `dominated`（`dominated_by` 首条 `box:<维>`），不回流；
缺省 `[0, Number.MAX_SAFE_INTEGER]`（即人未定上界）；内置尺子三维（assert / length / terms）是计数型，写 `[0,1]` 会把正常点判出框。
`box` 由 `plan init` 写入（schema 的 `dims.items.required` 含 `box` 且无缺省）；卡上照抄骨架值，漏填 `box` 即不合 schema。

三维以内用内置尺子（`assert` / `length` → up，`terms` → down，见 `AGENTS.md` §6 第一条命令）；内置不识的维名，`plan init` 按 up 缺省并在 stderr 点名——
不猜方向，人工核。

## 3. runner 是搜索策略的载体

ratchet 不搜索最优，runner 决定下一候选长什么样：它拿 `RATCHET_GAP_DIM`（前沿缺口在哪维）与 `RATCHET_CHANGE`（这点改什么），在 worktree 改出候选；
ratchet 只管量尺子、比支配、拒被支配。
runner 恒 noop（不改文件）时，零回执批的 noop 留痕可计 `stale`；恒崩（rc≠0）属故障型（runner_failed），其留痕不计 `stale`、计数不动，
也不会触发 `stale` 停机——恒崩批须由外部调用方设批次/预算上限停机。noop 累计 `stop_after_stale` 次停在 `stopped/stale` 是无产出，不是已最优；
停机语义入口 `handbook/02-loop.md` §12，细则正本 `handbook/02-loop-runtime.md` §3。此时换 runner，不是重跑。

## 4. 怎么验卡填对了

1. `node tools/ratchet.mjs plan init --from-card <卡路径> --out plan.json`（或 `--dims <dims>`，
`<dims>` 为 §1 dims 列各 `id` 逗号拼接；同给 `--dims` 优先；或 `--from-ledger [--ledger <台账>]` 读台账直出骨架）出骨架；
三者皆缺 rc=2。骨架 goal / dims / points 已预填，runner 待 Agent 填——
每个外维 stderr 标方向来源（已知维名表/语义规则/默认），须核：输入 = 卡 constraints「不许涨/不许跌」原文，动作 = 逐维对照改 `dir`，落点 = §5 第 4 项注「方向已核，
核自 <约束原文片段>」，勾归 S3 发卡预检时打；担责人不勾卡。
2. 把卡里六项填进骨架：`goal` · `dims`（每维 `id` / `dir` / `box`；`--dims` 骨架的 box 是「不限」须人定）·
`target`（改动面 glob）· `runner.cmd` · `policy` 八键（骨架已带缺省值，须逐键核）· `points` 三条（`--dims` 骨架为空数组，须人填）。
`ruler` 用内置尺子时骨架已冻结（HEAD blob 的两 hash），不改。
3. `node tools/ratchet.mjs run --plan plan.json --state-dir /tmp/st --point <id>` 跑一个点：
`test -f /tmp/st/receipts/<id>.json` 成立（已签出回执）才算卡可跑（`rejects/` 拒签或 noop 留痕不算）；rc=2 先看 `rejects/<id>.json`：
有留痕按留痕改 runner 或 target；无留痕回 §1 逐格核（plan 读不了，常见：缺宪法项、坏 JSON、`base_sha` 无效）。
runner 在 worktree 副本内执行，改动须自行 `git add && git commit`（无新 commit 即空转闸）；判 `frontier` 的点 commit cherry-pick 回流主树并推进
`last_good_sha`，`dominated` / 拒收不回流、副本清掉。

## 5. 发卡预检

- [ ] goal 换一个人读，能说出这轮结束时该看到什么
- [ ] metric 两个人同一批样本算出同一个数
- [ ] constraints 每条有现成读数，且各成一维进了 dims
- [ ] dims 每维 `dir` 写了 up 或 down，外维已人工核方向（注来源）
- [ ] target 是白名单路径，不含仓根通配
- [ ] runner 命令含 `{point}`，且读 `RATCHET_GAP_DIM`
- [ ] policy 八键逐一核过，不是缺省照抄
- [ ] points 三条 `change` 互不相同
- [ ] §4 三步跑过，已签回执（receipts/<id>.json）存在

反例：goal 写「提升质量」、metric 写「看起来更好」——不可交付不可复算，卡作废。

本卡填完的六项填进 `plan init` 骨架；骨架其余字段（base_sha / epoch / ruler hash）工具自填。
