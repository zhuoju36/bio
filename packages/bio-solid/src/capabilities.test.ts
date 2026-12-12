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
  geomKernelCapabilities,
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
  { feature: 'curve', wasm: null, native: 'solid-kernel-unavailable' },
  // P5：自交检测不是 native-only（geom 有、wasm/native 都没有）→ 闸门统一回
  // solid-kernel-unavailable（503），不误报“换 native 后端”。
  { feature: 'curveSelfIntersect', wasm: 'solid-kernel-unavailable', native: 'solid-kernel-unavailable' },
  { feature: 'surface', wasm: null, native: 'solid-kernel-unavailable' },
  { feature: 'brep', wasm: null, native: 'solid-kernel-unavailable' },
  { feature: 'surfaceControlNet', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'trimHistory', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'untrim', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'surfaceBlend', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'surfaceFillet', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'surfaceMatch', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'surfaceNetwork', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  // P266：面级 B-rep 编辑三项（边圆角/边混接/面反修剪）——两边都不可用。
  { feature: 'brepFillet', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'brepBlend', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
  { feature: 'brepUntrim', wasm: 'geometry-native-required', native: 'solid-kernel-unavailable' },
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

  test('wasm：native-only 全部 false，且 nativeOnly 清单完整', () => {
    const capabilities = wasmKernelCapabilities('opencascade.js@1.1.1')
    for (const feature of NATIVE_ONLY_FEATURES) {
      assert.equal(capabilities[feature], false, `wasm 不应支持 ${feature}`)
    }
    assert.deepEqual(capabilities.nativeOnly, [...NATIVE_ONLY_FEATURES])
  })

  test('native 未声明绑定：所有能力项为 false（能力表只陈述已实现项）', () => {
    const capabilities = nativeKernelCapabilities('occt@7.9.1')
    assert.equal(capabilities.backend, 'native')
    for (const feature of KERNEL_FEATURES) {
      assert.equal(capabilities[feature], false, `未绑定时 ${feature} 不得报 true`)
    }
    assert.deepEqual(capabilities.nativeOnly, [...NATIVE_ONLY_FEATURES])
  })

  test('native 按绑定打开能力项：K3 只有控制网与未修剪面', () => {
    const capabilities = nativeKernelCapabilities('occt@7.9.1', {
      surfaceControlNet: true,
      untrim: true,
    })
    assert.equal(capabilities.surfaceControlNet, true)
    assert.equal(capabilities.untrim, true)
    assert.equal(capabilities.trimHistory, false)
    assert.equal(capabilities.surfaceBlend, false)
    // 基础三项仍未绑定：K3 最小内核只有 sidecar 的控制网/未修剪面。
    assert.equal(capabilities.curve, false)
    assert.equal(capabilities.surface, false)
    assert.equal(capabilities.brep, false)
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

  test('native 未绑定：所有能力明确不可用（不回退 wasm）', () => {
    const capabilities = nativeKernelCapabilities('occt@7.9.1')
    for (const entry of EXPECTED) {
      const error = requireKernelFeature(capabilities, entry.feature)
      assert.ok(error !== null, `${entry.feature} 应被拦截`)
      assert.equal(error.code, entry.native)
      assert.equal(httpStatusOf(error.code), 503)
      assert.ok(error.message.includes('native'), error.message)
    }
  })

  test('native 绑定后：控制网/未修剪面放行，其余 native-only 仍拦截', () => {
    const capabilities = nativeKernelCapabilities('occt@7.9.1', {
      surfaceControlNet: true,
      untrim: true,
    })
    assert.equal(requireKernelFeature(capabilities, 'surfaceControlNet'), null)
    assert.equal(requireKernelFeature(capabilities, 'untrim'), null)
    for (const feature of [
      'trimHistory',
      'surfaceBlend',
      'surfaceFillet',
      'surfaceMatch',
      'surfaceNetwork',
      'brepFillet',
      'brepBlend',
      'brepUntrim',
    ] as const) {
      const error = requireKernelFeature(capabilities, feature)
      assert.ok(error !== null, `${feature} 应被拦截`)
      assert.equal(error.code, 'solid-kernel-unavailable')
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

describe('geom 后端能力表（P316）', () => {
  test('backend=geom、curve/surface/brep/曲线自交可用、高级能力 false', () => {
    const capabilities = geomKernelCapabilities('geom-sidecar@0.1.0')
    assert.equal(capabilities.backend, 'geom')
    assert.equal(capabilities.occtVersion, 'geom-sidecar@0.1.0')
    assert.equal(capabilities.brep, true)
    // 协议 §3–§8 接线后 GeomRustKernel 实现 GeoCurveKernel / GeoSurfaceKernel，
    // 能力表此前报 false 是接线前的旧口径（事实错误），已翻正。
    assert.equal(capabilities.curve, true)
    assert.equal(capabilities.surface, true)
    // P5：曲线自交是独立能力位，与 curve 互不替代。
    assert.equal(capabilities.curveSelfIntersect, true)
    for (const feature of NATIVE_ONLY_FEATURES) {
      assert.equal(capabilities[feature], false, `geom 不得谎报 ${feature}`)
    }
    assert.deepEqual(capabilities.nativeOnly, [...NATIVE_ONLY_FEATURES])
    // 表视图覆盖全部能力项（新增能力项时这里会先失败）。
    assert.deepEqual(
      kernelFeatureTable(capabilities).map((entry) => entry.feature),
      [...KERNEL_FEATURES],
    )
  })

  test('能力闸门：curve/surface/brep 放行；未绑定的高级能力报 503；native-only 报换后端', () => {
    const capabilities = geomKernelCapabilities('geom-sidecar@0.1.0')
    for (const feature of ['curve', 'surface', 'brep', 'curveSelfIntersect'] as const) {
      assert.equal(requireKernelFeature(capabilities, feature), null, feature)
    }
    // 高级能力仍如实拦下（geom 没有对应 op）：native-only 项提示换后端，
    // 其余报 503；两类都不能放行。
    for (const feature of ['surfaceControlNet', 'trimHistory', 'untrim', 'surfaceBlend',
      'surfaceFillet', 'surfaceMatch', 'surfaceNetwork', 'brepFillet', 'brepBlend', 'brepUntrim'] as const) {
      const error = requireKernelFeature(capabilities, feature)
      assert.notEqual(error, null, feature)
      assert.equal(httpStatusOf(error!.code), 503, feature)
      const expected = isNativeOnlyFeature(feature) ? 'geometry-native-required' : 'solid-kernel-unavailable'
      assert.equal(error?.code, expected, feature)
    }
    for (const feature of NATIVE_ONLY_FEATURES) {
      const error = requireKernelFeature(capabilities, feature)
      assert.equal(error?.code, 'geometry-native-required', feature)
      assert.equal(httpStatusOf(error.code), 503)
    }
  })
})
