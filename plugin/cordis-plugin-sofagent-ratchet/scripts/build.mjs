#!/usr/bin/env node
// 零依赖离线构建：把 src/*.ts 拷为 dist/*.js（纯拷贝，不调 tsc、不联网）。
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const srcDir = path.join(root, 'src')
const distDir = path.join(root, 'dist')
fs.mkdirSync(distDir, { recursive: true })
const expectedJs = new Set(fs.readdirSync(srcDir).filter((f) => /\.ts$/.test(f)).map((f) => f.replace(/\.ts$/, '.js')))
for (const f of fs.readdirSync(distDir)) {
  if (/\.js$/.test(f) && !expectedJs.has(f)) fs.unlinkSync(path.join(distDir, f))
}

for (const f of fs.readdirSync(srcDir)) {
  if (!/\.ts$/.test(f)) continue
  const out = f.replace(/\.ts$/, '.js')
  const outPath = path.join(distDir, out)
  fs.copyFileSync(path.join(srcDir, f), outPath)
  try {
    execFileSync(process.execPath, ['--check', outPath], { stdio: 'pipe' })
  } catch (e) {
    console.error(`build 语法自检失败：dist/${out}（${String(e.stderr || e.message).split('\n')[0]}）`)
    process.exit(1)
  }
  console.log(`build: src/${f} -> dist/${out}`)
}
console.log('build ok → dist/')
