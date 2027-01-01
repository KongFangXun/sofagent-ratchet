# 模板目录

八张可填卡、五张 Goal Engineering 卡与五件本体空表随一圈循环推进使用，不是一次填完的问卷。本件只说它们怎么串起来；字段、示例行与判据都在各件里，判据正本在 `handbook/`。

本件不设占位符：它是用法说明，没有可复制的骨架。本件也不是目录索引：不列各件字段、示例行与取值档位。

## 1. 一圈循环怎么串

开工先填 `release-plan`：目标卡四要素落成 `plan init` 骨架里该由人填的六项。派单发 `task-card`，施工回执落 `receipt`，审查出 `verdict`，收口填 `close`。

未关闭项与异议记进 `issue-log`，红队异议走 `red-team-card`。
读者审查一轮另开 `reader-review-loop` 卡，按 `handbook/02-loop.md` §15 走 S1 → S2 → R1 → S3。

Goal Engineering 五卡（`ledger` · `goal-engineering-loop` · `intent-gate` · `ge-output-contract` · `heldout-split`）
用于许愿→台账→留出集切分→RP 前置工序，不属一圈循环八卡。

八张卡各对一件产物；映射正本见 `handbook/02-loop.md` §13，填之前先读那一节，卡面不重复解释判据。

## 2. 本体五件空表

`objects` 定对象，`actions` 定动作，`bots` 定承载，`verify` 定验证，`graph` 画业务图；顺序不反：图上每个元素都有表里一行对应。

五件是可复制的空骨架，填好的实例在 `ontology/`，同名不同物按目录判。

实例表头必须含空表列名：可删列、可增列，不可改名；省了哪列，在实例 `ontology/README.md` §4 写明为什么。

## 3. 反例

- 跳过 `release-plan` 直接发卡：目标卡四要素没落处，建完不知道该不该开跑。
- 先画 `graph` 再填对象表：图上元素没有表行可指回，两套编号对不上。
- 把空表当实例抄：示例是「本仓」，不是「你的仓」；要填自己的仓先删示例行。

## 4. 边界

改字段改各件；改串接顺序只改本件。本件为中文单份，不设英文镜像。
