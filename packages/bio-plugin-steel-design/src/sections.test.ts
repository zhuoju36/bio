/**
 * 钢结构设计：v8 截面 part → 设计截面规格（ADR-0059 P1-F 新增 T / 槽 / 角 / Z）。
 *
 * 这四种形状能解析出几何（A / W / 厚度）并带 `sectionForm`；设计流程只对
 * 双轴对称截面实现 GB 50017 的稳定 / 分类 / 抗震构造，其余形状由
 * `prepareMember` 显式跳过（本文件只测截面映射，不重复 y 全流程）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { FrameSection, SectionPart } from '@building-in-one/bio-struct-analysis'

import { computeDesignSection, isSectionFailure, sectionSpecOfDocument } from './sections.ts'

function uniform(part: SectionPart): FrameSection {
  return { id: 'sec-1', name: `截面 ${part.shape}`, family: 'frame', kind: 'uniform', parts: [part] }
}

test('sectionSpecOfDocument：T / 槽钢 / 角钢 / Z 形都允许（参数口径与形状注册表一致）', () => {
  const cases: readonly {
    readonly part: SectionPart
    readonly shape: 'tee' | 'channel' | 'angle' | 'zed'
    readonly params: Readonly<Record<string, number>>
  }[] = [
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: 'mat-1',
        shape: 'tee',
        height: 0.3,
        flangeWidth: 0.2,
        webThickness: 0.01,
        flangeThickness: 0.015,
      },
      shape: 'tee',
      params: { h: 0.3, bf: 0.2, tw: 0.01, tf: 0.015 },
    },
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: 'mat-1',
        shape: 'channel',
        height: 0.2,
        flangeWidth: 0.073,
        webThickness: 0.007,
        flangeThickness: 0.011,
      },
      shape: 'channel',
      params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 },
    },
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: 'mat-1',
        shape: 'angle',
        legA: 0.1,
        legB: 0.08,
        thickness: 0.01,
      },
      shape: 'angle',
      params: { a: 0.1, b: 0.08, t: 0.01 },
    },
    {
      part: {
        id: 'part-1',
        role: 'steel',
        materialId: 'mat-1',
        shape: 'zed',
        height: 0.2,
        flangeWidth: 0.07,
        webThickness: 0.0025,
        flangeThickness: 0.0025,
      },
      shape: 'zed',
      params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 },
    },
  ]

  for (const item of cases) {
    const spec = sectionSpecOfDocument(uniform(item.part))
    assert.equal(isSectionFailure(spec), false, `${item.shape} 必须被允许`)
    if (isSectionFailure(spec)) continue
    assert.equal(spec.shape, item.shape)
    assert.deepEqual(spec.params, item.params)
  }
})

test('computeDesignSection：四种形状给出正的 A / W / 厚度，并标注截面形式', () => {
  const expectations = [
    { spec: { shape: 'tee' as const, params: { h: 0.3, bf: 0.2, tw: 0.01, tf: 0.015 } }, form: 'single-symmetric' },
    { spec: { shape: 'channel' as const, params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 } }, form: 'single-symmetric' },
    { spec: { shape: 'zed' as const, params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 } }, form: 'single-symmetric' },
    { spec: { shape: 'angle' as const, params: { a: 0.1, b: 0.08, t: 0.01 } }, form: 'asymmetric' },
  ] as const
  for (const { spec, form } of expectations) {
    const outcome = computeDesignSection(spec)
    assert.equal(outcome.ok, true, `${spec.shape} 必须能算几何`)
    if (!outcome.ok) continue
    assert.equal(outcome.sectionForm, form)
    assert.ok(outcome.A > 0 && outcome.Wx > 0 && outcome.Wy > 0, `${spec.shape} 的 A / W 必须为正`)
    assert.ok(outcome.thicknessMm > 0)
    assert.ok(outcome.height > 0)
  }
})

test('sectionSpecOfDocument：H / 箱形 / 圆管仍标为双轴对称', () => {
  const h = computeDesignSection({ shape: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 } })
  const box = computeDesignSection({ shape: 'box', params: { b: 0.3, h: 0.3, t: 0.012 } })
  const ring = computeDesignSection({ shape: 'ring', params: { d: 0.4, t: 0.012 } })
  for (const outcome of [h, box, ring]) {
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.equal(outcome.sectionForm, 'doubly-symmetric')
  }
})

test('polygon：显式不支持，不按矩形 / 箱形套设计截面', () => {
  const polygon = uniform({
    id: 'part-1',
    role: 'steel',
    materialId: 'mat-1',
    shape: 'polygon',
  } as unknown as SectionPart)
  const spec = sectionSpecOfDocument(polygon)
  assert.equal(isSectionFailure(spec), true)
  if (!isSectionFailure(spec)) return
  assert.match(spec.reason, /polygon/u)
  assert.match(spec.reason, /不会静默按矩形或箱形计算/u)
})

test('组合截面仍显式拒绝（不会取主材当均质截面）', () => {
  const composite: FrameSection = {
    id: 'sec-1',
    name: 'SRC',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC' },
    parts: [
      { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.4, height: 0.4 },
      { id: 'part-2', role: 'steel', materialId: 'mat-2', shape: 'I', height: 0.2, flangeWidth: 0.2, webThickness: 0.008, flangeThickness: 0.012 },
    ],
  }
  const spec = sectionSpecOfDocument(composite)
  assert.equal(isSectionFailure(spec), true)
  if (isSectionFailure(spec)) assert.match(spec.reason, /组合截面/u)
})
