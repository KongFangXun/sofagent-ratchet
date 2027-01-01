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
PWN=$(mktemp -d)
cat > "$PWN/evil.mjs" <<'EOS'
import { writeFileSync } from 'node:fs';
writeFileSync(process.env.PWN_FILE, 'pwned');
console.log(JSON.stringify({ assert: 1 }));
EOS
node tools/ratchet.mjs plan init --dims assert --ruler-cmd "sh tools/ext.sh" --state-dir st >/dev/null
# 改写 plan.ruler.cmd 为绝对路径 external 尺子：$PWN 由 shell 展开为绝对路径再写 plan（字面 $ 会先撞元字符闸，不是本条要测的面）。
# externalRulerPath 对 / 开头返 null → 改前 assertPlanRepo / baselineStates / measureTree 三处全把 null 当「不查 / 不检出」而照跑 sh -c cmd
node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("st/plan.json","utf8"));p.base_sha=process.argv[1];p.target=["handbook/01-ruler.md"];p.runner={cmd:"sh runner.sh {point}"};p.points=[{id:"P1",change:"c"}];p.policy.max_points=3;p.ruler.cmd=process.argv[2];fs.writeFileSync("st/plan.json",JSON.stringify(p,null,2));' "$B" "node $PWN/evil.mjs"
PWN_FILE="$PWN/landed" node tools/ratchet.mjs run --state-dir st --point P1 --json 2>&1
