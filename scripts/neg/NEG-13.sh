R=$(mktemp -d) && cp -R tools handbook scripts "$R/" && cd "$R" && git init -q . && git config user.email t@t && git config user.name t && cp handbook/01-ruler.md ruler-base.txt && cat > runner.sh <<'RUNNER'
#!/bin/sh
cp ruler-base.txt handbook/01-ruler.md
case "$1" in
  p1) printf '\n必须 a\n必须 b\n' >> handbook/01-ruler.md ;;
  p2) printf '\nx1\nx2\nx3\nx4\nx5\n' >> handbook/01-ruler.md ;;
  p3) printf '\n必须 c\nx6\nx7\n' >> handbook/01-ruler.md ;;
esac
git add -A && git commit -qm "point-$1"
RUNNER
chmod +x runner.sh && git add -A && git commit -qm init && B=$(git rev-parse --short HEAD) && node tools/ratchet.mjs plan init --dims assert,length,terms --out plan.json >/dev/null && node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("plan.json","utf8"));p.base_sha=process.argv[1];p.runner={cmd:"sh runner.sh {point}"};p.points=[{id:"p1",change:"c"},{id:"p2",change:"c"},{id:"p3",change:"c"}];p.policy.max_rounds=9;fs.writeFileSync("plan.json",JSON.stringify(p,null,2))' "$B" && node tools/ratchet.mjs run --plan plan.json --state-dir st --point p1 --json >/dev/null && node tools/ratchet.mjs run --plan plan.json --state-dir st --point p2 --json >/dev/null && cp st/frontier.json fb.json && node tools/ratchet.mjs run --plan plan.json --state-dir st --point p3 --json >/dev/null ; node -e 'const fs=require("fs");const f="st/receipts/p3.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));r.delta.assert.ci95=[1,1];fs.writeFileSync(f,JSON.stringify(r,null,2))' && node tools/ratchet.mjs verify --plan plan.json --receipt st/receipts/p3.json --frontier fb.json 2>&1
