/**
 * P5.2b **实体材料非线性**（J2）的文档层契约（ADR-0049）。
 *
 * 覆盖三类决策点：
 *  1. 材料 `fy` / `hardening` 只在**给出时**校验；`fy` 只被 J2 实体引用时才必填；
 *  2. 材料非线性工况的模型级约束（只实体、tet4 / 框架 / 面拒绝、与其它工况
 *     / 几何非线性混用拒绝、路径只 standard / arc-length）；
 *  3. 几何非线性（缺省 `nonlinearity`）的行为不受影响——旧文档逐位不变。
 *
 * 文档校验的契约是"报问题并继续"：畸形输入返回问题清单，不抛 TypeError。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION, FORMAT_VERSION_COORDINATE } from './document.ts'
import type {
  DocumentMember,
  DocumentRegistries,
  MaterialDef,
  ProjectDocument,
  ProjectDocumentV8,
} from './index.ts'
import { StructSpecializationRegistry, validateForAnalysis } from './index.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000052')

/** 标准单位立方体的 hex8 顶点（顺序 = 内核 HEX_SIGNS，体积 +1）。 */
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

function registries(): DocumentRegistries {
  return { specializations: new StructSpecializationRegistry() }
}

function steamMaterial(
  patch: Partial<Omit<MaterialDef, 'fy' | 'hardening'>> & {
    readonly fy?: number | undefined
    readonly hardening?: number | undefined
  } = {},
): MaterialDef {
  return {
    id: 1,
    name: 'Q355',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
    fy: 355e6,
    ...patch,
  } as MaterialDef
}

function solidMember(patch: Readonly<Record<string, unknown>> = {}): DocumentMember {
  return { id: 1, kind: 'solid', materialId: 1, vertices: HEX_CUBE, ...patch } as unknown as DocumentMember
}

function frameMember(patch: Readonly<Record<string, unknown>> = {}): DocumentMember {
  return {
    id: 9,
    kind: 'frame',
    sectionId: 1,
    materialId: 1,
    points: [
      [0, 0, 0],
      [1, 0, 0],
    ],
    ...patch,
  } as unknown as DocumentMember
}

interface CaseOverrides {
  readonly type?: string
  readonly spec?: Record<string, unknown>
  readonly name?: string
}

function nonlinearCase(
  nonlinearity: unknown,
  overrides: CaseOverrides = {},
): Record<string, unknown> {
  const type = overrides.type ?? 'nonlinear-static'
  return {
    name: overrides.name ?? '材料非线性',
    type,
    loads: [],
    spec: {
      type,
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 50,
      loadApplication: 'full',
      ...(nonlinearity === undefined ? {} : { nonlinearity }),
      ...(overrides.spec ?? {}),
    },
  }
}

function linearCase(name = '恒载'): Record<string, unknown> {
  return { name, type: 'linear-static', loads: [], spec: { type: 'linear-static' } }
}

function docWith(
  members: readonly unknown[],
  loadCases: readonly unknown[],
  materials: readonly MaterialDef[] = [steamMaterial()],
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: 'J2 文档',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members,
    frameSections: [
      {
        id: 1,
        name: '梁 300×600',
        shape: 'rect',
        params: { b: 0.3, h: 0.6 },
      },
    ],
    surfaceSections: [],
    materials,
    groups: [],
    supports: [],
    patterns: [],
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  } as unknown as ProjectDocument
}

function report(members: readonly unknown[], loadCases: readonly unknown[], materials?: readonly MaterialDef[]) {
  return validateForAnalysis(docWith(members, loadCases, materials), registries())
}

function codesOf(
  members: readonly unknown[],
  loadCases: readonly unknown[],
  materials?: readonly MaterialDef[],
): readonly string[] {
  return report(members, loadCases, materials).issues.map((issue) => issue.code)
}

function find(
  members: readonly unknown[],
  loadCases: readonly unknown[],
  code: string,
  materials?: readonly MaterialDef[],
): { message: string; severity?: string } | undefined {
  return report(members, loadCases, materials).issues.find((issue) => issue.code === code)
}

const MATERIAL_ERROR_CODES = [
  'solid-material-nonlinear-fy-missing',
  'solid-material-nonlinear-member-kind-unsupported',
  'solid-material-nonlinear-mixed-analysis',
  'solid-material-geometric-mixed',
  'solid-material-nonlinear-requires-solid',
  'solid-tet4-material-nonlinear-unsupported',
  'case-material-nonlinearity-unsupported-path',
  'solid-material-nonlinear-fy-missing',
] as const

function materialErrors(
  members: readonly unknown[],
  loadCases: readonly unknown[],
  materials?: readonly MaterialDef[],
): readonly string[] {
  return codesOf(members, loadCases, materials).filter((code) =>
    (MATERIAL_ERROR_CODES as readonly string[]).includes(code),
  )
}

test('J2 材料：fy / hardening 给出时必须是正数 / 非负数，缺省不强制', () => {
  const badFy = codesOf([solidMember()], [linearCase()], [steamMaterial({ fy: 0 })])
  assert.ok(badFy.includes('material-fy-invalid'))
  const badH = codesOf([solidMember()], [linearCase()], [
    steamMaterial({ hardening: -1 }),
  ])
  assert.ok(badH.includes('material-hardening-invalid'))
  // 普通弹性材料不填 fy / hardening 合法（不因"没做材料非线性"被迫填）。
  const elastic = codesOf([solidMember()], [linearCase()], [
    steamMaterial({ fy: undefined, hardening: undefined }),
  ])
  assert.equal(elastic.includes('material-fy-invalid'), false)
  assert.equal(elastic.includes('material-fy-missing'), false)
})

test('J2 材料：只给 H 不给 fy → warning（屈服面没有起点）', () => {
  const issue = find(
    [solidMember()],
    [linearCase()],
    'material-hardening-without-fy',
    [steamMaterial({ fy: undefined, hardening: 2e9 })],
  )
  assert.ok(issue)
  assert.equal(issue.severity, 'warning')
})

test('J2 选型门禁：材料非线性 + 8 顶点实体 + fy → 不报材料错误', () => {
  assert.deepEqual(materialErrors([solidMember()], [nonlinearCase('material')]), [])
})

test('J2 选型门禁：材料非线性缺 fy → 显式错误并点名材料', () => {
  const issue = find(
    [solidMember()],
    [nonlinearCase('material')],
    'solid-material-nonlinear-fy-missing',
    [steamMaterial({ fy: undefined })],
  )
  assert.ok(issue)
  assert.equal(issue.severity, 'error')
  assert.match(issue.message, /fy/)
  assert.match(issue.message, /Q355/)
})

test('J2 选型门禁：材料非线性 + 框架构件 → 显式拒绝并给替代（几何 / 线性）', () => {
  const issue = find(
    [solidMember(), frameMember()],
    [nonlinearCase('material')],
    'solid-material-nonlinear-member-kind-unsupported',
  )
  assert.ok(issue)
  assert.match(issue.message, /框架/)
  assert.match(issue.message, /几何/)
})

test('J2 选型门禁：材料非线性 + tet4 → 显式拒绝（没有 J2 四面体）', () => {
  const issue = find(
    [solidMember({ vertices: TET })],
    [nonlinearCase('material')],
    'solid-tet4-material-nonlinear-unsupported',
  )
  assert.ok(issue)
  assert.match(issue.message, /六面体|tet4/)
})

test('J2 选型门禁：材料非线性 + 线性 / 模态工况共用单元表 → 拒绝', () => {
  const issue = find(
    [solidMember()],
    [nonlinearCase('material'), linearCase()],
    'solid-material-nonlinear-mixed-analysis',
  )
  assert.ok(issue)
  assert.match(issue.message, /hex8-j2/)
  assert.match(issue.message, /单独|拆/)
})

test('J2 选型门禁：几何与材料非线性混用 → 拒绝（hex8_tl + hex8_j2 未做）', () => {
  const issue = find(
    [solidMember()],
    [nonlinearCase('material'), nonlinearCase('geometric', { name: '几何非线性' })],
    'solid-material-geometric-mixed',
  )
  assert.ok(issue)
  assert.match(issue.message, /hex8_tl/)
  assert.match(issue.message, /hex8_j2/)
})

test('J2 选型门禁：材料非线性 + 无实体 → 显式拒绝', () => {
  const issue = find(
    [frameMember()],
    [nonlinearCase('material')],
    'solid-material-nonlinear-requires-solid',
  )
  assert.ok(issue)
  assert.match(issue.message, /实体|solid/i)
})

test('J2 路径门禁：材料非线性只与 standard / arc-length 组合', () => {
  const pDelta = find(
    [solidMember()],
    [nonlinearCase('material', { spec: { solution: 'p-delta' } })],
    'case-material-nonlinearity-unsupported-path',
  )
  assert.ok(pDelta)
  assert.match(pDelta.message, /p-delta/)
  // arc-length 是合法组合。
  assert.equal(
    materialErrors([solidMember()], [nonlinearCase('material', { spec: { solution: 'arc-length' } })]).some(
      (code) => code === 'case-material-nonlinearity-unsupported-path',
    ),
    false,
  )
})

test('J2 路径门禁：未知 nonlinearity 值 → case-field-invalid（不猜）', () => {
  const issue = find(
    [solidMember()],
    [nonlinearCase('fiber')],
    'case-field-invalid',
  )
  assert.ok(issue)
  assert.match(issue.message, /nonlinearity/)
})

test('旧文档（省略 nonlinearity）：几何非线性行为与错误码不变', () => {
  const codes = codesOf([solidMember()], [nonlinearCase(undefined)])
  assert.equal(codes.some((code) => code.startsWith('solid-material-')), false)
  assert.equal(codes.includes('case-material-nonlinearity-unsupported-path'), false)
  // 几何非线性 + tet4 的既有拒绝仍在。
  const tet = codesOf([solidMember({ vertices: TET })], [nonlinearCase(undefined)])
  assert.ok(tet.includes('solid-tet4-nonlinear-unsupported'))
})

test('v8 原生：validateForAnalysis 不经 toV6View 直接按 solidSections / joints 校验 J2 fy 与 tet4', () => {
  const v8Doc = (vertices: readonly (readonly [number, number, number])[], fy?: number): ProjectDocumentV8 => ({
    formatVersion: FORMAT_VERSION,
    guid: GUID,
    name: 'v8-j2',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    nextJointId: vertices.length + 1,
    joints: vertices.map((coords, index) => ({
      id: index + 1,
      coords,
      ...(index < 4 ? { support: { preset: 'pinned' as const } } : {}),
    })),
    members: [
      {
        id: 1,
        kind: 'solid',
        sectionId: 'sec-solid',
        joints: vertices.map((_, index) => index + 1),
      },
    ],
    frameSections: [],
    surfaceSections: [],
    solidSections: [{ id: 'sec-solid', family: 'solid', name: '体块钢', materialId: 'mat-steel' }],
    cableSections: [],
    materials: [
      {
        id: 'mat-steel',
        name: 'Q355',
        kind: 'steel',
        elastic: { E: 206e6, nu: 0.3, density: 78.5 },
        ...(fy === undefined ? {} : { design: { fy } }),
      },
    ],
    groups: [],
    patterns: [],
    loadCases: [nonlinearCase('material') as unknown as ProjectDocumentV8['loadCases'][number]],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  })

  const missingFy = validateForAnalysis(v8Doc(HEX_CUBE), registries())
  assert.ok(missingFy.issues.some((entry) => entry.code === 'solid-material-nonlinear-fy-missing'))

  const withFy = validateForAnalysis(v8Doc(HEX_CUBE, 355_000), registries())
  assert.equal(withFy.issues.some((entry) => entry.code === 'solid-material-nonlinear-fy-missing'), false)

  const tet4 = validateForAnalysis(v8Doc(TET, 355_000), registries())
  assert.ok(tet4.issues.some((entry) => entry.code === 'solid-tet4-material-nonlinear-unsupported'))
})
