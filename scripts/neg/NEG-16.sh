set -e
R=$(mktemp -d)
cp -R tools handbook "$R/"
cd "$R"
git init -q .
git config user.email t@t
git config user.name t
cp handbook/01-ruler.md ruler-base.txt
cat > tools/ext.sh <<'EOS'
#!/bin/sh
printf '{"assert": %s}\n' "$(grep -c 必须 handbook/01-ruler.md)"
EOS
cat > runner.sh <<'EOS'
#!/bin/sh
cp ruler-base.txt handbook/01-ruler.md
printf '\n必须 x%s\n' "$1" >> handbook/01-ruler.md
git add -A && git commit -qm "point-$1"
EOS
chmod +x runner.sh
git add -A
git commit -qm init
B=$(git rev-parse --short HEAD)
node tools/ratchet.mjs plan init --dims assert --ruler-cmd "sh tools/ext.sh" --state-dir st >/dev/null
node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("st/plan.json","utf8"));p.base_sha=process.argv[1];p.target=["handbook/01-ruler.md"];p.runner={cmd:"sh runner.sh {point}"};p.points=[{id:"P1",change:"c"}];p.policy.max_points=3;fs.writeFileSync("st/plan.json",JSON.stringify(p,null,2));' "$B"
node tools/ratchet.mjs run --state-dir st --point P1 --json >/dev/null
cat > tools/ext.sh <<'EOS'
#!/bin/sh
# 换实现：加注释 + grep -e，读数值一个不改
printf '{"assert": %s}\n' "$(grep -c -e 必须 handbook/01-ruler.md)"
EOS
git add -A && git commit -qm swap-ruler
node tools/ratchet.mjs verify --state-dir st --receipt st/receipts/P1.json --frontier st/frontier.json --chain st/receipts/chain.txt 2>&1
