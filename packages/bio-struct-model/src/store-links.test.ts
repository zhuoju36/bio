/**
 * Link（两结点线性连接）的 store CRUD。
 *
 * 锁住的决策点：
 *
 *  - Link 是**独立实体**，与构件/支座共用单一 `nextId` 高水位：新建从计数器
 *    发号、撤销创建把计数器一并退回、显式删除不回退（编号不复用）；
 *  - 批量新建是**一个撤销步**，任一条非法时一条都不写、错误一次列全；
 *  - 入口守卫与校验器/派生同口径：坐标两个三维有限点、6 个刚度有限非负且
 *    不能全 0；两个端点重合**不拦**（派生给 `link-self-connection` warning）；
 *  - `updateLink` 是 patch 语义（只改给出的字段），合并后的整条定义重新校验；
 *  - 每次编辑都让结果失效（Link 不在 `member → element` 链上，必须显式标脏）。
 *
 * 服务层"与求解互斥"由 `edit()` 把关，不是 store 的职责；那一层在 demo 的
 * `linksRequest` 测试里用会抛错的假服务锁住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  MaterialDef,
  Point3,
  ProjectDocument,
  FrameSectionDef,
  SixDof,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION: FrameSectionDef = {
  id: 4,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const C30: MaterialDef = { id: 5, name: 'C30', kind: 'concrete', E: 3e10 }

/** 一根可派生的梁 (0,0,4)–(6,0,4)；`nextId` 从 9 起，留给测试追加实体。 */
function baseDocument(links?: readonly DocumentLink[]): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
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

/** 一条把悬臂端点连到下方 1 mm 处自由点的竖向弹簧（最自然的"半刚性"写法）。 */
function newLink(overrides: Partial<Omit<DocumentLink, 'id'>> = {}): Omit<DocumentLink, 'id'> {
  return {
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: [0, 0, 1e6, 0, 0, 0],
    ...overrides,
  }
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

test('Link：新建从 nextId 发号、写入 links、撤销退回计数器与可选字段', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const id = store.addLink(newLink())
  assert.equal(id, 9, 'id 必须取自文档级 nextId')
  assert.equal(store.snapshot().nextId, 10)
  assert.deepEqual(store.links(), [{ ...newLink(), id: 9 }])
  assert.deepEqual(store.getLink(9), { ...newLink(), id: 9 })
  assert.equal(store.commands.size, commandsBefore + 1, '一次新建 = 一个撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.links(), [])
  assert.equal(store.snapshot().nextId, 9, '撤销"新建"必须把计数器一并退回')
  assert.equal(
    Object.hasOwn(store.snapshot(), 'links'),
    false,
    '撤销后文档必须回到"没有 links 键"，而不是留一个空数组（往返稳定性）',
  )

  assert.equal(store.redo(), true)
  assert.equal(store.getLink(9)?.id, 9, '重做必须复用同一个 id')
})

test('Link：显式删除不回退 nextId，编号不复用；撤销删除恢复原字段', () => {
  const store = StructModelStore.from(baseDocument())
  const firstId = store.addLink(newLink({ name: '垫块' }))
  const secondId = store.addLink(newLink({ stiffness: [1e5, 0, 1e6, 0, 0, 0] }))
  assert.deepEqual([firstId, secondId], [9, 10])

  const removed = store.getLink(firstId)
  store.removeLink(firstId)
  assert.equal(store.getLink(firstId), undefined)
  assert.equal(store.snapshot().nextId, 11, '删除实体不回退计数器')

  const thirdId = store.addLink(newLink())
  assert.equal(thirdId, 11, '已删除的编号不得复用')

  assert.equal(store.undo(), true, '撤销"新建第三条"')
  assert.equal(store.undo(), true, '撤销"删除第一条"')
  assert.deepEqual(store.getLink(firstId), removed, '撤销删除必须恢复名称等全部字段')
})

test('Link：批量新建只占一个撤销步，撤销后 nextId 与 links 一起恢复', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const ids = store.addLinks([
    newLink(),
    newLink({ stiffness: [0, 0, 2e6, 0, 0, 0], name: '第二根' }),
  ])
  assert.deepEqual(ids, [9, 10], '返回的 id 数组必须与入参顺序一致')
  assert.equal(store.links().length, 2)
  assert.equal(store.snapshot().nextId, 11)
  assert.equal(store.commands.size, commandsBefore + 1, '批量只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.links(), [])
  assert.equal(store.snapshot().nextId, 9)
  assert.equal(Object.hasOwn(store.snapshot(), 'links'), false)

  assert.equal(store.redo(), true)
  assert.deepEqual(
    store.links().map((link) => link.id),
    [9, 10],
  )
})

test('Link：批量空数组被拒绝（不占撤销步）；任一条非法时一条都不写、错误一次列全', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  const empty = errorMessage(() => store.addLinks([]))
  assert.match(empty, /不能是空数组/)

  const message = errorMessage(() =>
    store.addLinks([
      newLink({ stiffness: [0, 0, -1, 0, 0, 0] }),
      // 断言说明：故意构造只有一个端点的畸形定义，验证入口守卫不抛原生 TypeError。
      newLink({ positions: [[0, 0, 4]] as unknown as readonly [Point3, Point3] }),
      newLink({ stiffness: [0, 0, 0, 0, 0, 0] }),
    ]),
  )
  assert.match(message, /definitions\[0\]/)
  assert.match(message, /definitions\[1\]/)
  assert.match(message, /definitions\[2\]/)
  assert.match(message, /k3 不能为负/)
  assert.match(message, /六个刚度全为 0/)
  assert.deepEqual(store.links(), [], '非法批量一条都不写')
  assert.equal(store.snapshot().nextId, 9, '失败不推进 nextId')
  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
})

test('Link：非法刚度（负、NaN、Infinity、全零）逐条点出问题，文档与撤销栈不变', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  const commandsBefore = store.commands.size

  const negative = errorMessage(() =>
    store.addLink(newLink({ stiffness: [0, 0, 1e6, 0, -2, 0] as SixDof })),
  )
  assert.match(negative, /k5 不能为负/)
  assert.equal(store.snapshot().nextId, before.nextId)

  const nan = errorMessage(() =>
    store.addLink(newLink({ stiffness: [0, 0, Number.NaN, 0, 0, 0] })),
  )
  assert.match(nan, /k3.*不是有限数/)

  const infinite = errorMessage(() =>
    store.addLink(newLink({ stiffness: [0, 0, Number.POSITIVE_INFINITY, 0, 0, 0] })),
  )
  assert.match(infinite, /k3.*不是有限数/)

  const allZero = errorMessage(() => store.addLink(newLink({ stiffness: [0, 0, 0, 0, 0, 0] })))
  assert.match(allZero, /全为 0 等于没连/)

  const wrongLength = errorMessage(() =>
    store.addLink(newLink({ stiffness: [0, 0, 1e6] as unknown as SixDof })),
  )
  assert.match(wrongLength, /必须恰好是 6 个数/)

  assert.deepEqual(store.snapshot(), before, '失败的入口守卫不得改动文档')
  assert.equal(store.commands.size, commandsBefore, '失败的入口守卫不占撤销步')
})

test('Link：非法坐标（个数不对 / 非三维 / NaN / Infinity）逐条点出并拒绝', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()

  const onePoint = errorMessage(() =>
    store.addLink(newLink({ positions: [[6, 0, 4]] as unknown as readonly [never, never] })),
  )
  assert.match(onePoint, /必须是\*\*两个\*\*坐标/)

  const flat = errorMessage(() =>
    store.addLink(newLink({ positions: [[6, 0], [6, 0, 3.999]] as unknown as never })),
  )
  assert.match(flat, /positions\[0\].*不是 3 个有限数/)

  const nan = errorMessage(() =>
    store.addLink(newLink({ positions: [[6, Number.NaN, 4], [6, 0, 3.999]] })),
  )
  assert.match(nan, /positions\[0\].*不是 3 个有限数/)

  const infinite = errorMessage(() =>
    store.addLink(
      newLink({ positions: [[6, 0, 4], [6, 0, Number.POSITIVE_INFINITY]] }),
    ),
  )
  assert.match(infinite, /positions\[1\].*不是 3 个有限数/)

  const badName = errorMessage(() => store.addLink(newLink({ name: '  ' })))
  assert.match(badName, /name=.*必须是非空字符串/)

  assert.deepEqual(store.snapshot(), before)
})

test('Link：两端坐标落进同一结点**允许**（派生会给 self-connection warning），不占错误通道', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addLink(
    newLink({
      positions: [
        [6, 0, 4],
        [6, 0, 4],
      ],
    }),
  )
  assert.equal(store.getLink(id)?.id, id)
  // 与派生的口径一致：这是 warning，不是"不可派生"。
  const derived = store.derive()
  assert.ok(
    derived.warnings.some((warning) => warning.code === 'link-self-connection'),
    '派生必须对同结点自连接给 warning',
  )
})

test('Link：updateLink 只改给出的字段（patch 语义），改坐标后重新校验，可撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addLink(newLink({ name: '原始' }))

  store.updateLink(id, { stiffness: [0, 0, 2e6, 0, 0, 0] })
  assert.deepEqual(store.getLink(id)?.stiffness, [0, 0, 2e6, 0, 0, 0])
  assert.deepEqual(store.getLink(id)?.positions, newLink().positions, '没改的坐标必须保留')
  assert.equal(store.getLink(id)?.name, '原始')

  store.updateLink(id, {
    positions: [
      [6, 0, 4],
      [6, 0, 3.5],
    ],
  })
  assert.deepEqual(store.getLink(id)?.positions, [
    [6, 0, 4],
    [6, 0, 3.5],
  ])

  // 空串 = 清除可选名称（HTTP 层用同一语义）。
  store.updateLink(id, { name: '' })
  assert.equal(store.getLink(id)?.name, undefined)
  assert.equal(Object.hasOwn(store.getLink(id) ?? {}, 'name'), false, '清除必须删键，而不是留 undefined')

  assert.equal(store.undo(), true)
  assert.equal(store.getLink(id)?.name, '原始')

  assert.equal(store.undo(), true, '撤销改坐标')
  assert.deepEqual(store.getLink(id)?.positions, newLink().positions)

  assert.equal(store.undo(), true, '撤销改刚度')
  assert.deepEqual(store.getLink(id)?.stiffness, newLink().stiffness)
})

test('Link：updateLink 的非法 patch 全部拒绝且不改文档（未知字段 / 未知 id / 坏刚度 / 坏坐标）', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addLink(newLink())
  const before = store.getLink(id)

  const unknownId = errorMessage(() => store.updateLink(999, { stiffness: newLink().stiffness }))
  assert.match(unknownId, /未知 Link: 999/)

  const unknownField = errorMessage(() =>
    store.updateLink(id, { stiffness: newLink().stiffness, typo: 1 } as unknown as {
      stiffness: SixDof
    }),
  )
  assert.match(unknownField, /未知字段.*typo/)

  const badStiffness = errorMessage(() =>
    store.updateLink(id, { stiffness: [0, 0, -1e6, 0, 0, 0] }),
  )
  assert.match(badStiffness, /k3 不能为负/)

  const allZero = errorMessage(() =>
    store.updateLink(id, { stiffness: [0, 0, 0, 0, 0, 0] }),
  )
  assert.match(allZero, /全为 0/)

  const badPositions = errorMessage(() =>
    store.updateLink(id, {
      positions: [
        [6, 0, 4],
        [6, Number.NaN, 3.999],
      ],
    }),
  )
  assert.match(badPositions, /positions\[1\].*不是 3 个有限数/)

  assert.deepEqual(store.getLink(id), before, '失败的更新不得改动文档')
  assert.equal(store.snapshot().nextId, 10, '更新不推进计数器')
})

test('Link：removeLink 未知 id 报可操作错误；删除让结果失效', () => {
  const store = StructModelStore.from(baseDocument())
  const id = store.addLink(newLink())
  store.clearInvalidation()

  store.removeLink(id)
  assert.ok(store.affected().includes('result'), 'Link 改变 IR，必须让结果失效')

  const unknown = errorMessage(() => store.removeLink(999))
  assert.match(unknown, /未知 Link: 999/)
})

test('Link：新建模型可带初始 links，nextId 缺省时把高水位顶到最大 id + 1', () => {
  const store = new StructModelStore({
    name: '带初始 Link 的新模型',
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    links: [{ ...newLink(), id: 20 }],
  })
  assert.equal(store.snapshot().nextId, 21, 'nextId 必须覆盖 links 里的最大 id')
  assert.equal(store.links().length, 1)

  const created = store.addLink(newLink())
  assert.equal(created, 21)
})
