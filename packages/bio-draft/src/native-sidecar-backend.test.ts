import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  createDraftNativeSidecarBackend,
  DRAFT_SIDECAR_PROTOCOL_VERSION,
  parseSidecarStats,
} from './native-sidecar-backend.ts'
import type {
  DraftNativeSidecarBackend,
  DraftSidecarHandlers,
  DraftSidecarStats,
} from './native-sidecar-backend.ts'

/**
 * 单测不依赖真实大图纸：用一个 Node 脚本冒充 sidecar，按 v1 协议吐 NDJSON。
 * 真实 DWG 的联调在 `native-sidecar.integration.test.ts`（找不到文件就 skip）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const MOCK = resolve(HERE, '../test-fixtures/mock-sidecar.mjs')
const MOCK_DIR = mkdtempSync(join(tmpdir(), 'bio-draft-sidecar-mock-'))
const WRAPPER = join(MOCK_DIR, 'mock-sidecar.sh')

// 后端要求 binPath 是**可执行文件**；测试里用一层 sh 包装把 node 与 mock 脚本接上。
writeFileSync(
  WRAPPER,
  `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MOCK)} "$@"\n`,
  { mode: 0o755 },
)
after(() => rmSync(MOCK_DIR, { recursive: true, force: true }))

/**
 * 本文件用 POSIX `#!/bin/sh` 包装脚本冒充 draft-sidecar（mock-sidecar.sh）。
 * draft-sidecar 是平台二进制，Windows 上必须是真实 .exe：shebang 脚本
 * `spawn` 会直接 EFTYPE，这类用例在 Windows 显式跳过（生产路径在 Windows 上
 * 走真实 sidecar 二进制，与此无关）。协议映射本身在 Linux/macOS 上照常覆盖。
 */
const POSIX_MOCK_SIDECAR_SKIP = '需要 POSIX 可执行假件（Windows 需真实 .exe）'

function backend(): DraftNativeSidecarBackend {
  return createDraftNativeSidecarBackend({ binPath: WRAPPER })
}

/** mock 的行为由环境变量选择（见 test-fixtures/mock-sidecar.mjs）。 */
function envFor(mode: string): NodeJS.ProcessEnv {
  return { ...process.env, BIO_DRAFT_MOCK_MODE: mode }
}

/** mock 不读输入文件，路径可以不存在。 */
const MOCK_INPUT = '/tmp/bio-draft-mock-input.dwg'

test('协议：header 版本不匹配时明确报错', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('bad-protocol'), timeoutMs: 5000 }),
    /协议版本不匹配.*v1.*v2/,
  )
})

test('流式组装：header / entity / block / xref / layout / done', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const order: string[] = []
  const handlers: DraftSidecarHandlers = {
    header: (header) => order.push(`header:${header.format}`),
    entity: (entity) => order.push(`entity:${entity.kind}`),
    block: (block) => order.push(`block:${block.name}`),
    xref: (xref) => order.push(`xref:${xref.name}`),
    layout: (layout) => order.push(`layout:${layout.name}`),
    done: (done) => order.push(`done:${done.entities}`),
  }

  const document = await backend().openStream(MOCK_INPUT, handlers, {
    env: envFor('ok'),
    timeoutMs: 5000,
  })

  assert.deepEqual(order, [
    'header:dwg',
    'entity:line',
    'entity:circle',
    'entity:text',
    'block:B1',
    'xref:XREF1',
    'layout:Sheet1',
    'done:3',
  ])

  // 头部 → 契约文档
  assert.equal(document.format, 'dwg')
  assert.deepEqual(document.layers, ['0', '梁'])
  assert.deepEqual(document.layerColors, [
    { name: '0', rgb: '#ffffff', aci: 7 },
    { name: '梁', rgb: '#ff0000', aci: 1 },
  ])
  assert.equal(document.insunits, 6)
  assert.deepEqual(document.bbox, { minX: 0, minY: 0, maxX: 10, maxY: 5 })
  assert.equal(document.skipped, 0)

  // 样式表（DWG 走 sidecar 时与 DXF 的 wasm 路径同一套契约字段）
  assert.deepEqual(
    document.dimStyles.map((style) => style.name),
    ['Standard', '出图'],
  )
  assert.equal(document.dimStyleCurrent, '出图')
  assert.equal(document.textStyleCurrent, '宋体')
  const dimStyle = document.dimStyles.find((style) => style.name === '出图')
  assert.equal(dimStyle?.textHeight, 300)
  assert.equal(dimStyle?.precision, 3)
  assert.equal(dimStyle?.color, '#ff0000')
  assert.equal(document.textStyles.find((style) => style.name === '宋体')?.fontFamily, 'simsun.ttf')

  // 图元（与 draft-io 扁平口径一致，契约层完成降级）
  const entities = document.entities()
  assert.equal(entities.length, 3)
  assert.equal(entities[0]!.kind, 'line')
  assert.deepEqual(entities[0]!.points, [0, 0, 10, 0])
  assert.deepEqual(entities[0]!.points3d, [0, 0, 0, 10, 0, 0])
  assert.equal(entities[0]!.layer, '梁')
  assert.equal(entities[1]!.kind, 'circle')
  assert.deepEqual(entities[1]!.points, [5, 5, 2])
  assert.equal(entities[2]!.kind, 'text')
  assert.equal(entities[2]!.text, '你好')

  // 块 / 外部参照 / 布局
  assert.equal(document.blocks.length, 1)
  assert.equal(document.blocks[0]!.name, 'B1')
  assert.deepEqual(document.blocks[0]!.basePoint, [1, 2, 0])
  assert.equal(document.blocks[0]!.description, '测试块')
  assert.equal(document.blocks[0]!.entities[0]!.kind, 'line')
  assert.equal(document.xrefs.length, 1)
  assert.equal(document.xrefs[0]!.path, 'x.dwg')
  assert.equal(document.layouts.length, 1)
  assert.equal(document.layouts[0]!.paperWidth, 420)
})

test('stream：只解析不组装，返回 done 行', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const done = await backend().stream(
    MOCK_INPUT,
    { warning: () => assert.fail('ok 模式不应有 warning') },
    { env: envFor('ok'), timeoutMs: 5000 },
  )
  assert.equal(done.entities, 3)
  assert.equal(done.totalEntities, 3)
  assert.equal(done.truncated, false)
  assert.deepEqual(done.bbox, [0, 0, 10, 5])
})

test('Uint8Array 输入会落到临时文件再解析', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  // mock 不读文件内容，只验证"字节输入"这条路径能走通（生产里由 sidecar 读临时文件）
  const document = await backend().open(new Uint8Array([1, 2, 3]), {
    env: envFor('ok'),
    timeoutMs: 5000,
  })
  assert.equal(document.entities().length, 3)
})

test('done 与 entity 行数不一致时拒绝（防止静默截断）', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('bad-done'), timeoutMs: 5000 }),
    /done\.entities=99.*不一致/,
  )
})

test('没有 done 行时拒绝（输出被截断）', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('no-done'), timeoutMs: 5000 }),
    /没有输出 done 行/,
  )
})

test('非法 JSON 行报出行号', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('malformed'), timeoutMs: 5000 }),
    /第 2 行不是合法 JSON/,
  )
})

test('sidecar 非 0 退出时把退出码与 stderr 带进错误', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('fail'), timeoutMs: 5000 }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /退出码 1/)
      assert.match(error.message, /内核炸了/)
      return true
    },
  )
})

test('超时会 kill 进程并报错', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const started = Date.now()
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('timeout'), timeoutMs: 200 }),
    /超时（200ms）/,
  )
  assert.ok(Date.now() - started < 5000, '超时必须真的打断进程，而不是等到它自己退出')
})

test('AbortSignal 取消：错误名是 AbortError', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const controller = new AbortController()
  const promise = backend().openFile(MOCK_INPUT, {
    env: envFor('timeout'),
    timeoutMs: 5000,
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 100)
  await assert.rejects(promise, { name: 'AbortError' })
})

test('回调抛错会终止解析并原样抛给调用方', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openStream(
      MOCK_INPUT,
      {
        entity: () => {
          throw new Error('回调炸了')
        },
      },
      { env: envFor('ok'), timeoutMs: 5000 },
    ),
    /回调炸了/,
  )
})

test('stderr 逐行回调（--stats 等诊断不污染 stdout）', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const lines: string[] = []
  const document = await backend().openStream(
    MOCK_INPUT,
    { stderr: (line) => lines.push(line) },
    { env: envFor('noise'), timeoutMs: 5000 },
  )
  assert.equal(document.entities().length, 3)
  assert.ok(lines.some((line) => line.includes('diagnostic line 1')))
  assert.ok(lines.some((line) => line.includes('"type":"stats"')))
})

test('找不到可执行文件时错误里带路径', async () => {
  const missing = createDraftNativeSidecarBackend({
    binPath: join(MOCK_DIR, '不存在-draft-sidecar'),
  })
  await assert.rejects(
    missing.openFile(MOCK_INPUT, { timeoutMs: 5000 }),
    /无法启动 draft-sidecar.*不存在/,
  )
})

test('截断：done.truncated/totalEntities 与 warning 原样暴露，--stats 可读', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const warnings: string[] = []
  let done: import('./native-sidecar-backend.ts').DraftSidecarDone | undefined
  let stats: DraftSidecarStats | undefined
  const argvFile = join(MOCK_DIR, 'argv-truncated.json')
  const document = await backend().openStream(
    MOCK_INPUT,
    {
      warning: (warning) => warnings.push(warning.code),
      done: (value) => {
        done = value
      },
      stats: (value) => {
        stats = value
      },
    },
    {
      env: { ...envFor('truncated'), BIO_DRAFT_MOCK_ARGV: argvFile },
      timeoutMs: 5000,
      maxEntities: 200_000,
      layers: ['Part', '0'],
      stats: true,
    },
  )
  assert.equal(document.entities().length, 3)
  assert.ok(done !== undefined)
  assert.equal(done.truncated, true)
  assert.equal(done.totalEntities, 3_559_845)
  assert.equal(done.emittedEntities, 4)
  assert.deepEqual(warnings, ['truncated'])
  assert.ok(stats !== undefined)
  assert.equal(stats.peakRssBytes, 4_038_893_568)
  // 参数确实透传给 sidecar（不是后端自己截的）
  const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
  assert.ok(argv.includes('--max-entities'))
  assert.equal(argv[argv.indexOf('--max-entities') + 1], '200000')
  assert.equal(argv[argv.indexOf('--layers') + 1], 'Part,0')
  assert.ok(argv.includes('--stats'))
})

test('stats：缺字段/类型不对按协议错误拒绝，不是"猜"', () => {
  assert.throws(() => parseSidecarStats({ type: 'stats' }), /stats\.readMs/)
  assert.throws(() => parseSidecarStats({ type: 'done' }), /type 必须是 "stats"/)
})

test('协议版本常量是 1（后端与 sidecar 共用的契约）', () => {
  assert.equal(DRAFT_SIDECAR_PROTOCOL_VERSION, 1)
})

// ───────────────────────── 2D-B：编组 / 块模式 / 按需块加载 ─────────────────────────

test('编组：sidecar 的句柄映射成实体下标，进入 DraftDocument.groups', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const groups: string[] = []
  const document = await backend().openStream(
    MOCK_INPUT,
    {
      group: (group) => groups.push(`${group.name}:${group.handles.join(',')}`),
    },
    { env: envFor('groups'), timeoutMs: 5000, groups: true },
  )
  assert.deepEqual(groups, ['GRP_A:10,12'], 'group 行原样回调（成员是句柄）')
  assert.equal(document.groups.length, 1)
  assert.equal(document.groups[0]!.name, 'GRP_A')
  assert.equal(document.groups[0]!.description, '测试编组')
  // 实体 10 是第 0 个、12 是第 2 个；组按 handle 映射，不按出现顺序猜。
  assert.deepEqual(document.groups[0]!.entities, [0, 2])
})

test('编组：done.groups 与实际 group 行数不一致时拒绝', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('bad-groups'), timeoutMs: 5000 }),
    /done\.groups=9.*group 行数 1 不一致/,
  )
})

test('老 sidecar（done 缺 groups/blockNames）仍可读：按 0 / [] 降级', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const done = await backend().stream(MOCK_INPUT, {}, { env: envFor('ok'), timeoutMs: 5000 })
  assert.equal(done.groups, 0)
  assert.equal(done.blockEntitiesSkipped, 0)
  // mock ok 现在带清单；单独验证"缺字段"的解析路径。
  const parsed = await import('./native-sidecar-backend.ts').then((module) =>
    module.parseSidecarDone({
      type: 'done',
      entities: 0,
      blockEntities: 0,
      emittedEntities: 0,
      totalEntities: 0,
      skipped: 0,
      truncated: false,
      blocks: 0,
      xrefs: 0,
      layers: 0,
      elapsedMs: 1,
      parseMs: 1,
    }),
  )
  assert.equal(parsed.groups, 0)
  assert.equal(parsed.blockEntitiesSkipped, 0)
  assert.deepEqual(parsed.blockNames, [])
})

test('块模式/编组参数确实透传给 sidecar', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const argvFile = join(MOCK_DIR, 'argv-blocks.json')
  await backend().stream(
    MOCK_INPUT,
    {},
    {
      env: { ...envFor('ok'), BIO_DRAFT_MOCK_ARGV: argvFile },
      timeoutMs: 5000,
      blocksMode: 'top-level',
      blockNames: ['B1', 'B2'],
      groups: false,
    },
  )
  const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
  assert.equal(argv[argv.indexOf('--blocks-mode') + 1], 'top-level')
  assert.equal(argv[argv.indexOf('--block-names') + 1], 'B1,B2')
  assert.ok(argv.includes('--no-groups'))

  const groupsFile = join(MOCK_DIR, 'argv-groups.json')
  await backend().stream(
    MOCK_INPUT,
    {},
    { env: { ...envFor('ok'), BIO_DRAFT_MOCK_ARGV: groupsFile }, timeoutMs: 5000, groups: true },
  )
  assert.ok((JSON.parse(readFileSync(groupsFile, 'utf8')) as string[]).includes('--groups'))
})

test('loadBlocks：只拉指定块定义，未找到的块名如实返回', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const loaded = await backend().loadBlocks(MOCK_INPUT, ['B1'], {
    env: envFor('blocks-load'),
    timeoutMs: 5000,
  })
  assert.equal(loaded.blocks.length, 1)
  assert.equal(loaded.blocks[0]!.name, 'B1')
  assert.equal(loaded.blocks[0]!.entities.length, 1)
  assert.deepEqual(loaded.missing, [])
  assert.equal(loaded.done.blocks, 1)
  assert.equal(loaded.done.blockEntities, 1)

  const missing = await backend().loadBlocks(MOCK_INPUT, ['NOPE'], {
    env: envFor('blocks-load'),
    timeoutMs: 5000,
  })
  assert.equal(missing.blocks.length, 0)
  assert.deepEqual(missing.missing, ['NOPE'], '拼错的块名不能静默丢')
  assert.equal(missing.done.blockEntitiesSkipped, 1)

  await assert.rejects(backend().loadBlocks(MOCK_INPUT, [], { timeoutMs: 5000 }), /至少一个块名/)
})

test('loadBlocks：忽略 maxEntities（块加载不该被首屏预算截断）', async (t) => {
  // mock sidecar 是 POSIX sh 包装脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_MOCK_SIDECAR_SKIP); return }
  const argvFile = join(MOCK_DIR, 'argv-load-blocks.json')
  await backend().loadBlocks(MOCK_INPUT, ['B1'], {
    env: { ...envFor('blocks-load'), BIO_DRAFT_MOCK_ARGV: argvFile },
    timeoutMs: 5000,
    maxEntities: 2,
  })
  const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
  assert.ok(!argv.includes('--max-entities'), `块加载不应带 --max-entities：${argv.join(' ')}`)
  assert.equal(argv[argv.indexOf('--block-names') + 1], 'B1')
  assert.equal(argv[argv.indexOf('--blocks-mode') + 1], 'all')
})
