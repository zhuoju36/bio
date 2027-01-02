/**
 * Link（两结点线性连接）的 store CRUD（v7：Link 是 `members` 里 `kind: 'link'` 的条目）。
 *
 * 锁住的决策点：
 *
 *  - Link 与构件同住 `members`，但仍是**独立实体**、与构件/支座共用单一 `nextId`
 *    高水位：新建从计数器发号、撤销创建把计数器一并退回、显式删除不回退（编号不复用）；
 *  - 批量新建是**一个撤销步**，任一条非法时一条都不写、错误一次列全；
 *  - 入口守卫与 v7 校验器同口径：`joints` 两个结点、6 个刚度有限非负且不能
 *    全 0；自连接（两端引用同一个 joint）**允许写入**——v6 文档迁移后就是这种
 *    形状，派生会以 `link-self-connection` warning 报告"刚度贡献为零"（见
 *    `derive-links.test.ts`）。写入口拒绝会让"能迁移打开、不能再建一条"分裂；
 *  - `updateMemberV8` 是 patch 语义（只改给出的字段），合并后的整条定义重新校验；
 *  - 每次编辑都让结果失效（Link 不在 `member → element` 链上，必须显式标脏）。
 *
 * 服务层"与求解互斥"由 `edit()` 把关，不是 store 的职责；那一层在 demo 的
 * `linksRequest` 测试里用会抛错的假服务锁住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  LinkPropertyDef,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
  FrameSection,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import type { MemberV8Patch } from './store.ts'
import { addLinkFromPositions, addLinksFromPositions, patchLinkFromPositions, pointsOf, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument, TestLinkDefinition } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
const C30: StructMaterial = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10 })
const TEST_LINK_PROPERTIES: readonly LinkPropertyDef[] = [
  {
    id: 'linkprop-test',
    name: '测试线性连接',
    type: 'linear',
    directions: { U3: { effectiveStiffness: 1e6 } },
  },
  {
    id: 'linkprop-alt',
    name: '测试线性连接 2',
    type: 'linear',
    directions: { U3: { effectiveStiffness: 2e6 } },
  },
]

/** 一根可派生的梁 (0,0,4)–(6,0,4)；`nextId` 从 9 起，留给测试追加实体。 */
function baseDocumentV6(links?: readonly DocumentLink[]): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: 'Link 编辑',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 9,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    ...(links === undefined ? {} : { links }),
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** v7 文档（坐标形状由构造核心落成 joints；Link 并入 members）。 */
function baseDocument(links?: readonly DocumentLink[]): ProjectDocumentV8 {
  const constructed = documentV8FromCoordinates(baseDocumentV6(links)).document
  return {
    ...constructed,
    linkProperties: [...(constructed.linkProperties ?? []), ...TEST_LINK_PROPERTIES],
  }
}

/** 一条把悬臂端点连到下方 1 mm 处自由点的竖向弹簧（最自然的"半刚性"写法）。 */
function newLink(
  overrides: Partial<Omit<TestLinkDefinition, 'id'>> = {},
): Omit<TestLinkDefinition, 'id'> {
  return {
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    linkPropertyId: 'linkprop-test',
    ...overrides,
  }
}

/** v7 里 Link 与构件同住 `members`；读侧按 kind 过滤。 */
function linksOf(store: StructModelStore): readonly { readonly id: number }[] {
  return store.membersV8().filter((member) => member.kind === 'link')
}

/** 取出一次调用的错误消息；没有抛错时返回空串（用于断言消息内容）。 */
function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

test('Link：新建从 nextId 发号、写入 members（kind=link）、撤销退回计数器', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const id = addLinkFromPositions(store, newLink())
  assert.equal(id, 9, 'id 必须取自文档级 nextId')
  assert.equal(store.documentV8().nextId, 10)
  assert.deepEqual(
    linksOf(store).map((link) => link.id),
    [9],
  )
  assert.equal(store.memberV8(9)?.kind, 'link')
  assert.equal(store.memberV8(9)?.linkPropertyId, 'linkprop-test')
  assert.deepEqual(pointsOf(store, 9), newLink().positions)
  assert.equal(store.commands.size, commandsBefore + 1, '一次新建 = 一个撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(linksOf(store), [])
  assert.equal(store.documentV8().nextId, 9, '撤销"新建"必须把计数器一并退回')
  // v7 没有 `links` 键（Link 并入 members），对应断言改为"没有 link 成员残留"。
  assert.equal(
    store.membersV8().some((member) => member.kind === 'link'),
    false,
    '撤销后文档里不得留下 link 成员',
  )

  assert.equal(store.redo(), true)
  assert.equal(store.memberV8(9)?.id, 9, '重做必须复用同一个 id')
})

test('Link：显式删除不回退 nextId，编号不复用；撤销删除恢复原字段', () => {
  const store = StructModelStore.from(baseDocument())
  const firstId = addLinkFromPositions(store, newLink({ name: '垫块' }))
  const secondId = addLinkFromPositions(store, newLink({ linkPropertyId: 'linkprop-alt' }))
  assert.deepEqual([firstId, secondId], [9, 10])

  const removed = store.memberV8(firstId)
  store.removeMember(firstId)
  assert.equal(store.memberV8(firstId), undefined)
  assert.equal(store.documentV8().nextId, 11, '删除实体不回退计数器')

  const thirdId = addLinkFromPositions(store, newLink())
  assert.equal(thirdId, 11, '已删除的编号不得复用')

  assert.equal(store.undo(), true, '撤销"新建第三条"')
  assert.equal(store.undo(), true, '撤销"删除第一条"')
  assert.deepEqual(store.memberV8(firstId), removed, '撤销删除必须恢复名称等全部字段')
})

test('Link：批量新建只占一个撤销步，撤销后 nextId 与 members 一起恢复', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const ids = addLinksFromPositions(store, [
    newLink(),
    newLink({ linkPropertyId: 'linkprop-alt', name: '第二根' }),
  ])
  assert.deepEqual(ids, [9, 10], '返回的 id 数组必须与入参顺序一致')
  assert.equal(linksOf(store).length, 2)
  assert.equal(store.documentV8().nextId, 11)
  assert.equal(store.commands.size, commandsBefore + 1, '批量只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(linksOf(store), [])
  assert.equal(store.documentV8().nextId, 9)

  assert.equal(store.redo(), true)
  assert.deepEqual(
    linksOf(store).map((link) => link.id),
    [9, 10],
  )
})

test('Link：批量空数组被拒绝（不占撤销步）；任一条非法时一条都不写、错误一次列全', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const empty = errorMessage(() => addLinksFromPositions(store, []))
  assert.match(empty, /不能是空数组/)

  const message = errorMessage(() =>
    addLinksFromPositions(store, [
      newLink({ linkPropertyId: 'missing' }),
      // 断言说明：故意构造只有一个端点的畸形定义，验证入口守卫不抛原生 TypeError。
      newLink({ positions: [[0, 0, 4]] as unknown as readonly [Point3, Point3] }),
      newLink({ linkPropertyId: '' }),
    ]),
  )
  assert.match(message, /definitions\[0\]/)
  assert.match(message, /definitions\[1\]/)
  assert.match(message, /definitions\[2\]/)
  assert.match(message, /不存在的 Link 属性/)
  assert.match(message, /1 个 joint.*linkGround 不是 true/)
  assert.match(message, /缺少 linkPropertyId/)
  assert.deepEqual(linksOf(store), [], '非法批量一条都不写')
  assert.equal(store.documentV8().nextId, 9, '失败不推进 nextId')
  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
})

test('Link：旧内联六刚度与缺少属性引用都在入口被拒绝，文档与撤销栈不变', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.documentV8()
  const commandsBefore = store.commands.size

  const inline = errorMessage(() =>
    addLinkFromPositions(
      store,
      { ...newLink(), stiffness: [0, 0, 1e6, 0, 0, 0] } as unknown as TestLinkDefinition,
    ),
  )
  assert.match(inline, /stiffness/)

  const { linkPropertyId: _propertyId, ...withoutProperty } = newLink()
  void _propertyId
  const missing = errorMessage(() =>
    addLinkFromPositions(store, withoutProperty as unknown as TestLinkDefinition),
  )
  assert.match(missing, /缺少 linkPropertyId/)

  assert.deepEqual(store.documentV8(), before, '失败的入口守卫不得改动文档')
  assert.equal(store.commands.size, commandsBefore, '失败的入口守卫不占撤销步')
})

test('Link：非法坐标（个数不对 / 非三维 / NaN / Infinity）逐条点出并拒绝', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.documentV8()
  const commandsBefore = store.commands.size

  const onePoint = errorMessage(() =>
    addLinkFromPositions(store, newLink({ positions: [[6, 0, 4]] as unknown as readonly [never, never] })),
  )
  // v10：1 个 joint 的 Link 只在 linkGround=true（j 端接地）时合法；这里没给
  // linkGround，按"1-joint 必须显式落地"拒绝。
  assert.match(onePoint, /1 个 joint.*linkGround 不是 true/)

  const flat = errorMessage(() =>
    addLinkFromPositions(store, newLink({ positions: [[6, 0], [6, 0, 3.999]] as unknown as never })),
  )
  assert.match(flat, /coords\[0\].*3 个有限数/)

  const nan = errorMessage(() =>
    addLinkFromPositions(store, newLink({ positions: [[6, Number.NaN, 4], [6, 0, 3.999]] })),
  )
  assert.match(nan, /coords\[0\].*3 个有限数/)

  const infinite = errorMessage(() =>
    addLinkFromPositions(
      store,
      newLink({ positions: [[6, 0, 4], [6, 0, Number.POSITIVE_INFINITY]] }),
    ),
  )
  assert.match(infinite, /coords\[1\].*3 个有限数/)

  // 名称与 v6 入口同口径：纯空白不是"有名字"，写入口显式拒绝（清空走 null）。
  const blankName = errorMessage(() =>
    addLinkFromPositions(store, newLink({ name: '   ' })),
  )
  assert.match(blankName, /member-name-invalid/)
  assert.match(blankName, /name: null/)

  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.commands.size, commandsBefore)
})

test('Link：v7 原生写入允许自连接，派生给 link-self-connection warning', () => {
  const store = StructModelStore.from(baseDocument())

  // v7 的 Link 两端引用 joint；同一坐标会被吸附成同一个 joint。v6 旧文档正是
  // 这种形状（迁移把同坐标端点合并成同一个 joint），所以写入口与迁移 / 派生
  // 同口径：允许写入，由派生把"刚度贡献为零"作为 warning 报给用户。
  const id = addLinkFromPositions(
    store,
    newLink({
      positions: [
        [6, 0, 4],
        [6, 0, 4],
      ],
    }),
  )
  const link = store.memberV8(id)
  assert.ok(link)
  assert.equal(link.joints.length, 2)
  assert.equal(link.joints[0], link.joints[1], '自连接 = 两端引用同一个 joint')

  const result = store.derive()
  assert.ok(
    result.warnings.some((warning) => warning.code === 'link-self-connection'),
    `自连接必须给 link-self-connection，实际 ${result.warnings.map((w) => w.code).join('、')}`,
  )
})

test('Link：同坐标自连接构造后仍能打开（校验只给 warning）', () => {
  // 回归：v6 形状允许同坐标 Link。构造把两个坐标合并成同一个 joint（`joints:[x,x]`），
  // 如果 v7 校验器把"重复 joint"判成 error，这类文档会**打不开**——而派生
  // 明明能算（只给 link-self-connection warning）。这条测试锁住三处同口径。
  const store = StructModelStore.from(
    baseDocument([
      {
        id: 2,
        positions: [
          [6, 0, 4],
          [6, 0, 4],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    ]),
  )
  const link = store.membersV8().find((member) => member.kind === 'link')
  assert.ok(link)
  assert.equal(link.joints[0], link.joints[1], '构造后两端的 joint 是同一个')
  assert.ok(
    store.derive().warnings.some((warning) => warning.code === 'link-self-connection'),
    '派生仍要报告自连接刚度贡献为零',
  )
})

test('Link：updateMemberV8 拒绝拼错的键（member-patch-unknown-field），文档不变', () => {
  const store = StructModelStore.from(baseDocument())
  const id = addLinkFromPositions(store, newLink())
  const before = store.memberV8(id)
  const commandsBefore = store.commands.size

  // 类型层挡不住 HTTP / AI 送进来的断言过的 JSON；`sectoinId` 是典型拼写错误。
  const message = errorMessage(() =>
    store.updateMemberV8(id, { sectoinId: 2 } as unknown as MemberV8Patch),
  )
  assert.match(message, /member-patch-unknown-field/)
  assert.match(message, /"sectoinId"/)
  assert.deepEqual(store.memberV8(id), before, '被拒绝的补丁不得写入文档')
  assert.equal(store.commands.size, commandsBefore, '被拒绝的补丁不占撤销步')

  // 空白名称同样拒绝：清空名称必须用 null，不能靠一串空格。
  const blankName = errorMessage(() => store.updateMemberV8(id, { name: '  ' }))
  assert.match(blankName, /member-name-invalid/)
  assert.deepEqual(store.memberV8(id), before)
})

test('Link：updateMemberV8 只改给出的字段（patch 语义），改坐标后重新校验，可撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const id = addLinkFromPositions(store, newLink({ name: '原始' }))

  store.updateMemberV8(id, { linkPropertyId: 'linkprop-alt' })
  assert.equal(store.memberV8(id)?.linkPropertyId, 'linkprop-alt')
  assert.deepEqual(pointsOf(store, id), newLink().positions, '没改的坐标必须保留')
  assert.equal(store.memberV8(id)?.name, '原始')

  patchLinkFromPositions(store, id, {
    positions: [
      [6, 0, 4],
      [6, 0, 3.5],
    ],
  })
  assert.deepEqual(pointsOf(store, id), [
    [6, 0, 4],
    [6, 0, 3.5],
  ])

  // v7 patch 用 null 清除可选字段（v6 的空串语义没有保留到 v7 编辑面）。
  store.updateMemberV8(id, { name: null })
  assert.equal(store.memberV8(id)?.name, undefined)
  assert.equal(Object.hasOwn(store.memberV8(id) ?? {}, 'name'), false, '清除必须删键，而不是留 undefined')

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(id)?.name, '原始')

  assert.equal(store.undo(), true, '撤销改坐标')
  assert.deepEqual(pointsOf(store, id), newLink().positions)

  assert.equal(store.undo(), true, '撤销改连接属性')
  assert.equal(store.memberV8(id)?.linkPropertyId, 'linkprop-test')
})

test('Link：非法 patch 全部拒绝且不改文档（未知 id / 清除属性引用 / 内联刚度 / 坏坐标）', () => {
  const store = StructModelStore.from(baseDocument())
  const id = addLinkFromPositions(store, newLink())
  const before = store.memberV8(id)
  const commandsBefore = store.commands.size

  const unknownId = errorMessage(() =>
    store.updateMemberV8(999, { linkPropertyId: 'missing' }),
  )
  assert.match(unknownId, /未知构件: 999/)

  const clearedProperty = errorMessage(() =>
    store.updateMemberV8(id, { linkPropertyId: null }),
  )
  assert.match(clearedProperty, /缺少 linkPropertyId/)

  const inlineStiffness = errorMessage(() =>
    store.updateMemberV8(
      id,
      { stiffness: [0, 0, 1e6, 0, 0, 0] } as unknown as MemberV8Patch,
    ),
  )
  assert.match(inlineStiffness, /stiffness/)

  const badPositions = errorMessage(() =>
    patchLinkFromPositions(store, id, {
      positions: [
        [6, 0, 4],
        [6, Number.NaN, 3.999],
      ],
    }),
  )
  assert.match(badPositions, /coords\[1\].*3 个有限数/)

  assert.deepEqual(store.memberV8(id), before, '失败的更新不得改动文档')
  assert.equal(store.documentV8().nextId, 10, '更新不推进计数器')
  assert.equal(store.commands.size, commandsBefore, '失败的更新不占撤销步')
})

test('Link：removeMember 未知 id 报可操作错误；删除让结果失效', () => {
  const store = StructModelStore.from(baseDocument())
  const id = addLinkFromPositions(store, newLink())
  store.clearInvalidation()

  store.removeMember(id)
  assert.ok(store.affected().includes('result'), 'Link 改变 IR，必须让结果失效')

  const unknown = errorMessage(() => store.removeMember(999))
  assert.match(unknown, /未知构件: 999/)
})

test('Link：新建模型可带初始 links，nextId 缺省时把高水位顶到最大 id + 1', () => {
  const store = new StructModelStore({
    name: '带初始 Link 的新模型',
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    // 最小模型（坐标构造输入）仍用六刚度描述，构造路径会把它转成连接属性。
    links: [
      {
        id: 20,
        positions: [
          [6, 0, 4],
          [6, 0, 3.999],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    ],
  })
  assert.equal(store.documentV8().nextId, 21, 'nextId 必须覆盖 links 里的最大 id')
  assert.equal(linksOf(store).length, 1)

  store.addLinkProperty(TEST_LINK_PROPERTIES[0]!)
  const created = addLinkFromPositions(store, newLink())
  assert.equal(created, 21)
})
