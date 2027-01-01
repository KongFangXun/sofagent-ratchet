#!/usr/bin/env node
// lib/isolate — worktree 污染隔离（02-loop.md §12 第 1 条）：执行者在 git worktree 副本里跑，主树一个字节不动
// 基线每轮推进：.ratchet/last_good_sha（首轮取 plan.base_sha）。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 取本轮基线 sha（last_good_sha 优先，缺失回落 base_sha）/ current round baseline */
export function baselineSha(repoRoot, stateDir, planBaseSha) {
  const p = join(stateDir, 'last_good_sha');
  if (existsSync(p)) return readFileSync(p, 'utf8').trim();
  return planBaseSha;
}

/** 建 worktree 副本，返回 {worktree, branch}；路径或分支残留即报错（一轮一副本）/ add isolated worktree */
export function addWorktree(repoRoot, stateDir, point, planBaseSha) {
  const base = baselineSha(repoRoot, stateDir, planBaseSha);
  const wt = join(stateDir, 'worktrees', point);
  const branch = `ratchet/p${point}`;
  if (existsSync(wt)) throw new Error(`worktree 已存在：${wt}（一轮一副本，先清再建）`);
  const branchExists = (() => {
    try { execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', `refs/heads/${branch}`], { stdio: 'pipe' }); return true; } catch { return false; }
  })();
  if (branchExists) throw new Error(`分支已存在：${branch}（一轮一副本，先清再建）`);
  execFileSync('git', ['-C', repoRoot, 'worktree', 'add', '-b', branch, wt, base], { stdio: 'pipe' });
  return { worktree: wt, branch, base };
}

/** 回流：cherry-pick 点 commit 进主树并推进 last_good_sha（第 6 条；冲突即停 loop）/ reflow a passing commit */
const hasCherryPickHead = (repoRoot) => {
  try { execFileSync('git', ['-C', repoRoot, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD'], { stdio: 'pipe' }); return true; } catch { return false; }
};

export function reflow(repoRoot, stateDir, commitSha) {
  if (hasCherryPickHead(repoRoot)) {
    return { ok: false, reason: '主树已有未完成 cherry-pick（CHERRY_PICK_HEAD 存在），未执行也不中止既有状态' };
  }
  try {
    execFileSync('git', ['-C', repoRoot, 'cherry-pick', commitSha], { stdio: 'pipe' });
  } catch (e) {
    if (hasCherryPickHead(repoRoot)) {
      try { execFileSync('git', ['-C', repoRoot, 'cherry-pick', '--abort'], { stdio: 'pipe' }); } catch { /* 尽力 abort 本次冲突半途状态 */ }
      return { ok: false, reason: `cherry-pick 进入冲突态（已 abort 本次冲突，副本由调用方处理）：${e.message}` };
    }
    return { ok: false, reason: `cherry-pick 失败（未进入冲突态，不执行 abort）：${e.message}` };
  }
  const head = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  writeFileSync(join(stateDir, 'last_good_sha'), head + '\n');
  return { ok: true, head };
}

/** 副本清理（唯一保留情形是 cherry-pick 冲突）/ remove worktree unless kept-for-debug */
export function removeWorktree(repoRoot, worktree, branch) {
  try { execFileSync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', worktree], { stdio: 'pipe' }); } catch { /* 尽力 */ }
  try { execFileSync('git', ['-C', repoRoot, 'branch', '-D', branch], { stdio: 'pipe' }); } catch { /* 尽力 */ }
}

// ---- selftest：正负样本各一（零依赖 git 真仓在 /tmp 建）----
if (process.argv[1]?.endsWith('isolate.mjs') && process.argv.includes('--selftest')) {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(join(tmpdir(), 'ratchet-isolate-'));
  let fail = 0;
  try {
    const sh = (c, cwd) => execFileSync('sh', ['-c', c], { cwd, encoding: 'utf8' });
    sh('git init -q . && git config user.email t@t && git config user.name t && echo a > f.txt && git add -A && git commit -qm init', tmp);
    const base = sh('git rev-parse --short HEAD', tmp).trim();
    // 正样本：副本建在 target，主树 f.txt 不变
    const { worktree, branch } = addWorktree(tmp, join(tmp, '.st'), 'T1', base);
    sh('echo changed > f.txt && git add -A && git commit -qm p1', worktree);
    const wtSha = sh('git rev-parse --short HEAD', worktree).trim();
    const mainSha = sh('git rev-parse --short HEAD', tmp).trim();
    const mainUntouched = mainSha === base;
    console.log(`${mainUntouched ? 'ok' : 'FAIL'} 主树不动：副本 ${wtSha} 主树 ${mainSha} 基线 ${base}`);
    if (!mainUntouched) fail += 1;
    // 回流：cherry-pick 后主树推进、last_good_sha 更新
    const r = reflow(tmp, join(tmp, '.st'), wtSha);
    const advanced = r.ok && sh('cat .st/last_good_sha', tmp).trim() === sh('git rev-parse HEAD', tmp).trim();
    console.log(`${advanced ? 'ok' : 'FAIL'} 回流推进 last_good_sha`);
    if (!advanced) fail += 1;
    removeWorktree(tmp, worktree, branch);
    // 必红：未清理时重复建副本必须报错（一轮一副本；完整清理后重建合法，不测）。
    // 构造法：先建 T1 不清理，再对同点建第二次——第二次必须被既存检查拦住。
    const live = addWorktree(tmp, join(tmp, '.st'), 'T1', base);
    try {
      addWorktree(tmp, join(tmp, '.st'), 'T1', base);
      console.log('FAIL 必红未红：未清理重复建未被拦'); fail += 1;
    } catch (e) {
      console.log(`ok 必红：未清理重复建被拦（${e.message.slice(0, 50)}）`);
    }
    removeWorktree(tmp, live.worktree, live.branch);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}
