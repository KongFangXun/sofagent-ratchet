#!/usr/bin/env node
// lib/baseline-check — 基线三查（02-loop.md §12 第 3 条）：查基线到 HEAD 的差，不是工作区。
// 三查并集必须全落在 plan.target 内；任一越界 → 整轮作废（不还原、不出回执，清单写 rejects/<point>.json）。
import { execFileSync } from 'node:child_process';

/** 最小 glob（仅支持 * 与 ** 前缀目录语义的简化匹配，够 target=handbook/*.md 这类白名单用）/ minimal glob */
export function matchGlob(path, patterns) {
  return patterns.some((pat) => {
    const norm = pat.endsWith('/') ? `${pat}**` : pat;
    const re = new RegExp('^' + norm.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
    return re.test(path);
  });
}

/** 三查：committed / staged+dirty / untracked 的并集 / the union of three checks */
export function threeChecks(repoRoot, baseSha) {
  const committed = execFileSync('git', ['-C', repoRoot, 'diff', '--name-only', '-z', '--no-renames', `${baseSha}...HEAD`], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const status = (() => { const recs = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain', '-z', '-uall'], { encoding: 'utf8' }).split('\0'); const out = []; for (let i = 0; i < recs.length; i++) { const r = recs[i]; if (!r) continue; out.push(r.slice(3)); if (r[0] === 'R' || r[1] === 'R' || r[0] === 'C' || r[1] === 'C') { if (recs[i + 1]) out.push(recs[i + 1]); i++; } } return out.filter(Boolean); })();
  const untracked = execFileSync('git', ['-C', repoRoot, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  return [...new Set([...committed, ...status, ...untracked])];
}

/** 判越界：并集中不在 target 白名单的路径 / out-of-scope paths */
export function outOfScope(repoRoot, baseSha, targetGlobs) {
  return threeChecks(repoRoot, baseSha).filter((p) => !matchGlob(p, targetGlobs));
}

// ---- selftest：正（全在白名单）负（越界即检出）----
if (process.argv[1]?.endsWith('baseline-check.mjs') && process.argv.includes('--selftest')) {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const tmp = mkdtempSync(join(tmpdir(), 'ratchet-bc-'));
  let fail = 0;
  try {
    const sh = (c, cwd) => execFileSync('sh', ['-c', c], { cwd, encoding: 'utf8' });
    sh('git init -q . && git config user.email t@t && git config user.name t && mkdir -p handbook && echo x > handbook/a.md && git add -A && git commit -qm init', tmp);
    const base = sh('git rev-parse --short HEAD', tmp).trim();
    // 正样本：改动全在 handbook/*.md 白名单内
    writeFileSync(join(tmp, 'handbook/a.md'), 'x2\n');
    sh('git add -A && git commit -qm p1', tmp);
    const clean = outOfScope(tmp, base, ['handbook/*.md']);
    console.log(`${clean.length === 0 ? 'ok' : 'FAIL'} 白名单内 0 越界（实测 ${JSON.stringify(clean)}）`);
    if (clean.length !== 0) fail += 1;
    // 必红：已 commit 的越界文件必须被三查第一查抓住（只查工作区会漏）
    writeFileSync(join(tmp, 'evil.txt'), 'out of scope\n');
    sh('git add -A && git commit -qm p2-evil', tmp);
    const evil = outOfScope(tmp, base, ['handbook/*.md']);
    const caught = evil.includes('evil.txt');
    console.log(`${caught ? 'ok' : 'FAIL'} 必红：已 commit 越界被三查抓住（实测 ${JSON.stringify(evil)}）`);
    if (!caught) fail += 1;
    // 必红 2：untracked 越界也要抓住
    writeFileSync(join(tmp, 'untracked-evil.md'), 'u\n');
    const unt = outOfScope(tmp, base, ['handbook/*.md']);
    const caught2 = unt.includes('untracked-evil.md');
    console.log(`${caught2 ? 'ok' : 'FAIL'} 必红：untracked 越界被抓住（实测 ${JSON.stringify(unt)}）`);
    if (!caught2) fail += 1;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  console.log(fail === 0 ? 'selftest PASS' : `selftest FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}
