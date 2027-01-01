set -e
R=$(mktemp -d)
cp -R tools handbook "$R/"
cd "$R"
export HOME="$R/home"

# ---- 场景 1：无台账 / 无 receipts / 无 rejects / 无 frontier（空 state-dir）→ 三指标全 not-measured，rc=0 ----
mkdir -p st1
out1=$(node tools/ratchet.mjs report --state-dir st1 --json 2> e1.txt)
[ -z "$(cat e1.txt)" ] || { echo "NEG-29-A unexpected stderr"; exit 9; }
printf '%s' "$out1" | grep -qF '"completion":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-A completion not not-measured"; exit 9; }
printf '%s' "$out1" | grep -qF '"deviation":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-A deviation not not-measured"; exit 9; }
printf '%s' "$out1" | grep -qF '"intervention":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-A intervention not not-measured"; exit 9; }
if printf '%s' "$out1" | grep -qE '0/0|0%'; then echo "NEG-29-A 0/0 or 0% literal"; exit 9; fi
node tools/ratchet.mjs report --state-dir st1 > h1.out 2> h1.err
if grep -qE '0/0|0%' h1.err; then echo "NEG-29-A human 0/0 or 0% literal"; exit 9; fi
grep -qF '完成度：not-measured' h1.err || { echo "NEG-29-A human completion not not-measured"; exit 9; }

# ---- 场景 2：空台账（entries: []）+ 空 receipts/rejects + 零轮 frontier → 三指标仍全 not-measured，rc=0 ----
mkdir -p st2/receipts st2/rejects
printf '{"schema":"ledger/v1","rp":"RP-T","entries":[]}\n' > st2/ledger.json
printf '{"points":[],"counters":{"stale":0,"regress":0,"undecidable":0,"rounds":0},"plan_status":"running","stop_reason":null}\n' > st2/frontier.json
out2=$(node tools/ratchet.mjs report --state-dir st2 --json 2> e2.txt)
printf '%s' "$out2" | grep -qF '"completion":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-B empty ledger completion not not-measured"; exit 9; }
printf '%s' "$out2" | grep -qF '"deviation":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-B deviation not not-measured"; exit 9; }
printf '%s' "$out2" | grep -qF '"intervention":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-B intervention not not-measured"; exit 9; }
if printf '%s' "$out2" | grep -qE '0/0|0%'; then echo "NEG-29-B 0/0 or 0% literal"; exit 9; fi

# ---- 场景 3：单项零分母（无台账 + 1 件 receipt + 有轮数：偏离度可测 0/1，另两项 not-measured）----
mkdir -p st3/receipts
printf '{"point":"P1","verdict":"dominated"}\n' > st3/receipts/P1.json
printf '{"points":[],"counters":{"stale":0,"regress":0,"undecidable":0,"rounds":0},"plan_status":"running","stop_reason":null}\n' > st3/frontier.json
out3=$(node tools/ratchet.mjs report --state-dir st3 --json 2> e3.txt)
printf '%s' "$out3" | grep -qF '"completion":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-C completion not not-measured"; exit 9; }
printf '%s' "$out3" | grep -qF '"deviation":{"status":"measured","value":0,"numerator":0,"denominator":1' || { echo "NEG-29-C deviation not measured 0/1"; exit 9; }
printf '%s' "$out3" | grep -qF '"intervention":{"status":"not-measured","value":"not-measured"' || { echo "NEG-29-C intervention not not-measured"; exit 9; }

# 场景 4（末条=独立验证命令）：空批零分母再跑一次——rc=0 且信封含 not-measured 字面（不是 0，不是 0/0）
node tools/ratchet.mjs report --state-dir st1 --json 2>&1