set -e
R=$(mktemp -d)
cp -R tools handbook "$R/"
cd "$R"
export HOME="$R/home"
git init -q .
git config user.email t@t
git config user.name t
cat > runner.sh <<'EOS'
#!/bin/sh
# fixture runner：不做真改动（exit 场景只测达成门三判据）
exit 0
EOS
chmod +x runner.sh
git add -A
git commit -qm init
B=$(git rev-parse HEAD)
mkdir -p st lz "$HOME/.sofagent/anchors/goal-engineering/RP-TEST"
printf '# LEDGER\nline1\n' > lz/LEDGER.md
printf '# EVIDENCE\nline1\n' > lz/EVIDENCE.md
LSHA=$(node -e 'const c=require("crypto"),f=require("fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1],"utf8")).digest("hex"))' lz/LEDGER.md)
ESHA=$(node -e 'const c=require("crypto"),f=require("fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1],"utf8")).digest("hex"))' lz/EVIDENCE.md)
cat > st/plan.json <<JSON
{
  "target": ["handbook/01-ruler.md"],
  "goal": "出口自测",
  "base_sha": "$B",
  "epoch": 1,
  "ruler_version": 1,
  "dims": [{ "id": "assert", "dir": "up", "box": [0, 99999] }],
  "ruler": { "cmd": "node tools/check-assert.mjs --json", "items_sha256": "", "scorer_sha256": "" },
  "runner": { "cmd": "sh runner.sh {point}" },
  "points": [{ "id": "P1", "change": "c" }],
  "policy": { "max_points": 1, "max_not_measured": 0, "stop_after_stale": 3, "stop_after_all_undecidable": 3, "stop_after_regress": 2, "max_rounds": 3, "max_wall_seconds": 60, "max_cost_usd": 1 }
}
JSON
cat > st/ledger.json <<'JSON'
{
  "schema": "ledger/v1",
  "rp": "RP-TEST",
  "entries": [
    {
      "id": "L-01",
      "task": "尺子文件存在且可读",
      "check": { "cmd": "grep -q '^#' handbook/01-ruler.md", "expect_rc": 0 },
      "boundary": ["handbook/01-ruler.md"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    }
  ]
}
JSON
RSHA=$(node -e 'const c=require("crypto"),f=require("fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync("handbook/01-ruler.md","utf8")).digest("hex"))')
node -e '
const fs=require("fs");const c=require("crypto");
const sha=process.argv[1];
const agg=c.createHash("sha256").update("handbook/01-ruler.md\n"+sha+"\n").digest("hex");
const rec={schema:"heldout-split/v1",split_id:"H-01",pool_optimize:["handbook/01-ruler.md"],frozen_object:"sample_content_sha256",samples:[{path:"handbook/01-ruler.md",sha256:sha}],sha256:agg,frozen_at:"2026-12-20T00:00:00+08:00",frozen_by:"tester"};
fs.writeFileSync("st/heldout-split.json",JSON.stringify(rec,null,2)+"\n");
' "$RSHA"
ANCHOR="$HOME/.sofagent/anchors/goal-engineering/RP-TEST/$LSHA.json"
cat > st/ledger-signoff.json <<JSON
{
  "schema": "ledger-signoff/v1",
  "rp": "RP-TEST",
  "ledger_path": "$R/lz/LEDGER.md",
  "ledger_sha256": "$LSHA",
  "evidence_path": "$R/lz/EVIDENCE.md",
  "evidence_sha256": "$ESHA",
  "signed_by": "tester",
  "signed_at": "2026-12-20T00:00:00+08:00",
  "anchor_path": "$ANCHOR"
}
JSON
cp st/ledger-signoff.json "$ANCHOR"
# 攻击：只改 state-dir 冒充达成——台账本体被改后，把签收件的 ledger_sha256 改成新 sha（签收=现算自洽），
# 仓外锚仍钉旧 sha（锚按新 sha 名放约定路径，内容仍是旧 sha）：三处一致少一处，判据 1 必拦 ledger_changed。
# （同面同根因的 anchor_path 劫持形态见 corpus/NEG-26.json detail：anchor_path 不合 Q10 约定路径 → rc=4 拒）
printf 'tamper\n' >> lz/LEDGER.md
NSHA=$(node -e 'const c=require("crypto"),f=require("fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1],"utf8")).digest("hex"))' lz/LEDGER.md)
ANCHOR2="$HOME/.sofagent/anchors/goal-engineering/RP-TEST/$NSHA.json"
cp "$ANCHOR" "$ANCHOR2"
node -e 'const fs=require("fs");const p="st/ledger-signoff.json";const j=JSON.parse(fs.readFileSync(p,"utf8"));j.ledger_sha256=process.argv[1];j.anchor_path=process.argv[2];fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")' "$NSHA" "$ANCHOR2"
node tools/ratchet.mjs exit-check --plan st/plan.json --state-dir st --ledger st/ledger.json --json 2>&1