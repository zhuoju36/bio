/**
 * 施工阶段按显式编组激活 / 拆除的**客户端只读视图**（ADR-0036）。
 *
 * 钉住的决策点：
 *  - `stages.js` 从 v4 的 `staged-construction` 工况读阶段，并把
 *    `activateGroups` / `deactivateGroups` 展开成构件 id（模型树计数用展开结果）；
 *  - 未知 / resolved / 空 / 壳-实体组**不静默当空集**：每阶段带 `problems`；
 *  - 活动集 = 前 k 阶段并集 − 已拆除；
 *  - `parseStages` 在保存前给出与文档校验同口径的可读错误（未知组 / resolved /
 *    空组 / 壳组 / 同阶段激活拆除冲突）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseStages } from '../case-dialog.js'
import { setLocale } from '../i18n.js'
import {
  activeMemberIdSet,
  explicitGroupSummary,
  inactiveMemberIds,
  readStages,
} from '../stages.js'

setLocale('zh-CN')

function frame(id, groupIds) {
  return { id, kind: 'frame', groupIds }
}

function baseDocument(overrides = {}) {
  return {
    name: '按组阶段夹具',
    members: [frame(1, [11]), frame(2, [12]), frame(3, [12]), frame(4, [])],
    groups: [
      { id: 11, kind: 'group', name: '柱组', membership: 'explicit', attributes: {} },
      { id: 12, kind: 'group', name: '梁组', membership: 'explicit', attributes: {} },
    ],
    loadCases: [
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [
            { name: '第 1 段', activateGroups: [11] },
            { name: '第 2 段', activateGroups: [12], loads: [] },
          ],
        },
      },
    ],
    ...overrides,
  }
}

/* ─────────────────── 展开与计数 ─────────────────── */

test('readStages：从 v4 工况读阶段，activateGroups 展开成构件 id（模型树计数用）', () => {
  const stages = readStages(baseDocument())
  assert.equal(stages.length, 2)
  assert.deepEqual(stages.map((stage) => stage.name), ['第 1 段', '第 2 段'])
  assert.deepEqual(stages[0].activates, [1])
  assert.deepEqual(stages[1].activates, [2, 3])
  assert.deepEqual(stages[0].activateGroups, [11])
  assert.deepEqual(stages[1].activateGroups, [12])
  assert.deepEqual(stages[0].activatedByGroups, [11])
  assert.deepEqual(stages[0].problems, [])
  // v4 阶段没有实体 id：客户端用 index + 1 做阶段切换 / 结果对齐身份。
  assert.deepEqual(stages.map((stage) => stage.id), [1, 2])
})

test('activeMemberIdSet：前 k 阶段并集；未知组不静默当空集', () => {
  const document = baseDocument()
  const stageOne = activeMemberIdSet(document, 1)
  assert.ok(stageOne !== null)
  assert.deepEqual([...stageOne.memberIds], [1])
  assert.equal(stageOne.problems.length, 0)

  const stageTwo = activeMemberIdSet(document, 2)
  assert.ok(stageTwo !== null)
  assert.deepEqual([...stageTwo.memberIds].sort((a, b) => a - b), [1, 2, 3])
  assert.deepEqual(inactiveMemberIds(document, 2), [4])

  const broken = baseDocument({
    loadCases: [
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [{ name: '第 1 段', activateGroups: [999] }],
        },
      },
    ],
  })
  const brokenActive = activeMemberIdSet(broken, 1)
  assert.ok(brokenActive !== null)
  assert.equal(brokenActive.problems[0].code, 'stage-group-missing')
  assert.deepEqual(brokenActive.problems[0].groupId, 999)
  // 活动集不完整时不画幽灵（返回空数组 = 不作筛选），真实原因在 problems。
  assert.deepEqual(inactiveMemberIds(broken, 1), [])
  assert.equal(readStages(broken)[0].problems.length > 0, true)
})

test('resolved / 空 / 壳组：壳可展开，其余坏组仍给出可读 problem', () => {
  const document = baseDocument({
    members: [
      frame(1, [11]),
      { id: 2, kind: 'surface', groupIds: [12] },
    ],
    groups: [
      { id: 11, kind: 'group', name: '柱组', membership: 'explicit', attributes: {} },
      { id: 12, kind: 'group', name: '板组', membership: 'explicit', attributes: {} },
      { id: 13, kind: 'storey', name: '楼层', attributes: {} },
      { id: 14, kind: 'group', name: '空组', membership: 'explicit', attributes: {} },
    ],
    loadCases: [
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [
            {
              name: '第 1 段',
              activateGroups: [11, 12, 13, 14],
            },
          ],
        },
      },
    ],
  })
  const stage = readStages(document)[0]
  const codes = stage.problems.map((issue) => issue.code)
  assert.ok(!codes.includes('stage-group-non-2node'), '壳组现在允许进入阶段，不应再报 2 结点前置')
  assert.ok(codes.includes('stage-group-not-explicit'))
  assert.ok(codes.includes('stage-group-empty'))
  // 已知的框架组成员仍然展开（不因同阶段的坏组把整段当空）：
  assert.deepEqual(stage.activates, [1, 2].sort((a, b) => a - b))
})

test('deactivates / deactivateGroups：活动集扣除已拆构件', () => {
  const document = baseDocument({
    loadCases: [
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [
            { name: '第 1 段', activateGroups: [11, 12] },
            { name: '第 2 段', deactivateGroups: [12] },
          ],
        },
      },
    ],
  })
  const stageOne = activeMemberIdSet(document, 1)
  assert.ok(stageOne !== null)
  assert.deepEqual([...stageOne.memberIds].sort((a, b) => a - b), [1, 2, 3])
  const stageTwo = activeMemberIdSet(document, 2)
  assert.ok(stageTwo !== null)
  assert.deepEqual([...stageTwo.memberIds], [1])
})

test('explicitGroupSummary：只列 explicit 组，带成员数', () => {
  const document = baseDocument({
    groups: [
      { id: 11, kind: 'group', name: '柱组', membership: 'explicit', attributes: {} },
      { id: 12, kind: 'group', name: '梁组', membership: 'explicit', attributes: {} },
      { id: 13, kind: 'storey', name: '楼层', attributes: {} },
    ],
  })
  assert.deepEqual(explicitGroupSummary(document), [
    { id: 11, name: '柱组', memberCount: 1 },
    { id: 12, name: '梁组', memberCount: 2 },
  ])
})

/* ─────────────────── 对话框 JSON 前置校验 ─────────────────── */

test('parseStages：按组写法通过；编组字段原样保留', () => {
  const parsed = parseStages(
    JSON.stringify([{ name: '第 1 段', activateGroups: [11], loads: [] }]),
    baseDocument(),
  )
  assert.equal(parsed.error, undefined)
  assert.deepEqual(parsed.stages, [{ name: '第 1 段', activateGroups: [11], loads: [] }])
})

test('parseStages：未知组 / resolved 组 / 空组 / 壳组 / 同阶段冲突各给出可读错误', () => {
  const document = baseDocument({
    members: [
      frame(1, [11]),
      { id: 2, kind: 'surface', groupIds: [12] },
      frame(3, [15]),
    ],
    groups: [
      { id: 11, kind: 'group', name: '柱组', membership: 'explicit', attributes: {} },
      { id: 12, kind: 'group', name: '板组', membership: 'explicit', attributes: {} },
      { id: 13, kind: 'storey', name: '楼层', attributes: {} },
      { id: 14, kind: 'group', name: '空组', membership: 'explicit', attributes: {} },
      { id: 15, kind: 'group', name: '梁组', membership: 'explicit', attributes: {} },
    ],
  })
  const unknown = parseStages(JSON.stringify([{ name: 's', activateGroups: [999] }]), document)
  assert.match(unknown.error, /999/)
  assert.match(unknown.error, /不存在/)

  const resolved = parseStages(JSON.stringify([{ name: 's', activateGroups: [13] }]), document)
  assert.match(resolved.error, /楼层/)
  assert.match(resolved.error, /explicit/)

  const empty = parseStages(JSON.stringify([{ name: 's', activateGroups: [14] }]), document)
  assert.match(empty.error, /空组/)
  assert.match(empty.error, /没有成员/)

  const shell = parseStages(JSON.stringify([{ name: 's', activateGroups: [12] }]), document)
  assert.equal(shell.error, undefined)
  assert.equal(shell.stages?.length, 1)

  const both = parseStages(
    JSON.stringify([{ name: 's', activateGroups: [15], deactivates: [3] }]),
    document,
  )
  assert.match(both.error, /同时激活与拆除/)

  const malformed = parseStages(
    JSON.stringify([{ name: 's', activateGroups: 'x' }]),
    document,
  )
  assert.match(malformed.error, /数组/)
})

test('parseStages：没有文档时保持旧行为（只做形状校验）', () => {
  const parsed = parseStages(JSON.stringify([{ name: 's', activateGroups: [999] }]))
  assert.deepEqual(parsed.stages, [{ name: 's', activateGroups: [999] }])
})
