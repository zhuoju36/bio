/**
 * `geom-sidecar --model` 会话的传输层测试（不依赖 geom-rs 二进制）。
 *
 * 用 `test/fake-sidecar.mjs` 这个协议替身锁**进程边界**语义：串行对位、
 * 超时杀进程、崩溃后自动重启、坏行/协议错误、关闭与发现失败。真机几何数值
 * 由 `examples/bio-demo-web` 的集成测试覆盖——替身不声称几何正确。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isSolidKernelError } from '@building-in-one/bio-solid'

import { GeomModelSession } from './session.ts'

const FAKE_SIDECAR = fileURLToPath(new URL('../test/fake-sidecar.mjs', import.meta.url))

function createSession(
  mode = 'normal',
  options: Partial<ConstructorParameters<typeof GeomModelSession>[0]> = {},
): GeomModelSession {
  return new GeomModelSession({
    binPath: process.execPath,
    args: [FAKE_SIDECAR, mode],
    timeoutMs: 2_000,
    startupTimeoutMs: 2_000,
    ...options,
  })
}

function codeOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.code : undefined
}

function fieldOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.field : undefined
}

describe('geom-sidecar --model 会话（协议替身）', () => {
  test('status/create/query/dispose/close：字段原样对位，close 退出码 0', async () => {
    const session = createSession()
    try {
      const status = await session.request({ op: 'status' })
      assert.equal(status['ok'], true)
      assert.equal(status['bodies'], 0)
      assert.equal(session.version, '0.0.0-test')

      const created = await session.request({
        op: 'create',
        id: 'b1',
        kind: 'box',
        params: { center: [0.5, 0.5, 0.5], size: [1, 1, 1] },
      })
      assert.equal(created['faces'], 6)

      const query = await session.request({ op: 'query', id: 'b1' })
      assert.ok(Math.abs((query['volume'] as number) - 1) <= 1e-12)
      assert.deepEqual(query['bounds'], { min: [0, 0, 0], max: [1, 1, 1] })

      const disposed = await session.request({ op: 'dispose', id: 'b1' })
      assert.equal(disposed['freed'], true)
      assert.ok(session.started)
    } finally {
      await session.close()
    }
    assert.equal(session.lastExitCode, 0)
    assert.equal(session.started, false)
  })

  test('并发请求按提交顺序串行（响应没有 id，不能交错）', async () => {
    const session = createSession()
    try {
      const [a, b] = await Promise.all([
        session.request({ op: 'create', id: 'a', kind: 'box', params: { size: [1, 1, 1] } }),
        session.request({ op: 'create', id: 'b', kind: 'torus', params: { majorRadius: 1, minorRadius: 0.5 } }),
      ])
      assert.equal(a['ok'], true)
      assert.equal(b['ok'], true)
      const status = await session.request({ op: 'status' })
      assert.equal(status['bodies'], 2)
    } finally {
      await session.close()
    }
  })

  test('sidecar 错误码映射：body-not-found / unsupported-kind 不杀进程', async () => {
    const session = createSession()
    try {
      await assert.rejects(session.request({ op: 'query', id: 'missing' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-body-not-found')
        return true
      })
      await assert.rejects(
        session.request({ op: 'create', id: 's1', kind: 'sphere', params: { radius: 1 } }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          assert.match((error as { message: string }).message, /sphere/)
          return true
        },
      )
      // 坏请求之后进程仍存活，能继续服务。
      const status = await session.request({ op: 'status' })
      assert.equal(status['bodies'], 0)
    } finally {
      await session.close()
    }
  })

  test('超时 → solid-timeout，进程被杀', async () => {
    const session = createSession('hang', { timeoutMs: 150 })
    try {
      await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-timeout')
        return true
      })
      // 超时等价于丢弃该进程：本地状态不能假装还在。
      assert.equal(session.started, false)
    } finally {
      await session.close()
    }
  })

  test('进程崩溃 → solid-kernel-crashed，下一次请求重新 spawn', async () => {
    const session = createSession('crash-on-op')
    try {
      await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-crashed')
        return true
      })
      assert.equal(session.started, false)
      // 自动重启：第二次请求仍会 spawn 并再次崩溃（证明没有缓存"已死"状态）。
      await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-crashed')
        return true
      })
    } finally {
      await session.close()
    }
  })

  test('坏 JSON 行 → solid-kernel-crashed（协议不可信，杀进程）', async () => {
    const session = createSession('bad-json')
    try {
      await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-crashed')
        return true
      })
    } finally {
      await session.close()
    }
  })

  test('显式 GEOM_SIDECAR_BIN 无效：立即 solid-kernel-unavailable，不回退发现', async () => {
    const session = new GeomModelSession({
      discovery: { envValue: '/nonexistent/geom-sidecar-built-for-test' },
      timeoutMs: 1_000,
      startupTimeoutMs: 1_000,
    })
    try {
      await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-unavailable')
        assert.match((error as { message: string }).message, /geom-sidecar/)
        return true
      })
    } finally {
      await session.close()
    }
  })

  test('旧构建（不认识 --model）→ solid-kernel-unavailable，带重建指引', async () => {
    const session = createSession('old-binary')
    try {
      await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-unavailable')
        assert.match((error as { message: string }).message, /--model/)
        return true
      })
    } finally {
      await session.close()
    }
  })

  test('close 幂等；关闭后请求以 solid-kernel-unavailable 拒绝', async () => {
    const session = createSession()
    await session.request({ op: 'status' })
    await session.close()
    await session.close()
    await assert.rejects(session.request({ op: 'status' }), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-kernel-unavailable')
      return true
    })
  })
})

describe('geom-sidecar brep 错误码映射（协议 §10、§11）', () => {
  test('brep-not-found / unsupported-codec / invalid-payload → 对应契约码', async () => {
    const session = createSession()
    try {
      await assert.rejects(
        session.request({ op: 'brep.tessellate', id: 'brep-9' }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-body-not-found')
          assert.equal(fieldOf(error), 'brepId')
          return true
        },
      )
      await assert.rejects(
        session.request({ op: 'brep.restore', codec: 'occt-brep@1', data: '{}' }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-import-failed')
          assert.equal(fieldOf(error), 'codec')
          return true
        },
      )
      await assert.rejects(
        session.request({ op: 'brep.restore', codec: 'geom-brep@1', data: '{bad' }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-import-failed')
          assert.equal(fieldOf(error), 'data')
          return true
        },
      )
      // 坏请求之后进程仍存活。
      const status = await session.request({ op: 'status' })
      assert.equal(status['breps'], 0)
    } finally {
      await session.close()
    }
  })

  test('brep.* 的 unsupported-kind → solid-kernel-unavailable（503），普通 create 仍是 400', async () => {
    const session = createSession()
    try {
      await assert.rejects(
        session.request({ op: 'brep.chain', steps: [{ type: 'nope' }] }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-kernel-unavailable')
          assert.match((error as { message: string }).message, /nope/)
          return true
        },
      )
      // 非 brep op 的 unsupported-kind 保持参数错误口径（回归）。
      await assert.rejects(
        session.request({ op: 'create', id: 's1', kind: 'sphere', params: { radius: 1 } }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          assert.equal(fieldOf(error), 'kind')
          return true
        },
      )
    } finally {
      await session.close()
    }
  })
})
