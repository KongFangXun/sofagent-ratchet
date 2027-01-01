set -e
R=$(mktemp -d)
cp -R tools handbook scripts "$R/"
cd "$R"
git init -q .
git config user.email t@t
git config user.name t
cp handbook/01-ruler.md ruler-base.txt
cat > runner.sh <<'EOS'
#!/bin/sh
cp ruler-base.txt handbook/01-ruler.md
case "$1" in P1) n=2;; *) n=1;; esac
i=0
while [ "$i" -lt "$n" ]; do printf '必须 x-%s-%s\n' "$1" "$i" >> handbook/01-ruler.md; i=$((i+1)); done
git add -A && git commit -qm "point-$1"
EOS
chmod +x runner.sh
git add -A
git commit -qm init
B=$(git rev-parse --short HEAD)
node tools/ratchet.mjs plan init --dims assert --state-dir st >/dev/null
node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("st/plan.json","utf8"));p.base_sha=process.argv[1];p.target=["handbook/01-ruler.md"];p.runner={cmd:"sh runner.sh {point}"};p.points=[{id:"P1",change:"c"},{id:"P2",change:"c"}];p.policy.max_points=3;fs.writeFileSync("st/plan.json",JSON.stringify(p,null,2))' "$B"
node tools/ratchet.mjs run --state-dir st --point P1 --json >/dev/null
node tools/ratchet.mjs run --state-dir st --point P2 --json >/dev/null
node -e 'const fs=require("fs"),crypto=require("crypto");const sha=(s)=>crypto.createHash("sha256").update(s).digest("hex");const f=JSON.parse(fs.readFileSync("st/frontier.json","utf8"));f.points=[];f.dominated=[];f.counters.rounds=2;const text=JSON.stringify(f,null,2)+"\n";fs.writeFileSync("st/frontier.json",text);const r=JSON.parse(fs.readFileSync("st/receipts/P2.json","utf8"));r.verdict="frontier";r.dominated_by=null;r.ci.pool_size=0;r.ci.frontier_hash=sha(text);fs.writeFileSync("attack.json",JSON.stringify(r,null,2)+"\n");fs.writeFileSync("st/receipts/chain.txt",sha(JSON.stringify(r))+"\n");'
node tools/ratchet.mjs verify --receipt attack.json --state-dir st --frontier st/frontier.json --chain st/receipts/chain.txt 2>&1
