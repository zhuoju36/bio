/**
 * v9 → v10 文档迁移（ADR-0099 / ADR-0100）。
 *
 * v10 有两处新增数据：
 *  - `IShapePart` 的下翼缘尺寸（`bottomFlangeWidth` / `bottomFlangeThickness`）；
 *  - Link 属性库 `linkProperties` 与构件 `linkPropertyId`。
 *
 * 迁移是**纯函数、确定性、幂等**的：不修改输入、不重算几何、不四舍五入、
 * 保持所有 id 与数组顺序。规则严格按 `docs/plans/struct-link-suite-v10-implementation.md` §1：
 *
 *  1. `formatVersion` 改为 10；
 *  2. 所有 `shape: 'I'` 的 frame section part 补
 *     `bottomFlangeWidth = flangeWidth`、`bottomFlangeThickness = flangeThickness`；
 *  3. 所有满足「`kind: 'link'`、没有 `linkPropertyId`、有 6 分量 `stiffness`」的构件
 *     生成一条 `type: 'linear'` 的 `linkProperties` 条目（`id = 'linkprop-<memberId>'`、
 *     `name = 'Link <memberId>'`），构件写 `linkPropertyId` 并删除 `stiffness`；
 *     已有 `linkProperties` 则合并，id（或 name）冲突时追加确定性后缀 `-2`、`-3`…；
 *  4. 其余字段原样保留。
 *
 * 畸形输入不抛原生 TypeError：非对象 / 非 v9/v10 版本给出带错误码前缀的明确
 * `Error`；字段形状不对（`frameSections` 不是数组、part 不是对象等）则**原样保留**
 * 交给 v10 校验器报告，迁移不猜数据、不替用户修字段。非法 `stiffness`（不是 6 个
 * 有限数）不包装成属性条目，保留原样由校验器报连接缺少属性引用 / 出现内联刚度。
 */

import { FORMAT_VERSION, LINK_DOFS } from './document.ts'
import type {
  LinkDirectionalProps,
  LinkPropertyDef,
  ProjectDocumentV8,
} from './document.ts'

/** 普通对象守卫（磁盘 / 请求体 JSON 运行时不可信）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 把未知值安全地写成可读文本：畸形对象的 `String` / 模板插值可能抛。 */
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

/** 六个 `stiffness` 分量都是有限数时返回它们；否则 `undefined`（不猜、不补 0）。 */
function validStiffness(value: unknown): readonly number[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length !== 6 ||
    !value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return undefined
  }
  return value as readonly number[]
}

/**
 * 把历史 Link 的内联六刚度转换成 `linkProperties` + `linkPropertyId`。
 *
 * 该函数只服务于迁移入口：v9 文档需要从旧格式升级，早期 v10 程序在界面里
 * 仍默认写过内联刚度，也需要在打开时一次性清掉。它不是当前格式的兼容输入：
 * 无法转换的非法数据原样留给校验器拒绝，不猜补、不丢字段。
 */
export function normalizeLegacyLinkStiffness(document: Record<string, unknown>): {
  readonly document: Record<string, unknown>
  readonly changed: boolean
} {
  const rawMembers: unknown = document['members']
  const rawLinkProperties: unknown = document['linkProperties']
  if (!Array.isArray(rawMembers)) return { document, changed: false }
  // 已有 linkProperties 不是数组时无法安全合并：保留原样（校验器会报 malformed），
  // 也不改写构件，避免静默丢掉/覆盖坏数据。
  if (rawLinkProperties !== undefined && !Array.isArray(rawLinkProperties)) {
    return { document, changed: false }
  }
  const existingLinkProperties: readonly unknown[] = Array.isArray(rawLinkProperties)
    ? rawLinkProperties
    : []
  const usedIds = new Set<string>()
  const usedNames = new Set<string>()
  for (const property of existingLinkProperties) {
    if (!isRecord(property)) continue
    const id: unknown = property['id']
    const name: unknown = property['name']
    if (typeof id === 'string' && id.length > 0) usedIds.add(id)
    if (typeof name === 'string' && name.length > 0) usedNames.add(name)
  }
  const generated: LinkPropertyDef[] = []
  let membersChanged = false

  const members = rawMembers.map((member) => {
    if (!isRecord(member) || member['kind'] !== 'link') return member
    const rawPropertyId = member['linkPropertyId']
    const hasProperty = rawPropertyId !== undefined
    const hasValidProperty = typeof rawPropertyId === 'string' && rawPropertyId.length > 0
    const hasStiffness = member['stiffness'] !== undefined

    // 已有有效属性引用的旧 v10 内联字段直接移除：属性引用是唯一语义，不能留下
    // 一个会被新校验器拒绝、但又不影响结果的陈旧字段；
    // 若 linkPropertyId 存在但非法（空串 / null / 非字符串），不删除 stiffness，
    // 原样保留交校验器报告。
    if (hasProperty) {
      if (!hasValidProperty || !hasStiffness) return member
      const { stiffness: _stiffness, ...withoutStiffness } = member
      void _stiffness
      membersChanged = true
      return withoutStiffness
    }

    const memberId: unknown = member['id']
    if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) {
      return member
    }
    const stiffness = validStiffness(member['stiffness'])
    if (stiffness === undefined) return member

    let suffix = 1
    let propertyId = `linkprop-${memberId}`
    let propertyName = `Link ${memberId}`
    while (usedIds.has(propertyId) || usedNames.has(propertyName)) {
      suffix += 1
      propertyId = `linkprop-${memberId}-${suffix}`
      propertyName = `Link ${memberId} ${suffix}`
    }
    usedIds.add(propertyId)
    usedNames.add(propertyName)

    const directions: Partial<Record<(typeof LINK_DOFS)[number], LinkDirectionalProps>> = {}
    for (const [index, dof] of LINK_DOFS.entries()) {
      directions[dof] = { effectiveStiffness: stiffness[index] ?? 0 }
    }
    generated.push({
      id: propertyId,
      name: propertyName,
      type: 'linear',
      directions,
    })

    const { stiffness: _stiffness, ...withoutStiffness } = member
    void _stiffness
    membersChanged = true
    return { ...withoutStiffness, linkPropertyId: propertyId }
  })

  if (!membersChanged) return { document, changed: false }
  const next: Record<string, unknown> = { ...document, members }
  if (generated.length > 0) {
    next['linkProperties'] = [...existingLinkProperties, ...generated]
  }
  return { document: next, changed: true }
}

/**
 * 把 v9 文档无损升到 v10；对已经是 v10 的文档**原样返回**（幂等）。
 *
 * @throws 输入不是对象（`document-malformed`），或版本不是 9 / 10
 *   （`format-version-unsupported`）时抛出带错误码前缀的 `Error`。
 */
export function upgradeV9ToV10(document: unknown): ProjectDocumentV8 {
  if (!isRecord(document)) {
    throw new Error(
      `document-malformed: v9 → v10 迁移要求文档是对象（实际 ${describeValue(document)}）；` +
        '无法迁移，请检查文件内容。',
    )
  }
  const version: unknown = document['formatVersion']
  if (version === FORMAT_VERSION) {
    // 幂等：已迁移 / 已是 v10 的文档不再改写（也不补缺失的下翼缘字段——那是
    // v10 校验器的工作，迁移不替 v10 文件猜数据）。
    return document as unknown as ProjectDocumentV8
  }
  if (version !== 9) {
    throw new Error(
      `format-version-unsupported: 只支持 v9 → v10 迁移，收到 formatVersion=${describeValue(version)}；` +
        'v8 及更早版本不做迁移，请按当前格式重建文档。',
    )
  }

  const next: Record<string, unknown> = { ...document, formatVersion: FORMAT_VERSION }

  // ── 1. 工字型 part 补下翼缘（= 上翼缘，v9 只有一组翼缘尺寸） ─────────
  const rawFrameSections: unknown = document['frameSections']
  if (Array.isArray(rawFrameSections)) {
    next['frameSections'] = rawFrameSections.map((section) => {
      if (!isRecord(section)) return section
      const rawParts: unknown = section['parts']
      if (!Array.isArray(rawParts)) return section
      let partsChanged = false
      const parts = rawParts.map((part) => {
        if (!isRecord(part) || part['shape'] !== 'I') return part
        const width = part['bottomFlangeWidth']
        const thickness = part['bottomFlangeThickness']
        if (width !== undefined && thickness !== undefined) return part
        partsChanged = true
        return {
          ...part,
          ...(width === undefined ? { bottomFlangeWidth: part['flangeWidth'] } : {}),
          ...(thickness === undefined
            ? { bottomFlangeThickness: part['flangeThickness'] }
            : {}),
        }
      })
      return partsChanged ? { ...section, parts } : section
    })
  }

  // ── 2. Link 构件：stiffness 简写 → linkProperties + linkPropertyId ────
  const normalized = normalizeLegacyLinkStiffness(next)
  return normalized.document as unknown as ProjectDocumentV8
}

/**
 * **统一文档迁移入口**：按 `formatVersion` 分派。
 *
 *  - `10`：原样返回；但把历史内联六刚度 Link 一次性转换成连接属性
 *    （早期 v10 界面曾写出这种数据），正常 v10 文档保持对象身份不变；
 *  - `9`：`upgradeV9ToV10` 后返回 v10；
 *  - 其它：抛 `format-version-unsupported`（v8 及更早不迁移）。
 *
 * 所有打开入口（项目打开、API、工作台、导入）都必须走这里或
 * `upgradeV9ToV10`，不得各自判版本旁路。
 *
 * @throws 非对象（`document-malformed`）或版本不受支持
 *   （`format-version-unsupported`）时抛出带错误码前缀的 `Error`。
 */
export function migrateDocumentToCurrent(raw: unknown): ProjectDocumentV8 {
  if (!isRecord(raw)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(raw)}）；` +
        '无法读取，请检查文件内容。',
    )
  }
  const version: unknown = raw['formatVersion']
  if (version === FORMAT_VERSION) {
    return normalizeLegacyLinkStiffness(raw).document as unknown as ProjectDocumentV8
  }
  if (version === 9) {
    return upgradeV9ToV10(raw)
  }
  throw new Error(
    `format-version-unsupported: 文档格式版本为 ${describeValue(version)}；` +
      `本程序只支持 v${FORMAT_VERSION}（v9 文档经 migrateDocumentToCurrent / upgradeV9ToV10 单向无损迁移，` +
      'v8 及更早版本不做迁移）。请升级到当前版本后再打开。',
  )
}
