/**
 * `isolatedNodes`（孤立结点 = 点画锚点）的**校验契约**。
 *
 * 这些断言锁住三件用户能看到的事：
 *
 *  1. 坏坐标（缺项 / NaN / 字符串）必须报 `node-malformed` 并继续检查下一条，
 *     而不是抛 TypeError 把整份文档挡在门外；
 *  2. 重复点、被构件端点取代的点只报 **warning**：它们不会让模型算错，报 error 会
 *     让用户"进不了编辑器去删它"；
 *  3. 这个字段不参与分析：校验通过与否与派生结果无关（派生层另有测试钉住
 *     "孤立结点不进 IR"）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from './document.ts'
import type { ProjectDocument } from './document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type { DocumentIssue } from './validate-document.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000002')

/** 一份自洽的最小文档：一根梁（端点 (0,0,0)–(6,0,0)）。 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: '孤立结点校验',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 1,
        materialId: 1,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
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

function issuesOf(doc: ProjectDocument): readonly DocumentIssue[] {
  return validateProjectDocument(doc, { specializations: new StructSpecializationRegistry() }).issues
}

/** 只挑某个错误码（其余问题由别的用例负责）。 */
function withCode(doc: ProjectDocument, code: string): readonly DocumentIssue[] {
  return issuesOf(doc).filter((issue) => issue.code === code)
}

test('isolatedNodes：省略 / 空数组都是合法文档，不产生任何问题', () => {
  assert.deepEqual(issuesOf(baseDocument()), [])
  assert.deepEqual(issuesOf({ ...baseDocument(), isolatedNodes: [] }), [])
})

test('isolatedNodes：合法坐标通过校验（不与构件端点重合时无问题）', () => {
  const doc: ProjectDocument = {
    ...baseDocument(),
    isolatedNodes: [
      [0, 3, 0],
      [3, 3, 0],
    ],
  }
  assert.deepEqual(issuesOf(doc), [])
})

test('isolatedNodes：坏坐标逐条报 node-malformed，且继续检查后面的条目', () => {
  // `as unknown as ProjectDocument`：运行时形状不可信，校验器承诺对畸形输入
  // 报问题而不抛异常——这里正是用类型断言把坏数据送进这条承诺。
  const doc = {
    ...baseDocument(),
    isolatedNodes: [
      [0, 3, 0],
      [1, 2],
      [Number.NaN, 0, 0],
      'not-a-point',
      [0, 0, 4],
    ],
  } as unknown as ProjectDocument
  const malformed = withCode(doc, 'node-malformed')
  assert.equal(malformed.length, 3, '三条坏坐标各报一条')
  assert.ok(malformed.every((issue) => issue.severity === 'error'))
  // subject 指到具体下标，界面才能定位（不是笼统的 "isolatedNodes 有错"）。
  assert.deepEqual(
    malformed.map((issue) => issue.subject),
    ['isolatedNodes[1]', 'isolatedNodes[2]', 'isolatedNodes[3]'],
  )
})

test('isolatedNodes：同一坐标重复只报 warning（不挡编辑）', () => {
  const doc: ProjectDocument = {
    ...baseDocument(),
    isolatedNodes: [
      [0, 3, 0],
      // 与上一条在 1e-6 m 容差内：量化到同一个 nodeKey。
      [0, 3, 0.0000001],
    ],
  }
  const issues = withCode(doc, 'node-duplicate')
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /isolatedNodes\[0\]/)
})

test('isolatedNodes：与构件端点重合只报 warning，并点名是哪根构件的哪一端', () => {
  const doc: ProjectDocument = { ...baseDocument(), isolatedNodes: [[0, 0, 0]] }
  const issues = withCode(doc, 'node-coincides-with-endpoint')
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /构件 1 的 i 端/)
  assert.match(issues[0]?.message ?? '', /建议删除/)
})

test('isolatedNodes：显式 null / 标量是坏数据（document-malformed），不是"没有"', () => {
  const nullDoc = { ...baseDocument(), isolatedNodes: null } as unknown as ProjectDocument
  const scalarDoc = { ...baseDocument(), isolatedNodes: 42 } as unknown as ProjectDocument
  assert.ok(withCode(nullDoc, 'document-malformed').length >= 1)
  assert.ok(withCode(scalarDoc, 'document-malformed').length >= 1)
})

test('isolatedNodes：不影响文档能否派生（校验器层面）——无 error 时 ok 为真', () => {
  const doc: ProjectDocument = { ...baseDocument(), isolatedNodes: [[0, 3, 0]] }
  const report = validateProjectDocument(doc, { specializations: new StructSpecializationRegistry() })
  assert.equal(report.ok, true)
})
