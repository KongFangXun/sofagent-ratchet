# CONTRIBUTING

谁能提什么、走哪条渠道、多久响应。

## 1. 反馈三类

| 类型 | 例 | 走哪 |
|---|---|---|
| 题面勘误 | 小卷答案不对、选项有歧义 | issue 标题写 `quiz/<题号>`，附判断与依据 |
| 代码问题 | `run.py` 读数错、mock 不可重复 | issue 标题写 `run`，附命令与输出 |
| 文档问题 | 章节自相矛盾、引用悬空 | issue 标题写 `handbook/<章号>`，附原文行号 |

## 2. 采用与响应

采用版本：随本仓 v1.0.0 发布，文档约定见各章自述。联系人与渠道：唯一响应人是维护者，托管启用后走 issue；时限 3 / 10 个工作日。
## 3. 提交前自查

```sh
python3 toy/run.py --demo mock      # 逐题三值齐，含 not-measured；部分通过只作晋级门读数；读数应可重复
node scripts/check-consistency.mjs  # 跨文件一致性（引用 / 提交号 / 核心计数）
node tools/ratchet-runner.mjs --selftest  # runner 幂等；手改 runner 自管件必跑，否则此处红
bash scripts/ratchet-check.sh                    # 两尺 + 八 selftest + corpus 全量反例；改 scripts/neg/* 或判定循环必跑
```
四条都过再提；改题等于换尺子（修正须连带重取 sha256、重跑基线——不接受只改答案不重跑）；托管启用前不接外部反馈（渠道见 §2）。发布另需 close 签核（`handbook/02-loop.md` §5）。
## 4. 本地差异：CI 与文档规范校验

- CI（`selfcheck.yml`）：docs job 跑 `scripts/check-consistency.mjs`、`scripts/ratchet-check.sh`（两尺 + selftest + 反例集）、
  `node tools/ratchet-runner.mjs --selftest`（runner selftest）与 h1–h7 sha 钉核对、`.DS_Store` 检查；
  toy job 跑 `toy/run.py --demo mock` 与 `scripts/toy-check.sh`；全绿不代表文档规范已过
- 文档规范校验不进本仓 CI：行数上限与行宽由 `tools/ratchet-ruler.mjs` 读数（`loc_violation` / `docs_fail`，阈值表在该文件的
  `LOC_LIMITS`），须本地跑 `node tools/ratchet-ruler.mjs` 才量得到；标题不跳级一类版式判据不在本仓任何脚本内，由维护者人工核。
  贡献者按 §3 自查，PR 由维护者跑完整规范校验，不过打回指出条目
