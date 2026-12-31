/**
 * v8 截面 / 材料引用在**视口侧**的兼容层测试。
 *
 * 覆盖：uniform part → 视口形状（轮廓 / 名义尺寸）、面截面厚度、按材料/截面
 * 着色时的字符串 id 解析。v7 夹具的旧路径仍由原有测试覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { plateThickness } from './geometry.js'
import { modelColorMap } from './model-color.js'
import { buildSectionProfile, nominalSectionSize } from './section-profile.js'
import {
  legacySectionOf,
  memberMaterialIds,
  memberReferenceMaterialId,
  sectionMaterialIdsOf,
  sectionThicknessOf,
} from './section-v8.js'

const C30 = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 30000000, nu: 0.2, density: 25 },
}
const Q355 = {
  id: 'mat-2',
  name: 'Q355',
  kind: 'steel',
  elastic: { E: 206000000, nu: 0.3, density: 78.5 },
}

const RECT = {
  id: 'sec-1',
  name: 'KL-1',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 }],
}
const I_SECTION = {
  id: 'sec-2',
  name: 'HW300',
  family: 'frame',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'steel',
      materialId: 'mat-2',
      shape: 'I',
      height: 0.3,
      flangeWidth: 0.3,
      webThickness: 0.01,
      flangeThickness: 0.015,
      bottomFlangeWidth: 0.3,
      bottomFlangeThickness: 0.015,
    },
  ],
}
const CFST = {
  id: 'sec-3',
  name: 'CFST',
  family: 'frame',
  kind: 'composite',
  parts: [
    { id: 'part-1', role: 'tube', materialId: 'mat-2', shape: 'circle-tube', outer: 0.4, thickness: 0.01 },
    { id: 'part-2', role: 'concrete', materialId: 'mat-1', shape: 'circle', diameter: 0.38 },
  ],
  composite: { type: 'CFST', referenceMaterialId: 'mat-1' },
}
const SURFACE = {
  id: 'sec-4',
  name: '板 150',
  family: 'surface',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.15, height: 0.15 }],
  thickness: 0.15,
}
const SOLID = { id: 'sec-5', name: '体块', family: 'solid', materialId: 'mat-2' }
const GENERAL = {
  id: 'sec-6',
  name: 'GENERAL1',
  family: 'frame',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: 'mat-1',
      shape: 'general',
      A: 0.18,
      Iv: 0.0054,
      Iw: 0.0024,
      J: 0.003,
    },
  ],
}

test('legacySectionOf：uniform part → 视口形状 / 参数；组合 / 体块不伪造轮廓', () => {
  assert.deepEqual(legacySectionOf(RECT), { ...RECT, shape: 'rect', params: { b: 0.3, h: 0.6 } })
  const h = legacySectionOf(I_SECTION)
  assert.equal(h.shape, 'h')
  assert.deepEqual(h.params, { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: 0.3, tb: 0.015 })
  const general = legacySectionOf(GENERAL)
  assert.equal(general.shape, 'circle', 'General 视口只能用等面积圆占位')
  assert.ok(Math.abs(general.params.d - 2 * Math.sqrt(0.18 / Math.PI)) < 1e-12)
  assert.equal(legacySectionOf(CFST).shape, 'composite')
  assert.equal(legacySectionOf(SOLID).shape, undefined)
  // v7 定义原样返回（同一对象）。
  const legacy = { id: 1, shape: 'rect', params: { b: 0.2, h: 0.4 } }
  assert.equal(legacySectionOf(legacy), legacy)
})

test('section-profile：v8 uniform 截面能画轮廓 / 名义尺寸；组合截面显式 issue', () => {
  const rect = buildSectionProfile(RECT)
  assert.equal(rect.issue, null)
  assert.ok(Math.abs(rect.profile.area - 0.18) < 1e-12)
  assert.equal(rect.profile.shape, 'rect')

  const h = buildSectionProfile(I_SECTION)
  assert.equal(h.profile.shape, 'h')

  const general = buildSectionProfile(GENERAL)
  assert.equal(general.issue, null)
  assert.equal(general.profile.shape, 'circle')

  const composite = buildSectionProfile(CFST)
  assert.equal(composite.profile, null)
  assert.equal(composite.issue.code, 'unsupported-shape')
  assert.equal(composite.issue.shape, 'composite')

  assert.deepEqual(nominalSectionSize(RECT), { b: 0.3, h: 0.6 })
  assert.deepEqual(nominalSectionSize(I_SECTION), { b: 0.3, h: 0.3 })
  assert.deepEqual(nominalSectionSize(SURFACE), { b: 0.15, h: 0.15 })
})

test('材料引用：从 parts / SolidSection.materialId 取；参考材料优先 composite.referenceMaterialId', () => {
  assert.deepEqual(sectionMaterialIdsOf(RECT), ['mat-1'])
  assert.deepEqual(sectionMaterialIdsOf(CFST), ['mat-2', 'mat-1'])
  assert.deepEqual(sectionMaterialIdsOf(SOLID), ['mat-2'])
  assert.equal(sectionThicknessOf(SURFACE), 0.15)
  assert.equal(sectionThicknessOf({ params: { thickness: 0.2 } }), 0.2)
  const document = { frameSections: [RECT, I_SECTION, CFST], surfaceSections: [SURFACE], solidSections: [SOLID], materials: [C30, Q355] }
  const member = { id: 1, kind: 'frame', sectionId: 'sec-3' }
  assert.deepEqual(memberMaterialIds(document, member), ['mat-2', 'mat-1'])
  assert.equal(memberReferenceMaterialId(document, member), 'mat-1')
})

test('颜色：字符串 id 从截面 parts 解析材料 / 截面；未指定计入匹配失败', () => {
  const document = {
    materials: [C30, Q355],
    frameSections: [RECT, I_SECTION, CFST],
    surfaceSections: [SURFACE],
    solidSections: [SOLID],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-1' },
      { id: 2, kind: 'frame', sectionId: 'sec-2' },
      { id: 3, kind: 'surface', sectionId: 'sec-4' },
      { id: 4, kind: 'solid', sectionId: 'sec-5' },
      { id: 5, kind: 'frame' },
    ],
  }
  const bySection = modelColorMap(document, 'section', null)
  assert.equal(bySection.colors.size, 4)
  assert.ok(bySection.legend.some((entry) => entry.key === 'frame-section:sec-1'))
  assert.ok(bySection.legend.some((entry) => entry.key === 'surface-section:sec-4'))
  assert.ok(bySection.legend.some((entry) => entry.key === 'solid-section:sec-5'))
  assert.equal(bySection.unmatchedMemberCount, 1)

  const byMaterial = modelColorMap(document, 'material', null)
  assert.equal(byMaterial.colors.size, 4)
  assert.ok(byMaterial.legend.some((entry) => entry.name === 'C30'))
  assert.ok(byMaterial.legend.some((entry) => entry.name === 'Q355'))
  assert.equal(byMaterial.unmatchedMemberCount, 1)
})

test('板厚：v8 面截面顶层 thickness 优先于兜底', () => {
  assert.deepEqual(plateThickness({}, [SURFACE], { sectionId: 'sec-4' }), {
    thickness: 0.15,
    source: 'section',
  })
  assert.equal(plateThickness({}, [], undefined).source, 'fallback')
})

test('legacySectionOf：v10 不等翼缘 I 传真实下翼缘 bb / tb；等翼缘也保留六尺寸', () => {
  const asymmetric = {
    ...I_SECTION,
    parts: [
      {
        ...I_SECTION.parts[0],
        flangeWidth: 0.3,
        flangeThickness: 0.02,
        bottomFlangeWidth: 0.2,
        bottomFlangeThickness: 0.016,
      },
    ],
  }
  const mapped = legacySectionOf(asymmetric)
  assert.equal(mapped.shape, 'h')
  assert.deepEqual(mapped.params, {
    h: 0.3,
    b: 0.3,
    tw: 0.01,
    tf: 0.02,
    bb: 0.2,
    tb: 0.016,
  })
  const profile = buildSectionProfile(asymmetric)
  assert.equal(profile.issue, null)
  assert.equal(profile.profile.shape, 'h')
  // 名义宽度取上下翼缘较大者，不默认取上翼缘。
  assert.deepEqual(nominalSectionSize(asymmetric), { b: 0.3, h: 0.3 })
  const widerBottom = {
    ...asymmetric,
    parts: [{ ...asymmetric.parts[0], bottomFlangeWidth: 0.36 }],
  }
  assert.deepEqual(nominalSectionSize(widerBottom), { b: 0.36, h: 0.3 })

  const equal = {
    ...I_SECTION,
    parts: [
      {
        ...I_SECTION.parts[0],
        bottomFlangeWidth: 0.3,
        bottomFlangeThickness: 0.015,
      },
    ],
  }
  assert.deepEqual(legacySectionOf(equal).params, {
    h: 0.3,
    b: 0.3,
    tw: 0.01,
    tf: 0.015,
    bb: 0.3,
    tb: 0.015,
  })
})
