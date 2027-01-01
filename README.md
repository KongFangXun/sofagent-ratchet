<p align="center">
  <img src="./sofagent.png" alt="sofagent-ratchet logo" width="120" />
</p>

# sofagent-ratchet

Loop governance protocol for an LLM self-improvement cycle: results judged by outside criteria,
every turn leaves an asset. [中文](README_CN.md)

## 1. What this is

Loop frameworks teach you how to build a loop; ratchet covers the half they leave out — keeping that loop honest
enough to run in production. Fit test: [05-roles §3](handbook/05-roles.md).
For people and agents who run a self-improving loop and need the ruler out of their reach.

Six commitments: the goal is written before the first run (00), the ruler is external and sha-frozen and never
self-trained (01), readings admit what was not measured (04), a challenger earns promotion in shadow (03), a red team
works on a whitelist copy with declared — not sandboxed — separation (`handbook/02-loop.md` §7), and every turn
leaves an asset (02).

**What "Pareto" means here.** ratchet records a Pareto frontier; it does not search for one. Under three fixed
conditions — the ruler (01), the runner's search strategy, and the stop criterion (`handbook/02-loop-runtime.md` §3) —
every point on the frontier is non-dominated by every other. Change any one of the three and the frontier changes.
This is local Pareto optimality: honest about its scope, not a claim about "the best the model can do". The runner
decides what the next candidate looks like; ratchet only refuses to let a dominated one through.

This repository, `sofagent-ratchet`, is the RATCHET loop governance protocol of the sofagent family. The
name is the claim: RATCHET only counts when it ships as an auditable loop, one turn at a time. Five roles
is the ideal; one-person repos run three values by default (owner = S3) — `handbook/02-loop.md` §1.

## 2. Quickstart

No endpoint, no keys. From the repo root:

```sh
python3 toy/run.py --demo mock
python3 toy/run.py --demo dominated
```

A reading that cannot be produced is reported as `not-measured` — a result, not a gap. Step-by-step: `toy/README.md`;
agents start from `AGENTS.md` (after the demo above). The ten commands (`tools/ratchet.mjs`) for receipt-loop runs
live in `AGENTS.md` §6. `.ratchet/` is local run residue only: not committed, not part of what this repository ships.

## 3. Family

[sofagent](https://github.com/KongFangXun/sofagent) · [s1a](https://github.com/KongFangXun/sofagent-s1a) ·
[seal](https://github.com/KongFangXun/sofagent-seal) · [s1m](https://github.com/KongFangXun/sofagent-s1m) ·
[ratchet](https://github.com/KongFangXun/sofagent-ratchet) · [fdeing](https://github.com/KongFangXun/sofagent-fdeing).
S1A = S1M + SEAL; FDEing is the methodology, RATCHET the driver — neither is a summand.
Names and scope: [`FAMILY.md`](https://github.com/KongFangXun/sofagent/blob/main/FAMILY.md).

## 4. Handbook

Read [`00-plan.md`](handbook/00-plan.md) §1 before the first real run — the pre-flight gate. Build a loop:
[`AGENTS.md`](AGENTS.md) §1 → 00-plan §1–§2; run one: [`02-loop.md`](handbook/02-loop.md) → the commands in
`AGENTS.md` §6. Cards: `templates/` ([overview](templates/README.md)).

## 5. Repository state

11 top-level directories (including hidden `.github/`): `handbook/` (7 chapters: 00–05 + appendix `02-loop-runtime`),
`templates/` (19), `ontology/`, `toy/`, `corpus/` (31), `changelog/`, `tools/`, `skill/`,
`scripts/`, `plugin/`, `.github/`.
Clone only; MITNC-1.1 licensed (source-available, not OSI open source); see `LICENSE` and `PATENTS`.
