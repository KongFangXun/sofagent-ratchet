# SECURITY

安全漏洞怎么报、支持到哪。

## 1. 范围与版本

采用版本：随本仓 v1.0.0。三类在范围内：`tools/` 代码缺陷导致的越权检出失效 · schema 校验绕过 · CI 门禁误绿。
不在范围：沙箱级隔离（同 uid 换尺子、跨轮只有回执累加的预算闸、挂死批无闸——归调用方容器隔离，见 `handbook/02-loop.md` §14）。

## 2. 本地差异与渠道

CI 覆盖 `scripts/check-consistency.mjs`、`scripts/ratchet-check.sh`、runner selftest、h1–h7 sha 钉与 toy 自检；完整门禁不在本仓。
报告走 issue 标题 `sec/<件名>`，唯一响应人是维护者；托管启用前（见 `CONTRIBUTING.md` §2）不设公开渠道，期间经维护者内部渠道反馈。
时限：确认 3 个工作日 · 修复评估 10 个工作日。

## 3. 提交前自查

```sh
node tools/ratchet.mjs verify --receipt <r.json> --plan <p.json> --frontier <f.json>   # 负样本须 rc=1
node scripts/check-consistency.mjs                                 # rc=0
```
