#!/usr/bin/env node
/**
 * anchor-check — RULES / FILL-CHECKLIST / HISTORY 三方锚自洽 + 外部锚清单比对（信任模型 B1/B2 仓内可执行件）
 *
 * 边界（见 ontology/trust-model.md）：本件与仓内闸门同写者同域，只能做「当前件 ↔ 仓内登记锚」的自洽比对；
 * 冻结件 / 回执锚的防篡改闭环必须靠仓外只读基线 + 人工双签（仓内不可自洽闭环）。本件是该方案的仓内入口与判定口径。
 *
 * 覆盖：
 *   ① 三方比对：现算 RULES.json sha256 ↔ FILL-CHECKLIST.json#rules_sha256 ↔ HISTORY.md 最新版本行缩写；
 *      RULES.version ↔ RELEASE-PLAN 标题版本（给了才核）。
 *   ② 外部锚清单：RATCHET_EXTERNAL_ANCHOR 指向一份 JSON（{ "<路径>": "<sha256>" }），逐项现算比对；
 *      路径可相对仓根（绝对路径仅允许落在仓根内）。缺件 / 坏 JSON / 不符 / 越界路径 → mismatch。
 *
 * 退出码：0 全符 · 3 比对不符（含缺件 / 坏 JSON / 外部清单坏件与越界路径）· 2 仅缺旗标（输入参数缺失）。
 * 纯函数可 import；CLI 守卫同 lib/*.mjs 口径（argv[1] 是本文件才跑 main）。
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** 读 JSON；坏 JSON / 非文件抛错（调用方归 issues，最终 rc=3）。 */
function readJson(p) {
  if (!existsSync(p)) throw new Error(`缺件：${p}`);
  const buf = readFileSync(p);
  let raw;
  try { raw = JSON.parse(buf.toString('utf8')); } catch (e) { throw new Error(`坏 JSON：${p}（${e.message}）`); }
  if (!raw || typeof raw !== 'object') throw new Error(`非对象：${p}`);
  return { buf, raw };
}

/** 从 HISTORY.md §B 最新版本行取 RULES sha 缩写（前 12 + 尾 4）。返回 null 表示无锚行。 */
function historyRulesAnchor(historyText) {
  const bSec = historyText.split(/^##\s*B[\.、]/m).pop();
  const rows = bSec.split('\n').filter((l) => /^\|\s*v\d+\.\d+/.test(l));
  if (!rows.length) return null;
  const m = rows[rows.length - 1].match(/RULES\.json\s+`?([0-9a-f]{12})…([0-9a-f]{4})`?/);
  return m ? { head: m[1], tail: m[2], row: rows[rows.length - 1] } : null;
}

/**
 * 三方锚自洽核对。
 * @param {{rulesPath:string, fillPath:string, historyPath:string, releasePlanPath?:string}} p
 * @returns {{issues:string[], anchors:Array<{id:string,path:string,sha256:string,expected?:string,match:boolean}>}}
 */
export function rulesAnchorCheck({ rulesPath, fillPath, historyPath, releasePlanPath }) {
  const issues = [];
  const anchors = [];
  let rulesBuf = null; let rulesRaw = null; let fillRaw = null; let historyText = null;

  try {
    const r = readJson(rulesPath); rulesBuf = r.buf; rulesRaw = r.raw;
    const f = readJson(fillPath); fillRaw = f.raw;
    if (!existsSync(historyPath)) throw new Error(`缺件：${historyPath}`);
    historyText = readFileSync(historyPath, 'utf8');
  } catch (e) {
    return { issues: [e.message], anchors };
  }

  const rulesSha = sha256(rulesBuf);
  anchors.push({ id: 'rules', path: rulesPath, sha256: rulesSha, match: true });

  // ① 现算 RULES ↔ FILL 登记锚
  const fillExpected = typeof fillRaw.rules_sha256 === 'string' ? fillRaw.rules_sha256.trim() : '';
  if (!fillExpected) issues.push('FILL-CHECKLIST#rules_sha256 缺键或类型非法');
  else if (rulesSha !== fillExpected) issues.push(`rules_sha256 不符：现算 ${rulesSha.slice(0, 12)}… ≠ 登记 ${fillExpected.slice(0, 12)}…`);

  // ② 现算 RULES ↔ HISTORY 最新版本行缩写
  const hist = historyRulesAnchor(historyText);
  if (!hist) issues.push('HISTORY §B 无 RULES sha 缩写锚行');
  else if (rulesSha.slice(0, 12) !== hist.head || rulesSha.slice(-4) !== hist.tail) {
    issues.push(`HISTORY 第三锚不符：现算 ${rulesSha.slice(0, 12)}…${rulesSha.slice(-4)} ≠ 记录 ${hist.head}…${hist.tail}`);
  }

  // ③ RULES.version ↔ RELEASE-PLAN 标题版本（给了才核）
  if (releasePlanPath) {
    if (!existsSync(releasePlanPath)) issues.push(`缺件：${releasePlanPath}`);
    else {
      const rel = readFileSync(releasePlanPath, 'utf8');
      const m = rel.match(/RELEASE-PLAN · (v[\d.]+) ·/);
      if (m && rulesRaw.version !== m[1]) issues.push(`版本不符：RULES ${rulesRaw.version} ≠ RELEASE-PLAN ${m[1]}`);
    }
  }

  // 附带登记 FILL / HISTORY 现算 sha，供仓外只读基线钉基线（B2 人工双签方案的输入）。
  anchors.push({ id: 'fill', path: fillPath, sha256: sha256(readFileSync(fillPath)) });
  anchors.push({ id: 'history', path: historyPath, sha256: sha256(readFileSync(historyPath)) });
  anchors[0].match = issues.length === 0;
  return { issues, anchors };
}

/**
 * 外部锚清单比对。manifest 为 { "<路径>": "<sha256>" }；路径可相对仓根，绝对路径仅允许落在仓根内。
 * 越界路径（解析后出 root，含绝对路径出 root / `../` 出 root）拒绝且不读取其内容算 sha。
 * @param {Record<string,string>} manifest
 * @param {string} root 仓根（相对路径基准）
 * @returns {{results:Array<{path:string,expected:string,actual:string,match:boolean,missing?:boolean,outOfRoot?:boolean,invalidKey?:boolean}>}}
 */
export function externalAnchorCheck(manifest, root) {
  const results = [];
  let rootReal = root;
  try { rootReal = realpathSync(root); } catch { /* 真身不可解析时按字面 resolve 归 containment */ }
  const inRoot = (p) => {
    let resolved;
    try { resolved = realpathSync(p); } catch { resolved = path.resolve(p); }
    return resolved === rootReal || resolved.startsWith(rootReal + path.sep);
  };
  for (const [rel, expected] of Object.entries(manifest || {})) {
    if (typeof rel !== 'string' || rel === '') {
      results.push({ path: String(rel), expected: String(expected ?? ''), actual: '', match: false, missing: true, invalidKey: true });
      continue;
    }
    const raw = path.isAbsolute(rel) ? rel : path.join(root, rel);
    const resolved = path.resolve(raw);
    if (!inRoot(resolved)) {
      results.push({ path: rel, expected: String(expected ?? ''), actual: '', match: false, missing: true, outOfRoot: true });
      continue;
    }
    const actual = existsSync(resolved) ? sha256(readFileSync(resolved)) : '';
    results.push({ path: rel, expected: String(expected ?? ''), actual, match: existsSync(resolved) && actual === expected, missing: !existsSync(resolved) });
  }
  return { results };
}

function main(argv) {
  const opts = { root: process.cwd() };
  const need = (flag) => {
    const i = argv.indexOf(flag);
    if (i < 0 || i + 1 >= argv.length || String(argv[i + 1]).startsWith('--')) throw new Error(`缺旗标 ${flag}（含缺值）`);
    return argv[i + 1];
  };
  try {
    opts.rulesPath = need('--rules');
    opts.fillPath = need('--fill');
    opts.historyPath = need('--history');
    if (argv.includes('--release-plan')) opts.releasePlanPath = need('--release-plan');
  } catch (e) {
    process.stderr.write(`anchor-check：${e.message}\n`);
    return 2;
  }

  const own = rulesAnchorCheck(opts);
  const extManifestPath = process.env.RATCHET_EXTERNAL_ANCHOR;
  let ext = { results: [] };
  if (extManifestPath) {
    try {
      if (!existsSync(extManifestPath)) throw new Error(`外部锚清单缺件：${extManifestPath}`);
      const rawExt = JSON.parse(readFileSync(extManifestPath, 'utf8'));
      if (!rawExt || typeof rawExt !== 'object' || Array.isArray(rawExt) || Object.keys(rawExt).length < 1) {
        throw new Error(`外部锚清单须为非空普通对象：${extManifestPath}`);
      }
      ext = externalAnchorCheck(rawExt, opts.root);
    } catch (e) {
      own.issues.push(`外部锚清单：${e.message}`);
    }
  }

  const extBad = ext.results.filter((r) => !r.match);
  const ok = own.issues.length === 0 && extBad.length === 0;
  const extError = (r) => {
    if (r.outOfRoot) return `${r.path} 路径越界：解析后不在仓根内（拒绝读取算 sha）`;
    if (r.invalidKey) return `非法条目：键非字符串或为空`;
    return `${r.path} 不符：期望 ${String(r.expected).slice(0, 12)}… ≠ 实算 ${String(r.actual || '缺件').slice(0, 12)}…`;
  };
  const env = {
    ok, code: ok ? 0 : 3, ledger_op: 'anchor-check',
    data: { anchors: own.anchors, external: ext.results, external_manifest: extManifestPath ?? null },
    errors: [...own.issues, ...extBad.map(extError)],
  };
  process.stdout.write(JSON.stringify(env) + '\n');
  return env.code;
}

// 入口守卫：argv[1] 是本文件才执行 main——外部可 import { rulesAnchorCheck, externalAnchorCheck } 复用纯函数。
// 守卫语义是「同一文件」而非「路径相等」：resolve() 不解析符号链接，经 /tmp/link.mjs 调用时 argv[1] 是链接、
// import.meta.url 是真身，路径不等会导致整段 main 不跑、rc=0 零输出（静默空转）。realpathSync 两侧都解析，失败按不等处理。
const sameFile = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
