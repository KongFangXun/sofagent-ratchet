---
name: cordis-plugin-sofagent-ratchet
slug: cordis-plugin-sofagent-ratchet
version: 1.0.0
displayName: ratchet 编排插件
description: ratchet 进程编排转发插件：需要规划轮次、跑循环、读状态、复核回执或重排计划时加载。只调度展示，不代判回执对错。
summary: 转发 ratchet 编排命令的 cordis 插件。
tags:
  - sofagent
  - cordis
  - plugin
  - ratchet
license: LicenseRef-MITNC-1.1
homepage: https://github.com/KongFangXun/sofagent-ratchet
---

# cordis-plugin-sofagent-ratchet

ratchet 进程编排转发（seam: non-seam:host-process）：周期读取运行态并把宿主侧调用转到仓内 `tools/ratchet.mjs` 的六命令，不做回执与前沿对错判定。

## 1. 何时用

- 需要出计划骨架、跑一轮循环、查当前轮次与前沿、复核回执或一批跑满后重排计划时使用。
- 边界：只转发命令与状态读数；回执是否通过、前沿是否晋级由仓内 ratchet 判据决定，本插件不解释、不改写结论。

## 2. 步骤

1. 选定命令：`plan` / `run` / `status` / `loop` / `verify` / `replan`。
2. 经插件入口调用对应命令，参数按仓内 `tools/ratchet.mjs` 各命令旗标透传。
3. 状态读取走专用入口，信封为 `{ok, status, readings?}`；命令转发信封为 `{ok, code, result?, reason?}`。

## 3. 最小判据

- 命令名必须在六命令清单内；清单外命令不进插件面。
- 下游返回非零退出码时，信封 `ok=false` 并保留错误输出，不假绿。
- 下游不可达、超时或异常时，状态记 `unavailable` 并在日志标注「未审」，下轮重试。

## 4. 反例

- 不在插件内补充业务规则、改写回执结论或替前沿下通过/不通过判断。
- 不把下游超时或不可达记为成功；不调用清单外的仓内命令。

## 5. 故障行为

调用源不可达、超时或进程异常时：进程不崩，错误进可见日志并标注「未审」，返回 `unavailable` / 错误信封；不伪造成功结果，下一轮再试。

## 6. 下一步读哪里

- 仓内 `tools/ratchet.mjs` 六命令旗标；`handbook/02-loop.md` 循环口径。
