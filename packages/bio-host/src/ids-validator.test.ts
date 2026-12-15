import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import type { IfcProfile } from '@building-in-one/bio-core'

import { createHost } from './host.ts'
import {
  IDS_BASE_DIR_ENV,
  IDS_VALIDATOR_ARGS_ENV,
  IDS_VALIDATOR_COMMAND_ENV,
  IDS_VALIDATOR_CWD_ENV,
  IDS_VALIDATOR_TIMEOUT_MS_ENV,
  IFCTESTER_JSON_ARGS,
  createExternalIdsValidatorFromEnvironment,
  createExternalIdsValidator,
  parseIfcTesterJsonReport,
  resolveIdsValidatorConfig,
} from './ids-validator.ts'

/** 一个最小 profile；测试按需覆盖 ids/id 等字段。 */
function profile(overrides: Partial<IfcProfile> = {}): IfcProfile {
  return {
    id: 'struct',
    discipline: 'struct',
    ids: 'struct.ids',
    ifcSchema: 'IFC4',
    version: '1.0.0',
    ...overrides,
  }
}

/** 临时目录随测试结束清理，不往仓库里写任何夹具。 */
function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ids-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeTemp(dir: string, name: string, content: string): string {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

/**
 * 假的"IfcTester 等价 CLI"：把收到的参数、IFC 内容、IDS 内容写到 echo 文件，
 * 并把一份成功的 JSON 报告写到 `{report}`。参数顺序与适配器模板一致。
 */
const SUCCESS_SCRIPT = `
import { readFileSync, writeFileSync } from 'node:fs'
const [
  ifcPath,
  idsPath,
  profileId,
  profileVersion,
  ifcSchema,
  discipline,
  echoPath,
  reportPath,
] = process.argv.slice(2)
writeFileSync(echoPath, JSON.stringify({
  ifc: readFileSync(ifcPath, 'utf8'),
  ids: readFileSync(idsPath, 'utf8'),
  profileId,
  profileVersion,
  ifcSchema,
  discipline,
}))
writeFileSync(reportPath, JSON.stringify({
  status: true,
  specifications: [{ name: '结构交换视图', status: true, requirements: [] }],
}))
`

test('成功：把 IFC、IDS 与 profile 信息传给外部命令，并把 IfcTester JSON 转成报告', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids>结构交换视图</ids>')
  const echoPath = join(dir, 'echo.json')
  const fakePath = writeTemp(dir, 'fake.mjs', SUCCESS_SCRIPT)

  const validator = createExternalIdsValidator({
    command: process.execPath,
    args: [
      fakePath,
      '{ifc}',
      '{ids}',
      '{profileId}',
      '{profileVersion}',
      '{ifcSchema}',
      '{discipline}',
      echoPath,
      '{report}',
    ],
    baseDir: dir,
    timeoutMs: 10_000,
  })

  const report = validator(Buffer.from('IFC-DATA'), profile())

  assert.deepEqual(report, { profileId: 'struct', ok: true, errors: [], warnings: [] })

  // 外部命令实际看到的内容由测试夹具回写，结构固定。
  const echo = JSON.parse(readFileSync(echoPath, 'utf8')) as Record<string, unknown>
  assert.equal(echo['ifc'], 'IFC-DATA', 'IFC 字节应通过临时文件传给外部命令')
  assert.equal(echo['ids'], '<ids>结构交换视图</ids>', '相对 baseDir 的 IDS 应解析成文件路径')
  assert.equal(echo['profileId'], 'struct')
  assert.equal(echo['profileVersion'], '1.0.0')
  assert.equal(echo['ifcSchema'], 'IFC4')
  assert.equal(echo['discipline'], 'struct')
})

test('校验失败：IfcTester 的失败项转成 errors 且 ok:false', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const fakePath = writeTemp(
    dir,
    'fake.mjs',
    `
process.stdout.write(JSON.stringify({
  status: false,
  specifications: [{
    name: '结构交换视图',
    status: false,
    requirements: [
      {
        facet_type: 'Property',
        label: 'Pset_Platform_Structural.MaterialGrade',
        description: 'Pset_Platform_Structural.MaterialGrade 必须存在',
        status: false,
        failed_entities: [{ reason: '属性 MaterialGrade 缺失' }],
      },
      { facet_type: 'Entity', label: 'IfcBeam', status: true, failed_entities: [] },
    ],
  }],
}))
`,
  )

  const validator = createExternalIdsValidator({
    command: process.execPath,
    args: [fakePath, '{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
  })

  const report = validator(Buffer.from('IFC-DATA'), profile())

  assert.equal(report.ok, false)
  assert.equal(report.profileId, 'struct')
  assert.equal(report.warnings.length, 0)
  assert.ok(
    report.errors.some(
      (error) =>
        error.includes('结构交换视图') &&
        error.includes('Pset_Platform_Structural.MaterialGrade') &&
        error.includes('属性 MaterialGrade 缺失'),
    ),
    `失败项应保留 specification 与失败原因，实际：${report.errors.join(' | ')}`,
  )
})

test('命令缺失：显式失败并保留无法启动的原因', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const validator = createExternalIdsValidator({
    command: `bio-ids-command-that-does-not-exist-${process.pid}-${Date.now()}`,
    args: ['{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
  })

  const report = validator(Buffer.from('IFC-DATA'), profile())

  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /无法执行外部 IDS 校验命令/)
  assert.match(report.errors[0] ?? '', /ENOENT/)
})

test('IDS 缺失：不启动外部命令，显式失败', (t) => {
  const dir = tempDir(t)
  const markerPath = join(dir, 'invoked')
  const fakePath = writeTemp(
    dir,
    'fake.mjs',
    `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(markerPath)}, 'invoked')\n`,
  )
  const validator = createExternalIdsValidator({
    command: process.execPath,
    args: [fakePath, '{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
  })

  const report = validator(Buffer.from('IFC-DATA'), profile({ ids: 'missing.ids' }))

  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /IDS 文件不存在/)
  assert.equal(existsSync(markerPath), false, 'IDS 不存在时不应拉起外部命令')
})

test('命令执行失败：非零退出显式失败并带 stderr', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const fakePath = writeTemp(
    dir,
    'fake.mjs',
    `
process.stderr.write('IDS 解析器未安装\\n')
process.exit(3)
`,
  )
  const validator = createExternalIdsValidator({
    command: process.execPath,
    args: [fakePath, '{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
  })

  const report = validator(Buffer.from('IFC-DATA'), profile())

  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /退出码 3/)
  assert.match(report.errors[0] ?? '', /IDS 解析器未安装/)
})

test('超时：显式失败并保留超时原因', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const fakePath = writeTemp(
    dir,
    'fake.mjs',
    'setTimeout(() => {}, 10_000)\n',
  )
  const validator = createExternalIdsValidator({
    command: process.execPath,
    args: [fakePath, '{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 200,
  })

  const report = validator(Buffer.from('IFC-DATA'), profile())

  assert.equal(report.ok, false)
  assert.match(report.errors[0] ?? '', /超时/)
  assert.match(report.errors[0] ?? '', /200ms/)
})

test('非法输出：非 JSON、缺 status、空输出都 fail-closed', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const cases = [
    { name: 'not-json', source: `process.stdout.write('这不是 JSON')\n`, expected: /不是合法 JSON/ },
    {
      name: 'missing-status',
      source: `process.stdout.write(JSON.stringify({ specifications: [] }))\n`,
      expected: /缺少布尔字段 status/,
    },
    { name: 'empty', source: '', expected: /没有输出可解析的报告/ },
  ]

  for (const testCase of cases) {
    const fakePath = writeTemp(dir, `${testCase.name}.mjs`, testCase.source)
    const validator = createExternalIdsValidator({
      command: process.execPath,
      args: [fakePath, '{ifc}', '{ids}'],
      baseDir: dir,
      timeoutMs: 10_000,
    })

    const report = validator(Buffer.from('IFC-DATA'), profile())

    assert.equal(report.ok, false, `${testCase.name} 不得通过`)
    assert.match(report.errors[0] ?? '', testCase.expected)
  }
})

test('报告解析：顶层 status=true 但 specification 失败时不放行', () => {
  const report = parseIfcTesterJsonReport(
    JSON.stringify({
      status: true,
      specifications: [{ name: '结构交换视图', status: false, requirements: [] }],
    }),
    profile(),
  )

  assert.equal(report.ok, false)
  assert.ok(report.errors.some((error) => error.includes('结构交换视图')))
})

test('自定义 parseReport：抛错或返回自相矛盾结果都 fail-closed', (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const fakePath = writeTemp(dir, 'fake.mjs', `process.stdout.write(JSON.stringify({ status: true }))\n`)

  const thrown = createExternalIdsValidator({
    command: process.execPath,
    args: [fakePath, '{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
    parseReport: () => {
      throw new Error('解析器异常')
    },
  })
  const thrownReport = thrown(Buffer.from('IFC-DATA'), profile())
  assert.equal(thrownReport.ok, false)
  assert.match(thrownReport.errors[0] ?? '', /无法解析/)
  assert.match(thrownReport.errors[0] ?? '', /解析器异常/)

  const contradictory = createExternalIdsValidator({
    command: process.execPath,
    args: [fakePath, '{ifc}', '{ids}'],
    baseDir: dir,
    timeoutMs: 10_000,
    parseReport: () => ({
      profileId: 'struct',
      ok: true,
      errors: ['仍有失败项'],
      warnings: [],
    }),
  })
  const contradictoryReport = contradictory(Buffer.from('IFC-DATA'), profile())
  assert.equal(contradictoryReport.ok, false)
  assert.match(contradictoryReport.errors[0] ?? '', /自相矛盾/)
})

test('注入点：BioOptions.ifcProfiles 注册的 profile 走外部校验器，未注入校验器的仍 fail-closed', async (t) => {
  const dir = tempDir(t)
  writeTemp(dir, 'struct.ids', '<ids/>')
  const echoPath = join(dir, 'echo.json')
  const fakePath = writeTemp(dir, 'fake.mjs', SUCCESS_SCRIPT)
  const validator = createExternalIdsValidator({
    command: process.execPath,
    args: [
      fakePath,
      '{ifc}',
      '{ids}',
      '{profileId}',
      '{profileVersion}',
      '{ifcSchema}',
      '{discipline}',
      echoPath,
      '{report}',
    ],
    baseDir: dir,
    timeoutMs: 10_000,
  })

  const host = createHost({
    ifcProfiles: [
      { profile: profile(), validator },
      { profile: profile({ id: 'arch', discipline: 'arch', ids: 'missing.ids' }) },
    ],
  })
  await host.start()
  try {
    assert.equal(host.bio.profiles.find('struct')?.ids, 'struct.ids')

    const structReport = host.bio.profiles.validate(Buffer.from('IFC-DATA'), 'struct')
    assert.equal(structReport.ok, true, '注入的校验器应被 profile 注册表调用')

    const archReport = host.bio.profiles.validate(Buffer.from('IFC-DATA'), 'arch')
    assert.equal(archReport.ok, false, '只注册 profile 不应假通过')
    assert.match(archReport.errors[0] ?? '', /未注册校验器/)
  } finally {
    await host.stop()
  }
})

test('IfcTester 参数模板：IDS 在前、IFC 在后，报告写文件', () => {
  assert.deepEqual([...IFCTESTER_JSON_ARGS], [
    '-m',
    'ifctester',
    '{ids}',
    '{ifc}',
    '-r',
    'Json',
    '-o',
    '{report}',
  ])
})

test('环境变量：未配置时返回 config: undefined，不隐式启用外部命令', () => {
  assert.deepEqual(resolveIdsValidatorConfig({}), { ok: true, config: undefined })

  const fromEnvironment = createExternalIdsValidatorFromEnvironment({})
  assert.equal(fromEnvironment.ok, true)
  if (fromEnvironment.ok) {
    assert.equal(fromEnvironment.config, undefined)
    assert.equal(fromEnvironment.validator, undefined)
  }
})

test('环境变量：设置命令后默认使用 IfcTester 参数模板，并解析超时/baseDir/cwd', () => {
  const resolved = resolveIdsValidatorConfig({
    [IDS_VALIDATOR_COMMAND_ENV]: ' python3 ',
    [IDS_BASE_DIR_ENV]: '/repo',
    [IDS_VALIDATOR_TIMEOUT_MS_ENV]: '1500',
    [IDS_VALIDATOR_CWD_ENV]: '/repo/work',
  })
  assert.equal(resolved.ok, true)
  if (!resolved.ok) return
  assert.ok(resolved.config !== undefined)
  assert.equal(resolved.config.command, 'python3')
  assert.deepEqual([...resolved.config.args], [...IFCTESTER_JSON_ARGS])
  assert.equal(resolved.config.baseDir, '/repo')
  assert.equal(resolved.config.timeoutMs, 1500)
  assert.equal(resolved.config.cwd, '/repo/work')

  const custom = resolveIdsValidatorConfig({
    [IDS_VALIDATOR_COMMAND_ENV]: 'ifctester',
    [IDS_VALIDATOR_ARGS_ENV]: '["--ids","{ids}","--ifc","{ifc}","--json"]',
  })
  assert.equal(custom.ok, true)
  if (!custom.ok) return
  assert.deepEqual(custom.config?.args, ['--ids', '{ids}', '--ifc', '{ifc}', '--json'])
})

test('环境变量：不完整或非法配置显式报错', () => {
  const missingCommand = resolveIdsValidatorConfig({ [IDS_BASE_DIR_ENV]: '/repo' })
  assert.equal(missingCommand.ok, false)
  if (!missingCommand.ok) {
    assert.match(missingCommand.error, /BIO_IDS_VALIDATOR_COMMAND/)
  }

  const badJson = resolveIdsValidatorConfig({
    [IDS_VALIDATOR_COMMAND_ENV]: 'python3',
    [IDS_VALIDATOR_ARGS_ENV]: 'not-json',
  })
  assert.equal(badJson.ok, false)
  if (!badJson.ok) assert.match(badJson.error, /JSON 字符串数组/)

  const badShape = resolveIdsValidatorConfig({
    [IDS_VALIDATOR_COMMAND_ENV]: 'python3',
    [IDS_VALIDATOR_ARGS_ENV]: '["-m", 3]',
  })
  assert.equal(badShape.ok, false)
  if (!badShape.ok) assert.match(badShape.error, /JSON 字符串数组/)

  for (const timeout of ['0', '-1', '1.5', 'abc']) {
    const badTimeout = resolveIdsValidatorConfig({
      [IDS_VALIDATOR_COMMAND_ENV]: 'python3',
      [IDS_VALIDATOR_TIMEOUT_MS_ENV]: timeout,
    })
    assert.equal(badTimeout.ok, false, `超时 ${timeout} 应被拒绝`)
    if (!badTimeout.ok) assert.match(badTimeout.error, /正整数毫秒数/)
  }

  const fromEnvironment = createExternalIdsValidatorFromEnvironment({
    [IDS_VALIDATOR_COMMAND_ENV]: 'python3',
    [IDS_VALIDATOR_ARGS_ENV]: 'not-json',
  })
  assert.equal(fromEnvironment.ok, false)
  if (!fromEnvironment.ok) assert.match(fromEnvironment.error, /BIO_IDS_VALIDATOR_ARGS/)
})
