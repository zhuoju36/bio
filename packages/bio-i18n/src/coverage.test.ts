import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../../scripts/i18n-coverage.mjs', import.meta.url))

interface CoverageJson {
  total: number
  translated: number
  missing: { file: string; line: number; text: string }[]
}

/** 造一个临时目录：两个文件，覆盖单/双引号、模板串与注释。 */
function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bio-i18n-coverage-'))
  mkdirSync(join(dir, 'nested'))
  writeFileSync(
    join(dir, 'a.ts'),
    [
      '// 行注释里的中文（文件）不该被统计',
      "export const openLabel = '文件'",
      "export const unknown = '插件专用文案'",
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(dir, 'nested', 'b.js'),
    [
      '/** 块注释里的中文（保存）也不该被统计 */',
      "export const saveLabel = '另存为'",
      'export const template = `共 ${count} 个`',
      '',
    ].join('\n'),
  )
  return dir
}

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

test('覆盖率脚本：--json 字段与计数（跳过注释，2 个文件）', () => {
  const dir = makeFixture()
  try {
    const result = run(['--json', dir])
    assert.equal(result.status, 0, `脚本失败：${result.stderr}`)

    const json = JSON.parse(result.stdout) as CoverageJson
    assert.deepEqual(Object.keys(json).sort(), ['missing', 'total', 'translated'])
    assert.equal(json.total, 4, '注释里的中文不算；两个文件共 4 条字面量')
    assert.equal(json.translated, 2, "『文件』『另存为』在 catalog 里")
    assert.equal(json.missing.length, 2)

    assert.match(json.missing[0]?.file ?? '', /a\.ts$/)
    assert.equal(json.missing[0]?.line, 3)
    assert.equal(json.missing[0]?.text, '插件专用文案')

    assert.match(json.missing[1]?.file ?? '', /b\.js$/)
    assert.equal(json.missing[1]?.text, '共 ${count} 个', '模板串按字面原文统计')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('覆盖率脚本：--check 低于阈值 exit 1，达到阈值 exit 0', () => {
  const dir = makeFixture()
  try {
    const failing = run(['--json', '--check', '--threshold=1', dir])
    assert.equal(failing.status, 1, '2/4 < 100% 应当失败')
    assert.match(failing.stderr, /覆盖率不足/)

    const passing = run(['--json', '--check', '--threshold=0.5', dir])
    assert.equal(passing.status, 0, '2/4 达到 50% 应当通过')
    assert.equal(JSON.parse(passing.stdout).translated, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('覆盖率脚本：默认跳过 *.test.*，--include-tests 才统计', () => {
  const dir = makeFixture()
  try {
    writeFileSync(join(dir, 'extra.test.ts'), "export const ok = '确定'\n")

    const skipped = JSON.parse(run(['--json', dir]).stdout) as CoverageJson
    assert.equal(skipped.total, 4, '测试文件默认不计入')

    const included = JSON.parse(run(['--json', '--include-tests', dir]).stdout) as CoverageJson
    assert.equal(included.total, 5)
    assert.equal(included.translated, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
