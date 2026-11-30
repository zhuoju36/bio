/**
 * 真机 wasm 后端冒烟（P288）：有 AutoRemesher wasm 才跑，没有就**明确 skip**。
 *
 * 产物**不入库**（构建脚本 `packages/bio-mesh/probe/build-wasm.sh`，默认输出
 * `/tmp/p260-quad-wasm/autoremesher.{js,wasm}`）。查找顺序：
 *  1. `BIO_QUADREMESH_WASM`：可以是目录，也可以是 `autoremesher.js` 文件路径；
 *  2. `/tmp/p260-quad-wasm`；
 *  3. 都没有 → skip（不伪造后端、不生成假结果）。
 *
 * 这里只跑单位立方体（目标边长 1 m）验证“wasm 真能产出四边网格 + 质量报告”；
 * 建筑构件的质量/性能数据见 `docs/p288-quadremesh-product.md` 与 p288 验收。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  AUTOREMESHER_WASM_BACKEND,
  createAutoRemesherQuadBackend,
  isMeshKernelError,
} from './index.ts'
import type { AutoRemesherWasmModule } from './index.ts'
import { weldedCube } from './test-support.ts'

/** 解析 wasm 产物目录；环境变量可指向目录或 js 文件。 */
export function resolveQuadRemeshWasmDir(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const fromEnv = env['BIO_QUADREMESH_WASM']
  const candidates: string[] = []
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    const value = resolve(fromEnv.trim())
    candidates.push(value.endsWith('.js') ? dirname(value) : value)
  }
  candidates.push('/tmp/p260-quad-wasm')
  for (const dir of candidates) {
    if (existsSync(join(dir, 'autoremesher.js')) && existsSync(join(dir, 'autoremesher.wasm'))) {
      return dir
    }
  }
  return null
}

const wasmDir = resolveQuadRemeshWasmDir()
const skipReason =
  wasmDir === null
    ? '未找到 AutoRemesher wasm（BIO_QUADREMESH_WASM 或 /tmp/p260-quad-wasm）；' +
      '先 source ~/dev/emsdk/emsdk_env.sh && packages/bio-mesh/probe/build-wasm.sh'
    : false

function loadModule(dir: string): Promise<AutoRemesherWasmModule> {
  const require = createRequire(import.meta.url)
  const factory: unknown = require(join(dir, 'autoremesher.js'))
  if (typeof factory !== 'function') {
    throw new Error(`${join(dir, 'autoremesher.js')} 没有导出 Emscripten 工厂函数`)
  }
  return (factory as () => Promise<AutoRemesherWasmModule>)()
}

test('真机 wasm：单位立方体按 0.1 m 边长重网格，产出四边网格与质量报告', { skip: skipReason }, async () => {
  const dir = wasmDir as string
  const module = await loadModule(dir)
  const backend = createAutoRemesherQuadBackend({ module })
  const result = await backend.remesh(weldedCube(), { targetEdgeLength: 0.1 })
  assert.equal(result.backend, AUTOREMESHER_WASM_BACKEND)
  assert.ok(result.stats.faceCount >= 6)
  assert.ok(result.stats.quadCount >= 6)
  assert.ok(result.quality.quadRatio >= 0.9)
  assert.ok(result.quality.targetEdgeLength === 0.1)
  assert.ok(result.quality.elapsedMs > 0)
  assert.equal(result.stats.nonManifoldEdges, 0)
  // 体积在 2% 内（P260 实测单位立方体 −0.85%；本机 0.1 m ≈ −0.69%）。
  assert.ok(result.quality.volumeError < 0.02)
  // wasm 产物大小只做“存在且非空”检查；sha256 锁定见报告。
  const bytes = readFileSync(join(dir, 'autoremesher.wasm'))
  assert.ok(bytes.byteLength > 100_000)
})

test('真机 wasm：超大目标被闸门拒绝且不 crash', { skip: skipReason }, async () => {
  const dir = wasmDir as string
  const module = await loadModule(dir)
  const backend = createAutoRemesherQuadBackend({
    module,
    limits: { maxTargetQuads: 4 },
  })
  await assert.rejects(
    () => backend.remesh(weldedCube(), { targetEdgeLength: 0.05 }),
    (error: unknown) => isMeshKernelError(error) && /预算/.test(error.message),
  )
})
