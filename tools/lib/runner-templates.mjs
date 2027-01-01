// runner-templates — ratchet-runner 的三个长模板常量（从 tools/ratchet-runner.mjs 拆出，守主件 ≤300 行硬线）
// runner-templates — the three long template literals of ratchet-runner (split out to keep the main file ≤300 lines)
//
// 内容 / Contents（字面一字不改；改任一字节 = 改 point 产物，须重跑 --selftest 与 ratchet-check）
//   S12_BODY   p1-02loop 写回 02-loop.md §12 的摘要与指针正文 / the §12 summary + pointer body written back to 02-loop.md
//   RT_HEAD    p1-02loop 新建 02-loop-runtime.md 的篇首（标题 · 引导段 · §1 标题）/ the head of the new 02-loop-runtime.md
//   CL_APPEND  p2-changelog 在「## 2. 已知限制」前追加的版式块（字面改动即改产物，须重跑 --selftest）/ the layout block appended before "## 2. 已知限制"
// 用法 / Usage：`import { S12_BODY, RT_HEAD, CL_APPEND } from './lib/runner-templates.mjs'`——只被 runner import，不单独执行。
//   Import-only; never run standalone.

export const S12_BODY = `本节是运行时契约入口与摘要；\`tools/ratchet.mjs\` 的注释引本节号，细则正本在同目录 \`02-loop-runtime.md\`，不引仓外任何件。
清单体（五条 · 定序与两档保证 · 停机与重开 · 判定 · replan 定序）抽至同目录 \`02-loop-runtime.md\`，
本节只留一行式摘要与指针；判据语义一字不移，细则以该篇为准。

**五条**（四条必拦退 2、进程回收尽力档无退 2 闸；违者不出回执）——细则见 \`02-loop-runtime.md\` §1：

1. **污染隔离**：\`git worktree\`（分支 \`ratchet/p<point>\`）里跑，基线取 \`.ratchet/last_good_sha\`，首轮取 \`plan.base_sha\`，每轮推进。
2. **进程回收**（尽力）：spawn 用独立进程组，\`run\` 路径正常退出以 \`spawn(detached)\` + await exit 回收；单点超时与信号钩子调 \`reap(scope:'group')\` 收自身进程组；\`scope:'uid'\` 同 uid 补刀为备用能力。
3. **基线三查**：\`git diff --name-only --no-renames <base>...HEAD\` + \`git status --porcelain\` + \`git ls-files --others --exclude-standard\`；并集须全在 \`plan.target\` 内。
4. **越界即拒、不还原**：回流只搬干净 commit；要合法就把路径写进 \`plan.target\`。
5. **宪法与尺子**：\`plan.json\` / \`frontier.json\` 两处 hash 跑前跑后比；尺子 hash 锚在 git 对象，签发前对副本树内尺子本体重算比对。

**定序与两档保证**——细则见 \`02-loop-runtime.md\` §2：定序 snapshot → worktree add → spawn → await exit → 三查 → 验尺子 → 判分 → 再验 → 比宪法 → 写回执 → 回流 → 推进 \`last_good_sha\`；两档 = 必拦 / 依赖调用方，无中间档。

**停机与重开**——细则见 \`02-loop-runtime.md\` §3：停机由计数器推（\`stale\` → \`regress\` → \`undecidable\` → \`rounds\`，\`wall\` 由 loop 层另判）；停机态三入口不放行；重开是显式动作，须清 \`counters\` **并**改回 running，两步同做。

**判定（支配 + CI）**——细则见 \`02-loop-runtime.md\` §4：支配 = 逐维归一后全维不差且任一维严格优；判决只有 \`dominated\` / \`frontier\` 两值；box 先于支配；CI = bootstrap95 跨前沿点重采样，verify 同 seed 重放复算。

**replan 定序**——细则见 \`02-loop-runtime.md\` §5：一批跑满后才 replan，新 plan 只换 \`points\`；留痕 \`replan-<n>.json\` \`wx\` 独占；「有结论」= 回执 ∪ \`rejects/\` 留痕；verify --replan 逐层递归核到首批。
`;

export const RT_HEAD = `# 一轮循环 · 运行时契约细则

本篇是 \`handbook/02-loop.md\` §12「运行时契约」的清单体正本，按五节排列：五条、定序与两档保证、停机与重开、判定（支配 + CI）、replan 定序。
§12 留一行式摘要与指针；判据语义一字不移，只挪正文。跑、审、复算时读本篇对应节；失败形态与错法见 02-loop §13。

## 1. 五条

四条必拦缺一即退 2、不出回执——第 2 条是尽力档，无 rc=2 闸（单点有硬超时闸，缺省 min(policy.max_wall_seconds, 600) 秒、RATCHET_POINT_TIMEOUT 可覆盖；跨轮只有回执累加的预算闸，挂死批无闸），其失效形态记 02-loop.md §14「跨轮挂死批无闸」。

`;

export const CL_APPEND = `### 行宽与行数

本仓版式由 ratchet 自身循环修复：\`tools/ratchet-ruler.mjs\` 量四维静态读数，\`tools/ratchet-runner.mjs\` 按 point 执行断行与分段。

`;
