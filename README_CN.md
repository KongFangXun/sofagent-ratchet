<p align="center">
  <img src="./sofagent.png" alt="sofagent-ratchet logo" width="120" />
</p>

# sofagent-ratchet

给 LLM 系统装一套可治理的自迭代循环：结果由外部判据判定，每圈留下资产。[English](README.md)

## 1. 这是什么

循环框架教你怎么造循环；ratchet 补的是它们留白的那半边——怎么让这个循环诚实到敢上生产。六条承诺：目标先写、
尺子外置且 sha 冻结、读数如实报 `not-measured`、挑战者在影子里挣晋级、红队隔离是自我声明而非沙箱、每圈留资产。
它记录帕累托前沿，不搜索前沿。你的场景适不适用？先读 [`handbook/05-roles.md`](handbook/05-roles.md) §3。
给谁用：要给自己装自迭代循环、且需要把外部判据放在自己够不着（改不动）的地方的团队与 agent。

## 2. 怎么跑

不用端点、不用密钥，在仓根跑：

```sh
python3 toy/run.py --demo mock
python3 toy/run.py --demo dominated
```

mock 走完一圈并由写死剧本给结论；`dominated` 打印「被支配」结论。按读者选路：
- 建循环：[`AGENTS.md`](AGENTS.md) §1 → [`handbook/00-plan.md`](handbook/00-plan.md) §1–§2。
- 跑循环：[`handbook/02-loop.md`](handbook/02-loop.md) → 十个 `tools/ratchet.mjs` 命令见 [`AGENTS.md`](AGENTS.md) §6。

## 3. 家族位

[sofagent](https://github.com/KongFangXun/sofagent) · [s1a](https://github.com/KongFangXun/sofagent-s1a) ·
[seal](https://github.com/KongFangXun/sofagent-seal) · [s1m](https://github.com/KongFangXun/sofagent-s1m) ·
[ratchet](https://github.com/KongFangXun/sofagent-ratchet) · [fdeing](https://github.com/KongFangXun/sofagent-fdeing)。
S1A = S1M + SEAL；FDEing 是方法论，RATCHET 是驱动者，均非加数；主仓不入公式。
仓名与边界以 [`FAMILY.md`](https://github.com/KongFangXun/sofagent/blob/main/FAMILY.md) 为准。

## 4. 手册

第一次真跑前先读 [`00-plan.md`](handbook/00-plan.md) §1——那是起飞前的门。之后按一轮的阅读序：02 是主干；01 与 04 是判层；
03 是晋级门；05 划边界。可填的卡在 `templates/`，总览见 [`templates/README.md`](templates/README.md)。

## 5. 仓状态

十一个目录全部就位（含隐藏 `.github/`）：`handbook/`（七篇：00–05 + 附篇 `02-loop-runtime`）、`templates/`（19 个文件：18 张卡与 1 件目录说明）、
`ontology/`、`toy/`、`corpus/`（31 条反例）、`changelog/`、`tools/`、`skill/`、`scripts/`、`plugin/`、`.github/`。
门禁须 git clone 形态；archive/ZIP 副本判红。MITNC-1.1 许可（源码开放，非 OSI 开源），见 `LICENSE` 与 `PATENTS`。
