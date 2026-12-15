/**
 * P5.2b **实体材料非线性**的派生契约（ADR-0049）。
 *
 * 决策点：
 *  - 线性 / 模态：8 顶点 → `hex8`（旧行为）；
 *  - 几何非线性（`nonlinearity` 缺省 / `'geometric'`）：8 顶点 → `hex8-tl`，
 *    props 不带 `fy` / `hardening`（旧文档 IR 逐位不变）；
 *  - 材料非线性（`'material'`）：8 顶点 → `hex8-j2`，props 带 `fy` / `hardening`
 *    （H 缺省写 0）；缺 `fy`、tet4、框架 / 面、与几何 / 线性工况混用一律显式拒绝。
 *  - 规则指纹升到 `default/v31`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { LoadPattern, StructMaterial } from '@building-in-one/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'
import { materialOf, solidSection } from './test-support.ts'

const STEEL: StructMaterial = materialOf({ id: 'mat-1', name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3, density: 7850, fy: 355e6 })

/** 8 结点单位立方体（顺序 = 内核 HEX_SIGNS，体积 +1）。 */
const HEX_CUBE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

const TET: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]

function solidMember(patch: Readonly<Record<string, unknown>> = {}): StructMember {
  return {
    id: 1,
    kind: 'solid',
    sectionId: 'sec-solid-1',
    vertices: HEX_CUBE,
    ...patch,
  } as unknown as StructMember
}

const PATTERN: LoadPattern = {
  id: 1,
  name: '恒载样式',
  kind: 'dead',
  selfWeightMultiplier: 0,
  loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fx: 1000 } }],
} as unknown as LoadPattern

function nonlinearCase(
  nonlinearity: unknown,
  patch: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    name: patch['name'] ?? '非线性',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 50,
      loadApplication: 'full',
      ...(nonlinearity === undefined ? {} : { nonlinearity }),
      ...((patch['spec'] as Record<string, unknown> | undefined) ?? {}),
    },
  }
}

function linearCase(): Record<string, unknown> {
  return {
    name: '恒载',
    type: 'linear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec: { type: 'linear-static' },
  }
}

function model(
  patch: {
    readonly members?: readonly unknown[]
    readonly materials?: readonly StructMaterial[]
    readonly loadCases?: readonly unknown[]
  } = {},
): StructModel {
  return {
    name: 'J2 派生夹具',
    members: (patch.members ?? [solidMember()]) as readonly StructMember[],
    materials: patch.materials ?? [STEEL],
    solidSections: [solidSection('sec-solid-1', '体块钢材', 'mat-1')],
    loadCases: (patch.loadCases ?? [nonlinearCase('material')]) as never,
    patterns: [PATTERN],
    supports: [],
  } as StructModel
}

function elementOf(result: ReturnType<typeof deriveAnalysisModel>) {
  return result.model.elements[0]!
}

test('J2 派生：材料非线性 → hex8-j2，props 带 fy / hardening（H 缺省 0）', () => {
  const result = deriveAnalysisModel(model())
  const element = elementOf(result)
  assert.equal(element.type, 'hex8-j2')
  assert.equal(element.props?.['fy'], 355e6)
  assert.equal(element.props?.['hardening'], 0, 'H 缺省写 0 = 理想塑性（可进 inputHash）')
  assert.equal(element.props?.['E'], STEEL.elastic.E * 1000)
  assert.equal(element.props?.['nu'], 0.3)
  assert.ok(Math.abs(Number(element.props?.['density']) - 7850) < 1e-9)
})

test('J2 派生：显式硬化模量 H 原样进 props', () => {
  const result = deriveAnalysisModel(
    model({ materials: [{ ...STEEL, constitutive: { kind: 'elastic', params: { hardening: 2e6 } } }] }),
  )
  assert.equal(elementOf(result).props?.['hardening'], 2e9)
})

test('J2 派生：几何非线性（缺省）仍 → hex8-tl，且不写 fy / hardening（旧 IR 逐位不变）', () => {
  const result = deriveAnalysisModel(model({ loadCases: [nonlinearCase(undefined)] }))
  const element = elementOf(result)
  assert.equal(element.type, 'hex8-tl')
  assert.equal('fy' in (element.props ?? {}), false)
  assert.equal('hardening' in (element.props ?? {}), false)
})

test('J2 派生：线性静力仍 → hex8（不因材料有 fy 就换单元）', () => {
  const result = deriveAnalysisModel(model({ loadCases: [linearCase()] }))
  const element = elementOf(result)
  assert.equal(element.type, 'hex8')
  assert.equal('fy' in (element.props ?? {}), false)
})

test('J2 派生：省略 nonlinearity 与显式 geometric 的 inputHash 完全相同（旧文档不变）', () => {
  const omitted = deriveAnalysisModel(model({ loadCases: [nonlinearCase(undefined)] }))
  const geometric = deriveAnalysisModel(model({ loadCases: [nonlinearCase('geometric')] }))
  assert.equal(elementOf(omitted).type, 'hex8-tl')
  assert.equal(elementOf(geometric).type, 'hex8-tl')
  assert.deepEqual(omitted.model, geometric.model)
  assert.equal(hashAnalysisModel(omitted.model), hashAnalysisModel(geometric.model))

  // 材料非线性确实改变了单元类型与 props（旧结果必须过期）。
  const material = deriveAnalysisModel(model())
  assert.notEqual(hashAnalysisModel(material.model), hashAnalysisModel(omitted.model))
})

test('J2 派生：材料缺 fy → 显式失败（不猜理想弹塑性 / 不退回几何非线性）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          materials: [
            (() => {
              const { design: _omit, ...rest } = STEEL
              return rest
            })(),
          ],
        }),
      ),
    /solid-material-nonlinear-fy-missing[\s\S]*fy/,
  )
})

test('J2 派生：4 顶点体块材料非线性 → 显式失败（没有 J2 四面体）', () => {
  assert.throws(
    () => deriveAnalysisModel(model({ members: [solidMember({ vertices: TET })] })),
    /solid-tet4-material-nonlinear-unsupported[\s\S]*六面体/,
  )
})

test('J2 派生：框架构件 + 材料非线性 → 显式拒绝并给替代', () => {
  const frame = {
    id: 2,
    kind: 'frame',
    sectionId: 'sec-1',
    points: [
      [0, 0, 0],
      [1, 0, 0],
    ],
  } as unknown as StructMember
  const frameSection = {
    id: 1,
    name: '梁 300×600',
    shape: 'rect',
    params: { b: 0.3, h: 0.6 },
  }
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          members: [solidMember(), frame],
          // 框架截面要在模型里，否则会先报缺截面而不是材料非线性。
          loadCases: [nonlinearCase('material')],
          ...({ frameSections: [frameSection] } as object),
        } as never),
      ),
    /solid-material-nonlinear-member-kind-unsupported[\s\S]*框架/,
  )
})

test('J2 派生：材料与几何非线性工况混用 → 显式拒绝（hex8_tl + hex8_j2 未做）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          loadCases: [
            nonlinearCase('material'),
            nonlinearCase('geometric', { name: '几何' }),
          ],
        }),
      ),
    /solid-material-geometric-mixed[\s\S]*hex8-j2/,
  )
})

test('J2 派生：材料非线性与线性静力共用单元表 → 显式拒绝', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({ loadCases: [nonlinearCase('material'), linearCase()] }),
      ),
    /solid-material-nonlinear-mixed-analysis/,
  )
})

test('J2 派生：材料非线性 + p-delta → 显式拒绝（没有 J2 实体入口）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          loadCases: [nonlinearCase('material', { spec: { solution: 'p-delta' } })],
        }),
      ),
    /solid-material-nonlinear-path-unsupported[\s\S]*p-delta/,
  )
})

test('J2 派生：未知 nonlinearity 值 → 显式失败（不猜）', () => {
  assert.throws(
    () => deriveAnalysisModel(model({ loadCases: [nonlinearCase('fiber')] })),
    /case-nonlinearity-invalid/,
  )
})

test('规则指纹：对齐 SAP2000 u/v/w 升到 default/v32', () => {
  assert.equal(DEFAULT_RULES.fingerprint, 'default/v32')
  assert.equal(deriveAnalysisModel(model()).fingerprint, 'default/v32')
})

test('J2 派生：fy / H 变化都改变 inputHash（结果必须过期）', () => {
  const base = deriveAnalysisModel(model())
  const stronger = deriveAnalysisModel(
    model({ materials: [{ ...STEEL, design: { ...STEEL.design, fy: 400e3 } }] }),
  )
  const hardened = deriveAnalysisModel(
    model({ materials: [{ ...STEEL, constitutive: { kind: 'elastic', params: { hardening: 2e6 } } }] }),
  )
  assert.notEqual(hashAnalysisModel(stronger.model), hashAnalysisModel(base.model))
  assert.notEqual(hashAnalysisModel(hardened.model), hashAnalysisModel(base.model))
  assert.notEqual(hashAnalysisModel(hardened.model), hashAnalysisModel(stronger.model))
})
