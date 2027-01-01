set -e
R=$(mktemp -d)
cp -R tools handbook "$R/"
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

printf 'A1\n' > target.txt
# 运行期删 lease（模拟外部清理/误删）：看门狗读缺件必须 fail-open——不判死、不抛错、owner 不崩；随后正常提交使 run 走完
cat > runner.sh <<EOS
#!/bin/sh
rm -f "$R/st/lease.json"
sleep 3
printf 'B1\n' >> target.txt
git add target.txt
git commit -qm runner-B
EOS
chmod +x runner.sh
git add -A
git commit -qm base-A
BASE=$(git rev-parse HEAD)
RULER_BLOB=$(git rev-parse HEAD:tools/measure-fixture.mjs)
RULER_HASH=$(printf '%s' "$RULER_BLOB" | shasum -a 256 | awk '{print $1}')

cat > plan.json <<JSON
{
  "target": ["target.txt"],
  "goal": "NEG-31 reaper lease 缺件 fail-open",
  "base_sha": "$BASE",
  "epoch": 1, "ruler_version": 1,
  "dims": [{ "id": "assert", "dir": "up", "box": [0, 99999] }],
  "ruler": { "external": true, "cmd": "node tools/measure-fixture.mjs", "items_sha256": "$RULER_HASH", "scorer_sha256": "$RULER_HASH" },
  "runner": { "cmd": "sh runner.sh {point}" },
  "points": [{ "id": "P1", "change": "c" }],
  "policy": { "max_points": 1, "max_not_measured": 0, "stop_after_stale": 3, "stop_after_all_undecidable": 3, "stop_after_regress": 2, "max_rounds": 3, "max_wall_seconds": 1, "max_cost_usd": 1 }
}
JSON

# max_wall_seconds=1 → lease deadline 1s；看门狗 1s 一查；runner 删 lease 后 sleep 3 再提交：
# 修前：watchGroup 读缺 lease 抛 Fatal 穿透 setInterval → rc=1 崩出（无 verdict）；
# 修后：本轮 fail-open 跳过，runner 正常收尾 rc=0 verdict=frontier（不判死、不写 rejects、不崩）。
RATCHET_POINT_TIMEOUT=10 RATCHET_WATCHDOG_INTERVAL=1 node tools/ratchet.mjs run --point P1 --plan plan.json --state-dir "$R/st" --json 2>&1