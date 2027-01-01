#!/usr/bin/env python3
"""toy loop: one turn of incumbent vs challenger vs constant baseline.

The quiz is the frozen ruler; the constant baseline always answers the mode.
Mock mode needs no endpoint and is fully deterministic.

    python3 toy/run.py --demo mock
    python3 toy/run.py --endpoint http://localhost:8000/v1 --model toy-model --challenger-id <产物hash或版本标识>
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import re
import sys
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
import unicodedata

HERE = Path(__file__).resolve().parent
QUIZ = HERE / "quiz.jsonl"
GOAL_CARD = HERE / "goal-card.yaml"
JUDGE_VERSION = "toy-judge-v1"
CHALLENGER_ID = "mock-challenger-v1"  # mock 演示常量；接端点时改用 --challenger-id 传入产物 hash（03-frontier §1：换产物必须换标识）
DOMINATED_ID = "mock-dominated-v1"  # --demo dominated 的挑战者常量：与 mock 不同产物，不同标识
LETTERS = "ABCD"
STRICT_RATE = 65  # mock: incumbent answers correctly on 65% of items
DOMINATED_KEEP = 70  # dominated: challenger keeps 70% of the incumbent's passes (strict subset by code)
# 覆盖率下限（可复算判据）：双臂同缺占比 > 20%（即实测覆盖率 < 80%）时，晋级门不得判「通过」。
# 口径：coverage = (len(items) - |a.missing ∩ b.missing|) / len(items)；coverage < COVERAGE_FLOOR 即判 not-measured。
# 依据 toy/goal-card.yaml 的约束「实测覆盖率 <80% 即 not-measured」（阈值同时硬编码于下方 COVERAGE_FLOOR 常量与目标卡文本，改阈值须两处同步；与 AGENTS.md §4「只报涨不报量不到视为演示失败」同向）：
#   红队实测（修前）：把 19/20 题标成 endpoint，晋级门仍打「通过 — 挑战者通过集 ⊇ 在役，且多 1 题，双臂同缺 19/20 题」、rc=0。
#   修后：同卷 coverage=5% < 80% → 判 not-measured，rc≠0。
#   阈值取 80%：--demo mock 同缺 1/20（coverage 95%）仍判「通过」；--demo dominated 同缺 1/20 仍判「被支配」。
COVERAGE_FLOOR = 0.80
SYSTEM = {
    "incumbent": "Answer with one letter: A, B, C or D.",
    "challenger": "Name the constraint first, then answer with one letter: A, B, C or D.",
}


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_goal_card(path: Path) -> dict:
    """Parse the goal card without a YAML dependency.

    Reads top-level `key: value` pairs, one-level `- item` lists, and inline
    `[a, b]` lists. Trailing `# comment` is stripped so the card template's key
    lines read as empty instead of as their comment text.
    Missing keys stay absent so callers can fail closed instead of guessing.
    """
    card: dict = {}
    current = None
    if not path.exists():
        return card
    for raw in path.read_text(encoding="utf-8").splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        if raw.lstrip().startswith("- "):
            if current:
                card[current].append(raw.split("- ", 1)[1].strip())
            continue
        key, _, value = raw.partition(":")
        key = key.strip()
        value = re.sub(r"\s+#.*$", "", value).strip()  # 剥行尾注释，模板的键行因此读作空值
        inline = re.fullmatch(r"\[(.*)\]", value)
        if inline:
            card[key] = [x.strip() for x in inline.group(1).split(",") if x.strip()]
            current = None
        elif value:
            card[key] = value
            current = None
        else:
            card[key] = []
            current = key
    return card


PLACEHOLDERS = frozenset({"无", "暂无", "待定", "待补", "todo", "tbd", "n/a", "na", "同上", "—", "-"})


def _filled(value) -> bool:
    """非空且不是占位词——「无」「待定」填了等于没填（AGENTS §2 四条判据）。
    Non-empty and not a placeholder: "无"/"待定" count as blank (AGENTS §2)."""
    if not isinstance(value, str):
        return False
    text = value.strip()
    return bool(text) and text.lower() not in PLACEHOLDERS


def goal_card_ready(card: dict) -> bool:
    """四要素齐且可判：三句不是占位词，度量含数字（可复算），约束至少一条不是占位。
    All four parts present and judgeable: no placeholders, metric carries a digit.
    机器只判形式——「做好产品 / 提升体验 100%」这类空话仍会过；能不能算，按 01 章人读。
    """
    if not all(_filled(card.get(key)) for key in ("goal", "metric", "feedback")):
        return False
    if not any(ch.isdigit() for ch in card["metric"]):
        return False
    constraints = card.get("constraints")
    return isinstance(constraints, list) and any(_filled(c) for c in constraints)


def history_sha(card: dict) -> str | None:
    """Latest sha in ruler_history; each entry reads `sha=... date=... why=...`."""
    entries = card.get("ruler_history") or []
    if not entries:
        return None
    fields = dict(part.split("=", 1) for part in entries[-1].split() if "=" in part)
    return fields.get("sha")


class RulerError(Exception):
    """尺子坏了：解析不了或字段越界。调用方须报 not-measured，不当程序崩。"""


def load_items(raw: bytes | None = None) -> list:
    """读冻结尺子。坏行与越界字段抛 RulerError（不是裸 JSONDecodeError / IndexError）。

    raw 给到时解析这份字节（主流程：算冻结哈希用的就是它，解析与哈希同源，两次读盘之间换尺子的窗口不存在）。
    gold 须是 0..选项数-1 的整数：越界值在 mock 臂会被原样 `return gold` 判「真实通过」，
    而真端点侧 `idx == gold` 永不成立——同一把尺子两端判读不一致。装载期即拒，不进判分。
    """
    text = (raw if raw is not None else QUIZ.read_bytes()).decode("utf-8")
    items = []
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as e:
            raise RulerError(f"{QUIZ.name}:{lineno} 不是合法 JSON（{e.msg}）") from None
        gold, n_opt = item.get("gold"), len(item.get("options") or [])
        if not isinstance(gold, int) or isinstance(gold, bool) or n_opt == 0 or not (0 <= gold < n_opt):
            raise RulerError(f"{QUIZ.name}:{lineno} 题 {item.get('id')} 的 gold={gold!r} 不在 0..{n_opt - 1}（选项 {n_opt} 个）")
        items.append(item)
    if not items:
        raise RulerError(f"{QUIZ.name} 没有一道题")
    return items


def load_items_from(raw: bytes) -> list:
    """主流程入口：解析已算过哈希的那份字节。"""
    return load_items(raw)


def pick(seed: str) -> int:
    """Deterministic 0-99 from a seed string."""
    return int(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:8], 16) % 100


def mode_index(items: list) -> int:
    """The constant baseline: always the most frequent gold index."""
    counts = Counter(i["gold"] for i in items)
    return min(k for k, v in counts.items() if v == max(counts.values()))


def mock_answer(arm: str, item: dict, mode: int) -> int | None:
    if item["tag"] == "endpoint":
        return None  # mock cannot measure endpoint-only items
    if arm == "baseline":
        return mode
    gold = item["gold"]
    # 兜底：mock_answer 是可被直接调用的纯函数，不保证调用方先过 load_items()。
    # 越界 gold 若原样 `return gold`，会被判分当「真实通过」——按尺子坏了处理，not-measured 退 2。
    if not isinstance(gold, int) or isinstance(gold, bool) or not (0 <= gold < len(item.get("options") or [])):
        print(f"ruler malformed · not-measured（题 {item.get('id')} 的 gold={gold!r} 不在选项范围内）", file=sys.stderr)
        raise SystemExit(2)
    ok_a = pick("a|" + item["id"]) < STRICT_RATE
    if arm == "incumbent":
        ok = ok_a
    elif arm == "dominated":
        # 被支配场景：挑战者只保住在役通过集的一个真子集——判定逻辑自然产生，不造假坏点。
        # 通过 = 在役通过 ∧ 第二道确定性闸（DOMINATED_KEEP）；真子集由集合关系得出，非人工挑题。
        ok = ok_a and pick("d|" + item["id"]) < DOMINATED_KEEP
    else:
        # challenger: a strict superset of incumbent passes, plus a few new ones
        ok = True if ok_a else pick("b|" + item["id"]) < 60
    if ok:
        return gold
    return (gold + 1 + pick("w|" + arm + "|" + item["id"]) % 3) % 4


def remote_answer(args, arm: str, item: dict) -> int | None:
    """One OpenAI-compatible chat completion per item; None means not-measured."""
    body = {
        "model": args.model,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": SYSTEM[arm]},
            {"role": "user", "content": item["question"] + "\n" + "\n".join(
                f"{LETTERS[i]}. {opt}" for i, opt in enumerate(item["options"]))},
        ],
    }
    req = urllib.request.Request(
        args.endpoint.rstrip("/") + "/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json",
                 "Authorization": "Bearer " + (args.api_key or "none")},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=args.timeout) as resp:
            text = json.loads(resp.read().decode("utf-8"))["choices"][0]["message"]["content"]
    except (urllib.error.URLError, KeyError, IndexError, ValueError, TypeError, TimeoutError, http.client.HTTPException) as exc:
        print(f"  [warn] {item['id']}: endpoint failed ({exc.__class__.__name__})", file=sys.stderr)
        return None
    if not isinstance(text, str):
        print(f"  [warn] {item['id']}: endpoint returned non-string content", file=sys.stderr)
        return None
    s = text.strip()
    if len(s) == 1 and s.upper() in LETTERS:
        return LETTERS.index(s.upper())
    return None


def run_arm(name: str, items: list, args, mode: int) -> dict:
    answers = {}
    for item in items:
        if name == "baseline":
            answers[item["id"]] = None if (args.demo and item["tag"] == "endpoint") else mode
        elif args.demo:
            answers[item["id"]] = mock_answer(name, item, mode)
        else:
            answers[item["id"]] = remote_answer(args, name, item)
    return answers


def states(items: list, answers: dict) -> dict:
    passed, failed, missing = set(), set(), set()
    for item in items:
        idx = answers.get(item["id"])
        if idx is None:
            missing.add(item["id"])
        elif idx == item["gold"]:
            passed.add(item["id"])
        else:
            failed.add(item["id"])
    return {"pass": passed, "fail": failed, "missing": missing}


def gate(a: dict, b: dict, items: list) -> tuple:
    measured = len(items) - len(b["missing"])
    if measured == 0:
        return "not-measured", "无有效样本"
    if set(a["missing"]) != set(b["missing"]):
        # 缺失集不同时超集判定会偏向缺得多的一臂：缺得多，通过集自然显得小
        return "not-measured", "两臂缺失集不同，无法配对比较"
    both_missing = len(set(a["missing"]) & set(b["missing"]))
    coverage = (len(items) - both_missing) / len(items) if items else 0.0
    if coverage < COVERAGE_FLOOR:
        # 覆盖率闸：题大半没量到时，任何「通过」都是拿 1-2 道题冒充整卷结论（not-measured 不得计为通过）。
        # 判据可复算：coverage = (len(items) - 双臂同缺题数) / len(items) < COVERAGE_FLOOR（见常量处注释）。
        return "not-measured", (
            f"实测覆盖率 {coverage:.0%} 低于下限 {COVERAGE_FLOOR:.0%}"
            f"（双臂同缺 {both_missing}/{len(items)} 题）：not-measured 不得计为通过"
        )
    if b["pass"] >= a["pass"] and len(b["pass"]) > len(a["pass"]):
        tail_note = f"，双臂同缺 {both_missing}/{len(items)} 题（尾部未参与比较）" if both_missing else ""
        return "通过", f"挑战者通过集 ⊇ 在役，且多 {len(b['pass'] - a['pass'])} 题{tail_note}"
    if len(b["pass"]) > len(a["pass"]):
        lost = sorted(a["pass"] - b["pass"])
        return "部分通过", f"分数更高但集合非超集，丢 {len(lost)} 题（{', '.join(lost)}）"
    if b["pass"] < a["pass"] and b["pass"] <= a["pass"] and set(b["pass"]) < set(a["pass"]):
        # 被支配：挑战者通过集是在役的真子集（03 篇支配判定的单侧情形）——
        # 由集合关系自然判出，逐维差距即丢的题
        lost = sorted(a["pass"] - b["pass"])
        who = "在役" if len(a["pass"]) > 0 else "常量基线"
        return "被支配", f"被支配：{who}（通过 {len(a['pass'])} > 挑战者 {len(b['pass'])}，差 {len(lost)} 题：{', '.join(lost)}）"
    return "FAIL", "挑战者未超过在役"


def pad(state: str, width: int = 14) -> str:
    """Pad a state label to `width` display columns (CJK = 2 columns) so the A/B/C table aligns in a terminal."""
    cols = sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in state)
    return state + " " * max(0, width - cols)


def main() -> int:
    ap = argparse.ArgumentParser(description="toy loop: one turn on a frozen 20-item quiz")
    ap.add_argument("--demo", choices=["mock", "dominated"], help="no endpoint; deterministic mock answers (mock: superset win; dominated: strict-subset loss)")
    ap.add_argument("--endpoint", help="OpenAI-compatible base URL, e.g. http://localhost:8000/v1")
    ap.add_argument("--model", default="toy-model", help="model name for --endpoint")
    ap.add_argument("--challenger-id", default=None,
                    help="challenger product hash or version constant (03-frontier §1); required with --endpoint, "
                         "so that a new product forces a new harvest key instead of silently overwriting")
    ap.add_argument("--api-key", default="", help="bearer token for --endpoint")
    ap.add_argument("--timeout", type=float, default=30.0, help="per-request timeout in seconds")
    ap.add_argument("--trace", help="write the shadow trace JSON to this path")
    args = ap.parse_args()

    if not args.demo and not args.endpoint:
        ap.error("need --demo mock or --endpoint URL")
    challenger_id = args.challenger_id or (DOMINATED_ID if args.demo == "dominated" else CHALLENGER_ID if args.demo else None)
    if challenger_id is None:
        # 03-frontier §1：换产物必须换标识；接端点跑真挑战者时不许落到 mock 常量上
        ap.error("--challenger-id is required with --endpoint (03-frontier §1: 换产物必须换标识)")
    if not QUIZ.exists():
        print(f"missing ruler: {QUIZ}", file=sys.stderr)
        return 2

    t0 = perf_counter()
    # 顺序即判据：先取尺子字节算哈希、过目标卡冻结闸，**过了才解析**。
    # 修前 load_items() 排在前：坏 JSONL 直接冒泡 JSONDecodeError 栈迹 rc=1，
    # 尺子完整性闸没机会报 not-measured——调用方分不清「尺子坏了」和「程序崩了」。
    digest = sha256_of(QUIZ)
    raw = QUIZ.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:  # 两次读之间被换：以先读到的哈希为准，拒
        print("ruler changed while reading · not-measured")
        return 2

    card = load_goal_card(GOAL_CARD)
    if not goal_card_ready(card):
        print("goal card incomplete · not-measured")
        return 2

    frozen = card.get("ruler_sha256") or ""
    if not frozen or frozen != history_sha(card):
        print("frozen ruler not in history · not-measured")
        return 2
    if frozen != digest:
        print("frozen ruler mismatch · not-measured")
        return 2

    try:
        items = load_items_from(raw)
    except RulerError as e:
        print(f"ruler malformed · not-measured（{e}）")
        return 2
    mode = mode_index(items)

    bounds = f"{items[0]['id']}-{items[-1]['id']}"
    window = hashlib.sha256(f"{digest}|{JUDGE_VERSION}|{bounds}".encode("utf-8")).hexdigest()[:12]

    print(f"ruler  : quiz.jsonl · {len(items)} items · sha256 {digest[:12]}")
    print(f"window_id: {window}")
    print(f"baseline: always answers {LETTERS[mode]} (mode of the gold column)")
    if args.demo:
        print(f"run    : {args.demo} (no endpoint) — endpoint-only items are not-measured")

    arms = {}
    for name in ("incumbent", "challenger", "baseline"):
        arm_name = "dominated" if (name == "challenger" and args.demo == "dominated") else name
        arms[name] = states(items, run_arm(arm_name, items, args, mode))

    print("\nper item  A=incumbent  B=challenger  C=constant baseline")
    for item in items:
        row = []
        for name in ("incumbent", "challenger", "baseline"):
            if item["id"] in arms[name]["missing"]:
                row.append("not-measured")
            elif item["id"] in arms[name]["pass"]:
                row.append("真实通过")
            else:
                row.append("FAIL")
        print(f"  {item['id']}  A={pad(row[0])} B={pad(row[1])} C={row[2]}")

    print("\n四态口径：真实通过 / 部分通过 / not-measured / FAIL（逐题只出三值：真实通过 / not-measured / FAIL；部分通过只作晋级门读数）")
    for label, key in (("通过", "pass"), ("FAIL", "fail"), ("not-measured", "missing")):
        print(f"  {label:<13}" + "  ".join(
            f"{name} {len(arms[name][key])}" for name in arms))

    verdict, why = gate(arms["incumbent"], arms["challenger"], items)
    print(f"\n晋级门：{verdict} — {why}")
    if verdict == "被支配":
        lost_n = len(arms["incumbent"]["pass"] - arms["challenger"]["pass"])
        print(f"  [ledger] 未落盘（仅终端展示，不写 toy/ledger.json）：挑战者 {challenger_id} 被支配退回（在役通过 {len(arms['incumbent']['pass'])} · 挑战者 {len(arms['challenger']['pass'])} · 差 {lost_n} 题）——影子留痕，不替换在役")
    if len(arms["challenger"]["pass"]) <= len(arms["baseline"]["pass"]):
        print("  [warn] 挑战者未超过常量基线：先查尺子，再查改动")

    trace = {
        "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "window_id": window,
        "challenger": challenger_id,
        "ruler": {"file": "quiz.jsonl", "items": len(items), "sha256": digest},
        "demo": bool(args.demo),
        "arms": {k: {s: sorted(v) for s, v in st.items()} for k, st in arms.items()},
        "gate": {"verdict": verdict, "reason": why},
        "shadow": "挑战者已落痕，未替换在役",
    }
    if args.trace:
        Path(args.trace).write_text(json.dumps(trace, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"影子  ：已落痕 {args.trace}（在役未替换）")
    else:
        print("影子  ：挑战者已落痕（未替换在役；--trace 可落盘）")
    print(f"耗时 {perf_counter() - t0:.3f}s · 总成本：not-measured")
    # not-measured 不是通过：rc≠0，让 CI / toy-check 读不出「放行」（AGENTS §4：量不到即演示失败）。
    return 1 if verdict == "not-measured" else 0


if __name__ == "__main__":
    sys.exit(main())
