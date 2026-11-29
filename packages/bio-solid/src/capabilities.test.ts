/**
 * 内核能力表 / 能力闸门的契约测试（K1）。
 *
 * 锁的是**决策表**而不是行覆盖率：每项能力在每个后端都断言到具体错误码，
 * 新增能力项时 `EXPECTED` 与 `KERNEL_FEATURES` 不一致会立刻失败——防止
 * "表里加了能力、闸门漏判，于是静默放行"。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  KERNEL_FEATURES,
  NATIVE_ONLY_FEATURES,
  httpStatusOf,
  isKernelFeature,
  isNativeOnlyFeature,
  kernelFeatureAvailable,
  kernelFeatureLabel,
  kernelFeatureTable,
  nativeKernelCapabilities,
  requireKernelFeature,
  wasmKernelCapabilities,
} from './index.ts'
import type { KernelCapabilities, KernelFeature, SolidErrorCode } from './index.ts'

/** 每项能力在两个后端的期望：null = 放行，否则是闸门应返回的错误码。 */
const EXPECTED: ReadonlyArray<{
  readonly feature: KernelFeature
  readonly wasm: SolidErrorCode | null
  readonly native: SolidErrorCode | null
}> = [
  { feature: 'curve', wasm: null, native: null },
  { feature: 'surface', wasm: null, native: null },
  { feature: 'brep', wasm: null, native: null },
  { feature: 'surfaceControlNet', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'trimHistory', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'untrim', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'surfaceBlend', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
]

describe('内核能力表', () => {
  test('wasm：backend=wasm、版本原样带出、基础三项可用', () => {
    const capabilities = wasmKernelCapabilities('opencascade.js@1.1.1')
    assert.equal(capabilities.backend, 'wasm')
    assert.equal(capabilities.occtVersion, 'opencascade.js@1.1.1')
    assert.equal(capabilities.curve, true)
    assert.equal(capabilities.surface, true)
    assert.equal(capabilities.brep, true)
  })

  test('wasm：native-only 四项全部 false，且 nativeOnly 清单完整', () => {
    const capabilities = wasmKernelCapabilities('opencascade.js@1.1.1')
    for (const feature of NATIVE_ONLY_FEATURES) {
      assert.equal(capabilities[feature], false, `wasm 不应支持 ${feature}`)
    }
    assert.deepEqual(capabilities.nativeOnly, [...NATIVE_ONLY_FEATURES])
  })

  test('native 骨架：基础能力与 wasm 一致（同一契约），native-only 在 K2 前为 false', () => {
    const capabilities = nativeKernelCapabilities('occt@0.0.0-k2')
    assert.equal(capabilities.backend, 'native')
    assert.equal(capabilities.curve, true)
    assert.equal(capabilities.surface, true)
    assert.equal(capabilities.brep, true)
    for (const feature of NATIVE_ONLY_FEATURES) {
      assert.equal(capabilities[feature], false, `native 骨架尚未绑定 ${feature}`)
    }
    assert.deepEqual(capabilities.nativeOnly, [...NATIVE_ONLY_FEATURES])
  })

  test('能力表视图：顺序稳定、available 与布尔一致、nativeOnly 标注正确', () => {
    const capabilities = wasmKernelCapabilities('opencascade.js@1.1.1')
    const table = kernelFeatureTable(capabilities)
    assert.deepEqual(
      table.map((entry) => entry.feature),
      [...KERNEL_FEATURES],
    )
    for (const entry of table) {
      assert.equal(entry.available, capabilities[entry.feature])
      assert.equal(entry.nativeOnly, isNativeOnlyFeature(entry.feature))
    }
    assert.equal(kernelFeatureAvailable(capabilities, 'curve'), true)
    assert.equal(kernelFeatureAvailable(capabilities, 'surfaceBlend'), false)
  })

  test('分类/标签函数对畸形输入不抛异常', () => {
    for (const value of [null, undefined, 42, {}, [], Symbol('x'), 'not-a-feature']) {
      assert.equal(isKernelFeature(value), false)
      assert.equal(isNativeOnlyFeature(value), false)
    }
    assert.equal(isKernelFeature('curve'), true)
    assert.equal(isNativeOnlyFeature('untrim'), true)
    assert.equal(isNativeOnlyFeature('curve'), false)
    // 标签覆盖每一项（漏写 switch 分支会得到 fallthrough/类型错误）。
    for (const feature of KERNEL_FEATURES) {
      assert.ok(kernelFeatureLabel(feature).length > 0)
    }
  })
})

describe('能力闸门（表驱动）', () => {
  test('EXPECTED 覆盖全部能力项（新增能力必须同步闸门期望）', () => {
    assert.deepEqual(
      EXPECTED.map((entry) => entry.feature),
      [...KERNEL_FEATURES],
    )
  })

  test('wasm 后端：基础能力放行，native-only 明确 geometry-native-required', () => {
    const capabilities = wasmKernelCapabilities('opencascade.js@1.1.1')
    for (const entry of EXPECTED) {
      const error = requireKernelFeature(capabilities, entry.feature)
      if (entry.wasm === null) {
        assert.equal(error, null, `${entry.feature} 应放行`)
        continue
      }
      assert.ok(error !== null, `${entry.feature} 应被拦截`)
      assert.equal(error.code, entry.wasm)
      assert.equal(error.field, 'feature')
      assert.equal(httpStatusOf(error.code), 503)
      // 文案必须可操作：指出能力名与当前后端，而不是"不支持"。
      assert.ok(error.message.includes(entry.feature), error.message)
      assert.ok(error.message.includes('wasm'), error.message)
    }
  })

  test('native 后端：基础能力放行，未绑定的 native-only 明确不可用（不回退 wasm）', () => {
    const capabilities = nativeKernelCapabilities('occt@0.0.0-k2')
    for (const entry of EXPECTED) {
      const error = requireKernelFeature(capabilities, entry.feature)
      if (entry.native === null) {
        assert.equal(error, null, `${entry.feature} 应放行`)
        continue
      }
      assert.ok(error !== null, `${entry.feature} 应被拦截`)
      assert.equal(error.code, entry.native)
      assert.equal(httpStatusOf(error.code), 503)
      assert.ok(error.message.includes('native'), error.message)
    }
  })

  test('能力缺失但不是 native-only：报 solid-kernel-unavailable（不误报换后端）', () => {
    // 构造一个"基础能力也没绑"的后端：闸门不能把它说成 native-required。
    const broken: KernelCapabilities = { ...wasmKernelCapabilities('x'), curve: false }
    const error = requireKernelFeature(broken, 'curve')
    assert.equal(error?.code, 'solid-kernel-unavailable')
    assert.equal(error?.field, 'feature')
  })
})
