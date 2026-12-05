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

function backend(): DraftNativeSidecarBackend {
  return createDraftNativeSidecarBackend({ binPath: WRAPPER })
}

/** mock 的行为由环境变量选择（见 test-fixtures/mock-sidecar.mjs）。 */
function envFor(mode: string): NodeJS.ProcessEnv {
  return { ...process.env, BIO_DRAFT_MOCK_MODE: mode }
}

/** mock 不读输入文件，路径可以不存在。 */
const MOCK_INPUT = '/tmp/bio-draft-mock-input.dwg'

test('协议：header 版本不匹配时明确报错', async () => {
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('bad-protocol'), timeoutMs: 5000 }),
    /协议版本不匹配.*v1.*v2/,
  )
})

test('流式组装：header / entity / block / xref / layout / done', async () => {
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

test('stream：只解析不组装，返回 done 行', async () => {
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

test('Uint8Array 输入会落到临时文件再解析', async () => {
  // mock 不读文件内容，只验证"字节输入"这条路径能走通（生产里由 sidecar 读临时文件）
  const document = await backend().open(new Uint8Array([1, 2, 3]), {
    env: envFor('ok'),
    timeoutMs: 5000,
  })
  assert.equal(document.entities().length, 3)
})

test('done 与 entity 行数不一致时拒绝（防止静默截断）', async () => {
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('bad-done'), timeoutMs: 5000 }),
    /done\.entities=99.*不一致/,
  )
})

test('没有 done 行时拒绝（输出被截断）', async () => {
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('no-done'), timeoutMs: 5000 }),
    /没有输出 done 行/,
  )
})

test('非法 JSON 行报出行号', async () => {
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('malformed'), timeoutMs: 5000 }),
    /第 2 行不是合法 JSON/,
  )
})

test('sidecar 非 0 退出时把退出码与 stderr 带进错误', async () => {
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

test('超时会 kill 进程并报错', async () => {
  const started = Date.now()
  await assert.rejects(
    backend().openFile(MOCK_INPUT, { env: envFor('timeout'), timeoutMs: 200 }),
    /超时（200ms）/,
  )
  assert.ok(Date.now() - started < 5000, '超时必须真的打断进程，而不是等到它自己退出')
})

test('AbortSignal 取消：错误名是 AbortError', async () => {
  const controller = new AbortController()
  const promise = backend().openFile(MOCK_INPUT, {
    env: envFor('timeout'),
    timeoutMs: 5000,
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 100)
  await assert.rejects(promise, { name: 'AbortError' })
})

test('回调抛错会终止解析并原样抛给调用方', async () => {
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

test('stderr 逐行回调（--stats 等诊断不污染 stdout）', async () => {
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

test('截断：done.truncated/totalEntities 与 warning 原样暴露，--stats 可读', async () => {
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
