/**
 * SAP2000 `.s2k` 导入（P7.17，ADR-0053）的**单元测试**。
 *
 * 钉住的决策点（对应设计文档 §4 的映射细则）：
 *
 *  1. 解析：TABLE 分段、续行 `_`、引号值、重复键保留首个、表名后缀 / 大小写
 *     容错、非 s2k 显式失败；
 *  2. 单位：N/mm、N/m、kN/m、kN/mm 的长度 / 力 / 面积 / 惯性矩 / 线荷载 /
 *     面荷载 / 密度换算；不支持单位 → 422 并点名；
 *  3. 材料 / 截面：kind 映射、密度来源（UnitMass 优先、UnitWeight 兜底；
 *     0 密度按无质量导入并 warning）、Pipe→ring、Box→box、General/SD→显式
 *     特性截面、Nonprismatic→taper(0/1)；
 *  4. 几何：mm→m、三角 / 四角面锚点、>4 角与退化面跳过、缺节点降级；
 *  5. 支座：最低 member id、i 优先、同坐标合并掩码、无端点跳过；
 *  6. 释放 / beta：12 个分量映射、机构释放跳过、PartialFix 跳过、Angle 度→弧度；
 *  7. 荷载：结点力分量 + 合并、面荷载方向与符号、线荷载按 SAP 局部轴 ↔ 本仓库
 *     局部轴映射（含 beta）、斜杆 / 竖杆的轴向分量整条跳过、部分长度跳过；
 *  8. 编组：Frame/Area 建 explicit 组、Joint 不导入、GROUPS 3 不导入；
 *  9. 缺表 / 未知表 warning、空模型 422；
 * 10. 请求两阶段：preview 不写、apply 整份替换（新 guid / 不压撤销点）、
 *     锁定与求解中 422、非 s2k 400。
 *
 * 样例 `samples/shantou.s2k` 的规模与耗时由 p142 真机验收覆盖（文件 35 MB、
 * 不入库），这里只用内联小文件，保证 CI 不需要样例。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  Point3,
  ProjectDocument,
  LoadV7,
  ProjectDocumentV8,
  SurfaceLoad,
} from '@building-in-one/bio-struct-analysis'

import {
  MAX_S2K_BYTES,
  S2kParseError,
  S2kPlanError,
  parseS2k,
  parseS2kRowText,
  planS2kImport,
  s2kImportRequest,
  s2kTableOf,
  unitScaleOf,
} from './s2k-import.ts'
import type { S2kImportResponse, S2kImportService, S2kParsed } from './s2k-import.ts'
import { v8Document } from './test-support.ts'
import { frameSectionDerived } from './struct-v8.ts'
import type { FrameSection, StructMaterial } from '@building-in-one/bio-struct-analysis'

/** v8 材料 → 工程单位（测试断言仍按进口口径读）。 */
const ePa = (material: StructMaterial): number => material.elastic.E * 1000
const densityKg = (material: StructMaterial): number =>
  (material.elastic.density * 1000) / 9.80665
const derivedOf = (section: FrameSection, materials: readonly StructMaterial[]) =>
  frameSectionDerived(section, materials)
/** 单个 part（测试夹具都是 uniform）。 */
const partOf = (section: FrameSection) => section.parts[0]!

/* ───────────────────────────── 夹具 ───────────────────────────── */

/** 一张表 → 文本（`rows` 为空时只写表头，用于"表存在但没行"的场景）。 */
function table(name: string, rows: readonly string[]): string {
  return [`TABLE:  "${name}"`, ...rows.map((row) => `   ${row}`), ''].join('\n')
}

/**
 * 组装一份 `.s2k` 文本。
 *
 * `PROGRAM CONTROL` 默认 `N, mm, C`；`extra` 里的同名表会覆盖默认值（用于测试
 * 单位缺失 / 换单位）。
 */
function s2kOf(
  extra: readonly (readonly [string, readonly string[]])[],
  options: { readonly units?: string; readonly omitProgram?: boolean } = {},
): string {
  const tables: (readonly [string, readonly string[]])[] = []
  if (options.omitProgram !== true) {
    const units = options.units ?? 'N, mm, C'
    tables.push(['PROGRAM CONTROL', [`ProgramName=SAP2000   Version=23.0.0   CurrUnits="${units}"`]])
  }
  tables.push(...extra)
  return [
    'File C:\\models\\demo.s2k was saved on 1/1/24 at 0:00:00',
    '',
    ...tables.map(([name, rows]) => table(name, rows)),
  ].join('\n')
}

function parseOrThrow(text: string): S2kParsed {
  return parseS2k(text)
}

const MATERIAL_GENERAL = [
  'Material=C30   Type=Concrete   Grade="GB50010 C30"',
  'Material=Q355   Type=Steel   Grade=Q355',
  'Material=HRB400   Type=Rebar',
  'Material=TENDON   Type=Tendon',
]
const MATERIAL_BASIC = [
  'Material=C30   UnitWeight=2.5E-05   UnitMass=2.55E-09   E1=30000   G12=12500   U12=0.2   A1=1E-05',
  'Material=Q355   UnitWeight=7.7E-05   UnitMass=7.85E-09   E1=206000   G12=79230   U12=0.3   A1=1.2E-05',
  'Material=HRB400   UnitWeight=7.7E-05   UnitMass=7.85E-09   E1=200000   U12=0.3   A1=1.2E-05',
  'Material=TENDON   UnitWeight=7.7E-05   UnitMass=7.85E-09   E1=195000',
]

const SECTION_GENERAL = [
  // Pipe：t3 = 外径、tw = 壁厚；特性用表值（权威）。
  'SectionName=P1   Material=Q355   Shape=Pipe   t3=300   tw=10   Area=1000   TorsConst=2000000   I33=3000000   I22=4000000   AS2=400   AS3=500   S33=600000   S22=700000   Z33=800000   Z22=900000',
  // Box/Tube：t3 = 高、t2 = 宽、tw / tf 厚度。
  'SectionName=B1   Material=Q355   Shape=Box/Tube   t3=400   t2=200   tw=8   tf=8   Area=2000   TorsConst=4000000   I33=6000000   I22=7000000',
  // SD Section：没有几何，只有特性。
  'SectionName=SD1   Material=Q355   Shape="SD Section"   Area=3141.59265358979   TorsConst=1570796   I33=1570796   I22=1570796',
  // 不支持的形状。
  'SectionName=R1   Material=Q355   Shape=Zed   t3=500   t2=300',
]
const SECTION_NONPRISMATIC = [
  'SectionName=NP1   Shape=Nonprismatic   Color=White',
]
const SECTION_NONPRISMATIC_05 = [
  'SectionName=NP1   NumSegments=1   SegmentNum=1   StartSect=P1   EndSect=B1   LengthType=Variable   VarLength=1   EI33Var=Linear   EI22Var=Linear',
]

const JOINT_12 = [
  'Joint=1   CoordSys=GLOBAL   CoordType=Cartesian   XorR=0   Y=0   Z=0   GlobalX=0   GlobalY=0   GlobalZ=0',
  'Joint=2   CoordSys=GLOBAL   CoordType=Cartesian   XorR=6000   Y=0   Z=0   GlobalX=6000   GlobalY=0   GlobalZ=0',
]
const FRAME_1 = ['Frame=1   JointI=1   JointJ=2   IsCurved=No   Length=6000']
const FRAME_ASSIGN = ['Frame=1   SectionType=Pipe   AutoSelect=N.A.   AnalSect=P1   DesignSect=P1   MatProp=Default']

/** 最小可导入模型（材料 + 截面 + 2 节点 + 1 根梁）。 */
function minimal(
  extra: readonly (readonly [string, readonly string[]])[] = [],
  options: { readonly units?: string } = {},
): string {
  return s2kOf(
    [
      ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
      ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
      ['FRAME SECTION PROPERTIES 01 - GENERAL', SECTION_GENERAL],
      ['JOINT COORDINATES', JOINT_12],
      ['CONNECTIVITY - FRAME', FRAME_1],
      ['FRAME SECTION ASSIGNMENTS', FRAME_ASSIGN],
      ...extra,
    ],
    options,
  )
}

function plan(text: string) {
  return planS2kImport(parseOrThrow(text))
}

function approx(actual: number | undefined, expected: number, label: string): void {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${label} 应为有限数，实际 ${String(actual)}`)
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= 1e-9 * scale,
    `${label}: 期望 ${expected}，实际 ${actual}`,
  )
}

/** 构件控制点坐标（v7：按 `member.joints` 从 joints 表解析）。 */
function memberPointsOf(document: ProjectDocumentV8, memberId: number): readonly Point3[] {
  const member = document.members.find((candidate) => candidate.id === memberId)
  if (member === undefined) return []
  const byId = new Map(document.joints.map((joint) => [joint.id, joint.coords] as const))
  const points: Point3[] = []
  for (const jointId of member.joints) {
    const point = byId.get(jointId)
    if (point === undefined) return []
    points.push(point)
  }
  return points
}

function failureOf(response: S2kImportResponse): {
  readonly code: string
  readonly message: string
  readonly field: string
  readonly issues: readonly { code: string; message: string }[]
} {
  assert.equal(response.body.ok, false, '应当是失败响应')
  if (response.body.ok) throw new Error('unreachable')
  return {
    code: response.body.error.code,
    message: response.body.error.message,
    field: response.body.error.field,
    issues: response.body.issues ?? [],
  }
}

function encodeBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

/* ───────────────────────────── 解析 ───────────────────────────── */

test('parseS2k：TABLE 分段 + 续行 + 引号值 + 重复键保留首个 + 键名大小写容错', () => {
  const text = s2kOf([
    [
      'JOINT COORDINATES',
      [
        'Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0 _',
        '        GlobalX=0   GlobalY=0   GlobalZ=0',
        'Joint="J 2"   Notes="a b   c"   Notes=ignored',
      ],
    ],
  ])
  const parsed = parseS2k(text)
  const lower = parseS2k(text.replace('Joint=', 'joint='))
  const tableOfJoints = parsed.tables.get('JOINT COORDINATES')
  assert.ok(tableOfJoints !== undefined)
  assert.equal(tableOfJoints.rows.length, 2)
  const first = tableOfJoints.rows[0]
  assert.ok(first !== undefined)
  // 续行把下一行的 GlobalX 拼进同一条记录。
  assert.equal(first.values['GlobalX'], '0')
  assert.equal(first.values['Joint'], '1')
  const second = tableOfJoints.rows[1]
  assert.ok(second !== undefined)
  // 引号值保留内部空格；重复键保留首个（Notes 不会被后一个覆盖）。
  assert.equal(second.values['Joint'], 'J 2')
  assert.equal(second.values['Notes'], 'a b   c')
  // 键名大小写容错：`joint=` 也能读到同一个值。
  const lowerTable = lower.tables.get('JOINT COORDINATES')
  assert.ok(lowerTable !== undefined)
  assert.equal(lowerTable.rows[0]?.values['joint'], '1')
  assert.equal(first.line > 0, true)
})

test('parseS2k：表名归一化 + 后缀表匹配（`AREA LOADS - UNIFORM` 不会误匹配 TO FRAME）', () => {
  const text = s2kOf([
    ['AREA LOADS - UNIFORM TO FRAME', ['Area=1   Frame=2']],
    ['MATERIAL PROPERTIES 01 - GENERAL', ['Material=C30   Type=Concrete']],
  ])
  const parsed = parseS2k(text)
  assert.equal(parsed.tables.size, 3)
  // 没有 `AREA LOADS - UNIFORM` 本体时，不能把 `... TO FRAME` 当成它。
  assert.equal(s2kTableOf(parsed, 'AREA LOADS - UNIFORM'), undefined)
  assert.ok(s2kTableOf(parsed, 'MATERIAL PROPERTIES 01') !== undefined)
})

test('parseS2kRowText：畸形 token 跳过，值可为空', () => {
  const values = parseS2kRowText('A=1  broken  B="x y"  C=')
  assert.deepEqual(values, { A: '1', B: 'x y', C: '' })
})

test('parseS2k：空文件 / 没有 TABLE 段 → S2kParseError（HTTP 400 的来源）', () => {
  assert.throws(() => parseS2k('   \n\n'), (error: unknown) => error instanceof S2kParseError)
  assert.throws(
    () => parseS2k('hello world\nnot a table'),
    (error: unknown) => error instanceof S2kParseError && error.code === 's2k-not-s2k',
  )
})

/* ───────────────────────────── 单位 ───────────────────────────── */

test('unitScaleOf：四种支持的单位制与温度单位不参与换算', () => {
  const mm = unitScaleOf({ raw: 'N, mm, C', force: 'N', length: 'mm', temperature: 'C' })
  assert.equal(mm.lengthToM, 1e-3)
  assert.equal(mm.forceToN, 1)
  assert.equal(mm.modulusToPa, 1e6)
  assert.equal(mm.lineLoadToNm, 1e3)
  assert.equal(mm.surfaceLoadToNm2, 1e6)
  approx(mm.unitMassToKgM3, 1e12, 'UnitMass 因子')
  approx(mm.unitWeightToNm3, 1e9, 'UnitWeight 因子')

  const nPerM = unitScaleOf({ raw: 'N, m, C', force: 'N', length: 'm', temperature: 'C' })
  assert.equal(nPerM.lengthToM, 1)
  assert.equal(nPerM.unitMassToKgM3, 1)
  assert.equal(nPerM.lineLoadToNm, 1)

  const kNPerM = unitScaleOf({ raw: 'KN, m, C', force: 'kN', length: 'm', temperature: 'C' })
  assert.equal(kNPerM.forceToN, 1000)
  assert.equal(kNPerM.unitMassToKgM3, 1000)

  const kNPerMm = unitScaleOf({ raw: 'kN, mm, C', force: 'kN', length: 'mm', temperature: 'C' })
  approx(kNPerMm.unitMassToKgM3, 1e15, 'kN/mm UnitMass 因子')
})

test('unitScaleOf：单位缺失 / 不支持 → S2kPlanError 点名实际值', () => {
  assert.throws(
    () => unitScaleOf(undefined),
    (error: unknown) => error instanceof S2kPlanError && error.code === 's2k-units-missing',
  )
  assert.throws(
    () => unitScaleOf({ raw: 'lbf, ft, F', force: 'lbf', length: 'ft', temperature: 'F' }),
    (error: unknown) =>
      error instanceof S2kPlanError &&
      error.code === 's2k-units-unsupported' &&
      error.message.includes('lbf, ft, F'),
  )
})

test('单位换算：N/mm 下坐标 mm→m、E N/mm²→Pa、A mm²→m²、I mm⁴→m⁴', () => {
  const { document } = plan(minimal())
  const material = document.materials.find((item) => item.name === 'C30')
  assert.ok(material !== undefined)
  approx(ePa(material), 30000 * 1e6, 'E')
  approx(material.elastic.alpha, 1e-5, 'alphaT')
  approx(material.elastic.nu, 0.2, 'nu')
  // UnitMass=2.55E-09（N·s²/mm / mm³）→ 2550 kg/m³。
  approx(densityKg(material), 2550, 'density')
  const section = document.frameSections.find((item) => item.name === 'P1')
  assert.ok(section !== undefined)
  // v8 不再持久化表里的 A/TorsConst/I33/I22：截面特性由 parts 现算，所以
  // 这里断言的是**几何**（mm→m）与由它算出的等效面积，而不是 SAP 表值。
  const part = partOf(section)
  assert.equal(part.shape, 'circle-tube')
  approx(part.outer, 0.3, '圆管外径')
  approx(part.thickness, 0.01, '圆管壁厚')
  approx(derivedOf(section, document.materials).A, (Math.PI / 4) * (0.3 ** 2 - 0.28 ** 2), 'A（由几何算）')
  const frame = document.members[0]
  assert.ok(frame !== undefined)
  approx(memberPointsOf(document, frame.id)[1]?.[0], 6, '梁端 x')
})

test('单位换算：N/m 下坐标 m、E N/m²→Pa、力 N、线荷载 N/m', () => {
  const text = s2kOf(
    [
      ['MATERIAL PROPERTIES 01 - GENERAL', ['Material=C30   Type=Concrete']],
      ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', ['Material=C30   UnitMass=2550   E1=3E10   U12=0.2']],
      ['FRAME SECTION PROPERTIES 01 - GENERAL', ['SectionName=P1   Material=C30   Shape=Pipe   t3=0.3   tw=0.01   Area=0.001   TorsConst=2E-6   I33=3E-6   I22=4E-6']],
      ['JOINT COORDINATES', ['Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0', 'Joint=2   CoordSys=GLOBAL   XorR=6   Y=0   Z=0']],
      ['CONNECTIVITY - FRAME', FRAME_1],
      ['FRAME SECTION ASSIGNMENTS', FRAME_ASSIGN],
      ['LOAD PATTERN DEFINITIONS', ['LoadPat=D   DesignType=Dead   SelfWtMult=0']],
      ['FRAME LOADS - DISTRIBUTED', ['Frame=1   LoadPat=D   CoordSys=GLOBAL   Type=Force   Dir=Gravity   DistType=RelDist   RelDistA=0   RelDistB=1   FOverLA=1000   FOverLB=1000']],
    ],
    { units: 'N, m, C' },
  )
  const { document } = plan(text)
  const material = document.materials[0]
  assert.ok(material !== undefined)
  approx(ePa(material), 3e10, 'E')
  approx(densityKg(material), 2550, 'density')
  const section = document.frameSections[0]
  assert.ok(section !== undefined)
  approx(derivedOf(section, document.materials).A, (Math.PI / 4) * (0.3 ** 2 - 0.28 ** 2), 'A（由几何算）')
  const frame = document.members[0]
  assert.ok(frame !== undefined)
  approx(memberPointsOf(document, frame.id)[1]?.[0], 6, '梁端 x')
  const load = document.patterns[0]?.loads[0]
  assert.ok(load !== undefined && load.kind === 'line')
  // Gravity 直接写成文档层 `direction: 'gravity'`（q > 0 向下），
  // 不再折成 local-z 的负集度——方向本身携带"向下"。
  assert.equal(load.direction, 'gravity')
  approx(load.q, 1000, 'line q')
})

/* ───────────────────────── 材料 / 截面 ───────────────────────── */

test('材料：Steel/Concrete/Rebar/Tendon → steel/concrete/rebar/rebar，不猜 fy', () => {
  const { document } = plan(minimal())
  const byName = new Map(document.materials.map((material) => [material.name, material]))
  assert.equal(byName.get('C30')?.kind, 'concrete')
  assert.equal(byName.get('Q355')?.kind, 'steel')
  assert.equal(byName.get('HRB400')?.kind, 'rebar')
  assert.equal(byName.get('TENDON')?.kind, 'rebar')
  for (const material of document.materials) {
    assert.equal(material.design?.fy, undefined, 'fy 不从 Grade 猜')
    assert.equal(material.constitutive?.params?.['hardening'], undefined)
  }
})

test('材料：UnitMass 缺失时用 UnitWeight / g；两者都没有则按无质量导入并警告', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', ['Material=M1   Type=Steel', 'Material=M2   Type=Steel']],
    [
      'MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES',
      [
        'Material=M1   UnitWeight=7.7E-05   E1=206000   U12=0.3',
        'Material=M2   E1=206000   U12=0.3',
      ],
    ],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
  ])
  const result = plan(text)
  const m1 = result.document.materials.find((material) => material.name === 'M1')
  const m2 = result.document.materials.find((material) => material.name === 'M2')
  assert.ok(m1 !== undefined, '有 UnitWeight 的材料应当导入')
  approx(densityKg(m1), (7.7e-5 * 1e9) / 9.80665, 'UnitWeight 折算密度')
  // 0 = 显式无质量：不替用户猜密度，也不把材料丢掉。
  assert.ok(m2 !== undefined, '既没有 UnitMass 也没有 UnitWeight 的材料仍应导入')
  assert.equal(m2.elastic.density, 0, '无密度材料按 density=0 导入')
  assert.ok(
    result.report.warnings.some((warning) => warning.code === 'material-massless'),
  )
  assert.equal(
    result.report.warnings.some((warning) => warning.code === 'material-density-missing'),
    false,
  )
})

test('材料：缺 E1 的材料跳过并给 warning，构件仍导入但没有 materialId', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', ['Material=C30   Type=Concrete']],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', ['Material=C30   U12=0.2']],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
  ])
  const result = plan(text)
  assert.equal(result.document.materials.length, 0)
  // v8 的构件没有 materialId：材料由截面承载；材料被跳过时构件也没有截面。
  assert.equal(result.document.members[0]?.sectionId, undefined)
  assert.ok(result.report.warnings.some((warning) => warning.code === 'material-modulus-missing'))
})

test('截面：Box 的 tw≠tf → warning 且厚度按 tw（特性以表值为准）', () => {
  const text = minimal([
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        ...SECTION_GENERAL,
        'SectionName=B2   Material=Q355   Shape=Box/Tube   t3=400   t2=200   tw=8   tf=14   Area=2000   TorsConst=4000000   I33=6000000   I22=7000000',
      ],
    ],
  ])
  const result = plan(text)
  const box = result.document.frameSections.find((section) => section.name === 'B2')
  assert.ok(box !== undefined)
  // v8：箱形 part 只有一个壁厚，取 SAP 的腹板厚 tw。
  approx(partOf(box).shape === 'box' ? (partOf(box) as { wallThickness: number }).wallThickness : NaN, 0.008, 'box 壁厚用 tw')
  assert.ok(result.report.warnings.some((warning) => warning.code === 'frame-section-box-thickness-mismatch'))
})

test('截面：不支持的形状跳过并 warning；SD Section 用显式特性等效为 General', () => {
  const result = plan(minimal())
  assert.equal(result.document.frameSections.some((section) => section.name === 'R1'), false)
  assert.ok(result.report.warnings.some((warning) => warning.code === 'frame-section-shape-not-imported'))
  const sd = result.document.frameSections.find((section) => section.name === 'SD1')
  assert.ok(sd !== undefined)
  assert.equal(partOf(sd).shape, 'general')
  approx(derivedOf(sd, result.document.materials).A, Math.PI * 1e-3, 'SD 面积取表里的 A')
  assert.ok(
    result.report.warnings.some((warning) => warning.code === 'frame-section-sd-equivalent-general'),
  )
})

test('材料：截面引用但材料表没定义 C30B → 按 C30 标准值建占位并 warning', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      ['SectionName=BX   Material=C30B   Shape=Rectangular   t3=500   t2=300'],
    ],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    [
      'FRAME SECTION ASSIGNMENTS',
      ['Frame=1   SectionType=Rectangular   AutoSelect=N.A.   AnalSect=BX   DesignSect=BX   MatProp=Default'],
    ],
  ])
  const result = plan(text)
  const material = result.document.materials.find((candidate) => candidate.name === 'C30B')
  assert.ok(material !== undefined, 'C30B 应作为占位材料导入')
  assert.equal(material.kind, 'concrete')
  assert.equal(material.grade, 'C30')
  approx(ePa(material), 30_000 * 1_000_000, 'C30B 占位 E=30 GPa')
  assert.equal(material.elastic.density, 0, '占位材料按无质量，不猜密度')
  const section = result.document.frameSections.find((candidate) => candidate.name === 'BX')
  assert.ok(section !== undefined)
  assert.equal(partOf(section).materialId, material.id, '截面必须引用 C30B，不能回退到别的材料')
  assert.ok(
    result.report.warnings.some((warning) => warning.code === 'material-placeholder-created'),
  )
})

test('截面：Section Designer 形状按 E 比等效为 General（矩形 + I）', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      ['SectionName=SDX   Shape="SD Section"'],
    ],
    [
      'SECTION DESIGNER PROPERTIES 01 - GENERAL',
      ['SectionName=SDX   BaseMat=C30   nTotalShp=2'],
    ],
    [
      'SECTION DESIGNER PROPERTIES 04 - SHAPE I/WIDE FLANGE',
      [
        'SectionName=SDX   ShapeName=Flange2   ShapeMat=Q355   Height=1100   TopWidth=300   TopThick=30   WebThick=25   BotWidth=300   BotThick=30   Rotation=0   XCenter=0   YCenter=0',
      ],
    ],
    [
      'SECTION DESIGNER PROPERTIES 12 - SHAPE SOLID RECTANGLE',
      [
        'SectionName=SDX   ShapeName=Rectangular1   ShapeMat=C30   Height=1500   Width=600   Rotation=0   XCenter=0   YCenter=0',
      ],
    ],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    [
      'FRAME SECTION ASSIGNMENTS',
      ['Frame=1   SectionType=Rectangular   AutoSelect=N.A.   AnalSect=SDX   DesignSect=SDX   MatProp=Default'],
    ],
  ])
  const result = plan(text)
  const sd = result.document.frameSections.find((section) => section.name === 'SDX')
  assert.ok(sd !== undefined)
  assert.equal(partOf(sd).shape, 'general')
  const n = 206000 / 30000
  const expectedA = 0.6 * 1.5 + n * (2 * 0.3 * 0.03 + (1.1 - 2 * 0.03) * 0.025)
  approx(derivedOf(sd, result.document.materials).A, expectedA, 'SD 等效 A = 混凝土矩形 + E 比折算钢 I')
  assert.equal(
    result.document.materials.find((material) => material.id === partOf(sd).materialId)?.name,
    'C30',
    '等效 General 的基准材料取 BaseMat',
  )
  approx((partOf(sd) as { readonly h?: number }).h, 1.5, '等效高度取形状包络')
  assert.ok(
    result.report.warnings.some((warning) => warning.code === 'frame-section-sd-equivalent-general'),
  )
  assert.equal(result.document.members[0]?.sectionId, sd.id)
})

test('截面：构件引用未定义的 RIGIDBAR → 用同名材料已有截面克隆占位', () => {
  const text = s2kOf([
    [
      'MATERIAL PROPERTIES 01 - GENERAL',
      [...MATERIAL_GENERAL, 'Material=RIGIDBAR   Type=Other'],
    ],
    [
      'MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES',
      [
        ...MATERIAL_BASIC,
        'Material=RIGIDBAR   UnitWeight=0   UnitMass=0   E1=206000   U12=0.3',
      ],
    ],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      ['SectionName=B100X100JXRIGIDBAR   Material=RIGIDBAR   Shape=Rectangular   t3=100   t2=100'],
    ],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    [
      'FRAME SECTION ASSIGNMENTS',
      ['Frame=1   SectionType=Rectangular   AutoSelect=N.A.   AnalSect=RIGIDBAR   DesignSect=RIGIDBAR   MatProp=Default'],
    ],
  ])
  const result = plan(text)
  const rigid = result.document.frameSections.find((section) => section.name === 'RIGIDBAR')
  assert.ok(rigid !== undefined, '未定义的 RIGIDBAR 截面必须建占位，否则构件缺截面')
  assert.equal(partOf(rigid).shape, 'rect')
  approx(
    partOf(rigid).shape === 'rect' ? (partOf(rigid) as { readonly width: number }).width : NaN,
    0.1,
    '占位 RIGIDBAR 克隆 B100X100 的 100 mm 宽',
  )
  assert.equal(
    result.document.materials.find((material) => material.id === partOf(rigid).materialId)?.name,
    'RIGIDBAR',
  )
  assert.equal(result.document.members[0]?.sectionId, rigid.id)
  assert.ok(
    result.report.warnings.some((warning) => warning.code === 'frame-section-placeholder-created'),
  )
  assert.equal(
    result.report.skipped.some((group) => group.code === 'frame-section-unknown'),
    false,
  )
})

test('截面：Rectangular / Circle / I-Wide Flange 读回 BiO 形状与几何参数（特性取表值）', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        'SectionName=R1   Material=Q355   Shape=Rectangular   t3=500   t2=300   Area=150000   TorsConst=1.0E+09   I33=3.125E+09   I22=1.125E+09',
        'SectionName=C1   Material=Q355   Shape=Circle   t3=200   Area=31415.93   TorsConst=1.57E+08   I33=7.854E+07   I22=7.854E+07',
        'SectionName=I1   Material=Q355   Shape="I/Wide Flange"   t3=400   t2=200   tw=8   tf=12   Area=7168   TorsConst=4.0E+05   I33=1.9E+08   I22=3.2E+07',
      ],
    ],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
  ])
  const { document } = plan(text)
  const rect = document.frameSections.find((section) => section.name === 'R1')
  assert.ok(rect !== undefined)
  assert.equal(partOf(rect).shape, 'rect')
  approx(partOf(rect).shape === 'rect' ? (partOf(rect) as { width: number }).width : NaN, 0.3, '矩形宽 b（t2）')
  approx(partOf(rect).shape === 'rect' ? (partOf(rect) as { height: number }).height : NaN, 0.5, '矩形高 h（t3）')
  // v9 不持久化表里的 I33；特性由几何现算（这里是 b·h³/12 = Iw）。
  approx(derivedOf(rect, document.materials).Iw, (0.3 * 0.5 ** 3) / 12, '矩形 Iw（由几何算）')
  const circle = document.frameSections.find((section) => section.name === 'C1')
  assert.ok(circle !== undefined)
  assert.equal(partOf(circle).shape, 'circle')
  approx(partOf(circle).shape === 'circle' ? (partOf(circle) as { diameter: number }).diameter : NaN, 0.2, '圆直径 d（t3）')
  const wide = document.frameSections.find((section) => section.name === 'I1')
  assert.ok(wide !== undefined)
  assert.equal(partOf(wide).shape, 'I')
  const widePart = partOf(wide) as { height: number; flangeWidth: number; webThickness: number; flangeThickness: number }
  approx(widePart.height, 0.4, '工字高 h')
  approx(widePart.flangeWidth, 0.2, '翼缘宽 b')
  approx(widePart.webThickness, 0.008, '腹板厚')
  approx(widePart.flangeThickness, 0.012, '翼缘厚')
})

test('截面：I/Wide Flange 腹板净高 ≤ 0 → warning 且跳过；缺尺寸同理', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        'SectionName=I-BAD   Material=Q355   Shape="I/Wide Flange"   t3=20   t2=200   tw=8   tf=12',
        'SectionName=R-BAD   Material=Q355   Shape=Rectangular   t3=500',
      ],
    ],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
  ])
  const result = plan(text)
  assert.equal(result.document.frameSections.length, 0)
  assert.ok(result.report.warnings.some((warning) => warning.code === 'frame-section-invalid-geometry'))
  assert.ok(result.report.warnings.some((warning) => warning.code === 'frame-section-shape-not-imported'))
})

test('截面：Nonprismatic → taper 两条截面、stations 0/1、成员不写 sectionId', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['FRAME SECTION PROPERTIES 01 - GENERAL', [...SECTION_GENERAL, ...SECTION_NONPRISMATIC]],
    ['FRAME SECTION PROPERTIES 05 - NONPRISMATIC', SECTION_NONPRISMATIC_05],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    ['FRAME SECTION ASSIGNMENTS', ['Frame=1   SectionType=Nonprismatic   AutoSelect=N.A.   AnalSect=NP1   DesignSect=NP1   MatProp=Default']],
  ])
  const { document } = plan(text)
  const member = document.members[0]
  assert.ok(member !== undefined)
  assert.equal(member.sectionId, undefined, '有 taper 时不再写 sectionId')
  const taper = member.taper
  assert.ok(taper !== undefined)
  assert.equal(taper.kind, 'linear')
  assert.equal(taper.stations.length, 2)
  assert.equal(taper.stations[0]?.at, 0)
  assert.equal(taper.stations[1]?.at, 1)
  const start = document.frameSections.find((section) => section.id === taper.stations[0]?.sectionId)
  const end = document.frameSections.find((section) => section.id === taper.stations[1]?.sectionId)
  assert.equal(start?.name, 'P1')
  assert.equal(end?.name, 'B1')
  assert.equal(
    validateProjectDocumentV8(document).issues.some((issue) => issue.code === 'member-section-missing'),
    false,
    'taper.stations 已提供截面时，顶层 sectionId 可以缺省',
  )
})

test('截面：面截面 Thickness mm→m；异常小厚度 warning', () => {
  const text = minimal([
    [
      'AREA SECTION PROPERTIES',
      [
        'Section=A1   Material=Q355   AreaType=Shell   Type=Shell-Thin   Thickness=120   BendThick=120',
        'Section=A2   Material=Q355   AreaType=Shell   Type=Shell-Thin   Thickness=0.0001   BendThick=0.0001',
      ],
    ],
  ])
  const result = plan(text)
  const a1 = result.document.surfaceSections.find((section) => section.name === 'A1')
  const a2 = result.document.surfaceSections.find((section) => section.name === 'A2')
  assert.ok(a1 !== undefined && a2 !== undefined)
  approx(a1.thickness, 0.12, 'A1 厚度')
  approx(a2.thickness, 1e-7, 'A2 厚度')
  assert.ok(result.report.warnings.some((warning) => warning.code === 'surface-thickness-tiny'))
})

test('截面：圆管壁厚 ≥ 半径 → 跳过截面（不写出能打开但算不了的文档）', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['FRAME SECTION PROPERTIES 01 - GENERAL', ['SectionName=BAD   Material=Q355   Shape=Pipe   t3=100   tw=60   Area=100   TorsConst=1   I33=1   I22=1']],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    ['FRAME SECTION ASSIGNMENTS', ['Frame=1   SectionType=Pipe   AnalSect=BAD   MatProp=Default']],
  ])
  const result = plan(text)
  assert.equal(result.document.frameSections.length, 0)
  assert.equal(result.document.members[0]?.sectionId, undefined)
  assert.ok(result.report.warnings.some((warning) => warning.code === 'frame-section-invalid-geometry'))
})

/* ───────────────────────── 几何 / 支座 ───────────────────────── */

test('几何：三角面与四角面按 joints 建（角点顺序 = Joint1…4）', () => {
  const text = minimal([
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=Q355   Thickness=100']],
    [
      'CONNECTIVITY - AREA',
      [
        'Area=1   NumJoints=3   Joint1=1   Joint2=2   Joint3=3',
        'Area=2   NumJoints=4   Joint1=1   Joint2=2   Joint3=3   Joint4=4',
      ],
    ],
    ['JOINT COORDINATES', [...JOINT_12, 'Joint=3   CoordSys=GLOBAL   XorR=6000   Y=4000   Z=0', 'Joint=4   CoordSys=GLOBAL   XorR=0   Y=4000   Z=0']],
    ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A1   MatProp=Default', 'Area=2   Section=A1   MatProp=Default']],
  ])
  const { document } = plan(text)
  const surfaces = document.members.filter((member) => member.kind === 'surface')
  assert.equal(surfaces.length, 2)
  const triangle = surfaces[0]
  const quad = surfaces[1]
  assert.ok(triangle !== undefined && quad !== undefined)
  assert.equal(triangle.joints.length, 3)
  assert.equal(quad.joints.length, 4)
  const trianglePoints = memberPointsOf(document, triangle.id)
  const quadPoints = memberPointsOf(document, quad.id)
  approx(quadPoints[2]?.[1], 4, '四角面的对角角点 y')
  assert.deepEqual(trianglePoints.map((point) => point[0]), [0, 6, 6])
  assert.deepEqual(quadPoints.map((point) => point[0]), [0, 6, 6, 0])
})

test('几何：>4 角面、未知节点、退化面都跳过并计数', () => {
  const text = minimal([
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=Q355   Thickness=100']],
    [
      'CONNECTIVITY - AREA',
      [
        'Area=1   NumJoints=5   Joint1=1   Joint2=2   Joint3=3   Joint4=4   Joint5=5',
        'Area=2   NumJoints=3   Joint1=1   Joint2=999   Joint3=3',
        'Area=3   NumJoints=3   Joint1=1   Joint2=1   Joint3=3',
      ],
    ],
    ['JOINT COORDINATES', [...JOINT_12, 'Joint=3   CoordSys=GLOBAL   XorR=6000   Y=4000   Z=0', 'Joint=4   CoordSys=GLOBAL   XorR=0   Y=4000   Z=0', 'Joint=5   CoordSys=GLOBAL   XorR=-1000   Y=4000   Z=0']],
    ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A1', 'Area=2   Section=A1', 'Area=3   Section=A1']],
  ])
  const result = plan(text)
  assert.equal(result.document.members.filter((member) => member.kind === 'surface').length, 0)
  const codes = new Set(result.report.skipped.map((group) => group.code))
  assert.ok(codes.has('area-corner-count'))
  assert.ok(codes.has('area-unknown-joint'))
  assert.ok(codes.has('area-degenerate'))
})

test('支座：v7 锚 joint；同坐标多节点吸附成同一 joint，掩码并集合并', () => {
  const text = minimal([
    [
      'JOINT RESTRAINT ASSIGNMENTS',
      [
        'Joint=1   U1=Yes   U2=Yes   U3=Yes   R1=Yes   R2=Yes   R3=Yes',
        'Joint=J-dup   U3=Yes',
        'Joint=J-free   U1=Yes',
      ],
    ],
    // 与 joint 1 同坐标的重复节点（SAP 里很常见），以及一个没有构件连接的节点。
    ['JOINT COORDINATES', [...JOINT_12, 'Joint=J-dup   CoordSys=GLOBAL   XorR=0   Y=0   Z=0', 'Joint=J-free   CoordSys=GLOBAL   XorR=9999   Y=0   Z=0']],
  ])
  const result = plan(text)
  // Joint=1 与 J-dup 坐标相同 → 吸附成同一个 joint，支座掩码并集合并；
  // J-free 没有构件端点，但 v7 支座直接锚 joint，照常导入。
  // ADR-0057：支座是结点属性（joints[].support），没有独立支座数组。
  const fixed = result.document.joints.find((joint) => joint.id === 1)?.support
  const free = result.document.joints.find((joint) => joint.id === 3)?.support
  assert.ok(fixed !== undefined && free !== undefined)
  assert.equal(fixed.preset, 'custom')
  assert.equal(fixed.fixed, 0b111111, '掩码按并集合并')
  assert.ok(
    result.document.joints.some((joint) => joint.id === 3 && Math.abs(joint.coords[0] - 9.999) < 1e-12),
    '没有构件端点的 joint 也能带支座',
  )
  assert.equal(free.fixed, 0b000001)
  const codes = new Set(result.report.skipped.map((group) => group.code))
  assert.equal(codes.has('support-no-member'), false)
  assert.ok(result.report.warnings.some((warning) => warning.code === 'support-mask-merged'))
})

test('支座：多个构件共用同一个 joint 时仍只写一个支座，锚点就是该 joint', () => {
  const text = minimal([
    ['CONNECTIVITY - FRAME', ['Frame=2   JointI=2   JointJ=1', 'Frame=1   JointI=1   JointJ=2']],
    ['FRAME SECTION ASSIGNMENTS', ['Frame=1   AnalSect=P1', 'Frame=2   AnalSect=P1']],
    ['JOINT RESTRAINT ASSIGNMENTS', ['Joint=1   U1=Yes   U2=Yes   U3=Yes']],
  ])
  const result = plan(text)
  const support = result.document.joints.find((joint) => joint.id === 1)?.support
  assert.ok(support !== undefined)
  // joint 1 同时被 Frame=1 的 i 端与 Frame=2 的 j 端引用；v7 只认 joint 身份，
  // 不存在"锚哪根构件"的选择；支座就挂在这个结点上。
  assert.equal(result.document.joints.filter((joint) => joint.support !== undefined).length, 1)
})

/* ───────────────────────── 释放 / beta ───────────────────────── */

test('释放 / beta：12 个分量映射、Angle 度→弧度、AdvanceAxes 与 PartialFix warning', () => {
  const text = minimal([
    [
      'FRAME RELEASE ASSIGNMENTS 1 - GENERAL',
      [
        'Frame=1   PI=Yes   V2I=No   V3I=No   TI=No   M2I=Yes   M3I=Yes   PJ=No   V2J=No   V3J=No   TJ=No   M2J=Yes   M3J=Yes   PartialFix=No',
        'Frame=99   PI=Yes   PartialFix=Yes',
      ],
    ],
    ['FRAME LOCAL AXES ASSIGNMENTS 1 - TYPICAL', ['Frame=1   Angle=90   AdvanceAxes=No', 'Frame=98   Angle=45   AdvanceAxes=Yes']],
  ])
  const result = plan(text)
  const member = result.document.members[0]
  assert.ok(member !== undefined)
  approx(member.beta, Math.PI / 2, 'beta')
  assert.deepEqual(member.releases, {
    i: ['du', 'rv', 'rw'],
    j: ['rv', 'rw'],
  })
  const codes = new Set(result.report.warnings.map((warning) => warning.code))
  assert.ok(codes.has('beta-advance-axes'))
  assert.ok(codes.has('release-partial-fix'))
})

test('释放：两端同时释放同一平动 / 扭转（机构）→ 跳过释放、保留几何', () => {
  const text = minimal([
    [
      'FRAME RELEASE ASSIGNMENTS 1 - GENERAL',
      ['Frame=1   PI=Yes   PJ=Yes   M2I=Yes   M2J=Yes'],
    ],
  ])
  const result = plan(text)
  const member = result.document.members[0]
  assert.ok(member !== undefined)
  assert.equal(member.releases, undefined)
  assert.ok(result.report.skipped.some((group) => group.code === 'release-mechanism'))
})

/* ───────────────────────────── 荷载 ───────────────────────────── */

/** 带 6 个节点、可构造水平 / 斜 / 竖杆的骨架。 */
const GEOMETRY_JOINTS = [
  'Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
  'Joint=2   CoordSys=GLOBAL   XorR=6000   Y=0   Z=0',
  'Joint=3   CoordSys=GLOBAL   XorR=0   Y=0   Z=3000',
  'Joint=4   CoordSys=GLOBAL   XorR=3000   Y=0   Z=6000',
]

/** 水平（1→2）、斜（1→3）、竖（3→4）三根杆。 */
const GEOMETRY_FRAMES = [
  'Frame=1   JointI=1   JointJ=2   IsCurved=No',
  'Frame=2   JointI=1   JointJ=3   IsCurved=No',
  'Frame=3   JointI=3   JointJ=4   IsCurved=No',
]
const GEOMETRY_ASSIGN = [
  'Frame=1   AnalSect=P1',
  'Frame=2   AnalSect=P1',
  'Frame=3   AnalSect=P1',
]

function loadModel(
  extra: readonly (readonly [string, readonly string[]])[],
): string {
  return s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['FRAME SECTION PROPERTIES 01 - GENERAL', SECTION_GENERAL],
    ['JOINT COORDINATES', GEOMETRY_JOINTS],
    ['CONNECTIVITY - FRAME', GEOMETRY_FRAMES],
    ['FRAME SECTION ASSIGNMENTS', GEOMETRY_ASSIGN],
    ['LOAD PATTERN DEFINITIONS', ['LoadPat=D   DesignType=Dead   SelfWtMult=1', 'LoadPat=W   DesignType=Wind   SelfWtMult=0']],
    ...extra,
  ])
}

test('荷载：结点力分量换算、同节点同样式合并、无端点 / 非全局跳过', () => {
  const text = loadModel([
    [
      'JOINT LOADS - FORCE',
      [
        'Joint=1   LoadPat=D   CoordSys=GLOBAL   F1=1000   F2=0   F3=-2000   M1=0   M2=0   M3=500',
        'Joint=1   LoadPat=D   CoordSys=GLOBAL   F1=500   F2=0   F3=0   M1=0   M2=0   M3=0',
        'Joint=2   LoadPat=D   CoordSys=Local   F1=1000',
      ],
    ],
    ['JOINT COORDINATES', [...GEOMETRY_JOINTS, 'Joint=99   CoordSys=GLOBAL   XorR=9999   Y=0   Z=0']],
  ])
  const result = plan(text)
  const loads = result.document.patterns[0]?.loads ?? []
  assert.equal(loads.length, 1, '同节点同样式的两条结点力合并为一条')
  const nodal = loads[0]
  assert.ok(nodal !== undefined && nodal.kind === 'nodal')
  assert.deepEqual(nodal.components, { fx: 1500, fz: -2000, mz: 0.5 })
  assert.deepEqual(nodal, { kind: 'nodal', joint: 1, components: { fx: 1500, fz: -2000, mz: 0.5 } })
  const codes = new Set(result.report.skipped.map((group) => group.code))
  assert.ok(codes.has('joint-load-coordsys'))
})

test('荷载：Gravity 线荷载直接写成 direction=gravity（水平 / 竖杆 / 斜杆都导入，q>0 向下）', () => {
  const text = loadModel([
    [
      'FRAME LOADS - DISTRIBUTED',
      [
        'Frame=1   LoadPat=D   CoordSys=GLOBAL   Type=Force   Dir=Gravity   DistType=RelDist   RelDistA=0   RelDistB=1   FOverLA=10   FOverLB=20',
        'Frame=2   LoadPat=D   CoordSys=GLOBAL   Type=Force   Dir=Gravity   DistType=RelDist   RelDistA=0   RelDistB=1   FOverLA=10   FOverLB=10',
        'Frame=3   LoadPat=D   CoordSys=GLOBAL   Type=Force   Dir=Gravity   DistType=RelDist   RelDistA=0   RelDistB=1   FOverLA=10   FOverLB=10',
      ],
    ],
  ])
  const result = plan(text)
  const loads = result.document.patterns[0]?.loads ?? []
  assert.equal(loads.length, 3, '水平 / 竖杆 / 斜杆的 Gravity 都导入（不再整条跳过）')
  for (const load of loads) {
    assert.ok(load.kind === 'line')
    assert.equal(load.direction, 'gravity', 'SAP Gravity → 文档 gravity（不再伪装 local-z / global-Z）')
    assert.ok(load.q > 0, 'Gravity 的 q > 0 向下')
  }
  const horizontal = loads[0]
  assert.ok(horizontal !== undefined && horizontal.kind === 'line')
  assert.equal(horizontal.member, 1)
  approx(horizontal.q, 10000, '水平杆 i 端集度')
  approx(horizontal.q2, 20000, '水平杆 j 端集度（梯形）')
  const vertical = loads[1]
  assert.ok(vertical !== undefined && vertical.kind === 'line')
  assert.equal(vertical.member, 2)
  approx(vertical.q, 10000, '竖杆集度')
  assert.equal(vertical.q2, undefined, '两端相同不写 q2')
  const inclined = loads[2]
  assert.ok(inclined !== undefined && inclined.kind === 'line')
  assert.equal(inclined.member, 3)
  approx(inclined.q, 10000, '斜杆集度')
  // 导入阶段不再因"轴向分量"整条丢弃。
  const codes = new Set(result.report.skipped.map((group) => group.code))
  assert.equal(codes.has('frame-load-axial'), false)
})

test('荷载：Local 3 / Local 2 按 SAP 局部轴映射到本仓库 local-w / local-v，并叠加 beta', () => {
  const text = loadModel([
    [
      'FRAME LOADS - DISTRIBUTED',
      [
        // 水平杆（u=+X）：SAP 局部 3 = w，beta=180 后变为 -w（local-w 负）。
        'Frame=1   LoadPat=W   CoordSys=Local   Type=Force   Dir=3   DistType=RelDist   RelDistA=0   RelDistB=1   FOverLA=30   FOverLB=30',
        // 斜杆（非竖直）、无 beta：SAP 局部 2 = +v → local-v 正。
        'Frame=3   LoadPat=W   CoordSys=Local   Type=Force   Dir=2   DistType=RelDist   RelDistA=0   RelDistB=1   FOverLA=40   FOverLB=40',
      ],
    ],
    ['FRAME LOCAL AXES ASSIGNMENTS 1 - TYPICAL', ['Frame=1   Angle=180   AdvanceAxes=No']],
  ])
  const result = plan(text)
  const loads = result.document.patterns[1]?.loads ?? []
  const onFrame1 = loads.find((load) => load.kind === 'line' && load.member === 1)
  const onFrame3 = loads.find((load) => load.kind === 'line' && load.member === 3)
  assert.ok(onFrame1 !== undefined && onFrame1.kind === 'line')
  assert.equal(onFrame1.direction, 'local-w')
  approx(onFrame1.q, -30000, 'beta=180 的 Local 3')
  assert.ok(onFrame3 !== undefined && onFrame3.kind === 'line')
  assert.equal(onFrame3.direction, 'local-v')
  approx(onFrame3.q, 40000, 'Local 2 → local-v')
})

test('荷载：部分长度（RelDistA/B 不是 0/1）整条跳过，不静默截断', () => {
  const text = loadModel([
    [
      'FRAME LOADS - DISTRIBUTED',
      [
        'Frame=1   LoadPat=D   CoordSys=GLOBAL   Type=Force   Dir=Gravity   DistType=RelDist   RelDistA=0.5   RelDistB=1   FOverLA=10   FOverLB=10',
      ],
    ],
  ])
  const result = plan(text)
  assert.equal(result.document.patterns[0]?.loads.length, 0)
  assert.ok(result.report.skipped.some((group) => group.code === 'frame-load-partial'))
})

test('荷载：面均布 Gravity → direction=gravity 正集度；Local 3 → local-w 正值；其它方向 warning', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=C30   Thickness=100']],
    ['JOINT COORDINATES', GEOMETRY_JOINTS],
    ['CONNECTIVITY - AREA', ['Area=1   NumJoints=3   Joint1=1   Joint2=2   Joint3=3']],
    ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A1   MatProp=Default']],
    ['LOAD PATTERN DEFINITIONS', ['LoadPat=D   DesignType=Dead   SelfWtMult=0', 'LoadPat=W   DesignType=Wind   SelfWtMult=0']],
    [
      'AREA LOADS - UNIFORM',
      [
        'Area=1   LoadPat=D   CoordSys=GLOBAL   Dir=Gravity   UnifLoad=0.002',
        'Area=1   LoadPat=W   CoordSys=Local   Dir=3   UnifLoad=0.003',
        'Area=1   LoadPat=W   CoordSys=Global   Dir=1   UnifLoad=0.004',
      ],
    ],
  ])
  const result = plan(text)
  const d = result.document.patterns[0]?.loads ?? []
  const w = result.document.patterns[1]?.loads ?? []
  assert.equal(d.length, 1)
  const gravity = d[0]
  assert.ok(gravity !== undefined && gravity.kind === 'surface')
  // SAP 的 Gravity 正值向下，与文档 gravity 同口径：直接转写，不再折成 global-Z 负值。
  assert.equal(gravity.direction, 'gravity')
  approx(gravity.q, 2000, 'Gravity 面荷载')
  assert.equal(w.length, 1, 'Local 1（全局 1）方向不支持，跳过')
  const local = w[0]
  assert.ok(local !== undefined && local.kind === 'surface')
  assert.equal(local.direction, 'local-w')
  approx(local.q, 3000, 'Local 3 面荷载')
  assert.ok(result.report.skipped.some((group) => group.code === 'area-load-unsupported'))
})

test('面：Section=None 导入为只导荷面；UNIFORM TO FRAME 导入 transfer 与 DistType', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=C30   Thickness=100']],
    [
      'JOINT COORDINATES',
      [
        'Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
        'Joint=2   CoordSys=GLOBAL   XorR=6000   Y=0   Z=0',
        'Joint=3   CoordSys=GLOBAL   XorR=6000   Y=4000   Z=0',
        'Joint=4   CoordSys=GLOBAL   XorR=0   Y=4000   Z=0',
      ],
    ],
    [
      'CONNECTIVITY - AREA',
      [
        'Area=1   NumJoints=4   Joint1=1   Joint2=2   Joint3=3   Joint4=4',
        'Area=2   NumJoints=4   Joint1=1   Joint2=2   Joint3=3   Joint4=4',
      ],
    ],
    [
      'AREA SECTION ASSIGNMENTS',
      ['Area=1   Section=None   MatProp=Default', 'Area=2   Section=A1   MatProp=Default'],
    ],
    ['LOAD PATTERN DEFINITIONS', ['LoadPat=D   DesignType=Dead   SelfWtMult=0']],
    [
      'AREA LOADS - UNIFORM TO FRAME',
      [
        'Area=1   LoadPat=D   CoordSys=GLOBAL   Dir=Gravity   UnifLoad=0.002   DistType="One way"',
        'Area=2   LoadPat=D   CoordSys=Local   Dir=3   UnifLoad=0.003   DistType="Two way"',
      ],
    ],
  ])
  const result = plan(text)
  const loadOnlyArea = result.document.members.find((member) => member.name === 'Area 1')
  const shellArea = result.document.members.find((member) => member.name === 'Area 2')
  assert.ok(loadOnlyArea !== undefined && shellArea !== undefined)
  assert.equal(loadOnlyArea.sectionId, undefined, 'None 面积对象不带真实截面')
  assert.equal(loadOnlyArea.surface?.behavior, 'none', 'Section=None ↔ surface.behavior=none')
  assert.ok(shellArea.sectionId !== undefined, '普通面积对象仍引用已解析的面截面')
  assert.equal(shellArea.surface, undefined)
  assert.equal(
    result.report.warnings.some((warning) => warning.code === 'area-section-assignment-missing'),
    false,
    'Section=None 是合法赋值，不应报缺少截面',
  )
  assert.equal(
    result.report.skipped.some((group) => group.code === 'area-load-to-frame-not-imported'),
    false,
    'UNIFORM TO FRAME 已解析，不应再整表跳过',
  )

  const loads = result.document.patterns[0]?.loads ?? []
  assert.equal(loads.length, 2)
  const gravity = loads.find((load) => load.kind === 'surface' && load.member === loadOnlyArea.id)
  const local = loads.find((load) => load.kind === 'surface' && load.member === shellArea.id)
  assert.ok(gravity !== undefined && gravity.kind === 'surface')
  assert.equal(gravity.direction, 'gravity')
  approx(gravity.q, 2000, 'U2F Gravity 面荷载')
  assert.deepEqual(gravity.transfer, { target: 'frames', distribution: 'one-way' })
  assert.ok(local !== undefined && local.kind === 'surface')
  assert.equal(local.direction, 'local-w')
  approx(local.q, 3000, 'U2F Local 3 面荷载')
  assert.deepEqual(local.transfer, { target: 'frames', distribution: 'two-way' })
})

test('面：三角面 Section=None 导入为 3 角点只导荷面', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=C30   Thickness=100']],
    [
      'JOINT COORDINATES',
      [
        'Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
        'Joint=2   CoordSys=GLOBAL   XorR=6000   Y=0   Z=0',
        'Joint=3   CoordSys=GLOBAL   XorR=0   Y=4000   Z=0',
      ],
    ],
    ['CONNECTIVITY - AREA', ['Area=1   NumJoints=3   Joint1=1   Joint2=2   Joint3=3']],
    ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=None   MatProp=Default']],
  ])
  const result = plan(text)
  const surface = result.document.members.find((member) => member.name === 'Area 1')
  assert.ok(surface !== undefined)
  assert.equal(surface.kind, 'surface')
  assert.equal(surface.joints.length, 3)
  assert.equal(surface.sectionId, undefined)
  assert.equal(surface.surface?.behavior, 'none')
  assert.equal(
    result.report.warnings.some((warning) => warning.code === 'area-section-assignment-missing'),
    false,
    'Section=None 是合法赋值，不按缺截面处理',
  )
})

/* ───────────────────────── 编组 / 缺表 ───────────────────────── */

test('编组：GROUPS 2 的 Frame / Area / Joint 建 explicit 组；GROUPS 3 不导入', () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['FRAME SECTION PROPERTIES 01 - GENERAL', SECTION_GENERAL],
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=C30   Thickness=100']],
    ['JOINT COORDINATES', GEOMETRY_JOINTS],
    ['CONNECTIVITY - FRAME', GEOMETRY_FRAMES],
    ['CONNECTIVITY - AREA', ['Area=1   NumJoints=3   Joint1=1   Joint2=2   Joint3=3']],
    ['FRAME SECTION ASSIGNMENTS', GEOMETRY_ASSIGN],
    ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A1']],
    ['GROUPS 1 - DEFINITIONS', ['GroupName=G1   Selection=Yes', 'GroupName=G2   Selection=Yes', 'GroupName=EMPTY   Selection=Yes']],
    [
      'GROUPS 2 - ASSIGNMENTS',
      [
        'GroupName=G1   ObjectType=Frame   ObjectLabel=1',
        'GroupName=G1   ObjectType=Area   ObjectLabel=1',
        'GroupName=G2   ObjectType=Joint   ObjectLabel=1',
        'GroupName=G2   ObjectType=Frame   ObjectLabel=2',
      ],
    ],
    ['GROUPS 3 - MASSES AND WEIGHTS', ['GroupName=G1   Mass=1   Weight=2']],
  ])
  const result = plan(text)
  const groups = result.document.groups
  assert.equal(groups.length, 2, 'G1 / G2 有成员；EMPTY 不建空组')
  const g1 = groups.find((group) => group.name === 'G1')
  const g2 = groups.find((group) => group.name === 'G2')
  assert.ok(g1 !== undefined && g2 !== undefined)
  assert.equal(g1.membership, 'explicit')
  assert.equal(g1.kind, 's2k')
  const frame1 = result.document.members.find((member) => member.name === 'Frame 1')
  const area1 = result.document.members.find((member) => member.name === 'Area 1')
  const frame2 = result.document.members.find((member) => member.name === 'Frame 2')
  assert.ok(frame1 !== undefined && area1 !== undefined && frame2 !== undefined)
  assert.deepEqual(frame1.groupIds, [g1.id])
  assert.deepEqual(area1.groupIds, [g1.id])
  assert.deepEqual(frame2.groupIds, [g2.id])
  // Joint 成员写 v7 的 group.jointIds（与 SAP 的 GROUPS 2 ObjectType=Joint 同构）。
  assert.deepEqual(g2.jointIds, [1])
  const codes = new Set(result.report.skipped.map((group) => group.code))
  assert.equal(codes.has('group-joint-not-imported'), false)
  assert.ok(codes.has('group-mass-not-imported'))
})

test('缺表 / 未知表：warning 点名，不静默', () => {
  const text = s2kOf([
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    ['SOME FUTURE TABLE', ['X=1']],
  ])
  const result = plan(text)
  const codes = new Set(result.report.warnings.map((warning) => warning.code))
  assert.ok(codes.has('s2k-table-missing'))
  assert.ok(codes.has('s2k-table-unknown'))
  assert.ok(codes.has('frame-section-assignment-missing'))
})

test('空模型（没有连通表）→ S2kPlanError s2k-nothing-to-import', () => {
  const text = s2kOf([['JOINT COORDINATES', JOINT_12]])
  assert.throws(
    () => plan(text),
    (error: unknown) => error instanceof S2kPlanError && error.code === 's2k-nothing-to-import',
  )
})

/* ───────────────────────── v8 契约 / 吸附报告 ───────────────────────── */

test('v8：候选文档直接是 joints 一等实体，validateProjectDocumentV8 通过', () => {
  const { document } = plan(minimal())
  assert.equal(document.formatVersion, FORMAT_VERSION)
  assert.equal(document.joints.length, 2)
  assert.ok(document.nextJointId > Math.max(...document.joints.map((joint) => joint.id)))
  const validation = validateProjectDocumentV8(document)
  assert.equal(validation.ok, true, validation.issues.map((issue) => issue.code).join(','))
  const frame = document.members[0]
  assert.ok(frame !== undefined)
  assert.deepEqual(frame.joints, [1, 2], 'SAP 的数字 joint 名原样用作文档 joint id')
})

test('v8：同坐标多个 source joint 按 1 µm 吸附成一个，并在报告里显式计数', () => {
  const text = minimal([
    [
      'JOINT COORDINATES',
      [
        ...JOINT_12,
        'Joint=J-dup   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
      ],
    ],
    // J-dup 与 Joint=1 同坐标：两根框架分别引用两个名字，导入后应连在同一个 joint。
    ['CONNECTIVITY - FRAME', ['Frame=1   JointI=1   JointJ=2', 'Frame=2   JointI=J-dup   JointJ=2']],
    ['FRAME SECTION ASSIGNMENTS', ['Frame=1   AnalSect=P1', 'Frame=2   AnalSect=P1']],
  ])
  const result = plan(text)
  assert.equal(result.report.counts.joints, 3, '源文件 3 行 joint')
  assert.equal(result.report.counts.documentJoints, 2, '合并后 2 个文档 joint')
  assert.equal(result.report.counts.mergedPoints, 1, '1 个点因吸附合并')
  const [frame1, frame2] = result.document.members
  assert.ok(frame1 !== undefined && frame2 !== undefined)
  assert.equal(frame1.joints[0], frame2.joints[0], '两个名字吸附到同一个 joint 身份')
  assert.equal(validateProjectDocumentV8(result.document).ok, true)
})

/* ───────────────────────── 请求两阶段 ───────────────────────── */

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10 }

function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '导入前的模型',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 3,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

interface Harness {
  readonly service: S2kImportService
  readonly current: () => ProjectDocumentV8
  readonly opened: () => readonly ProjectDocumentV8[]
}

function createHarness(document: ProjectDocument = baseDocument()): Harness {
  // 打开只接受 v8：夹具按 v6 坐标形状书写，构造时落成 v8（与产品同一构造核心）。
  let current: ProjectDocumentV8 = v8Document(document)
  const opened: ProjectDocumentV8[] = []
  return {
    service: {
      document: () => current,
      open: (next) => {
        current = next as ProjectDocumentV8
        opened.push(current)
      },
    },
    current: () => current,
    opened: () => opened,
  }
}

function request(
  payload: unknown,
  options: {
    readonly service?: S2kImportService
    readonly locked?: boolean
    readonly solving?: boolean
  } = {},
): Promise<S2kImportResponse> {
  return s2kImportRequest({
    payload,
    ...(options.service === undefined ? {} : { service: options.service }),
    ...(options.locked === true ? { locked: true } : {}),
    ...(options.solving === true ? { solving: true } : {}),
  })
}

test('请求：preview 只算不写（文档与 open 都不动），并给出 counts / units / bbox', async () => {
  const harness = createHarness()
  const before = harness.current()
  const response = await request(
    { action: 'preview', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } },
    { service: harness.service },
  )
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  if (!response.body.ok) return
  assert.equal(response.body.action, 'preview')
  assert.equal(response.body.applied, undefined)
  assert.equal(response.body.report.counts.frames, 1)
  assert.equal(response.body.report.counts.members, 1)
  assert.equal(response.body.report.counts.materials, 4)
  assert.equal(response.body.report.units, 'N, mm, C')
  assert.ok(response.body.report.bbox !== undefined)
  assert.equal(harness.opened().length, 0, 'preview 不得 open')
  assert.equal(harness.current(), before, 'preview 不得改文档')
})

test('请求：apply 整份替换（新 guid、旧构件消失、session 声明一步撤销）', async () => {
  const harness = createHarness()
  const previous = harness.current()
  const response = await request(
    { action: 'apply', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } },
    { service: harness.service },
  )
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  if (!response.body.ok) return
  assert.equal(response.body.action, 'apply')
  assert.ok(response.body.applied !== undefined)
  assert.equal(response.body.applied.membersBefore, 1)
  assert.equal(response.body.applied.members, 1)
  assert.equal(response.body.applied.jointsBefore, 2)
  assert.equal(response.body.applied.joints, 2)
  assert.equal(harness.opened().length, 1)
  const after = harness.current()
  assert.notEqual(after.guid, previous.guid, '替换后必须是新文档')
  assert.equal(after.name, 'demo')
  assert.equal(response.body.session?.undo, 'one-step')
  assert.equal(response.body.session?.history, 'kept')
  assert.ok(response.body.applied.guid === after.guid)
  // 旧文档的 300×600 截面不在新文档里（证明是替换，不是合并）。
  assert.equal(after.frameSections.some((section) => section.name === '300×600'), false)
  // 导入后的文档必须是 v8，且 joints / 构件引用自洽。
  assert.equal(after.formatVersion, FORMAT_VERSION)
  assert.equal(after.joints.length, 2)
  for (const member of after.members) {
    for (const jointId of member.joints) {
      assert.ok(after.joints.some((joint) => joint.id === jointId))
    }
  }
  assert.ok(after.nextJointId > Math.max(...after.joints.map((joint) => joint.id)))
})

test('请求：锁定 / 求解中只拦 apply（422），preview 照常', async () => {
  const harness = createHarness()
  const payload = { action: 'apply', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } }
  const preview = await request(
    { ...payload, action: 'preview' },
    { service: harness.service, locked: true, solving: true },
  )
  assert.equal(preview.status, 200)

  const locked = await request(payload, { service: harness.service, locked: true })
  assert.equal(locked.status, 422)
  assert.equal(failureOf(locked).code, 'model-locked')
  assert.equal(harness.opened().length, 0)

  const solving = await request(payload, { service: harness.service, solving: true })
  assert.equal(solving.status, 422)
  assert.equal(failureOf(solving).code, 'solve-in-progress')
  assert.equal(harness.opened().length, 0)
})

test('请求：非 s2k 400、坏 base64 400、单位不支持 422、空模型 422，且都不动文档', async () => {
  const harness = createHarness()
  const before = harness.current()
  const notS2k = await request(
    { action: 'preview', file: { name: 'x.s2k', dataBase64: encodeBase64('hello world') } },
    { service: harness.service },
  )
  assert.equal(notS2k.status, 400)
  assert.equal(failureOf(notS2k).code, 's2k-not-s2k')

  const badBase64 = await request(
    { action: 'preview', file: { name: 'x.s2k', dataBase64: 'not base64!' } },
    { service: harness.service },
  )
  assert.equal(badBase64.status, 400)

  const units = await request(
    {
      action: 'preview',
      file: { name: 'x.s2k', dataBase64: encodeBase64(minimal([], { units: 'lbf, ft, F' })) },
    },
    { service: harness.service },
  )
  assert.equal(units.status, 422)
  assert.equal(failureOf(units).code, 's2k-units-unsupported')

  const empty = await request(
    {
      action: 'preview',
      file: { name: 'x.s2k', dataBase64: encodeBase64(s2kOf([['JOINT COORDINATES', JOINT_12]])) },
    },
    { service: harness.service },
  )
  assert.equal(empty.status, 422)
  assert.equal(failureOf(empty).code, 's2k-nothing-to-import')

  assert.equal(harness.current(), before)
  assert.equal(harness.opened().length, 0)
})

test('请求：缺少工作台 / 请求体畸形 / action 未知都给可操作失败', async () => {
  const noService = await request(
    { action: 'preview', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } },
  )
  assert.equal(noService.status, 503)
  assert.equal(failureOf(noService).code, 'capability-missing')

  const badBody = await request(null)
  assert.equal(badBody.status, 400)

  const harness = createHarness()
  const badAction = await request(
    { action: 'merge', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } },
    { service: harness.service },
  )
  assert.equal(badAction.status, 400)
  assert.equal(failureOf(badAction).code, 's2k-action-invalid')
})

test('请求：apply 时没有打开文档 → 400 document-missing（不静默建一份）', async () => {
  const service: S2kImportService = {
    document: () => {
      throw new Error('还没有打开项目文档')
    },
    open: () => {
      throw new Error('不应调用 open')
    },
  }
  const response = await request(
    { action: 'apply', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } },
    { service },
  )
  assert.equal(response.status, 400)
  assert.equal(failureOf(response).code, 'document-missing')
})

test('请求：workbench 拒绝 open → 422 s2k-open-failed，当前文档不变', async () => {
  const base = baseDocument()
  const service: S2kImportService = {
    document: () => v8Document(base),
    open: () => {
      throw new Error('求解正在使用当前文档')
    },
  }
  const response = await request(
    { action: 'apply', file: { name: 'demo.s2k', dataBase64: encodeBase64(minimal()) } },
    { service },
  )
  assert.equal(response.status, 422)
  assert.equal(failureOf(response).code, 's2k-open-failed')
  assert.deepEqual(service.document(), v8Document(base), '拒绝打开时当前文档一个字节都不变')
})

test('常量：64 MB 上限（样例 35 MB 必须能进）', () => {
  assert.equal(MAX_S2K_BYTES, 64 * 1024 * 1024)
  assert.ok(MAX_S2K_BYTES > 35 * 1024 * 1024)
})

/* ───────────── 2026-12-30：preview 与 apply 同口径校验 + 根因报错 ───────────── */

function areaImportFixture(options: {
  readonly withAreaSection?: boolean
  readonly withAssignment?: boolean
  readonly sectionRows?: readonly string[]
}): string {
  const withAreaSection = options.withAreaSection ?? true
  const withAssignment = options.withAssignment ?? true
  const sectionRows = options.sectionRows ?? ['Section=A1   Material=C30   Thickness=120']
  const tables: (readonly [string, readonly string[]])[] = [
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['FRAME SECTION PROPERTIES 01 - GENERAL', SECTION_GENERAL],
    [
      'JOINT COORDINATES',
      [
        ...JOINT_12,
        'Joint=11   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
        'Joint=12   CoordSys=GLOBAL   XorR=2000   Y=0   Z=0',
        'Joint=13   CoordSys=GLOBAL   XorR=0   Y=2000   Z=0',
      ],
    ],
    ['CONNECTIVITY - FRAME', FRAME_1],
    ['FRAME SECTION ASSIGNMENTS', FRAME_ASSIGN],
    ['CONNECTIVITY - AREA', ['Area=1   NumJoints=3   Joint1=11   Joint2=12   Joint3=13']],
  ]
  if (withAreaSection) tables.push(['AREA SECTION PROPERTIES', sectionRows])
  if (withAssignment) {
    tables.push(['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A1   MatProp=Default']])
  }
  return s2kOf(tables)
}

test('请求：缺 AREA SECTION PROPERTIES 表时 preview 与 apply 都给根因诊断且不写文档', async () => {
  const text = areaImportFixture({ withAreaSection: false })
  // 纯映射契约不变：几何保留 + warning，不抛异常。
  const mapped = plan(text)
  assert.equal(
    mapped.document.members.some((member) => member.kind === 'surface'),
    true,
  )
  const planCodes = new Set(mapped.report.warnings.map((warning) => warning.code))
  assert.ok(planCodes.has('s2k-table-missing'))
  assert.ok(planCodes.has('area-section-assignment-missing'))

  const harness = createHarness()
  const before = harness.current()

  const preview = await request(
    { action: 'preview', file: { name: 'partial.s2k', dataBase64: encodeBase64(text) } },
    { service: harness.service },
  )
  assert.equal(preview.status, 422)
  assert.equal(failureOf(preview).code, 's2k-candidate-invalid')
  const previewFailure = failureOf(preview)
  assert.ok(previewFailure.message.includes('AREA SECTION PROPERTIES'))
  assert.ok(previewFailure.message.includes('member-section-missing'))
  assert.ok(previewFailure.message.includes('SAP2000'))
  assert.ok(previewFailure.message.includes('当前文档没有任何改动'))
  assert.equal(previewFailure.issues.length, 1)
  assert.equal(preview.body.ok, false)
  if (!preview.body.ok) {
    const summary = preview.body.summary
    assert.ok(summary !== undefined)
    assert.equal(summary.errorCount, 1)
    assert.ok(summary.missingTables.includes('AREA SECTION PROPERTIES'))
    assert.ok(summary.rootCauses.some((line) => line.includes('area-section-assignment-missing')))
  }

  const apply = await request(
    { action: 'apply', file: { name: 'partial.s2k', dataBase64: encodeBase64(text) } },
    { service: harness.service },
  )
  assert.equal(apply.status, 422)
  const applyFailure = failureOf(apply)
  assert.equal(applyFailure.code, 's2k-candidate-invalid')
  assert.ok(applyFailure.message.includes('AREA SECTION PROPERTIES'))
  assert.equal(applyFailure.message.includes('面的角点退化、支座目标重复'), false)

  assert.equal(harness.opened().length, 0, '失败时不得 open')
  assert.equal(harness.current(), before, '失败时不得改当前文档')
})

test('请求：缺 AREA SECTION ASSIGNMENTS 表时 preview 点名缺表', async () => {
  const text = areaImportFixture({ withAssignment: false })
  const preview = await request(
    { action: 'preview', file: { name: 'no-assign.s2k', dataBase64: encodeBase64(text) } },
    { service: createHarness().service },
  )
  assert.equal(preview.status, 422)
  const failure = failureOf(preview)
  assert.ok(failure.message.includes('AREA SECTION ASSIGNMENTS'))
  assert.equal(preview.body.ok, false)
  if (!preview.body.ok) {
    assert.ok(preview.body.summary?.missingTables.includes('AREA SECTION ASSIGNMENTS'))
  }
})

test('面截面：Material 列缺失时显式报 surface-section-material-missing，不再静默漏建', async () => {
  const text = areaImportFixture({
    sectionRows: ['Section=A_NO_MAT   Thickness=120'],
  })
  const mapped = plan(text)
  assert.equal(mapped.document.surfaceSections.length, 0)
  const warning = mapped.report.warnings.find((entry) => entry.code === 'surface-section-material-missing')
  assert.ok(warning !== undefined, '必须发面截面材料缺失 warning')
  assert.ok(warning.message.includes('A_NO_MAT'), 'warning 应点名缺失面截面名')

  const preview = await request(
    { action: 'preview', file: { name: 'no-mat.s2k', dataBase64: encodeBase64(text) } },
    { service: createHarness().service },
  )
  assert.equal(preview.status, 422)
  assert.ok(failureOf(preview).message.includes('surface-section-material-missing'))
})

test('S2K Nonprismatic 两端 General 截面：导入与 preview 成功且报告带特性插值近似 warning', async () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        'SectionName=G_START   Material=Q355   Shape=General   Area=10000   TorsConst=5000000   I33=200000000   I22=100000000',
        'SectionName=G_END   Material=Q355   Shape=General   Area=6000   TorsConst=2000000   I33=90000000   I22=45000000',
        'SectionName=NP_G   Shape=Nonprismatic   Color=White',
      ],
    ],
    ['FRAME SECTION PROPERTIES 05 - NONPRISMATIC', ['SectionName=NP_G   NumSegments=1   SegmentNum=1   StartSect=G_START   EndSect=G_END   LengthType=Variable   VarLength=1   EI33Var=Linear   EI22Var=Linear']],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    ['FRAME SECTION ASSIGNMENTS', ['Frame=1   SectionType=Nonprismatic   AutoSelect=N.A.   AnalSect=NP_G   DesignSect=NP_G   MatProp=Default']],
  ])
  const harness = createHarness()
  const apply = await request(
    { action: 'apply', file: { name: 'gen-taper.s2k', dataBase64: encodeBase64(text) } },
    { service: harness.service },
  )
  assert.equal(apply.status, 200, JSON.stringify(apply.body).slice(0, 400))
  assert.equal(apply.body.ok, true)
  if (apply.body.ok) {
    assert.ok(
      apply.body.report.warnings.some((w) => w.code === 'taper-section-property-interpolation'),
      '导入报告应包含派生给出的变截面特性插值 warning',
    )
  }
  // 导入后文档必须真的能派生（与 /api/state 同一条路径）
  const { deriveAnalysisModelV8 } = await import('@building-in-one/bio-struct-model')
  const derived = deriveAnalysisModelV8(harness.current(), undefined, { skipValidation: true })
  assert.ok(derived.model.elements.length > 1, '变截面派生出多段单元')
})

test('请求：文档校验通过但派生失败的候选在 preview/apply 都被拦下，不替换工作台', async () => {
  // P1 材料为 Q355，C_END 材料为 C30：变截面两端材料不一致在派生层抛 taper-material-mismatch。
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        'SectionName=P1   Material=Q355   Shape=Rectangular   t3=400   t2=300   Area=120000   TorsConst=100000000   I33=160000000   I22=90000000',
        'SectionName=C_END   Material=C30   Shape=Rectangular   t3=300   t2=300   Area=90000   TorsConst=70000000   I33=60000000   I22=60000000',
        'SectionName=NP_M   Shape=Nonprismatic   Color=White',
      ],
    ],
    ['FRAME SECTION PROPERTIES 05 - NONPRISMATIC', ['SectionName=NP_M   NumSegments=1   SegmentNum=1   StartSect=P1   EndSect=C_END   LengthType=Variable   VarLength=1   EI33Var=Linear   EI22Var=Linear']],
    ['JOINT COORDINATES', JOINT_12],
    ['CONNECTIVITY - FRAME', FRAME_1],
    ['FRAME SECTION ASSIGNMENTS', ['Frame=1   SectionType=Nonprismatic   AutoSelect=N.A.   AnalSect=NP_M   DesignSect=NP_M   MatProp=Default']],
  ])
  const harness = createHarness()
  const before = harness.current()

  const apply = await request(
    { action: 'apply', file: { name: 'mat-taper.s2k', dataBase64: encodeBase64(text) } },
    { service: harness.service },
  )
  assert.equal(apply.status, 422)
  assert.equal(apply.body.ok, false)
  assert.equal(apply.body.error?.code, 's2k-candidate-derivation-failed')
  assert.ok(apply.body.error?.message.includes('taper-material-mismatch'))

  const preview = await request(
    { action: 'preview', file: { name: 'mat-taper.s2k', dataBase64: encodeBase64(text) } },
    { service: harness.service },
  )
  assert.equal(preview.status, 422)
  assert.equal(preview.body.ok, false)
  assert.equal(preview.body.error?.code, 's2k-candidate-derivation-failed')
  assert.equal(harness.opened().length, 0)
  assert.equal(harness.current(), before)
})

test('非共面四角面自动拆成 2 个共面三角面：同截面/编组继承，压力 q 同步复制，后续建工况导荷派生不再报错', async () => {
  const text = s2kOf([
    ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
    ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
    ['AREA SECTION PROPERTIES', ['Section=A1   Material=C30   Thickness=150']],
    [
      'JOINT COORDINATES',
      [
        'Joint=11   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
        'Joint=12   CoordSys=GLOBAL   XorR=6000   Y=0   Z=0',
        'Joint=13   CoordSys=GLOBAL   XorR=6000   Y=4000   Z=500',
        'Joint=14   CoordSys=GLOBAL   XorR=0   Y=4000   Z=0',
      ],
    ],
    ['CONNECTIVITY - AREA', ['Area=1   NumJoints=4   Joint1=11   Joint2=12   Joint3=13   Joint4=14']],
    ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A1   MatProp=Default']],
    ['AREA LOADS - UNIFORM', ['Area=1   LoadPat=D   CoordSys=GLOBAL   Dir=Gravity   UnifLoad=0.005']],
    ['LOAD PATTERN DEFINITIONS', ['LoadPat=D   Type="DEAD"   SelfWtMult=0']],
  ])
  // 补面荷载默认 behavior 不必设：直接给显式 transfer 让导荷 target=frames 也覆盖到
  const mapped = plan(text)
  const surfaces = mapped.document.members.filter((m) => m.kind === 'surface')
  assert.equal(surfaces.length, 2, '1 个翘曲四角面拆成 2 个三角面')
  assert.equal(surfaces[0]?.sectionId, surfaces[1]?.sectionId)
  assert.equal(surfaces[0]?.joints.length, 3)
  assert.equal(surfaces[1]?.joints.length, 3)
  assert.ok(mapped.report.warnings.some((w) => w.code === 'area-warped-quad-triangulated'))

  const harness = createHarness()
  const apply = await request(
    { action: 'apply', file: { name: 'warp.s2k', dataBase64: encodeBase64(text) } },
    { service: harness.service },
  )
  assert.equal(apply.status, 200, JSON.stringify(apply.body).slice(0, 400))

  const doc = harness.current()
  const surfIds = new Set(surfaces.map((m) => m.id))
  const isSurfaceOnTwin = (l: LoadV7): l is SurfaceLoad =>
    l.kind === 'surface' && surfIds.has(l.member)
  const pressureLoads = (doc.patterns ?? []).flatMap((p) => p.loads).filter(isSurfaceOnTwin)
  assert.equal(pressureLoads.length, 2, '同一压力荷载同步作用于两个三角面')
  assert.equal(pressureLoads[0]?.q, pressureLoads[1]?.q)

  // 加上引用该样式的荷载工况后，派生不得抛 surface-transfer-face-warped，且有几何
  const { deriveAnalysisModelV8 } = await import('@building-in-one/bio-struct-model')
  const patName = doc.patterns.find((p) => p.loads.some((l) => l.kind === 'surface' && surfIds.has(l.member)))?.name
  assert.ok(patName !== undefined)
  const withCase: ProjectDocumentV8 = {
    ...doc,
    loadCases: [{ name: 'D', type: 'linear-static', loads: [{ pattern: patName, factor: 1 }], spec: { type: 'linear-static' } } as DocumentLoadCase],
  }
  const derived = deriveAnalysisModelV8(withCase, undefined, { skipValidation: true })
  assert.ok(derived.model.nodes.length > 0)
})

/* ───────────────────────────── S2K u2fMode（ADR-0098 §四.3） ───────────────────────────── */

function u2fFixtureS2k(): string {
  return s2kOf(
    [
      ['MATERIAL PROPERTIES 01 - GENERAL', MATERIAL_GENERAL],
      ['MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', MATERIAL_BASIC],
      ['FRAME SECTION PROPERTIES 01 - GENERAL', SECTION_GENERAL],
      [
        'JOINT COORDINATES',
        [
          'Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
          'Joint=2   CoordSys=GLOBAL   XorR=6000   Y=0   Z=0',
          'Joint=3   CoordSys=GLOBAL   XorR=6000   Y=6000   Z=0',
          'Joint=4   CoordSys=GLOBAL   XorR=0   Y=6000   Z=0',
        ],
      ],
      [
        'CONNECTIVITY - FRAME',
        [
          'Frame=1   JointI=1   JointJ=2   IsCurved=No   Length=6000',
          'Frame=2   JointI=3   JointJ=4   IsCurved=No   Length=6000',
        ],
      ],
      [
        'FRAME SECTION ASSIGNMENTS',
        [
          'Frame=1   SectionType=Pipe   AutoSelect=N.A.   AnalSect=P1   DesignSect=P1   MatProp=Default',
          'Frame=2   SectionType=Pipe   AutoSelect=N.A.   AnalSect=P1   DesignSect=P1   MatProp=Default',
        ],
      ],
      ['AREA SECTION PROPERTIES', ['Section=A-WM1   Material=Q355   Thickness=0.0001']],
      ['CONNECTIVITY - AREA', ['Area=1   NumJoints=4   Joint1=1   Joint2=2   Joint3=3   Joint4=4']],
      ['AREA SECTION ASSIGNMENTS', ['Area=1   Section=A-WM1   MatProp=Default']],
      [
        'AREA LOADS - UNIFORM TO FRAME',
        ['Area=1   LoadPat=D   CoordSys=GLOBAL   Dir=Gravity   UnifLoad=0.001   DistType="Two way"'],
      ],
      [
        'AREA LOADS - UNIFORM',
        ['Area=1   LoadPat=L   CoordSys=GLOBAL   Dir=Gravity   UnifLoad=0.0005'],
      ],
      [
        'LOAD PATTERN DEFINITIONS',
        ['LoadPat=D   Type="DEAD"   SelfWtMult=0', 'LoadPat=L   Type="LIVE"   SelfWtMult=0'],
      ],
    ],
    { units: 'N, mm, C' },
  )
}

test('S2K u2fMode：缺省 false 保持原导入字段（不写 method=u2f、不把面改 behavior=none）', async () => {
  const harness = createHarness()
  const res = await request(
    { action: 'apply', file: { name: 'default.s2k', dataBase64: encodeBase64(u2fFixtureS2k()) } },
    { service: harness.service },
  )
  assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 400))
  const doc = harness.current()
  const face = doc.members.find((m) => m.kind === 'surface') as unknown as { surface?: { behavior?: string } }
  assert.notEqual(face.surface?.behavior, 'none', '缺省导入不把超薄虚面改成只导荷')
  const surfLoads = doc.patterns.flatMap((p) => p.loads).filter((l) => l.kind === 'surface')
  assert.ok(surfLoads.length >= 2)
  for (const l of surfLoads) {
    const method = (l as SurfaceLoad).transfer?.method
    assert.notEqual(method, 'u2f', '缺省导入不写 method=u2f')
  }
})

test('S2K u2fMode=true：U2F 与超薄虚面上的 Uniform 荷载一并转 method=u2f，面设 behavior=none 且可派生', async () => {
  const harness = createHarness()
  const res = await request(
    { action: 'apply', u2fMode: true, file: { name: 'u2f.s2k', dataBase64: encodeBase64(u2fFixtureS2k()) } },
    { service: harness.service },
  )
  assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 400))
  assert.equal(res.body.ok, true)
  if (!res.body.ok) assert.fail(`u2fMode apply 应成功：${JSON.stringify(res.body).slice(0, 300)}`)
  const report = res.body.report
  assert.ok(report.notes.some((n) => n.includes('U2F')))

  const doc = harness.current()
  const face = doc.members.find((m) => m.kind === 'surface') as unknown as { surface?: { behavior?: string } }
  assert.equal(face.surface?.behavior, 'none', '超薄导荷虚面应设为只导荷')

  for (const pName of ['D', 'L']) {
    const pat = doc.patterns.find((p) => p.name === pName)
    assert.ok(pat !== undefined)
    const loads = pat.loads.filter((l) => l.kind === 'surface') as SurfaceLoad[]
    assert.equal(loads.length, 1, `${pName} 应各有 1 条面荷载`)
    assert.equal(loads[0]?.transfer?.method, 'u2f')
    assert.equal(loads[0]?.transfer?.target, 'frames')
  }

  // 建齐 D、L 两个工况后完整派生应成功（无虚面边覆盖错误）
  const withCases: ProjectDocumentV8 = {
    ...doc,
    loadCases: ['D', 'L'].map((name) => ({
      name,
      type: 'linear-static',
      loads: [{ pattern: name, factor: 1 }],
      spec: { type: 'linear-static' },
    })),
  }
  const { deriveAnalysisModelV8 } = await import('@building-in-one/bio-struct-model')
  const derived = deriveAnalysisModelV8(withCases)
  assert.ok(derived.warnings.some((w) => w.code === 'u2f-load-equivalent'))
})

test('S2K u2fMode 非布尔值返回 400 且不替换当前文档', async () => {
  const harness = createHarness()
  const before = harness.current()
  const res = await request(
    { action: 'apply', u2fMode: 'true', file: { name: 'u2f.s2k', dataBase64: encodeBase64(u2fFixtureS2k()) } },
    { service: harness.service },
  )
  assert.equal(res.status, 400)
  assert.equal(failureOf(res).code, 's2k-u2f-mode-invalid')
  assert.equal(harness.current(), before, '拒绝时当前文档对象引用不变')
})

/* ───────────────────────── Link（v10） / 不等翼缘 I ───────────────────────── */

/** 从 `samples/shantou.s2k` 的 `CONNECTIVITY - LINK` 摘录的 60 条（Link / JointI / JointJ）。 */
const SAMPLE_LINK_CONNECTIVITY: readonly string[] = [
  'Link=1   JointI=7085   JointJ=4821',
  'Link=2   JointI=4821   JointJ=7063',
  'Link=3   JointI=4252   JointJ=4662',
  'Link=4   JointI=4600   JointJ=4821',
  'Link=5   JointI=3021   JointJ=5398',
  'Link=6   JointI=4821   JointJ=7062',
  'Link=7   JointI=7086   JointJ=4821',
  'Link=8   JointI=4821   JointJ=7061',
  'Link=9   JointI=7069   JointJ=4662',
  'Link=10   JointI=4662   JointJ=7050',
  'Link=11   JointI=7079   JointJ=4662',
  'Link=12   JointI=4662   JointJ=7075',
  'Link=13   JointI=4662   JointJ=7054',
  'Link=14   JointI=1881   JointJ=5369',
  'Link=15   JointI=4662   JointJ=7067',
  'Link=16   JointI=7068   JointJ=4662',
  'Link=17   JointI=4640   JointJ=7066',
  'Link=18   JointI=7077   JointJ=4640',
  'Link=19   JointI=7073   JointJ=4640',
  'Link=20   JointI=4640   JointJ=7053',
  'Link=21   JointI=7078   JointJ=4640',
  'Link=22   JointI=4640   JointJ=7065',
  'Link=23   JointI=7072   JointJ=4640',
  'Link=24   JointI=4640   JointJ=7074',
  'Link=25   JointI=7056   JointJ=4714',
  'Link=26   JointI=4714   JointJ=7081',
  'Link=27   JointI=7055   JointJ=4714',
  'Link=28   JointI=4714   JointJ=7080',
  'Link=29   JointI=7057   JointJ=4714',
  'Link=30   JointI=4714   JointJ=7083',
  'Link=31   JointI=7058   JointJ=4714',
  'Link=32   JointI=4714   JointJ=7082',
  'Link=33   JointI=6259   JointJ=5402',
  'Link=34   JointI=5402   JointJ=6234',
  'Link=35   JointI=6258   JointJ=5402',
  'Link=36   JointI=5402   JointJ=6232',
  'Link=37   JointI=6257   JointJ=5402',
  'Link=38   JointI=5402   JointJ=6231',
  'Link=39   JointI=6233   JointJ=5402',
  'Link=40   JointI=5402   JointJ=6256',
  'Link=42   JointI=5398   JointJ=6239',
  'Link=43   JointI=6237   JointJ=5398',
  'Link=44   JointI=5398   JointJ=6262',
  'Link=45   JointI=6238   JointJ=5398',
  'Link=47   JointI=6261   JointJ=5398',
  'Link=50   JointI=5369   JointJ=6230',
  'Link=51   JointI=6251   JointJ=5369',
  'Link=52   JointI=5369   JointJ=6255',
  'Link=53   JointI=6245   JointJ=5369',
  'Link=54   JointI=5369   JointJ=6226',
  'Link=55   JointI=6244   JointJ=5369',
  'Link=56   JointI=5369   JointJ=6243',
  'Link=57   JointI=6229   JointJ=5183',
  'Link=58   JointI=5183   JointJ=6249',
  'Link=59   JointI=6253   JointJ=5183',
  'Link=60   JointI=5183   JointJ=6242',
  'Link=61   JointI=6248   JointJ=5183',
  'Link=62   JointI=5183   JointJ=6241',
  'Link=63   JointI=6254   JointJ=5183',
  'Link=64   JointI=5183   JointJ=6250',
]

const LINK_RIGID_GENERAL =
  'Link=rigid   LinkType=Linear   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0   StiffDFact=1'
const LINK_RIGID_LINEAR = [
  'Link=rigid   DOF=U1   Fixed=Yes',
  'Link=rigid   DOF=U2   Fixed=Yes',
  'Link=rigid   DOF=U3   Fixed=Yes',
  'Link=rigid   DOF=R1   Fixed=Yes',
  'Link=rigid   DOF=R2   Fixed=Yes',
  'Link=rigid   DOF=R3   Fixed=Yes',
]
const SAMPLE_LINK_GENERAL = [
  'Link=LIN1   LinkType=Linear   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0   StiffDFact=1',
  LINK_RIGID_GENERAL,
  'Link=TMD   LinkType=Linear   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1000   DefArea=1000000   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0   StiffDFact=1',
  'Link=VDWX   LinkType="Damper - Exponential"   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0   StiffLOpt="Effective from Zero"   StiffDOpt=Initial   StiffDFact=1',
  'Link=VDWY   LinkType="Damper - Exponential"   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0   StiffLOpt="Effective from Zero"   StiffDOpt=Initial   StiffDFact=1',
]
const SAMPLE_LINK_LINEAR = [
  'Link=LIN1   DOF=U1   Fixed=Yes',
  'Link=LIN1   DOF=U2   Fixed=Yes',
  'Link=LIN1   DOF=U3   Fixed=Yes',
  ...LINK_RIGID_LINEAR,
  'Link=TMD   DOF=U1   Fixed=No   TransKE=162.51   TransCE=1.829',
  'Link=TMD   DOF=U2   Fixed=Yes',
  'Link=TMD   DOF=U3   Fixed=Yes',
  'Link=TMD   DOF=R1   Fixed=Yes',
  'Link=TMD   DOF=R2   Fixed=Yes',
  'Link=TMD   DOF=R3   Fixed=Yes',
]
const SAMPLE_LINK_DAMPER = [
  'Link=VDWX   DOF=U2   Fixed=No   NonLinear=Yes   TransKE=0   TransCE=0   DJ=3000   TransK=300000   TransC=134005.09375   CExp=0.449999988079071',
  'Link=VDWY   DOF=U3   Fixed=No   NonLinear=Yes   TransKE=0   TransCE=0   DJ=3000   TransK=300000   TransC=134005.09375   CExp=0.449999988079071',
]

function linkLabelsOf(rows: readonly string[]): readonly string[] {
  return [...new Set(rows.flatMap((row) => [...row.matchAll(/Joint[IJ]=([0-9]+)/gu)].map((match) => match[1] ?? '')))]
}

function linkConnectivityJointRows(rows: readonly string[]): readonly string[] {
  return linkLabelsOf(rows).map(
    (label, index) =>
      `Joint=${label}   CoordSys=GLOBAL   CoordType=Cartesian   XorR=${(index + 1) * 1000}   Y=${(index + 1) * 500}   Z=1000   GlobalX=${(index + 1) * 1000}   GlobalY=${(index + 1) * 500}   GlobalZ=1000`,
  )
}

function linkLabelOf(row: string): string {
  return /Link=([^ ]+)/u.exec(row)?.[1] ?? ''
}

test('Link：shantou 片段的 60 条 rigid Link / v10 linkProperties / 关节引用与 Fixed 方向', () => {
  const jointRows = linkConnectivityJointRows(SAMPLE_LINK_CONNECTIVITY)
  const assignmentRows = SAMPLE_LINK_CONNECTIVITY.map((row) => {
    const link = linkLabelOf(row)
    return `Link=${link}   LinkType=Linear   LinkJoints=TwoJoint   LinkProp=rigid   LinkFDProp=None   PropMod=1`
  })
  const text = minimal([
    ['JOINT COORDINATES', jointRows],
    ['LINK PROPERTY DEFINITIONS 01 - GENERAL', SAMPLE_LINK_GENERAL],
    ['LINK PROPERTY DEFINITIONS 02 - LINEAR', SAMPLE_LINK_LINEAR],
    ['LINK PROPERTY DEFINITIONS 04 - DAMPER', SAMPLE_LINK_DAMPER],
    ['CONNECTIVITY - LINK', SAMPLE_LINK_CONNECTIVITY],
    ['LINK PROPERTY ASSIGNMENTS', assignmentRows],
  ])
  const { document, report } = plan(text)
  const links = document.members.filter((member) => member.kind === 'link')
  assert.equal(links.length, 60, '60 条 Link 全部导入')
  assert.equal(document.linkProperties?.length, 5, 'LIN1 / rigid / TMD / VDWX / VDWY 五条属性')
  const rigid = document.linkProperties?.find((property) => property.name === 'rigid')
  assert.equal(rigid?.type, 'linear')
  assert.equal(rigid?.id, 'linkprop-rigid')
  for (const dof of ['U1', 'U2', 'U3', 'R1', 'R2', 'R3'] as const) {
    assert.equal(rigid?.directions[dof]?.fixed, true, `${dof} 应为 Fixed=Yes`)
    assert.equal(rigid?.directions[dof]?.effectiveStiffness, 0, `${dof} 的 fixed 方向仍写 effectiveStiffness=0`)
  }
  assert.ok(links.every((link) => link.linkPropertyId === 'linkprop-rigid'), '60 条 Link 都引用 rigid')
  const link1 = links.find((link) => link.name === 'Link 1')
  assert.ok(link1 !== undefined)
  assert.equal(link1.kind, 'link')
  assert.deepEqual(link1.joints, [7085, 4821], 'Link 编号 → 构件 id 映射不影响 joint 引用')

  // Damper - Exponential 属性即使没有被任何 Link 引用，也要解析并映射为 v10 damper。
  const damper = document.linkProperties?.find((property) => property.name === 'VDWX')
  assert.equal(damper?.type, 'damper')
  assert.equal(damper?.directions.U2?.nonlinear, true)
  approx(damper?.directions.U2?.stiffness, 300_000_000, 'VDWX stiffness')
  // N, mm, C 单位下：C_SI = C_mm / (1e-3)^CExp = 134005.09375 * 1000^0.45 ≈ 3,000,000 N·(s/m)^0.45
  approx(
    damper?.directions.U2?.damping,
    134_005.09375 / 1e-3 ** 0.449999988079071,
    'VDWX damping (exponent-scaled to SI)',
  )
  approx(damper?.directions.U2?.dampingExponent, 0.449999988079071, 'VDWX CExp')
  assert.equal(damper?.directions.U2?.fixed, undefined)
  assert.equal(document.linkProperties?.find((property) => property.name === 'VDWY')?.type, 'damper')

  const validation = validateProjectDocumentV8(document)
  assert.equal(validation.ok, true, validation.issues.map((issue) => issue.code).join(','))
  assert.ok(report.notes.some((note) => note.includes('Link')))
})

test('Link：1-joint 同时识别 SingleJoint / OneJoint；未知 LinkJoints 不当 TwoJoint', () => {
  const linkText = minimal([
    [
      'JOINT COORDINATES',
      ['Joint=5   CoordSys=GLOBAL   CoordType=Cartesian   XorR=100000   Y=0   Z=0   GlobalX=100000   GlobalY=0   GlobalZ=0'],
    ],
    ['LINK PROPERTY DEFINITIONS 01 - GENERAL', [LINK_RIGID_GENERAL]],
    ['LINK PROPERTY DEFINITIONS 02 - LINEAR', LINK_RIGID_LINEAR],
    [
      'CONNECTIVITY - LINK',
      [
        'Link=100   JointI=5   Length=0',
        'Link=101   JointI=5   Length=0',
        'Link=102   JointI=5   Length=0',
        'Link=103   JointI=5   Length=0',
      ],
    ],
    [
      'LINK PROPERTY ASSIGNMENTS',
      [
        'Link=100   LinkType=Linear   LinkJoints=SingleJoint   LinkProp=rigid   LinkFDProp=None   PropMod=1',
        'Link=101   LinkType=Linear   LinkJoints=OneJoint   LinkProp=rigid   LinkFDProp=None   PropMod=1',
        'Link=102   LinkType=Linear   LinkJoints=MysteryJoints   LinkProp=rigid   LinkFDProp=None   PropMod=1',
        'Link=103   LinkType=Linear   LinkJoints=TwoJoint   LinkProp=rigid   LinkFDProp=None   PropMod=1',
      ],
    ],
  ])
  const { document, report } = plan(linkText)
  const links = document.members.filter((member) => member.kind === 'link')
  assert.deepEqual(
    links.map((link) => link.name),
    ['Link 100', 'Link 101', 'Link 103'],
    'SingleJoint / OneJoint 导入为 1-joint；未知值跳过；TwoJoint 少 JointJ 按 1-joint 并告警',
  )
  for (const link of links) {
    assert.deepEqual(link.joints, [5], '1-joint Link 只有一个 joint')
    assert.equal(link.linkGround, true)
    assert.equal(link.linkPropertyId, 'linkprop-rigid')
  }
  assert.deepEqual(links.find((link) => link.name === 'Link 100')?.joints, [5])
  assert.ok(links.every((link) => link.joints.length === 1))
  assert.equal(
    report.skipped.find((group) => group.code === 'link-joints-unknown')?.count,
    1,
    '未知 LinkJoints 显式跳过',
  )
  assert.ok(report.warnings.some((warning) => warning.code === 'link-joints-unknown'))
  assert.equal(report.skipped.find((group) => group.code === 'link-joints-inconsistent')?.count, 1)
  assert.ok(report.warnings.some((warning) => warning.code === 'link-joints-inconsistent'))
})

test('Link：未知 LinkType 显式跳过属性与引用它的 Link，不静默按 linear 导入', () => {
  const linkText = minimal([
    [
      'JOINT COORDINATES',
      [
        'Joint=6   CoordSys=GLOBAL   CoordType=Cartesian   XorR=200000   Y=0   Z=0   GlobalX=200000   GlobalY=0   GlobalZ=0',
        'Joint=7   CoordSys=GLOBAL   CoordType=Cartesian   XorR=201000   Y=0   Z=0   GlobalX=201000   GlobalY=0   GlobalZ=0',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 01 - GENERAL',
      [
        LINK_RIGID_GENERAL,
        'Link=Mystery   LinkType="Damper - Bilinear"   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0',
      ],
    ],
    ['LINK PROPERTY DEFINITIONS 02 - LINEAR', LINK_RIGID_LINEAR],
    [
      'CONNECTIVITY - LINK',
      [
        'Link=200   JointI=6   JointJ=7   Length=1000',
        'Link=201   JointI=6   JointJ=7   Length=1000',
      ],
    ],
    [
      'LINK PROPERTY ASSIGNMENTS',
      [
        'Link=200   LinkType=Linear   LinkJoints=TwoJoint   LinkProp=Mystery   LinkFDProp=None   PropMod=1',
        'Link=201   LinkType=Linear   LinkJoints=TwoJoint   LinkProp=rigid   LinkFDProp=None   PropMod=1',
      ],
    ],
  ])
  const { document, report } = plan(linkText)
  assert.equal(document.linkProperties?.some((property) => property.name === 'Mystery'), false)
  const links = document.members.filter((member) => member.kind === 'link')
  assert.deepEqual(links.map((link) => link.name), ['Link 201'])
  assert.equal(links[0]?.linkPropertyId, 'linkprop-rigid')
  const typeSkip = report.skipped.find((group) => group.code === 'link-property-type-unsupported')
  assert.equal(typeSkip?.count, 1)
  assert.ok(typeSkip?.examples.some((example) => /Mystery/.test(example)))
  assert.ok(
    report.warnings.some(
      (warning) =>
        warning.code === 'link-property-type-unsupported' && /Mystery/.test(warning.message) && /Damper - Bilinear/.test(warning.message),
    ),
  )
  assert.equal(report.skipped.find((group) => group.code === 'link-property-unknown')?.count, 1)
})

test('截面：I/Wide Flange 读真实 t2b/tfb；缺两列按等翼缘兼容；只缺一列 / 非法值显式跳过', () => {
  const text = minimal([
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        'SectionName=I-UNEQ   Material=Q355   Shape="I/Wide Flange"   t3=400   t2=200   tw=8   tf=12   t2b=260   tfb=16   Area=10000   TorsConst=1E+06   I33=1E+08   I22=1E+07',
        'SectionName=I-EQ   Material=Q355   Shape="I/Wide Flange"   t3=300   t2=150   tw=6   tf=10   Area=8000   TorsConst=8E+05   I33=5E+07   I22=6E+06',
        'SectionName=I-HALF   Material=Q355   Shape="I/Wide Flange"   t3=300   t2=150   tw=6   tf=10   t2b=200',
        'SectionName=I-BAD   Material=Q355   Shape="I/Wide Flange"   t3=300   t2=150   tw=6   tf=10   t2b=0   tfb=10',
      ],
    ],
  ])
  const { document, report } = plan(text)
  const uneq = document.frameSections.find((section) => section.name === 'I-UNEQ')
  const uneqPart = uneq?.parts[0]
  assert.equal(uneqPart?.shape, 'I')
  if (uneqPart?.shape !== 'I') throw new Error('I-UNEQ 应是 I part')
  approx(uneqPart.height, 0.4, 'I-UNEQ height')
  approx(uneqPart.flangeWidth, 0.2, 'I-UNEQ top width')
  approx(uneqPart.flangeThickness, 0.012, 'I-UNEQ top thickness')
  approx(uneqPart.webThickness, 0.008, 'I-UNEQ web')
  approx(uneqPart.bottomFlangeWidth, 0.26, 'I-UNEQ bottom width')
  approx(uneqPart.bottomFlangeThickness, 0.016, 'I-UNEQ bottom thickness')

  const equal = document.frameSections.find((section) => section.name === 'I-EQ')
  const equalPart = equal?.parts[0]
  assert.equal(equalPart?.shape, 'I')
  if (equalPart?.shape !== 'I') throw new Error('I-EQ 应是 I part')
  approx(equalPart.bottomFlangeWidth, equalPart.flangeWidth, '缺 t2b 时下翼缘 = 上翼缘')
  approx(equalPart.bottomFlangeThickness, equalPart.flangeThickness, '缺 tfb 时下翼缘 = 上翼缘')
  assert.ok(report.warnings.some((warning) => warning.code === 'frame-section-i-bottom-flange-default'))

  assert.equal(document.frameSections.some((section) => section.name === 'I-HALF'), false)
  assert.equal(document.frameSections.some((section) => section.name === 'I-BAD'), false)
  assert.equal(report.skipped.find((group) => group.code === 'frame-section-invalid-geometry'), undefined)
  assert.ok(
    report.warnings.some(
      (warning) => warning.code === 'frame-section-i-bottom-flange-incomplete' && /I-HALF/.test(warning.message),
    ),
  )
  assert.ok(
    report.warnings.some(
      (warning) => warning.code === 'frame-section-i-bottom-flange-incomplete' && /I-BAD/.test(warning.message),
    ),
  )
})

test('SD Section：单 I 形状保真为不等翼缘 I；多形状仍等效 General 并显式 warning', () => {
  const text = minimal([
    [
      'FRAME SECTION PROPERTIES 01 - GENERAL',
      [
        'SectionName=SD-I   Material=Q355   Shape="SD Section"',
        'SectionName=SD-MULTI   Material=Q355   Shape="SD Section"',
      ],
    ],
    [
      'SECTION DESIGNER PROPERTIES 01 - GENERAL',
      [
        'SectionName=SD-I   DesignType="General Steel"   BaseMat=Q355   nTotalShp=1   nIWideFlng=1',
        'SectionName=SD-MULTI   DesignType="General Steel"   BaseMat=Q355   nTotalShp=2   nIWideFlng=2',
      ],
    ],
    [
      'SECTION DESIGNER PROPERTIES 13 - SHAPE I/WIDE FLANGE',
      [
        'SectionName=SD-I   ShapeName=Flange1   ShapeMat=Q355   Height=600   TopWidth=200   BotWidth=300   TopThick=20   BotThick=30   WebThick=10   Rotation=0   XCenter=0   YCenter=0',
        'SectionName=SD-MULTI   ShapeName=Flange1   ShapeMat=Q355   Height=600   TopWidth=200   BotWidth=200   TopThick=20   BotThick=20   WebThick=10   Rotation=0   XCenter=0   YCenter=0',
        'SectionName=SD-MULTI   ShapeName=Flange2   ShapeMat=Q355   Height=200   TopWidth=100   BotWidth=100   TopThick=10   BotThick=10   WebThick=6   Rotation=0   XCenter=0   YCenter=200',
      ],
    ],
  ])
  const { document, report } = plan(text)
  const simple = document.frameSections.find((section) => section.name === 'SD-I')
  const simplePart = simple?.parts[0]
  assert.equal(simplePart?.shape, 'I')
  if (simplePart?.shape !== 'I') throw new Error('SD-I 应是真实 I part')
  approx(simplePart.height, 0.6, 'SD-I height')
  approx(simplePart.flangeWidth, 0.2, 'SD-I top width')
  approx(simplePart.bottomFlangeWidth, 0.3, 'SD-I bottom width')
  approx(simplePart.flangeThickness, 0.02, 'SD-I top thickness')
  approx(simplePart.bottomFlangeThickness, 0.03, 'SD-I bottom thickness')
  approx(simplePart.webThickness, 0.01, 'SD-I web')

  const multi = document.frameSections.find((section) => section.name === 'SD-MULTI')
  assert.equal(multi?.parts[0]?.shape, 'general', '多形状 SD 仍走等效 General')
  const notPreserved = report.warnings.find((warning) => warning.code === 'frame-section-sd-i-not-preserved')
  assert.ok(notPreserved !== undefined && /SD-MULTI/.test(notPreserved.message))
  assert.ok(report.warnings.some((warning) => warning.code === 'frame-section-sd-i-preserved' && /SD-I/.test(warning.message)))
  assert.ok(report.warnings.some((warning) => warning.code === 'frame-section-sd-equivalent-general'))
})

test('Link：非线性分表（MultiLinear / Gap / Hook / Wen / Friction / Kinematic）解析为 v10 方向属性', () => {
  const generalRow = (name: string, type: string): string =>
    `Link=${name}   LinkType="${type}"   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0`
  const text = minimal([
    [
      'LINK PROPERTY DEFINITIONS 01 - GENERAL',
      [
        generalRow('MLE', 'MultiLinear Elastic'),
        generalRow('MLP', 'MultiLinear Plastic'),
        generalRow('GAP', 'Gap'),
        generalRow('HOOK', 'Hook'),
        generalRow('WEN', 'Plastic (Wen)'),
        generalRow('FRIC', 'Friction Isolator'),
        generalRow('KIN', 'Plastic (Kinematic)'),
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 03 - MULTILINEAR',
      [
        'Link=MLE   DOF=U1   Fixed=No   NonLinear=Yes   TransKE=1000   TransCE=1   Point=1   Force=0   Displ=0',
        'Link=MLE   DOF=U1   Point=2   Force=1000   Displ=0.1',
        'Link=MLE   DOF=U1   Point=3   Force=2000   Displ=0.2',
        'Link=MLP   DOF=U1   Fixed=No   NonLinear=Yes   HysType=Takeda   TransKE=1000   TransCE=1   Point=1   Force=0   Displ=0',
        'Link=MLP   DOF=U1   HysType=Takeda   Point=2   Force=1000   Displ=0.1',
        'Link=MLP   DOF=U1   Point=3   Force=2000   Displ=0.2',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 05 - GAP',
      ['Link=GAP   DOF=U1   Fixed=No   NonLinear=Yes   TransKE=0   TransCE=0   TransK=1000   TransOpen=0.01'],
    ],
    [
      'LINK PROPERTY DEFINITIONS 06 - HOOK',
      ['Link=HOOK   DOF=U1   Fixed=No   NonLinear=Yes   TransKE=0   TransCE=0   TransK=1000   TransOpen=0.02'],
    ],
    [
      'LINK PROPERTY DEFINITIONS 09 - PLASTIC (WEN)',
      ['Link=WEN   DOF=U1   Fixed=No   NonLinear=Yes   TransKE=0   TransCE=0   TransK=1000   TransYield=500   Ratio=0.02   YieldExp=2'],
    ],
    [
      'LINK PROPERTY DEFINITIONS 08 - SLIDING ISOLATOR',
      ['Link=FRIC   DOF=U2   Fixed=No   NonLinear=Yes   TransKE=0   TransK=1000   Radius=2   Slow=0.05   Fast=0.1   Rate=10'],
    ],
    [
      'LINK PROPERTY DEFINITIONS 10 - PLASTIC (KINEMATIC)',
      ['Link=KIN   DOF=U1   Fixed=No   NonLinear=Yes   TransKE=0   TransK=1000   TransYield=500   Ratio=0.02'],
    ],
  ])
  const { document } = plan(text)
  const byName = new Map((document.linkProperties ?? []).map((property) => [property.name, property] as const))
  assert.equal(byName.get('MLE')?.type, 'multi-linear-elastic')
  const mleCurve = byName.get('MLE')?.directions.U1?.curve
  assert.equal(mleCurve?.length, 3)
  approx(mleCurve?.[1]?.displacement, 0.0001, 'MLE 曲线位移 (mm→m)')
  approx(mleCurve?.[1]?.force, 1000, 'MLE 曲线力')
  assert.equal(byName.get('MLE')?.directions.U1?.nonlinear, true)
  assert.equal(byName.get('MLP')?.type, 'multi-linear-plastic')
  assert.equal(byName.get('MLP')?.directions.U1?.hysteresis, 'takeda')
  assert.equal(byName.get('MLP')?.directions.U1?.curve?.length, 3)

  assert.equal(byName.get('GAP')?.type, 'gap')
  approx(byName.get('GAP')?.directions.U1?.stiffness, 1_000_000, 'GAP stiffness')
  approx(byName.get('GAP')?.directions.U1?.opening, 0.00001, 'GAP opening')
  assert.equal(byName.get('HOOK')?.type, 'hook')
  approx(byName.get('HOOK')?.directions.U1?.opening, 0.00002, 'HOOK opening')

  assert.equal(byName.get('WEN')?.type, 'plastic-wen')
  approx(byName.get('WEN')?.directions.U1?.yieldStrength, 500, 'WEN yieldStrength')
  approx(byName.get('WEN')?.directions.U1?.postYieldStiffnessRatio, 0.02, 'WEN Ratio')
  approx(byName.get('WEN')?.directions.U1?.yieldExponent, 2, 'WEN YieldExp')

  assert.equal(byName.get('FRIC')?.type, 'friction-isolator')
  approx(byName.get('FRIC')?.directions.U2?.radius, 0.002, 'FRIC radius (mm→m)')
  approx(byName.get('FRIC')?.directions.U2?.frictionCoefficientSlow, 0.05, 'FRIC Slow')
  approx(byName.get('FRIC')?.directions.U2?.frictionCoefficientFast, 0.1, 'FRIC Fast')
  approx(byName.get('FRIC')?.directions.U2?.rateParameter, 10_000, 'FRIC Rate (s/mm → s/m)')

  assert.equal(byName.get('KIN')?.type, 'multi-linear-plastic')
  assert.equal(byName.get('KIN')?.directions.U1?.hysteresis, 'kinematic')
  assert.ok((byName.get('KIN')?.directions.U1?.curve?.length ?? 0) >= 2, 'Plastic (Kinematic) 合成双线性曲线')

  const validation = validateProjectDocumentV8(document)
  assert.equal(validation.ok, true, validation.issues.map((issue) => issue.code).join(','))
})

test('Link：频率相关属性（01 GENERAL / 02 DETAILS）映射到 frequencyDependent 6×6 矩阵', () => {
  const jointRows = [
    'Joint=5   CoordSys=GLOBAL   CoordType=Cartesian   XorR=100000   Y=0   Z=0   GlobalX=100000   GlobalY=0   GlobalZ=0',
    'Joint=6   CoordSys=GLOBAL   CoordType=Cartesian   XorR=101000   Y=0   Z=0   GlobalX=101000   GlobalY=0   GlobalZ=0',
  ]
  const text = minimal([
    ['JOINT COORDINATES', jointRows],
    [
      'LINK PROPERTY DEFINITIONS 01 - GENERAL',
      [
        'Link=FDLinear   LinkType=Linear   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 02 - LINEAR',
      ['Link=FDLinear   DOF=U1   Fixed=No   TransKE=100   TransCE=1'],
    ],
    ['LINK FREQUENCY DEPENDENT PROPERTIES 01 - GENERAL', ['Link=FD1']],
    [
      'LINK FREQUENCY DEPENDENT PROPERTIES 02 - DETAILS',
      [
        'Link=FD1   DOF=U1   Frequency=10   TransK=1000   TransC=10',
        'Link=FD1   DOF=U2   Frequency=10   TransK=200   TransC=20',
        'Link=FD1   DOF=U1U2   Frequency=10   TransK=50   TransC=5',
        'Link=FD1   DOF=U1   Frequency=1   TransK=100   TransC=1',
        'Link=FD1   DOF=R1   Frequency=1   RotK=200   RotC=20',
      ],
    ],
    ['CONNECTIVITY - LINK', ['Link=300   JointI=5   JointJ=6   Length=1000']],
    [
      'LINK PROPERTY ASSIGNMENTS',
      ['Link=300   LinkType=Linear   LinkJoints=TwoJoint   LinkProp=FDLinear   LinkFDProp=FD1   PropMod=1'],
    ],
  ])
  const { document } = plan(text)
  const property = document.linkProperties?.find((candidate) => candidate.name === 'FDLinear')
  const fd = property?.frequencyDependent
  assert.ok(fd !== undefined, '频变属性应挂到 LinkPropertyDef.frequencyDependent')
  assert.deepEqual(fd?.frequencies, [1, 10])
  assert.equal(fd?.stiffness.length, 2)
  approx(fd?.stiffness[0]?.[0], 100_000, 'freq=1 U1 stiffness (N/mm→N/m)')
  approx(fd?.damping[0]?.[0], 1_000, 'freq=1 U1 damping')
  approx(fd?.stiffness[0]?.[3 * 6 + 3], 0.2, 'freq=1 R1 RotK (N·mm→N·m)')
  approx(fd?.damping[0]?.[3 * 6 + 3], 0.02, 'freq=1 R1 RotC')
  approx(fd?.stiffness[1]?.[0], 1_000_000, 'freq=10 U1 stiffness')
  approx(fd?.stiffness[1]?.[7], 200_000, 'freq=10 U2 stiffness（对角项 index 7）')
  approx(fd?.stiffness[1]?.[0 * 6 + 1], 50_000, 'freq=10 U1U2 coupled stiffness')
  approx(fd?.stiffness[1]?.[1 * 6 + 0], 50_000, 'freq=10 对称项')
  approx(fd?.damping[1]?.[0 * 6 + 1], 5_000, 'freq=10 U1U2 coupled damping')
  const link = document.members.find((member) => member.kind === 'link')
  assert.equal(link?.linkPropertyId, 'linkprop-FDLinear')
  const validation = validateProjectDocumentV8(document)
  assert.equal(validation.ok, true, validation.issues.map((issue) => issue.code).join(','))
})

test('Link：02 - LINEAR 耦合对（U1U2 / U1R1）映射为 coupled-linear 6×6 矩阵', () => {
  const text = minimal([
    [
      'JOINT COORDINATES',
      [
        'Joint=8   CoordSys=GLOBAL   CoordType=Cartesian   XorR=300000   Y=0   Z=0   GlobalX=300000   GlobalY=0   GlobalZ=0',
        'Joint=9   CoordSys=GLOBAL   CoordType=Cartesian   XorR=301000   Y=0   Z=0   GlobalX=301000   GlobalY=0   GlobalZ=0',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 01 - GENERAL',
      [
        'Link=COUPLED   LinkType=Linear   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 02 - LINEAR',
      [
        'Link=COUPLED   DOF=U1   Fixed=No   TransKE=1000   TransCE=10',
        'Link=COUPLED   DOF=U2   Fixed=No   TransKE=2000   TransCE=20',
        'Link=COUPLED   DOF=U1U2   Fixed=No   TransKE=50   TransCE=5',
        'Link=COUPLED   DOF=U1R1   Fixed=No   TransRotKE=300   TransRotCE=30',
        'Link=COUPLED   DOF=R1   Fixed=Yes',
      ],
    ],
    ['CONNECTIVITY - LINK', ['Link=400   JointI=8   JointJ=9   Length=1000']],
    [
      'LINK PROPERTY ASSIGNMENTS',
      ['Link=400   LinkType=Linear   LinkJoints=TwoJoint   LinkProp=COUPLED   LinkFDProp=None   PropMod=1'],
    ],
  ])
  const { document } = plan(text)
  const property = document.linkProperties?.find((candidate) => candidate.name === 'COUPLED')
  assert.equal(property?.type, 'coupled-linear')
  assert.equal(property?.coupledStiffness?.length, 36)
  assert.equal(property?.coupledDamping?.length, 36)
  approx(property?.coupledStiffness?.[0], 1_000_000, 'U1 对角刚度')
  approx(property?.coupledStiffness?.[7], 2_000_000, 'U2 对角刚度')
  approx(property?.coupledStiffness?.[1], 50_000, 'U1U2 耦合刚度')
  approx(property?.coupledStiffness?.[6], 50_000, 'U1U2 对称项')
  approx(property?.coupledStiffness?.[3], 300, 'U1R1 耦合刚度')
  approx(property?.coupledStiffness?.[18], 300, 'U1R1 对称项')
  approx(property?.coupledDamping?.[0], 10_000, 'U1 对角阻尼')
  approx(property?.coupledDamping?.[1], 5_000, 'U1U2 耦合阻尼')
  approx(property?.coupledDamping?.[3], 30, 'U1R1 耦合阻尼')
  assert.equal(property?.directions.U1?.effectiveStiffness, 1_000_000)
  assert.equal(property?.directions.R1?.fixed, true)
  assert.equal(document.members.find((member) => member.kind === 'link')?.linkPropertyId, 'linkprop-COUPLED')
  const validation = validateProjectDocumentV8(document)
  assert.equal(validation.ok, true, validation.issues.map((issue) => issue.code).join(','))
})

test('Link：零长两点 Link 的重合节点不被 1 µm 吸附合并，且摩擦摆 Rate 按 s/L 换算到 s/m', () => {
  const text = minimal([
    [
      'JOINT COORDINATES',
      [
        'Joint=50   CoordSys=GLOBAL   CoordType=Cartesian   XorR=0   Y=0   Z=0   GlobalX=0   GlobalY=0   GlobalZ=0',
        'Joint=51   CoordSys=GLOBAL   CoordType=Cartesian   XorR=0   Y=0   Z=0   GlobalX=0   GlobalY=0   GlobalZ=0',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 01 - GENERAL',
      [
        'Link=FPS1   LinkType="Friction Isolator"   Mass=0   Weight=0   RotInert1=0   RotInert2=0   RotInert3=0   DefLength=1   DefArea=1   PDM2I=0   PDM2J=0   PDM3I=0   PDM3J=0',
      ],
    ],
    [
      'LINK PROPERTY DEFINITIONS 08 - SLIDING ISOLATOR',
      [
        'Link=FPS1   DOF=U1   Fixed=No   NonLinear=No   TransKE=100000',
        'Link=FPS1   DOF=U2   Fixed=No   NonLinear=Yes   TransKE=1000   TransK=10000   Radius=2000   Slow=0.05   Fast=0.1   Rate=0.04',
        'Link=FPS1   DOF=U3   Fixed=No   NonLinear=Yes   TransKE=1000   TransK=10000   Radius=2000   Slow=0.05   Fast=0.1   Rate=0.04',
      ],
    ],
    ['CONNECTIVITY - LINK', ['Link=500   JointI=50   JointJ=51   Length=0']],
    [
      'LINK PROPERTY ASSIGNMENTS',
      ['Link=500   LinkType="Friction Isolator"   LinkJoints=TwoJoint   LinkProp=FPS1   LinkFDProp=None   PropMod=1'],
    ],
  ])
  const { document } = plan(text)
  const link = document.members.find((m) => m.kind === 'link' && m.name === 'Link 500')
  assert.ok(link !== undefined)
  assert.equal(link.joints.length, 2)
  assert.notEqual(link.joints[0], link.joints[1], '零长两点 Link 端点不能合并成自环')
  assert.deepEqual(link.joints, [50, 51])
  const fps = document.linkProperties?.find((p) => p.name === 'FPS1')
  assert.ok(fps !== undefined)
  // N, mm, C 单位下 Rate = 0.04 s/mm = 40 s/m
  approx(fps.directions.U2?.rateParameter, 40, 'FPS Rate 换算到 s/m')
  const validation = validateProjectDocumentV8(document)
  assert.equal(validation.ok, true, validation.issues.map((i) => i.code).join(','))
})
