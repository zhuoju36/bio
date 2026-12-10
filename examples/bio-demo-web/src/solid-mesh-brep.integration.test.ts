/**
 * 真机集成：native MeshToNURBS → BRep 字节 → wasm `restoreGeoBrep` → P259 快照。
 *
 * 这条链路回答的是 P262 的"能不能导出成合法 polysurface"：sidecar（OCCT 7.9.1）
 * 写出的 BREP 文本必须能被 demo 的 wasm 内核（opencascade.js 1.1.1）读回，并
 * 走 P259 的 `captureGeoBrep` 得到拓扑/面积/显示网格。**没有 sidecar binary
 * 时明确 skipped**（不假装通过）：
 *
 * ```bash
 * BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
 *   node --test examples/bio-demo-web/src/solid-mesh-brep.integration.test.ts
 * ```
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'

import { NativeOcctSidecar } from '@building-in-one/bio-occt-native'

import { brepRestoreInput } from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const BIN_ENV = 'BIO_OCCT_NATIVE_BIN'
const binPath = process.env[BIN_ENV]
const hasBinary = typeof binPath === 'string' && binPath.trim() !== '' && existsSync(binPath)
const SKIP_REASON =
  `未设置 ${BIN_ENV} 或路径不存在（${binPath ?? '未设置'}）；native→wasm 交叉验证 skipped。` +
  '设置 sidecar 路径后重跑：BIO_OCCT_NATIVE_BIN=… node --test ' +
  'examples/bio-demo-web/src/solid-mesh-brep.integration.test.ts'

const CUBE = {
  positions: [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ],
  indices: [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3,
    3, 7, 4, 3, 4, 0,
  ],
}

const PLANE = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
}

describe('native MeshToNURBS → wasm polysurface（真机，P262）', () => {
  let native: NativeOcctSidecar
  let wasm: SolidKernelClient
  let sessionId: string

  before(async () => {
    if (!hasBinary) return
    native = new NativeOcctSidecar({
      binPath: binPath ?? '',
      timeoutMs: 60_000,
      startupTimeoutMs: 15_000,
    })
    await native.start()
    sessionId = await native.createSession()
    wasm = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })
  })

  after(async () => {
    if (!hasBinary) return
    await wasm.close()
    await native.close()
  })

  test('12 三角立方体：native 6 面实体 → wasm restore 面积 6 / 体积 1 / valid', {
    skip: hasBinary ? false : SKIP_REASON,
  }, async () => {
    const captured = await native.meshToBrep(sessionId, CUBE)
    assert.equal(captured.faceCount, 6)
    assert.equal(captured.solid, true)
    assert.equal(captured.valid, true)

    const restored = await wasm.restoreGeoBrep(brepRestoreInput(captured.codec, captured.bytes))
    assert.equal(restored.kind, 'polysurface')
    assert.equal(restored.faceCount, 6)
    assert.equal(restored.valid, true)
    assert.ok(Math.abs(restored.area - 6) < 1e-9, `restore.area=${restored.area}`)
    assert.ok(
      Math.abs((restored.volume ?? 0) - 1) < 1e-9,
      `restore.volume=${String(restored.volume)}（负体积说明朝向没规范化）`,
    )

    // P259 的完整快照：拓扑面面积、边折线、显示网格都从 wasm 侧重建。
    const snapshot = await wasm.captureGeoBrep(restored.brepId)
    assert.equal(snapshot.faceCount, 6)
    assert.equal(snapshot.valid, true)
    assert.equal(snapshot.topology.solid, true)
    assert.equal(snapshot.topology.faceAreas.length, 6)
    assert.ok(snapshot.topology.faceAreas.every((area) => Math.abs(area - 1) < 1e-9))
    assert.ok(snapshot.edgeCount >= 12)
    assert.ok(snapshot.data.length > 0)
    assert.ok(snapshot.mesh.indices.length > 0)
    await wasm.disposeGeoBrep(restored.brepId)
  })

  test('开口平面：native shell → wasm 快照 solid=false、面积 1', {
    skip: hasBinary ? false : SKIP_REASON,
  }, async () => {
    const captured = await native.meshToBrep(sessionId, PLANE)
    assert.equal(captured.solid, false)
    assert.equal(captured.closed, false)

    const restored = await wasm.restoreGeoBrep(brepRestoreInput(captured.codec, captured.bytes))
    assert.equal(restored.faceCount, 1)
    assert.equal(restored.valid, true)
    assert.ok(Math.abs(restored.area - 1) < 1e-9)
    const snapshot = await wasm.captureGeoBrep(restored.brepId)
    assert.equal(snapshot.topology.solid, false, '开口壳不能被读成实体')
    assert.equal(snapshot.faceCount, 1)
    await wasm.disposeGeoBrep(restored.brepId)
  })

  test('损坏字节仍由 wasm 明确拒绝（不是"读回一个空形状"）', {
    skip: hasBinary ? false : SKIP_REASON,
  }, async () => {
    await assert.rejects(
      () => wasm.restoreGeoBrep(brepRestoreInput('occt-brep@1', new TextEncoder().encode('not a brep'))),
      (error: unknown) => {
        const code = (error as { code?: string }).code
        assert.equal(code, 'solid-import-failed')
        return true
      },
    )
  })
})
