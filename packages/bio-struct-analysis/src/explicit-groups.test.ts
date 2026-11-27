/**
 * ADR-0035 通用显式编组的**契约与校验**。
 *
 * 覆盖决策点（不是行数）：
 *  1. `membership` 缺省 = resolved：旧文档不写字段时行为与字段引入前一致，
 *     序列化逐位不变（不补 `membership: 'resolved'`）；
 *  2. `explicit` 组的 `kind` 是自由标签：不注册特化也不报 `group-kind-unknown`，
 *     attributes 不按任何种类 schema 校验；
 *  3. `resolved` 组保持旧校验：未注册种类照旧 warning；
 *  4. `member.groupIds` 必须是去重、升序的正整数数组，且引用的组存在；
 *  5. 构件不能挂到 `resolved` 组（两种成员语义不混用）；
 *  6. 畸形输入（null / 字符串 / NaN / 非数组）只报问题、不抛异常。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@zhuoju36/bio-core'

import { CONVENTIONS, FORMAT_VERSION, groupColorOf, isGroupColor } from './document.ts'
import type { DocumentMember, Group, ProjectDocument } from './document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type { DocumentIssue, DocumentRegistries } from './validate-document.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000035')

/** 两根框架 + 一个显式组的最小白文档（荷载为空是合法的：只是还不能求解）。 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: GUID,
    name: 'P7.1 显式编组',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
        groupIds: [1],
      },
      {
        id: 2,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        sectionId: 1,
        materialId: 1,
        groupIds: [1],
      },
    ],
    frameSections: [{ id: 1, name: 'KL-1 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    groups: [{ id: 1, kind: 'zone', name: '编组 1', membership: 'explicit', attributes: {} }],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: false, slabInplaneStiffness: false },
    },
  }
}

/** 空的特化注册表：没有特化时 resolved 组一律报未注册种类。 */
function emptyRegistries(): DocumentRegistries {
  return { specializations: new StructSpecializationRegistry() }
}

function codes(document: ProjectDocument, registries = emptyRegistries()): readonly string[] {
  return validateProjectDocument(document, registries).issues.map((issue: DocumentIssue) => issue.code)
}

function withGroup(group: Group): ProjectDocument {
  return { ...baseDocument(), groups: [group] }
}

function withMembers(members: readonly DocumentMember[]): ProjectDocument {
  return { ...baseDocument(), members }
}

/* ────────────────── 1. 缺省 = resolved / 旧文档不变 ────────────────── */

test('membership 缺省：旧文档校验结果与显式写 resolved 一致，且不会被补写字段', () => {
  const document = baseDocument()
  const oldGroup = { id: 1, kind: 'zone', name: '编组 1', attributes: {} }
  const oldDocument: ProjectDocument = {
    ...document,
    groups: [oldGroup],
    members: document.members.map((member) => {
      const { groupIds: _groupIds, ...rest } = member
      void _groupIds
      return rest
    }),
  }
  assert.deepEqual(
    codes(oldDocument),
    codes({ ...oldDocument, groups: [{ ...oldGroup, membership: 'resolved' }] }),
    '缺省 membership 与显式 resolved 必须走同一套校验',
  )
  // 逐位不变：校验是只读的，不能顺手把缺省值写进文档。
  assert.equal(
    JSON.stringify(oldDocument.groups[0]),
    JSON.stringify({ id: 1, kind: 'zone', name: '编组 1', attributes: {} }),
  )
  assert.equal(Object.hasOwn(oldDocument.groups[0] ?? {}, 'membership'), false)
  assert.equal(Object.hasOwn(oldDocument.members[0] ?? {}, 'groupIds'), false)
})

test('membership 非法值：error，并说明合法值', () => {
  const document = withGroup({
    id: 1,
    kind: 'zone',
    name: '坏组',
    // 运行时可来自手改 JSON / 旧工具，类型系统拦不住；用断言模拟外部输入。
    membership: 'derived' as unknown as 'explicit',
    attributes: {},
  })
  const found = validateProjectDocument(document, emptyRegistries()).issues.find(
    (issue) => issue.code === 'group-membership-invalid',
  )
  assert.ok(found, '必须报 group-membership-invalid')
  assert.equal(found?.severity, 'error')
  assert.match(found?.message ?? '', /explicit/)
  assert.match(found?.message ?? '', /resolved/)
})

/* ────────────────── 2. explicit 组：kind 是自由标签 ────────────────── */

test('explicit 组不要求注册 kind：不报 group-kind-unknown，attributes 原样保留', () => {
  const document = withGroup({
    id: 1,
    kind: '任意自由标签',
    name: '编组 1',
    membership: 'explicit',
    attributes: { 备注: '用户自定义', nested: { a: 1 } },
  })
  const report = validateProjectDocument(document, emptyRegistries())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.equal(
    report.issues.some((issue) => issue.code === 'group-kind-unknown'),
    false,
    'explicit 组的 kind 是自由标签，未注册不是问题',
  )
  assert.equal(
    report.issues.some((issue) => issue.code === 'group-attributes-invalid'),
    false,
    'explicit 组没有 kinds schema，attributes 不得按特化声明校验',
  )
})

test('explicit 组 attributes 必须是对象：null 报 error（形状坏，不是语义问题）', () => {
  const document = withGroup({
    id: 1,
    kind: '自由标签',
    name: '编组 1',
    membership: 'explicit',
    attributes: null as unknown as Group['attributes'],
  })
  const found = validateProjectDocument(document, emptyRegistries()).issues.find(
    (issue) => issue.code === 'group-attributes-invalid',
  )
  assert.equal(found?.severity, 'error')
  assert.match(found?.message ?? '', /必须是对象/)
})

test('resolved 组保持旧校验：未注册 kind 仍是 warning', () => {
  const document = withGroup({ id: 1, kind: 'storey', name: '1F', attributes: {} })
  const report = validateProjectDocument(
    {
      ...document,
      // 旧文档：成员不挂组（成员归属由特化 resolve 派生）。
      members: document.members.map((member) => {
        const { groupIds: _groupIds, ...rest } = member
        void _groupIds
        return rest
      }),
    },
    emptyRegistries(),
  )
  const found = report.issues.find((issue) => issue.code === 'group-kind-unknown')
  assert.equal(found?.severity, 'warning')
  assert.equal(report.ok, true, '未装配特化只是降级，仍可只读打开')
})

/* ────────────────── 3. groupIds 引用完整性 ────────────────── */

test('groupIds 合法：显式组成员引用通过校验', () => {
  const report = validateProjectDocument(baseDocument(), emptyRegistries())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.deepEqual(report.issues, [], '没有特化声明时也不应有 warning')
})

test('groupIds 引用不存在的组：error（删组后悬空引用的兜底）', () => {
  const document = baseDocument()
  const found = codes({ ...document, groups: [] })
  assert.ok(found.includes('member-group-missing'), found.join(','))
})

test('groupIds 引用 resolved 组：error（显式成员不能塞进特化分组）', () => {
  const document = withGroup({ id: 1, kind: 'storey', name: '1F', attributes: {} })
  const found = codes(document)
  assert.ok(found.includes('member-group-not-explicit'), found.join(','))
})

test('groupIds 重复 / 乱序 / 非正整数：分别报 error', () => {
  const document = baseDocument()
  const duplicate = codes({
    ...document,
    members: [{ ...document.members[0], groupIds: [1, 1] } as DocumentMember],
  })
  assert.ok(duplicate.includes('member-group-ids-duplicate'), duplicate.join(','))

  const unsorted = codes({
    ...document,
    members: [{ ...document.members[0], groupIds: [2, 1] } as DocumentMember],
  })
  assert.ok(unsorted.includes('member-group-ids-unsorted'), unsorted.join(','))

  const invalid = codes({
    ...document,
    members: [
      { ...document.members[0], groupIds: [0, -1, 1.5, '2'] } as unknown as DocumentMember,
    ],
  })
  assert.ok(invalid.includes('member-group-ids-invalid'), invalid.join(','))
})

test('畸形输入不抛异常：groupIds 非数组 / null / NaN，membership 为 null', () => {
  const document = baseDocument()
  const malformed = {
    ...document,
    groups: [
      { id: 1, kind: 'zone', name: '编组 1', membership: null, attributes: {} },
      { id: 2, kind: 'zone', name: '编组 2', membership: 'explicit', attributes: {} },
    ],
    members: [
      { ...document.members[0], groupIds: '1' },
      { ...document.members[1], groupIds: [Number.NaN] },
      { ...document.members[0], id: 3, groupIds: [2] },
    ],
  } as unknown as ProjectDocument
  let report: ReturnType<typeof validateProjectDocument> | undefined
  assert.doesNotThrow(() => {
    report = validateProjectDocument(malformed, emptyRegistries())
  })
  assert.ok(report !== undefined)
  assert.equal(report.ok, false)
  const found = report.issues.map((issue) => issue.code)
  assert.ok(found.includes('group-membership-invalid'), found.join(','))
  assert.ok(found.includes('member-group-ids-invalid'), found.join(','))
})

test('membership explicit 且 groupIds 省略：合法（空编组）', () => {
  const document = baseDocument()
  const empty = validateProjectDocument(
    {
      ...document,
      members: document.members.map((member) => {
        const { groupIds: _groupIds, ...rest } = member
        void _groupIds
        return rest
      }),
      groups: [{ id: 1, kind: 'zone', name: '空编组', membership: 'explicit', attributes: {} }],
    },
    emptyRegistries(),
  )
  assert.equal(empty.ok, true, JSON.stringify(empty.issues))
})

/* ──────────────── 7. 显式编组显示颜色（P7.3，attributes.color） ──────────────── */

test('组颜色契约：isGroupColor 只接受 #rrggbb（6 位十六进制，大小写均可）', () => {
  assert.equal(isGroupColor('#4cc2ff'), true)
  assert.equal(isGroupColor('#4CC2FF'), true)
  assert.equal(isGroupColor('#000000'), true)
  // 3 位缩写 / 8 位 alpha / 颜色名 / 缺 # / 非字符串一律不是合法颜色。
  for (const bad of ['#abc', '#4cc2ff00', 'red', '4cc2ff', '#4cc2f', '', null, 12, {}, []]) {
    assert.equal(isGroupColor(bad), false, `isGroupColor(${JSON.stringify(bad)}) 应为 false`)
  }
})

test('组颜色契约：groupColorOf 只读 explicit 组，非法值读成 undefined（不抛）', () => {
  const explicit = { id: 1, name: '组', kind: 'zone', membership: 'explicit', attributes: { color: '#4cc2ff' } } as Group
  assert.equal(groupColorOf(explicit), '#4cc2ff')
  // resolved（含缺省 membership）不参与按组着色：attributes 的字段语义由特化解释。
  const resolved = { id: 2, name: '层', kind: 'floor', attributes: { color: '#4cc2ff' } } as Group
  assert.equal(groupColorOf(resolved), undefined)
  // 非法颜色 / attributes 坏形状：读成 undefined，报错责任在校验器。
  assert.equal(groupColorOf({ ...explicit, attributes: { color: '#abc' } } as Group), undefined)
  assert.equal(groupColorOf({ ...explicit, attributes: null } as unknown as Group), undefined)
  assert.equal(groupColorOf({ ...explicit, attributes: { color: 12 } } as unknown as Group), undefined)
  assert.equal(groupColorOf(null), undefined)
  assert.equal(groupColorOf(undefined), undefined)
})

test('组颜色校验：合法颜色不报错，序列化逐位保留用户输入的大小写', () => {
  const document = withGroup({
    id: 1,
    kind: 'zone',
    name: '编组 1',
    membership: 'explicit',
    attributes: { color: '#4CC2FF' },
  })
  const report = validateProjectDocument(document, emptyRegistries())
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.equal(
    JSON.stringify(document.groups[0]),
    JSON.stringify({
      id: 1,
      kind: 'zone',
      name: '编组 1',
      membership: 'explicit',
      attributes: { color: '#4CC2FF' },
    }),
    '校验是只读的：不能顺手把颜色改成小写',
  )
})

test('组颜色校验：非法值报 group-color-invalid（error），文案给出 #rrggbb 与修法', () => {
  for (const bad of ['red', '#abc', '#4cc2ff00', '4cc2ff', 12, null]) {
    const document = withGroup({
      id: 1,
      kind: 'zone',
      name: '编组 1',
      membership: 'explicit',
      attributes: { color: bad },
    })
    const report = validateProjectDocument(document, emptyRegistries())
    const issue = report.issues.find((entry) => entry.code === 'group-color-invalid')
    assert.ok(issue !== undefined, `${JSON.stringify(bad)} 应报 group-color-invalid，实际 ${report.issues
      .map((entry) => entry.code)
      .join(',')}`)
    assert.equal(issue.severity, 'error')
    assert.equal(issue.subject, 1, '问题要能定位到具体编组 id')
    assert.ok(issue.message.includes('#rrggbb'), issue.message)
    assert.ok(issue.message.includes('不影响分析'), issue.message)
  }
})

test('组颜色校验：resolved 组不参与（attributes.color 由特化 schema 管辖）', () => {
  // 未注册 kind 的 resolved 组：这里只应出现 group-kind-unknown 降级 warning，
  // 不能因为 attributes.color 形状而多报 group-color-invalid。
  const document = withGroup({
    id: 1,
    kind: 'zone',
    name: '特化分组',
    attributes: { color: 'red' },
  })
  const report = validateProjectDocument(document, emptyRegistries())
  const found = report.issues.map((entry) => entry.code)
  assert.ok(found.includes('group-kind-unknown'), found.join(','))
  assert.equal(found.includes('group-color-invalid'), false, found.join(','))
})
