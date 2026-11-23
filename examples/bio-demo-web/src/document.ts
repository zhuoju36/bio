import { FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'

/**
 * 文档加载：**版本门**（v4，ADR-0024）。
 *
 * 服务端拿到一份文档（读文件或内存夹具）时，必须先回答"这是哪个版本"再打开：
 *  - `formatVersion === FORMAT_VERSION`：直接交给工作台（严格校验由 `open` 负责）；
 *  - 其它版本：显式报错。v3 → v4 是**破坏性**变更（工况即分析），不提供迁移
 *    ——把旧文档静默当成 v4 会伪装出确定的语义，比打不开危险得多。
 *
 * 为什么不在这里做完整校验：`ctx.structAnalysis.open` 已经是**唯一**严格入口
 * （结构、单位、`error` 级问题的消息都由它给）。加载器若再校验一遍，
 * 两套消息迟早漂移；这里只负责"选对版本"这一件事。
 */
export interface LoadedProjectDocument {
  /** 可以交给工作台打开的 v4 文档。 */
  readonly document: ProjectDocument
  /**
   * 来源版本（**v4 起恒为 undefined**）。
   *
   * 字段保留是 HTTP 响应形状的兼容位：v3 → v4 不做迁移（ADR-0024），所以
   * "由旧版升级而来"这件事不再存在。P3 重做文档入口时删除。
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
 * 按 `formatVersion` 选择"直接打开"还是"显式拒绝"。
 *
 * @throws 文档不是对象、或版本不受支持时抛出；消息说明支持范围与下一步怎么做。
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
    // 断言说明：v4 的结构由工作台 `open` 的校验器负责；这里断言只表示
    // "版本号就是当前版本"，不假装已经验过其它字段。若形状不对，`open` 会
    // 用 `document-malformed` 一类可操作错误拒绝，而不会按错误结构算下去。
    return { document: raw as unknown as ProjectDocument }
  }

  throw new Error(
    `format-version-unsupported: 文档格式版本为 ${describeValue(version)}；` +
      `本程序只支持 v${FORMAT_VERSION}。` +
      '请用 v4 文档；本项目不做向后兼容（ADR-0024：v3 → v4"工况即分析"是破坏性重构），' +
      '旧文档需要在 v4 里重建：每条工况补上 type 与 spec，样式引用改成样式名。',
  )
}
