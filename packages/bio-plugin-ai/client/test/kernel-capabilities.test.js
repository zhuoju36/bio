/**
 * 内核能力表 → 动态上下文的映射。
 *
 * 回归：工具目录是静态 281 个、不按后端过滤；geo 后端没有 native-only 的十项
 * 能力，模型会去调 `cad.fillet_polysurface_edges` 并拿到 503。这段文本是
 * "一次做对"的唯一信息来源，所以字段映射必须钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  KERNEL_CAPABILITY_TOOLS,
  describeKernelStatus,
  normalizeKernelStatus,
} from '../kernel-capabilities.js'

const geomStatus = {
  ok: true,
  backend: 'geom',
  features: [
    { feature: 'curve', available: true, nativeOnly: false },
    { feature: 'brep', available: true, nativeOnly: false },
    { feature: 'brepFillet', available: false, nativeOnly: true },
    { feature: 'surfaceBlend', available: false, nativeOnly: true },
    { feature: 'untrim', available: false, nativeOnly: true },
  ],
}

test('normalize：只认契约字段；ok!==true 或非对象返回 null', () => {
  assert.equal(normalizeKernelStatus(null), null)
  assert.equal(normalizeKernelStatus({ ok: false }), null)
  assert.equal(normalizeKernelStatus('x'), null)
  const status = normalizeKernelStatus(geomStatus)
  assert.equal(status.backend, 'geom')
  assert.deepEqual(status.features.map((f) => f.feature), ['curve', 'brep', 'brepFillet', 'surfaceBlend', 'untrim'])
  // 坏项丢弃而不是伪造 true
  const messy = normalizeKernelStatus({
    ok: true,
    backend: 'geom',
    features: [{ feature: '' }, { available: true }, null, { feature: 'brep', available: 'yes' }],
  })
  assert.deepEqual(messy.features, [{ feature: 'brep', available: false, nativeOnly: false }])
})

test('describe：geom 后端列出不可用能力与对应工具，并明确"不要重试"', () => {
  const text = describeKernelStatus(geomStatus, {
    toolNames: ['cad.fillet_polysurface_edges', 'cad.blend_polysurface_edges', 'cad.other'],
  })
  assert.match(text, /几何后端：geom/)
  assert.match(text, /当前后端\*\*不可用\*\*的几何能力/)
  assert.match(text, /边圆角（cad\.fillet_polysurface_edges）/)
  assert.match(text, /曲面混接（cad\.blend_polysurface_edges）/)
  assert.match(text, /503 solid-kernel-unavailable/)
  assert.match(text, /不要重试/)
  // 不在实际工具表里的工具不提
  assert.doesNotMatch(text, /networksurface|cad\.untrim_surface/)
})

test('describe：能力齐备时只报一句，不灌长列表', () => {
  const text = describeKernelStatus(
    { ok: true, backend: 'native', features: [{ feature: 'brepFillet', available: true, nativeOnly: true }] },
    { toolNames: ['cad.fillet_polysurface_edges'] },
  )
  assert.match(text, /几何后端：native/)
  assert.match(text, /齐备/)
  assert.doesNotMatch(text, /503/)
})

test('describe：读不到能力表时返回空串（不编造）', () => {
  assert.equal(describeKernelStatus(null), '')
  assert.equal(describeKernelStatus({ ok: false }), '')
})

test('映射表：所有键都是已知能力名，工具名带命名空间', () => {
  for (const [feature, entry] of Object.entries(KERNEL_CAPABILITY_TOOLS)) {
    assert.ok(typeof entry.label === 'string' && entry.label !== '', feature)
    for (const tool of entry.tools) assert.match(tool, /^[a-z]+\.[a-z_]+$/, `${feature}: ${tool}`)
  }
})
