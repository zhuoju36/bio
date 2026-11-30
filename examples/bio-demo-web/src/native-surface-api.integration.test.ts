/**
 * 原生控制网 HTTP 服务的**真机**集成测试（S5/P258）。
 *
 * 没有 sidecar binary（默认）时**明确 skipped**，不是"跳过即通过"：
 *   - `BIO_OCCT_NATIVE_BIN` 未设置 / 路径不存在 → 用例打印 skipped 原因。
 *
 * 有 binary 时（本项目实测）：
 *   ```bash
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
 *     node --test examples/bio-demo-web/src/native-surface-api.integration.test.ts
 *   ```
 *
 * 钉住的是 HTTP 服务的真实数字：2×2 双线性面 = 8 m² / 2 三角形、改极点后重建、
 * 面积变化、`close` 释放 session/进程。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, test } from 'node:test'

import { createNativeSurfaceService } from './native-surface-api.ts'

const BIN_ENV = 'BIO_OCCT_NATIVE_BIN'
const binPath = process.env[BIN_ENV]
const hasBinary = typeof binPath === 'string' && binPath.trim() !== '' && existsSync(binPath)

const SKIP_REASON =
  `未设置 ${BIN_ENV} 或路径不存在（${binPath ?? '未设置'}）；真机控制网用例 skipped。` +
  '设置 sidecar 路径后重跑：BIO_OCCT_NATIVE_BIN=… node --test ' +
  'examples/bio-demo-web/src/native-surface-api.integration.test.ts'

/** 4 m × 2 m 双线性面（2×2 极点、双 1 度）：精确等于四角围出的四边形。 */
const POLES = [
  [
    [0, 0, 0],
    [0, 2, 0],
  ],
  [
    [4, 0, 0],
    [4, 2, 0],
  ],
]

function makeService() {
  return createNativeSurfaceService({ env: { [BIN_ENV]: binPath } })
}

describe('原生控制网 HTTP 服务（真机 sidecar）', () => {
  test('可用性：握手成功 + 控制网能力声明', { skip: hasBinary ? false : SKIP_REASON }, async () => {
    const service = makeService()
    try {
      const status = await service.status()
      assert.equal(status.available, true, status.reason)
      assert.equal(status.binPath, binPath)
      assert.match(status.occtVersion ?? '', /^\d+\.\d+/)
    } finally {
      await service.close()
    }
  })

  test('create：2×2 极点 + 未修剪面 8 m² / 2 三角形', { skip: hasBinary ? false : SKIP_REASON }, async () => {
    const service = makeService()
    try {
      const response = await service.create({ poles: POLES, degreeU: 1, degreeV: 1 })
      assert.equal(response.status, 200, JSON.stringify(response.body))
      const body = response.body as {
        controlNet: { surfaceId: string; poles: number[][][] }
        face: { area: number; triangleCount: number; mesh: { positions: number[]; indices: number[] } }
      }
      assert.equal(body.controlNet.poles.length, 2)
      const secondRow = body.controlNet.poles[1]
      assert.ok(secondRow !== undefined, '控制网第 2 行必须存在')
      assert.deepEqual(secondRow[1], [4, 2, 0])
      // 双线性面精确面积 8；网格 = 2 个三角形。
      assert.ok(Math.abs(body.face.area - 8) < 1e-9, String(body.face.area))
      assert.equal(body.face.triangleCount, 2)
      assert.equal(body.face.mesh.positions.length, 12)
    } finally {
      await service.close()
    }
  })

  test('setPole：改极点后重建未修剪面（面积变化）', { skip: hasBinary ? false : SKIP_REASON }, async () => {
    const service = makeService()
    try {
      const created = await service.create({ poles: POLES, degreeU: 1, degreeV: 1 })
      const surfaceId = (created.body as { controlNet: { surfaceId: string } }).controlNet.surfaceId
      const moved = await service.pole({
        surfaceId,
        u: 1,
        v: 1,
        point: [4, 2, 2],
      })
      assert.equal(moved.status, 200, JSON.stringify(moved.body))
      const body = moved.body as {
        controlNet: { poles: number[][][] }
        face: { area: number; triangleCount: number }
      }
      const movedRow = body.controlNet.poles[1]
      assert.ok(movedRow !== undefined, '控制网第 2 行必须存在')
      assert.deepEqual(movedRow[1], [4, 2, 2])
      assert.ok(body.face.area > 8, `面积应变化（实际 ${body.face.area}）`)
      assert.ok(body.face.triangleCount > 2, `网格应更密（实际 ${body.face.triangleCount}）`)
    } finally {
      await service.close()
    }
  })

  test('close：释放内核；再次操作重新打开；untrim 可单独调用', { skip: hasBinary ? false : SKIP_REASON }, async () => {
    const service = makeService()
    try {
      const created = await service.create({ poles: POLES, degreeU: 1, degreeV: 1 })
      const surfaceId = (created.body as { controlNet: { surfaceId: string } }).controlNet.surfaceId
      const untrimmed = await service.untrim({ surfaceId, tessellation: { lod: 'fine' } })
      assert.equal(untrimmed.status, 200)
      const face = (untrimmed.body as { face: { area: number } }).face
      assert.ok(Math.abs(face.area - 8) < 1e-9, String(face.area))

      const closed = await service.close()
      assert.equal((closed.body as { closed: boolean }).closed, true)
      const idle = await service.close()
      assert.equal((idle.body as { closed: boolean }).closed, false)

      // 关闭后 read 会重新打开内核（懒创建），旧 surfaceId 已随 session 消失。
      const reopened = await service.read({ surfaceId: 'surface-1' })
      assert.equal(reopened.status, 404, JSON.stringify(reopened.body))
    } finally {
      await service.close()
    }
  })
})
