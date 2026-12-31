/**
 * **仅测试用**：v8 夹具构造器 + 旧式（v6 坐标形状）夹具 → v8 文档的迁移垫片。
 *
 * ADR-0059 之后文档只接 v8。规范插件的 e2e / 集成测试里仍保留了大量
 * "坐标 + 数字 id" 的可读夹具；本文件把那些夹具**一次性**落成 v8：
 *
 * - 材料：`{ E(Pa), density(kg/m³), alphaT }` → `{ elastic: { E(kPa), density(kNm³), alpha } }`；
 * - 框架截面：`{ shape, params }` → 单 part（矩形 / 圆 / 圆管 / 方管 / H）；
 * - 面截面：`thickness` → 单 rect part；
 * - 构件：`sectionId: 2` → `'sec-2'`，删除 `materialId`。
 *
 * 这是**测试夹具垫片**，不是产品迁移层：产品代码（打开、派生、编辑）不接受旧格式
 * （ADR-0059 明确不写 v7→v8 迁移）。新用例请直接用下面的 v8 构造器。
 */

import { documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  FrameSection,
  ProjectDocument,
  ProjectDocumentV8,
  SectionPart,
  StructMaterial,
  StructMaterialKind,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

/** 旧式材料（测试夹具口径：Pa / kg/m³）。 */
interface LegacyMaterial {
  readonly id: number | string
  readonly name: string
  readonly kind?: StructMaterialKind
  readonly grade?: string
  readonly E: number
  readonly nu?: number
  readonly density?: number
  readonly alphaT?: number
  readonly fy?: number
}

/** 旧式框架截面（`shape + params`，测试夹具口径）。 */
interface LegacyFrameSection {
  readonly id: number | string
  readonly name: string
  readonly shape: string
  readonly params: Readonly<Record<string, number>>
  readonly principalAngle?: number
}

/** 旧式面截面。 */
interface LegacySurfaceSection {
  readonly id: number | string
  readonly name: string
  readonly params: Readonly<Record<string, number>>
}

type LegacyMember = Readonly<Record<string, unknown>> & {
  readonly id: number
  readonly sectionId?: number | string
  readonly materialId?: number | string
  readonly points?: readonly (readonly [number, number, number])[]
  readonly corners?: readonly (readonly [number, number, number])[]
  readonly vertices?: readonly (readonly [number, number, number])[]
}

/** 可传给 {@link v8Fixture} 的旧式夹具形状。 */
export interface LegacyFixtureDocument {
  readonly name: string
  readonly guid?: unknown
  readonly nextId?: number
  /** 旧式构件（`sectionId` / `materialId` 数字，`points` 等坐标字段）。 */
  readonly members: readonly unknown[]
  readonly frameSections?: readonly unknown[]
  readonly surfaceSections?: readonly unknown[]
  readonly materials?: readonly unknown[]
}

/** Pa → kPa（v8 材料 E 的单位）。 */
export function paToKPa(pascal: number): number {
  return pascal / 1000
}

/** kg/m³ → kN/m³（v8 材料 density 的单位）。 */
export function kgPerM3ToKnPerM3(kilogramPerCubicMetre: number): number {
  return (kilogramPerCubicMetre * 9.80665) / 1000
}

/** 一条 v8 材料（输入 Pa / kg/m³）。 */
export function materialOf(options: {
  readonly id: string
  readonly name: string
  readonly kind?: StructMaterialKind
  readonly grade?: string
  readonly E: number
  readonly nu?: number
  readonly density?: number
  readonly fy?: number
  readonly alphaT?: number
}): StructMaterial {
  return {
    id: options.id,
    name: options.name,
    kind: options.kind ?? 'steel',
    ...(options.grade === undefined ? {} : { grade: options.grade }),
    elastic: {
      E: paToKPa(options.E),
      nu: options.nu ?? 0.3,
      density: kgPerM3ToKnPerM3(options.density ?? 7850),
      ...(options.alphaT === undefined ? {} : { alpha: options.alphaT }),
    },
    ...(options.fy === undefined ? {} : { design: { fy: paToKPa(options.fy) } }),
  }
}

/** 矩形框架截面（uniform 单 part）。 */
export function rectFrameSection(
  id: string,
  name: string,
  materialId: string,
  width: number,
  height: number,
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'steel', materialId, shape: 'rect', width, height }],
  }
}

/** H 型钢框架截面（uniform 单 part，尺寸单位米）。 */
export function iFrameSection(
  id: string,
  name: string,
  materialId: string,
  dimensions: {
    readonly height: number
    readonly flangeWidth: number
    readonly webThickness: number
    readonly flangeThickness: number
    readonly bottomFlangeWidth?: number
    readonly bottomFlangeThickness?: number
  },
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        materialId,
        shape: 'I',
        height: dimensions.height,
        flangeWidth: dimensions.flangeWidth,
        webThickness: dimensions.webThickness,
        flangeThickness: dimensions.flangeThickness,
        bottomFlangeWidth: dimensions.bottomFlangeWidth ?? dimensions.flangeWidth,
        bottomFlangeThickness: dimensions.bottomFlangeThickness ?? dimensions.flangeThickness,
      },
    ],
  }
}

/** 矩形面截面（单 rect part）。 */
export function rectSurfaceSection(
  id: string,
  name: string,
  materialId: string,
  thickness: number,
): SurfaceSection {
  return {
    id,
    name,
    family: 'surface',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId, shape: 'rect', width: thickness, height: thickness }],
    thickness,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 数字 / 字符串 id 统一成 v8 的字符串 id。 */
function stringId(kind: 'sec' | 'mat' | 'other', id: number | string | undefined): string {
  if (id === undefined) return `${kind}-0`
  return typeof id === 'number' ? `${kind}-${id}` : id
}

function roleForMaterialKind(kind: StructMaterialKind | undefined): 'concrete' | 'steel' | 'rebar' | 'other' {
  switch (kind) {
    case 'concrete':
      return 'concrete'
    case 'steel':
    case 'aluminum':
      return 'steel'
    case 'rebar':
      return 'rebar'
    default:
      return 'other'
  }
}

function legacyFrameSectionToV8(
  section: LegacyFrameSection,
  materialId: string,
  role: 'concrete' | 'steel' | 'rebar' | 'other' = 'steel',
): FrameSection {
  const params = section.params
  // 故意不在这里校验数值：畸形截面（NaN / 非正）是判据必须优雅拒绝的输入，
  // 夹具垫片若提前抛错就测不到那条路径。
  const value = (key: string): number => {
    const raw = params[key]
    return typeof raw === 'number' ? raw : Number.NaN
  }
  let part: SectionPart
  switch (section.shape) {
    case 'rect':
      part = {
        id: 'part-1',
        role,
        materialId,
        shape: 'rect',
        width: value('b'),
        height: value('h'),
      }
      break
    case 'circle':
      part = { id: 'part-1', role, materialId, shape: 'circle', diameter: value('d') }
      break
    case 'ring':
      part = {
        id: 'part-1',
        role,
        materialId,
        shape: 'circle-tube',
        outer: value('d'),
        thickness: value('t'),
      }
      break
    case 'box':
      part = {
        id: 'part-1',
        role,
        materialId,
        shape: 'box',
        width: value('b'),
        height: value('h'),
        wallThickness: value('t'),
      }
      break
    case 'h':
      part = {
        id: 'part-1',
        role,
        materialId,
        shape: 'I',
        height: value('h'),
        flangeWidth: value('b'),
        webThickness: value('tw'),
        flangeThickness: value('tf'),
        bottomFlangeWidth: value('bb') || value('b'),
        bottomFlangeThickness: value('tb') || value('tf'),
      }
      break
    default:
      throw new Error(
        `测试夹具垫片不支持旧式截面形状 ${JSON.stringify(section.shape)}：` +
          'v8 的 SectionPart 没有 tee / zed / channel / angle / polygon / composite。',
      )
  }
  return {
    id: stringId('sec', section.id),
    name: section.name,
    family: 'frame',
    kind: 'uniform',
    parts: [part],
  }
}

function legacySurfaceSectionToV8(section: LegacySurfaceSection, materialId: string): SurfaceSection {
  const thickness = section.params['thickness']
  if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
    throw new Error(`测试夹具面截面 ${section.name} 缺少正的 thickness（米）`)
  }
  return rectSurfaceSection(stringId('sec', section.id), section.name, materialId, thickness)
}

function legacyMaterialToV8(material: LegacyMaterial): StructMaterial {
  return {
    id: stringId('mat', material.id),
    name: material.name,
    kind: material.kind ?? 'steel',
    // 旧夹具的规范牌号写在 name 里（"Q355"）；v8 把它搬到独立的 grade 字段。
    // 这是测试夹具的一次性翻译，产品代码不从 name 猜牌号。
    grade: material.grade ?? material.name,
    elastic: {
      E: paToKPa(material.E),
      nu: material.nu ?? 0.3,
      density: kgPerM3ToKnPerM3(material.density ?? 7850),
      ...(material.alphaT === undefined ? {} : { alpha: material.alphaT }),
    },
    ...(material.fy === undefined ? {} : { design: { fy: paToKPa(material.fy) } }),
  }
}

/** 旧式夹具的默认材料 id（截面 part 引用它）。 */
function defaultMaterialId(source: LegacyFixtureDocument): string {
  const first = source.materials?.[0]
  if (first === undefined) return 'mat-0'
  if (isRecord(first) && typeof first['id'] === 'number') return `mat-${first['id']}`
  if (isRecord(first) && typeof first['id'] === 'string') return first['id']
  return 'mat-0'
}

/** `v8Fixture` 接受的输入：旧式夹具，或已经写成 v6 `ProjectDocument` 的夹具。 */
export type LegacyFixtureSource = LegacyFixtureDocument | ProjectDocument

/**
 * 旧式（坐标 + 数字 id）夹具 → 标准 v8 文档。
 *
 * 只给测试用：把材料 / 截面 / 构件字段翻译成 v8，再交给
 * `documentV8FromCoordinates` 落成 joints。产品打开路径没有这一层。
 */
export function v8Fixture(source: LegacyFixtureSource): ProjectDocumentV8 {
  const defaultMaterial = defaultMaterialId(source)
  // 旧夹具的"截面 → 材料"是构件上的 materialId；v8 把它下沉到截面 part。
  // 同一截面被多根构件引用时取第一根构件的材料（测试夹具口径，够用）。
  const materialBySection = new Map<string, string>()
  for (const member of source.members as readonly LegacyMember[]) {
    if (member.sectionId === undefined || member.materialId === undefined) continue
    const key = stringId('sec', member.sectionId)
    if (!materialBySection.has(key)) {
      materialBySection.set(key, stringId('mat', member.materialId))
    }
  }
  const materialIdOf = (sectionId: number | string): string =>
    materialBySection.get(stringId('sec', sectionId)) ?? defaultMaterial
  const materials = (source.materials ?? []).map((material) => {
    if (isRecord(material) && 'elastic' in material) return material as unknown as StructMaterial
    return legacyMaterialToV8(material as LegacyMaterial)
  })
  const kindByMaterial = new Map<string, StructMaterialKind>()
  for (const material of materials) kindByMaterial.set(material.id, material.kind)
  const frameSections = (source.frameSections ?? []).map((section) => {
    if (isRecord(section) && 'parts' in section) return section as unknown as FrameSection
    const legacy = section as LegacyFrameSection
    const materialId = materialIdOf(legacy.id)
    return legacyFrameSectionToV8(legacy, materialId, roleForMaterialKind(kindByMaterial.get(materialId)))
  })
  const surfaceSections = (source.surfaceSections ?? []).map((section) => {
    if (isRecord(section) && 'parts' in section) return section as unknown as SurfaceSection
    return legacySurfaceSectionToV8(
      section as LegacySurfaceSection,
      materialIdOf((section as LegacySurfaceSection).id),
    )
  })
  const members: CoordinateMemberV8[] = (source.members as readonly LegacyMember[]).map((member) => {
    const { materialId: _materialId, sectionId, ...rest } = member
    const record = rest as Record<string, unknown>
    const taper = record['taper']
    const convertedTaper =
      isRecord(taper) && Array.isArray(taper['stations'])
        ? {
            ...taper,
            stations: taper['stations'].map((station) =>
              isRecord(station) && typeof station['sectionId'] === 'number'
                ? { ...station, sectionId: `sec-${station['sectionId']}` }
                : station,
            ),
          }
        : taper
    return {
      ...(rest as unknown as CoordinateMemberV8),
      ...(convertedTaper === undefined ? {} : { taper: convertedTaper }),
      ...(sectionId === undefined ? {} : { sectionId: stringId('sec', sectionId) }),
    } as CoordinateMemberV8
  })
  const coordinateSource = {
    ...(source as unknown as Record<string, unknown>),
    formatVersion: 6,
    members,
    frameSections,
    surfaceSections,
    solidSections: [],
    cableSections: [],
    materials,
  } as unknown as DocumentV8CoordinateSource
  return documentV8FromCoordinates(coordinateSource).document
}
