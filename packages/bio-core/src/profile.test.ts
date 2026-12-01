import assert from 'node:assert/strict'
import { test } from 'node:test'

import { composeProfile, originOfLayer } from './profile.ts'
import type { BioProfile, ProfileLayer } from './profile.ts'
import type { PluginManifest } from './plugins.ts'

const manifest = (
  id: string,
  extra: Partial<PluginManifest> = {},
): PluginManifest => ({ id, entry: `@building-in-one/bio-${id}`, ...extra })

/** CAD 基线：每个专业 profile 都含。 */
const CAD_BASELINE: ProfileLayer = {
  bundle: '@building-in-one/bio-bundle-cad',
  manifests: [
    manifest('bio-cad', { provides: ['draft.editor'] }),
    manifest('bio-draft', { provides: ['sheet.io'] }),
    manifest('bio-ui', { provides: ['ui.shell'] }),
  ],
}

/** 结构专业 bundle。 */
const STRUCT: ProfileLayer = {
  bundle: '@building-in-one/bio-bundle-struct',
  manifests: [
    manifest('bio-struct-model', { requires: ['bio-struct-analysis'] }),
    manifest('bio-struct-analysis', {}),
    manifest('bio-struct-solver-femrs', { recommends: ['bio-cad'] }),
  ],
}

function structProfile(extra: readonly ProfileLayer[] = []): BioProfile {
  return {
    id: 'struct',
    name: '结构设计',
    layers: [CAD_BASELINE, STRUCT, ...extra],
  }
}

test('组合：基线 + 专业层扁平化为一个装配', () => {
  const { manifests, overrides, disabled } = composeProfile(structProfile())

  assert.equal(manifests.length, 6)
  assert.deepEqual(
    manifests.map((m) => m.id),
    ['bio-cad', 'bio-draft', 'bio-ui', 'bio-struct-model', 'bio-struct-analysis', 'bio-struct-solver-femrs'],
    '顺序应保持层内原序',
  )
  assert.deepEqual(overrides, [])
  assert.deepEqual(disabled, [])
})

test('组合：CAD 基线进入每个专业 profile（不需要 baseline 标记）', () => {
  for (const id of ['struct', 'arch', 'mep']) {
    const { manifests } = composeProfile({
      id,
      name: id,
      layers: [CAD_BASELINE, { bundle: `@building-in-one/bio-bundle-${id}`, manifests: [] }],
    })
    assert.ok(
      manifests.some((m) => m.id === 'bio-cad'),
      `${id} profile 应含 CAD 基线`,
    )
  }
})

test('覆盖：后层的 config 深合并，其余字段替换', () => {
  const { manifests, overrides } = composeProfile(
    structProfile([
      {
        bundle: '院级定制',
        manifests: [
          manifest('bio-struct-model', {
            config: { section: '400x800', material: 'C40' },
            trustLevel: 'official',
          }),
        ],
      },
    ]),
  )

  const model = manifests.find((m) => m.id === 'bio-struct-model')!
  assert.deepEqual(model.config, { section: '400x800', material: 'C40' })
  assert.equal(model.trustLevel, 'official', '非 config 字段应被替换')

  assert.equal(overrides.length, 1)
  assert.equal(overrides[0]!.id, 'bio-struct-model')
  assert.equal(overrides[0]!.bundle, '院级定制')
  // fields 是 readonly（原型一旦装配完就不该被改），排序前先复制
  assert.deepEqual([...overrides[0]!.fields].sort(), ['config', 'trustLevel'])
})

test('覆盖：config 深合并而非整体替换', () => {
  const { manifests } = composeProfile({
    id: 'p',
    name: 'p',
    layers: [
      { bundle: 'base', manifests: [manifest('x', { config: { a: 1, nested: { b: 2, c: 3 } } })] },
      { bundle: 'over', manifests: [manifest('x', { config: { nested: { c: 9, d: 4 } } })] },
    ],
  })

  assert.deepEqual(manifests[0]!.config, { a: 1, nested: { b: 2, c: 9, d: 4 } })
})

test('禁用：从装配中去掉，但记入报告而不是静默消失', () => {
  const { manifests, disabled } = composeProfile(
    structProfile([
      { bundle: '院级定制', manifests: [manifest('bio-ui', { disabled: true })] },
    ]),
  )

  assert.ok(!manifests.some((m) => m.id === 'bio-ui'), '禁用项不应出现在装配中')
  assert.deepEqual(disabled, [{ id: 'bio-ui', bundle: '院级定制' }])
})

test('禁用：后层可显式重新启用', () => {
  const profile: BioProfile = {
    id: 'p',
    name: 'p',
    layers: [
      { bundle: 'base', manifests: [manifest('x')] },
      { bundle: 'mid', manifests: [manifest('x', { disabled: true })] },
      { bundle: 'top', manifests: [manifest('x', { disabled: false })] },
    ],
  }
  const { manifests, disabled } = composeProfile(profile)
  assert.ok(manifests.some((m) => m.id === 'x'), '重新启用后应回到装配')
  assert.deepEqual(disabled, [], '不应残留禁用记录')
})

test('禁用：先禁用后启用的覆盖记录仍然可查', () => {
  const { overrides } = composeProfile({
    id: 'p',
    name: 'p',
    layers: [
      { bundle: 'base', manifests: [manifest('x')] },
      { bundle: 'mid', manifests: [manifest('x', { disabled: true })] },
    ],
  })
  assert.equal(overrides.length, 1, '禁用也是一次覆盖，应留痕')
})

test('层顺序即优先级：基线在前、定制在后才生效', () => {
  const base = { bundle: 'base', manifests: [manifest('x', { config: { v: 1 } })] }
  const over = { bundle: 'over', manifests: [manifest('x', { config: { v: 2 } })] }

  const normal = composeProfile({ id: 'p', name: 'p', layers: [base, over] })
  assert.equal((normal.manifests[0]!.config as { v: number }).v, 2)

  const reversed = composeProfile({ id: 'p', name: 'p', layers: [over, base] })
  assert.equal((reversed.manifests[0]!.config as { v: number }).v, 1, '反序时后者不生效')
})

test('originOfLayer：能查到条目最终来自哪一层', () => {
  const profile = structProfile([
    { bundle: '院级定制', manifests: [manifest('bio-ui', { config: { theme: 'dark' } })] },
  ])
  assert.equal(originOfLayer(profile, 'bio-ui'), '院级定制')
  assert.equal(originOfLayer(profile, 'bio-cad'), '@building-in-one/bio-bundle-cad')
  assert.equal(originOfLayer(profile, '不存在'), undefined)
})
