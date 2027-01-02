/**
 * 生成脚本 `scripts/gen-ai-tools-manual.mjs` 的端到端测试（P7.6，ADR-0044）。
 *
 * 为什么不 import 脚本内部函数：它要 import 各工具注册表（经 workspace dist 解析），
 * 在 TS 测试里需要额外声明；直接 **spawn 真实 CLI** 更接近 CI，也能同时验证退出码、
 * 错误输出与 index 写盘。
 *
 * 钉住的决策点：
 *  - `--check` 对当前仓库资料通过（工具 355 / 主题 25）；
 *  - 生成模式写 index，且与校验用的期望文本一致；
 *  - 手册引用未注册工具名 → exit 1，并点名工具；
 *  - 缺必需主题 / 缺生成物 index → exit 1，并点名缺什么；
 *  - 漂移不静默：CI 前置（`pnpm test` 里的 check:ai-tools）必须失败。
 *
 * 每次用独立临时目录（`mkdtemp`）复制真实手册，避免测试改到仓库文件。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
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

test('--check：当前仓库资料通过（355 工具 / 25 主题）', () => {
  const dir = tempManuals()
  try {
    const result = runScript(['--check', '--docs-dir', dir])
    assert.equal(result.status, 0, result.output)
    assert.match(result.stdout, /校验通过：355 个工具 \/ 25 个主题/)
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

test('每个已注册工具在 index 里都有手册归属（不出现“待补”）', () => {
  const index = readFileSync(join(REAL_DOCS, 'index.md'), 'utf8')
  assert.doesNotMatch(index, /\*\*待补\*\*/, '已注册工具必须被手册覆盖，或在脚本里登记 internal')
  const rows = index.split('\n').filter((line) => line.startsWith('| `'))
  assert.equal(rows.length, 355, `工具表应有 355 行，实际 ${rows.length}`)
})

test('--emit-skills：自动生成 skills/bio-headless 与 skills/bio-struct 且 --check 拦截漂移（ADR-0078 M2）', () => {
  const docsDir = tempManuals()
  const skillsDir = mkdtempSync(join(tmpdir(), 'bio-skills-emit-'))
  try {
    const gen = runScript(['--emit-skills', '--docs-dir', docsDir, '--skills-dir', skillsDir])
    assert.equal(gen.status, 0, gen.output)
    assert.match(gen.stdout, /7 个 Skill 文件/)
    assert.equal(existsSync(join(skillsDir, 'bio-headless', 'SKILL.md')), true)
    assert.equal(existsSync(join(skillsDir, 'bio-headless', 'scripts', 'bio_call.py')), true)
    assert.equal(existsSync(join(skillsDir, 'bio-struct', 'SKILL.md')), true)
    assert.equal(existsSync(join(skillsDir, 'bio-struct', 'references', 'topics-index.md')), true)
    const structSkill = readFileSync(join(skillsDir, 'bio-struct', 'SKILL.md'), 'utf8')
    assert.match(
      structSkill,
      /默认无头可用结构服务端工具共 \*\*138\*\* 个/,
      '默认统计不得把可选多高层 Addon 的 4 个工具算进去',
    )
    assert.match(
      structSkill,
      /多高层结构 Addon（可选，另有 \*\*4\*\* 个工具）/,
      'Skill 必须说明多高层工具需安装 Addon 后可用',
    )
    const topicsIndex = readFileSync(
      join(skillsDir, 'bio-struct', 'references', 'topics-index.md'),
      'utf8',
    )
    assert.match(topicsIndex, /共收录 \*\*138\*\* 个\*\*默认可用\*\*/)
    assert.match(
      topicsIndex,
      /struct\.list_storeys.*需安装多高层结构 Addon.*multistory/,
      '可选 Addon 工具保留文档入口，且主题映射不能是 —',
    )
    assert.match(
      structSkill,
      /\[docs\/ai-tools\/multistory\.md\]\(\.\.\/\.\.\/docs\/ai-tools\/multistory\.md\)/,
      'skills/bio-struct 到仓库根是两层 ..，手册链接不能多一层',
    )
    assert.doesNotMatch(
      structSkill,
      /\(\.\.\/\.\.\/\.\.\/\.\.\/docs\/ai-tools\/multistory\.md\)/,
      '不能生成解析到仓库外的 ../../../../docs 链接',
    )
    // 所有生成的 Markdown 相对链接都必须按其在仓库 skills/ 下的真实位置解析到
    // 存在的文件（防止模板再引入错误层级）。
    for (const relPath of [
      'bio-struct/SKILL.md',
      'bio-headless/SKILL.md',
      'bio-struct/references/topics-index.md',
    ]) {
      const content = readFileSync(join(skillsDir, relPath), 'utf8')
      for (const [, link] of content.matchAll(/\]\(([^)]+)\)/g)) {
        if (link === undefined || /^(?:https?:|#)/.test(link)) continue
        const target = resolve(REPO, 'skills', relPath, '..', decodeURIComponent(link))
        assert.equal(
          existsSync(target),
          true,
          `${relPath} 的相对链接 ${link} 应解析到存在的 ${target}`,
        )
      }
    }

    const checked = runScript(['--check', '--emit-skills', '--docs-dir', docsDir, '--skills-dir', skillsDir])
    assert.equal(checked.status, 0, checked.output)

    // 手改任一 Skill 文件 → 必须被 --check 拦截。
    const skillEntry = join(skillsDir, 'bio-headless', 'SKILL.md')
    writeFileSync(skillEntry, `${readFileSync(skillEntry, 'utf8')}\n手改一行\n`, 'utf8')
    const drifted = runScript(['--check', '--emit-skills', '--docs-dir', docsDir, '--skills-dir', skillsDir])
    assert.equal(drifted.status, 1, 'Skill 文件漂移必须失败')
    assert.match(drifted.output, /skills\/bio-headless\/SKILL\.md 与生成结果不一致（漂移）/)
  } finally {
    rmSync(docsDir, { recursive: true, force: true })
    rmSync(skillsDir, { recursive: true, force: true })
  }
})
