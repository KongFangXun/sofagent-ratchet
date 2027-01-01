#!/usr/bin/env bash
# ratchet 自检：工具面一条命令跑全——两尺无参、八件 selftest、corpus 全量反例（几条跑几条）+ 1 lint（tools/*.mjs 与 tools/lib/*.mjs 逐件 node --check）。
# Ratchet self-check: rulers (no-arg), eight selftests, all corpus/NEG-*.json cases (counted at runtime) + lint (node --check on every tools/*.mjs and tools/lib/*.mjs).
# 退出码：全过 0；任一红即非 0 并点名。反例复制源一律绝对路径，须从仓根执行。
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
fail=0
ok()   { echo "ok   $1"; }
bad()  { echo "FAIL $1"; fail=$((fail + 1)); }

# 1. 两尺无参：默认路径须指向仓内实存文件（05-ruler.md 改名后两把尺都 ENOENT 过）
for t in check-assert check-terms; do
  if (cd "$root" && node "tools/$t.mjs" --json >/dev/null 2>&1); then ok "$t 无参"; else bad "$t 无参（默认路径坏）"; fi
done

# 2. 七件 selftest（与末尾 reaper 合计八件 selftest）：两尺 + lib 五件（baseline-check / isolate / stop-policy / constraint-dir / heartbeat）。reaper 不在此段——reaper selftest 用 scope:'group'，不杀邻居；
#    仍放末尾是保守序（历史上 'uid' 路径会 SIGTERM 同 uid「基线之后新增的 pid」，与下面几百个短命 node 抢窗口）
for s in tools/check-assert.mjs tools/check-terms.mjs tools/lib/baseline-check.mjs tools/lib/isolate.mjs tools/lib/stop-policy.mjs tools/lib/constraint-dir.mjs tools/lib/heartbeat.mjs; do
  if (cd "$root" && node "$s" --selftest 2>&1 | grep -q 'selftest PASS'); then ok "selftest $s"; else bad "selftest $s"; fi
done

# 2.5 跨仓误用闸（必红样本）：plan 的 runner 指向本仓不存在的脚本时，status 须 rc=2 并点名「属于另一个仓」。
#     policy 写全八项：loadPlan 现按 plan.schema.json 校验，短 policy 会先被「须为整数」拦住、走不到跨仓闸。
#     修前实测：兄弟仓的 plan 被本仓读走，status 报 exhausted / rc=0，调用方读成「已穷尽」——空转无人察觉。
tmpd=$(mktemp -d)
cat > "$tmpd/plan.json" <<'JSON'
{"target":["AGENTS.md"],"goal":"跨仓误用样本","base_sha":"0000000","epoch":1,"ruler_version":1,
 "dims":[{"id":"x","dir":"up","box":[0,1]}],
 "ruler":{"external":true,"cmd":"node tools/no-such-ruler.js"},
 "runner":{"cmd":"node tools/no-such-runner.js"},
 "points":[{"id":"p1","change":"c","dims":["x"]}],
 "policy":{"max_points":1,"max_not_measured":0,"stop_after_stale":3,"stop_after_all_undecidable":3,"stop_after_regress":2,"max_rounds":3,"max_wall_seconds":60,"max_cost_usd":1}}
JSON
out=$(cd "$root" && node tools/ratchet.mjs status --plan "$tmpd/plan.json" --repo . 2>&1); rc=$?
if [ "$rc" -eq 2 ] && echo "$out" | grep -q '属于另一个仓'; then ok "跨仓 plan 判 2"; else bad "跨仓 plan 未判 2（rc=${rc}）"; fi
rm -rf "$tmpd"

# 2.6 默认 state-dir 按仓分目录（必红样本）：同父目录两仓不得共用一份 plan / frontier。
#     先给临时 state-dir 造一份 frontier 骨架：status 对「无 plan 无档案」的空目录判 2（没开始 ≠ 在跑），
#     直接拿缺省 state-dir 跑，本机与 CI 会因仓外有没有 `.ratchet/` 而读数不同（环境噪声）。
d0=$(mktemp -d)
echo '{"points":[],"counters":{"stale":0,"regress":0,"undecidable":0,"rounds":0},"plan_status":"running","stop_reason":null}' > "$d0/frontier.json"
d1=$(cd "$root" && node tools/ratchet.mjs status --state-dir "$d0" --json 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.next_action?'has':'none')})")
rm -rf "$d0"
if [ "$d1" = "has" ]; then ok "status 带 next_action"; else bad "status 缺 next_action"; fi
sd=$(cd "$root" && node tools/ratchet.mjs --help 2>&1 | grep -c '<仓同级>/.ratchet/<仓名>/')
if [ "$sd" -ge 1 ]; then ok "HELP 声明按仓分目录"; else bad "HELP 未声明按仓分目录"; fi

# 2.7 MODALS 双份一致（机械断言）：tools/ratchet.mjs 内联的 MODALS 与 tools/check-assert.mjs 的一份须逐字同表、同序。
#     原先只靠注释「两处同改」的自觉——terms 维基线虚高正是「两份词表分裂」的事故形态（一处改了、另一处没跟上）。
#     用正则各抽一份数组、去空白归一后逐字比；不等即 FAIL 并把两份表都打出来点名。
modals_norm() { grep -oE "const MODALS = \[[^]]*\]" "$1" | sed -E "s/const MODALS = //; s/[[:space:]]//g"; }
m_ratchet=$(modals_norm "$root/tools/ratchet.mjs")
m_assert=$(modals_norm "$root/tools/check-assert.mjs")
if [ -n "$m_ratchet" ] && [ "$m_ratchet" = "$m_assert" ]; then
  ok "MODALS 双份一致（ratchet.mjs = check-assert.mjs）"
else
  bad "MODALS 分裂：tools/ratchet.mjs 与 tools/check-assert.mjs 两份表不一致（须逐字同表同序、两处同改）"
  echo "  tools/ratchet.mjs      : ${m_ratchet:-<未取到>}"
  echo "  tools/check-assert.mjs : ${m_assert:-<未取到>}"
fi

# 2.8 未知命令 rc=2 且不出栈（必红样本）：die() 须在顶层 try 内——改前「未知命令」的 die 在 try 外，
#     Fatal 无人接 → rc=1 + 裸 Node 栈迹（含源码行），set -e 脚本无从分辨「用错」与「工具炸了」。
#     与 2.5 跨仓闸同口径：只看 rc 与 stderr 首行形态。
uc=$(cd "$root" && node tools/ratchet.mjs no-such-command-xyz </dev/null 2>&1 >/dev/null); rc=$?
if [ "$rc" -eq 2 ] && printf '%s' "$uc" | head -1 | grep -q '^未知命令：'; then ok "未知命令 rc=2 不出栈"
else bad "未知命令未判 2（rc=${rc}，首行：$(printf '%s' "$uc" | head -1 | cut -c1-60)）——die 须在顶层 try 内"; fi

# 2.9 plan 根值为 null / 数组 / 标量须 rc=2 不出栈（必红样本）：三者都是合法 JSON，readJson 放行；
#     改前 loadPlan 直接取 plan[k]，对 null 抛 TypeError（非 Fatal）→ rc=1 + 裸栈迹。与「坏 JSON」「缺宪法项」
#     同属输入错，须同一 rc。四种根值逐个打；空对象 {} 的「缺宪法项」文案是对照组，不在此段。
for pv in 'null' '[]' '"str"' '42'; do
  d9=$(mktemp -d); echo "$pv" > "$d9/plan.json"
  p9=$(cd "$root" && node tools/ratchet.mjs status --plan "$d9/plan.json" --state-dir "$d9" </dev/null 2>&1 >/dev/null); rc9=$?
  rm -rf "$d9"
  if [ "$rc9" -eq 2 ] && printf '%s' "$p9" | head -1 | grep -q '^plan 根值须为对象：'; then ok "plan 根值 ${pv} rc=2 不出栈"
  else bad "plan 根值 ${pv} 未判 2（rc=${rc9}，首行：$(printf '%s' "$p9" | head -1 | cut -c1-60)）——loadPlan 须先判根值类型"; fi
done

# 2.10 入口层统一校验（必红样本，S2 十洞同根因）：解析 · 分发 · 读档此前散在 try 外、各自判——
#     改前实测：原型链命令出「工具失败」、未知命令 + --help 洗成 rc=0、旗标缺值 rc=1 带 11 行栈迹、等号 / 拼错旗标静默吞掉退缺省档、
#     FIFO 挂死（alarm 杀出 rc=142）、frontier 根值为数组 rc=0 出绿。现一律 rc=2 + 人话首行 + 不出栈。
#     判据 = rc 与 stderr 首行（人话）；「不出栈」以首行不是 file:// 路径计。合法对照组两条（status --help / plan init 缺 dims）须仍绿 / 仍按口径红。
ent() { local d="$1"; shift; (cd "$d" && node tools/ratchet.mjs "$@" </dev/null 2>&1 >/dev/null); }
d10=$(mktemp -d); mkfifo "$d10/fifo"
exp2() { # $1=标签 $2=期望首行前缀；余参为工具 argv
  local label="$1" prefix="$2"; shift 2
  local out rc; out=$(ent "$root" "$@"); rc=$?
  if [ "$rc" -eq 2 ] && printf '%s' "$out" | head -1 | grep -qF -- "$prefix" && ! printf '%s' "$out" | head -1 | grep -q '^file://'; then
    ok "入口层 ${label} rc=2 不出栈"
  else bad "入口层 ${label} 未按口径拒（rc=${rc}，首行：$(printf '%s' "$out" | head -1 | cut -c1-60)）"; fi
}
exp2 "原型链命令 toString"   "未知命令：toString"            toString
exp2 "未知命令 + --help 洗白" "未知命令：no-such"            no-such --help
exp2 "旗标缺值 --plan"        "--plan 缺值"                  status --plan
exp2 "等号写法 --plan=x"      "旗标不接受等号写法"          status "--plan=$d10/nope.json"
exp2 "拼错旗标 --Frontier"    "未知旗标：--Frontier"         verify --Frontier "$d10/nope.json"
exp2 "FIFO 当 plan"           "plan不是普通文件"             status --plan "$d10/fifo"
# FIFO 另加一道超时闸：改前 readFileSync 对 FIFO 等写端永久阻塞（alarm 杀出 rc=142）——只看 rc 会漏「挂死」这一形态。
fo=$(cd "$root" && perl -e 'alarm 3; exec @ARGV' node tools/ratchet.mjs status --plan "$d10/fifo" </dev/null 2>&1 >/dev/null); rc=$?
if [ "$rc" -eq 2 ] && printf '%s' "$fo" | head -1 | grep -qF '不是普通文件'; then ok "入口层 FIFO 当 plan 不挂死 rc=2"
else bad "入口层 FIFO 当 plan 挂死或未判 2（rc=${rc}）——readJson 须先 statSync 判普通文件"; fi
rm -rf "$d10"
# frontier 根值须为对象（必红样本）：数组 / null 是合法 JSON，改前 readJson 放行 → status 对 [] 报 rounds: 0、rc=0 出绿。
#     state-dir 内不放 plan.json（放了会先被「缺宪法项」拦、走不到 frontier 读点）；三种根值逐个打。
for fv in '[]' 'null' '"str"'; do
  d10v=$(mktemp -d); echo "$fv" > "$d10v/frontier.json"
  vo=$(cd "$root" && node tools/ratchet.mjs status --state-dir "$d10v" </dev/null 2>&1 >/dev/null); rcv=$?
  rm -rf "$d10v"
  if [ "$rcv" -eq 2 ] && printf '%s' "$vo" | head -1 | grep -qF 'frontier 根值须为对象'; then ok "frontier 根值 ${fv} rc=2"
  else bad "frontier 根值 ${fv} 未判 2（rc=${rcv}，首行：$(printf '%s' "$vo" | head -1 | cut -c1-60)）——loadFrontier 须先判根值类型"; fi
done
# EACCES 不洗成缺省档（必红样本）：改前 existsSync 吞掉权限错 → 报「不存在」→ 读缺省档。chmod 000 对 root 无效，仅非 root 跑。
d10e=$(mktemp -d); mkdir -p "$d10e/st"; echo '{"points":[]}' > "$d10e/st/plan.json"; chmod 000 "$d10e/st/plan.json"
eo=$(cd "$root" && node tools/ratchet.mjs status --state-dir "$d10e/st" </dev/null 2>&1 >/dev/null); rce=$?
chmod 644 "$d10e/st/plan.json"; rm -rf "$d10e"
if [ "$(id -u)" -ne 0 ] && [ "$rce" -eq 2 ] && printf '%s' "$eo" | head -1 | grep -qE '不可读|坏 JSON'; then ok "入口层 EACCES 不洗成缺省档 rc=2"
elif [ "$(id -u)" -eq 0 ]; then ok "入口层 EACCES 用例 root 下跳过（chmod 000 无效）"
else bad "入口层 EACCES 被洗成缺省档（rc=${rce}，首行： $(printf '%s' "$eo" | head -1 | cut -c1-60)）"; fi
# 合法对照组：入口层收紧不得误杀——status --help 须 rc=0；plan init 缺 --dims 须 rc=2 且是既有文案（init 是子词不是旗标）。
hc=$(cd "$root" && node tools/ratchet.mjs status --help </dev/null 2>&1 >/dev/null); rch=$?
if [ "$rch" -eq 0 ] && [ -z "$hc" ]; then ok "入口层 合法 status --help 仍 rc=0"; else bad "入口层 合法 status --help 被误杀（rc=${rch}）"; fi
pi=$(cd "$root" && node tools/ratchet.mjs plan init </dev/null 2>&1 >/dev/null); rcp=$?
if [ "$rcp" -eq 2 ] && printf '%s' "$pi" | head -1 | grep -qF 'plan init 缺 --dims'; then ok "入口层 plan init 仍走原闸（init 是子词）"
else bad "入口层 plan init 被未知旗标闸误杀（rc=${rcp}，首行：$(printf '%s' "$pi" | head -1 | cut -c1-60)）"; fi

n_neg=0
# 3.0 仓外固定断言：每条反例的「期望拒绝形态」（need_sig）与「独立验证命令」（vcmd）住 scripts/neg-assertions.json + scripts/neg/<ID>.sh，
#     与 corpus/*.json 不同文件、不同权限面；判定不看 corpus 的任何字段。装载在本脚本运行期（neg_load），本脚本不含断言表正文——
#     单次提交改 vcmd 不再能顺手改掉判定行：判定循环（rc≠0 ∧ 含 need_sig）留在本脚本，断言表在另一文件，CI 另以 sha256 钉本脚本的判定循环。
#     第一版（已废）：只校验 how_to_feed 的命令文本与输出（白名单 + 特征串 + 固定标记）。
#     红队实测攻破：how_to_feed 换成
#         node tools/ratchet.mjs --help >/dev/null 2>&1; echo 'prev 链断裂/重放 NEG01-replay-rejected'
#     三层闸全过、rc=0 —— 命令文本可以照抄特征串、输出可以自己 echo，「标记来自工具真拒绝」与「命令自己 echo」不可区分。
#     根因：判据取自可被同一次提交改掉的语料字段，违反 handbook/02-loop.md §10「八类必拒：自指锚」。
#     现行判据：how_to_feed 降级为「怎么造这个反例」的记录字段，**只做完整性检查（空即红），不执行、其输出不参与判定**；
#     口径登记：how_to_feed 为记录字段——判据仅核对非空 + neg_tool 工具形态 + mktemp -d 沙箱形态，不判逐字节相等；
#     冻结基线 NEG-01..23 显式列在 scripts/neg-BASELINE.json（frozen_ids），不改，历史「feed 与脚本非逐字节相等」属记录质量问题；
#     新件（NEG-24 起）按同批纪律做到 how_to_feed 与 scripts/neg/<ID>.sh 逐字节相等（审计口径，非本脚本判据）。
#     「反例被拦住」一律由 scripts/neg/<ID>.sh 的**独立验证命令**（vcmd）判定：
#       ① vcmd 造出反例后跑工具，工具调用是**最后一条命令**（脚本因此直接读到工具自己的 rc）；
#       ② vcmd 不含任何标记 echo、不含 test/grep 之类自判，只在必要时用 `exit $RC` 传播工具 rc、
#          或用 `cat st/rejects/*.json` 把工具自己写出的拒绝产物原样打到输出上；
#       ③ 判定 = rc≠0 且输出含 neg-assertions.json 里本条固定的拒绝特征串 need_sig（grep -F 定串匹配）。
#     加第 24 条反例时必须同批补 scripts/neg-assertions.json 一项 + scripts/neg/NEG-24.sh（否则报「无仓外固定断言」）；条数仍由下面循环计数，不写死。
#     vcmd 为独立 .sh 文件（`sh -c "$(cat …)"` 装载）：命令体里含嵌套 heredoc（runner.sh 的 case 分支带 `)`）时，
#     内联 `$(cat <<'VEOF' …)` 会被 bash 的 $( ) 括号扫描误判成提前闭合，故一律走文件。
# 装载断言表：node 读 JSON → 按 ID 吐三行（need_sig / vcmd 文件路径 / 可选 expected_rc，空即缺省按 rc≠0），bash 逐行切。
neg_load() {
  local id="$1" j rest
  # 断言项可选 expected_rc（第三行）：有则判定 rc == expected_rc；缺省按 rc≠0（历史 24 条不受影响）
  j=$(node -e '
    const fs=require("fs");const t=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const e=t[process.argv[2]];
    if(!e){process.exit(3)}
    process.stdout.write(String(e.need_sig)+"\n"+String(e.vcmd)+"\n"+(e.expected_rc===undefined?"":String(e.expected_rc)));' "$root/scripts/neg-assertions.json" "$id") || return 1
  # 命令替换会吃掉行尾换行：第三行缺失时 rest 里没有换行，`${rest#*$'\n'}` 对无匹配原样返回——
  # 必须显式比对「切完是否变了」，否则旧 24 条（无 expected_rc）会把 vcmd 路径误当 rc 整数而全判装载失败。
  need_sig=${j%%$'\n'*}
  vcmd_file=""
  expect_rc=""
  if [ "$j" != "$need_sig" ]; then
    rest=${j#*$'\n'}
    vcmd_file=${rest%%$'\n'*}
    if [ "$rest" != "$vcmd_file" ]; then expect_rc=${rest#*$'\n'}; fi
  fi
  [ -n "$need_sig" ] && [ -n "$vcmd_file" ] || return 1
  if [ -n "$expect_rc" ]; then
    case "$expect_rc" in
      ''|*[!0-9]*) return 1 ;;
    esac
  fi
  vcmd=$(cat "$root/$vcmd_file") || return 1
  [ -n "$vcmd" ] || return 1
  return 0
}

neg_tool() {
  need_tool=''; need_sandbox=1
  case "$1" in
    NEG-01|NEG-02|NEG-03|NEG-04|NEG-05|NEG-07|NEG-10|NEG-13|NEG-14|NEG-15|NEG-16|NEG-17|NEG-19|NEG-20|NEG-21|NEG-22) need_tool='ratchet.mjs verify' ;;
    NEG-06|NEG-08|NEG-09|NEG-23|NEG-24|NEG-30|NEG-31) need_tool='ratchet.mjs run' ;;
    NEG-11) need_tool='outOfScope' ;;
    NEG-12) need_tool='ratchet.mjs replan' ;;
    NEG-25) need_tool='ratchet.mjs ledger lint' ;;
    NEG-26|NEG-27) need_tool='ratchet.mjs exit-check' ;;
    NEG-28) need_tool='ratchet.mjs reopen' ;;
    NEG-29) need_tool='ratchet.mjs report' ;;
    NEG-18) need_tool='grep -nE'; need_sandbox=0 ;;
    *) return 1 ;;
  esac
  return 0
}

# 3.0a 空 corpus glob 防幻影迭代：glob 不匹配时 `for f in .../NEG-*.json` 会把字面量带进循环，
#      空 corpus 也会多跑 1 次（n_neg=1 假计数）并吐 node ENOENT 栈；循环前开 nullglob、循环后还原原值。
_rc_nullglob_was=$(shopt -q nullglob && echo 1 || echo 0)
shopt -s nullglob
for f in "$root"/corpus/NEG-*.json; do
  n_neg=$((n_neg + 1))
  id=$(basename "$f" .json)
  # 取值器：单独 fork 一个 node 读字段（避开 bash 里的 JSON 解析）。
  # 坑（历史）：旧版 reaper selftest 走 'uid' 路径，会 SIGTERM「基线之后新增的 pid」，落进窗口时本 node 被杀 → stdout 空、rc=143；
  #     旧版把这种「被杀」当成「字段真为空」，于是假红「FAIL <id> 无 how_to_feed」。
  #     现 reaper selftest 用 scope:'group'，不杀邻居；按 exit code 重试（最多 3 次、间隔 200ms）仍保留，仍非 0 就把失败如实上报，不与「字段为空」混为一谈。
  meta() {
    local out c n=0
    while [ "$n" -lt 3 ]; do
      out=$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(String(j[process.argv[2]]??''))" "$f" "$1")
      c=$?
      [ "$c" -eq 0 ] && { printf '%s' "$out"; return 0; }
      n=$((n + 1)); sleep 0.2
    done
    return "$c"
  }
  # how_to_feed 只用于「反例文件是否完整」——空即红；它的命令与输出一律不参与判定。
  if ! cmd=$(meta how_to_feed); then bad "$id 取 how_to_feed 失败（node 异常/被信号打断）"; continue; fi
  [ -z "$cmd" ] && { bad "$id 无 how_to_feed"; continue; }
  # 仓外固定断言（见 3.0）：缺断言即红——新增反例必须同批补 scripts/neg-assertions.json 一项 + scripts/neg/<ID>.sh。
  if ! neg_load "$id"; then bad "$id 无仓外固定断言（须补 scripts/neg-assertions.json 一项 + scripts/neg/$id.sh）"; continue; fi
  [ -z "$vcmd" ] && { bad "$id 的独立验证命令为空"; continue; }
  # 语料记录一致性（见 3.0b）：how_to_feed 必须是「真造反例」的命令，否则判红并点名。
  if ! neg_tool "$id"; then bad "$id 无工具形态断言（须在 scripts/ratchet-check.sh 的 neg_tool 里补一行）"; continue; fi
  case "$cmd" in
    *"$need_tool"*) ;;
    *) bad "$id 的 how_to_feed 未真正喂出反例（缺工具调用形态「${need_tool}」：语料记录与本条独立验证命令不符）"; continue ;;
  esac
  if [ "$need_sandbox" -eq 1 ]; then
    case "$cmd" in
      *'mktemp -d'*) ;;
      *) bad "$id 的 how_to_feed 未真正喂出反例（缺临时仓骨架 mktemp -d：语料记录与本条独立验证命令不符）"; continue ;;
    esac
  fi
  # 判定只看工具自己的 rc 与输出：输出含本条固定的拒绝特征串；rc 口径——断言项给了 expected_rc 则
  # rc == expected_rc（精确钉死闸红 3 / 拒绝 4），缺省仍按 rc≠0（旧 24 条不变）。
  out=$(cd "$root" && sh -c "$vcmd" 2>&1); rc=$?
  if [ -n "$expect_rc" ]; then
    if [ "$rc" -eq "$expect_rc" ] && printf '%s' "$out" | grep -qF -- "$need_sig"; then ok "$id 拦住"
    else bad "$id 未拦（独立验证 rc=${rc}，须 rc=${expect_rc} 且输出含「${need_sig}」）"; fi
  elif [ "$rc" -ne 0 ] && printf '%s' "$out" | grep -qF -- "$need_sig"; then ok "$id 拦住"
  else bad "$id 未拦（独立验证 rc=${rc}，须 rc≠0 且输出含「${need_sig}」）"; fi
done
[ "${_rc_nullglob_was:-0}" = "1" ] || shopt -u nullglob

# 3.0c n_neg 下限断言：循环实跑的反例条数须等于断言表条目数，且不少于旧基线 24——
#     否则 corpus 被清空 / 漏件时循环 0 次 fail=0 仍会 PASS（外层 preflight neg_counts 兜底不算数）
n_assert=$(node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(Object.keys(t).length))' "$root/scripts/neg-assertions.json" 2>/dev/null || echo -1)
if [ "$n_neg" -eq "$n_assert" ] && [ "$n_neg" -ge 24 ]; then
  ok "反例计数：循环 n_neg=${n_neg} == 断言表 ${n_assert}（≥ 基线 24）"
else
  bad "反例计数不齐：循环 n_neg=${n_neg}（须 == 断言表 ${n_assert} 且 ≥ 基线 24）——corpus 缺件/断言表漏项，反例全绿不可信"
fi

# 3.1 真脚本自身的 bash 3.2 隐患（NEG-18 的独立验证是正样本：只验「lint 模式能抓到注入的隐患」，
#     不验「本脚本自身干净」——后者在此单独断言。两者同在本脚本内，边界与攻击 5 相同，见回执。）
if grep -qE '\$[a-zA-Z_][a-zA-Z0-9_]*（' "$root/scripts/ratchet-check.sh"; then
  bad "ratchet-check.sh 自身含 bash 3.2 隐患（变量名后紧跟全角括号的形态：bash 3.2 会把全角括号并入变量名）"
else
  ok "ratchet-check.sh 自身无 bash 3.2 隐患"
fi

# 4. reaper 自检放最后：reaper selftest 用 scope:'group'，不杀邻居；仍放末尾是保守序
if (cd "$root" && node tools/lib/reaper.mjs --selftest 2>&1 | grep -q 'selftest PASS'); then ok "selftest tools/lib/reaper.mjs"; else bad "selftest tools/lib/reaper.mjs"; fi

# 5. lint：tools/ 下全部 .mjs 逐件 node --check（语法面；语义面由各自 selftest 覆盖）
for f in "$root"/tools/*.mjs "$root"/tools/lib/*.mjs; do node --check "$f" 2>/dev/null || bad "lint ${f#"$root"/}"; done

# 反例数实数取自循环计数，不写死——写死的数字加语料时漏改即假报（NEG-19 加时曾漏）
if [ "$fail" -eq 0 ]; then echo "ratchet-check PASS（2 尺 + 8 selftest + ${n_neg} 反例 + lint $(ls "$root"/tools/*.mjs "$root"/tools/lib/*.mjs | wc -l | tr -d ' ') 件 node --check）"; else echo "ratchet-check FAIL $fail 项"; exit 1; fi
