import {
  FORMAT_VERSION,
  FORMAT_VERSION_V7,
  migrateProjectDocument,
  migrateV6ToV7,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'

/**
 * 文档加载：**版本门 + 打开时一次性迁移**（ADR-0056 D3）。
 *
 * 服务端拿到一份文档（读文件或内存夹具）时，必须先回答"这是哪个版本"再打开：
 *  - `formatVersion === 7`：原样交给工作台（严格校验由 `open` 负责）；
 *  - `formatVersion === 4 / 5 / 6`：走 `migrateProjectDocument` → `migrateV6ToV7`
 *    一次性迁移到 v7，并把迁移 issue（构件改名 / 补释放 / 删除模型级设置 / 合并
 *    的结点组）随加载结果带出；
 *  - 其它版本：显式报错。v3 及更早是**破坏性**变更（工况即分析 / 更早的荷载模型），
 *    不提供迁移——把旧文档静默当成当前版本会伪装出确定的语义，比打不开危险得多。
 *
 * 为什么不在这里做完整校验：`ctx.structAnalysis.open` 已经是**唯一**严格入口
 * （结构、单位、`error` 级问题的消息都由它给）。加载器若再校验一遍，
 * 两套消息迟早漂移；这里只负责"选对版本 / 迁移"这一件事。
 */
export interface LoadedProjectDocument {
  /** 可以交给工作台打开的 **v7** 文档（v4 / v5 / v6 已一次性迁移）。 */
  readonly document: ProjectDocumentV7
  /**
   * 来源版本（出现即 v4 / v5 走了迁移；v6 / v7 直接打开时为 undefined）。
   *
   * HTTP 响应里的 `migratedFrom` 就是它：文件页据此提示"已升级"。
   */
  readonly migratedFrom?: 4 | 5
  /**
   * 迁移期间的汇总问题（`document-migrated` / brace 补释放 / foundation 仍 fail-closed /
   * 模型级 segmentsPerMember 被删除）。当前版本直接打开时为空数组。
   */
  readonly issues: readonly DocumentIssue[]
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
 * 按 `formatVersion` 选择"直接打开 / 迁移 / 显式拒绝"。
 *
 * 接受 **v4 / v5 / v6 / v7**：v7 原样返回；v4 / v5 先走 `migrateProjectDocument`
 * 机械迁移，再由 `migrateV6ToV7` 一次性升级到 v7。其它版本显式拒绝。
 *
 * @throws 文档不是对象、或版本不受支持时抛出；消息说明支持范围与下一步怎么做。
 */
export function normalizeOpenDocument(raw: unknown): NormalizedOpenProjectDocument {
  if (!isRecord(raw)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(raw)}）；` +
        '无法读取，请检查文件内容。',
    )
  }

  const version = raw['formatVersion']
  if (version === FORMAT_VERSION_V7) {
    // 断言说明：`formatVersion === 7` 是 v7 文档的判别字段；字段级自洽性
    // 由调用方的 `StructModelStore.from` / 工作台 `open` 严格校验。
    return { document: raw as unknown as ProjectDocumentV7, issues: [] }
  }
  if (version === FORMAT_VERSION || version === 4 || version === 5) {
    // 迁移函数本身是纯函数：v6 原样返回（issues 为空），v4 / v5 链式迁移并给出
    // 汇总 issue。v6 → v7 是"打开时一次性迁移"，不是兼容层。
    const migrated = migrateProjectDocument(raw)
    const v7 = migrateV6ToV7(migrated.document)
    return {
      document: v7.document,
      ...(migrated.from === FORMAT_VERSION ? {} : { migratedFrom: migrated.from }),
      issues: [...migrated.issues, ...v7.issues],
    }
  }

  throw new Error(
    `format-version-unsupported: 文档格式版本为 ${describeValue(version)}；` +
      `本程序写入 v${FORMAT_VERSION_V7}，迁移入口可读 v4 | v5 | v6 | v7。` +
      'v4 / v5 / v6 文档会在加载时自动迁移到 v7；v3 及更早版本是破坏性变更（ADR-0024 的' +
      '"工况即分析"与更早的荷载模型），不提供迁移，需要在对应版本里重建。',
  )
}

/**
 * 按 `formatVersion` 加载文档（{@link normalizeOpenDocument} 的兼容入口）。
 *
 * 历史调用点仍用这个名字；返回的 `document` 已经是 v7。
 */
export function loadProjectDocument(raw: unknown): LoadedProjectDocument {
  const normalized = normalizeOpenDocument(raw)
  return {
    document: normalized.document,
    ...(normalized.migratedFrom === undefined
      ? {}
      : { migratedFrom: normalized.migratedFrom }),
    issues: normalized.issues,
  }
}

/** 打开入口的 v7 归一结果（{@link normalizeOpenDocument}）。 */
export interface NormalizedOpenProjectDocument {
  /** 可直接交给仓库 / 工作台打开的 **v7** 文档。 */
  readonly document: ProjectDocumentV7
  /** 来源版本（只有 v4 / v5 走迁移时出现）。 */
  readonly migratedFrom?: 4 | 5
  /** 迁移期间的汇总问题；v7 原样打开时为空。 */
  readonly issues: readonly DocumentIssue[]
}
