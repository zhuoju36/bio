/**
 * 派生期 **悬空端点** warning（`link-dangling-endpoint`）。
 *
 * 背景（实测）：最自然的"半刚性节点"写法是
 *
 * ```
 * 悬臂端点 (6,0,4) ──Link(kz=1e6)── 自由点 (6,0,3.999)
 * ```
 *
 * 那个自由点只有这条 Link 的 6 个刚度，`k = 0` 的分量完全不连接，求解直接报
 * `MATRIX_SINGULAR`——错误离原因太远（"奇异矩阵"看不出是哪条连接）。派生必须在
 * 用户求解前点名**连接单元 id、端点序号与坐标**。
 *
 * 这里锁三件事：
 *  1. 只被一条 Link 引用的端点 → 有 warning，文案含 id / 端点 / 坐标（3 位小数）；
 *  2. 两端都落在构件上 → **没有**这条 warning（否则每条正常 Link 都报警）；
 *  3. 同结点自连接 → 只有 `link-self-connection`，不重复报"悬空"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { DocumentLink } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { DerivationResult } from './derive.ts'
import { rectFrameSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

/** 一根悬臂梁 (0,0,4)–(6,0,4)，可派生；Link 会按坐标与它的端点合并结点。 */
function baseDocument(links?: readonly DocumentLink[]): TestDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '悬空端点',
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
        sectionId: 'sec-4',
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10 })],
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

function link(overrides: Partial<Omit<DocumentLink, 'id'>> & { readonly id: number }): DocumentLink {
  return {
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: [0, 0, 1e6, 0, 0, 0],
    ...overrides,
  }
}

function danglingWarnings(result: DerivationResult): readonly string[] {
  return result.warnings
    .filter((warning) => warning.code === 'link-dangling-endpoint')
    .map((warning) => warning.message)
}

test('派生 warning：Link 的自由端点只被该连接引用 → 点名单元 id、端点 j 与坐标', () => {
  const document = baseDocument([link({ id: 1 })])
  const result = deriveAnalysisModel(document)

  // 派生本身必须成功（warning 不阻止）：一根梁 + 一条 Link。
  assert.deepEqual(
    result.model.elements.map((element) => element.type),
    ['frame3d', 'link'],
  )
  const messages = danglingWarnings(result)
  assert.equal(messages.length, 1, `应恰好一条悬空端点 warning，实际：${JSON.stringify(messages)}`)
  const message = messages[0] ?? ''
  assert.match(message, /连接单元 #2/, '必须点名连接单元 id（梁是 #1，Link 是 #2）')
  assert.match(message, /Link 1/, '必须点名文档层 Link id')
  assert.match(message, /端点 j/, '必须给端点序号（i / j）')
  assert.match(message, /\(6\.000, 0\.000, 3\.999\)/, '坐标保留 3 位小数')
  assert.match(message, /MATRIX_SINGULAR/, '要说明后果（求解会失败）')
  assert.match(message, /连到构件\/板|加一个支座/, '要给出可操作的下一步')
  // 已经连在梁上的端点 i 不能出现在悬空清单里。
  assert.ok(!message.includes('端点 i'), '梁上的端点 i 不应被判为悬空')
})

test('派生 warning：两端都连在构件上 → **没有**悬空端点 warning', () => {
  // 从悬臂端点回到固定端：两个坐标都落在既有构件结点上，各自由构件提供刚度。
  const document = baseDocument([
    link({
      id: 1,
      positions: [
        [6, 0, 4],
        [0, 0, 4],
      ],
    }),
  ])
  const result = deriveAnalysisModel(document)
  assert.equal(result.model.elements.filter((element) => element.type === 'link').length, 1)
  assert.deepEqual(danglingWarnings(result), [], '两端都有构件刚度，不该报悬空')
})

test('派生 warning：被两条 Link 共用的中间结点不报，真正悬空的外端各报一条', () => {
  const document = baseDocument([
    link({
      id: 1,
      positions: [
        [6, 0, 4],
        [6, 0, 3.999],
      ],
    }),
    link({
      id: 2,
      positions: [
        [6, 0, 3.999],
        [6, 0, 3.998],
      ],
    }),
  ])
  const result = deriveAnalysisModel(document)
  const messages = danglingWarnings(result)
  // (6,0,4) 落在梁端点上 → 有构件刚度，不报；
  // (6,0,3.999) 被两条 Link 引用 → 不满足"只被一个单元引用"，不报；
  // (6,0,3.998) 只被 Link 2 引用 → 报一条。
  assert.equal(messages.length, 1, `应只有一条悬空端点 warning，实际：${JSON.stringify(messages)}`)
  assert.equal(
    messages.filter((message) => message.includes('(6.000, 0.000, 3.998)')).length,
    1,
  )
  assert.equal(
    messages.filter((message) => message.includes('(6.000, 0.000, 4.000)')).length,
    0,
    '梁端点上已有构件刚度，不报',
  )
  assert.equal(
    messages.filter((message) => message.includes('(6.000, 0.000, 3.999)')).length,
    0,
    '被两条 Link 共用的中间结点不满足"只被一个单元引用"',
  )
})

test('派生 warning：同结点自连接只报 self-connection，不重复报悬空端点', () => {
  const document = baseDocument([
    link({
      id: 1,
      positions: [
        [7, 0, 4],
        [7, 0, 4],
      ],
    }),
  ])
  const result = deriveAnalysisModel(document)
  assert.ok(
    result.warnings.some((warning) => warning.code === 'link-self-connection'),
    '自连接必须报 link-self-connection',
  )
  assert.deepEqual(danglingWarnings(result), [], '同一件事不该再报一条"悬空端点"')
})
