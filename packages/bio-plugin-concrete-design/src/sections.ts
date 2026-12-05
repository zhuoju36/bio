/**
 * 矩形截面解析：文档 `FrameSectionDef`（`shape: 'rect'`）或覆盖项 b/h。
 *
 * 单位：文档与覆盖项的 b/h 都是**米**；as/cover 是 **mm**（工程习惯如此，
 * 但进入公式前一律换算成米）。单位混用是本插件最容易出错的地方，所以
 * 这里只暴露一个 `h0` 计算函数，其它模块不自己写 `/1000`。
 */

import type { DocumentMemberV8, FrameSection, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import type { DesignFields } from './types.ts'

/** 解析后的矩形截面。 */
export interface RectSection {
  readonly b: number
  readonly h: number
  /** 有效高度 h0 = h − as（m）。 */
  readonly h0: number
  /** 截面标签（报告用）。 */
  readonly label: string
}

/** 解析失败：可操作原因。 */
export interface SectionFailure {
  readonly ok: false
  readonly reason: string
}

/** 解析成功。 */
export interface SectionSuccess {
  readonly ok: true
  readonly section: RectSection
}

export type SectionOutcome = SectionSuccess | SectionFailure

/** 从文档里找构件引用的框架截面。 */
export function findFrameSection(
  document: ProjectDocumentV8,
  member: DocumentMemberV8,
): FrameSection | undefined {
  if (member.sectionId === undefined) return undefined
  return document.frameSections.find((candidate) => candidate.id === member.sectionId)
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * 由文档截面 + 覆盖字段解析矩形 b/h。
 *
 * 优先级：覆盖项 b/h（两者必须同时给）> 文档 `shape: 'rect'` 的 params.b/h。
 * 非矩形截面（circle/ring/h/box/tee/…）、缺参数、尺寸非正一律显式失败，
 * **不按矩形近似**（按矩形近似会把圆管的承载力算大或算小，且外观正常）。
 */
export function resolveRectSection(
  documentSection: FrameSection | undefined,
  fields: DesignFields | undefined,
): SectionOutcome {
  const overrideB = fields?.b
  const overrideH = fields?.h
  if (overrideB !== undefined || overrideH !== undefined) {
    if (!isPositiveFinite(overrideB) || !isPositiveFinite(overrideH)) {
      return {
        ok: false,
        reason:
          '覆盖项 b/h 必须同时给出正的有限数（米）；' +
          `当前 b=${String(overrideB)}、h=${String(overrideH)}。`,
      }
    }
    return {
      ok: true,
      section: { b: overrideB, h: overrideH, h0: Number.NaN, label: `矩形 ${(overrideB * 1000).toFixed(0)}×${(overrideH * 1000).toFixed(0)}` },
    }
  }
  if (documentSection === undefined) {
    return {
      ok: false,
      reason:
        '构件没有引用框架截面（sectionId 缺失或指向不存在的截面），覆盖项也没有指定 b/h；' +
        '请先指定矩形截面，或在混凝土设计覆盖项里给出 b/h（米）。',
    }
  }
  if (documentSection.kind === 'composite' || documentSection.parts.length > 1) {
    return {
      ok: false,
      reason:
        `截面「${documentSection.name}」是组合截面（${documentSection.composite?.type ?? 'SRC'}，` +
        `${documentSection.parts.length} 个 part）：首版混凝土设计只做**单一混凝土矩形**梁/柱；` +
        'SRC / CFST 的正截面与套箍验算尚未实现，显式拒绝，不会按主材或矩形近似算。',
    }
  }
  const part = documentSection.parts[0]
  if (part === undefined || (part as { readonly shape?: unknown }).shape === 'polygon') {
    return {
      ok: false,
      reason:
        `截面「${documentSection.name}」的 part 形状是 polygon（v7 自定义轮廓）：` +
        'v8 当前不支持 polygon part，混凝土设计的 b/h 无据可取；' +
        '已显式拒绝，不会按矩形近似（那会把异形截面的承载力算错且外观正常）。' +
        '请改用矩形截面，或在覆盖项里显式给出 b/h。',
    }
  }
  if (part.shape !== 'rect') {
    return {
      ok: false,
      reason:
        `截面「${documentSection.name}」的 part 形状是 ${JSON.stringify(part.shape)}，不是矩形（rect）；` +
        '首版混凝土设计只做矩形梁/矩形柱，圆形/箱形/钢筋层 / T / 槽 / 角 / Z 等显式拒绝。',
    }
  }
  const b = part.width
  const h = part.height
  if (!isPositiveFinite(b) || !isPositiveFinite(h)) {
    return {
      ok: false,
      reason:
        `截面「${documentSection.name}」缺少有效的 b/h 参数（b=${String(b)}，h=${String(h)}，单位应为米）；` +
        '请在覆盖项里显式给出矩形 b/h。',
    }
  }
  return {
    ok: true,
    section: { b, h, h0: Number.NaN, label: `矩形 ${(b * 1000).toFixed(0)}×${(h * 1000).toFixed(0)}` },
  }
}

/** 用 as（mm）补全有效高度 h0（m）。 */
export function withEffectiveDepth(section: RectSection, asMm: number): SectionOutcome {
  if (!isPositiveFinite(asMm)) {
    return { ok: false, reason: `as 必须是正的有限数（mm），实际 ${String(asMm)}` }
  }
  const h0 = section.h - asMm / 1000
  if (!Number.isFinite(h0) || h0 <= 0) {
    return {
      ok: false,
      reason:
        `有效高度 h0 = h − as = ${section.h.toFixed(3)} − ${(asMm / 1000).toFixed(3)} = ` +
        `${h0.toFixed(3)} m 不是正数；as 过大或截面过小。`,
    }
  }
  return { ok: true, section: { ...section, h0 } }
}

/**
 * 由文档截面名与材料名给构件摘要（不解析 b/h，允许非矩形显示出来）。
 */
export function sectionLabelOf(section: FrameSection | undefined): string | null {
  return section === undefined ? null : section.name
}
