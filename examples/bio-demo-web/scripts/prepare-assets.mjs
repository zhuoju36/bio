#!/usr/bin/env node
/**
 * 将仓库内置运行时资源复制到 `@building-in-one/bio-server/assets/`，
 * 以便独立发布到 npm 后不再依赖 monorepo 的相对路径。
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(packageRoot, '../..')
const assetsRoot = join(packageRoot, 'assets')

const mappings = [
  {
    src: join(repoRoot, 'docs', 'ai-tools'),
    dest: join(assetsRoot, 'ai-tools'),
    filter: (name) => name.endsWith('.md'),
  },
  {
    src: join(repoRoot, 'docs', 'ai-rules'),
    dest: join(assetsRoot, 'ai-rules'),
    filter: (name) => name.endsWith('.md'),
  },
  {
    src: join(repoRoot, 'packages', 'bio-draft', 'test-fixtures'),
    dest: join(assetsRoot, 'draft-fixtures'),
    filter: () => true,
  },
]

rmSync(assetsRoot, { recursive: true, force: true })

for (const item of mappings) {
  if (!existsSync(item.src)) {
    throw new Error(`[bio-server] 缺少资源源目录：${item.src}`)
  }
  mkdirSync(item.dest, { recursive: true })
  for (const entry of readdirSync(item.src)) {
    if (!item.filter(entry)) continue
    cpSync(join(item.src, entry), join(item.dest, entry), { recursive: true })
  }
}
