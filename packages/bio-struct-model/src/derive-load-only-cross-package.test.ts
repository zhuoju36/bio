/**
 * 派生侧切分计划与文档校验器切分成员口径的跨包对照（B-02）。
 *
 * 依赖 analysis 包把 `one-way` 纳入 `doubleDirectionLoadOnlySplitMembers`：
 * 同一份文档中，派生侧“被切成 >1 段”的边梁集合，必须等于校验器在边梁
 * `segments=2` 时报告 `member-segments-load-only-split-conflict` 的 subject 集合。
 * 覆盖矩形 two-way、非矩形（梯形）one-way、矩形 one-way 三种口径。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { validateDocumentForOpen } from '@building-in-one/bio-struct-analysis'
import type { DocumentIssue, Point3, SurfaceLoad } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import { normalizeDocumentV8 } from './document-build.ts'
import type { StructModel } from './model.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'

const C30 = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })
const BEAM = rectFrameSection('sec-5', '梁 300×600', 'mat-6', 0.3, 0.6)
const VIRTUAL = rectSurfaceSection('sec-8', '虚面', 'mat-6', 0.2)
const PATTERN_NAME = '楼面荷载样式'

function modelOf(
  corners: readonly Point3[],
  distribution: 'one-way' | 'two-way',
  segments: number | undefined,
): StructModel {
  const load: SurfaceLoad = {
    kind: 'surface',
    member: 1,
    direction: 'global-Z',
    q: -10_000,
    transfer: { target: 'frames', distribution },
  }
  return {
    name: '跨包对照',
    frameSections: [BEAM],
    surfaceSections: [VIRTUAL],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [corners[0]!, corners[2]!],
        corners,
      },
      ...corners.map((start, index) => ({
        id: 2 + index,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [start, corners[(index + 1) % corners.length]!],
        ...(segments === undefined ? {} : { segments }),
      })),
    ],
    patterns: [{ id: 10, name: PATTERN_NAME, kind: 'live', loads: [load] }],
    loadCases: [
      {
        name: '工况 1',
        type: 'linear-static',
        loads: [{ pattern: PATTERN_NAME, factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

/** 派生侧：被切分（>1 个单元）的边梁 id。 */
function derivedSplitSet(corners: readonly Point3[], distribution: 'one-way' | 'two-way'): Set<number> {
  const result = deriveAnalysisModel(modelOf(corners, distribution, undefined))
  const split = new Set<number>()
  for (const [memberId, elements] of result.memberToElements) {
    if (elements.length > 1) split.add(memberId)
  }
  return split
}

/** 校验器侧：给所有边梁写 segments=2，冲突 subject 即校验器认定的切分成员。 */
function validatorSplitSet(corners: readonly Point3[], distribution: 'one-way' | 'two-way'): Set<number> {
  const document = normalizeDocumentV8(modelOf(corners, distribution, 2))
  const issues: readonly DocumentIssue[] = validateDocumentForOpen(document)
  const split = new Set<number>()
  for (const issue of issues) {
    if (issue.code !== 'member-segments-load-only-split-conflict') continue
    if (typeof issue.subject === 'number') split.add(issue.subject)
  }
  return split
}

const RECT_6x4: readonly Point3[] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
]
const TRAPEZOID: readonly Point3[] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 3, 0],
]

test('跨包对照：矩形 two-way 的切分成员与校验器一致', () => {
  assert.deepEqual(
    [...validatorSplitSet(RECT_6x4, 'two-way')].sort((a, b) => a - b),
    [...derivedSplitSet(RECT_6x4, 'two-way')].sort((a, b) => a - b),
  )
})

test('跨包对照：非矩形 one-way 的切分成员与校验器一致', () => {
  assert.deepEqual(
    [...validatorSplitSet(TRAPEZOID, 'one-way')].sort((a, b) => a - b),
    [...derivedSplitSet(TRAPEZOID, 'one-way')].sort((a, b) => a - b),
  )
})

test('跨包对照：矩形 one-way 的切分成员与校验器一致', () => {
  assert.deepEqual(
    [...validatorSplitSet(RECT_6x4, 'one-way')].sort((a, b) => a - b),
    [...derivedSplitSet(RECT_6x4, 'one-way')].sort((a, b) => a - b),
  )
})
