/**
 * **实体 id 列表**的公共解析骨架。
 *
 * 文档里凡是"按 id 选一组对象"的入口都在做同一件事：把未知值读成
 * **非空、正整数、不重复（或去重）、可排序**的 id 列表，并按调用点契约逐项
 * 报"不是正整数 / 不存在 / 重复"。此前四份实现各写一遍：
 *
 * | 调用点 | 存在性 | 重复 | 排序 |
 * |---|---|---|---|
 * | `struct-edit.ts` 的 `parseJointIds` | 调用方后续逐项查 | 保留 | 不排序 |
 * | `struct-edit.ts` 的 `parseGroupJointIds` | 查（节点表） | 去重 | 升序 |
 * | `struct-edit.ts` 的 `parseLinkJoints` | 查（节点表） | 保留 | 不排序 |
 * | `store.ts` 的 `parseTransformIds` | 调用方后续分类查 | 显式拒绝 | 不排序 |
 *
 * 这里只统一"扫描 + 判定 + 顺序"这部分；**错误码与文案仍由调用点给**
 * （`onNotArray` / `onInvalid` / `onMissing` / `onDuplicate`），所以每处的
 * code / message / field 逐字不变。放在模型包而不是 demo：`store` 与
 * `examples/bio-demo-web` 都要用，且 `examples` 依赖 `packages`，方向只能如此。
 *
 * 为什么用泛型错误类型：`struct-edit` 要返回 `StructEditIssue` 清单（一次列全），
 * `store` 要抛 `Error`（命令入口遇错即停）。两者都不该为了复用同一段循环而
 * 改自己的错误模型。
 */

/** 重复 id 的处理策略。 */
export type EntityIdListDuplicatePolicy =
  /** 保留出现顺序与重复（调用方后续自己决定怎么用）。 */
  | 'keep'
  /** 重复即报 `onDuplicate`（变换目标这类"一个对象只能出现一次"的语义）。 */
  | 'reject'
  /** 去重并按 id 升序（编组节点成员这类"集合"语义）。 */
  | 'dedupe'

/** `parseEntityIdList` 的选项：谓词 + 各调用点的文案工厂。 */
export interface EntityIdListOptions<TIssue> {
  /** 请求体里的字段路径（`member.joints` / `jointIds` / `targets.jointIds`）。 */
  readonly field: string
  /**
   * 存在性谓词；提供时逐项检查，不存在的 id 调 `onMissing`。
   * 省略 = 本调用点稍后自己检查（例如 create 还要按 id 取坐标）。
   */
  readonly exists?: (id: number) => boolean
  /** 重复 id 的处理；默认 `keep`（保留原序）。 */
  readonly duplicates?: EntityIdListDuplicatePolicy
  /** 是否升序排序（默认 `false`；`dedupe` 隐含升序）。 */
  readonly sort?: boolean
  /**
   * 是否允许空数组（默认不允许：空 id 列表在多数入口是"什么都没选"的坏请求）。
   *
   * 编组是例外：`jointIds: []` 是合法的"没有节点成员"，由调用方在合并三类
   * 成员后再判"整组为空"（`group-member-ids-empty`），不能在这里提前拒绝。
   */
  readonly allowEmpty?: boolean
  /**
   * 要求的元素个数（例如连接两端必须恰为 2）。
   *
   * 个数检查排在"存在性"之前：连接 [1, 99, 100] 应报"个数不对"而不是两条
   * "节点不存在"——形状先于引用，与既有错误顺序一致。
   */
  readonly exactLength?: number
  /** 不是非空数组（含空数组）时的错误。 */
  readonly onNotArray: (raw: unknown) => TIssue
  /** 某一项不是正整数 id 时的错误。 */
  readonly onInvalid: (value: unknown, index: number) => TIssue
  /** 某一项不存在时的错误（提供 `exists` 时必须给）。 */
  readonly onMissing?: (id: number, index: number) => TIssue
  /** 元素个数不等于 `exactLength` 时的错误。 */
  readonly onLength?: (ids: readonly number[]) => TIssue
  /** 重复项的错误（`duplicates: 'reject'` 时必须给）。 */
  readonly onDuplicate?: (id: number, index: number) => TIssue
}

export type EntityIdListResult<TIssue> =
  | { readonly ok: true; readonly ids: readonly number[] }
  | { readonly ok: false; readonly issues: readonly TIssue[] }

/** 正整数 id（文档实体 id：> 0、有限、整数）。 */
function isEntityId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/**
 * 把未知值读成实体 id 列表；畸形输入**返回问题清单，不抛异常**。
 *
 * 问题按输入顺序累积（一次列全，调用方按 field 定位输入框）；`ok: false` 时
 * `ids` 不返回，避免调用方误用"一部分合法"的半截列表。
 */
export function parseEntityIdList<TIssue>(
  raw: unknown,
  options: EntityIdListOptions<TIssue>,
): EntityIdListResult<TIssue> {
  if (!Array.isArray(raw) || (raw.length === 0 && options.allowEmpty !== true)) {
    return { ok: false, issues: [options.onNotArray(raw)] }
  }
  if (raw.length === 0) return { ok: true, ids: [] }
  const duplicatePolicy = options.duplicates ?? 'keep'
  const seen = new Set<number>()
  const ids: number[] = []
  const issues: TIssue[] = []
  // 有 exactLength 时把存在性推迟到"个数检查"之后；否则存在性与形状问题按
  // 输入顺序累积（编组端点的一次列全依赖这一点）。
  const deferExistence = options.exists !== undefined && options.exactLength !== undefined
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(options.onInvalid(candidate, index))
      continue
    }
    if (duplicatePolicy === 'reject' && seen.has(candidate)) {
      // 选项声明要求 onDuplicate，但泛型无法在类型层强制；缺省回落到
      // onInvalid 仍会给出可定位的错误，不会静默接受重复。
      issues.push(
        options.onDuplicate === undefined
          ? options.onInvalid(candidate, index)
          : options.onDuplicate(candidate, index),
      )
      continue
    }
    // 存在性先于去重：重复引用同一个不存在的 id 时，旧实现会逐项点名
    // （两处都要修），这里保持同一行为。
    if (!deferExistence && options.exists !== undefined && !options.exists(candidate)) {
      issues.push(
        options.onMissing === undefined
          ? options.onInvalid(candidate, index)
          : options.onMissing(candidate, index),
      )
      continue
    }
    if (duplicatePolicy === 'dedupe' && seen.has(candidate)) continue
    seen.add(candidate)
    ids.push(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  if (options.exactLength !== undefined && ids.length !== options.exactLength) {
    return {
      ok: false,
      issues: [
        options.onLength === undefined
          ? options.onNotArray(raw)
          : options.onLength(ids),
      ],
    }
  }
  if (deferExistence && options.exists !== undefined) {
    const missing: TIssue[] = []
    for (const [index, id] of ids.entries()) {
      if (options.exists(id)) continue
      missing.push(
        options.onMissing === undefined
          ? options.onInvalid(id, index)
          : options.onMissing(id, index),
      )
    }
    if (missing.length > 0) return { ok: false, issues: missing }
  }
  if (duplicatePolicy === 'dedupe' || options.sort === true) {
    return { ok: true, ids: [...new Set(ids)].sort((left, right) => left - right) }
  }
  return { ok: true, ids }
}
