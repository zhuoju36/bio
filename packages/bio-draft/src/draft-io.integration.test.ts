import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftService } from './document.ts'
import { createDraftNodeBackend } from './node-backend.ts'

/**
 * `draft-io` 的 WASM 产物路径。
 *
 * 它是 Rust 仓库的**构建产物**（不入库），因此探测多个位置；
 * 找不到就**跳过**集成测试——契约测试用内存后端已覆盖，
 * 这里验证的是与真实 DXF 解析器的联调。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = MODULE_PATH === undefined
  ? '未找到 draft-io 的 WASM 产物（先在 draft-rs 执行 cargo build --target wasm32-unknown-unknown --release 与 wasm-bindgen）'
  : false

const FIXTURE = resolve(HERE, '../test-fixtures/minimal.dxf')

test('集成：读真实 DXF，图元与图层可解析', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const service = createDraftService(backend)
  const document = await service.open(readFileSync(FIXTURE))

  assert.equal(document.format, 'dxf')
  assert.equal(document.skipped, 0, '夹具里只有受支持的类型，不应有跳过项')

  const lines = document.entities({ kinds: ['line'] })
  assert.equal(lines.length, 3, '夹具里有三条线')
  assert.ok(lines.every((line) => line.layer === '梁'))

  const circles = document.entities({ kinds: ['circle'] })
  assert.equal(circles.length, 1)
  assert.equal(circles[0]!.layer, '柱')

  const texts = document.entities({ kinds: ['text'] })
  assert.equal(texts.length, 1)
  assert.equal(texts[0]!.text, 'B1 300x600')
})

test('集成：图层表来自 DXF 的 LAYER 表', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const document = await createDraftService(backend).open(readFileSync(FIXTURE))

  // DXF 必然包含默认图层 "0"，夹具在此基础上定义了三个图层
  const layers = [...document.layers]
  assert.ok(layers.includes('0'), `应含默认图层: ${layers.join(',')}`)
  assert.ok(layers.includes('梁'))
  assert.ok(layers.includes('柱'))
  assert.ok(layers.includes('标注'))
})

test('集成：包围盒覆盖全部图元', { skip: SKIP }, async () => {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const document = await createDraftService(backend).open(readFileSync(FIXTURE))

  assert.ok(document.bbox)
  // 夹具：线覆盖 (0,0)-(6,4)；圆的圆心在 (6,0)
  assert.ok(document.bbox!.minX <= 0, `minX=${document.bbox!.minX}`)
  assert.ok(document.bbox!.maxX >= 6, `maxX=${document.bbox!.maxX}`)
  assert.ok(document.bbox!.maxY >= 4, `maxY=${document.bbox!.maxY}`)
})
