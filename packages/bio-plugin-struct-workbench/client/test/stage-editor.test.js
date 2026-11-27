/**
 * 施工阶段结构化编辑器的**纯模型**测试（P7.3）。
 *
 * 覆盖决策点（不是行数）：
 *  - 增 / 删 / 上移下移改的是**数组顺序**（施工顺序），空数组 / 越界不抛；
 *  - 行 ⇄ 文档阶段 ⇄ JSON 三向转换：规范化（去重升序、空集合省略、trim）与
 *    未知字段保留；非法 JSON **不覆盖**已编辑的行（返回 error 且没有 rows）；
 *  - 校验定位到「第几阶段 + 哪个字段」，覆盖未知组 / resolved 组 / 空组 /
 *    同阶段激活∩拆除 / 跨阶段重复 / 拆除未激活 / 构件不存在 / 第 1 阶段为空 /
 *    重复阶段名 / 荷载系数；
 *  - 预览按「前 k 阶段并集 − 已拆除」算，编组按当前文档展开（成员数如实）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  insertStageRow,
  moveStageRow,
  newStageRow,
  removeStageRow,
  stageRowsFromJson,
  stageRowsFromSpec,
  stageRowsJson,
  stageSpecFromRows,
  validateStageRows,
} from '../stage-editor.js'

/**
 * 两根框架（组 12，纯杆系）+ 一块面（组 15，壳组）+ 一根不在组里的框架；
 * 另有空组 13 与 resolved 组 14。
 *
 * 壳组 15 单独放：ADR-0036 D5 规定"展开后含非 2 结点单元"是派生前置 fail-closed，
 * 组 12 必须只有框架，才能表达"合法的按组施工"。
 */
function fixtureDocument() {
  return {
    members: [
      { id: 1, kind: 'frame', groupIds: [12] },
      { id: 2, kind: 'frame', groupIds: [12] },
      { id: 3, kind: 'surface', groupIds: [15] },
      { id: 4, kind: 'frame', groupIds: [] },
    ],
    groups: [
      { id: 12, name: '首段组', membership: 'explicit', attributes: {} },
      { id: 13, name: '空组', membership: 'explicit', attributes: {} },
      { id: 14, name: '层 1', kind: 'floor', attributes: {} },
      { id: 15, name: '板组', membership: 'explicit', attributes: {} },
    ],
  }
}

function codesOf(result) {
  return result.issues.map((issue) => issue.code)
}

function issueOf(result, code) {
  return result.issues.find((issue) => issue.code === code)
}

/* ────────────────────── 1. 增 / 删 / 排序 ────────────────────── */

test('新增阶段：插在指定阶段之后、默认名避开已有名字、空列表可插入', () => {
  const rows = [newStageRow(0), newStageRow(1)]
  const inserted = insertStageRow(rows, 0)
  assert.equal(inserted.length, 3)
  assert.notEqual(inserted[1], undefined)
  const names = inserted.map((row) => row.name)
  assert.equal(new Set(names).size, 3, `新增阶段不能产生重复默认名：${names.join(',')}`)

  const empty = insertStageRow([], -1)
  assert.equal(empty.length, 1)
  assert.equal(empty[0].activates.length, 0)

  const appended = insertStageRow(rows, 99)
  assert.equal(appended.length, 3)
  assert.equal(appended[2].name.includes('3'), true)
})

test('删除 / 上移下移：越界返回原顺序，不抛', () => {
  const rows = [newStageRow(0), newStageRow(1), newStageRow(2)]
  const removed = removeStageRow(rows, 1)
  assert.equal(removed.length, 2)
  assert.deepEqual(removed.map((row) => row.name), [rows[0].name, rows[2].name])
  assert.equal(removeStageRow(rows, 9).length, 3, '越界删除不动')
  assert.equal(removeStageRow(rows, -1).length, 3)

  const moved = moveStageRow(rows, 0, 1)
  assert.deepEqual(moved.map((row) => row.name), [rows[1].name, rows[0].name, rows[2].name])
  assert.deepEqual(
    moveStageRow(rows, 0, -1).map((row) => row.name),
    rows.map((row) => row.name),
    '第一个再上移不动',
  )
  assert.deepEqual(
    moveStageRow(rows, 2, 1).map((row) => row.name),
    rows.map((row) => row.name),
    '最后一个再下移不动',
  )
  // 入参不被修改（界面据此比较引用决定重画）。
  assert.deepEqual(rows.map((row) => row.name), [rows[0].name, rows[1].name, rows[2].name])
})

test('增删 / 排序直接决定保存后的阶段顺序（数组顺序 = 施工顺序）', () => {
  let rows = [newStageRow(0)]
  rows[0] = { ...rows[0], name: '第 1 段', activates: [1] }
  rows = insertStageRow(rows, 0)
  rows[1] = { ...rows[1], name: '第 2 段', activateGroups: [12] }
  rows = insertStageRow(rows, 1)
  rows[2] = { ...rows[2], name: '第 3 段', deactivateGroups: [12] }

  const spec = stageSpecFromRows(rows)
  assert.deepEqual(
    spec.map((stage) => stage.name),
    ['第 1 段', '第 2 段', '第 3 段'],
  )

  const reordered = moveStageRow(rows, 2, -1)
  assert.deepEqual(
    stageSpecFromRows(reordered).map((stage) => stage.name),
    ['第 1 段', '第 3 段', '第 2 段'],
    '上移 = 把该阶段提前施工',
  )
  assert.equal(stageSpecFromRows(removeStageRow(rows, 1)).length, 2)
})

/* ────────────────── 2. 行 ⇄ 文档 ⇄ JSON 三向转换 ────────────────── */

test('行 → 文档阶段：id 去重升序、空集合省略字段、名称 trim、未知字段保留', () => {
  const rows = [
    {
      name: '  第 1 段  ',
      activates: [4, 2, 2, 1],
      deactivates: [],
      activateGroups: [13, 12],
      deactivateGroups: [],
      loads: [{ pattern: '恒载样式', factor: '1.2' }],
      extras: { note: '未来字段', phase: 'x' },
    },
  ]
  const spec = stageSpecFromRows(rows)
  assert.deepEqual(spec[0], {
    note: '未来字段',
    phase: 'x',
    name: '第 1 段',
    activates: [1, 2, 4],
    activateGroups: [12, 13],
    loads: [{ pattern: '恒载样式', factor: 1.2 }],
  })
  assert.equal(Object.hasOwn(spec[0], 'deactivates'), false, '空集合省略字段')
  assert.equal(Object.hasOwn(spec[0], 'deactivateGroups'), false)
  assert.equal(Object.hasOwn(spec[0], 'loads'), true)
})

test('文档阶段 → 行：畸形输入按空集合，不抛；未知字段进 extras', () => {
  const rows = stageRowsFromSpec([
    {
      name: 12,
      activates: '1,2',
      deactivates: [Number.NaN, -1, 0, 1.5],
      activateGroups: [12, 'x'],
      loads: [{ pattern: '恒载样式', factor: 2 }, null, { pattern: 5 }],
      note: '保留',
    },
    null,
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].name, '')
  assert.deepEqual(rows[0].activates, [])
  assert.deepEqual(rows[0].deactivates, [])
  assert.deepEqual(rows[0].activateGroups, [12])
  assert.deepEqual(rows[0].loads, [
    { pattern: '恒载样式', factor: '2' },
    { pattern: '', factor: '1' },
  ])
  assert.deepEqual(rows[0].extras, { note: '保留' })
  assert.equal(rows[1].name, '')
})

test('JSON 双向往返：行 → JSON → 行 的内容逐项一致（规范化幂等）', () => {
  const rows = [
    {
      ...newStageRow(0),
      name: '第 1 段',
      activates: [4, 1],
      activateGroups: [12],
      loads: [{ pattern: '恒载样式', factor: '1' }],
    },
    { ...newStageRow(1), name: '第 2 段', deactivateGroups: [13] },
  ]
  const text = stageRowsJson(rows)
  const parsed = stageRowsFromJson(text)
  assert.equal(parsed.error, undefined, parsed.error)
  const roundTripped = parsed.rows
  assert.deepEqual(
    roundTripped.map((row) => ({
      name: row.name,
      activates: row.activates,
      activateGroups: row.activateGroups,
      deactivateGroups: row.deactivateGroups,
      loads: row.loads,
    })),
    [
      {
        name: '第 1 段',
        activates: [1, 4],
        activateGroups: [12],
        deactivateGroups: [],
        loads: [{ pattern: '恒载样式', factor: '1' }],
      },
      {
        name: '第 2 段',
        activates: [],
        activateGroups: [],
        deactivateGroups: [13],
        loads: [],
      },
    ],
  )
  // 再序列化一次必须逐字相同（JSON 模式与结构模式不会互相"抖动"）。
  assert.equal(stageRowsJson(roundTripped), text)
})

test('JSON 解析失败 / 不是数组 / 空数组 / 项不是对象：返回可读错误且没有 rows', () => {
  for (const [text, code] of [
    ['', 'workbench.stage.json-empty'],
    ['{', 'workbench.stage.json-invalid'],
    ['{"name":"第 1 段"}', 'workbench.stage.json-array'],
    ['[]', 'workbench.stage.json-empty-array'],
    ['[null]', 'workbench.stage.json-object'],
    ['[1, 2]', 'workbench.stage.json-object'],
  ]) {
    const parsed = stageRowsFromJson(text)
    assert.equal(parsed.rows, undefined, `${text} 不应产出半份行`)
    assert.equal(typeof parsed.error, 'string')
    // 词条里带 code 的对应键存在；错误文案本身可读（非空、不含 undefined）。
    assert.ok(parsed.error.length > 0)
    if (code !== 'workbench.stage.json-invalid') {
      assert.ok(!parsed.error.includes('undefined'), parsed.error)
    }
  }
})

/* ────────────────────── 3. 校验：定位到阶段 + 字段 ────────────────────── */

test('校验-编组：未知组 / resolved 组 / 空组都定位到阶段与字段', () => {
  const document = fixtureDocument()
  const rows = [
    { ...newStageRow(0), name: 'S1', activateGroups: [12] },
    { ...newStageRow(1), name: 'S2', activateGroups: [999] },
    { ...newStageRow(2), name: 'S3', activateGroups: [14] },
    { ...newStageRow(3), name: 'S4', deactivateGroups: [13] },
  ]
  const result = validateStageRows(document, rows)
  const missing = issueOf(result, 'stage-group-missing')
  assert.equal(missing?.stageIndex, 1)
  assert.equal(missing?.field, 'spec.stages.1.activateGroups')
  assert.ok(missing?.message.includes('999'), missing?.message)

  const notExplicit = issueOf(result, 'stage-group-not-explicit')
  assert.equal(notExplicit?.stageIndex, 2)
  assert.equal(notExplicit?.field, 'spec.stages.2.activateGroups')
  assert.ok(notExplicit?.message.includes('层 1'), notExplicit?.message)

  const empty = issueOf(result, 'stage-group-empty')
  assert.equal(empty?.stageIndex, 3)
  assert.equal(empty?.field, 'spec.stages.3.deactivateGroups')
  assert.ok(empty?.message.includes('空组') || empty?.message.includes('没有成员'), empty?.message)
})

test('校验-编组展开后含壳：stage-group-non-2node（派生前置 fail-closed）', () => {
  const document = fixtureDocument()
  const rows = [{ ...newStageRow(0), name: 'S1', activateGroups: [15] }]
  const result = validateStageRows(document, rows)
  const issue = issueOf(result, 'stage-group-non-2node')
  assert.equal(issue?.stageIndex, 0)
  assert.equal(issue?.field, 'spec.stages.0.activateGroups')
  assert.ok((issue?.message ?? '').includes('2 节点') || (issue?.message ?? '').includes('2 结点'), issue?.message)
  assert.ok((issue?.message ?? '').includes('板组'), issue?.message)
})

test('校验-集合：同阶段激活∩拆除 / 跨阶段重复 / 拆除未激活都报，且能定位', () => {
  const document = fixtureDocument()
  const rows = [
    { ...newStageRow(0), name: 'S1', activates: [1, 2] },
    // 第 2 阶段：2 已激活 → 重复；1 同时激活 + 拆除 → 同阶段冲突。
    { ...newStageRow(1), name: 'S2', activates: [1, 2], deactivates: [1] },
    // 第 3 阶段：4 从未激活 → 拆除未激活。
    { ...newStageRow(2), name: 'S3', deactivates: [4] },
  ]
  const result = validateStageRows(document, rows)
  const codes = codesOf(result)
  assert.ok(codes.includes('stage-member-both'), codes.join(','))
  assert.ok(codes.includes('stage-member-duplicate'), codes.join(','))
  assert.ok(codes.includes('stage-deactivate-inactive-member'), codes.join(','))
  assert.equal(issueOf(result, 'stage-member-both')?.stageIndex, 1)
  assert.equal(issueOf(result, 'stage-member-duplicate')?.stageIndex, 1)
  assert.equal(issueOf(result, 'stage-deactivate-inactive-member')?.stageIndex, 2)
  assert.equal(issueOf(result, 'stage-member-duplicate')?.field, 'spec.stages.1.activates')
})

test('校验-拆了再装：更早阶段拆除后重新激活 → stage-activate-deactivated-member', () => {
  const document = fixtureDocument()
  const rows = [
    { ...newStageRow(0), name: 'S1', activates: [1, 2] },
    { ...newStageRow(1), name: 'S2', deactivates: [1] },
    { ...newStageRow(2), name: 'S3', activates: [1] },
  ]
  const result = validateStageRows(document, rows)
  const issue = issueOf(result, 'stage-activate-deactivated-member')
  assert.equal(issue?.stageIndex, 2)
  assert.ok((issue?.message ?? '').includes('拆了再装') || (issue?.message ?? '').includes('不支持'))
})

test('校验-第 1 阶段为空 / 重复阶段名 / 构件不存在 / 荷载系数非法', () => {
  const document = fixtureDocument()
  const rows = [
    { ...newStageRow(0), name: '同名阶段', activates: [] },
    { ...newStageRow(1), name: '同名阶段', activates: [777], loads: [{ pattern: '恒载', factor: 'x' }] },
  ]
  const result = validateStageRows(document, rows)
  const codes = codesOf(result)
  assert.ok(codes.includes('stage-first-empty'), codes.join(','))
  assert.ok(codes.includes('stage-name-duplicate'), codes.join(','))
  assert.ok(codes.includes('stage-member-missing'), codes.join(','))
  assert.ok(codes.includes('stage-load-factor-invalid'), codes.join(','))
  assert.equal(issueOf(result, 'stage-first-empty')?.stageIndex, 0)
  assert.equal(issueOf(result, 'stage-name-duplicate')?.stageIndex, 1)
  assert.equal(issueOf(result, 'stage-member-missing')?.field, 'spec.stages.1.activates')
  assert.equal(
    issueOf(result, 'stage-load-factor-invalid')?.field,
    'spec.stages.1.loads.0.factor',
  )

  const nameless = validateStageRows(document, [{ ...newStageRow(0), name: '   ', activates: [1] }])
  assert.ok(codesOf(nameless).includes('stage-name-invalid'), codesOf(nameless).join(','))
})

test('校验-合法三阶段（按组激活 / 拆除）零问题', () => {
  const document = fixtureDocument()
  const rows = [
    { ...newStageRow(0), name: '第 1 段', activateGroups: [12] },
    { ...newStageRow(1), name: '第 2 段', activates: [4], loads: [{ pattern: '恒载', factor: '1' }] },
    { ...newStageRow(2), name: '第 3 段', deactivateGroups: [12] },
  ]
  const result = validateStageRows(document, rows)
  assert.deepEqual(
    result.issues.map((issue) => `${issue.field}:${issue.code}`),
    [],
  )
})

/* ────────────────────── 4. 阶段活动集预览 ────────────────────── */

test('预览：前 k 阶段并集 − 已拆除；编组按当前文档展开（成员数如实）', () => {
  const document = fixtureDocument()
  const rows = [
    { ...newStageRow(0), name: '第 1 段', activateGroups: [12] },
    { ...newStageRow(1), name: '第 2 段', activates: [4] },
    { ...newStageRow(2), name: '第 3 段', deactivateGroups: [12] },
  ]
  const { preview } = validateStageRows(document, rows)
  assert.equal(preview.length, 3)
  assert.equal(preview[0].activeCount, 2, '组 12 展开 = 2 根框架')
  assert.deepEqual(preview[0].activateGroups, [{ groupId: 12, memberCount: 2 }])
  assert.equal(preview[1].activeCount, 3, '并集 = 2 + 手写的 4')
  assert.equal(preview[2].activeCount, 1, '第 3 阶段拆除组 12 后只剩 4')
  assert.deepEqual(preview[2].activeMemberIds, [4])

  // 预览不会把不存在的构件算进去（校验收到的 id 与预览计数一致）。
  const withMissing = validateStageRows(document, [
    { ...newStageRow(0), name: 'S1', activates: [1, 777] },
  ])
  assert.equal(withMissing.preview[0].activeCount, 1)
})
