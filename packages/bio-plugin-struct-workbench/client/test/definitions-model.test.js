/**
 * 定义对话框**纯函数层**的测试：校验 / 参数行 / 预览 / 换算。
 *
 * 形状用两个最小替身（矩形 2 个参数、H 型钢 6 个参数），不是为了省事，而是要
 * 证明"参数行完全来自 `spec.params`、没有形状分支"：替身的 `params` 表长什么样，
 * 对话框就生成几行；再加一个形状不需要改本层任何代码。
 *
 * 真形状（`createBuiltinSectionShapeRegistry`）的数值对拍放在
 * `examples/bio-demo-web/src/definitions.test.ts`：那边能直接 import
 * `bio-struct-analysis`，验证 400×400 的 A/Iu/Iv 与解析值一致。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  E_GPA_TO_PA,
  blankMaterialDraft,
  blankSectionDraft,
  copyMaterialDraft,
  copySectionDraft,
  definitionRowLabel,
  editableShapes,
  findShapeSpec,
  formatSectionValue,
  libraryChoices,
  materialDraftOf,
  paramRows,
  parseLibraryChoice,
  reshapeDraftParams,
  sectionDraftOf,
  shapeChoices,
  usageCount,
  validateMaterialDraft,
  validateSectionDraft,
} from '../definitions-model.js'

/* ─────────────────────────── 形状替身 ─────────────────────────── */

/**
 * 矩形：与 `section-shapes.ts` 的 RECT 同口径（A = b·h、Iu = b·h³/12）。
 *
 * `compute` 可替换成抛错版，用来验证"预览区显示 compute 的错误、并禁用提交"。
 */
function rectSpec(compute) {
  return {
    kind: 'rect',
    label: '矩形',
    params: {
      b: { label: '宽', unit: 'm', required: true, description: '截面宽' },
      h: { label: '高', unit: 'm', required: true, description: '截面高' },
    },
    compute:
      compute ??
      ((params) => {
        if (!(params.b > 0) || !(params.h > 0)) throw new Error('矩形参数必须为正')
        return {
          A: params.b * params.h,
          Iu: (params.b * params.h ** 3) / 12,
          Iv: (params.h * params.b ** 3) / 12,
          J: 0.0001,
          Wu: (params.b * params.h ** 2) / 6,
          WplU: (params.b * params.h ** 2) / 4,
        }
      }),
  }
}

/** H 型钢：6 个参数（其中 2 个可选），只验证参数行生成与必填口径。 */
function hSpec() {
  const param = (label, required) => ({ label, unit: 'm', required, description: `${label}的说明` })
  return {
    kind: 'h',
    label: 'H 型钢',
    params: {
      h: param('截面高', true),
      b: param('上翼缘宽', true),
      tw: param('腹板厚', true),
      tf: param('上翼缘厚', true),
      bb: param('下翼缘宽', false),
      tb: param('下翼缘厚', false),
    },
    compute: () => ({ A: 0.02, Iu: 1e-3, Iv: 2e-4, J: 1e-5 }),
  }
}

/**
 * 带 `defaultValue` 的形状替身：验证草稿预填/切形状预填。
 *
 * 单独一组而不是给 `rectSpec`/`hSpec` 加默认值：既有用例锁的是"参数行完全由
 * spec 生成、没有形状分支"，给它们加默认值会让那些断言变成"碰巧对"。
 */
function defaultedSpecs() {
  const param = (label, defaultValue, required = true) => ({
    label,
    unit: 'm',
    required,
    description: `${label}的说明`,
    ...(defaultValue === undefined ? {} : { defaultValue }),
  })
  const compute = (params) => ({
    A: (params.b ?? params.d ?? 0.3) * (params.h ?? params.d ?? 0.3),
    Iu: 1e-3,
    Iv: 1e-3,
    J: 1e-4,
  })
  return {
    rect: {
      kind: 'rect',
      label: '矩形',
      params: { b: param('宽', 0.3), h: param('高', 0.6) },
      compute,
    },
    circle: {
      kind: 'circle',
      label: '实心圆',
      params: { d: param('直径', 0.3) },
      compute,
    },
    box: {
      kind: 'box',
      label: '箱形',
      params: { b: param('外廓宽', 0.3), h: param('外廓高', 0.3), t: param('壁厚', 0.01) },
      compute,
    },
    h: {
      kind: 'h',
      label: 'H 型钢',
      params: {
        h: param('截面高', 0.3),
        b: param('上翼缘宽', 0.3),
        tw: param('腹板厚', 0.01),
        tf: param('上翼缘厚', 0.015),
        bb: param('下翼缘宽', 0.3, false),
        tb: param('下翼缘厚', 0.015, false),
      },
      compute,
    },
    polygon: {
      kind: 'polygon',
      label: '任意多边形',
      params: { t: param('壁厚', undefined, false) },
      compute,
    },
    composite: { kind: 'composite', label: '组合截面', params: {}, compute },
  }
}

function materialFixture(overrides = {}) {
  return { id: 5, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500, alphaT: 1e-5, ...overrides }
}

/* ─────────────────────────── 材料 ─────────────────────────── */

test('材料草稿：E 从 Pa 换成 GPa 显示，可选项空值显示为空串', () => {
  const draft = materialDraftOf(materialFixture())
  assert.equal(draft.name, 'C30')
  assert.equal(draft.kind, 'concrete')
  assert.equal(draft.E, '30')
  assert.equal(draft.nu, '0.2')
  assert.equal(draft.density, '2500')
  assert.equal(draft.alphaT, '0.00001')
  assert.equal(E_GPA_TO_PA, 1e9)

  const sparse = materialDraftOf({ id: 6, name: 'Q355', kind: 'steel', E: 2.06e11 })
  assert.equal(sparse.E, '206')
  assert.equal(sparse.nu, '')
})

test('材料校验：E 空 / E=-1 都报错（字段 E、中文提示），且不给可提交的 values', () => {
  const draft = blankMaterialDraft()
  draft.name = 'C40'

  const empty = validateMaterialDraft(draft)
  assert.equal(empty.values, undefined)
  assert.equal(empty.errors.length, 1)
  assert.deepEqual(empty.errors[0], { field: 'E', message: '弹性模量 E 必填（GPa，必须为正）。' })

  draft.E = '-1'
  const negative = validateMaterialDraft(draft)
  assert.equal(negative.values, undefined)
  assert.equal(negative.errors[0].field, 'E')
  assert.match(negative.errors[0].message, /必须为正（GPa），当前 -1/)
})

test('材料校验：合法草稿给出文档层 SI 的 values（GPa → Pa）', () => {
  const draft = { name: 'C40', kind: 'concrete', E: '32.5', nu: '0.2', density: '2500', alphaT: '1e-5' }
  const result = validateMaterialDraft(draft)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values, {
    name: 'C40',
    kind: 'concrete',
    E: 32.5e9,
    nu: 0.2,
    density: 2500,
    alphaT: 1e-5,
  })
})

test('材料校验：可选项留空 → 从 values 里省略，而不是写入 0/NaN', () => {
  const result = validateMaterialDraft({ name: 'C40', kind: 'concrete', E: '32.5', nu: '', density: '', alphaT: '' })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values, { name: 'C40', kind: 'concrete', E: 32.5e9 })
})

test('材料校验：ν ∉ (0,0.5)、ρ ≤ 0、αT ≤ 0、重名都报具体字段', () => {
  const cases = [
    [{ nu: '0.5' }, 'nu', /泊松比 ν/],
    [{ nu: '0' }, 'nu', /泊松比 ν/],
    [{ density: '0' }, 'density', /密度 ρ/],
    [{ alphaT: '-1' }, 'alphaT', /线膨胀系数/],
    [{ name: 'C30' }, 'name', /已存在/],
    [{ name: '  ' }, 'name', /不能为空/],
    [{ kind: '木头' }, 'kind', /材料种类/],
  ]
  for (const [override, field, pattern] of cases) {
    const draft = { name: 'C40', kind: 'concrete', E: '32.5', nu: '', density: '', alphaT: '', ...override }
    const result = validateMaterialDraft(draft, { materials: [materialFixture()] })
    assert.equal(result.values, undefined, `${JSON.stringify(override)} 不应通过`)
    const error = result.errors.find((item) => item.field === field)
    assert.ok(error, `${JSON.stringify(override)} 应报字段 ${field}，实际 ${JSON.stringify(result.errors)}`)
    assert.match(error.message, pattern)
  }
})

test('材料校验：更新自身时不把旧名字当重名；selfId 之外仍查重', () => {
  const materials = [materialFixture(), materialFixture({ id: 6, name: 'C40' })]
  const self = validateMaterialDraft(
    { name: 'C30', kind: 'concrete', E: '30', nu: '0.2', density: '', alphaT: '' },
    { materials, selfId: 5 },
  )
  assert.deepEqual(self.errors, [])

  const clash = validateMaterialDraft(
    { name: 'C40', kind: 'concrete', E: '30' },
    { materials, selfId: 5 },
  )
  assert.equal(clash.errors[0].field, 'name')
})

test('材料复制：名字加 -副本；空名字有兜底', () => {
  const draft = materialDraftOf(materialFixture())
  assert.equal(copyMaterialDraft(draft).name, 'C30-副本')
  assert.equal(copyMaterialDraft({ ...draft, name: '' }).name, '新材料-副本')
  // 复制不改原草稿。
  assert.equal(draft.name, 'C30')
})

/* ─────────────────────────── 截面 ─────────────────────────── */

test('形状清单：polygon / composite 不可在本对话框编辑，其余按 spec 列出', () => {
  const shapes = [rectSpec(), hSpec(), { kind: 'polygon', label: '任意多边形', params: {}, compute: () => ({}) }, { kind: 'composite', label: '组合截面', params: {}, compute: () => ({}) }]
  assert.deepEqual(
    editableShapes(shapes).map((spec) => spec.kind),
    ['rect', 'h'],
  )
  assert.deepEqual(shapeChoices(shapes), [
    { value: 'rect', label: '矩形' },
    { value: 'h', label: 'H 型钢' },
  ])
  // 注册表形态也接受：只有 list() 的来源都归一成数组。
  assert.deepEqual(editableShapes({ list: () => [rectSpec()] }).map((spec) => spec.kind), ['rect'])
  assert.deepEqual(editableShapes(undefined), [])
  assert.deepEqual(editableShapes({ list: () => { throw new Error('坏注册表') } }), [])
  assert.equal(findShapeSpec(shapes, 'h').label, 'H 型钢')
  assert.equal(findShapeSpec(shapes, 'star'), undefined)
})

test('参数行：完全由 spec.params 生成——矩形 2 行、H 型钢 6 行（含 2 个可选）', () => {
  const rectRows = paramRows(findShapeSpec([rectSpec()], 'rect'), { b: '0.4', h: '0.4' })
  assert.equal(rectRows.length, 2)
  assert.deepEqual(rectRows[0], {
    key: 'b',
    label: '宽',
    unit: 'm',
    required: true,
    description: '截面宽',
    value: '0.4',
  })
  assert.equal(rectRows[1].key, 'h')
  assert.equal(rectRows[1].value, '0.4')

  const hRows = paramRows(findShapeSpec([hSpec()], 'h'), { h: '0.3' })
  assert.equal(hRows.length, 6)
  assert.deepEqual(
    hRows.map((row) => row.key),
    ['h', 'b', 'tw', 'tf', 'bb', 'tb'],
  )
  assert.deepEqual(
    hRows.filter((row) => !row.required).map((row) => row.key),
    ['bb', 'tb'],
  )
  // 没有任何值的参数行显示空串，不是 undefined。
  assert.equal(hRows[1].value, '')
})

test('参数行：切换形状保留同名参数值（矩形 → 箱形式的 H 前两个参数）', () => {
  const asRect = sectionDraftOf({ id: 7, name: '梁', shape: 'rect', params: { b: 0.3, h: 0.6 } })
  const reshaped = reshapeDraftParams(asRect, findShapeSpec([hSpec()], 'h'))
  assert.deepEqual(reshaped, { h: '0.6', b: '0.3', tw: '', tf: '', bb: '', tb: '' })
  // 切回矩形时只保留矩形认识的键，H 的 6 个键不会漏进去。
  const back = reshapeDraftParams({ ...asRect, params: { b: '0.3', h: '0.6', tw: '0.01' } }, findShapeSpec([rectSpec()], 'rect'))
  assert.deepEqual(back, { b: '0.3', h: '0.6' })
})

test('截面校验：矩形 400×400 的预览 A=0.16 / Iu=Iv=2.133e-3（替身公式与真公式同口径）', () => {
  const draft = { name: '400×400', shape: 'rect', params: { b: '0.4', h: '0.4' } }
  const result = validateSectionDraft(draft, { shapes: [rectSpec()] })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values, { name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } })
  assert.equal(result.preview.ok, true)
  const byKey = Object.fromEntries(result.preview.rows.map((row) => [row.key, row]))
  assert.equal(byKey.A.text, '0.16')
  assert.equal(byKey.A.unit, 'm²')
  assert.equal(byKey.Iu.text, '2.133e-3')
  assert.equal(byKey.Iv.text, '2.133e-3')
  assert.equal(byKey.Wu.text, '1.067e-2')
  assert.equal(byKey.WplU.text, '1.6e-2')
  // 替身没给的 Asu/Asv 不出现在预览里（算不出的省略，不填 0）。
  assert.equal(byKey.Asu, undefined)
})

test('截面校验：b ≤ 0 / 缺必填 / 未知参数 都报错且不给 values', () => {
  const cases = [
    [{ b: '0', h: '0.6' }, 'params.b', /参数「宽」必须为正（m）/],
    [{ b: '-0.1', h: '0.6' }, 'params.b', /参数「宽」必须为正/],
    [{ b: '0.3', h: '' }, 'params.h', /参数「高」必填（m）/],
    [{ b: '0.3', h: '0.6', t_w: '0.01' }, 'params.t_w', /没有参数「t_w」/],
  ]
  for (const [params, field, pattern] of cases) {
    const result = validateSectionDraft({ name: '梁', shape: 'rect', params }, { shapes: [rectSpec()] })
    assert.equal(result.values, undefined)
    const error = result.errors.find((item) => item.field === field)
    assert.ok(error, `${JSON.stringify(params)} 应报字段 ${field}`)
    assert.match(error.message, pattern)
    assert.equal(result.preview.ok, false)
  }
})

test('截面校验：compute() 抛错 → 预览带原始中文原因、errors 禁用提交（判断：参数非法不许写文档）', () => {
  const spec = rectSpec(() => {
    throw new Error('h 必须大于 0')
  })
  const result = validateSectionDraft(
    { name: '梁', shape: 'rect', params: { b: '0.3', h: '0.6' } },
    { shapes: [spec] },
  )
  assert.equal(result.values, undefined)
  assert.equal(result.preview.ok, false)
  assert.equal(result.preview.message, 'h 必须大于 0')
  assert.equal(result.errors[0].field, 'params')
  assert.match(result.errors[0].message, /截面参数不成立：h 必须大于 0/)
})

test('截面校验：polygon / composite 明确报"需要额外数据，不能在这里编辑"', () => {
  const shapes = [rectSpec(), { kind: 'polygon', label: '任意多边形', params: { t: { label: '壁厚', unit: 'm', required: false, description: '' } }, compute: () => ({}) }]
  const polygon = validateSectionDraft({ name: '多边形截面', shape: 'polygon', params: {} }, { shapes })
  assert.equal(polygon.values, undefined)
  assert.equal(polygon.errors[0].field, 'shape')
  assert.match(polygon.errors[0].message, /轮廓点列（outline）/)

  const unknown = validateSectionDraft({ name: '星形', shape: 'star', params: {} }, { shapes })
  assert.equal(unknown.errors[0].field, 'shape')
  assert.match(unknown.errors[0].message, /没有可用的参数表/)
})

test('截面校验：框架截面不接受 thickness（提示改用面截面入口）', () => {
  const draft = sectionDraftOf({
    id: 9,
    name: '板 200',
    shape: 'rect',
    params: { b: 0.3, h: 0.3, thickness: 0.2 },
  })
  // 草稿阶段就丢掉 thickness：它属于面截面集合，框架截面没有这个键。
  assert.equal('thickness' in draft.params, false)
  const result = validateSectionDraft(draft, { shapes: [rectSpec()], selfId: 9 })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values, {
    name: '板 200',
    shape: 'rect',
    params: { b: 0.3, h: 0.3 },
  })

  // 显式把 thickness 填进框架草稿：报未知参数并指路（不是静默忽略）。
  const badThickness = validateSectionDraft(
    { name: '板 200', shape: 'rect', params: { b: '0.3', h: '0.3', thickness: '0.2' } },
    { shapes: [rectSpec()], selfId: 9 },
  )
  assert.equal(badThickness.values, undefined)
  assert.equal(badThickness.errors[0].field, 'params.thickness')
  assert.match(badThickness.errors[0].message, /面截面/u)
})

test('截面复制：名字加 -副本；参数是浅拷贝（改副本不影响原草稿）', () => {
  const draft = sectionDraftOf({ id: 7, name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } })
  const copy = copySectionDraft(draft)
  assert.equal(copy.name, '400×400-副本')
  copy.params.b = '0.5'
  assert.equal(draft.params.b, '0.4')
  assert.equal(copySectionDraft({ ...draft, name: '  ' }).name, '新截面-副本')
})

test('新建截面草稿：取第一个可编辑形状，只预置必填参数（空串）', () => {
  const draft = blankSectionDraft([{ kind: 'polygon', label: '任意多边形', params: {}, compute: () => ({}) }, hSpec()])
  assert.equal(draft.shape, 'h')
  assert.deepEqual(draft.params, { h: '', b: '', tw: '', tf: '' })
  assert.deepEqual(blankSectionDraft([]), { name: '', kind: 'frame', shape: '', params: {} })
})

test('新建截面草稿：有 defaultValue 的参数预填成字符串（含可选参数）', () => {
  const specs = defaultedSpecs()
  const rect = blankSectionDraft([specs.rect])
  assert.deepEqual(rect, { name: '', kind: 'frame', shape: 'rect', params: { b: '0.3', h: '0.6' } })

  const h = blankSectionDraft([specs.h])
  // 必填参数全部非空；h 的 bb/tb 是可选参数，但有预填建议（= b / tf）。
  for (const key of ['h', 'b', 'tw', 'tf']) {
    assert.notEqual(h.params[key], '', `必填参数 ${key} 应已预填`)
    assert.equal(Number.isFinite(Number(h.params[key])), true)
  }
  assert.deepEqual(h.params, { h: '0.3', b: '0.3', tw: '0.01', tf: '0.015', bb: '0.3', tb: '0.015' })

  // polygon / composite 需要额外几何，不在可编辑清单里，也不预填任何值。
  assert.deepEqual(blankSectionDraft([specs.polygon, specs.composite]), {
    name: '',
    kind: 'frame',
    shape: '',
    params: {},
  })
})

test('切形状：同名参数保留用户值（矩形→箱形），不同名参数用 defaultValue 预填', () => {
  const specs = defaultedSpecs()
  const asRect = { name: '梁', shape: 'rect', params: { b: '0.4', h: '0.5' } }
  const asBox = reshapeDraftParams(asRect, specs.box)
  // b/h 是两形状同名参数：保留 0.4 / 0.5，而不是回到 box 的 0.3 / 0.3。
  assert.deepEqual(asBox, { b: '0.4', h: '0.5', t: '0.01' })

  // 矩形→圆：旧键不保留（不参与新形状 compute），d 用默认值。
  const asCircle = reshapeDraftParams(asRect, specs.circle)
  assert.deepEqual(asCircle, { d: '0.3' })

  // 圆→矩形：b/h 在圆草稿里缺失 → 用默认值 0.3 / 0.6，而不是空串。
  const backToRect = reshapeDraftParams({ ...asRect, params: { d: '0.3' } }, specs.rect)
  assert.deepEqual(backToRect, { b: '0.3', h: '0.6' })
})

test('切形状：空串算"没填"，回填 defaultValue；非空串即使非法也保留（交给校验）', () => {
  const specs = defaultedSpecs()
  // 用户清空 b 后切形状：空串不应被当成"已填的 0.3 意图不同"。
  assert.deepEqual(reshapeDraftParams({ params: { b: '', h: '0.5' } }, specs.rect), {
    b: '0.3',
    h: '0.5',
  })
  // 用户填了非法值：保留原文，让 validateSectionDraft 报"必须为正"——
  // 预填不能顺手把用户的错误输入改掉。
  assert.deepEqual(reshapeDraftParams({ params: { b: '0', h: '-1' } }, specs.rect), {
    b: '0',
    h: '-1',
  })
})

test('切到 polygon / composite：没有 defaultValue 就不预填（轮廓/分区必须用户给）', () => {
  const specs = defaultedSpecs()
  assert.deepEqual(reshapeDraftParams({ params: { t: '' } }, specs.polygon), { t: '' })
  assert.deepEqual(reshapeDraftParams({ params: {} }, specs.composite), {})
})

test('预填不放宽校验：默认草稿可直接保存，改坏照样红框（必填/正数语义不变）', () => {
  const specs = defaultedSpecs()
  const draft = blankSectionDraft([specs.rect])
  draft.name = '默认矩形'
  const ok = validateSectionDraft(draft, { shapes: [specs.rect] })
  assert.deepEqual(ok.errors, [])
  assert.deepEqual(ok.values, { name: '默认矩形', shape: 'rect', params: { b: 0.3, h: 0.6 } })

  const bad = validateSectionDraft(
    { ...draft, params: { ...draft.params, b: '0' } },
    { shapes: [specs.rect] },
  )
  assert.equal(bad.values, undefined)
  assert.equal(bad.errors[0].field, 'params.b')
  assert.match(bad.errors[0].message, /必须为正/)
})

test('数值格式：小量级用科学计数法，常规量级用 6 位有效数字，非数显示破折号', () => {
  assert.equal(formatSectionValue(0.16), '0.16')
  assert.equal(formatSectionValue(0.0021333333333), '2.133e-3')
  assert.equal(formatSectionValue(0.0106666666), '1.067e-2')
  assert.equal(formatSectionValue(0), '0')
  assert.equal(formatSectionValue(Number.NaN), '—')
  assert.equal(formatSectionValue('0.1'), '—')
})

/* ─────────────────────────── 使用计数 / 库 ─────────────────────────── */

test('使用计数：按 kind 查表；新建/读不到按 0', () => {
  const usage = {
    materials: { 5: 18, 6: 0 },
    frameSections: { 7: 12 },
    surfaceSections: { 60: 2 },
  }
  assert.equal(usageCount(usage, 'material', 5), 18)
  assert.equal(usageCount(usage, 'material', 999), 0)
  // 两类截面各查各的表（ADR-0045）：框架的 12 不能被面截面读到。
  assert.equal(usageCount(usage, 'frame-section', 7), 12)
  assert.equal(usageCount(usage, 'surface-section', 7), 0)
  assert.equal(usageCount(usage, 'surface-section', 60), 2)
  assert.equal(usageCount(undefined, 'frame-section', 7), 0)
  assert.equal(definitionRowLabel({ id: 5, name: 'C30' }, usage, 'material'), 'C30（18）')
  assert.equal(definitionRowLabel({ id: 9 }, usage, 'material'), '#9（0）')
})

test('库选择：按 kind 摊平条目、空库不出现；选择值可解析且畸形不猜', () => {
  const libraries = [
    { kind: 'material', id: 'gb-cn', label: 'GB 材料', version: '2024-11', entries: [{ entryId: 'C30', name: 'C30 混凝土' }] },
    { kind: 'section', id: 'gb-cn', label: 'GB 截面', version: '2024-11', entries: [{ entryId: 'HW300', name: 'HW300×300' }] },
    { kind: 'section', id: 'empty', label: '空库', version: '1', entries: [] },
  ]
  const material = libraryChoices(libraries, 'material')
  assert.deepEqual(material, [
    { value: 'gb-cn\u0000C30', label: 'GB 材料 · C30 混凝土', libraryId: 'gb-cn', entryId: 'C30' },
  ])
  assert.equal(libraryChoices(libraries, 'section').length, 1)
  assert.deepEqual(parseLibraryChoice(material[0].value), { libraryId: 'gb-cn', entryId: 'C30' })
  assert.equal(parseLibraryChoice('gb-cn'), undefined)
  assert.equal(parseLibraryChoice('\u0000C30'), undefined)
  assert.equal(parseLibraryChoice(42), undefined)
})

test('材料草稿：J2 的 fy / H 从 Pa 换成 MPa 显示（P5.2b）', () => {
  const draft = materialDraftOf(
    materialFixture({ kind: 'steel', E: 2.06e11, fy: 355e6, hardening: 2e9 }),
  )
  assert.equal(draft.fy, '355')
  assert.equal(draft.hardening, '2000')
  // 未给时是空串（不强制），不是 0 / NaN。
  const sparse = materialDraftOf(materialFixture({ fy: undefined, hardening: undefined }))
  assert.equal(sparse.fy, '')
  assert.equal(sparse.hardening, '')
})

test('材料校验：fy / H 留空不强制；填了必须合法且换算成 Pa（P5.2b）', () => {
  const base = { name: 'Q355', kind: 'steel', E: '206', nu: '0.3', density: '7850', alphaT: '' }

  // 都留空：普通弹性材料合法，values 里没有这两个键。
  const none = validateMaterialDraft({ ...base, fy: '', hardening: '' })
  assert.deepEqual(none.errors, [])
  assert.equal('fy' in none.values, false)
  assert.equal('hardening' in none.values, false)

  // 填了：MPa → Pa；H = 0 合法（理想塑性）。
  const filled = validateMaterialDraft({ ...base, fy: '355', hardening: '0' })
  assert.deepEqual(filled.errors, [])
  assert.equal(filled.values.fy, 355e6)
  assert.equal(filled.values.hardening, 0)

  const badFy = validateMaterialDraft({ ...base, fy: '-1', hardening: '' })
  assert.equal(badFy.values, undefined)
  assert.match(badFy.errors.find((error) => error.field === 'fy').message, /屈服强度 fy/)
  const badH = validateMaterialDraft({ ...base, fy: '355', hardening: '-1' })
  assert.equal(badH.values, undefined)
  assert.match(badH.errors.find((error) => error.field === 'hardening').message, /硬化模量 H/)
  // H 允许 0，但负值 / 非数不行。
  assert.equal(validateMaterialDraft({ ...base, fy: '355', hardening: 'abc' }).values, undefined)
})
