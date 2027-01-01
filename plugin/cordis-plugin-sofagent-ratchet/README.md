---
name: cordis-plugin-sofagent-ratchet
description: ratchet 进程编排转发插件说明——入口命令、最小判据、构建方式与故障行为的简短指针。
---

# cordis-plugin-sofagent-ratchet

ratchet 进程编排转发插件（seam: non-seam:host-process）——桥接仓内 `tools/ratchet.mjs`。

## 1. 步骤与判据

- 入口命令：`plan` · `run` · `status` · `loop` · `verify` · `replan`；命令转发信封 `{ok, code, result?, reason?}`。
- 状态信封：`status()` 返回 `{ok, status, readings?}`（失败为 `{ok:false, status:'unavailable', reason}`）。
- 最小判据：只转发清单内命令；下游非零退出返回 `ok:false` 错误信封不假绿（记「未审」日志），下轮状态轮询再读。
- 反例：不补业务规则，不把超时或不可达记为成功。

## 2. 构建

离线零依赖：`npm run build` 产出 `dist/index.js`（prepack 打包前自动重建并做 node --check 语法自检）。
部署前置：插件靠上溯三级定位仓内 `tools/ratchet.mjs`，须留在本仓目录树内（plugin/<pkg>/<src|dist>/）部署，离开本仓目录树即不可用。
