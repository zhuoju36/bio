import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LIBRARY_KINDS,
  LibraryRegistryImpl,
  materialFromLibrary,
  materialLibraryEntryProblems,
  materialToLibraryEntry,
  sameMaterialPhysics,
  sameSectionDefinition,
  sectionFromLibrary,
  sectionLibraryEntryProblems,
  sectionToLibraryEntry,
} from './libraries.ts'
import type {
  LibrarySpec,
  MaterialLibraryEntry,
  SectionLibraryEntry,
} from './libraries.ts'
import type { StructMaterial } from './document.ts'

/**
 * v8 材料 / 截面库契约（ADR-0019 + ADR-0059 P1-F）：
 *
 *  - 材料条目是 v8 材料对象快照：`grade / elastic(E kPa, density kN/m³) / design`；
 *  - 截面条目是 v8 截面快照：`parts[]` + `composite`，part 用材料**名**引用材料；
 *  - 导入即快照：转换函数复制物理量与几何，写 `origin`，库之后的修改不影响文档；
 *  - 材料名缺失 / 同名冲突 / role 与 kind 不匹配 / polygon 都显式失败；
 *  - 注册表按 `kind + id` 去重、可注销、list 按登记顺序。
 *
 * 快照 → 文档 → 再导出（{@link materialToLibraryEntry} /
 * {@link sectionToLibraryEntry}）必须逐字段一致。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const C30: MaterialLibraryEntry = {
  entryId: 'C30',
  name: 'C30 混凝土',
  kind: 'concrete',
  grade: 'C30',
  elastic: { E: 3.0e7, nu: 0.2, density: 25, alpha: 1.0e-5 },
}

const Q355: MaterialLibraryEntry = {
  entryId: 'Q355',
  name: 'Q355 钢材',
  kind: 'steel',
  grade: 'Q355',
  elastic: { E: 2.06e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 },
}

const HW300: SectionLibraryEntry = {
  entryId: 'HW300x300',
  name: 'HW300x300',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'steel',
      material: 'Q355',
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

const CFST: SectionLibraryEntry = {
  entryId: 'CFST400',
  name: 'CFST400',
  kind: 'composite',
  composite: { type: 'CFST', referenceMaterial: 'C30' },
  parts: [
    {
      id: 'part-1',
      role: 'tube',
      material: 'Q355',
      shape: 'circle-tube',
      outer: 0.4,
      thickness: 0.012,
    },
    {
      id: 'part-2',
      role: 'concrete',
      material: 'C30',
      shape: 'circle',
      diameter: 0.376,
    },
  ],
}

/** 文档里的材料实体：库快照 + 文档分配的 id。 */
const DOC_MATERIALS: readonly StructMaterial[] = [
  { ...materialFromLibrary(materialLibrary(), C30), id: 'mat-1' },
  { ...materialFromLibrary(materialLibrary(), Q355), id: 'mat-2' },
]

function materialLibrary(
  entries: readonly MaterialLibraryEntry[] = [C30, Q355],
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
  entries: readonly SectionLibraryEntry[] = [HW300, CFST],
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

test('materialFromLibrary：v8 材料对象全量复制（grade / elastic / design / constitutive）+ origin', () => {
  const entry: MaterialLibraryEntry = {
    ...C30,
    design: { fc: 1.43e4, ft: 1.43e3 },
    constitutive: { kind: 'elastic' },
    color: '#888888',
  }
  const definition = materialFromLibrary(materialLibrary([entry]), entry)

  assert.equal(definition.name, 'C30', '文档实体名取 entryId（稳定标识），不是库显示名')
  assert.equal(definition.kind, 'concrete')
  assert.equal(definition.grade, 'C30')
  assert.deepEqual(definition.elastic, { E: 3.0e7, nu: 0.2, density: 25, alpha: 1.0e-5 })
  assert.deepEqual(definition.design, { fc: 1.43e4, ft: 1.43e3 })
  assert.deepEqual(definition.constitutive, { kind: 'elastic' })
  assert.equal(definition.color, '#888888')
  assert.deepEqual(definition.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'C30',
  })
  assert.equal('id' in definition, false, 'id 由文档发号，转换函数不产生')
})

test('materialFromLibrary：elastic / design 是复制，改库条目不影响已生成的文档实体', () => {
  const entry: MaterialLibraryEntry = {
    ...C30,
    elastic: { ...C30.elastic },
    design: { fy: 3.55e5 },
    constitutive: { kind: 'elastic', params: { hardening: 1e6 } },
  }
  const definition = materialFromLibrary(materialLibrary([entry]), entry)
  const before = JSON.stringify(definition)

  // 断言说明：模拟库插件原地改自己的共享对象（类型上 readonly，运行时可变）。
  const mutableElastic = entry.elastic as { E: number }
  mutableElastic.E = 9.9e9
  const mutableDesign = entry.design as { fy?: number }
  mutableDesign.fy = 1
  const mutableParams = entry.constitutive?.params as Record<string, number>
  mutableParams['hardening'] = 2

  assert.equal(JSON.stringify(definition), before, '已导入的定义是快照，不跟着库变')
  assert.equal(definition.elastic.E, 3.0e7)
})

test('materialFromLibrary：v6 顶层强度字段显式拒绝；v8 design 允许', () => {
  const withFlatStrength = { ...C30, fck: 20.1e6, fy: 235e6 } as unknown as MaterialLibraryEntry
  assert.throws(
    () => materialFromLibrary(materialLibrary(), withFlatStrength),
    (error: unknown) =>
      error instanceof Error &&
      /不得在顶层携带 v6 规范强度字段（fck \/ fy）/u.test(error.message),
  )

  // v8 的强度字段在 material.design 里，是材料对象的一部分，导入时原样快照。
  const designEntry: MaterialLibraryEntry = { ...C30, design: { fcu: 3.0e4 } }
  assert.deepEqual(materialFromLibrary(materialLibrary(), designEntry).design, { fcu: 3.0e4 })
})

test('materialFromLibrary：木材顺纹设计强度（ft0 / fc0 / fm / fv）随 design 快照并可往返', () => {
  const entry: MaterialLibraryEntry = {
    entryId: 'TC17',
    name: 'TC17 木材',
    kind: 'timber',
    grade: 'TC17',
    elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 },
    design: { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3 },
  }
  const snapshot = materialFromLibrary(materialLibrary([entry]), entry)
  assert.equal(snapshot.kind, 'timber')
  assert.deepEqual(snapshot.design, { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3 })

  const documentMaterial: StructMaterial = { ...snapshot, id: 'mat-timber' }
  assert.deepEqual(materialToLibraryEntry(documentMaterial).design, {
    ft0: 10e3,
    fc0: 16e3,
    fm: 17e3,
    fv: 1.7e3,
  })
  assert.deepEqual(
    materialLibraryEntryProblems(entry),
    [],
    'timber 种类与顺纹设计强度必须被库契约接受',
  )
})

test('materialFromLibrary：非法字段一次列全（entryId / name / kind / grade / E / nu / density / alpha）', () => {
  const broken = {
    entryId: '',
    name: '',
    kind: 'wood',
    grade: '',
    elastic: { E: Number.NaN, nu: 0.6, density: -1, alpha: 0 },
  } as unknown as MaterialLibraryEntry
  const problems = materialLibraryEntryProblems(broken)
  for (const fragment of ['entryId', 'name', 'kind', 'grade', 'elastic.E', 'elastic.nu', 'elastic.density', 'elastic.alpha']) {
    assert.ok(
      problems.some((problem) => problem.includes(fragment)),
      `问题清单必须点名 ${fragment}：${problems.join(' | ')}`,
    )
  }
  assert.throws(
    () => materialFromLibrary(materialLibrary(), broken),
    (error: unknown) =>
      error instanceof Error && error.message.includes('gb-cn') && error.message.includes('2024-11'),
  )
})

test('materialFromLibrary：拿截面库 / 材料条目错配时显式失败', () => {
  const wrongLibrary = sectionLibrary() as unknown as LibrarySpec<'material'>
  assert.throws(
    () => materialFromLibrary(wrongLibrary, C30),
    /materialFromLibrary 只能转换材料库/u,
  )
})

test('materialToLibraryEntry：快照 → 文档 → 再导出逐字段一致', () => {
  const entry: MaterialLibraryEntry = {
    ...Q355,
    design: { fy: 3.55e5, fu: 4.7e5 },
    constitutive: { kind: 'elastic', params: { hardening: 2e6 } },
    color: '#123456',
  }
  const snapshot = materialFromLibrary(materialLibrary([entry]), entry)
  const documentMaterial: StructMaterial = { ...snapshot, id: 'mat-9' }
  const exported = materialToLibraryEntry(documentMaterial)

  // 显示名 `name` 在文档里不存（实体名只有稳定标识），导出取实体名；
  // 往返夹具因此让显示名 = entryId，其余字段逐项比较。
  assert.equal(exported.entryId, entry.entryId)
  assert.equal(exported.name, entry.entryId)
  assert.equal(exported.kind, entry.kind)
  assert.equal(exported.grade, entry.grade)
  assert.deepEqual(exported.elastic, entry.elastic)
  assert.deepEqual(exported.design, entry.design)
  assert.deepEqual(exported.constitutive, entry.constitutive)
  assert.equal(exported.color, entry.color)
})

/* ─────────────────────── 截面：导入即快照 ─────────────────────── */

test('sectionFromLibrary：part 的材料名解析成 materialId，parts / composite 全量复制并写 origin', () => {
  const definition = sectionFromLibrary(sectionLibrary(), CFST, DOC_MATERIALS)

  assert.equal(definition.name, 'CFST400', '截面实体名取 entryId')
  assert.equal(definition.family, 'frame')
  assert.equal(definition.kind, 'composite')
  assert.equal(definition.parts.length, 2)
  assert.equal(definition.parts[0]!['shape'], 'circle-tube')
  assert.equal(definition.parts[0]!['materialId'], 'mat-2', '管壁 Q355 → mat-2')
  assert.equal(definition.parts[1]!['materialId'], 'mat-1', '核心混凝土 C30 → mat-1')
  assert.deepEqual(definition.composite, {
    type: 'CFST',
    referenceMaterialId: 'mat-1',
  })
  assert.deepEqual(definition.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'CFST400',
  })
  assert.equal('id' in definition, false)
})

test('sectionFromLibrary：parts 是复制，改库条目不影响已生成的 FrameSection', () => {
  const entry: SectionLibraryEntry = {
    ...HW300,
    parts: [{ ...HW300.parts[0]! }],
  }
  const definition = sectionFromLibrary(sectionLibrary([entry]), entry, DOC_MATERIALS)
  const before = JSON.stringify(definition)
  const mutablePart = entry.parts[0] as unknown as { readonly height: number } & Record<string, unknown>
  ;(mutablePart as unknown as { height: number }).height = 9

  assert.equal(JSON.stringify(definition), before)
  assert.equal((definition.parts[0] as unknown as { height: number }).height, 0.3)
})

test('sectionFromLibrary：材料名缺失 / 同名冲突 / role-kind 不匹配都显式失败', () => {
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), HW300, []),
    (error: unknown) =>
      error instanceof Error &&
      /材料名 "Q355" 在文档里不存在/u.test(error.message) &&
      /不会自动新建材料/u.test(error.message),
  )

  // 同名材料两条 → 名称冲突，不能随便取一条。
  const duplicate: readonly StructMaterial[] = [
    ...DOC_MATERIALS,
    { ...materialFromLibrary(materialLibrary(), Q355), id: 'mat-9' },
  ]
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), HW300, duplicate),
    (error: unknown) =>
      error instanceof Error && /名称冲突/u.test(error.message) && /mat-2 \/ mat-9/u.test(error.message),
  )

  // role=steel 却引用混凝土材料 → 显式失败（验算会取错强度）。
  const concreteOnly: readonly StructMaterial[] = [DOC_MATERIALS[0]!]
  const steelPartWithConcrete = {
    ...HW300,
    parts: [{ ...HW300.parts[0]!, material: 'C30' }],
  } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), steelPartWithConcrete, concreteOnly),
    (error: unknown) =>
      error instanceof Error && /role=steel 只能引用 steel 材料/u.test(error.message),
  )
})

test('sectionToLibraryEntry：快照 → 文档 → 再导出逐字段一致（part 材料名 / composite 参考材料）', () => {
  for (const entry of [HW300, CFST]) {
    const snapshot = sectionFromLibrary(sectionLibrary(), entry, DOC_MATERIALS)
    const documentSection = { ...snapshot, id: 'sec-9' }
    const exported = sectionToLibraryEntry(documentSection, DOC_MATERIALS)
    assert.deepEqual(exported, entry, `条目 ${entry.entryId} 往返必须逐字段一致`)
  }
})

test('polygon（v7 自定义轮廓）显式拒绝，不静默当矩形 / 箱形', () => {
  const polygon = {
    entryId: 'PG',
    name: '多边形',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        // v7 的轮廓点列在 v8 part 里没有字段可放。
        shape: 'polygon',
        outline: [
          [0, 0],
          [0.2, 0],
          [0.2, 0.3],
        ],
      },
    ],
  } as unknown as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), polygon, DOC_MATERIALS),
    (error: unknown) =>
      error instanceof Error &&
      /polygon/u.test(error.message) &&
      /不支持 polygon part/u.test(error.message) &&
      /不会静默按矩形 \/ 箱形处理/u.test(error.message),
  )
})

test('sectionFromLibrary：uniform 多 part / composite 缺元信息 / 壁厚交叠都显式拒绝', () => {
  const twoPartUniform = { ...HW300, parts: [HW300.parts[0]!, HW300.parts[0]!] } as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), twoPartUniform, DOC_MATERIALS),
    /uniform 截面必须恰好 1 个 part/u,
  )

  const compositeNoMeta = { ...CFST, composite: undefined } as unknown as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), compositeNoMeta, DOC_MATERIALS),
    /composite 截面必须给出 composite 元信息/u,
  )

  const overlapping = {
    ...HW300,
    parts: [
      {
        ...(HW300.parts[0] as Record<string, unknown>),
        shape: 'channel',
        height: 0.2,
        flangeWidth: 0.07,
        webThickness: 0.007,
        flangeThickness: 0.11,
      },
    ],
  } as unknown as SectionLibraryEntry
  assert.throws(
    () => sectionFromLibrary(sectionLibrary(), overlapping, DOC_MATERIALS),
    /h − 2·tf 必须大于 0/u,
  )
})

test('sectionLibraryEntryProblems：合法条目空清单；参数缺失逐项点名', () => {
  assert.deepEqual(sectionLibraryEntryProblems(HW300), [])
  assert.deepEqual(sectionLibraryEntryProblems(CFST), [])

  const broken = {
    entryId: '',
    name: '',
    kind: 'weird',
    parts: [{ id: '', role: 'unknown', material: '', shape: 'hexagon' }],
  } as unknown as SectionLibraryEntry
  const problems = sectionLibraryEntryProblems(broken)
  for (const fragment of ['entryId', 'name', 'kind', 'parts[0].id', 'parts[0].role', 'parts[0].material', 'parts[0].shape']) {
    assert.ok(
      problems.some((problem) => problem.includes(fragment)),
      `问题清单必须点名 ${fragment}：${problems.join(' | ')}`,
    )
  }
})

test('sectionLibraryEntryProblems：I 截面六尺寸必填且满足腹板净高 / 翼缘宽约束', () => {
  const part = HW300.parts[0] as unknown as Record<string, unknown>
  const withPart = (overrides: Record<string, unknown>): SectionLibraryEntry =>
    ({
      ...HW300,
      parts: [{ ...part, ...overrides }],
    }) as unknown as SectionLibraryEntry

  // 六尺寸齐全、上下翼缘不同的合法 I：通过。
  assert.deepEqual(
    sectionLibraryEntryProblems(
      withPart({ bottomFlangeWidth: 0.15, bottomFlangeThickness: 0.02 }),
    ),
    [],
  )

  // 缺下翼缘宽 / 厚（v9 风格）必须点名。
  const { bottomFlangeWidth: _missingWidth, ...withoutWidth } = part
  void _missingWidth
  const missingWidth = sectionLibraryEntryProblems({
    ...HW300,
    parts: [withoutWidth],
  } as unknown as SectionLibraryEntry)
  assert.ok(
    missingWidth.some((problem) => problem.includes('bottomFlangeWidth')),
    `必须点名 bottomFlangeWidth：${missingWidth.join(' | ')}`,
  )
  const { bottomFlangeThickness: _missingThickness, ...withoutThickness } = part
  void _missingThickness
  const missingThickness = sectionLibraryEntryProblems({
    ...HW300,
    parts: [withoutThickness],
  } as unknown as SectionLibraryEntry)
  assert.ok(
    missingThickness.some((problem) => problem.includes('bottomFlangeThickness')),
    `必须点名 bottomFlangeThickness：${missingThickness.join(' | ')}`,
  )

  // 上 / 下翼缘宽 < 腹板厚。
  const shortTop = sectionLibraryEntryProblems(withPart({ flangeWidth: 0.005 }))
  assert.ok(
    shortTop.some((problem) => problem.includes('flangeWidth') && problem.includes('webThickness')),
    `上翼缘伸不出腹板必须报：${shortTop.join(' | ')}`,
  )
  const shortBottom = sectionLibraryEntryProblems(withPart({ bottomFlangeWidth: 0.005 }))
  assert.ok(
    shortBottom.some(
      (problem) => problem.includes('bottomFlangeWidth') && problem.includes('webThickness'),
    ),
    `下翼缘伸不出腹板必须报：${shortBottom.join(' | ')}`,
  )

  // 腹板净高 h − tf − tfb ≤ 0。
  const overlap = sectionLibraryEntryProblems(
    withPart({ height: 0.03, flangeThickness: 0.015, bottomFlangeThickness: 0.015 }),
  )
  assert.ok(
    overlap.some((problem) => problem.includes('h − tf − tfb')),
    `腹板净高 ≤ 0 必须报：${overlap.join(' | ')}`,
  )
})

test('sameSectionDefinition：只比构成（kind / parts / composite），name 与 origin 不影响', () => {
  const base = sectionFromLibrary(sectionLibrary(), HW300, DOC_MATERIALS)
  const renamed = { ...base, name: '改名' }
  const rewidened = {
    ...base,
    parts: [{ ...base.parts[0]!, height: 0.31 }],
  }
  assert.equal(sameSectionDefinition(base, renamed), true)
  assert.equal(sameSectionDefinition(base, rewidened), false)

  const composite = sectionFromLibrary(sectionLibrary(), CFST, DOC_MATERIALS)
  const differentReference = {
    ...composite,
    composite: { ...composite.composite!, referenceMaterialId: 'mat-2' },
  }
  assert.equal(sameSectionDefinition(composite, differentReference), false)
})

test('sameMaterialPhysics：只比物理量（kind / grade / elastic / design / constitutive），name 不影响', () => {
  const base = materialFromLibrary(materialLibrary(), C30)
  const renamed = { ...base, name: '改名' }
  assert.equal(sameMaterialPhysics(base, renamed), true)
  assert.equal(sameMaterialPhysics(base, { ...base, grade: 'C35' }), false)
  assert.equal(
    sameMaterialPhysics(base, { ...base, elastic: { ...base.elastic, E: base.elastic.E * 1.1 } }),
    false,
  )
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
  assert.throws(() => registry.register(materialLibrary()), /库已登记：材料库 "gb-cn"/u)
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
