#!/usr/bin/env bash
# toy 对拍：实跑输出与 toy/run-record.md 的原始输出块逐行比较，耗时行除外。
# Toy cross-check: diff the live run against the recorded block, ignoring the timing line.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

( cd "$root" && python3 toy/run.py --demo mock ) > "$tmp/actual.raw"

# 抽记录里「## 3. 原始输出」之后第一个 ```text 块。
awk '
  /^## 3\. 原始输出/ { sec = 1 }
  sec && /^```text/ { inblock = 1; next }
  inblock && /^```/ { exit }
  inblock { print }
' "$root/toy/run-record.md" > "$tmp/expect.raw"

if [ ! -s "$tmp/expect.raw" ]; then
  echo "toy-check: run-record.md 里找不到原始输出块（## 3. 原始输出 下的 \`\`\`text）" >&2
  exit 2
fi

# 耗时是唯一允许的差异；行尾空白不計，空行差异忽略（-B）。
sed -E '/耗时/d; s/[[:space:]]+$//' "$tmp/actual.raw" > "$tmp/actual"
sed -E '/耗时/d; s/[[:space:]]+$//' "$tmp/expect.raw" > "$tmp/expect"

if [ ! -s "$tmp/actual" ]; then
  echo "toy-check: 实跑输出为空，判失败（不外报假绿）" >&2
  exit 2
fi

if diff -uB "$tmp/expect" "$tmp/actual"; then
  echo "toy 对拍 OK：$(wc -l < "$tmp/actual" | tr -d ' ') 行一致（耗时除外）"
else
  echo "toy 对拍 FAIL：实跑与 run-record 不一致，先更新记录或修判定" >&2
  exit 1
fi

# 判定不变式（对拍覆盖不到判定逻辑本身，故另立断言）。三层：
#   甲 字面：--demo mock 必判「晋级门：通过」；--demo dominated 必判「晋级门：被支配」。
#   乙 单元（洞 1）：直接 import toy/run.py 的 gate()，喂三组构造好的 arms，
#      断言返回值分别是 通过 / 被支配 / FAIL——**兜底分支必须真的返回 FAIL**。
#      红队实测（修前）：只把兜底 `return "FAIL"` 改成 `return "通过"`（被支配分支不动），
#      mock 仍打「通过」、dominated 仍打「被支配」，甲层与对拍全绿 → rc=0，
#      而任何「挑战者未超过在役」的情形从此被放行。单元断言即抓得到。
#   丙 语义（洞 2）：字面钉死 ≠ 语义校验。红队实测（修前）：把 dominated 挑战者改成真超集
#      （挑战者通过 19 vs 在役 12）再把字面硬打「被支配」，甲层照过 → rc=0。
#      故解析两条 demo 的逐题表与通过计数做语义断言：
#        mock      须「A=真实通过 ⇒ B=真实通过」（挑战者通过集 ⊇ 在役）且通过数 B > A；
#        dominated 须「存在 A=真实通过而 B 不是」（严格真子集）、「不存在 B 通过而 A 不通过」，且通过数 A > B。
#   丁 尺子完整性（审查余项）：两条独立路径——
#      丁① 坏 JSONL 的尺子，冻结哈希闸必须先于解析报 not-measured（rc=2、一行、无栈迹）。
#         修前 load_items() 排在 sha256_of(QUIZ) 之前，坏行直接冒泡 JSONDecodeError 栈迹 rc=1——
#         尺子完整性闸没机会报 not-measured，调用方看到的是「程序崩了」而非「尺子坏了」。
#      丁② gold 列越界（不在 0..选项数-1）：装载期即拒。修前 mock_answer 的 `return gold` 原样返回，
#         对 gold=9 的题判「真实通过」；真端点侧 idx==gold 永不成立，必红必绿两端判读不一致。
#         越界值落进众数时 `LETTERS[mode]` 抛 IndexError rc=1，同样是裸栈而非 not-measured。
#   （run-record.md 是 --demo mock 的对拍基准，不在此追加 dominated 的输出。）
inv_fail=0

mock_line=$(grep -m1 '^晋级门：' "$tmp/actual.raw" || true)
case "$mock_line" in
  '晋级门：通过'*) ;;
  *) echo "toy-check: 判定不变式 FAIL — --demo mock 应判「晋级门：通过」，实得：${mock_line:-<无晋级门行>}" >&2
     inv_fail=1 ;;
esac

( cd "$root" && python3 toy/run.py --demo dominated ) > "$tmp/dom.raw" 2>&1 || true
dom_line=$(grep -m1 '^晋级门：' "$tmp/dom.raw" || true)
case "$dom_line" in
  '晋级门：被支配'*) ;;
  *) echo "toy-check: 判定不变式 FAIL — dominated 场景未判被支配：--demo dominated 应判「晋级门：被支配」（挑战者通过集是在役真子集），实得：${dom_line:-<无晋级门行>}" >&2
     inv_fail=1 ;;
esac

# 乙 + 丙：单元级 gate() 断言 + 两条 demo 的语义断言（一个 python 块跑完，任一不符即非 0）
# PYTHONDONTWRITEBYTECODE=1：import toy/run.py 会落 toy/__pycache__，那会变成未跟踪垃圾（CI 的「无跟踪垃圾」步会红）。
PYTHONDONTWRITEBYTECODE=1 python3 - "$root" "$tmp/actual.raw" "$tmp/dom.raw" <<'PY' || inv_fail=1
import importlib.util, re, sys

sys.dont_write_bytecode = True  # 双保险：即使环境变量被吃掉也不落 __pycache__

root, mock_path, dom_path = sys.argv[1], sys.argv[2], sys.argv[3]
spec = importlib.util.spec_from_file_location('toyrun', root + '/toy/run.py')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

bad = []

# —— 乙：gate() 单元断言（兜底分支必须真的返回 FAIL）——
items = [{'id': 'q%02d' % i} for i in range(1, 21)]


def arm(passed, failed=(), missing=()):
    return {'pass': set(passed), 'fail': set(failed), 'missing': set(missing)}


cases = [
    ('通过',   arm({'q01', 'q02'}),         arm({'q01', 'q02', 'q03'})),
    ('被支配', arm({'q01', 'q02', 'q03'}), arm({'q01', 'q02'})),
    ('FAIL',   arm({'q01', 'q02'}),         arm({'q03'})),
]
for want, a, b in cases:
    got, why = mod.gate(a, b, items)
    if got != want:
        bad.append('gate() 单元断言失败：构造「%s」输入应返回 %r，实得 %r（理由：%s）' % (want, want, got, why))

# —— 丁①：坏 JSONL → 冻结哈希闸先于解析，报 not-measured（无栈迹）——
# 把 quiz 换成坏行（sha 自然对不上冻结值），用 run.py 自己的 main() 跑：期望 rc=2 且末行含 not-measured。
# 只在内存里换 QUIZ 指向，不写仓；run.py 读的是模块级常量 QUIZ，故直接改该属性。
import tempfile, os

bad_quiz = tempfile.NamedTemporaryFile('w', suffix='.jsonl', delete=False, encoding='utf-8')
bad_quiz.write('{"id": "q01", "gold": 1, "tag": "goal"\n')  # 截断的 JSON：json.loads 必抛
bad_quiz.close()
orig_quiz, orig_card = mod.QUIZ, mod.GOAL_CARD
mod.QUIZ = type(orig_quiz)(bad_quiz.name)

import io, contextlib
sys.argv = ['run.py', '--demo', 'mock']
buf_out, buf_err = io.StringIO(), io.StringIO()
crashed = None
try:
    with contextlib.redirect_stdout(buf_out), contextlib.redirect_stderr(buf_err):
        rc_bad = mod.main()
except Exception as e:  # noqa: BLE001 — 这里就是要抓「裸栈冒泡」
    crashed = e
    rc_bad = None
mod.QUIZ = orig_quiz
os.unlink(bad_quiz.name)
out_bad = buf_out.getvalue() + buf_err.getvalue()
if crashed is not None:
    bad.append('尺子完整性（丁①）失败：坏 JSONL 冒泡 %r 栈迹——冻结哈希闸须排在解析之前，报 not-measured 而非崩' % crashed)
elif rc_bad != 2 or 'not-measured' not in out_bad or 'Traceback' in out_bad:
    bad.append('尺子完整性（丁①）失败：坏尺子应 rc=2 + not-measured 一行，实得 rc=%r、输出=%r' % (rc_bad, out_bad[-200:]))

# —— 丁②：gold 越界 → 装载期即拒（not-measured rc=2），不进判分 ——
# mock_answer 是纯函数：越界 gold 修前原样 `return gold` 判「真实通过」。改后应直接拒。
for poison in (9, -1):
    err_buf = io.StringIO()
    try:
        with contextlib.redirect_stderr(err_buf):
            got = mod.mock_answer('incumbent', {'id': 'qx', 'gold': poison, 'tag': 'goal', 'options': [1, 2, 3, 4]}, 0)
    except SystemExit as e:
        if e.code != 2:
            bad.append('尺子完整性（丁②）失败：gold=%d 应 not-measured rc=2，实得 SystemExit(%r)' % (poison, e.code))
        elif 'not-measured' not in err_buf.getvalue():
            bad.append('尺子完整性（丁②）失败：gold=%d 退 2 但未报 not-measured（stderr=%r）' % (poison, err_buf.getvalue()))
    except Exception as e:  # noqa: BLE001
        bad.append('尺子完整性（丁②）失败：gold=%d 抛裸异常 %r（应 not-measured rc=2）' % (poison, e))
    else:
        bad.append('尺子完整性（丁②）失败：gold=%d 被判「真实通过」（返回 %r）——gold 须在 0..选项数-1' % (poison, got))

# —— 丙：两条 demo 的语义断言 ——
ROW = re.compile(r'^\s+(q\d\d)\s+A=(\S+)\s+B=(\S+)\s+C=(\S+)\s*$')
COUNT = re.compile(r'incumbent (\d+)\s+challenger (\d+)')


def parse(path):
    rows, counts = {}, None
    with open(path, encoding='utf-8') as fh:
        for line in fh:
            m = ROW.match(line)
            if m:
                rows[m.group(1)] = (m.group(2), m.group(3))
            if line.startswith('  通过'):
                c = COUNT.search(line)
                if c:
                    counts = (int(c.group(1)), int(c.group(2)))
    return rows, counts


def check_mock(path):
    rows, counts = parse(path)
    if not rows or counts is None:
        bad.append('mock：解析不到逐题表或通过计数（输出格式变了？）')
        return
    inc, cha = counts
    for qid, (a, b) in sorted(rows.items()):
        if a == '真实通过' and b != '真实通过':
            bad.append('mock 语义断言失败：%s 在役真实通过但挑战者是 %s —— 挑战者通过集 ⊉ 在役' % (qid, b))
    if not cha > inc:
        bad.append('mock 语义断言失败：挑战者通过 %d 未多于在役 %d（应 M > N）' % (cha, inc))


def check_dominated(path):
    rows, counts = parse(path)
    if not rows or counts is None:
        bad.append('dominated：解析不到逐题表或通过计数（输出格式变了？）')
        return
    inc, cha = counts
    lost = [q for q, (a, b) in sorted(rows.items()) if a == '真实通过' and b != '真实通过']
    gained = [q for q, (a, b) in sorted(rows.items()) if b == '真实通过' and a != '真实通过']
    if not lost:
        bad.append('dominated 语义断言失败：没有任何一题是「在役通过而挑战者不通过」—— 不构成真子集（被支配是硬打出来的）')
    if gained:
        bad.append('dominated 语义断言失败：挑战者在 %s 上通过而在役不通过 —— 不是真子集' % ','.join(gained))
    if not inc > cha:
        bad.append('dominated 语义断言失败：在役通过 %d 未多于挑战者 %d（应 N > M）' % (inc, cha))


check_mock(mock_path)
check_dominated(dom_path)

if bad:
    for line in bad:
        print('toy-check: ' + line, file=sys.stderr)
    sys.exit(1)
PY

if [ "$inv_fail" -ne 0 ]; then
  echo "toy-check: 判定不变式未过（字面 / gate() 单元 / 语义三层之一不符），先修 toy/run.py 的 gate()" >&2
  exit 1
fi
