# 一圈的完整记录

一次真实执行，命令与输出逐行照录。除耗时外，任何机器上都应得到相同的读数。

## 1. 命令

```sh
python3 toy/run.py --demo mock
```

无端点、无密钥。`--demo mock` 让三臂用确定性策略作答，因此可复现。

## 2. 目标卡四要素

来自 `toy/goal-card.yaml`：

| 要素 | 值 |
|---|---|
| 结果 | 20 题判定小卷答对 12 题以上 |
| 度量 | exact-match 命中数 / 20 |
| 约束 | not-measured 不计通过；挑战者不得丢掉在役已通过的题；单次运行 <10 秒 |
| 反馈路径 | 逐题 gold 与预测回流为下一轮语料，每题可指认判对判错 |

尺子为 `toy/quiz.jsonl`，冻结 sha256 前 12 位 `e5e3f005d957`。

## 3. 原始输出

```text
ruler  : quiz.jsonl · 20 items · sha256 e5e3f005d957
window_id: d87be914ddad
baseline: always answers A (mode of the gold column)
run    : mock (no endpoint) — endpoint-only items are not-measured

per item  A=incumbent  B=challenger  C=constant baseline
  q01  A=FAIL           B=真实通过       C=FAIL
  q02  A=FAIL           B=真实通过       C=FAIL
  q03  A=真实通过       B=真实通过       C=FAIL
  q04  A=FAIL           B=FAIL           C=真实通过
  q05  A=FAIL           B=真实通过       C=FAIL
  q06  A=真实通过       B=真实通过       C=FAIL
  q07  A=真实通过       B=真实通过       C=FAIL
  q08  A=真实通过       B=真实通过       C=真实通过
  q09  A=真实通过       B=真实通过       C=FAIL
  q10  A=真实通过       B=真实通过       C=FAIL
  q11  A=FAIL           B=真实通过       C=FAIL
  q12  A=真实通过       B=真实通过       C=真实通过
  q13  A=真实通过       B=真实通过       C=FAIL
  q14  A=真实通过       B=真实通过       C=FAIL
  q15  A=真实通过       B=真实通过       C=FAIL
  q16  A=真实通过       B=真实通过       C=真实通过
  q17  A=FAIL           B=FAIL           C=FAIL
  q18  A=真实通过       B=真实通过       C=FAIL
  q19  A=FAIL           B=FAIL           C=FAIL
  q20  A=not-measured   B=not-measured   C=not-measured

四态口径：真实通过 / 部分通过 / not-measured / FAIL（逐题只出三值：真实通过 / not-measured / FAIL；部分通过只作晋级门读数）
  通过           incumbent 12  challenger 16  baseline 4
  FAIL         incumbent 7  challenger 3  baseline 15
  not-measured incumbent 1  challenger 1  baseline 1

晋级门：通过 — 挑战者通过集 ⊇ 在役，且多 4 题，双臂同缺 1/20 题（尾部未参与比较）
影子  ：挑战者已落痕（未替换在役；--trace 可落盘）
耗时 0.001s · 总成本：not-measured
```

## 4. 四态汇总

三臂各二十题，逐态计数。

| 臂 | 真实通过 | FAIL | not-measured | 合计 |
|---|---|---|---|---|
| 在役（A） | 12 | 7 | 1 | 20 |
| 挑战者（B） | 16 | 3 | 1 | 20 |
| 常量基线（C） | 4 | 15 | 1 | 20 |

三条读法：

- 常量基线只对 4 题，证明这套卷不是「猜同一个字母」就能过。
- 三臂各有 1 题 not-measured，都是 q20——该题需要真实端点，mock 下量不到，如实记。
- 逐题不出「部分通过」：它是晋级门层的读数，不是单题读数。

## 5. 晋级门结论

挑战者通过集 16 题，严格包含在役的 12 题，多出的四题是 q01、q02、q05、q11。

判据：严格超集（在役通过的题一题不丢，且至少多过一题）。本圈满足，判**通过**。

若挑战者通过 14 题但丢掉在役的 q09，即使总数更多也判**部分通过**，不得晋级——有得有失不算改进。

## 6. 影子落痕

挑战者只落痕，不替换在役。`--trace` 可把整圈写入 JSON，含 `window_id`、挑战者标识、三臂逐题答案、门判定与影子标记。

换卷复考（B 卷零参与）不在 mock 内演示，按 03 篇 §6 换卷强制（handbook/03-frontier.md）另备 B 卷。

## 7. 复跑与对账

```sh
python3 toy/run.py --demo mock            # 人读
python3 toy/run.py --demo mock --trace o.json   # 机器对账
```

对账四条：`window_id` 应仍为 `d87be914ddad`；`challenger` 应仍为 `mock-challenger-v1`；三臂 12/16/4 应一致；q20 应仍为 not-measured。

数字对不上时先看 `toy/goal-card.yaml` 的 `ruler_sha256` 是否仍为 `e5e3f005…`——尺子换了，读数是新尺子的，不能与这份旧记录并列。

必备段三项均不适用：步骤由 `toy/README.md` §2 定，失败形态归 `handbook/02-loop.md` §13，
模板映射在 `toy/README.md` §6。本件是执行记录，只留一次运行的原始输出与对账。
