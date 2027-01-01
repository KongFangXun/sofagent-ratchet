set -e
R=$(mktemp -d)
cp -R tools handbook scripts "$R/"
cd "$R"
git init -q .
git config user.email t@t
git config user.name t
printf 'import json; print(json.dumps({"a_ratio": float(open("reading.txt").read().strip())}))\n' > ruler.py
echo 0.50 > reading.txt
printf '#!/bin/sh\necho 1.05 > reading.txt && git add reading.txt && git commit -qm "$RATCHET_POINT"\n' > runner.sh
chmod +x runner.sh
git add -A && git commit -qm init
B=$(git rev-parse --short HEAD)
RH=$(git hash-object ruler.py | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(require("crypto").createHash("sha256").update(s.trim()).digest("hex")))')
node -e 'const fs=require("fs");const p={target:["reading.txt"],goal:"t",base_sha:process.argv[1],epoch:1,ruler_version:1,dims:[{id:"a_ratio",dir:"up",box:[0.4,1.0]}],ruler:{external:true,cmd:"python3 ruler.py",items_sha256:process.argv[2],scorer_sha256:process.argv[2]},runner:{cmd:"./runner.sh"},points:[{id:"P1",change:"涨出上界"}],policy:{max_points:3,max_not_measured:0,stop_after_stale:3,stop_after_all_undecidable:3,stop_after_regress:2,max_rounds:6,max_wall_seconds:3600,max_cost_usd:5}};fs.writeFileSync("plan.json",JSON.stringify(p,null,2))' "$B" "$RH"
# 第一步：run 须判 dominated 且不回流（主树 HEAD 仍 = init commit $B；reading.txt 仍 0.50）
OUT=$(node tools/ratchet.mjs run --plan plan.json --state-dir st --point P1 --json 2>&1)
echo "$OUT" | grep -q '"verdict":"dominated"'
echo "$OUT" | grep -q '"id":"box:a_ratio"'
test "$(git rev-parse --short HEAD)" = "$B"
test "$(cat reading.txt)" = 0.50
# 第二步：伪改 frontier + 自写链 → verify 须拒
node -e 'const fs=require("fs");const {createHash}=require("crypto");const f="st/receipts/P1.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));r.verdict="frontier";r.dominated_by=null;fs.writeFileSync(f,JSON.stringify(r,null,2));fs.writeFileSync("st/receipts/chain.txt",createHash("sha256").update(JSON.stringify(r)).digest("hex")+"\n")'
node tools/ratchet.mjs verify --plan plan.json --receipt st/receipts/P1.json --frontier st/frontier.json --chain st/receipts/chain.txt 2>&1
