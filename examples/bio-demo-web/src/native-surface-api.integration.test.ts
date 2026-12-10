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
 * 面积变化、`close` 释放 session/进程；P262 追加 MeshToNURBS：12 三角立方体
 * → 6 面 / 12 边 / 8 顶点实体，面积 6 / 体积 1，BRep 字节是 CASCADE 文本。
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


describe('原生 MeshToNURBS HTTP 服务（真机 sidecar，P262）', () => {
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

  test('立方体 → 6 面实体；BRep base64 是 OCCT 文本', { skip: hasBinary ? false : SKIP_REASON }, async () => {
    const service = makeService()
    try {
      const response = await service.meshToBrep(CUBE)
      assert.equal(response.status, 200, JSON.stringify(response.body))
      const body = response.body as {
        meshToBrep: {
          brep: { codec: string; dataBase64: string }
          byteLength: number
          faceCount: number
          edgeCount: number
          vertexCount: number
          solid: boolean
          closed: boolean
          valid: boolean
          area: number
          volume?: number
          inputTriangleCount: number
          topology: { faceAreas: number[]; edges: { faceIndices: number[] }[] }
        }
      }
      const result = body.meshToBrep
      assert.equal(result.faceCount, 6)
      assert.equal(result.edgeCount, 12)
      assert.equal(result.vertexCount, 8)
      assert.equal(result.solid, true)
      assert.equal(result.closed, true)
      assert.equal(result.valid, true)
      assert.equal(result.inputTriangleCount, 12)
      assert.ok(Math.abs(result.area - 6) < 1e-9, String(result.area))
      assert.ok(Math.abs((result.volume ?? 0) - 1) < 1e-9)
      assert.equal(result.topology.faceAreas.length, 6)
      assert.ok(result.topology.edges.every((edge) => edge.faceIndices.length === 2))
      assert.equal(result.brep.codec, 'occt-brep@1')
      const text = Buffer.from(result.brep.dataBase64, 'base64')
      assert.match(text.toString('utf8'), /CASCADE Topology/)
      assert.equal(text.length, result.byteLength)
    } finally {
      await service.close()
    }
  })

  test('未合并共面：12 面；非法网格 400；无内核时不影响已打开会话', { skip: hasBinary ? false : SKIP_REASON }, async () => {
    const service = makeService()
    try {
      const split = await service.meshToBrep({ ...CUBE, mergeCoplanar: false })
      assert.equal(split.status, 200)
      const body = split.body as { meshToBrep: { faceCount: number; solid: boolean } }
      assert.equal(body.meshToBrep.faceCount, 12)
      assert.equal(body.meshToBrep.solid, true)

      const bad = await service.meshToBrep({ positions: CUBE.positions, indices: [0, 1, 99] })
      assert.equal(bad.status, 400)
      const error = bad.body['error'] as { code: string; field?: string }
      assert.equal(error.code, 'native-surface-invalid')
      assert.equal(error.field, 'indices[2]')

      // 坏请求不销毁内核：紧接着的合法请求仍可用。
      const again = await service.meshToBrep(CUBE)
      assert.equal(again.status, 200)
    } finally {
      await service.close()
    }
  })
})
