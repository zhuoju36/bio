/**
 * 术语迁移的**grep 式守卫**（ADR-0028 P1 验收："输出中不得出现旧 kind"）。
 *
 * 为什么要有这条测试：`MemberKind` 是联合类型，但旧 kind 仍可能以字符串出现
 * 在"看起来能跑"的位置——运行时守卫、UI 分支、迁移旁路、新写的测试夹具。
 * 类型检查抓不到它们，等到某份文档出现 `kind: 'beam'` 才在用户面前炸。
 *
 * ## 允许出现旧 kind 的位置（唯一白名单）
 *
 *  - `migrate-document.ts`：映射表本身（v4 → v5 的唯一入口）；
 *  - 本文件的注释（它解释为什么禁止）。
 *
 * 测试文件（`*.test.*`）不扫描：迁移测试 / 负例必须能写出旧值。
 * `docs/` 不扫描：历史 ADR、验收日志与术语解释保留原文（ADR-0028 §五）。
 *
 * 扫描口径是"**会进入 schema 的赋值**"：`kind: 'beam'` / `kind === 'column'`
 * 这类；梁 / 柱作为生成器的**内部角色**（`role === 'column'`）不在此列。
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', '.git', 'coverage'])
const OLD_KINDS = ['beam', 'column', 'brace', 'wall', 'slab', 'foundation', 'truss'] as const
const OLD_KIND_PATTERN = OLD_KINDS.join('|')

/** `kind: 'beam'` / `kind === "truss"`：会进入 schema 的赋值或比较。 */
const KIND_LITERAL = new RegExp(
  String.raw`kind\s*(?::|===|!==)\s*['"](${OLD_KIND_PATTERN})['"]`,
  'g',
)

/** 只在迁移映射表里允许旧 kind 出现（生产源码）。 */
const WHITELIST = new Set(['packages/bio-struct-analysis/src/migrate-document.ts'])

function walk(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...walk(full))
      continue
    }
    if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) continue
    // 测试与夹具允许写旧 kind（迁移测试 / 负例）。
    if (/\.test\.[^/]+$/.test(entry.name)) continue
    if (`${full}/`.includes('/test/')) continue
    files.push(full)
  }
  return files
}

test('生产源码里不出现旧 MemberKind（迁移映射表除外）', () => {
  const violations: string[] = []
  for (const directory of ['packages', 'examples']) {
    for (const file of walk(join(ROOT, directory))) {
      const relativePath = relative(ROOT, file).split('\\').join('/')
      if (WHITELIST.has(relativePath)) continue
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(KIND_LITERAL)) {
        const line = content.slice(0, match.index).split('\n').length
        violations.push(`${relativePath}:${line}: ${match[0]}`)
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    '旧 kind 只能出现在 migrate-document.ts 的映射表；' +
      '生产代码请使用 frame / surface / solid（ADR-0028）',
  )
})

test('MEMBER_KINDS 恰好是 3 个几何维度', async () => {
  const { MEMBER_KINDS, SURFACE_BEHAVIORS } = await import('./document.ts')
  assert.deepEqual([...MEMBER_KINDS], ['frame', 'surface', 'solid'])
  assert.deepEqual([...SURFACE_BEHAVIORS], ['shell', 'plate', 'membrane', 'none'])
})

test('迁移映射表覆盖全部 7 个旧 kind（白名单不是"漏改后的豁免"）', () => {
  const source = readFileSync(
    join(ROOT, 'packages/bio-struct-analysis/src/migrate-document.ts'),
    'utf8',
  )
  for (const kind of OLD_KINDS) {
    assert.ok(
      new RegExp(String.raw`\b${kind}\s*:\s*'(frame|surface|solid)'`).test(source),
      `迁移映射表缺少 ${kind}`,
    )
  }
})
