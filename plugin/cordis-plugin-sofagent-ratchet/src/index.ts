// cordis-plugin-sofagent-ratchet · src/index.ts（纯 JS 子集 · 零依赖 · 不订阅宿主事件）
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const PLUGIN_NAME = 'sofagent-ratchet'
const TIMEOUT_MS = 60_000
const COMMANDS = ['plan', 'run', 'status', 'loop', 'verify', 'replan']

// 子进程 env 白名单最小集：仅基础运行时变量 + 本仓前缀变量，不透传全量 process.env。
const ENV_BASE = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']
const ENV_PREFIXES = ['SOFAGENT_', 'RATCHET_']

function buildEnv() {
  const env = {}
  for (const k of ENV_BASE) if (process.env[k] !== undefined) env[k] = process.env[k]
  for (const k of Object.keys(process.env)) {
    if (ENV_PREFIXES.some((p) => k.startsWith(p))) env[k] = process.env[k]
  }
  return env
}

// 仓根解析：src/ 与 dist/ 同深，各自上溯三级到仓根（plugin/<pkg>/<src|dist>/index.js）。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

function runCli(cmd, args) {
  return new Promise((resolve) => {
    const bin = join(repoRoot, 'tools', 'ratchet.mjs')
    let child
    try {
      child = execFile(process.execPath, [bin, cmd, ...args], {
        cwd: repoRoot,
        timeout: TIMEOUT_MS,
        env: buildEnv(),
      })
    } catch (e) {
      const reason = String((e && e.message) || e)
      console.error(`[${PLUGIN_NAME}] 下游不可达：${reason}（未审）`)
      resolve({ ok: false, code: 'DOWNSTREAM_UNAVAILABLE', reason })
      return
    }
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => {
      const reason = String((e && e.message) || e)
      console.error(`[${PLUGIN_NAME}] 下游不可达：${reason}（未审）`)
      resolve({ ok: false, code: 'DOWNSTREAM_UNAVAILABLE', reason })
    })
    child.on('close', (code) => {
      if (code === 0) resolve({ ok: true, code: 'ok', result: out.trim() })
      else resolve({ ok: false, code: `EXIT_${code}`, reason: err.trim() || out.trim() })
    })
  })
}

export const pluginMeta = {
  id: PLUGIN_NAME,
  version: '1.0.0',
  description: 'ratchet 进程编排转发（seam: non-seam:host-process）——桥接 tools/ratchet.mjs 六命令',
  seam: 'non-seam:host-process',
}

export default {
  name: PLUGIN_NAME,
  apply(ctx) {
    const api = {
      commands: [...COMMANDS],
      async invoke(cmd, args = []) {
        if (!COMMANDS.includes(cmd)) {
          return { ok: false, code: 'BAD_CMD', reason: `仅支持：${COMMANDS.join(' / ')}` }
        }
        try {
          return await runCli(cmd, Array.isArray(args) ? args : [])
        } catch (e) {
          const reason = String((e && e.message) || e)
          console.error(`[${PLUGIN_NAME}] 调用异常：${reason}（未审）`)
          return { ok: false, code: 'DOWNSTREAM_ERROR', reason }
        }
      },
      // 周期读状态：读 `.ratchet` 运行态；不可达时记 unavailable 与未审日志，下轮轮询再读。
      async status() {
        try {
          const r = await runCli('status', ['--json'])
          if (r.ok) return { ok: true, status: 'ok', readings: r.result }
          console.error(`[${PLUGIN_NAME}] 状态读取非零退出：${r.reason}（未审）`)
          return { ok: false, status: 'unavailable', reason: r.reason }
        } catch (e) {
          const reason = String((e && e.message) || e)
          console.error(`[${PLUGIN_NAME}] 状态读取异常：${reason}（未审）`)
          return { ok: false, status: 'unavailable', reason }
        }
      },
    }
    if (ctx && typeof ctx.provide === 'function') ctx.provide('sofagent.ratchet', api)
    else if (ctx) ctx.sofagent = { ...(ctx.sofagent || {}), ratchet: api }
    return undefined
  },
}
