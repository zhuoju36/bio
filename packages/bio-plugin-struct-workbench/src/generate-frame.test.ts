/**
 * 编排服务的 `generateFrame`：一条撤销步、失败不留半成品、不自动求解。
 *
 * 生成器本身的坐标 / 数量 / 角点顺序由 `bio-struct-model` 的
 * `generate-frame.test.ts` 覆盖；这里只验证**服务边界**的语义：
 * 它是否经过 `edit()`（撤销、事件、校验同一套路径）、是否悄悄自动重算、
 * 以及错误路径会不会在文档里留下半成品。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import type { FrameGenerationOptions, StructDocumentChangedPayload } from './services.ts'
import { StructWorkbench } from './workbench.ts'

/** 空工程（v8 坐标构造输入）：生成器就是要把规则框架加进这样一份还没有实体的文档。 */
function emptyDocument(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '空工程',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
  return documentV8FromCoordinates(source).document
}

function baseOptions(): FrameGenerationOptions {
  return {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 3.6, 3.6] },
    defaults: {},
    want: { slabs: true },
    load: { floorDead: 5000 },
  }
}

function createWorkbench(): {
  readonly workbench: StructWorkbench
  readonly documentChanged: StructDocumentChangedPayload[]
} {
  const documentChanged: StructDocumentChangedPayload[] = []
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: (payload) => {
      documentChanged.push(payload)
    },
    emitResultChanged: () => {},
    now: () => 1_000,
  })
  return { workbench, documentChanged }
}

test('generateFrame：报告数量、check() 无 error、派生得到 48 结点 / 105 单元', () => {
  const { workbench } = createWorkbench()
  workbench.open(emptyDocument())

  const report = workbench.generateFrame(baseOptions())
  assert.equal(report.nodes, 48)
  assert.equal(report.members, 105)
  assert.equal(report.slabs, 18)
  assert.equal(report.supports, 12)
  assert.equal(report.stories, 3)

  const document = workbench.document()
  assert.equal(document.members.length, 105)
  // 支座是结点属性（ADR-0057）：报告计数 == 带支座的结点数。
  assert.equal(document.joints.filter((joint) => joint.support !== undefined).length, 12)
  assert.equal(document.patterns[0]?.loads.length, 18)

  // check() 是现算的文档校验；生成出来的文档必须能直接进入分析入口。
  const check = workbench.check()
  assert.equal(check.ok, true)
  assert.deepEqual(
    check.issues.filter((issue) => issue.severity === 'error'),
    [],
  )

  const derived = workbench.derivedModel()
  assert.ok(derived, '生成后的文档必须可派生')
  assert.equal(derived.model.nodes.length, 48)
  assert.equal(derived.model.elements.length, 105)
})

test('generateFrame：一次撤销回到生成前（整个生成只占一条撤销步）', () => {
  const { workbench } = createWorkbench()
  workbench.open(emptyDocument())
  const before = workbench.document()

  workbench.generateFrame(baseOptions())
  assert.equal(workbench.document().members.length, 105)

  // 服务的唯一写入口是 edit()；撤销也走它，才能验证"命令栈只 +1"。
  workbench.edit((store) => {
    assert.equal(store.undo(), true)
  })
  assert.deepEqual(workbench.document(), before)

  workbench.edit((store) => {
    assert.equal(store.redo(), true)
  })
  assert.equal(workbench.document().members.length, 105)
})

test('generateFrame：不自动求解（result() 仍为 undefined，stale 不假装有效）', () => {
  const { workbench } = createWorkbench()
  workbench.open(emptyDocument())
  workbench.generateFrame(baseOptions())

  assert.equal(workbench.result(), undefined, '生成是编辑，不是求解：不该凭空冒出结果')
  assert.equal(workbench.stale, false, '从未求解过时没有"过期结果"这回事')
})

test('generateFrame：失败不留半成品，错误指向具体输入', () => {
  const { workbench } = createWorkbench()
  workbench.open(emptyDocument())
  const before = workbench.document()

  const options: FrameGenerationOptions = {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 0, 3.6] },
    defaults: {},
    want: { slabs: true },
    load: { floorDead: 5000 },
  }
  assert.throws(
    () => workbench.generateFrame(options),
    /第 2 层高必须为正，当前 0/,
  )
  assert.deepEqual(workbench.document(), before, '失败后文档必须原封不动')
})

test('generateFrame：发 struct/document-changed，失效面含 result', () => {
  const { workbench, documentChanged } = createWorkbench()
  workbench.open(emptyDocument())
  const openEvents = documentChanged.length

  workbench.generateFrame(baseOptions())
  assert.equal(documentChanged.length, openEvents + 1)
  const payload = documentChanged[documentChanged.length - 1]
  assert.ok(payload)
  assert.ok(
    payload.invalidated.includes('result'),
    '生成改变了模型，结果必须失效（否则旧结果会被当成当前模型的结果）',
  )
  assert.deepEqual(
    payload.issues.filter((issue) => issue.severity === 'error'),
    [],
  )
  assert.equal(payload.analysisBlocked, false)
})

test('generateFrame：未打开文档时抛可操作错误，而不是 TypeError', () => {
  const { workbench } = createWorkbench()
  assert.throws(() => workbench.generateFrame(baseOptions()), /还没有打开文档/)
})
