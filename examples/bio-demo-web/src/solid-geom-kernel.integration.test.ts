/**
 * 第四运行时 `geom` 的真机集成测试（P316）。
 *
 * ## 为什么在这里
 *
 * 这是 demo 服务端的装配层：`selectGeometryKernel`（`BIO_GEOMETRY_RUNTIME`）、
 * `GeomRustKernelFactory`（"kernel" 创建）与 `/api/solid/*` 的纯函数服务层
 * `handleSolidOperation` 只有在这一层才同时可见。契约映射的单元测试在
 * `packages/bio-geom-kernel`（协议替身），这里用**真实** `geom-sidecar --model`
 * 对拍解析体积——两条测试线互补，替身不声称几何正确。
 *
 * ## 没有二进制时显式 skip
 *
 * 走 `resolveGeomSidecarBin()`（`GEOM_SIDECAR_BIN` > 仓库/兄弟目录构建产物 >
 * 随包 bin > cwd > PATH）：找不到就整组 skip 并打印需要构建什么，**不假装
 * 通过**，也不把 `../geom-rs/target/debug/geom-sidecar` 硬编码进测试。
 *
 * ## 数值口径
 *
 * 体积/面积是 geom-rs 的 B-Rep 精确积分（SI：立方米/平方米）。断言用相对
 * 容差 1e-9；`t.diagnostic` 打印实测相对误差，便于和任务书的解析值对照。
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, describe, test } from 'node:test'

import { resolveGeomSidecarBin } from '@building-in-one/bio-geom/node'
import { GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'
import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type { SolidKernel, Vec3 } from '@building-in-one/bio-solid'

import { GEOMETRY_RUNTIME_ENV, selectGeometryKernel } from './solid-runtime.ts'
import { handleSolidOperation } from './solid-service-api.ts'

function codeOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.code : undefined
}

/** 断言并返回相对误差（诊断用）。 */
function near(actual: number, expected: number, tolerance = 1e-9): number {
  const scale = Math.max(1, Math.abs(expected))
  const relative = Math.abs(actual - expected) / scale
  assert.ok(
    relative <= tolerance,
    `${actual} ≠ ${expected}（相对误差 ${relative} > ${tolerance}）`,
  )
  return relative
}

describe('geom 运行时选择（不依赖二进制）', () => {
  test('BIO_GEOMETRY_RUNTIME=geom → backend geom + GeomRustKernelFactory', async () => {
    const selection = await selectGeometryKernel({
      env: { [GEOMETRY_RUNTIME_ENV]: 'geom' },
    })
    assert.equal(selection.runtime, 'geom')
    assert.equal(selection.backend, 'geom')
    assert.ok(selection.factory instanceof GeomRustKernelFactory)
    assert.match(selection.reason, /geom/)
  })

  test('auto 仍默认 wasm（不因 geom 后端可用而改变选择）', async () => {
    const selection = await selectGeometryKernel({
      env: {},
      probe: async () => ({ ok: false, reason: '测试：原生不可用' }),
    })
    assert.equal(selection.runtime, 'auto')
    assert.equal(selection.backend, 'wasm')
    assert.equal(selection.factory.constructor.name, 'SolidKernelClientFactory')
    assert.match(selection.reason, /auto/)
  })

  test('未知运行时值仍报 solid-invalid-parameter（geom 的加入不放松校验）', async () => {
    await assert.rejects(
      selectGeometryKernel({ env: { [GEOMETRY_RUNTIME_ENV]: 'geo' } }),
      (error: unknown) => codeOf(error) === 'solid-invalid-parameter',
    )
  })
})

/**
 * 探测发现的二进制**是否支持 `--model`**。
 *
 * 只做文件存在性检查不够：本机可能同时存在旧的 release 构建（P316 之前，
 * 不认识 `--model`）。发现顺序又优先 release，所以"发现到了"不等于"能用"。
 * 探测失败时整组 skip 并说明重建/改路径方式，不把旧构建当失败报告。
 */
function probeModelSupport(
  binPath: string,
): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  return new Promise((resolveProbe) => {
    let settled = false
    let output = ''
    let stderr = ''
    const child = spawn(binPath, ['--model'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const finish = (result: { readonly ok: boolean; readonly reason?: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeAllListeners()
      try {
        child.kill('SIGKILL')
      } catch {
        // 已退出。
      }
      resolveProbe(result)
    }
    const timer = setTimeout(() => {
      finish({ ok: false, reason: `--model 探测超时（${binPath}）` })
    }, 5_000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      output += chunk
      if (output.includes('\n')) finish({ ok: true })
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({ ok: false, reason: `无法启动（${error.message}）` })
    })
    child.on('close', (code) => {
      finish({
        ok: false,
        reason: `退出码 ${String(code)}${stderr.trim() === '' ? '' : `：${stderr.trim().slice(0, 200)}`}`,
      })
    })
    // 进程可能先退出：写 stdin 的 EPIPE 必须被吸收，否则测试进程会收到
    // uncaughtException（"resource generated asynchronous activity"）。
    child.stdin.on('error', () => undefined)
    try {
      child.stdin.write('{"op":"status"}\n')
    } catch {
      // close/error 会给出原因。
    }
  })
}

const resolution = resolveGeomSidecarBin()
const skip =
  resolution.binPath === undefined
    ? `找不到 geom-sidecar：${resolution.reason ?? '未发现构建产物'}` +
      '（构建：cd geom-rs && cargo build -p geom-sidecar，或设置 GEOM_SIDECAR_BIN）'
    : (await probeModelSupport(resolution.binPath)).ok
      ? undefined
      : `发现的 geom-sidecar 不支持 --model（旧构建）：${resolution.binPath}；` +
        '请重建 geom-sidecar，或用 GEOM_SIDECAR_BIN 指向 P316 之后的构建'

describe('GeomRustKernel 真机（geom-sidecar --model）', () => {
  if (skip !== undefined) {
    test('GeomRustKernel 真机（skipped）', { skip }, () => {
      assert.fail('存在 geom-sidecar 时不应执行到这条占位测试')
    })
    return
  }

  let kernel: SolidKernel
  before(async () => {
    // 不传 binPath：走真实发现顺序（与部署路径一致）；测试开头的 skip 判定
    // 已保证本机至少有一个可用二进制。
    kernel = await new GeomRustKernelFactory().create()
  })

  after(async () => {
    if (kernel !== undefined) await kernel.close()
  })

  test('验收 2/3：box 建体（契约原点口径）+ 两盒错位 0.5 的布尔三 op 体积', async (t) => {
    const a = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    assert.equal(a.faceCount, 6)
    t.diagnostic(`box V=${a.mass.volume} A=${a.mass.area}`)
    near(a.mass.volume, 1)
    near(a.mass.area, 6)
    assert.deepEqual(a.mass.bounds, { min: [0, 0, 0], max: [1, 1, 1] })

    const b = await kernel.create({ kind: 'box', size: [1, 1, 1], position: [0.5, 0, 0] })
    try {
      const union = await kernel.boolean('union', a.bodyId, b.bodyId)
      const common = await kernel.boolean('common', a.bodyId, b.bodyId)
      const cut = await kernel.boolean('cut', a.bodyId, b.bodyId)
      t.diagnostic(
        `union=${union.mass.volume} inter=${common.mass.volume} diff=${cut.mass.volume}`,
      )
      const unionError = near(union.mass.volume, 1.5)
      const interError = near(common.mass.volume, 0.5)
      const diffError = near(cut.mass.volume, 0.5)
      t.diagnostic(
        `相对误差 union=${unionError} inter=${interError} diff=${diffError}`,
      )
      // 布尔结果各自有包围盒（服务层/UI 要画）。
      assert.equal(union.mass.bounds.min[0], 0)
      for (const result of [union, common, cut]) {
        assert.equal(await kernel.dispose(result.bodyId), true)
      }
      // 输入 body 保留（契约：布尔产生新 body）。
      const stillThere = await kernel.query(a.bodyId, { kind: 'valid' })
      assert.deepEqual(stillThere, { kind: 'valid', valid: true })
    } finally {
      await kernel.dispose(a.bodyId)
      await kernel.dispose(b.bodyId)
    }
  })

  test('验收 4：cylinder V=0.785398163397448（相对 ≤1e-9）', async (t) => {
    const cylinder = await kernel.create({ kind: 'cylinder', size: [0.5, 1] })
    try {
      const relative = near(cylinder.mass.volume, 0.7853981633974483)
      t.diagnostic(`cylinder V=${cylinder.mass.volume} 相对误差=${relative}`)
    } finally {
      await kernel.dispose(cylinder.bodyId)
    }
  })

  test('验收 5：tessellate 无 NaN、triangleCount == indices/3 == faceOfTriangle.length', async () => {
    const box = await kernel.create({ kind: 'box', size: [2, 3, 4] })
    try {
      const result = await kernel.tessellate(box.bodyId)
      assert.equal(result.faceCount, 6)
      assert.equal(result.triangleCount, result.mesh.indices.length / 3)
      assert.equal(result.mesh.faceOfTriangle.length, result.triangleCount)
      assert.equal(result.mesh.normals.length, result.mesh.positions.length)
      assert.ok(result.mesh.positions.length > 0)
      for (const value of result.mesh.positions) assert.ok(Number.isFinite(value))
      for (const value of result.mesh.normals) assert.ok(Number.isFinite(value))
      assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('验收 6：import/export 明确 solid-kernel-unavailable；之后内核仍可用', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      await assert.rejects(kernel.import('step', new Uint8Array([1, 2, 3])), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-unavailable')
        return true
      })
      await assert.rejects(kernel.export(box.bodyId, 'step'), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-unavailable')
        return true
      })
      // 不是假成功，也没有把会话弄坏。
      assert.deepEqual(await kernel.query(box.bodyId, { kind: 'valid' }), {
        kind: 'valid',
        valid: true,
      })
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('验收 7：服务层纯函数在 geom 后端下返回 200 语义 + 正确体积', async () => {
    const a = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const b = await kernel.create({ kind: 'box', size: [1, 1, 1], position: [0.5, 0, 0] })
    try {
      const response = await handleSolidOperation(kernel, 'boolean', {
        op: 'union',
        a: a.bodyId,
        b: b.bodyId,
      })
      assert.equal(response['ok'], true)
      const mass = response['mass'] as { volume: number; bounds: { min: Vec3; max: Vec3 } }
      near(mass.volume, 1.5)
      // HTTP 层把 `ok:true` 映射成 200（见 server.ts 的 `/api/solid/*` 分发）。
      assert.ok(mass.bounds.max[0] >= mass.bounds.min[0])
      const bodyId = response['bodyId']
      assert.equal(typeof bodyId, 'string')
      if (typeof bodyId === 'string') await kernel.dispose(bodyId)
    } finally {
      await kernel.dispose(a.bodyId)
      await kernel.dispose(b.bodyId)
    }
  })

  test('transform：translate 平移包围盒、负缩放体积仍为正、零缩放拒绝', async (t) => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      const moved = await kernel.transform({ bodyId: box.bodyId, translate: [2, 0, 0] })
      assert.equal(moved.bodyId, box.bodyId)
      assert.deepEqual(moved.mass.bounds, { min: [2, 0, 0], max: [3, 1, 1] })
      const mirrored = await kernel.transform({ bodyId: box.bodyId, scale: -1 })
      t.diagnostic(`负缩放后 V=${mirrored.mass.volume}`)
      assert.ok(mirrored.mass.volume > 0)
      near(mirrored.mass.volume, 1)
      await assert.rejects(
        kernel.transform({ bodyId: box.bodyId, scale: 0 }),
        (error: unknown) => codeOf(error) === 'solid-invalid-parameter',
      )
      // 失败后旧 body 保持可用（transform 不是"破坏性半途"）。
      assert.deepEqual(await kernel.query(box.bodyId, { kind: 'valid' }), {
        kind: 'valid',
        valid: true,
      })
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })
})
