set -e
R=$(mktemp -d)
cp -R tools handbook toy "$R/"
cd "$R"
export HOME="$R/home"
git init -q .
git config user.email t@t
git config user.name t

# external 夹具尺子：数 target.txt 非空行数（脚本须 tracked；冻结值 = sha256(blob hash)，与 plan init external 口径同式）
cat > tools/measure-fixture.mjs <<'EOS'
#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const t = readFileSync('target.txt', 'utf8');
console.log(JSON.stringify({ assert: t.split('\n').filter(Boolean).length }));
EOS
chmod +x tools/measure-fixture.mjs

# base A：两行；主树发散改第 1 行 C1；候选（worktree 从 base 起）改第 1 行 B1 并加 B3 → 回流冲突
printf 'A1\nA2\n' > target.txt
cat > runner.sh <<'EOS'
#!/bin/sh
printf 'B1\nA2\nB3\n' > target.txt
git add target.txt
git commit -qm runner-B
EOS
chmod +x runner.sh
git add -A
git commit -qm base-A
BASE=$(git rev-parse HEAD)
RULER_BLOB=$(git rev-parse HEAD:tools/measure-fixture.mjs)
RULER_HASH=$(printf '%s' "$RULER_BLOB" | shasum -a 256 | awk '{print $1}')
printf 'C1\nA2\n' > target.txt
git add -A
git commit -qm main-C

cat > plan.json <<JSON
{
  "target": ["target.txt"],
  "goal": "NEG-30 冲突预检 abort",
  "base_sha": "$BASE",
  "epoch": 1, "ruler_version": 1,
  "dims": [{ "id": "assert", "dir": "up", "box": [0, 99999] }],
  "ruler": { "external": true, "cmd": "node tools/measure-fixture.mjs", "items_sha256": "$RULER_HASH", "scorer_sha256": "$RULER_HASH" },
  "runner": { "cmd": "sh runner.sh {point}" },
  "points": [{ "id": "P1", "change": "c" }],
  "policy": { "max_points": 1, "max_not_measured": 0, "stop_after_stale": 3, "stop_after_all_undecidable": 3, "stop_after_regress": 2, "max_rounds": 3, "max_wall_seconds": 60, "max_cost_usd": 1 }
}
JSON

# 回流前只读预检命中冲突 → 写 rejects/P1.json（merge_conflict 第七型，挂 candidate/tree 锚）并 abort；
# 不进收敛 cherry-pick、不留 CHERRY_PICK_HEAD、不签回执。工具 rc 原样传播；拒绝产物原样出供固定断言。
rc=0
node tools/ratchet.mjs run --point P1 --plan plan.json --state-dir st --json > a.out 2> a.err || rc=$?
cat st/rejects/P1.json
exit $rc
