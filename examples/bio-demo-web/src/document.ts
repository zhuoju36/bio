import { encodeIfcGuid } from '@zhuoju36/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  migrateDocumentV1ToV2,
} from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'

/**
 * 文档加载：**版本门**。
 *
 * 服务端拿到一份文档（读文件或内存夹具）时，必须先回答"这是哪个版本"再打开：
 *
 *  - `formatVersion === 2`：直接交给工作台（严格校验由 `open` 负责）；
 *  - `formatVersion === 1`：先 `migrateDocumentV1ToV2`，并把 `migratedFrom: 1`
 *    一路带回响应，让界面能提示"这份文档已升级"——静默升级等于让用户以为
 *    自己打开的还是原文件（ADR-0020 §五）。
 *  - 其它版本：显式报错并说明支持范围。按旧结构猜着读会让字段静默错位，
 *    那种错误比"打不开"危险得多。
 *
 * 为什么不在这里做完整校验：`ctx.structAnalysis.open` 已经是**唯一**严格入口
 * （结构、单位、`error` 级问题的消息都由它给）。加载器若再校验一遍，
 * 两套消息迟早漂移；这里只负责"选对版本"这一件事。
 */
export interface LoadedProjectDocument {
  /** 可以交给工作台打开的 v2 文档。 */
  readonly document: ProjectDocument
  /**
   * 来源版本。**出现即代表"这份文档由旧版升级而来"**——响应里要带上它，
   * 否则用户与审计者都无法分辨"本来就这样"和"刚被程序改过"。
   */
  readonly migratedFrom?: 1
}

/** 普通对象守卫（文档来自磁盘/请求体，运行时不可信）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 安全地写出未知值：`String` / 模板插值对畸形对象可能抛。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 按 `formatVersion` 选择"直接打开"还是"先升级"。
 *
 * @throws 文档不是对象、版本不受支持，或 v1 → v2 迁移失败时抛出；
 *         消息说明支持范围与下一步怎么做。
 */
export function loadProjectDocument(raw: unknown): LoadedProjectDocument {
  if (!isRecord(raw)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(raw)}）；` +
        '无法读取，请检查文件内容。',
    )
  }

  const version = raw['formatVersion']
  if (version === FORMAT_VERSION) {
    // 断言说明：v2 的结构由工作台 `open` 的校验器负责；这里断言只表示
    // "版本号就是当前版本"，不假装已经验过其它字段。若形状不对，`open` 会
    // 用 `document-malformed` 一类可操作错误拒绝，而不会按错误结构算下去。
    return { document: raw as unknown as ProjectDocument }
  }

  if (version === 1) {
    try {
      return { document: migrateDocumentV1ToV2(raw), migratedFrom: 1 }
    } catch (error) {
      throw new Error(
        `文档是 formatVersion=1，自动升级到 ${FORMAT_VERSION} 失败：` +
          `${error instanceof Error ? error.message : String(error)}` +
          '；请按上述提示修正文档后再打开。',
        { cause: error },
      )
    }
  }

  throw new Error(
    `format-version-unsupported: 文档格式版本为 ${describeValue(version)}；` +
      `本程序支持 ${FORMAT_VERSION}（直接打开）与 1（读取时自动升级到 ${FORMAT_VERSION}）。` +
      '其它版本请先用对应版本的程序导出为受支持格式——按旧结构猜着读会让字段静默错位。',
  )
}

/**
 * 旧版（formatVersion=1）悬臂梁文档夹具。
 *
 * 几何、截面、材料、支座与荷载都与 v2 工作区 `cantilever` 相同，
 * 所以升级后的结果必须逐位一致（`8.958222e-3` / `ΣRz=20000`；数值随内核默认
 * Timoshenko 而变，见派生指纹 v5 的说明——**升级路径本身**仍要求逐位一致）。
 * 它存在的意义是让"v1 → 升级 → 求解"这条路径有**真数据**可跑，
 * 而不是只测一个迁移函数的返回值。
 *
 * 结构按 v1 形状写：工况内联 `loads`，没有 `patterns`；迁移会给每个工况生成
 * 一个同名样式，工况改为 `factor: 1` 引用它（ADR-0020 §五）。
 */
export const LEGACY_CANTILEVER_V1: unknown = {
  formatVersion: 1,
  // 固定 guid：夹具要可复现，不能每次加载都换标识。
  guid: encodeIfcGuid('00000000-0000-4000-8000-0000000000c1'),
  name: '悬臂梁（v1 旧版）',
  units: 'SI',
  conventions: CONVENTIONS,
  specializations: [],
  codes: [],
  // 实体编号与 v2 工作区 `cantilever` 完全一致：成员 1、截面 6、材料 5、支座 8、工况 12。
  // 这样升级后派生出的 IR 与 v2 逐字节相同（连 inputHash 都一致），
  // "迁移没动过求解看到的东西"就成了可机器核对的事实，而不只是数值接近。
  nextId: 13,
  members: [
    {
      id: 1,
      kind: 'beam',
      name: 'B1',
      sectionId: 6,
      materialId: 5,
      points: [
        [0, 0, 4],
        [6, 0, 4],
      ],
    },
  ],
  sections: [{ id: 6, name: '截面 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
  materials: [{ id: 5, name: 'C30', kind: 'concrete', E: 3.0e10 }],
  groups: [],
  supports: [
    { id: 8, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
  ],
  loadCases: [
    {
      id: 12,
      name: '端部荷载',
      kind: 'live',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -20_000 } }],
    },
  ],
  loadCombinations: [],
  analysisConfig: {
    type: 'linear',
    discretization: { segmentsPerMember: 1 },
    assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
  },
}
