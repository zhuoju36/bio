import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { FrameSection } from '@building-in-one/bio-struct-analysis'

import { computeDesignSection, isSectionFailure, sectionSpecOfDocument } from './sections.ts'

const rectSection = {
  id: 'sec-1',
  name: '木梁 200×400',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'other', materialId: 'mat-1', shape: 'rect', width: 0.2, height: 0.4 }],
} as unknown as FrameSection

test('矩形截面几何：Ix=bh³/12（强轴）、Iy=hb³/12（弱轴）、W、i', () => {
  const outcome = computeDesignSection({ shape: 'rect', params: { b: 0.2, h: 0.4 } })
  assert.ok(outcome.ok)
  assert.ok(Math.abs(outcome.A - 0.08) < 1e-12)
  assert.ok(Math.abs(outcome.Ix - (0.2 * 0.4 ** 3) / 12) < 1e-15)
  assert.ok(Math.abs(outcome.Iy - (0.4 * 0.2 ** 3) / 12) < 1e-15)
  assert.ok(Math.abs(outcome.Wx - (0.2 * 0.4 ** 2) / 6) < 1e-15)
  assert.ok(Math.abs(outcome.ix - 0.4 / Math.sqrt(12)) < 1e-12)
  assert.equal(outcome.shortSide, 0.2)
  assert.equal(outcome.label, '矩形 200×400')
})

test('文档截面：均匀单 rect part 可解析；组合/非 rect 显式拒绝', () => {
  const spec = sectionSpecOfDocument(rectSection)
  assert.ok(!isSectionFailure(spec))
  if (!isSectionFailure(spec)) assert.deepEqual(spec, { shape: 'rect', params: { b: 0.2, h: 0.4 } })

  const composite = {
    ...rectSection,
    kind: 'composite',
    parts: [rectSection.parts[0], rectSection.parts[0]],
  } as unknown as FrameSection
  const compSpec = sectionSpecOfDocument(composite)
  assert.ok(isSectionFailure(compSpec))
  if (isSectionFailure(compSpec)) assert.match(compSpec.reason, /组合截面/)

  const circle = {
    ...rectSection,
    parts: [{ ...rectSection.parts[0], shape: 'circle', diameter: 0.3 }],
  } as unknown as FrameSection
  const circleSpec = sectionSpecOfDocument(circle)
  assert.ok(isSectionFailure(circleSpec))
  if (isSectionFailure(circleSpec)) assert.match(circleSpec.reason, /rect/)
})

test('设计截面：非 rect / 缺 b,h / 负尺寸显式拒绝', () => {
  const wrongShape = computeDesignSection({ shape: 'box' as 'rect', params: { b: 0.2, h: 0.4 } })
  assert.equal(wrongShape.ok, false)
  if (!wrongShape.ok) assert.match(wrongShape.reason, /矩形/)

  const missing = computeDesignSection({ shape: 'rect', params: { b: 0.2 } })
  assert.equal(missing.ok, false)

  const negative = computeDesignSection({ shape: 'rect', params: { b: 0.2, h: -0.4 } })
  assert.equal(negative.ok, false)
})
