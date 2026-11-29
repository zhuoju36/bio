/**
 * SDF 树与 mesh 请求的校验器。
 *
 * 位置：**唯一的信任边界**。`createSdfKernel` 的公开方法、worker 的请求处理、
 * 以及 `canonical.ts` 的键生成都先过这里，避免"文档校验在 UI、wasm 校验在
 * 内核"两套口径。
 *
 * 约定（与 `bio-mesh` / AGENTS §3.3 一致）：校验器**不抛异常**。缺字段、`null`、
 * `NaN`、循环引用、深度/节点数超限都进问题清单，由调用方聚合成
 * `sdf-invalid-tree`，这样只读打开一份坏文档时能看到"哪里坏了"。
 *
 * 错误路径（`path`）直接就是协议字段名：`node.r`、`node.children[1].k`、
 * `bounds.min[2]`、`resolution`、`padding`。字段名同时作为 `SdfKernelError.field`。
 */

/** 树与请求的硬上限。与 README / 任务契约保持一致，改这里要同步文档。 */
export const SDF_LIMITS = {
  /** 根节点深度为 0，最大展开 32 层。 */
  maxDepth: 32,
  /** 整棵树（含根）最多 512 个节点。 */
  maxNodes: 512,
  /** 目标每轴 cell 数下限。 */
  minResolution: 64,
  /** 目标每轴 cell 数上限；再高会撞单线程 2 GB wasm 上限。 */
  maxResolution: 256,
} as const

/** 树/请求校验问题的默认出口（与 `validate.ts` 的其它校验器同形状）。 */
export interface SdfValidationProblem {
  readonly path: string
  readonly message: string
}

/** 遍历状态；`stopped` 让节点数超限后立刻停止，避免病态大树把校验拖死。 */
interface WalkState {
  readonly issues: SdfValidationProblem[]
  readonly stack: Set<object>
  nodes: number
  stopped: boolean
}

/** 判断一个值是否是非数组对象。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function push(issues: SdfValidationProblem[], path: string, message: string): void {
  issues.push({ path, message })
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 校验一棵 SDF 树。
 *
 * 返回空数组表示通过；问题按先序遍历顺序排列，调用方通常取第一条作为
 * `field`/message，全部返回给 UI 做逐项提示。
 */
export function validateSdfNode(node: unknown): SdfValidationProblem[] {
  const issues: SdfValidationProblem[] = []
  const state: WalkState = { issues, stack: new Set(), nodes: 0, stopped: false }
  walkNode(node, 'node', 0, state)
  return issues
}

function walkNode(node: unknown, path: string, depth: number, state: WalkState): void {
  if (state.stopped) return
  if (depth > SDF_LIMITS.maxDepth) {
    push(state.issues, path, `节点深度超过上限 ${SDF_LIMITS.maxDepth}（根节点深度为 0）`)
    return
  }
  const record = asRecord(node)
  if (record === null) {
    push(state.issues, path, 'SDF 节点必须是对象（不是数组 / null / 原始值）')
    return
  }
  if (state.stack.has(record)) {
    push(state.issues, path, '检测到循环引用：SDF 树必须是有向无环树')
    return
  }
  state.nodes += 1
  if (state.nodes > SDF_LIMITS.maxNodes) {
    push(state.issues, 'node', `节点数超过上限 ${SDF_LIMITS.maxNodes}`)
    state.stopped = true
    return
  }

  const op = record.op
  if (typeof op !== 'string') {
    push(state.issues, `${path}.op`, 'op 必须是字符串')
    return
  }

  state.stack.add(record)
  try {
    walkOp(op, record, path, depth, state)
  } finally {
    state.stack.delete(record)
  }
}

function walkOp(
  op: string,
  record: Record<string, unknown>,
  path: string,
  depth: number,
  state: WalkState,
): void {
  switch (op) {
    case 'sphere':
      numberField(record, 'r', path, state.issues, { positive: true })
      return
    case 'box':
      vec3Field(record, 'size', path, state.issues, { positive: true })
      return
    case 'cylinder':
      numberField(record, 'r', path, state.issues, { positive: true })
      numberField(record, 'h', path, state.issues, { positive: true })
      return
    case 'cone': {
      const r1 = numberField(record, 'r1', path, state.issues, { nonNegative: true })
      const r2 = numberField(record, 'r2', path, state.issues, { nonNegative: true })
      numberField(record, 'h', path, state.issues, { positive: true })
      if (r1 !== null && r2 !== null && r1 === 0 && r2 === 0) {
        push(state.issues, `${path}.r1`, 'cone 的 r1 与 r2 不能同时为 0')
      }
      return
    }
    case 'torus':
      numberField(record, 'R', path, state.issues, { positive: true })
      numberField(record, 'r', path, state.issues, { positive: true })
      return
    case 'plane': {
      const normalOk = vec3Field(record, 'normal', path, state.issues)
      if (normalOk) {
        const normal = record.normal as readonly number[]
        const length = Math.hypot(normal[0] ?? 0, normal[1] ?? 0, normal[2] ?? 0)
        if (!(length > 0)) push(state.issues, `${path}.normal`, 'plane.normal 不能是零向量')
      }
      const offset = record.offset
      if (offset !== undefined && !isFiniteNumber(offset)) {
        push(state.issues, `${path}.offset`, 'plane.offset 必须是有限数字')
      }
      return
    }
    case 'union':
    case 'intersect':
      walkChildren(record, path, depth, state, 1)
      return
    case 'smoothUnion':
      numberField(record, 'k', path, state.issues, { positive: true })
      walkChildren(record, path, depth, state, 1)
      return
    case 'subtract':
      walkChildren(record, path, depth, state, 2, 2)
      return
    case 'translate':
      vec3Field(record, 'by', path, state.issues)
      walkChild(record, path, depth, state)
      return
    case 'rotate':
      vec3Field(record, 'euler', path, state.issues)
      walkChild(record, path, depth, state)
      return
    case 'scale':
      walkScale(record, path, state)
      walkChild(record, path, depth, state)
      return
    case 'offset':
      numberField(record, 'amount', path, state.issues)
      walkChild(record, path, depth, state)
      return
    default:
      push(state.issues, `${path}.op`, `未知 op：${op}`)
  }
}

/** 读取一个有限数字字段，并按需做正数/非负检查。返回有效值或 null。 */
function numberField(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: SdfValidationProblem[],
  options: { readonly positive?: boolean; readonly nonNegative?: boolean } = {},
): number | null {
  const value = record[key]
  if (!isFiniteNumber(value)) {
    push(issues, `${path}.${key}`, `${key} 必须是有限数字`)
    return null
  }
  if (options.positive === true && !(value > 0)) {
    push(issues, `${path}.${key}`, `${key} 必须大于 0`)
    return null
  }
  if (options.nonNegative === true && value < 0) {
    push(issues, `${path}.${key}`, `${key} 不能小于 0`)
    return null
  }
  return value
}

/** 读取一个三维向量字段；返回是否结构有效（分量有限）。 */
function vec3Field(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: SdfValidationProblem[],
  options: { readonly positive?: boolean } = {},
): boolean {
  const value = record[key]
  if (!Array.isArray(value) || value.length !== 3) {
    push(issues, `${path}.${key}`, `${key} 必须是长度为 3 的数组`)
    return false
  }
  let ok = true
  for (let axis = 0; axis < 3; axis += 1) {
    const component = value[axis]
    if (!isFiniteNumber(component)) {
      push(issues, `${path}.${key}[${axis}]`, '分量必须是有限数字')
      ok = false
      continue
    }
    if (options.positive === true && !(component > 0)) {
      push(issues, `${path}.${key}[${axis}]`, '分量必须大于 0')
      ok = false
    }
  }
  return ok
}

/** scale.by：数字（均匀）或三分量数组（非均匀），值都必须 > 0。 */
function walkScale(
  record: Record<string, unknown>,
  path: string,
  state: WalkState,
): void {
  const value = record.by
  if (typeof value === 'number') {
    if (!isFiniteNumber(value) || !(value > 0)) {
      push(state.issues, `${path}.by`, 'scale.by 必须是大于 0 的有限数字或三分量数组')
    }
    return
  }
  if (Array.isArray(value)) {
    if (value.length !== 3) {
      push(state.issues, `${path}.by`, 'scale.by 数组必须恰好 3 个分量')
      return
    }
    for (let axis = 0; axis < 3; axis += 1) {
      const component = value[axis]
      if (!isFiniteNumber(component) || !(component > 0)) {
        push(state.issues, `${path}.by[${axis}]`, 'scale.by 的分量必须大于 0')
      }
    }
    return
  }
  push(state.issues, `${path}.by`, 'scale.by 必须是大于 0 的有限数字或三分量数组')
}

/** 组合节点的 children；`min`/`max` 为闭区间。 */
function walkChildren(
  record: Record<string, unknown>,
  path: string,
  depth: number,
  state: WalkState,
  min: number,
  max?: number,
): void {
  const children = record.children
  if (!Array.isArray(children)) {
    push(state.issues, `${path}.children`, 'children 必须是数组')
    return
  }
  if (children.length < min) {
    push(state.issues, `${path}.children`, `children 至少需要 ${min} 个子节点`)
    return
  }
  if (max !== undefined && children.length > max) {
    push(state.issues, `${path}.children`, `children 最多 ${max} 个子节点`)
    return
  }
  for (let index = 0; index < children.length; index += 1) {
    walkNode(children[index], `${path}.children[${index}]`, depth + 1, state)
  }
}

/** 一元变换节点的 child。 */
function walkChild(
  record: Record<string, unknown>,
  path: string,
  depth: number,
  state: WalkState,
): void {
  const child = record.child
  if (asRecord(child) === null) {
    push(state.issues, `${path}.child`, 'child 必须是 SDF 节点对象')
    return
  }
  walkNode(child, `${path}.child`, depth + 1, state)
}

/**
 * 校验 `mesh()` 请求：树 + bounds + resolution + padding。
 *
 * 参数名直接进路径，因此 `field` 可以让前端定位到控件；四条边界（min/max 有限、
 * min < max、resolution 64..256 整数、padding ≥ 0 有限）全部报问题而不抛。
 */
export function validateSdfMeshRequest(input: unknown): SdfValidationProblem[] {
  const record = asRecord(input)
  if (record === null) {
    return [{ path: 'request', message: 'mesh 请求必须是对象' }]
  }
  const issues = validateSdfNode(record.node)

  const bounds = asRecord(record.bounds)
  if (bounds === null) {
    push(issues, 'bounds', 'bounds 必须是 { min, max } 对象')
  } else {
    validateBoundsVector(bounds, 'min', issues)
    validateBoundsVector(bounds, 'max', issues)
    const min = bounds.min
    const max = bounds.max
    if (Array.isArray(min) && Array.isArray(max) && min.length === 3 && max.length === 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const low = min[axis]
        const high = max[axis]
        if (isFiniteNumber(low) && isFiniteNumber(high) && !(high > low)) {
          push(issues, `bounds.max[${axis}]`, 'max 必须在每个轴上大于 min')
        }
      }
    }
  }

  const resolution = record.resolution
  if (
    !isFiniteNumber(resolution) ||
    !Number.isInteger(resolution) ||
    resolution < SDF_LIMITS.minResolution ||
    resolution > SDF_LIMITS.maxResolution
  ) {
    push(
      issues,
      'resolution',
      `resolution 必须是 ${SDF_LIMITS.minResolution}..${SDF_LIMITS.maxResolution} 之间的整数`,
    )
  }

  const padding = record.padding
  if (padding !== undefined && (!isFiniteNumber(padding) || padding < 0)) {
    push(issues, 'padding', 'padding 必须是 ≥ 0 的有限数字（米）')
  }

  return issues
}

function validateBoundsVector(
  record: Record<string, unknown>,
  key: 'min' | 'max',
  issues: SdfValidationProblem[],
): void {
  const value = record[key]
  if (!Array.isArray(value) || value.length !== 3) {
    push(issues, `bounds.${key}`, `${key} 必须是长度为 3 的数组`)
    return
  }
  for (let axis = 0; axis < 3; axis += 1) {
    if (!isFiniteNumber(value[axis])) {
      push(issues, `bounds.${key}[${axis}]`, '分量必须是有限数字')
    }
  }
}
