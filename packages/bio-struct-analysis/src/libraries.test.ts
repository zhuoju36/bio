import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LIBRARY_KINDS,
  LibraryRegistryImpl,
  SECTION_SHAPES,
  materialFromLibrary,
  sameMaterialPhysics,
  sameSectionDefinition,
  sectionFromLibrary,
} from './libraries.ts'
import type {
  LibrarySpec,
  MaterialLibraryEntry,
  SectionGeometry,
  SectionLibraryEntry,
  SectionSnapshot,
} from './libraries.ts'

/**
 * 材料/截面库契约的决策点（ADR-0019）：
 *
 *  - 导入即快照：转换函数**复制**物理量，库之后的修改不得影响已生成的文档实体；
 *  - 库条目不带规范强度，带了就显式拒绝（不静默丢）；
 *  - `origin` 记录库 id/版本/条目，只用于溯源与去重；
 *  - 注册表按 `kind + id` 去重、可注销、list 按登记顺序，
 *    材料库与截面库各自命名空间。
 */

/**
 * 取截面定义的**几何部分**（`sameSectionDefinition` 的比较口径）。
 *
 * 测试夹具是完整 `FrameSectionDef`（带 name/id/origin 与可选字段），而比较函数只吃
 * `SectionGeometry`。在 exactOptionalPropertyTypes 下，把"带可选属性的对象展开"
 * 直接传给参数会因 `T | undefined` 而报错；这个 helper 逐字段挑出几何量，
 * 既让类型成立，也把"改名不影响去重"的测试意图写清楚。
 */
function geometryOf(section: {
  readonly shape: SectionGeometry['shape']
  readonly params: Readonly<Record<string, number>>
  readonly properties?: SectionGeometry['properties'] | undefined
  readonly principalAngle?: number | undefined
  readonly outline?: SectionGeometry['outline'] | undefined
}): SectionGeometry {
  return {
    shape: section.shape,
    params: section.params,
    ...(section.properties === undefined
      ? {}
      : { properties: section.properties }),
    ...(section.principalAngle === undefined ? {} : { principalAngle: section.principalAngle }),
    ...(section.outline === undefined ? {} : { outline: section.outline }),
  }
}

/* ─────────────────────────── 夹具 ─────────────────────────── */

const MATERIAL_ENTRY: MaterialLibraryEntry = {
  entryId: 'C30',
  name: 'C30 混凝土',
  kind: 'concrete',
  E: 3.0e10,
  nu: 0.2,
  density: 2500,
  alphaT: 1.0e-5,
}

const SECTION_ENTRY: SectionLibraryEntry = {
  entryId: 'HW300x300',
  name: 'HW300×300 H 型钢',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
  properties: { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 7.65e-7 },
}

/** 一个条目列表 + get 形成的库；`entries` 返回的是同一批对象（模拟真实库共享数据）。 */
function materialLibrary(
  entries: readonly MaterialLibraryEntry[] = [MATERIAL_ENTRY],
  overrides: Partial<Pick<LibrarySpec<'material'>, 'id' | 'label' | 'version'>> = {},
): LibrarySpec<'material'> {
  return {
    id: 'gb-cn',
    label: 'GB 常用材料',
    kind: 'material',
    version: '2024-11',
    list: () => entries,
    get: (entryId) => entries.find((entry) => entry.entryId === entryId),
    ...overrides,
  }
}

function sectionLibrary(
  entries: readonly SectionLibraryEntry[] = [SECTION_ENTRY],
  overrides: Partial<Pick<LibrarySpec<'section'>, 'id' | 'label' | 'version'>> = {},
): LibrarySpec<'section'> {
  return {
    id: 'gb-cn',
    label: 'GB 常用截面',
    kind: 'section',
    version: '2024-11',
    list: () => entries,
    get: (entryId) => entries.find((entry) => entry.entryId === entryId),
    ...overrides,
  }
}

/* ─────────────────────── 材料：导入即快照 ─────────────────────── */

test('materialFromLibrary：物理量全量复制，origin 记录库 id / 版本 / 条目', () => {
  const library = materialLibrary()
  const definition = materialFromLibrary(library, MATERIAL_ENTRY)

  assert.equal(definition.name, 'C30', '文档实体名取 entryId（稳定标识），不是库显示名')
  assert.equal(definition.kind, 'concrete')
  assert.equal(definition.E, 3.0e10)
  assert.equal(definition.nu, 0.2)
  assert.equal(definition.density, 2500)
  assert.equal(definition.alphaT, 1.0e-5)
  assert.deepEqual(definition.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'C30',
  })
  assert.equal('id' in definition, false, 'id 由文档发号，转换函数不产生')
})

test('导入后的实体名取 entryId：库显示名只留给选择列表（ADR-0019 裁决）', () => {
  const material = materialFromLibrary(materialLibrary(), MATERIAL_ENTRY)
  const section = sectionFromLibrary(sectionLibrary(), SECTION_ENTRY)

  // 库条目的显示名保持原样（选择器要好看），但文档实体名必须是稳定标识：
  // 规范插件短期按 MaterialDef.name 认牌号，名字可改会让语义匹配静默失效。
  assert.equal(MATERIAL_ENTRY.name, 'C30 混凝土')
  assert.equal(SECTION_ENTRY.name, 'HW300×300 H 型钢')
  assert.equal(material.name, 'C30')
  assert.equal(section.name, 'HW300x300')
  assert.equal(
    material.origin.kind === 'library' ? material.origin.entryId : undefined,
    material.name,
    'origin.entryId 与实体名同值：溯源与去重读的是同一个标识',
  )
})

test('materialFromLibrary：没给的可选物理量不写进定义（不出现 undefined 键）', () => {
  const bare: MaterialLibraryEntry = { entryId: 'Q235', name: 'Q235', kind: 'steel', E: 2.06e11 }
  const definition = materialFromLibrary(materialLibrary([bare]), bare)

  assert.deepEqual(Object.keys(definition).sort(), ['E', 'kind', 'name', 'origin'])
  assert.equal(definition.nu, undefined)
})

test('materialFromLibrary：改库条目/库版本后，已生成的 MaterialDef 完全不变', () => {
  const entry: MaterialLibraryEntry = { ...MATERIAL_ENTRY }
  const library = materialLibrary([entry])
  const definition = materialFromLibrary(library, entry)
  const before = JSON.stringify(definition)

  // 模拟"库升级"：同一个库对象把版本与 E 都改了。
  // 断言说明：库/条目在类型上是 readonly 的，这里刻意用可变别名模拟外部插件改数据。
  const mutableEntry = entry as { E: number; nu?: number }
  mutableEntry.E = 9.9e10
  mutableEntry.nu = 0.45
  const mutableLibrary = library as { version: string; label: string }
  mutableLibrary.version = '2099-01'

  assert.equal(JSON.stringify(definition), before, '已导入的定义是快照，不跟着库变')
  assert.equal(definition.E, 3.0e10)
  assert.equal(definition.origin.kind, 'library')
  assert.equal(
    definition.origin.kind === 'library' ? definition.origin.libraryVersion : undefined,
    '2024-11',
    '原版本必须留在 origin 里，否则回答不了"这份数据从哪版库来"',
  )
})

test('materialFromLibrary：条目带规范强度字段时显式拒绝，而不是悄悄丢掉', () => {
  const withStrength = {
    ...MATERIAL_ENTRY,
    fck: 20.1e6,
    fy: 235e6,
  } as unknown as MaterialLibraryEntry

  assert.throws(
    () => materialFromLibrary(materialLibrary(), withStrength),
    (error: unknown) =>
      error instanceof Error &&
      /不得携带规范强度字段（fck \/ fy）/u.test(error.message) &&
      /ADR-0019/u.test(error.message),
  )
})

test('materialFromLibrary：非法物理量一次列全（E / nu / density / alphaT / kind / entryId）', () => {
  const broken = {
    entryId: '',
    name: '',
    kind: 'wood',
    E: Number.NaN,
    nu: 0.6,
    density: -1,
    alphaT: 0,
  } as unknown as MaterialLibraryEntry

  assert.throws(
    () => materialFromLibrary(materialLibrary(), broken),
    (error: unknown) => {
      if (!(error instanceof Error)) return false
      for (const fragment of ['entryId', 'name', 'kind', 'E', 'nu', 'density', 'alphaT']) {
        if (!error.message.includes(fragment)) return false
      }
      // 消息必须指明来源库与条目，库作者才知道去改哪一条。
      return error.message.includes('gb-cn') && error.message.includes('2024-11')
    },
  )
})

test('materialFromLibrary：拿截面库/材料条目错配时显式失败', () => {
  // 断言说明：运行时把截面库当材料库传进来（JS 插件的常见错误），
  // 类型系统拦不住，所以转换入口必须自己挡。
  const wrongLibrary = sectionLibrary() as unknown as LibrarySpec<'material'>
  assert.throws(
    () => materialFromLibrary(wrongLibrary, MATERIAL_ENTRY),
    /materialFromLibrary 只能转换材料库/u,
  )
})

test('sameMaterialPhysics：只比物理量，name 不影响；E 改变则不同', () => {
  const base = materialFromLibrary(materialLibrary(), MATERIAL_ENTRY)
  const renamed = { ...base, name: 'C30（改名）' }
  const stronger = { ...base, E: base.E * 1.1 }

  assert.equal(sameMaterialPhysics(base, renamed), true)
  assert.equal(sameMaterialPhysics(base, stronger), false)
})

/* ─────────────────────── 截面：导入即快照 ─────────────────────── */

test('sectionFromLibrary：shape / params / properties 全量复制，origin 正确', () => {
  const definition = sectionFromLibrary(sectionLibrary(), SECTION_ENTRY)

  assert.equal(definition.name, 'HW300x300', '截面实体名同样取 entryId')
  assert.equal(definition.shape, 'h')
  assert.deepEqual(definition.params, SECTION_ENTRY.params)
  assert.deepEqual(definition.properties, SECTION_ENTRY.properties)
  assert.deepEqual(definition.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'HW300x300',
  })
  assert.equal('id' in definition, false)
})

test('sectionFromLibrary：params / properties 是复制，改库条目不影响已生成的 FrameSectionDef', () => {
  const entry: SectionLibraryEntry = {
    ...SECTION_ENTRY,
    params: { ...SECTION_ENTRY.params },
    ...(SECTION_ENTRY.properties === undefined ? {} : { properties: SECTION_ENTRY.properties }),
  }
  const definition = sectionFromLibrary(sectionLibrary([entry]), entry)

  // 断言说明：模拟库插件原地改自己的共享参数对象（类型上 readonly，运行时可变）。
  const mutableParams = entry.params as Record<string, number>
  const mutableProperties = entry.properties as unknown as Record<string, number>
  mutableParams['h'] = 9
  mutableProperties['A'] = 9

  assert.equal(definition.params['h'], 0.3, '截面参数必须是复制，不是与库共享对象')
  assert.equal(definition.properties?.['A'], 0.0117)
})

test('sectionFromLibrary：形状参数齐全即可导入，库条目不再必须写死 properties', () => {
  // 库条目只给 params，特性由派生层按形状公式算（section-shapes.ts）。
  const noProperties: SectionLibraryEntry = {
    entryId: 'HW200x200',
    name: 'HW200×200',
    shape: 'h',
    params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 },
  }
  const definition = sectionFromLibrary(sectionLibrary([noProperties]), noProperties)
  assert.equal(definition.properties, undefined, '没给 properties 就不要凭空造一份')
  assert.deepEqual(definition.params, { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 })

  // 缺必需参数仍然显式拒绝：导入一条派生层算不出来的截面没有意义。
  const missing = {
    entryId: 'HW',
    name: '缺腹板厚',
    shape: 'h',
    params: { h: 0.2, b: 0.2, tf: 0.012 },
  } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([missing]), missing),
    (error: unknown) =>
      error instanceof Error && /必需参数缺失或不是正数/u.test(error.message) && /tw/u.test(error.message),
  )

  // 拼错的参数键也显式拒绝（拼错的键会被公式忽略，不如导入时点名）。
  const typo = {
    entryId: 'HW',
    name: '拼错键',
    shape: 'h',
    params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012, web: 0.008 },
  } as unknown as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([typo]), typo),
    /不认识这些参数键/u,
  )
})

test('sectionFromLibrary：rect 缺 b/h、特性不全、参数非正都显式拒绝', () => {
  const rectMissingHeight = {
    entryId: 'RECT',
    name: '矩形',
    shape: 'rect',
    params: { b: 0.3 },
  } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([rectMissingHeight]), rectMissingHeight),
    (error: unknown) =>
      error instanceof Error &&
      /必需参数缺失或不是正数/u.test(error.message) &&
      /h（高）/u.test(error.message) &&
      // 已经给了的 b 不该被列进"缺失"里。
      !/b（宽）/u.test(error.message),
  )

  const badProperties = {
    ...SECTION_ENTRY,
    properties: { A: 0.01, Iu: -1, Iv: 0, J: Number.NaN },
  } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([badProperties]), badProperties),
    (error: unknown) =>
      error instanceof Error &&
      /properties 中 Iu \/ Iv \/ J 缺失或不是正数/u.test(error.message) &&
      /必须齐全且 > 0/u.test(error.message),
  )

  const negativeParam = {
    ...SECTION_ENTRY,
    params: { h: -0.3, b: 0.3, tw: 0.01, tf: 0.015 },
  } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([negativeParam]), negativeParam),
    /params 的每个值都必须是正的有限数值/u,
  )
})

test('sectionFromLibrary：未知形状显式拒绝（形状枚举来自运行时清单）', () => {
  assert.deepEqual(
    [...SECTION_SHAPES].sort(),
    ['angle', 'box', 'channel', 'circle', 'h', 'polygon', 'rect', 'ring', 'tee', 'zed'],
    '形状清单必须与 document.ts 的 SectionShape 一致',
  )

  const unknownShape = {
    ...SECTION_ENTRY,
    shape: 'I-beam',
  } as unknown as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([unknownShape]), unknownShape),
    /shape 必须是/u,
  )
})

test('sectionFromLibrary：composite 一律拒绝（库条目没有 parts，导入会是空壳）', () => {
  const compositeEntry = {
    entryId: 'CFST-400',
    name: '组合截面',
    shape: 'composite',
    params: {},
  } as unknown as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([compositeEntry]), compositeEntry),
    (error: unknown) =>
      error instanceof Error &&
      /组合截面不能来自截面库/u.test(error.message) &&
      /parts/u.test(error.message) &&
      /FrameSectionDef/u.test(error.message),
  )
})

test('sameSectionDefinition：参数键集合/数值变化都算不同，name 不影响', () => {
  const base = sectionFromLibrary(sectionLibrary(), SECTION_ENTRY)
  const renamed = { ...base, name: '改名' }
  const wider = { ...base, params: { ...base.params, b: 0.31 } }
  const extraKey = { ...base, params: { ...base.params, extra: 1 } }
  // J 参与比较：只改 J（其余几何量相同）也算不同定义。
  const differentJ = { ...base, properties: { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 1e-9 } }

  assert.equal(sameSectionDefinition(geometryOf(base), geometryOf(renamed)), true)
  assert.equal(sameSectionDefinition(geometryOf(base), geometryOf(wider)), false)
  assert.equal(sameSectionDefinition(geometryOf(base), geometryOf(extraKey)), false)
  assert.equal(sameSectionDefinition(geometryOf(base), geometryOf(differentJ)), false)
})

test('sameSectionDefinition：只有 WplU/WplV 不同的截面条目不算重复', () => {
  // Wpl 是验算要用的几何量（M_p = W_pl·f_y），不进刚度矩阵，但仍然影响设计结论：
  // 两条只差 Wpl 的条目去重成一条会让后导入的那条静默丢掉自己的塑性模量。
  const baseProperties = { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 7.65e-7 }
  const firstEntry: SectionLibraryEntry = {
    ...SECTION_ENTRY,
    properties: { ...baseProperties, WplU: 1.5e-3, WplV: 6.8e-4 },
  }
  const otherWpl: SectionLibraryEntry = {
    ...SECTION_ENTRY,
    entryId: 'HW300x300-b',
    properties: { ...baseProperties, WplU: 1.6e-3, WplV: 6.8e-4 },
  }
  const first = sectionFromLibrary(sectionLibrary([firstEntry]), firstEntry)
  const second = sectionFromLibrary(sectionLibrary([otherWpl]), otherWpl)

  // 仅 WplU 不同 → 不同定义（此前 SECTION_PROPERTY_KEYS 漏了 Wpl，会误判为重复）。
  assert.equal(sameSectionDefinition(geometryOf(first), geometryOf(second)), false)
  // 一条有 Wpl、一条没有 → 同样算不同定义。
  assert.equal(
    sameSectionDefinition(
      sectionFromLibrary(sectionLibrary(), SECTION_ENTRY),
      first,
    ),
    false,
  )
  // Wpl 完全相同的两条（只改了显示名）仍是同一截面定义，去重照常生效。
  const renamedFirst = { ...first, name: '改名' }
  assert.equal(sameSectionDefinition(geometryOf(first), geometryOf(renamedFirst)), true)
})

test('sectionFromLibrary：畸形 WplU/WplV 显式拒绝（0 / 负数 / NaN）', () => {
  const badWpl = [
    { key: 'WplU', value: 0 },
    { key: 'WplV', value: -1 },
    { key: 'WplU', value: Number.NaN },
  ] as const
  for (const { key, value } of badWpl) {
    const entry = {
      ...SECTION_ENTRY,
      properties: {
        A: 0.0117,
        Iu: 1.9933e-4,
        Iv: 6.752e-5,
        J: 7.65e-7,
        [key]: value,
      },
    } as SectionLibraryEntry
    assert.throws(
      () => sectionFromLibrary(sectionLibrary([entry]), entry),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(key) &&
        /给出时必须为正的有限数值/u.test(error.message),
      `${key}=${String(value)} 必须在导入时被点名拒绝，而不是等到验算才暴露`,
    )
  }
})

test('sameSectionDefinition：只有 h（温度梯度用的截面高度）不同的截面不算重复', () => {
  // h 不进刚度矩阵，却决定温度梯度的自由曲率 κ = −α·ΔT/h：
  // 同一截面高 300 mm 与高 600 mm，热弯矩差一倍。去重必须区分它们，
  // 否则后导入的那条会静默丢掉自己的截面高度。
  const baseProperties = { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 7.65e-7 }
  const shortEntry: SectionLibraryEntry = {
    ...SECTION_ENTRY,
    properties: { ...baseProperties, h: 0.3 },
  }
  const tallEntry: SectionLibraryEntry = {
    ...SECTION_ENTRY,
    entryId: 'HW300x300-tall',
    properties: { ...baseProperties, h: 0.6 },
  }
  const short = sectionFromLibrary(sectionLibrary([shortEntry]), shortEntry)
  const tall = sectionFromLibrary(sectionLibrary([tallEntry]), tallEntry)

  assert.equal(short.properties?.h, 0.3)
  assert.equal(tall.properties?.h, 0.6)
  // 此前 SECTION_PROPERTY_KEYS 漏了 h，这里会被误判为重复。
  assert.equal(sameSectionDefinition(geometryOf(short), geometryOf(tall)), false)
  // 一条显式给了 h、一条没给（形状参数能算高度）也算不同定义。
  assert.equal(
    sameSectionDefinition(geometryOf(short), geometryOf(sectionFromLibrary(sectionLibrary(), SECTION_ENTRY))),
    false,
  )
  // h 相同、只有显示名不同 → 仍是同一条截面定义，去重照常生效。
  const renamedShort = { ...short, name: '改名' }
  assert.equal(sameSectionDefinition(geometryOf(short), geometryOf(renamedShort)), true)
})

test('sectionFromLibrary：畸形 h（0 / 负数 / NaN / Infinity）显式拒绝', () => {
  for (const value of [0, -0.3, Number.NaN, Number.POSITIVE_INFINITY]) {
    const entry = {
      ...SECTION_ENTRY,
      properties: {
        A: 0.0117,
        Iu: 1.9933e-4,
        Iv: 6.752e-5,
        J: 7.65e-7,
        h: value,
      },
    } as SectionLibraryEntry
    assert.throws(
      () => sectionFromLibrary(sectionLibrary([entry]), entry),
      (error: unknown) =>
        error instanceof Error &&
        /properties 中 h/u.test(error.message) &&
        /正的有限数值/u.test(error.message),
      `h=${String(value)} 必须在导入时被点名拒绝：0 会让 κ 发散，负值会让热曲率反向`,
    )
  }
})

test('sectionFromLibrary：principalAngle 与 outline 一并复制，且参与 sameSectionDefinition 比较', () => {
  const zedEntry: SectionLibraryEntry = {
    entryId: 'Z200x70x2.5',
    name: 'Z 形',
    shape: 'zed',
    params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 },
    principalAngle: -0.24300774453482768,
    outline: [
      [0, 0],
      [1, 0],
      [1, 1],
    ],
  }
  const zed = sectionFromLibrary(sectionLibrary([zedEntry]), zedEntry)
  assert.equal(zed.principalAngle, -0.24300774453482768)
  assert.deepEqual(zed.outline, [
    [0, 0],
    [1, 0],
    [1, 1],
  ])

  // 主轴转角与轮廓都影响求解结果，改任何一个都必须算"不同定义"——
  // 漏比会让"手工改过主轴角/轮廓"被误判成没改过，导入去重就失效了。
  assert.equal(sameSectionDefinition(geometryOf(zed), geometryOf({ ...zed, principalAngle: 0 })), false)
  assert.equal(
    sameSectionDefinition(zed, {
      ...zed,
      outline: [
        [0, 0],
        [1, 0],
        [2, 1],
      ],
    }),
    false,
  )
  // "有一个给了轮廓、另一个没给"同样算不同定义。
  const { outline: _outline, ...withoutOutline } = zed
  assert.equal(sameSectionDefinition(geometryOf(zed), geometryOf(withoutOutline)), false)
})

test('sectionFromLibrary：principalAngle 越界与多边形缺轮廓都显式拒绝', () => {
  const badAngle = { ...SECTION_ENTRY, principalAngle: 2 } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([badAngle]), badAngle),
    (error: unknown) =>
      error instanceof Error && /principalAngle/u.test(error.message) && /\(−π\/2, π\/2\]/u.test(error.message),
  )

  const polygonNoOutline = {
    entryId: 'PG',
    name: '多边形',
    shape: 'polygon',
    params: {},
  } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary([polygonNoOutline]), polygonNoOutline),
    /至少 3 个轮廓点/u,
  )

  const polygonEntry: SectionLibraryEntry = {
    entryId: 'PG',
    name: '多边形',
    shape: 'polygon',
    params: {/* 无参数：点列在 outline */},
    outline: [
      [0, 0],
      [0.2, 0],
      [0.2, 0.3],
      [0, 0.3],
    ],
  }
  const definition = sectionFromLibrary(sectionLibrary([polygonEntry]), polygonEntry)
  assert.deepEqual(definition.outline, [
    [0, 0],
    [0.2, 0],
    [0.2, 0.3],
    [0, 0.3],
  ])
})

/* ─────────────────────── 注册表 ─────────────────────── */

test('LibraryRegistry：list 按登记顺序，可按 kind 过滤；注销后移除', () => {
  const registry = new LibraryRegistryImpl()
  const materials = materialLibrary()
  const sections = sectionLibrary()

  const disposeMaterial = registry.register(materials)
  registry.register(sections)

  assert.deepEqual(
    registry.list().map((library) => [library.kind, library.id]),
    [
      ['material', 'gb-cn'],
      ['section', 'gb-cn'],
    ],
  )
  assert.deepEqual(
    registry.list('material').map((library) => library.kind),
    ['material'],
  )
  assert.equal(registry.has('gb-cn', 'material'), true)
  assert.equal(registry.has('gb-cn', 'section'), true)
  assert.equal(registry.has('gb-en', 'material'), false)

  disposeMaterial()
  assert.deepEqual(
    registry.list().map((library) => library.kind),
    ['section'],
  )
  assert.equal(registry.get('gb-cn', 'material'), undefined)
})

test('LibraryRegistry：同 kind 同 id 重复登记抛错；同 id 不同 kind 可并存', () => {
  const registry = new LibraryRegistryImpl()
  registry.register(materialLibrary())

  assert.throws(
    () => registry.register(materialLibrary()),
    /库已登记：材料库 "gb-cn"/u,
  )

  // 材料库与截面库各自命名空间：同一个 id 不冲突。
  registry.register(sectionLibrary())
  assert.equal(registry.list().length, 2)
})

test('LibraryRegistry：不指定 kind 而两个命名空间同 id 时，get 显式失败而不是随便返回', () => {
  const registry = new LibraryRegistryImpl()
  registry.register(materialLibrary())
  registry.register(sectionLibrary())

  assert.throws(() => registry.get('gb-cn'), /在多个命名空间下都有登记/u)
  assert.equal(registry.get('gb-cn', 'material')?.label, 'GB 常用材料')
  assert.equal(registry.get('gb-cn', 'section')?.label, 'GB 常用截面')
  assert.equal(registry.get('gb-en'), undefined)
})

test('LibraryRegistry：注销幂等，且旧句柄不会删掉同 id 的新库', () => {
  const registry = new LibraryRegistryImpl()
  const first = materialLibrary([], { version: 'A' })
  const disposeFirst = registry.register(first)
  disposeFirst()
  disposeFirst() // 幂等：重复释放不得抛错
  assert.equal(registry.has('gb-cn', 'material'), false)

  const second = materialLibrary([], { version: 'B' })
  registry.register(second)
  disposeFirst() // 旧句柄再释放：必须认准登记的实例，不能把新库删掉
  assert.equal(registry.get('gb-cn', 'material')?.version, 'B')
})

test('LibraryRegistry：形状不合法的库在装配期显式失败', () => {
  const registry = new LibraryRegistryImpl()

  assert.throws(
    () => registry.register({ id: 'x', label: 'x', kind: 'material', version: 'v' } as unknown as LibrarySpec),
    (error: unknown) =>
      error instanceof Error &&
      /不符合 LibrarySpec 契约/u.test(error.message) &&
      /list\(\) 必须是函数/u.test(error.message) &&
      /get\(entryId\) 必须是函数/u.test(error.message),
  )

  assert.throws(
    () =>
      registry.register({
        id: '',
        label: 'x',
        kind: 'material',
        version: '',
        list: () => [],
        get: () => undefined,
      } as unknown as LibrarySpec),
    /id 必须是非空字符串/u,
  )

  assert.throws(
    () => registry.register({ list: () => [], get: () => undefined } as unknown as LibrarySpec),
    /kind 必须是 material \/ section/u,
  )
})

test('LIBRARY_KINDS 与库种类的运行时清单一致', () => {
  assert.deepEqual([...LIBRARY_KINDS], ['material', 'section'])
})
