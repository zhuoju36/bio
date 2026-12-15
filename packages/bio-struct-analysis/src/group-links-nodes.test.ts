/**
 * P7.4 编组支持**连接 Link** 与**节点 Node** 的契约与校验。
 *
 * 覆盖决策点（不是行数）：
 *  1. `DocumentLink.groupIds` 与构件同构：去重、升序、指向 explicit 组；
 *  2. `Group.nodeRefs` 按坐标引用：量化、去重、(x,y,z) 字典序、只允许 explicit 组；
 *  3. 悬空节点引用只报 **warning**（几何改动不该让文档打不开），且组面板口径
 *     "节点 N（其中 M 悬空）" 能由问题清单恢复；
 *  4. 旧文档（没有 groupIds / nodeRefs）校验结果逐位不变；
 *  5. 施工阶段按组引用含连接 / 节点的组时**显式拒绝**并点名类型计数；
 *  6. 畸形输入（null / 字符串 / NaN / 非数组）只报问题、不抛异常。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  NODE_SNAP_TOLERANCE,
  nodeKey,
  normalizeNodeRefs,
  quantizeNodePoint,
} from './document.ts'
import type { DocumentLink, Group, ProjectDocument } from './document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type { DocumentIssue } from './validate-document.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000074')

/**
 * 一根框架 + 一条连接 + 一个显式组的最小文档。
 *
 * 连接端点 (0,0,0)–(0,0,3)：第一个端点与框架端点重合（派生结点），第二个端点
 * 由连接自己形成。两者都是"文档几何锚点"，因此都可作为合法的 nodeRefs。
 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: 'P7.4 编组连接与节点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 6,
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
      },
    ],
    frameSections: [{ id: 1, name: 'KL-1 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    groups: [
      {
        id: 2,
        kind: 'zone',
        name: '编组 2',
        membership: 'explicit',
        attributes: {},
      },
    ],
    links: [
      {
        id: 3,
        positions: [
          [0, 0, 0],
          [0, 0, 3],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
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

function emptyRegistries(): DocumentRegistriesLike {
  return { specializations: new StructSpecializationRegistry() }
}

interface DocumentRegistriesLike {
  readonly specializations: StructSpecializationRegistry
}

function issuesOf(document: ProjectDocument): readonly DocumentIssue[] {
  return validateProjectDocument(document, emptyRegistries()).issues
}

function issuesWithCode(document: ProjectDocument, code: string): readonly DocumentIssue[] {
  return issuesOf(document).filter((issue) => issue.code === code)
}

function withGroup(group: Partial<Group>): ProjectDocument {
  const base = baseDocument()
  const previous = base.groups[0]
  assert.ok(previous !== undefined)
  return { ...base, groups: [{ ...previous, ...group }] }
}

function withLink(patch: Partial<DocumentLink>): ProjectDocument {
  const base = baseDocument()
  const previous = base.links?.[0]
  assert.ok(previous !== undefined)
  return { ...base, links: [{ ...previous, ...patch }] }
}

/* ────────────────────── 1. 连接 groupIds ────────────────────── */

test('连接 groupIds：合法（去重升序 + 指向 explicit 组）不产生问题', () => {
  const document = withLink({ groupIds: [2] })
  assert.deepEqual(issuesOf(document), [])
})

test('连接 groupIds：顺序不影响合法性，但非升序报 link-group-ids-unsorted', () => {
  const document = { ...baseDocument(), groups: [...(baseDocument().groups ?? [])] }
  const secondGroup: Group = {
    id: 4,
    kind: 'zone',
    name: '编组 4',
    membership: 'explicit',
    attributes: {},
  }
  const withTwo = {
    ...document,
    nextId: 7,
    groups: [...document.groups, secondGroup],
    links: [{ ...(document.links?.[0] as DocumentLink), groupIds: [4, 2] }],
  }
  const issues = issuesWithCode(withTwo, 'link-group-ids-unsorted')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /2, 4/)
  assert.equal(issuesWithCode(withTwo, 'link-group-ids-duplicate').length, 0)
})

test('连接 groupIds：重复 id 报 duplicate；坏值报 invalid 并继续', () => {
  const duplicate = withLink({ groupIds: [2, 2] })
  assert.equal(issuesWithCode(duplicate, 'link-group-ids-duplicate').length, 1)
  const broken = withLink({ groupIds: [0, 2, Number.NaN, 'x'] as unknown as number[] })
  const issues = issuesWithCode(broken, 'link-group-ids-invalid')
  assert.equal(issues.length, 3, '0 / NaN / 字符串 各报一条')
  assert.equal(issuesWithCode(broken, 'link-group-ids-duplicate').length, 0)
})

test('连接 groupIds：引用不存在的组报 link-group-missing 并点名连接 id', () => {
  const issues = issuesWithCode(withLink({ groupIds: [99] }), 'link-group-missing')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /连接 3/)
  assert.match(issues[0]?.message ?? '', /99/)
})

test('连接 groupIds：指向 resolved 组报 link-group-not-explicit（两种成员语义不混用）', () => {
  const base = baseDocument()
  const resolved: Group = { id: 5, kind: 'zone', name: '特化组', attributes: {} }
  const document: ProjectDocument = {
    ...base,
    nextId: 8,
    groups: [...base.groups, resolved],
    links: [{ ...(base.links?.[0] as DocumentLink), groupIds: [5] }],
  }
  const issues = issuesWithCode(document, 'link-group-not-explicit')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /membership/)
})

test('连接 groupIds：非数组 / null 报 link-group-ids-invalid，不抛异常', () => {
  for (const bad of [null, 'group', 42]) {
    const document = withLink({ groupIds: bad as unknown as number[] })
    assert.equal(
      issuesWithCode(document, 'link-group-ids-invalid').length,
      1,
      `groupIds=${String(bad)} 应报 invalid`,
    )
  }
})

/* ────────────────────── 2. 节点引用规范化 ────────────────────── */

test('normalizeNodeRefs：按 nodeKey 量化到网格，同一物理点只留一项且幂等', () => {
  const tolerance = NODE_SNAP_TOLERANCE
  const points = [
    [0.3, 0, 0],
    [0.3 + tolerance / 5, 0, 0],
  ] as const
  const normalized = normalizeNodeRefs(points)
  assert.equal(normalized.length, 1, '容差内的两点必须去重')
  const first = normalized[0]
  assert.ok(first !== undefined)
  assert.equal(nodeKey(first), nodeKey([0.3, 0, 0]))
  // 再规范一次必须逐位相同（写入路径对已规范化值幂等）。
  assert.deepEqual(normalizeNodeRefs(normalized), normalized)
})

test('normalizeNodeRefs：按 (x,y,z) 字典序排序（不是字符串序）', () => {
  const normalized = normalizeNodeRefs([
    [10, 0, 0],
    [-5, 0, 0],
    [0, 2, 0],
    [0, -2, 0],
    [0, 0, 1],
  ])
  assert.deepEqual(
    normalized.map((point) => point[0]),
    [-5, 0, 0, 0, 10],
  )
  assert.deepEqual([
    normalized[1]?.[1],
    normalized[2]?.[2],
    normalized[3]?.[1],
  ], [-2, 1, 2])
})

test('normalizeNodeRefs：-0 归一成 0；非有限 / 短数组显式抛错（含下标）', () => {
  const normalized = normalizeNodeRefs([[-0, -0, -0]])
  assert.equal(Object.is(normalized[0]?.[0], 0), true)
  assert.throws(() => normalizeNodeRefs([[0, 0, Number.NaN]]), /nodeRefs\[0\]/)
  assert.throws(() => normalizeNodeRefs([[0, 0] as unknown as readonly [number, number, number]]), /nodeRefs\[0\]/)
})

test('quantizeNodePoint：量化后的坐标再量化逐位不变（幂等）', () => {
  for (const point of [
    [0.1, -0.2, 1e-7],
    [123456.789, 0, 0],
  ] as const) {
    const once = quantizeNodePoint(point)
    assert.deepEqual(quantizeNodePoint(once), once)
  }
})

/* ────────────────────── 3. 节点引用校验 ────────────────────── */

test('nodeRefs：合法坐标通过校验（构件端点 / 连接端点 / 孤立结点都是锚点）', () => {
  const document: ProjectDocument = {
    ...withGroup({
      nodeRefs: [
        [0, 0, 0],
        [0, 0, 3],
        [6, 0, 0],
      ],
    }),
    isolatedNodes: [[0, 5, 0]],
  }
  assert.deepEqual(issuesOf(document), [])
})

test('nodeRefs：重复（nodeKey 容差内）报 group-node-refs-duplicate', () => {
  const document = withGroup({
    nodeRefs: [
      [0, 0, 0],
      [NODE_SNAP_TOLERANCE / 10, 0, 0],
    ],
  })
  const issues = issuesWithCode(document, 'group-node-refs-duplicate')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /容差/)
})

test('nodeRefs：未按 (x,y,z) 字典序排列报 group-node-refs-unsorted', () => {
  const document = withGroup({
    nodeRefs: [
      [6, 0, 0],
      [0, 0, 0],
    ],
  })
  const issues = issuesWithCode(document, 'group-node-refs-unsorted')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /\(0, 0, 0\) m/)
})

test('nodeRefs：坏坐标逐条报 invalid 并继续检查后面的条目（不抛 TypeError）', () => {
  const document = withGroup({
    nodeRefs: [[0, 0, 0], [1, 2], 'x', [Number.NaN, 0, 0]] as unknown as readonly [
      number,
      number,
      number,
    ][],
  })
  const issues = issuesWithCode(document, 'group-node-refs-invalid')
  assert.equal(issues.length, 3)
  assert.equal(issuesWithCode(document, 'group-node-refs-duplicate').length, 0)
})

test('nodeRefs：挂在 resolved 组上报 group-node-refs-not-explicit', () => {
  const base = baseDocument()
  const document: ProjectDocument = {
    ...base,
    groups: [
      {
        id: 2,
        kind: 'zone',
        name: '特化组',
        membership: 'resolved',
        nodeRefs: [[0, 0, 0]],
        attributes: {},
      } as unknown as Group,
    ],
  }
  const issues = issuesWithCode(document, 'group-node-refs-not-explicit')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /resolved/)
})

test('nodeRefs：在当前几何里找不到坐标 → 只报 warning（不挡文档打开）', () => {
  const document = withGroup({ nodeRefs: [[1, 2, 3]] })
  const issues = issuesWithCode(document, 'group-node-ref-dangling')
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /\(1, 2, 3\) m/)
  assert.equal(validateProjectDocument(document, emptyRegistries()).ok, true)
})

test('nodeRefs：几何改动后原有引用变成悬空——仍可打开、只是 warning', () => {
  // 先有一份"引用连接端点 (0,0,3)"的文档（合法）。
  const before = withGroup({ nodeRefs: [[0, 0, 3]] })
  assert.equal(issuesWithCode(before, 'group-node-ref-dangling').length, 0)
  // 再删掉连接（几何里不再有 (0,0,3)）：同一份组引用变悬空，但文档仍 ok。
  const { links: _links, ...withoutLinks } = before
  void _links
  const after = withoutLinks as ProjectDocument
  assert.equal(issuesWithCode(after, 'group-node-ref-dangling').length, 1)
  assert.equal(validateProjectDocument(after, emptyRegistries()).ok, true)
})

/* ────────────────────── 4. 旧文档逐位不变 ────────────────────── */

test('旧文档：没有 link.groupIds / group.nodeRefs 时校验结果与引入字段前一致', () => {
  const document = baseDocument()
  assert.equal(Object.hasOwn(document.links?.[0] ?? {}, 'groupIds'), false)
  assert.equal(Object.hasOwn(document.groups[0] ?? {}, 'nodeRefs'), false)
  const issues = issuesOf(document)
  assert.equal(
    issues.some((issue) => issue.code.startsWith('link-group') || issue.code.startsWith('group-node-ref')),
    false,
  )
  // 校验只读：不会顺手补字段（否则同一份模型有两种 JSON）。
  assert.equal(Object.hasOwn(document.links?.[0] ?? {}, 'groupIds'), false)
  assert.equal(Object.hasOwn(document.groups[0] ?? {}, 'nodeRefs'), false)
})

/* ────────────────────── 5. 施工阶段按组拒绝 ────────────────────── */

function stagedDocument(groupPatch: Partial<Group>): ProjectDocument {
  const base = baseDocument()
  const stagedCase = {
    name: '施工',
    type: 'staged-construction' as const,
    spec: {
      type: 'staged-construction' as const,
      stages: [
        {
          name: '第 1 阶段',
          activates: [1],
        },
        {
          name: '第 2 阶段',
          activateGroups: [2],
        },
      ],
    },
  }
  return {
    ...base,
    groups: [{ ...(base.groups[0] as Group), ...groupPatch }],
    loadCases: [stagedCase],
  }
}

test('施工阶段：组含连接 → stage-group-non-member-references，消息点名组与连接数', () => {
  const document = stagedDocument({})
  const withLinks: ProjectDocument = {
    ...document,
    links: [{ ...(document.links?.[0] as DocumentLink), groupIds: [2] }],
  }
  // 阶段引用的组只有连接、没有构件，所以同时报 stage-group-empty 是预期的
  // （两件事都要说：类型不对 + 展开为空）。
  const issues = issuesWithCode(withLinks, 'stage-group-non-member-references')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /编组 2（编组 2）/)
  assert.match(issues[0]?.message ?? '', /连接 1 条/)
  assert.match(issues[0]?.message ?? '', /节点引用 0 个/)
})

test('施工阶段：组含 nodeRefs → stage-group-non-member-references，消息点名节点数', () => {
  const document = stagedDocument({ nodeRefs: [[0, 0, 0]] })
  const issues = issuesWithCode(document, 'stage-group-non-member-references')
  assert.equal(issues.length, 1)
  assert.match(issues[0]?.message ?? '', /节点引用 1 个/)
  assert.match(issues[0]?.message ?? '', /拆成只含构件的组/)
})

test('施工阶段：只含构件的组仍然合法（不把连接 / 节点规则扩大到普通场景）', () => {
  const base = baseDocument()
  const document: ProjectDocument = {
    ...base,
    members: base.members.map((member) => ({ ...member, groupIds: [2] })),
    loadCases: [
      {
        name: '施工',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [{ name: '第 1 阶段', activateGroups: [2] }],
        },
      },
    ],
  }
  assert.equal(issuesWithCode(document, 'stage-group-non-member-references').length, 0)
  assert.equal(validateProjectDocument(document, emptyRegistries()).ok, true)
})
