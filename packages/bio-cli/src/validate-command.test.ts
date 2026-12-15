import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import {
  IDS_BASE_DIR_ENV,
  IDS_VALIDATOR_ARGS_ENV,
  IDS_VALIDATOR_COMMAND_ENV,
  IFCTESTER_JSON_ARGS,
} from '@building-in-one/bio-host'
import type { IfcProfile, ValidationReport } from '@building-in-one/bio-host'

import {
  formatValidateHelpText,
  parseValidateArgs,
  runValidateCommand,
} from './validate-command.ts'
import type { ValidateCommandDeps } from './validate-command.ts'

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'bio-validate-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeTemp(dir: string, name: string, content: string): string {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

function tempProfile(overrides: Partial<IfcProfile> = {}): IfcProfile {
  return {
    id: 'tmp',
    discipline: 'struct',
    ids: 'tmp.ids',
    ifcSchema: 'IFC4',
    version: '1.0.0',
    ...overrides,
  }
}

function envFor(
  dir: string,
  fakePath: string,
  args: readonly string[],
  extra: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> {
  return {
    [IDS_VALIDATOR_COMMAND_ENV]: process.execPath,
    [IDS_VALIDATOR_ARGS_ENV]: JSON.stringify([fakePath, ...args]),
    [IDS_BASE_DIR_ENV]: dir,
    ...extra,
  }
}

interface RunResult {
  readonly code: number
  readonly out: readonly string[]
  readonly err: readonly string[]
}

async function run(
  argv: readonly string[],
  deps: ValidateCommandDeps,
): Promise<RunResult> {
  const out: string[] = []
  const err: string[] = []
  const code = await runValidateCommand(argv, '0.0.0-test', {
    ...deps,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  })
  return { code, out, err }
}

function parseReport(result: RunResult): ValidationReport {
  return JSON.parse(result.out.join('\n')) as ValidationReport
}

const OK_SCRIPT = `import { readFileSync, writeFileSync } from 'node:fs'
const [ifcPath, idsPath, reportPath] = process.argv.slice(2)
if (!readFileSync(ifcPath, 'utf8').includes('ISO-10303-21')) throw new Error('IFC 内容未传给外部命令')
if (!readFileSync(idsPath, 'utf8').includes('<ids')) throw new Error('IDS 内容未传给外部命令')
writeFileSync(reportPath, JSON.stringify({
  status: true,
  specifications: [{ name: '测试交换视图', status: true, requirements: [] }],
}))
`

const FAILING_REPORT_SCRIPT = `import { writeFileSync } from 'node:fs'
const [, , reportPath] = process.argv.slice(2)
writeFileSync(reportPath, JSON.stringify({
  status: false,
  specifications: [{
    name: '测试交换视图',
    status: false,
    requirements: [{
      description: 'IfcBeam 必须存在',
      status: false,
      failed_entities: [{ reason: '缺少 IfcBeam' }],
    }],
  }],
}))
`

test('参数解析：支持 --profile/-p/--profile=、--json 与 --help', () => {
  const basic = parseValidateArgs(['--profile', 'struct', 'model.ifc'])
  assert.equal(basic.ok, true)
  if (basic.ok) {
    assert.equal(basic.args.profile, 'struct')
    assert.equal(basic.args.ifcPath, 'model.ifc')
    assert.equal(basic.args.json, false)
    assert.equal(basic.args.showHelp, false)
  }

  const long = parseValidateArgs(['--profile=arch', '--json', 'model.ifc'])
  assert.equal(long.ok, true)
  if (long.ok) {
    assert.equal(long.args.profile, 'arch')
    assert.equal(long.args.json, true)
  }

  const short = parseValidateArgs(['-p', 'struct', 'model.ifc'])
  assert.equal(short.ok, true)
  if (short.ok) assert.equal(short.args.profile, 'struct')

  const help = parseValidateArgs(['--help'])
  assert.equal(help.ok, true)
  if (help.ok) assert.equal(help.args.showHelp, true)

  assert.equal(parseValidateArgs([]).ok, false)
  assert.equal(parseValidateArgs(['--profile', 'struct']).ok, false)
  assert.equal(parseValidateArgs(['model.ifc']).ok, false)
  assert.equal(parseValidateArgs(['--profile', 'struct', 'a.ifc', 'b.ifc']).ok, false)
  assert.equal(parseValidateArgs(['--profile', 'struct', '--unknown', 'a.ifc']).ok, false)
  assert.equal(parseValidateArgs(['--profile=']).ok, false)
})

test('帮助文本说明外部校验器环境变量与 IfcTester 默认模板', () => {
  const help = formatValidateHelpText('0.1.0')
  assert.match(help, /bio validate --profile <id> <ifc>/)
  assert.match(help, /BIO_IDS_VALIDATOR_COMMAND/)
  assert.match(help, /BIO_IDS_VALIDATOR_ARGS/)
  assert.match(help, /BIO_IDS_BASE_DIR/)
  assert.ok(help.includes(JSON.stringify([...IFCTESTER_JSON_ARGS])))
})

test('参数错误：退出码 2，报告写到 stderr', async () => {
  const result = await run(['--profile'], { env: {} })
  assert.equal(result.code, 2)
  assert.equal(result.out.length, 0)
  assert.match(result.err.join('\n'), /缺少 IFC profile id/)
})

test('成功：临时 profile + fake 外部命令，输出 ValidationReport 且 exit 0', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')
  const fakePath = writeTemp(dir, 'fake-ok.mjs', OK_SCRIPT)

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}', '{report}']),
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 0)
  assert.equal(result.err.length, 0)
  assert.deepEqual(parseReport(result), {
    profileId: 'tmp',
    ok: true,
    errors: [],
    warnings: [],
  })
})

test('默认平台 profile：struct 使用 schemas/ids/struct.ids 约定路径', async (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'schemas', 'ids'), { recursive: true })
  writeFileSync(join(dir, 'schemas', 'ids', 'struct.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')
  const fakePath = writeTemp(dir, 'fake-ok.mjs', OK_SCRIPT)

  const result = await run(['--profile', 'struct', 'model.ifc', '--json'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}', '{report}']),
    cwd: dir,
  })

  assert.equal(result.code, 0)
  assert.deepEqual(parseReport(result), {
    profileId: 'struct',
    ok: true,
    errors: [],
    warnings: [],
  })
})

test('校验未通过：exit 1，人类可读输出保留失败明细', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')
  const fakePath = writeTemp(dir, 'fake-fail-report.mjs', FAILING_REPORT_SCRIPT)

  const result = await run(['--profile', 'tmp', 'model.ifc'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}', '{report}']),
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const text = result.out.join('\n')
  assert.match(text, /结果：未通过/)
  assert.match(text, /IfcBeam 必须存在/)
  assert.match(text, /缺少 IfcBeam/)
})

test('未知 profile：exit 1，列出可用 profile', async (t) => {
  const dir = tempDir(t)
  const result = await run(['--profile', 'nope', 'model.ifc', '--json'], {
    env: {},
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  assert.ok(report.errors.some((error) => error.includes('未注册的 profile: nope')))
  const available = report.errors.find((error) => error.includes('可用 profile'))
  assert.ok(available?.includes('tmp'), `应列出可用 profile，实际：${report.errors.join(' | ')}`)
})

test('未配置校验器：exit 1，fail-closed 并提示环境变量', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: {},
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  const text = report.errors.join('\n')
  assert.match(text, /未注册校验器/)
  assert.match(text, /未配置外部 IDS 校验器/)
  assert.match(text, /BIO_IDS_VALIDATOR_COMMAND/)
})

test('校验器配置非法：exit 1，指出具体环境变量', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: {
      [IDS_VALIDATOR_COMMAND_ENV]: 'python3',
      [IDS_VALIDATOR_ARGS_ENV]: 'not-json',
      [IDS_BASE_DIR_ENV]: dir,
    },
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  const text = report.errors.join('\n')
  assert.match(text, /外部 IDS 校验器配置无效/)
  assert.match(text, /BIO_IDS_VALIDATOR_ARGS/)
})

test('IFC 文件缺失：exit 1，给出可操作原因', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  const fakePath = writeTemp(dir, 'fake-ok.mjs', OK_SCRIPT)

  const result = await run(['--profile', 'tmp', 'missing.ifc', '--json'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}', '{report}']),
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /无法读取 IFC 文件/)
})

test('IDS 文件缺失：exit 1，且不拉起外部命令', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')
  const markerPath = join(dir, 'invoked')
  const fakePath = writeTemp(
    dir,
    'fake-marker.mjs',
    `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(markerPath)}, 'invoked')\n`,
  )

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}']),
    cwd: dir,
    profiles: [tempProfile({ ids: 'missing.ids' })],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /IDS 文件不存在/)
  assert.equal(existsSync(markerPath), false, 'IDS 不存在时不应拉起外部命令')
})

test('校验器命令缺失：exit 1，保留无法启动的原因', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: {
      [IDS_VALIDATOR_COMMAND_ENV]: `bio-ids-command-that-does-not-exist-${process.pid}-${Date.now()}`,
      [IDS_VALIDATOR_ARGS_ENV]: JSON.stringify(['{ifc}', '{ids}']),
      [IDS_BASE_DIR_ENV]: dir,
    },
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  const text = report.errors.join('\n')
  assert.match(text, /无法执行外部 IDS 校验命令/)
  assert.match(text, /ENOENT/)
})

test('校验器非零退出：exit 1，保留退出码与 stderr', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')
  const fakePath = writeTemp(
    dir,
    'fake-exit.mjs',
    `process.stderr.write('模拟 IDS 解析器失败\\n')\nprocess.exit(3)\n`,
  )

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}']),
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  const text = report.errors.join('\n')
  assert.match(text, /退出码 3/)
  assert.match(text, /模拟 IDS 解析器失败/)
})

test('校验器输出不可解析：exit 1', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'tmp.ids'), '<ids/>')
  writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;')
  const fakePath = writeTemp(
    dir,
    'fake-garbage.mjs',
    `process.stdout.write('这不是 JSON')\n`,
  )

  const result = await run(['--profile', 'tmp', 'model.ifc', '--json'], {
    env: envFor(dir, fakePath, ['{ifc}', '{ids}']),
    cwd: dir,
    profiles: [tempProfile()],
  })

  assert.equal(result.code, 1)
  const report = parseReport(result)
  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /不是合法 JSON/)
})

test('帮助：exit 0，不要求 profile 与文件', async () => {
  const result = await run(['--help'], { env: {} })
  assert.equal(result.code, 0)
  assert.match(result.out.join('\n'), /IFC profile IDS 校验/)
  assert.equal(result.err.length, 0)
})
