/**
 * `NativeOcctSidecar` 客户端测试（K2）。
 *
 * 用 `test/fake-sidecar.mjs` 这个**不依赖 OCCT** 的协议替身验证传输层：
 * 启动/握手/调用/超时/崩溃重启/协议错误/关闭。真机 OCCT 数值由
 * `native.integration.test.ts` 在 `BIO_OCCT_NATIVE_BIN` 存在时覆盖。
 *
 * 为什么替身也值得测：这些是**进程边界**语义，真机测试失败时无法区分是
 * "OCCT 算错"还是"客户端把管道读坏了"；两条测试线各自定位一类问题。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isNativeOcctSidecarError } from './errors.ts'
import { NativeOcctSidecar, probeNativeSidecar } from './client.ts'
import type {
  NativeMatchSurfaceSpec,
  NativeNetworkSurfaceSpec,
  NativeOcctSidecarOptions,
} from './client.ts'

const FAKE_SIDECAR = fileURLToPath(new URL('../test/fake-sidecar.mjs', import.meta.url))

function createClient(
  mode = 'normal',
  options: Omit<Partial<NativeOcctSidecarOptions>, 'binPath' | 'args'> = {},
): NativeOcctSidecar {
  return new NativeOcctSidecar({
    binPath: process.execPath,
    args: [FAKE_SIDECAR, mode],
    timeoutMs: 2_000,
    startupTimeoutMs: 2_000,
    closeGraceMs: 500,
    ...options,
  })
}

function codeOf(error: unknown): string | undefined {
  return isNativeOcctSidecarError(error) ? error.code : undefined
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

describe('启动/握手/关闭', () => {
  test('start 返回 handshake；pid/能力/上限可读；close 后未启动', async () => {
    const client = createClient()
    try {
      const handshake = await client.start()
      assert.equal(handshake.protocolVersion, 1)
      assert.equal(handshake.occtVersion, '7.9.1-test')
      assert.equal(handshake.capabilities.tessellateBox, true)
      assert.equal(handshake.capabilities.solidKernel, false)
      assert.equal(handshake.limits.maxTriangles, 1000)
      assert.ok((client.pid ?? 0) > 0)
      assert.equal(client.started, true)
      assert.equal(client.generation, 1)

      // start 幂等：不重复 spawn。
      await client.start()
      assert.equal(client.generation, 1)
    } finally {
      await client.close()
    }
    assert.equal(client.started, false)
    assert.equal(client.pid, undefined)
    // close 幂等。
    await client.close()
  })

  test('probe 成功返回版本/能力；探测结束后进程已退出（无泄漏）', async () => {
    const result = await probeNativeSidecar(process.execPath, {
      args: [FAKE_SIDECAR, 'normal'],
      startupTimeoutMs: 2_000,
      closeGraceMs: 500,
    })
    assert.equal(result.ok, true)
    assert.equal(result.occtVersion, '7.9.1-test')
    assert.equal(result.protocolVersion, 1)
    assert.equal(result.capabilities?.readSurfaceControlNet, true)
  })

  test('probe 路径不存在：ok=false + 可读原因（不抛）', async () => {
    const result = await probeNativeSidecar('/nonexistent/bio-occt-sidecar')
    assert.equal(result.ok, false)
    assert.match(result.reason ?? '', /不存在|找不到/)
  })

  test('启动即退出：start 以 sidecar-start-failed 拒绝并带 stderr/原因', async () => {
    const client = createClient('exit-immediately')
    await assert.rejects(client.start(), (error: unknown) => {
      assert.equal(codeOf(error), 'sidecar-start-failed')
      assert.match(String((error as Error).message), /启动|握手/)
      return true
    })
    await client.close()
  })

  test('协议版本不一致：start 拒绝且消息含双方版本', async () => {
    const client = createClient('version-mismatch')
    await assert.rejects(client.start(), (error: unknown) => {
      assert.equal(codeOf(error), 'sidecar-start-failed')
      assert.match(String((error as Error).message), /版本/)
      return true
    })
    await client.close()
  })
})

describe('session 与最小几何调用', () => {
  test('createSession → tessellateBox/Sphere → status → dispose', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      assert.equal(sessionId, 'session-1')

      const box = await client.tessellateBox(sessionId, { size: [1, 2, 3] })
      assert.equal(box.shapeId, 'shape-1')
      assert.equal(box.triangleCount, 2)
      assert.equal(box.mesh.indices.length, 6)
      assert.equal(box.mesh.faceOfTriangle.length, 2)
      assert.equal(box.area, 1.5)
      assert.equal(box.volume, 0.16666666666666666)

      const sphere = await client.tessellateSphere(sessionId, { radius: 2, center: [1, 1, 1] })
      assert.equal(sphere.faceCount, 1)

      const status = await client.status()
      assert.equal(status.sessions, 1)
      assert.equal(status.shapes, 2)
      assert.equal(status.occtVersion, '7.9.1-test')

      const scoped = await client.status(sessionId)
      assert.equal(scoped.sessions, 1)

      assert.equal(await client.disposeSession(sessionId), true)
      assert.equal(await client.disposeSession(sessionId), false)
    } finally {
      await client.close()
    }
  })

  test('控制网：create → read → setPole → rebuildFace', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const created = await client.createBsplineSurface(sessionId, {
        poles: [
          [
            [0, 0, 0],
            [0, 1, 0],
          ],
          [
            [1, 0, 0],
            [1, 1, 1],
          ],
        ],
      })
      assert.equal(created.surfaceId, 'surface-1')
      assert.deepEqual(created.controlNet.poles[1]?.[1], [1, 1, 1])

      const net = await client.readSurfaceControlNet(sessionId, created.surfaceId)
      assert.equal(net.degreeU, 1)
      assert.equal(net.rational, false)

      const changed = await client.setSurfacePole(sessionId, created.surfaceId, 1, 1, [1, 1, 2])
      assert.deepEqual(changed.poles[1]?.[1], [1, 1, 2])

      const face = await client.rebuildFace(sessionId, created.surfaceId)
      assert.equal(face.faceId, 'face-1')
      assert.equal(face.faceCount, 1)
      assert.equal(face.triangleCount, 2)
    } finally {
      await client.close()
    }
  })

  test('P322 disposeSurface / disposeShape：单句柄回收、幂等、旧句柄失效', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const created = await client.createBsplineSurface(sessionId, {
        poles: [
          [
            [0, 0, 0],
            [0, 1, 0],
          ],
          [
            [1, 0, 0],
            [1, 1, 1],
          ],
        ],
      })
      assert.equal(await client.disposeSurface(sessionId, created.surfaceId), true)
      assert.equal(await client.disposeSurface(sessionId, created.surfaceId), false)
      await assert.rejects(
        client.readSurfaceControlNet(sessionId, created.surfaceId),
        (error: unknown) => codeOf(error) === 'sidecar-shape-not-found',
      )

      const surface = await client.createBsplineSurface(sessionId, {
        poles: [
          [
            [0, 0, 0],
            [0, 1, 0],
          ],
          [
            [1, 0, 0],
            [1, 1, 1],
          ],
        ],
      })
      const face = await client.rebuildFace(sessionId, surface.surfaceId)
      assert.equal(await client.disposeShape(sessionId, face.shapeId), true)
      assert.equal(await client.disposeShape(sessionId, face.shapeId), false)
    } finally {
      await client.close()
    }
  })

  test('客户端参数校验：错误 promise 拒绝（不把 NaN/空 id 写进管道）', async () => {
    const client = createClient()
    try {
      await assert.rejects(
        client.tessellateBox('s', { size: [0, 1, 1] }),
        (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
      )
      await assert.rejects(
        client.tessellateSphere('s', { radius: Number.NaN }),
        (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
      )
      await assert.rejects(
        client.createBsplineSurface('s', { poles: [[[0, 0, 0]]] }),
        (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
      )
      await assert.rejects(
        client.disposeSession(''),
        (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
      )
    } finally {
      await client.close()
    }
  })

  test('session 不存在：sidecar 的 sidecar-session-not-found 原样上抛', async () => {
    const client = createClient()
    try {
      await assert.rejects(
        client.tessellateBox('session-404', { size: [1, 1, 1] }),
        (error: unknown) => codeOf(error) === 'sidecar-session-not-found',
      )
    } finally {
      await client.close()
    }
  })
})

describe('超时 / 崩溃 / 协议错误', () => {
  test('调用超时：进程被终止，下一次调用自动重启（generation +1）', async () => {
    const client = createClient('hang', { timeoutMs: 120 })
    try {
      const sessionId = await client.createSession()
      await assert.rejects(
        client.tessellateBox(sessionId, { size: [1, 1, 1] }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'sidecar-timeout')
          assert.match(String((error as Error).message), /120/)
          return true
        },
      )
      assert.equal(client.started, false)
      const status = await client.status()
      assert.equal(status.sessions, 0, '重启后旧 session 必须失效')
      assert.equal(client.generation, 2)
    } finally {
      await client.close()
    }
  })

  test('调用中进程被杀：在途请求以 sidecar-crashed 拒绝，下一次调用自动重启', async () => {
    const client = createClient('hang')
    try {
      const sessionId = await client.createSession()
      const pid = client.pid
      assert.ok(pid !== undefined)
      const inFlight = client.tessellateBox(sessionId, { size: [1, 1, 1] })
      await delay(50)
      process.kill(pid, 'SIGKILL')
      await assert.rejects(inFlight, (error: unknown) => codeOf(error) === 'sidecar-crashed')

      const status = await client.status()
      assert.equal(status.sessions, 0)
      assert.equal(client.generation, 2)
      assert.notEqual(client.pid, pid)
    } finally {
      await client.close()
    }
  })

  test('sidecar 输出非 JSON：以 sidecar-protocol-invalid 拒绝并终止进程', async () => {
    const client = createClient('bad-line')
    try {
      await assert.rejects(
        client.status(),
        (error: unknown) => codeOf(error) === 'sidecar-protocol-invalid',
      )
      assert.equal(client.started, false)
    } finally {
      await client.close()
    }
  })

  test('restart：显式重启后 pid 变化、session 清空', async () => {
    const client = createClient()
    try {
      await client.start()
      const oldPid = client.pid
      await client.createSession()
      const handshake = await client.restart()
      assert.equal(handshake.protocolVersion, 1)
      assert.notEqual(client.pid, oldPid)
      const status = await client.status()
      assert.equal(status.sessions, 0)
    } finally {
      await client.close()
    }
  })
})


describe('P322 生命周期竞态（close / restart 与握手）', () => {
  async function pidGone(pid: number, timeoutMs = 2_000): Promise<boolean> {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        process.kill(pid, 0)
      } catch {
        return true
      }
      await delay(20)
    }
    return false
  }

  test('握手中 close：进程被回收（无孤儿），start 以可读错误结束', async () => {
    const client = createClient('slow-start')
    const starting = client.start()
    await delay(80)
    const pid = client.pid
    assert.ok(pid !== undefined, '慢启动模式下握手期间应已有子进程')
    const closing = client.close()
    await assert.rejects(
      starting,
      (error: unknown) => codeOf(error) === 'sidecar-start-failed',
    )
    await closing
    assert.equal(client.state, 'closed')
    assert.equal(client.started, false)
    assert.equal(client.pid, undefined)
    assert.equal(await pidGone(pid), true, `sidecar pid ${pid} 应在 close 后退出`)
  })

  test('握手中 restart：取消启动、旧进程退出、新进程可用', async () => {
    const client = createClient('slow-start')
    try {
      const starting = client.start()
      await delay(80)
      const oldPid = client.pid
      assert.ok(oldPid !== undefined)
      const restarted = client.restart()
      await assert.rejects(
        starting,
        (error: unknown) => codeOf(error) === 'sidecar-start-failed',
      )
      const handshake = await restarted
      assert.equal(handshake.protocolVersion, 1)
      assert.notEqual(client.pid, oldPid)
      assert.equal(client.state, 'running')
      assert.equal(await pidGone(oldPid), true, `旧 sidecar pid ${oldPid} 应在 restart 后退出`)
      const status = await client.status()
      assert.equal(status.sessions, 0)
    } finally {
      await client.close()
    }
  })

  test('restart 与 close 并发：串行化后终态为 closed，不遗留进程', async () => {
    const client = createClient()
    await client.start()
    const pid = client.pid
    assert.ok(pid !== undefined)
    const restarting = client.restart()
    const closing = client.close()
    await assert.rejects(
      restarting,
      (error: unknown) => codeOf(error) === 'sidecar-start-failed',
    )
    await closing
    assert.equal(client.state, 'closed')
    assert.equal(client.started, false)
    assert.equal(client.pid, undefined)
    assert.equal(await pidGone(pid), true)
  })
})

describe('MeshToNURBS（P262）', () => {
  const triangle = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: Uint32Array.from([0, 1, 2]),
  }

  test('TypedArray 输入摊平成 JSON 数组；结果字节/拓扑解码', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const result = await client.meshToBrep(sessionId, {
        ...triangle,
        mergeCoplanar: true,
        tolerance: 1e-6,
      })
      assert.equal(result.shapeId, 'shape-1')
      assert.ok(result.bytes instanceof Uint8Array)
      assert.equal(result.bytes.length, result.byteLength)
      assert.equal(result.faceCount, 2)
      assert.equal(result.topology.faceAreas.length, 2)
      assert.equal(result.topology.edges.length, result.edgeCount)
      assert.equal(result.valid, true)
      assert.equal(result.solid, false)
    } finally {
      await client.close()
    }
  })

  test('旧 sidecar 未声明能力：调用前报 sidecar-capability-missing', async () => {
    const client = createClient('old-capabilities')
    try {
      const sessionId = await client.createSession()
      await assert.rejects(client.meshToBrep(sessionId, triangle), (error: unknown) => {
        assert.equal(codeOf(error), 'sidecar-capability-missing')
        assert.match(String((error as Error).message), /meshToBrep/)
        return true
      })
    } finally {
      await client.close()
    }
  })

  test('非法输入在发请求前拒绝：非有限坐标 / 越界下标 / 超上限', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      for (const spec of [
        { positions: [0, 0, Number.NaN, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
        { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] },
        { positions: [0, 0, 0], indices: [] },
      ]) {
        await assert.rejects(
          client.meshToBrep(sessionId, spec),
          (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
        )
      }
      // 上限在客户端先判：10,000 三角以上不再发请求。
      const many = Array.from({ length: 10_001 * 3 }, (_, index) => index % 3)
      await assert.rejects(
        client.meshToBrep(sessionId, {
          positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
          indices: many,
        }),
        (error: unknown) => codeOf(error) === 'sidecar-limit-exceeded',
      )
    } finally {
      await client.close()
    }
  })
})

describe('边圆角 filletBrepEdges（P269）', () => {
  const brep = Uint8Array.from(Buffer.from('CASCADE Topology V1\nfake\n', 'utf8'))

  test('selectAll / edgeIndices 两种选择器都能调用并解码结果', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const all = await client.filletBrepEdges(sessionId, { bytes: brep, radius: 0.1, selectAll: true })
      assert.equal(all.faceCount, 2)
      assert.equal(all.selectedEdgeCount, 2)
      assert.equal(all.radius, 0.1)
      assert.equal(all.topology.faceTriangleCounts.length, all.faceCount)
      assert.equal(all.topology.edges.length, all.edgeCount)
      assert.ok(all.bytes instanceof Uint8Array)

      const some = await client.filletBrepEdges(sessionId, {
        bytes: brep,
        radius: 0.05,
        edgeIndices: [0, 2],
      })
      assert.equal(some.valid, true)
    } finally {
      await client.close()
    }
  })

  test('旧 sidecar 未声明能力：调用前报 sidecar-capability-missing（含能力名）', async () => {
    const client = createClient('old-capabilities')
    try {
      const sessionId = await client.createSession()
      await assert.rejects(
        client.filletBrepEdges(sessionId, { bytes: brep, radius: 0.1, selectAll: true }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'sidecar-capability-missing')
          assert.match(String((error as Error).message), /filletBrepEdges/)
          return true
        },
      )
    } finally {
      await client.close()
    }
  })

  test('非法输入在发请求前拒绝：空字节 / 半径 / 选择器二选一 / 重复边号', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      for (const spec of [
        { bytes: new Uint8Array(), radius: 0.1, selectAll: true },
        { bytes: brep, radius: 0, selectAll: true },
        { bytes: brep, radius: Number.NaN, selectAll: true },
        { bytes: brep, radius: 0.1 },
        { bytes: brep, radius: 0.1, selectAll: true, edgeIndices: [0] },
        { bytes: brep, radius: 0.1, edgeIndices: [0, 0] },
        { bytes: brep, radius: 0.1, edgeIndices: [-1] },
      ]) {
        await assert.rejects(
          client.filletBrepEdges(sessionId, spec),
          (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
          JSON.stringify(spec),
        )
      }
    } finally {
      await client.close()
    }
  })
})

describe('面级反修剪 untrimBrepFace（P307）', () => {
  const brep = Uint8Array.from(Buffer.from('CASCADE Topology V1\nfake\n', 'utf8'))

  test('faceId + 可选容差 → 解码自然域/目标面面积/开闭状态', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const result = await client.untrimBrepFace(sessionId, {
        bytes: brep,
        faceId: 0,
        tolerance: 1e-4,
      })
      assert.equal(result.faceId, 0)
      assert.equal(result.previousFaceArea, 0.5)
      assert.equal(result.newFaceArea, 1)
      assert.deepEqual(result.naturalBounds.u, [0, 1])
      assert.equal(result.surfaceType, 'bspline')
      assert.equal(result.closed, false)
      assert.equal(result.freeEdgeCount, 4)
      assert.equal(result.sewApplied, true)
      assert.ok(result.bytes instanceof Uint8Array)
      assert.equal(result.topology.faceTriangleCounts.length, result.faceCount)
      assert.equal(result.topology.faceTriangleCounts.reduce((sum, n) => sum + n, 0), 2)
    } finally {
      await client.close()
    }
  })

  test('旧 sidecar 未声明能力：调用前报 sidecar-capability-missing（含能力名）', async () => {
    const client = createClient('old-capabilities')
    try {
      const sessionId = await client.createSession()
      await assert.rejects(
        client.untrimBrepFace(sessionId, { bytes: brep, faceId: 0 }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'sidecar-capability-missing')
          assert.match(String((error as Error).message), /untrimBrepFace/)
          return true
        },
      )
    } finally {
      await client.close()
    }
  })

  test('非法输入在发请求前拒绝：空字节 / 负/非整数面号 / 坏容差', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      for (const spec of [
        { bytes: new Uint8Array(), faceId: 0 },
        { bytes: brep, faceId: -1 },
        { bytes: brep, faceId: 1.5 },
        { bytes: brep, faceId: Number.NaN },
        { bytes: brep, faceId: 0, tolerance: 0 },
        { bytes: brep, faceId: 0, tolerance: 2 },
      ]) {
        await assert.rejects(
          client.untrimBrepFace(sessionId, spec),
          (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
          JSON.stringify(spec),
        )
      }
    } finally {
      await client.close()
    }
  })
})

describe('曲线网建面 networkSurface（P274）', () => {
  const square: [number, number, number][][] = [
    [[0, 0, 0], [1, 0, 0]],
    [[0, 1, 0], [1, 1, 0]],
    [[0, 0, 0], [0, 1, 0]],
    [[1, 0, 0], [1, 1, 0]],
  ]
  const triangle: [number, number, number][][] = [
    [[0, 0, 0], [1, 0, 0]],
    [[1, 0, 0], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 0]],
  ]
  const loft: [number, number, number][][] = [
    [[0, 0, 0], [2, 0, 0]],
    [[0, 1, 0], [2, 1, 0]],
  ]

  test('2×2 曲线网：mode/U/V/面积/valid/网格解码', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const result = await client.networkSurface(sessionId, { curves: square, uCount: 2 })
      assert.equal(result.mode, 'network-2x2')
      assert.equal(result.curveCount, 4)
      assert.equal(result.uCurveCount, 2)
      assert.equal(result.vCurveCount, 2)
      assert.equal(result.closed, true)
      assert.equal(result.surfaceType, 'bspline')
      assert.equal(result.faceCount, 1)
      assert.equal(result.valid, true)
      assert.equal(result.area, 1)
      assert.equal(result.solid, false)
      assert.equal(result.mesh.indices.length / 3, 2)
      assert.ok(result.bytes instanceof Uint8Array)
      assert.equal(result.topology.edges.length, result.edgeCount)
    } finally {
      await client.close()
    }
  })

  test('3 条 / 2 条：boundary-3 与 loft-2 分组如实返回', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const three = await client.networkSurface(sessionId, { curves: triangle })
      assert.equal(three.mode, 'boundary-3')
      assert.equal(three.curveCount, 3)
      assert.equal(three.closed, true)
      const two = await client.networkSurface(sessionId, { curves: loft })
      assert.equal(two.mode, 'loft-2')
      assert.equal(two.uCurveCount, 2)
      assert.equal(two.vCurveCount, 0)
      assert.equal(two.closed, false)
    } finally {
      await client.close()
    }
  })

  test('旧 sidecar 未声明 networkSurface：调用前报 sidecar-capability-missing', async () => {
    const client = createClient('old-capabilities')
    try {
      const sessionId = await client.createSession()
      await assert.rejects(
        client.networkSurface(sessionId, { curves: square, uCount: 2 }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'sidecar-capability-missing')
          assert.match(String((error as Error).message), /networkSurface/)
          return true
        },
      )
    } finally {
      await client.close()
    }
  })

  test('非法输入在发请求前拒绝：数量/点数/坐标/uCount/容差/上限', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const tooManyPoints: unknown = [
        Array.from({ length: 5001 }, (_, index) => [index, 0, 0]),
        [[0, 1, 0], [1, 1, 0]],
      ]
      const invalidSpecs: unknown[] = [
        { curves: [] },
        { curves: [square[0]] },
        { curves: square.concat([[[0, 0, 0], [1, 1, 0]]]) },
        { curves: [[[0, 0, 0]], square[1]] },
        { curves: [[[0, 0, 0], [1, 0, Number.NaN]], square[1]] },
        { curves: square, uCount: 0 },
        { curves: square, uCount: 4 },
        { curves: square, uCount: 1.5 },
        { curves: square, tolerance: 0 },
        { curves: square, tolerance: 1.5 },
        { curves: tooManyPoints },
      ]
      for (const spec of invalidSpecs) {
        await assert.rejects(
          client.networkSurface(sessionId, spec as NativeNetworkSurfaceSpec),
          (error: unknown) => {
            const code = codeOf(error)
            assert.ok(
              code === 'sidecar-invalid-parameter' || code === 'sidecar-limit-exceeded',
              `${String(code)} for ${JSON.stringify(spec).slice(0, 80)}`,
            )
            return true
          },
        )
      }
    } finally {
      await client.close()
    }
  })
})

describe('曲面匹配 matchSurface（P306）', () => {
  const net: NativeMatchSurfaceSpec['source'] = {
    poles: [
      [[0, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [1, 1, 0]],
      [[2, 0, 0], [2, 1, 0]],
    ],
    degreeU: 2,
    degreeV: 1,
  }
  const spec: NativeMatchSurfaceSpec = {
    source: net,
    target: net,
    sourceSide: 'v0',
    targetSide: 'v1',
    continuity: 'G1',
    samples: 17,
  }

  test('极点/方向/偏差/边界采样如实解码', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const result = await client.matchSurface(sessionId, spec)
      assert.equal(result.sourceSide, 'v0')
      assert.equal(result.targetSide, 'v1')
      assert.equal(result.continuity, 'G1')
      assert.equal(result.orientation, 'forward')
      assert.equal(result.changed, true)
      assert.equal(result.poles.length, 3)
      assert.equal(result.deviation.samples, 33)
      assert.equal(result.matchedEdge.length, 2)
      assert.equal(result.targetEdge.length, 2)
      assert.equal(result.valid, true)
      assert.ok(result.bytes instanceof Uint8Array)
    } finally {
      await client.close()
    }
  })

  test('旧 sidecar 未声明 matchSurface：调用前报 sidecar-capability-missing', async () => {
    const client = createClient('old-capabilities')
    try {
      const sessionId = await client.createSession()
      await assert.rejects(
        client.matchSurface(sessionId, spec),
        (error: unknown) => {
          assert.equal(codeOf(error), 'sidecar-capability-missing')
          assert.match(String((error as Error).message), /matchSurface/)
          return true
        },
      )
    } finally {
      await client.close()
    }
  })

  test('非法输入在发请求前拒绝：极点非矩形/次数/边/连续级别/采样数', async () => {
    const client = createClient()
    try {
      const sessionId = await client.createSession()
      const twoPoles = { poles: [[[0, 0, 0], [0, 1, 0]]], degreeU: 1, degreeV: 1 }
      const invalidSpecs: unknown[] = [
        { ...spec, source: twoPoles },
        { ...spec, source: { ...net, degreeU: 3 } },
        { ...spec, source: { ...net, poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0]]] } },
        { ...spec, target: { ...net, degreeV: 0 } },
        { ...spec, sourceSide: 'e0' },
        { ...spec, targetSide: 'u2' },
        { ...spec, continuity: 'C1' },
        { ...spec, samples: 4 },
        { ...spec, samples: 202 },
      ]
      for (const value of invalidSpecs) {
        await assert.rejects(
          client.matchSurface(sessionId, value as NativeMatchSurfaceSpec),
          (error: unknown) => codeOf(error) === 'sidecar-invalid-parameter',
          JSON.stringify(value).slice(0, 120),
        )
      }
    } finally {
      await client.close()
    }
  })
})
