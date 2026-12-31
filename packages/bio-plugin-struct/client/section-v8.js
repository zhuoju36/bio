/**
 * v8 截面 / 材料引用的**只读兼容层**（视口侧）。
 *
 * v8（ADR-0059）把截面改成 parts 组合、构件只留 `sectionId` 字符串；而视口的
 * 颜色、三维轮廓、板厚、自重箭头仍按"一个截面 = 形状 + 参数 + 一个材料"的老
 * 界面口径工作。本模块只做**显示层**的窄适配：
 *
 *  - `legacySectionOf(section)`：uniform 单 part → `{shape, params}`（形状名与
 *    v7 `SectionShape` 一致），复用 `section-profile.js` 已有的轮廓公式；
 *  - `sectionMaterialIdsOf(section)` / `memberMaterialIds`：从 parts（或
 *    SolidSection.materialId）取材料引用；
 *  - `sectionThicknessOf`：面截面的厚度（v8 是顶层字段，v7 在 params 里）。
 *
 * 不在这里算 A/I/J、不改文档、不读写材料定义；未知 part 形状显式返回
 * "无法还原"，由调用方降级显示。
 */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** v8 截面判别：有 `family` 字段（v7 定义没有）。 */
export function isV8Section(section) {
  return isRecord(section) && (section.family === 'frame' || section.family === 'surface' || section.family === 'solid')
}

/** v8 part → v7 形状名 + 参数；不支持 / 缺尺寸时返回 `undefined`。 */
export function legacyShapeOfPart(part) {
  if (!isRecord(part)) return undefined
  switch (part.shape) {
    case 'rect':
      return { shape: 'rect', params: { b: part.width, h: part.height } }
    case 'circle':
      return { shape: 'circle', params: { d: part.diameter } }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    case 'rect-tube':
      return {
        shape: 'box',
        params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness },
      }
    case 'I':
      return {
        shape: 'h',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
          // v10 不等翼缘：真实下翼缘宽 / 厚（缺省时视口按等翼缘绘制）。
          ...(typeof part.bottomFlangeWidth === 'number' && Number.isFinite(part.bottomFlangeWidth)
            ? { bb: part.bottomFlangeWidth }
            : {}),
          ...(typeof part.bottomFlangeThickness === 'number' &&
          Number.isFinite(part.bottomFlangeThickness)
            ? { tb: part.bottomFlangeThickness }
            : {}),
        },
      }
    case 'box':
      return { shape: 'box', params: { b: part.width, h: part.height, t: part.wallThickness } }
    case 'tee':
      return {
        shape: 'tee',
        params: {
          h: part.height,
          bf: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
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
      }
    case 'angle':
      return { shape: 'angle', params: { a: part.legA, b: part.legB, t: part.thickness } }
    case 'zed':
      return {
        shape: 'zed',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'general': {
      // 通用截面只有显式 A/I/J，没有可还原的真实轮廓；视口用等面积圆
      // 作为**显示占位**，刚度仍由文档的 A/I/J 派生，绝不能反推成矩形。
      const area = positive(part.A)
      if (area === undefined) return undefined
      return { shape: 'circle', params: { d: 2 * Math.sqrt(area / Math.PI) } }
    }
    default:
      return undefined
  }
}

/**
 * v8 截面 → 视口可消费的"形状 + 参数"视图。
 *
 * - 已是 v7 形状（没有 `family`）原样返回；
 * - uniform 单 part：映射成 v7 形状名 + 参数；
 * - composite / solid / 未知 part：返回 `{...section, shape:'composite'}`（或
 *   `shape:undefined`），让 `section-profile.js` 走它已有的"无法还原"分支，
 *   **不伪造**一个矩形；
 * - 面截面：`rect` + `b = h = thickness`（只用于厚度 / 外轮廓兜底）。
 */
export function legacySectionOf(section) {
  if (!isV8Section(section)) return section
  if (section.family === 'solid') {
    return { ...section, shape: undefined, params: {} }
  }
  if (section.family === 'surface') {
    const thickness = positive(section.thickness)
    if (thickness === undefined) return { ...section, shape: undefined, params: {} }
    return { ...section, shape: 'rect', params: { b: thickness, h: thickness } }
  }
  if (section.kind === 'composite' || !Array.isArray(section.parts) || section.parts.length !== 1) {
    return { ...section, shape: 'composite', params: {} }
  }
  const mapped = legacyShapeOfPart(section.parts[0])
  if (mapped === undefined) return { ...section, shape: undefined, params: {} }
  return { ...section, shape: mapped.shape, params: mapped.params }
}

/** 截面引用的材料 id（v8 parts / SolidSection.materialId；v7 没有）。 */
export function sectionMaterialIdsOf(section) {
  if (!isRecord(section)) return []
  if (section.family === 'solid') {
    return typeof section.materialId === 'string' && section.materialId !== ''
      ? [section.materialId]
      : []
  }
  if (!Array.isArray(section.parts)) return []
  const ids = []
  for (const part of section.parts) {
    const id = typeof part?.materialId === 'string' ? part.materialId : ''
    if (id !== '' && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** 构件的截面定义（按 kind 选集合；跨族兜底；找不到 `undefined`）。 */
export function sectionOfMember(document, member) {
  const id = typeof member?.sectionId === 'string' && member.sectionId !== '' ? member.sectionId : undefined
  if (id === undefined) return undefined
  const collections =
    member?.kind === 'frame'
      ? [document?.frameSections]
      : member?.kind === 'surface'
        ? [document?.surfaceSections]
        : member?.kind === 'solid'
          ? [document?.solidSections]
          : []
  return (
    collections
      .flatMap((list) => (Array.isArray(list) ? list : []))
      .find((section) => String(section?.id) === id) ??
    [...(document?.frameSections ?? []), ...(document?.surfaceSections ?? []), ...(document?.solidSections ?? [])].find(
      (section) => String(section?.id) === id,
    )
  )
}

/** 构件的全部材料 id（去重；v8 从截面 parts 解析）。 */
export function memberMaterialIds(document, member) {
  const section = sectionOfMember(document, member)
  return section === undefined ? [] : sectionMaterialIdsOf(section)
}

/**
 * 构件的"参考材料"（颜色 / 自重取一个代表）：
 * 组合截面取 `composite.referenceMaterialId`，否则取第一个 part；体块取 materialId。
 */
export function memberReferenceMaterialId(document, member) {
  const section = sectionOfMember(document, member)
  if (section === undefined) return undefined
  if (section.family === 'solid') return section.materialId
  const ids = sectionMaterialIdsOf(section)
  const reference =
    section.family === 'frame' ? section.composite?.referenceMaterialId : undefined
  return typeof reference === 'string' && reference !== '' ? reference : ids[0]
}

/** 面截面厚度（米；v8 顶层 `thickness`，v7 `params.thickness`）。 */
export function sectionThicknessOf(section) {
  if (!isRecord(section)) return undefined
  const direct = positive(section.thickness)
  if (direct !== undefined) return direct
  return positive(section.params?.thickness)
}
