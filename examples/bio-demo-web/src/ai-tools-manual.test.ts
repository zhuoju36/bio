/**
 * 生成脚本 `scripts/gen-ai-tools-manual.mjs` 的端到端测试（P7.6，ADR-0044）。
 *
 * 为什么不 import 脚本内部函数：它要 import 各工具注册表（经 workspace dist 解析），
 * 在 TS 测试里需要额外声明；直接 **spawn 真实 CLI** 更接近 CI，也能同时验证退出码、
 * 错误输出与 index 写盘。
 *
 * 钉住的决策点：
 *  - `--check` 对当前仓库资料通过（工具 147 / 主题 13）；
 *  - 生成模式写 index，且与校验用的期望文本一致；
 *  - 手册引用未注册工具名 → exit 1，并点名工具；
 *  - 缺必需主题 / 缺生成物 index → exit 1，并点名缺什么；
 *  - 漂移不静默：CI 前置（`pnpm test` 里的 check:ai-tools）必须失败。
 *
 * 每次用独立临时目录（`mkdtemp`）复制真实手册，避免测试改到仓库文件。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const REPO = resolve(import.meta.dirname, '../../..')
const SCRIPT = join(REPO, 'scripts', 'gen-ai-tools-manual.mjs')
const REAL_DOCS = join(REPO, 'docs', 'ai-tools')

/** 复制一份真实手册到临时目录（含生成好的 index.md）。 */
function tempManuals() {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ai-tools-manual-'))
  cpSync(REAL_DOCS, dir, { recursive: true })
  return dir
}

function runScript(args: readonly string[], cwd = REPO) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
  })
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

test('--check：当前仓库资料通过（147 工具 / 13 主题）', () => {
  const dir = tempManuals()
  try {
    const result = runScript(['--check', '--docs-dir', dir])
    assert.equal(result.status, 0, result.output)
    assert.match(result.stdout, /校验通过：147 个工具 \/ 13 个主题/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('生成模式：写 index.md；删掉后能按同一份资料重建（与仓库一致）', () => {
  const dir = tempManuals()
  const target = join(dir, 'index.md')
  const original = readFileSync(target, 'utf8')
  try {
    unlinkSync(target)
    assert.equal(existsSync(target), false)
    const generated = runScript(['--docs-dir', dir])
    assert.equal(generated.status, 0, generated.output)
    assert.equal(existsSync(target), true, '生成模式必须写 index.md')
    assert.equal(readFileSync(target, 'utf8'), original, '重建结果应与仓库里的 index 一致')
    // 生成后再校验，不应因为 index 内容漂移而失败。
    const checked = runScript(['--check', '--docs-dir', dir])
    assert.equal(checked.status, 0, checked.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('漂移：手册引用未注册工具名 → exit 1 并点名', () => {
  const dir = tempManuals()
  try {
    const geometry = join(dir, 'geometry-move.md')
    writeFileSync(geometry, `${readFileSync(geometry, 'utf8')}\n\n` + '补充：`struct.not_a_real_tool`。\n', 'utf8')
    const result = runScript(['--check', '--docs-dir', dir])
    assert.equal(result.status, 1, '未知工具名必须让 --check 失败')
    assert.match(result.output, /引用了未注册工具 struct\.not_a_real_tool/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('漂移：index.md 被手改 → exit 1 并提示重新生成', () => {
  const dir = tempManuals()
  try {
    writeFileSync(join(dir, 'index.md'), `${readFileSync(join(dir, 'index.md'), 'utf8')}\n手改一行\n`, 'utf8')
    const result = runScript(['--check', '--docs-dir', dir])
    assert.equal(result.status, 1, 'index 漂移必须失败')
    assert.match(result.output, /index\.md 与生成结果不一致（漂移）/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('漂移：缺必需主题文件 → exit 1 并点名主题', () => {
  const dir = tempManuals()
  try {
    unlinkSync(join(dir, 'overview.md'))
    const result = runScript(['--check', '--docs-dir', dir])
    assert.equal(result.status, 1, '缺必需主题必须失败')
    assert.match(result.output, /缺少必需主题文件：docs\/ai-tools\/overview\.md/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('漂移：缺生成物 index.md → exit 1 并提示运行 pnpm docs:ai-tools', () => {
  const dir = tempManuals()
  try {
    unlinkSync(join(dir, 'index.md'))
    const result = runScript(['--check', '--docs-dir', dir])
    assert.equal(result.status, 1, '缺 index 必须失败')
    assert.match(result.output, /缺少生成物 docs\/ai-tools\/index\.md/)
    assert.match(result.output, /pnpm docs:ai-tools/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('求解工具在手册里标记 internal：不再教模型调用 struct.run / struct.run_staged', () => {
  const index = readFileSync(join(REAL_DOCS, 'index.md'), 'utf8')
  for (const name of ['struct.run', 'struct.run_staged']) {
    const row = index.split('\n').find((line) => line.startsWith(`| \`${name}\` |`))
    assert.ok(row !== undefined, `index 应保留 ${name} 的注册表行`)
    assert.match(row, /internal（.*求解只能由用户点击\/命令触发/, `${name} 必须标记 internal 且说明原因`)
  }
  // 手册正文不再给模型“先 struct.run 重算”的指令（那会让它调用一个不存在的工具）。
  for (const entry of readdirSync(REAL_DOCS)) {
    if (!entry.endsWith('.md')) continue
    if (entry === 'index.md') continue
    const raw = readFileSync(join(REAL_DOCS, entry), 'utf8')
    assert.doesNotMatch(raw, /`struct\.run(_staged)?`/, `${entry} 不应再引用求解工具名`)
  }
})

test('每个已注册工具在 index 里都有手册归属（不出现“待补”）', () => {
  const index = readFileSync(join(REAL_DOCS, 'index.md'), 'utf8')
  assert.doesNotMatch(index, /\*\*待补\*\*/, '已注册工具必须被手册覆盖，或在脚本里登记 internal')
  const rows = index.split('\n').filter((line) => line.startsWith('| `'))
  assert.equal(rows.length, 147, `工具表应有 147 行，实际 ${rows.length}`)
})
