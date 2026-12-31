/**
 * 混凝土设计截面解析（v8）：只接受单一矩形 part；polygon / 组合 / 其它形状
 * 显式拒绝，绝不按矩形近似。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { FrameSection, SectionPart } from '@building-in-one/bio-struct-analysis'

import { resolveRectSection } from './sections.ts'

function uniform(part: SectionPart): FrameSection {
  return { id: 'sec-1', name: `截面 ${part.shape}`, family: 'frame', kind: 'uniform', parts: [part] }
}

test('resolveRectSection：单一矩形 part → b/h', () => {
  const outcome = resolveRectSection(
    uniform({ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 }),
    undefined,
  )
  assert.equal(outcome.ok, true)
  if (outcome.ok) assert.deepEqual([outcome.section.b, outcome.section.h], [0.3, 0.6])
})

test('resolveRectSection：T / 槽 / 角 / Z 形显式拒绝（不按矩形近似）', () => {
  const parts: readonly SectionPart[] = [
    { id: 'part-1', role: 'steel', materialId: 'mat-1', shape: 'tee', height: 0.3, flangeWidth: 0.2, webThickness: 0.01, flangeThickness: 0.015 },
    { id: 'part-1', role: 'steel', materialId: 'mat-1', shape: 'channel', height: 0.2, flangeWidth: 0.073, webThickness: 0.007, flangeThickness: 0.011 },
    { id: 'part-1', role: 'steel', materialId: 'mat-1', shape: 'angle', legA: 0.1, legB: 0.08, thickness: 0.01 },
    { id: 'part-1', role: 'steel', materialId: 'mat-1', shape: 'zed', height: 0.2, flangeWidth: 0.07, webThickness: 0.0025, flangeThickness: 0.0025 },
  ]
  for (const part of parts) {
    const outcome = resolveRectSection(uniform(part), undefined)
    assert.equal(outcome.ok, false, `${part.shape} 必须被拒绝`)
    if (!outcome.ok) assert.match(outcome.reason, /只做矩形/u)
  }
})

test('resolveRectSection：polygon 显式拒绝并说明不按矩形近似', () => {
  const polygon = uniform({
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'polygon',
  } as unknown as SectionPart)
  const outcome = resolveRectSection(polygon, undefined)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.match(outcome.reason, /polygon/u)
    assert.match(outcome.reason, /不会按矩形近似/u)
  }
})

test('resolveRectSection：组合截面显式拒绝', () => {
  const composite: FrameSection = {
    id: 'sec-1',
    name: 'SRC',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC' },
    parts: [
      { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.4, height: 0.4 },
      { id: 'part-2', role: 'steel', materialId: 'mat-2', shape: 'I', height: 0.2, flangeWidth: 0.2, webThickness: 0.008, flangeThickness: 0.012, bottomFlangeWidth: 0.2, bottomFlangeThickness: 0.012 },
    ],
  }
  const outcome = resolveRectSection(composite, undefined)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.match(outcome.reason, /组合截面/u)
})

test('resolveRectSection：覆盖项 b/h 优先于文档截面', () => {
  const documentSection = uniform({
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'rect',
    width: 0.3,
    height: 0.6,
  })
  const outcome = resolveRectSection(documentSection, { b: 0.4, h: 0.8 })
  assert.equal(outcome.ok, true)
  if (outcome.ok) assert.deepEqual([outcome.section.b, outcome.section.h], [0.4, 0.8])
})
