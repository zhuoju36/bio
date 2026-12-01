/**
 * 能力协商 HTTP 决策层的契约测试（K1）。
 *
 * 锁两件事：
 * - `/api/solid/status` 成功体必须带 backend + capabilities + 有序能力表，
 *   且不改 worker 状态字段；
 * - 能力闸门对 native-only 请求回 `geometry-native-required`（503），
 *   对未知能力回 400，对当前后端未绑定的能力回 503 `solid-kernel-unavailable`
 *   ——任何情况下都不静默放行/降级。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  KERNEL_FEATURES,
  NATIVE_ONLY_FEATURES,
  nativeKernelCapabilities,
  wasmKernelCapabilities,
} from '@building-in-one/bio-solid'
import type { SolidKernelStatus } from '@building-in-one/bio-solid'

import {
  checkCapability,
  capabilityStatusOf,
  solidStatusBody,
} from './solid-capability-api.ts'

const WASM = wasmKernelCapabilities('opencascade.js@1.1.1')
const NATIVE = nativeKernelCapabilities('occt@0.0.0-k2')

const STATUS: SolidKernelStatus = {
  version: 'opencascade.js@1.1.1',
  wasmBytes: 65_864_037,
  memory: { heapBytes: 128 * 1024 * 1024, rssBytes: 256 * 1024 * 1024 },
  bodies: 2,
  loadMs: 1_800,
}

describe('solidStatusBody', () => {
  test('带 backend / capabilities / 有序能力表，且保留 worker 状态字段', () => {
    const body = solidStatusBody(STATUS, WASM)
    assert.equal(body['ok'], true)
    assert.equal(body['backend'], 'wasm')
    assert.deepEqual(body['capabilities'], WASM)
    assert.equal(body['version'], STATUS.version)
    assert.equal(body['bodies'], 2)
    assert.equal(body['loadMs'], 1_800)

    const features = body['features']
    assert.ok(Array.isArray(features))
    assert.deepEqual(
      (features as ReadonlyArray<{ feature: string }>).map((entry) => entry.feature),
      [...KERNEL_FEATURES],
    )
    // 每个 native-only 项都被标注，前端无需自己维护分类。
    const nativeOnly = (features as ReadonlyArray<{ feature: string; nativeOnly: boolean }>)
      .filter((entry) => entry.nativeOnly)
      .map((entry) => entry.feature)
    assert.deepEqual(nativeOnly, [...NATIVE_ONLY_FEATURES])
  })

  test('契约字段不被 worker 状态覆盖（状态里同名字段属于实现细节）', () => {
    const collided = { ...STATUS, backend: 'stale', capabilities: null } as unknown as SolidKernelStatus
    const body = solidStatusBody(collided, WASM)
    assert.equal(body['backend'], 'wasm')
    assert.deepEqual(body['capabilities'], WASM)
  })
})

describe('checkCapability（能力闸门）', () => {
  test('wasm：基础能力放行', () => {
    for (const feature of ['curve', 'surface', 'brep'] as const) {
      const result = checkCapability(WASM, { feature })
      assert.equal(result.ok, true, `${feature} 应放行`)
      if (result.ok) {
        assert.equal(result.backend, 'wasm')
        assert.equal(result.feature, feature)
      }
    }
  })

  test('wasm：native-only 能力全部 503 geometry-native-required（表驱动）', () => {
    for (const feature of NATIVE_ONLY_FEATURES) {
      const result = checkCapability(WASM, { feature })
      assert.equal(result.ok, false, `${feature} 不应放行`)
      if (!result.ok) {
        assert.equal(result.error.code, 'geometry-native-required')
        assert.equal(result.error.field, 'feature')
        assert.equal(capabilityStatusOf(result), 503)
        assert.ok(result.error.message.includes(feature), result.error.message)
      }
    }
  })

  test('native 未绑定：所有能力回 503（不把未实现项说成可用）', () => {
    for (const feature of KERNEL_FEATURES) {
      const result = checkCapability(NATIVE, { feature })
      assert.equal(result.ok, false, `${feature} 未绑定不应放行`)
      if (!result.ok) {
        assert.equal(result.error.code, 'solid-kernel-unavailable')
        assert.equal(capabilityStatusOf(result), 503)
      }
    }
  })

  test('native 绑定后：控制网/未修剪面放行，未绑定项仍 503', () => {
    const bound = nativeKernelCapabilities('occt@7.9.1', {
      surfaceControlNet: true,
      untrim: true,
    })
    for (const feature of ['surfaceControlNet', 'untrim'] as const) {
      assert.equal(checkCapability(bound, { feature }).ok, true, `${feature} 已绑定应放行`)
    }
    for (const feature of ['curve', 'surface', 'brep', 'trimHistory', 'surfaceBlend'] as const) {
      const result = checkCapability(bound, { feature })
      assert.equal(result.ok, false, `${feature} 未绑定不应放行`)
      if (!result.ok) {
        assert.equal(result.error.code, 'solid-kernel-unavailable')
      }
    }
  })

  test('未知/缺失能力项一律 400 solid-invalid-parameter（拼错不能当"不可用"）', () => {
    const bodies: readonly unknown[] = [
      {},
      { feature: 'surfceControlNet' },
      { feature: 42 },
      { feature: null },
      null,
      [],
      'curve',
      42,
    ]
    for (const body of bodies) {
      const result = checkCapability(WASM, body)
      assert.equal(result.ok, false, `应拒绝：${JSON.stringify(body)}`)
      if (!result.ok) {
        assert.equal(result.error.code, 'solid-invalid-parameter')
        assert.equal(capabilityStatusOf(result), 400)
      }
    }
  })

  test('失败结果携带契约错误（值，不是 Error）', () => {
    const result = checkCapability(WASM, { feature: 'untrim' })
    assert.equal(result.ok, false)
    if (!result.ok) {
      // 能直接 JSON 往返：HTTP 层原样写回，不做字符串匹配。
      assert.deepEqual(JSON.parse(JSON.stringify(result.error)), result.error)
    }
  })
})
