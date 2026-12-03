/**
 * 批量补丁 `updateMemberPatches` 的决策点测试。
 *
 * 锁的是"批量不是逐根循环"这件事**用户能看见的后果**：
 *  - 一次编辑 = 一条命令 = 一步撤销（不是 N 步），撤销后逐字段回到改前；
 *  - 补丁语义与单条 `updateMember(..., 'patch')` 完全相同：没给的键保持原值，
 *    显式 `undefined` 删除可选键；
 *  - 先全量校验再写：未知 id / 重复 id / 空数组 / 合并后非法都**一条都不写**、
 *    不产生撤销步——否则用户无法判断当前文档处于哪个半成品状态。
 *
 * 性能（一次派生而不是 N 次）由 `node --test` 之外的 10 万构件基准度量，
 * 这里不把墙钟时间写进断言（那会随宿主机负载变成随机红灯）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMember,
  FrameSectionDef,
  MaterialDef,
  ProjectDocument,
  SurfaceSectionDef,
} from '@building-in-one/bio-struct-analysis'

import type { MemberDefinitionPatch } from './store.ts'
import { StructModelStore } from './store.ts'

const COLUMN_SECTION: FrameSectionDef = {
  id: 1,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: FrameSectionDef = {
  id: 2,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

/** 与框架截面**不同类别**的截面：用来验证"合并后引用非法"在写入前被拦住。 */
const SLAB_SECTION: SurfaceSectionDef = { id: 3, name: '楼板 150', params: { thickness: 0.15 } }

const C30: MaterialDef = { id: 1, name: 'C30', kind: 'concrete', E: 3e10 }

/** 21 根可派生框架；前 20 根是批量目标，第 21 根用来证明"未列出的构件不动"。 */
function batchDocument(): ProjectDocument {
  const members: DocumentMember[] = []
  for (let id = 1; id <= 21; id++) {
    members.push({
      id,
      kind: 'frame',
      name: `F${id}`,
      sectionId: COLUMN_SECTION.id,
      materialId: C30.id,
      points: [
        [id, 0, 0],
        [id, 3, 0],
      ],
      ...(id === 1
        ? { beta: 0.5236, offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] } }
        : id === 2
          ? { beta: 0.1 }
          : {}),
    })
  }
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '批量补丁',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [SLAB_SECTION],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 把同一补丁应用到前 20 根构件。 */
function twentyUpdates(): readonly { readonly id: number; readonly patch: MemberDefinitionPatch }[] {
  return Array.from({ length: 20 }, (_, index) => ({
    id: index + 1,
    patch: { sectionId: BEAM_SECTION.id },
  }))
}

function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

test('批量补丁：20 根只改给定字段、其余构件不动，一次撤销后 deepEqual 改前', () => {
  const store = StructModelStore.from(batchDocument())
  const before = structuredClone(store.snapshot())
  const commandsBefore = store.commands.size

  store.updateMemberPatches(twentyUpdates())

  assert.equal(store.commands.size, commandsBefore + 1, '整批只占一个撤销步')
  for (let id = 1; id <= 20; id++) {
    const member = store.get(id)
    assert.ok(member)
    assert.equal(member.sectionId, BEAM_SECTION.id, `构件 ${id} 的截面应被改写`)
  }
  // 补丁没给的字段保持原值：beta / offsets / name / points 都逐位不变。
  assert.equal(store.get(1)?.beta, 0.5236)
  assert.deepEqual(store.get(1)?.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] })
  assert.equal(store.get(1)?.name, 'F1')
  assert.equal(store.get(2)?.beta, 0.1)
  assert.equal(Object.hasOwn(store.get(2) ?? {}, 'offsets'), false)
  // 未列出的第 21 根构件一个字段都不该动。
  assert.deepEqual(store.get(21), before.members[20])

  assert.equal(store.undo(), true, '一次撤销整批回退')
  assert.deepEqual(store.snapshot(), before, '撤销后文档逐字段回到改前（含所有可选键）')
  assert.equal(store.commands.size, commandsBefore)
  assert.equal(store.undo(), false, '整批只有一步，没有第二步可撤')
})

test('批量补丁：显式 undefined 删除可选键，与单条 patch 语义一致', () => {
  const store = StructModelStore.from(batchDocument())
  store.updateMemberPatches([
    { id: 1, patch: { beta: undefined, offsets: undefined } },
    { id: 2, patch: { beta: undefined } },
  ])
  assert.equal(Object.hasOwn(store.get(1) ?? {}, 'beta'), false)
  assert.equal(Object.hasOwn(store.get(1) ?? {}, 'offsets'), false)
  assert.equal(Object.hasOwn(store.get(2) ?? {}, 'beta'), false)
  // 其余字段仍在（删除只针对补丁里显式给出的键）。
  assert.equal(store.get(1)?.name, 'F1')
  assert.deepEqual(store.get(1)?.points, [
    [1, 0, 0],
    [1, 3, 0],
  ])
})

test('批量补丁：未知 id / 重复 id / 空数组 / 合并后非法 → 抛错且文档与撤销栈都不变', () => {
  const store = StructModelStore.from(batchDocument())
  const before = structuredClone(store.snapshot())
  const commandsBefore = store.commands.size

  const unknown = errorMessage(() =>
    store.updateMemberPatches([{ id: 1, patch: { name: 'A' } }, { id: 999, patch: { name: 'B' } }]),
  )
  assert.match(unknown, /updates\[1\]\.id=999 在文档里找不到对应构件/)
  assert.match(unknown, /一条都没有写入/)

  const duplicate = errorMessage(() =>
    store.updateMemberPatches([
      { id: 1, patch: { name: 'A' } },
      { id: 1, patch: { name: 'B' } },
    ]),
  )
  assert.match(duplicate, /updates\[1\]\.id=1 与同一批的另一条重复/)

  assert.throws(() => store.updateMemberPatches([]), /updates 不能是空数组/)

  // 合并后面截面赋给框架构件：与单条编辑同一套引用守卫。
  const wrongSection = errorMessage(() =>
    store.updateMemberPatches([{ id: 1, patch: { sectionId: SLAB_SECTION.id } }]),
  )
  assert.match(wrongSection, /另一类别的框架截面 3/)

  // 合并后零长度几何：同样在写入前被拦住。
  const zeroLength = errorMessage(() =>
    store.updateMemberPatches([
      {
        id: 2,
        patch: {
          points: [
            [2, 0, 0],
            [2, 0, 0],
          ],
        },
      },
    ]),
  )
  assert.match(zeroLength, /重合.*零长度单元/)

  assert.deepEqual(store.snapshot(), before, '所有失败都不得写任何构件')
  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
})

test('批量补丁：多条非法一次列全（不在第一条就停），且零写入', () => {
  const store = StructModelStore.from(batchDocument())
  const before = structuredClone(store.snapshot())
  const commandsBefore = store.commands.size

  const message = errorMessage(() =>
    store.updateMemberPatches([
      { id: 1, patch: { sectionId: 999 } },
      { id: 1, patch: { name: '重复' } },
      { id: 999, patch: { name: '未知' } },
    ]),
  )
  assert.match(message, /批量更新构件补丁被拒绝（3 项问题，一条都没有写入）/)
  assert.match(message, /updates\[0\]\.patch 非法：.*不存在的框架截面 999/)
  assert.match(message, /updates\[1\]\.id=1 与同一批的另一条重复/)
  assert.match(message, /updates\[2\]\.id=999 在文档里找不到对应构件/)

  assert.deepEqual(store.snapshot(), before)
  assert.equal(store.commands.size, commandsBefore)
})

test('批量补丁：一次编辑只派生一次、一次撤销只再派生一次', () => {
  const store = StructModelStore.from(batchDocument())
  const originalDerive = store.derive.bind(store)
  let deriveCalls = 0
  // 直接替换实例方法计数：`#refreshAfterMemberEdit` 调的是 `this.derive()`，
  // 因此这能如实反映"一次编辑触发了几次全量派生"——正是本优化的决策点。
  store.derive = () => {
    deriveCalls++
    return originalDerive()
  }

  store.updateMemberPatches(twentyUpdates())
  assert.equal(deriveCalls, 1, '整批 20 根只派生一次')

  deriveCalls = 0
  assert.equal(store.undo(), true)
  assert.equal(deriveCalls, 1, '撤销整批也只再派生一次')

  // 对照：逐根 updateMember 是 N 次派生（这正是批量入口要消灭的行为）。
  deriveCalls = 0
  for (const update of twentyUpdates()) store.updateMember(update.id, update.patch, 'patch')
  assert.equal(deriveCalls, 20, '逐根编辑 = 每次派生一次')
})

test('批量补丁与逐根 updateMember(..., "patch") 语义对拍：文档 deepEqual', () => {
  const updates = twentyUpdates()
  // 同一批补丁、同一份初始文档：一条命令 vs 逐根顺序执行，最终文档必须逐字段相同。
  // 两个仓库共用同一个文档对象（编辑只替换顶层数组，不原地改写入参），guid 因此一致。
  const document = batchDocument()
  const batchStore = StructModelStore.from(document)
  const sequentialStore = StructModelStore.from(document)
  const commandsBefore = sequentialStore.commands.size
  const before = structuredClone(batchStore.snapshot())

  batchStore.updateMemberPatches(updates)
  for (const update of updates) {
    sequentialStore.updateMember(update.id, update.patch, 'patch')
  }

  assert.deepEqual(batchStore.snapshot(), sequentialStore.snapshot())
  assert.equal(batchStore.commands.size, commandsBefore + 1, '批量一条命令')
  assert.equal(sequentialStore.commands.size, commandsBefore + updates.length, '逐根是 N 条命令')

  // 撤销行为也对拍：各撤一次后，两种路径都回到同一份文档。
  assert.equal(batchStore.undo(), true)
  assert.deepEqual(batchStore.snapshot(), before, '批量撤销一次即回到改前')
})

test('批量补丁：自定义动作名进撤销历史，空白回退默认文案', () => {
  const store = StructModelStore.from(batchDocument())
  store.updateMemberPatches(twentyUpdates(), { label: '按组赋值 屋面（20 个构件）' })
  assert.equal(store.commands.history().at(-1)?.label, '按组赋值 屋面（20 个构件）')

  store.updateMemberPatches(twentyUpdates(), { label: '   ' })
  assert.equal(store.commands.history().at(-1)?.label, '批量改 20 个构件', '空白动作名回退默认文案')

  store.updateMemberPatches(twentyUpdates())
  assert.equal(store.commands.history().at(-1)?.label, '批量改 20 个构件', '不传动作名用默认文案')
})
