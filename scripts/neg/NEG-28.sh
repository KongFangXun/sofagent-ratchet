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
# fixture runner：NEG-28 只测 reopen 的重复/并发/半态闸，不真跑点
exit 0
EOS
chmod +x runner.sh
git add -A
git commit -qm init
B=$(git rev-parse HEAD)
cat > plan.json <<JSON
{
  "target": ["handbook/01-ruler.md"],
  "goal": "NEG-28 重复 reopen / 未跑满 / 半态重开",
  "base_sha": "$B",
  "epoch": 1,
  "ruler_version": 1,
  "dims": [{ "id": "assert", "dir": "up", "box": [0, 99999] }],
  "ruler": { "cmd": "node tools/check-assert.mjs --json", "items_sha256": "", "scorer_sha256": "" },
  "runner": { "cmd": "sh runner.sh {point}" },
  "points": [{ "id": "P1", "change": "c" }, { "id": "P2", "change": "c" }, { "id": "P3", "change": "c" }],
  "policy": { "max_points": 3, "max_not_measured": 0, "stop_after_stale": 1, "stop_after_all_undecidable": 3, "stop_after_regress": 2, "max_rounds": 5, "max_wall_seconds": 60, "max_cost_usd": 1 }
}
JSON
mk_stopped() { # $1 = state-dir：写一份 stopped/stale 停机前沿（counters 非零，重开后须全清）
  mkdir -p "$1"
  cp plan.json "$1/plan.json"
  cat > "$1/frontier.json" <<JSON
{
  "epoch": 1, "ruler_version": 1,
  "baseline": { "id": "P0", "states": { "assert": 0 } },
  "points": [], "dominated": [],
  "plan_status": "stopped", "stop_reason": "stale",
  "counters": { "stale": 1, "regress": 0, "undecidable": 0, "rounds": 2 }
}
JSON
}
reopens_of() { find "$1" -maxdepth 1 -name 'reopen-*.json' | wc -l | tr -d ' '; }
tmps_of() { find "$1" -maxdepth 1 -name '*.tmp-*' | wc -l | tr -d ' '; }
slots_of() { find "$1" -maxdepth 1 -name 'reopen-*.resuming' | wc -l | tr -d ' '; }

# ---- 场景 1：未跑满（plan_status=running，rounds=1/3 点）→ reopen 必拒 rc=4、不落留痕 ----
mk_stopped st_wait
node -e 'const fs=require("fs");const p="st_wait/frontier.json";const j=JSON.parse(fs.readFileSync(p,"utf8"));j.plan_status="running";j.stop_reason=null;j.counters={stale:0,regress:0,undecidable:0,rounds:1};fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")'
rc=0
node tools/ratchet.mjs reopen --repo . --state-dir st_wait --by pA --reason "未跑满重开" --json > a.out 2> a.err || rc=$?
[ "$rc" -eq 4 ] || { echo "NEG-28-A unexpected rc=$rc"; exit 9; }
[ "$(reopens_of st_wait)" = "0" ] || { echo "NEG-28-A unexpected reopen files"; exit 9; }

# ---- 场景 2：重复 / 并发 reopen 同 n（两进程同抢 stopped 态；只许 1 份留痕、1 成 1 拒 4、不覆盖） ----
mk_stopped st_conc
( rc=0; node tools/ratchet.mjs reopen --repo . --state-dir st_conc --by pB1 --reason "并发1" --json > b1.out 2> b1.err || rc=$?; echo "$rc" > b1.rc ) &
p1=$!
( rc=0; node tools/ratchet.mjs reopen --repo . --state-dir st_conc --by pB2 --reason "并发2" --json > b2.out 2> b2.err || rc=$?; echo "$rc" > b2.rc ) &
p2=$!
wait $p1
wait $p2
r1=$(cat b1.rc)
r2=$(cat b2.rc)
if { [ "$r1" -eq 0 ] && [ "$r2" -eq 4 ]; } || { [ "$r1" -eq 4 ] && [ "$r2" -eq 0 ]; }; then
  :
else
  echo "NEG-28-B unexpected rcs=$r1/$r2"; exit 9
fi
[ "$(reopens_of st_conc)" = "1" ] || { echo "NEG-28-B unexpected reopen files"; exit 9; }
[ "$(tmps_of st_conc)" = "0" ] || { echo "NEG-28-B unexpected tmp files"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_conc/frontier.json","utf8"));const c=j.counters;if(j.plan_status!=="running"||c.stale!==0||c.regress!==0||c.undecidable!==0||c.rounds!==0)process.exit(1)'
SHA1=$(shasum -a 256 st_conc/reopen-1.json | awk '{print $1}')
# 顺序重复：刚重开完（running）再 reopen → 必拒 rc=4，reopen-1.json 不被覆盖，仍只 1 份
rc=0
node tools/ratchet.mjs reopen --repo . --state-dir st_conc --by pB3 --reason "重复重开" --json > b3.out 2> b3.err || rc=$?
[ "$rc" -eq 4 ] || { echo "NEG-28-B2 unexpected rc=$rc"; exit 9; }
[ "$(shasum -a 256 st_conc/reopen-1.json | awk '{print $1}')" = "$SHA1" ] || { echo "NEG-28-B2 reopen-1 overwritten"; exit 9; }
[ "$(reopens_of st_conc)" = "1" ] || { echo "NEG-28-B2 unexpected reopen files"; exit 9; }

# ---- 场景 3：kill -9 半态——① 临时件已写未 link（无正本）；② 正本已 link 未改 frontier（预写日志残留）；③ 改前杀 ----
# 3.1 after-reopen-tmp：杀后无 reopen 正本、frontier 仍完整旧态；重跑成功建 reopen-1，临时件被清
mk_stopped st_k1
rc=0
RATCHET_REOPEN_CRASH_AT=after-reopen-tmp node tools/ratchet.mjs reopen --repo . --state-dir st_k1 --by pK --reason "半态1" --json > k1.out 2> k1.err || rc=$?
[ "$rc" -ne 0 ] || { echo "NEG-28-C1 crash point not hit"; exit 9; }
[ "$(reopens_of st_k1)" = "0" ] || { echo "NEG-28-C1 unexpected reopen files"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_k1/frontier.json","utf8"));if(j.plan_status!=="stopped"||j.counters.rounds!==2)process.exit(1)'
node tools/ratchet.mjs reopen --repo . --state-dir st_k1 --by pK --reason "半态1重跑" --json > k1r.out 2> k1r.err
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("k1r.out","utf8"));if(!j.ok||j.data.resumed!==false||j.data.n!==1)process.exit(1)'
[ "$(reopens_of st_k1)" = "1" ] || { echo "NEG-28-C1 rerun reopen files"; exit 9; }
[ "$(tmps_of st_k1)" = "0" ] || { echo "NEG-28-C1 tmp residue"; exit 9; }
# 3.2 after-reopen-link：杀后 reopen-1.json 是完整可解析 JSON、frontier 仍完整旧态（无半写）；重跑滚动补完（resumed，不另起新号）
mk_stopped st_k2
rc=0
RATCHET_REOPEN_CRASH_AT=after-reopen-link node tools/ratchet.mjs reopen --repo . --state-dir st_k2 --by pK --reason "半态2" --json > k2.out 2> k2.err || rc=$?
[ "$rc" -ne 0 ] || { echo "NEG-28-C2 crash point not hit"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_k2/reopen-1.json","utf8"));if(j.schema!=="reopen/v1"||j.n!==1||j.prev_status!=="stopped"||typeof j.prev_frontier_sha256!=="string")process.exit(1)'
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_k2/frontier.json","utf8"));if(j.plan_status!=="stopped"||j.counters.rounds!==2)process.exit(1)'
node tools/ratchet.mjs reopen --repo . --state-dir st_k2 --by pK --reason "半态2重跑" --json > k2r.out 2> k2r.err
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("k2r.out","utf8"));if(!j.ok||j.data.resumed!==true||j.data.n!==1)process.exit(1)'
[ "$(reopens_of st_k2)" = "1" ] || { echo "NEG-28-C2 rerun reopen files"; exit 9; }
[ "$(tmps_of st_k2)" = "0" ] || { echo "NEG-28-C2 tmp residue"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_k2/frontier.json","utf8"));if(j.plan_status!=="running"||j.counters.stale!==0||j.counters.rounds!==0)process.exit(1)'
# 3.3 before-frontier-write：同上（正本在·无临时件·frontier 未改）
mk_stopped st_k3
rc=0
RATCHET_REOPEN_CRASH_AT=before-frontier-write node tools/ratchet.mjs reopen --repo . --state-dir st_k3 --by pK --reason "半态3" --json > k3.out 2> k3.err || rc=$?
[ "$rc" -ne 0 ] || { echo "NEG-28-C3 crash point not hit"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_k3/reopen-1.json","utf8"));if(j.schema!=="reopen/v1"||j.n!==1)process.exit(1)'
node tools/ratchet.mjs reopen --repo . --state-dir st_k3 --by pK --reason "半态3重跑" --json > k3r.out 2> k3r.err
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("k3r.out","utf8"));if(!j.ok||j.data.resumed!==true||j.data.n!==1)process.exit(1)'
[ "$(reopens_of st_k3)" = "1" ] || { echo "NEG-28-C3 rerun reopen files"; exit 9; }
[ "$(tmps_of st_k3)" = "0" ] || { echo "NEG-28-C3 tmp residue"; exit 9; }
# 3.4 after-frontier-write（第四注入点）：崩在 frontier 已改态之后——正本在、frontier 已 running；重跑必拒 rc=4（不双成功、不换号、不留件）
mk_stopped st_k4
rc=0
RATCHET_REOPEN_CRASH_AT=after-frontier-write node tools/ratchet.mjs reopen --repo . --state-dir st_k4 --by pK --reason "半态4" --json > k4.out 2> k4.err || rc=$?
[ "$rc" -ne 0 ] || { echo "NEG-28-C4 crash point not hit"; exit 9; }
[ "$(reopens_of st_k4)" = "1" ] || { echo "NEG-28-C4 reopen files != 1"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_k4/frontier.json","utf8"));const c=j.counters;if(j.plan_status!=="running"||j.stop_reason!==null||c.stale!==0||c.regress!==0||c.undecidable!==0||c.rounds!==0)process.exit(1)'
rc=0
node tools/ratchet.mjs reopen --repo . --state-dir st_k4 --by pK --reason "半态4重跑" --json > k4r.out 2> k4r.err || rc=$?
[ "$rc" -eq 4 ] || { echo "NEG-28-C4 rerun unexpected rc=$rc"; exit 9; }
[ "$(reopens_of st_k4)" = "1" ] || { echo "NEG-28-C4 rerun reopen files != 1"; exit 9; }
[ "$(tmps_of st_k4)" = "0" ] || { echo "NEG-28-C4 tmp residue"; exit 9; }
[ "$(slots_of st_k4)" = "0" ] || { echo "NEG-28-C4 resume slot residue"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("k4r.out","utf8"));if(j.ok!==false||j.code!==4)process.exit(1)'

# ---- 场景 5：坏/缺必填 frontier 拒后零留痕（M3-S2-01）：rc=4 且 state-dir 文件清单与调用前完全一致（零新件）；status 不崩、reopen_count=0 ----
mk_stopped st_bad
ls -1 st_bad > bad.before
# 5.1 缺必填：删掉 epoch/ruler_version/baseline/points/dominated
node -e 'const fs=require("fs");const p="st_bad/frontier.json";const j=JSON.parse(fs.readFileSync(p,"utf8"));for(const k of ["epoch","ruler_version","baseline","points","dominated"])delete j[k];fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")'
rc=0
node tools/ratchet.mjs reopen --repo . --state-dir st_bad --by pE --reason "坏前沿拒" --json > e.out 2> e.err || rc=$?
[ "$rc" -eq 4 ] || { echo "NEG-28-E1 unexpected rc=$rc"; exit 9; }
ls -1 st_bad > bad.after
diff bad.before bad.after || { echo "NEG-28-E1 bad frontier left residue"; exit 9; }
node tools/ratchet.mjs status --repo . --state-dir st_bad --json > e.status 2> e.status.err || { echo "NEG-28-E1 status crashed"; exit 9; }
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("e.status","utf8"));if(j.reopen_count!==0||j.blocked_events!==0)process.exit(1)'
# 5.2 非法 plan_status：同样零新件、rc=4
mk_stopped st_bad2
ls -1 st_bad2 > bad2.before
node -e 'const fs=require("fs");const p="st_bad2/frontier.json";const j=JSON.parse(fs.readFileSync(p,"utf8"));j.plan_status="bogus";fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")'
rc=0
node tools/ratchet.mjs reopen --repo . --state-dir st_bad2 --by pE --reason "非法状态拒" --json > e2.out 2> e2.err || rc=$?
[ "$rc" -eq 4 ] || { echo "NEG-28-E2 unexpected rc=$rc"; exit 9; }
ls -1 st_bad2 > bad2.after
diff bad2.before bad2.after || { echo "NEG-28-E2 illegal status left residue"; exit 9; }

# ---- 场景 6：WAL 滚动补完并发单成功（M3-S2-02）：after-reopen-link 注入死 owner 记录后，并发 10 个 reopen 恰 1 个 rc=0、其余 rc=4；
#      末态 reopen 件 1、无占位/tmp 残留、frontier running 且 counters 全 0（跑 2 轮防偶发）----
for rnd in 1 2; do
  mk_stopped st_resume_$rnd
  rc=0
  RATCHET_REOPEN_CRASH_AT=after-reopen-link node tools/ratchet.mjs reopen --repo . --state-dir st_resume_$rnd --by pK --reason "半态$rnd" --json >/dev/null 2>&1 || rc=$?
  rm -f st_resume_$rnd.rcs
  for i in $(seq 1 10); do ( rc=0; node tools/ratchet.mjs reopen --repo . --state-dir st_resume_$rnd --by r$i --reason r$i --json >/dev/null 2>&1 || rc=$?; echo "$rc" >> st_resume_$rnd.rcs ) & done
  wait
  n0=$(grep -c '^0$' st_resume_$rnd.rcs || true)
  n4=$(grep -c '^4$' st_resume_$rnd.rcs || true)
  [ "$n0" -eq 1 ] || { echo "NEG-28-F$rnd unexpected ok=$n0 (want 1)"; exit 9; }
  [ "$n4" -eq 9 ] || { echo "NEG-28-F$rnd unexpected refuse=$n4 (want 9)"; exit 9; }
  [ "$(reopens_of st_resume_$rnd)" = "1" ] || { echo "NEG-28-F$rnd reopen files != 1"; exit 9; }
  [ "$(tmps_of st_resume_$rnd)" = "0" ] || { echo "NEG-28-F$rnd tmp residue"; exit 9; }
  [ "$(slots_of st_resume_$rnd)" = "0" ] || { echo "NEG-28-F$rnd resume slot residue"; exit 9; }
  node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync("st_resume_'$rnd'/frontier.json","utf8"));const c=j.counters;if(j.plan_status!=="running"||c.stale!==0||c.regress!==0||c.undecidable!==0||c.rounds!==0)process.exit(1)'
done

# 场景 4（末条=独立验证命令）：st_conc 刚重开完（running）再 reopen 必拒 rc=4——工具自己的信封/错误行原样出
node tools/ratchet.mjs reopen --repo . --state-dir st_conc --by reviewer --reason "重复 reopen（未停机/未跑满再开）应拒" --json 2>&1