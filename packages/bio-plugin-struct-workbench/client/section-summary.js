/**
 * **v8 截面 / 材料的显示摘要**（属性面板、模型树、荷载编辑器共用）。
 *
 * ## 它是什么、不是什么
 *
 * 这是**显示层**：把 v8 的 `parts` / `materials` 折成一行行可读文本与几个
 * 派生量，供界面显示。文档与求解的**权威**仍是服务端：
 * `bio-struct-model` 的 `section-props.ts` 从同一批 part 重算派生量，`/api/state`
 * 的 `sectionSummaries` 也来自那里。客户端不缓存、不回写任何东西。
 *
 * 为什么客户端还要算一遍：工作台的数据源（`/api/struct/state`）只给文档正文，
 * 属性面板是同步渲染；要显示"A / I / EA"，要么在浏览器里按同一份形状注册表
 * 算，要么把 `/api/state` 的摘要接进来。这里选前者——形状公式来自**同一份**
 * `section-shapes` 注册表（见 `section-shape-registry.js`），不另写解析式。
 * 注册表未就绪时**省略 `derived`**（界面显示 `—`），不按矩形等效猜数。
 *
 * ## 单位
 *
 * 文档 v8：长度 m、E kPa、density kN/m³。摘要按工程习惯给：
 * - `part.label` 用 **mm**（`400×600`）；
 * - `derived.EA / EI / GJ` 换算成 **N / N·m²**（E kPa × 1000）；
 * - `derived.massPerLength` 保留文档口径 **kN/m**；
 * - 材料摘要 `E` 用 **MPa**（存储 kPa ÷ 1000）。
 *
 * ## 与 `examples/bio-demo-web/src/struct-v8.ts` 的关系
 *
 * 示例服务端的同名摘要是 `/api/state` 的传输契约；这里刻意保持字段同形
 * （`SectionSummary` / `SectionPartSummary` / `MaterialSummary`），但**不 import**
 * 示例代码——浏览器插件不能依赖 examples。两边的几何公式都来自同一个形状
 * 注册表，数值对拍由客户端测试钉住。
 */

import { t } from './i18n.js'
import { findSectionShapeSpec } from './section-shape-registry.js'
import { formatNumber, millimetreText } from './units.js'

/** 单个 part 的自身几何与形心（米、m²、m⁴）。 */
export function partShapeParams(part) {
  if (part === null || typeof part !== 'object') return undefined
  const offset = Array.isArray(part.offset) ? part.offset : [0, 0]
  switch (part.shape) {
    case 'rect':
      return { shape: 'rect', params: { b: part.width, h: part.height }, offset }
    case 'circle':
      return { shape: 'circle', params: { d: part.diameter }, offset }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness }, offset }
    case 'rect-tube':
      return {
        shape: 'box',
        params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness },
        offset,
      }
    case 'I':
      return {
        shape: 'h',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
          // v10 不等翼缘：真实下翼缘宽 / 厚（缺省仍由 h 形状公式取 = 上翼缘）。
          ...(typeof part.bottomFlangeWidth === 'number' && Number.isFinite(part.bottomFlangeWidth)
            ? { bb: part.bottomFlangeWidth }
            : {}),
          ...(typeof part.bottomFlangeThickness === 'number' &&
          Number.isFinite(part.bottomFlangeThickness)
            ? { tb: part.bottomFlangeThickness }
            : {}),
        },
        offset,
      }
    case 'box':
      return {
        shape: 'box',
        params: { b: part.width, h: part.height, t: part.wallThickness },
        offset,
      }
    case 'tee':
      return {
        shape: 'tee',
        params: {
          h: part.height,
          bf: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
        offset,
      }
    case 'channel':
      return {
        shape: 'channel',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
        offset,
      }
    case 'angle':
      return { shape: 'angle', params: { a: part.legA, b: part.legB, t: part.thickness }, offset }
    case 'zed':
      return {
        shape: 'zed',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
        offset,
      }
    default:
      return undefined
  }
}

/** `rebar-layer` 的钢筋层几何（与 `section-props.ts` 同式；坐标 `[w, v]`）。 */
function rebarLayerGeometry(part) {
  const barArea = (Math.PI * part.barDiameter ** 2) / 4
  const A = barArea * part.barCount
  if (!(A > 0)) return { A: 0, Iv: 0, Iw: 0, J: 0, Asv: 0, Asw: 0, centroid: [0, 0] }
  let sw = 0
  let sv = 0
  for (const position of part.positions) {
    sw += position[0]
    sv += position[1]
  }
  const wBar = sw / part.barCount
  const vBar = sv / part.barCount
  const ownI = (Math.PI * part.barDiameter ** 4) / 64
  const ownJ = (Math.PI * part.barDiameter ** 4) / 32
  let Iv = 0
  let Iw = 0
  let J = 0
  for (const position of part.positions) {
    const dw = position[0] - wBar
    const dv = position[1] - vBar
    Iv += ownI + barArea * dw ** 2
    Iw += ownI + barArea * dv ** 2
    J += ownJ + barArea * (dw ** 2 + dv ** 2)
  }
  return { A, Iv, Iw, J, Asv: A, Asw: A, centroid: [wBar, vBar] }
}

/**
 * 一个 part 的自身几何 + 形心（含 `offset`）。
 *
 * @returns {{A:number,Iv:number,Iw:number,J:number,Asv:number,Asw:number,
 *   centroid:readonly [number,number]} | undefined} 形状注册表未就绪 / 形状未知
 *   时返回 `undefined`（调用方不显示派生量，不猜）。
 */
export function partGeometry(part) {
  if (part === null || typeof part !== 'object') return undefined
  const offset = Array.isArray(part.offset) ? part.offset : [0, 0]
  if (part.shape === 'rebar-layer') {
    const geometry = rebarLayerGeometry(part)
    return {
      ...geometry,
      centroid: [geometry.centroid[0] + offset[0], geometry.centroid[1] + offset[1]],
    }
  }
  if (part.shape === 'general') {
    const { A, Iv, Iw, J } = part
    if (
      ![A, Iv, Iw, J].every(
        (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
      )
    ) {
      return undefined
    }
    return {
      A,
      Iv,
      Iw,
      J,
      Asv: typeof part.Asv === 'number' && Number.isFinite(part.Asv) ? part.Asv : (5 / 6) * A,
      Asw: typeof part.Asw === 'number' && Number.isFinite(part.Asw) ? part.Asw : (5 / 6) * A,
      centroid: [offset[0], offset[1]],
    }
  }
  const mapped = partShapeParams(part)
  if (mapped === undefined) return undefined
  const spec = findSectionShapeSpec(mapped.shape)
  if (spec === undefined || typeof spec.compute !== 'function') return undefined
  let computed
  try {
    computed = spec.compute(mapped.params)
  } catch {
    return undefined
  }
  if (computed === null || typeof computed !== 'object') return undefined
  const centroid = Array.isArray(computed.centroidOffset) ? computed.centroidOffset : [0, 0]
  return {
    A: computed.A,
    Iv: computed.Iv,
    Iw: computed.Iw,
    J: computed.J,
    Asv: computed.Asv ?? (5 / 6) * computed.A,
    Asw: computed.Asw ?? (5 / 6) * computed.A,
    centroid: [centroid[0] + offset[0], centroid[1] + offset[1]],
  }
}

/**
 * I 截面尺寸标签：等翼缘保持旧格式 `H h×b×tw×tf`；上下翼缘不同时补出
 * 真实下翼缘（宽 × 厚），不把下翼缘显示成上翼缘。
 */
function iSectionLabel(part, mm) {
  const top = `H ${mm(part.height)}×${mm(part.flangeWidth)}×${mm(part.webThickness)}×${mm(part.flangeThickness)}`
  const bottomWidth = part.bottomFlangeWidth
  const bottomThickness = part.bottomFlangeThickness
  const widthDiffers =
    typeof bottomWidth === 'number' &&
    Number.isFinite(bottomWidth) &&
    bottomWidth !== part.flangeWidth
  const thicknessDiffers =
    typeof bottomThickness === 'number' &&
    Number.isFinite(bottomThickness) &&
    bottomThickness !== part.flangeThickness
  if (!widthDiffers && !thicknessDiffers) return top
  const actualWidth = widthDiffers ? bottomWidth : part.flangeWidth
  const actualThickness = thicknessDiffers ? bottomThickness : part.flangeThickness
  return `${top}${t('workbench.section.part.lower-flange', {
    width: mm(actualWidth),
    thickness: mm(actualThickness),
  })}`
}

/** part 的人读标签（毫米，与模型树 / 属性面板口径一致）。 */
export function partLabel(part) {
  if (part === null || typeof part !== 'object') return '—'
  const mm = (value) => millimetreText(value)
  switch (part.shape) {
    case 'rect':
      return `${t('workbench.section.part.rect')} ${mm(part.width)}×${mm(part.height)}`
    case 'circle':
      return `${t('workbench.section.part.circle')} Φ${mm(part.diameter)}`
    case 'circle-tube':
      return `${t('workbench.section.part.circle-tube')} Φ${mm(part.outer)}×${mm(part.thickness)}`
    case 'rect-tube':
      return `${t('workbench.section.part.rect-tube')} ${mm(part.outer)}×${mm(part.height ?? part.outer)}×${mm(part.thickness)}`
    case 'I':
      return iSectionLabel(part, mm)
    case 'box':
      return `${t('workbench.section.part.box')} ${mm(part.width)}×${mm(part.height)}×${mm(part.wallThickness)}`
    case 'tee':
      return `${t('workbench.section.part.tee')} ${mm(part.height)}×${mm(part.flangeWidth)}×${mm(part.webThickness)}×${mm(part.flangeThickness)}`
    case 'channel':
      return `${t('workbench.section.part.channel')} ${mm(part.height)}×${mm(part.flangeWidth)}×${mm(part.webThickness)}×${mm(part.flangeThickness)}`
    case 'angle':
      return `${t('workbench.section.part.angle')} ${mm(part.legA)}×${mm(part.legB)}×${mm(part.thickness)}`
    case 'zed':
      return `${t('workbench.section.part.zed')} ${mm(part.height)}×${mm(part.flangeWidth)}×${mm(part.webThickness)}×${mm(part.flangeThickness)}`
    case 'general':
      return t('workbench.section.part.general', {
        area:
          typeof part.A === 'number' && Number.isFinite(part.A)
            ? Number(part.A.toPrecision(6))
            : '—',
      })
    case 'rebar-layer':
      return t('workbench.section.part.rebar-layer', {
        count: String(part.barCount),
        diameter: mm(part.barDiameter),
      })
    default:
      return t('workbench.section.part.unknown-shape', { shape: String(part.shape ?? '?') })
  }
}

/**
 * 一条 part 的**短**几何标签（树 / 表格列用）：`400×600`、`Φ400`、`H400×200×8×13`。
 * 矩形去掉"矩形 "前缀，因为它就是最常见的那个，前缀只是占宽度。
 */
export function shortPartLabel(part) {
  const full = partLabel(part)
  const rect = `${t('workbench.section.part.rect')} `
  return full.startsWith(rect) ? full.slice(rect.length) : full
}

/** 材料摘要（工程单位：E MPa、density kN/m³、强度 MPa）。 */
export function materialSummary(material) {
  if (material === null || typeof material !== 'object') return undefined
  const elastic = material.elastic ?? {}
  const design = material.design
  const designMpa = {}
  if (design !== null && typeof design === 'object') {
    for (const [key, value] of Object.entries(design)) {
      if (typeof value === 'number' && Number.isFinite(value)) designMpa[key] = value / 1000
    }
  }
  return {
    id: String(material.id ?? ''),
    name: String(material.name ?? ''),
    kind: String(material.kind ?? ''),
    ...(typeof material.grade === 'string' && material.grade !== ''
      ? { grade: material.grade }
      : {}),
    E: (typeof elastic.E === 'number' ? elastic.E : Number.NaN) / 1000,
    nu: typeof elastic.nu === 'number' ? elastic.nu : Number.NaN,
    density: typeof elastic.density === 'number' ? elastic.density : Number.NaN,
    ...(typeof elastic.alpha === 'number' ? { alpha: elastic.alpha } : {}),
    ...(Object.keys(designMpa).length === 0 ? {} : { design: designMpa }),
  }
}

/** 材料种类显示名（i18n key 由调用方翻译；这里只给 kind 到 key 的映射）。 */
export const MATERIAL_KIND_LABEL_KEYS = Object.freeze({
  concrete: 'workbench.material.concrete',
  steel: 'workbench.material.steel',
  rebar: 'workbench.material.rebar',
  aluminum: 'workbench.material.aluminum',
  timber: 'workbench.material.timber',
  other: 'workbench.material.other',
})

function materialsById(materials) {
  const map = new Map()
  for (const material of Array.isArray(materials) ? materials : []) {
    if (material !== null && typeof material === 'object') map.set(String(material.id), material)
  }
  return map
}

/** 截面引用的材料 id（去重、按 parts 顺序）；体块截面取 `materialId`。 */
export function sectionMaterialIds(section) {
  if (section === null || typeof section !== 'object') return []
  if (section.family === 'solid' || section.family === 'cable') {
    return typeof section.materialId === 'string' && section.materialId !== ''
      ? [section.materialId]
      : []
  }
  const ids = []
  for (const part of Array.isArray(section.parts) ? section.parts : []) {
    const id = typeof part?.materialId === 'string' ? part.materialId : ''
    if (id !== '' && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * 截面引用的**参考材料名**（构件属性面板的"材料"列）。
 *
 * 组合截面用 `composite.referenceMaterialId`，均匀截面用 `parts[0]`；体块用
 * `materialId`。取不到时返回空串（界面显示 `—`），不编一个名字。
 */
export function sectionMaterialName(section, materials) {
  if (section === null || typeof section !== 'object') return ''
  const byId = materialsById(materials)
  if (section.family === 'solid' || section.family === 'cable') {
    return String(byId.get(String(section.materialId))?.name ?? '')
  }
  const referenceId =
    (section.family === 'frame' ? section.composite?.referenceMaterialId : undefined) ??
    section.parts?.[0]?.materialId
  return referenceId === undefined ? '' : String(byId.get(String(referenceId))?.name ?? '')
}

/** 截面引用的全部材料（去重；供荷载编辑器取 alphaT / density）。 */
export function sectionMaterialsOf(section, materials) {
  const byId = materialsById(materials)
  const found = []
  for (const id of sectionMaterialIds(section)) {
    const material = byId.get(id)
    if (material !== undefined) found.push(material)
  }
  return found
}

/** 构件族 → 截面族（link 无截面）。 */
export function sectionFamilyOfMemberKind(kind) {
  if (kind === 'frame') return 'frame'
  if (kind === 'surface') return 'surface'
  if (kind === 'solid') return 'solid'
  if (kind === 'cable') return 'cable'
  return undefined
}

/**
 * 构件引用的截面定义（按族选集合；畸形 / 跨族时兜底查找）。
 *
 * 只供显示：找不到返回 `undefined`，调用方显示"不在文档中"。
 */
export function findMemberSection(document, member) {
  if (document === null || typeof document !== 'object') return undefined
  const sectionId = member?.sectionId
  if (typeof sectionId !== 'string' || sectionId === '') return undefined
  const family = sectionFamilyOfMemberKind(member?.kind)
  const collection =
    family === 'frame'
      ? document.frameSections
      : family === 'surface'
        ? document.surfaceSections
        : family === 'solid'
          ? document.solidSections
          : family === 'cable'
            ? document.cableSections
            : undefined
  const scoped = (Array.isArray(collection) ? collection : []).find(
    (section) => String(section?.id) === sectionId,
  )
  if (scoped !== undefined) return scoped
  for (const list of [
    document.frameSections,
    document.surfaceSections,
    document.solidSections,
    document.cableSections,
  ]) {
    const found = (Array.isArray(list) ? list : []).find(
      (section) => String(section?.id) === sectionId,
    )
    if (found !== undefined) return found
  }
  return undefined
}

/** 按 id 在三族截面里查（选中一条截面行时用；共享 id 空间）。 */
export function findSectionById(document, id) {
  const wanted = String(id)
  for (const list of [
    document?.frameSections,
    document?.surfaceSections,
    document?.solidSections,
    document?.cableSections,
  ]) {
    const found = (Array.isArray(list) ? list : []).find(
      (section) => String(section?.id) === wanted,
    )
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * 构件引用的**全部材料**（荷载编辑器取 alphaT / density 用）。
 *
 * v8 的构件没有 `materialId`：材料在截面 parts 里（体块在 SolidSection）。
 * 返回去重后的材料对象；截面悬空时返回空数组（调用方给可操作错误）。
 */
export function memberMaterials(document, member) {
  const section = findMemberSection(document, member)
  if (section === undefined) return []
  return sectionMaterialsOf(section, document?.materials)
}

/**
 * 构件"参考材料"（自重 / 质量源口径：组合截面取参考材料，其余取第一个）。
 * 截面缺失时返回 `undefined`。
 */
export function memberReferenceMaterial(document, member) {
  const section = findMemberSection(document, member)
  if (section === undefined) return undefined
  const byId = materialsById(document?.materials)
  if (section.family === 'solid' || section.family === 'cable') {
    return byId.get(String(section.materialId))
  }
  const referenceId =
    (section.family === 'frame' ? section.composite?.referenceMaterialId : undefined) ??
    section.parts?.[0]?.materialId
  return referenceId === undefined ? undefined : byId.get(String(referenceId))
}

/**
 * 框架截面 → 派生量（换算截面法，与 `section-props.ts` / `/api/state` 同式）。
 *
 * 注册表未就绪、part 材料缺失、几何不成立时返回 `undefined`——摘要不伪造数字。
 */
export function frameSectionDerived(section, materials) {
  if (section === null || typeof section !== 'object' || section.family !== 'frame') return undefined
  const parts = Array.isArray(section.parts) ? section.parts : []
  if (parts.length === 0) return undefined
  const byId = materialsById(materials)
  const referenceId = section.composite?.referenceMaterialId ?? parts[0]?.materialId
  const reference = byId.get(String(referenceId))
  const eRef = reference?.elastic?.E
  if (typeof eRef !== 'number' || !Number.isFinite(eRef) || eRef <= 0) return undefined
  let sumNA = 0
  let sumNAw = 0
  let sumNAv = 0
  let sumNIv = 0
  let sumNIw = 0
  let sumNJ = 0
  let sumNAsv = 0
  let sumNAsw = 0
  let mass = 0
  for (const part of parts) {
    const material = byId.get(String(part?.materialId))
    if (material === undefined) return undefined
    const E = material.elastic?.E
    if (typeof E !== 'number' || !Number.isFinite(E) || E <= 0) return undefined
    const density = material.elastic?.density
    if (typeof density !== 'number' || !Number.isFinite(density)) return undefined
    const geometry = partGeometry(part)
    if (geometry === undefined) return undefined
    const n = E / eRef
    const [w, v] = geometry.centroid
    sumNA += n * geometry.A
    sumNAw += n * geometry.A * w
    sumNAv += n * geometry.A * v
    sumNIv += n * geometry.Iv + n * geometry.A * w ** 2
    sumNIw += n * geometry.Iw + n * geometry.A * v ** 2
    sumNJ += n * geometry.J
    sumNAsv += n * geometry.Asv
    sumNAsw += n * geometry.Asw
    mass += density * geometry.A
  }
  if (!(sumNA > 0)) return undefined
  const wBar = sumNAw / sumNA
  const vBar = sumNAv / sumNA
  const Iv = sumNIv - sumNA * wBar ** 2
  const Iw = sumNIw - sumNA * vBar ** 2
  const ePa = eRef * 1000
  const nu = reference.elastic?.nu
  const gPa = ePa / (2 * (1 + (typeof nu === 'number' && nu > 0 && nu < 0.5 ? nu : 0.2)))
  return {
    A: sumNA,
    centroid: [wBar, vBar],
    Iv,
    Iw,
    J: sumNJ,
    EA: sumNA * ePa,
    EIv: Iv * ePa,
    EIw: Iw * ePa,
    GJ: sumNJ * gPa,
    // 文档口径：density kN/m³ × A m² = kN/m。
    massPerLength: mass,
    Asv: sumNAsv,
    Asw: sumNAsw,
  }
}

/**
 * 一条截面的显示摘要（三族共用；`derived` 只对框架截面给出）。
 *
 * 字段与 `/api/state.sectionSummaries[]`（P1-E）同形，便于将来直接消费服务端
 * 摘要而不改界面；当前工作台数据源没有该字段，所以这里现算。
 */
export function sectionSummary(section, materials) {
  if (section === null || typeof section !== 'object') return undefined
  const byId = materialsById(materials)
  const materialIds = sectionMaterialIds(section)
  if (section.family === 'solid' || section.family === 'cable') {
    return {
      id: String(section.id ?? ''),
      name: String(section.name ?? ''),
      family: section.family,
      kind: 'uniform',
      parts: [],
      materialIds,
      ...(section.family === 'cable' && typeof section.area === 'number'
        ? { area: section.area }
        : {}),
    }
  }
  const parts = (Array.isArray(section.parts) ? section.parts : []).map((part) => {
    const geometry = partGeometry(part)
    return {
      id: String(part?.id ?? ''),
      role: String(part?.role ?? ''),
      materialId: String(part?.materialId ?? ''),
      materialName: String(byId.get(String(part?.materialId))?.name ?? ''),
      shape: String(part?.shape ?? ''),
      label: partLabel(part),
      area: geometry === undefined ? Number.NaN : geometry.A,
    }
  })
  const base = {
    id: String(section.id ?? ''),
    name: String(section.name ?? ''),
    family: section.family === 'surface' ? 'surface' : 'frame',
    kind: section.kind === 'composite' ? 'composite' : 'uniform',
    parts,
    materialIds,
  }
  if (section.family === 'surface') {
    return {
      ...base,
      ...(typeof section.thickness === 'number' ? { thickness: section.thickness } : {}),
    }
  }
  const derived = frameSectionDerived(section, materials)
  return {
    ...base,
    ...(section.composite === undefined ? {} : { composite: section.composite }),
    ...(derived === undefined ? {} : { derived }),
  }
}

/**
 * 组合截面的外轮廓尺寸文本（mm）：SRC `600×600`、CFST 圆 `Φ500`、CFST 方
 * `500×500`。取"决定截面外轮廓"的 part（SRC 混凝土矩形 / CFST 钢管），
 * 不用第一个 part——SRC 的 part-1 是混凝土、但 part 顺序不是显示口径。
 * 取不到时返回空串（标签只剩类型与材料，不编尺寸）。
 */
export function compositeSizeText(section) {
  const parts = Array.isArray(section?.parts) ? section.parts : []
  const type = section?.composite?.type
  const tube = parts.find((part) => part?.role === 'tube')
  const concrete = parts.find((part) => part?.role === 'concrete')
  if (type === 'CFST' && tube !== undefined) {
    if (tube.shape === 'circle-tube') return `Φ${millimetreText(tube.outer)}`
    if (tube.shape === 'rect-tube') {
      return `${millimetreText(tube.outer)}×${millimetreText(tube.height ?? tube.outer)}`
    }
  }
  if (type === 'SRC' && concrete?.shape === 'rect') {
    return `${millimetreText(concrete.width)}×${millimetreText(concrete.height)}`
  }
  // 兜底：取第一个能给出外轮廓的 part（只用于组合标签，不冒充整个截面尺寸）。
  for (const part of parts) {
    if (part?.shape === 'rect') return `${millimetreText(part.width)}×${millimetreText(part.height)}`
    if (part?.shape === 'circle') return `Φ${millimetreText(part.diameter)}`
    if (part?.shape === 'circle-tube') return `Φ${millimetreText(part.outer)}`
    if (part?.shape === 'rect-tube') {
      return `${millimetreText(part.outer)}×${millimetreText(part.height ?? part.outer)}`
    }
  }
  return ''
}

/**
 * 截面在树 / 表格里的短标签：`400×600 · C30`、`t=150 · C30`、
 * `SRC 600×600 · 型钢 Q355 + 混凝土 C40 + 钢筋 HRB400`。
 *
 * 组合截面不套"第一个 part 的尺寸"——那会让人以为整个截面就是那块钢；
 * 尺寸取外轮廓（混凝土矩形 / 钢管），材料按"型钢 → 混凝土 → 钢筋"的工程
 * 阅读顺序列出（CFST 按"钢管 → 混凝土"）。
 * 体块显示 `体块 · C30`（没有几何尺寸）。
 */
export function sectionLabelOf(section, materials) {
  if (section === null || typeof section !== 'object') return '—'
  const byId = materialsById(materials)
  const materialName = (id) => String(byId.get(String(id))?.name ?? '')
  if (section.family === 'solid') {
    const name = materialName(section.materialId)
    return name === ''
      ? t('workbench.section.part.solid')
      : `${t('workbench.section.part.solid')} · ${name}`
  }
  if (section.family === 'cable') {
    const name = materialName(section.materialId)
    const area =
      typeof section.area === 'number' && Number.isFinite(section.area)
        ? `${formatNumber(section.area * 1e6)} mm²`
        : '—'
    return name === ''
      ? t('workbench.section.part.cable-area', { area })
      : t('workbench.section.part.cable-area-with-material', { area, material: name })
  }
  if (section.family === 'surface') {
    const thickness =
      typeof section.thickness === 'number' && Number.isFinite(section.thickness)
        ? `${millimetreText(section.thickness)} mm`
        : '—'
    const name = sectionMaterialName(section, materials)
    return name === '' ? `t=${thickness}` : `t=${thickness} · ${name}`
  }
  const parts = Array.isArray(section.parts) ? section.parts : []
  if (section.kind === 'composite') {
    const type =
      section.composite?.type === 'SRC'
        ? 'SRC'
        : section.composite?.type === 'CFST'
          ? 'CFST'
          : t('workbench.section.composite-type')
    const rankOf = (role) =>
      type === 'SRC'
        ? role === 'steel'
          ? 0
          : role === 'concrete'
            ? 1
            : role === 'rebar'
              ? 2
              : 3
        : role === 'tube'
          ? 0
          : role === 'concrete'
            ? 1
            : 2
    const ordered = parts
      .map((part, index) => ({ part, index }))
      .sort((left, right) => rankOf(left.part?.role) - rankOf(right.part?.role) || left.index - right.index)
      .map((entry) => entry.part)
    const names = []
    for (const part of ordered) {
      const role = part?.role
      const material = materialName(part?.materialId)
      if (material === '') continue
      const prefix =
        role === 'concrete'
          ? t('workbench.section.role.concrete')
          : role === 'tube'
            ? t('workbench.section.role.tube')
            : role === 'steel'
              ? t('workbench.section.role.steel')
              : role === 'rebar'
                ? t('workbench.section.role.rebar')
                : ''
      const text = prefix === '' ? material : `${prefix} ${material}`
      if (!names.includes(text)) names.push(text)
    }
    const size = compositeSizeText(section)
    return `${type}${size === '' ? '' : ` ${size}`} · ${names.join(' + ') || partLabel(parts[0])}`
  }
  const part = parts[0]
  const short = part === undefined ? '—' : shortPartLabel(part)
  const name = sectionMaterialName(section, materials)
  return name === '' ? short : `${short} · ${name}`
}

/** 截面尺寸列（毫米）：单 part 的 short 标签；组合截面给类型。 */
export function sectionDimensionText(section, materials) {
  return sectionLabelOf(section, materials)
}

/** 显示数字：派生量横跨 1e-4～1e9，用与定义对话框一致的紧凑格式。 */
export function formatDerivedValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (Object.is(value, -0) || value === 0) return '0'
  const abs = Math.abs(value)
  if (abs < 0.01 || abs >= 1e5) {
    const [mantissa, exponent] = value.toExponential(3).split('e')
    const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa
    const normalised = exponent.startsWith('+') ? exponent.slice(1) : exponent
    return `${trimmed}e${normalised}`
  }
  return formatNumber(value, 6)
}
