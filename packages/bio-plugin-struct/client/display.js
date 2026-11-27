/**
 * 显示模式（`wire` 点线 / `solid` 实体）与"按模式建图元"的**单一决策点**。
 *
 * 为什么抽成独立模块：`viewport.js` 依赖 three 与 `/vendor/jsm/**`，Node 测试
 * import 不了它；而"`wire` 模式**绝不能**去建 `BoxGeometry`"是性能契约的
 * 关键决策，必须能被测试用替身函数钉住（计数断言 `buildMemberMesh` 为 0 次）。
 *
 * 本模块**不 import three**：它只按模式把"画什么"分派给注入的 builder，
 * 真实实现由视口提供，测试注入计数替身。
 *
 * 隐藏构件（`hiddenIds`）也在这一层过滤：视口、结果视图、拾取/框选都读
 * 同一份"有没有隐藏"，不能让某一处漏建/漏过滤——那会表现为"看不见但能选中"
 * 或者"结果图上还挂着一条线"。
 */
import { distance, isVec3 } from './geometry.js'

/** 允许的显示模式；顺序即视图菜单里的顺序（点线在前 = 默认）。 */
export const DISPLAY_MODES = Object.freeze(['wire', 'solid'])

/** 默认显示模式：用户裁决"默认只需要用点和线显示节点和构件"。 */
export const DEFAULT_DISPLAY_MODE = 'wire'

/** 显示模式的界面名（菜单 / 图例共用一份文案）。 */
export const DISPLAY_MODE_LABELS = Object.freeze({ wire: '点线', solid: '实体' })

/** `value` 是否是合法显示模式。 */
export function isDisplayMode(value) {
  return value === 'wire' || value === 'solid'
}

/**
 * 模式 → 构建路径。非法值一律按默认 `wire` 处理（宁可画轻的，不要
 * 因为一个坏偏好去建 10 万份 BoxGeometry）。
 *
 * @param {unknown} mode
 * @returns {'wire'|'solid'}
 */
export function displayPath(mode) {
  return mode === 'solid' ? 'solid' : 'wire'
}

/** 构件是不是能画成一条线（与 `wire.js` 的过滤判据一致，用来数被跳过的构件）。 */
function isWireSegment(member) {
  if (member === null || typeof member !== 'object') return false
  if (!isVec3(member.from) || !isVec3(member.to)) return false
  return distance(member.from, member.to) > 1e-6
}

/**
 * 按显示模式构建模型图元。
 *
 * `wire` 路径只调 `builders.wire*`，**一次也不调** `builders.solidMember/
 * solidPlate`——10 万构件时的 draw call 与几何数量由这一点保证。
 *
 * @param {{
 *   mode?: unknown,
 *   visuals?: readonly {
 *     kind?: 'member'|'plate', member: object, size?: {b:number,h:number},
 *     corners?: number[][]|null, thickness?: number, kindName?: string
 *   }[],
 *   nodes?: readonly {id:number, coords:number[]}[],
 *   selectedId?: number|null,
 *   selectedIds?: Iterable<number>,
 *   selectedNodeIds?: Iterable<number>,
 *   inactiveIds?: Iterable<number>,
 *   hiddenIds?: Iterable<number>,
 *   cloud?: {map:Map<number, number|number[]>, min:number, max:number}|null,
 *   groupColors?: Map<number, number[]>,  // 按组着色（只影响显示）
 * }} input
 *
 * `hiddenIds`（「显示/隐藏选中构件」的瞬态隐藏集合）在这里统一过滤：
 * 两种显示模式都**不建**隐藏构件的图元（线框批次里也不留顶点），所以拾取、
 * 框选、包围盒与选中高亮自然都碰不到它们。隐藏构件单独计数（`hidden`），
 * **不**并进 `skipped`——`skipped` 是"几何无效"，混进去会让画布报
 * "N 个构件几何无效"这种假诊断。
 * @param {{
 *   solidMember?: (visual: object) => object|null,
 *   solidPlate?: (visual: object) => object|null,
 *   markInactive?: (object: object) => void,
 *   wireMembers?: (members: readonly object[], options: object) => object|null,
 *   wireNodes?: (nodes: readonly object[], options: object) => object|null,
 *   wirePlates?: (plates: readonly object[], options: object) => object|null,
 * }} builders 真实实现由视口注入；测试用计数替身
 * @returns {{
 *   path: 'wire'|'solid',
 *   memberObjects: object[], plateObjects: object[], inactiveObjects: object[],
 *   wire: {members:object|null, nodes:object|null, plates:object|null},
 *   skipped: number,
 *   hidden: number,
 * }} `wire.members/nodes/plates` 是 builder 返回的**批次记录**（含 object）。
 */
export function buildModelDisplay(input, builders) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const deps = builders !== null && typeof builders === 'object' ? builders : {}
  const path = displayPath(source.mode)
  const visuals = Array.isArray(source.visuals) ? source.visuals : []
  const nodes = Array.isArray(source.nodes) ? source.nodes : []
  const selectedId = Number.isFinite(source.selectedId) ? source.selectedId : null
  // 多选集合优先：给了 selectedIds 就把它传下去，并清掉单选 id，
  // 避免旧单选的那根在多选集合之外继续亮着（"恢复时串色"）。
  const selectedIds =
    source.selectedIds !== null &&
    source.selectedIds !== undefined &&
    typeof source.selectedIds === 'object' &&
    Symbol.iterator in source.selectedIds
      ? source.selectedIds
      : null
  const inactive = source.inactiveIds instanceof Set
    ? source.inactiveIds
    : new Set(source.inactiveIds ?? [])
  // 隐藏集合是「显示/隐藏选中构件」的瞬态视图状态；只认正整数 id（与
  // visibility.js 同一口径），坏值忽略而不是让整批图元不画。
  const hidden = source.hiddenIds instanceof Set
    ? source.hiddenIds
    : new Set(
        source.hiddenIds !== null &&
          source.hiddenIds !== undefined &&
          typeof source.hiddenIds === 'object' &&
          Symbol.iterator in source.hiddenIds
          ? [...source.hiddenIds].filter(
              (id) => typeof id === 'number' && Number.isInteger(id) && id > 0,
            )
          : [],
      )
  const cloud =
    source.cloud !== null && typeof source.cloud === 'object' && source.cloud.map instanceof Map
      ? source.cloud
      : null
  // 按组着色（P7.3）：构件 id → 线性 RGB。只透传给 wire 批次；实体模式的
  // 材质由视口按同一份映射换（`buildModelDisplay` 不碰材质）。
  const groupColors =
    source.groupColors !== null &&
    source.groupColors !== undefined &&
    typeof source.groupColors.get === 'function'
      ? source.groupColors
      : null

  const result = {
    path,
    memberObjects: [],
    plateObjects: [],
    inactiveObjects: [],
    wire: { members: null, nodes: null, plates: null },
    skipped: 0,
    hidden: 0,
  }

  if (path === 'wire') {
    const memberDescriptors = []
    const plateDescriptors = []
    for (const visual of visuals) {
      const member = visual !== null && typeof visual === 'object' ? visual.member : null
      if (member === null || typeof member !== 'object') {
        result.skipped += 1
        continue
      }
      // 隐藏构件整根不建：一根面/体块可能有多个视口对象（多个 shell/unit
      // 行共用同一个 member id），按 id 过滤一次就把它们全部挡掉。
      if (hidden.has(member.id)) {
        result.hidden += 1
        continue
      }
      const inactiveHere = inactive.has(member.id) || visual.inactive === true
      if (visual.kind === 'plate') {
        const corners = Array.isArray(visual.corners) ? visual.corners : null
        if (corners === null || corners.length < 4) {
          result.skipped += 1
          continue
        }
        plateDescriptors.push({ id: member.id, corners, inactive: inactiveHere })
        continue
      }
      if (!isWireSegment(member)) {
        result.skipped += 1
        continue
      }
      memberDescriptors.push({
        id: member.id,
        from: member.from,
        to: member.to,
        kind: visual.kindName ?? member.kind,
        inactive: inactiveHere,
      })
    }

    if (memberDescriptors.length > 0) {
      const built = deps.wireMembers?.(memberDescriptors, {
        selectedId: selectedIds === null ? selectedId : null,
        selectedIds,
        inactiveIds: inactive,
        cloud,
        groupColors,
      })
      result.wire.members = built ?? null
    }
    if (nodes.length > 0) {
      const built = deps.wireNodes?.(nodes, { selectedNodeIds: source.selectedNodeIds })
      result.wire.nodes = built ?? null
    }
    if (plateDescriptors.length > 0) {
      const built = deps.wirePlates?.(plateDescriptors, {
        selectedId: selectedIds === null ? selectedId : null,
        selectedIds,
        inactiveIds: inactive,
        groupColors,
      })
      result.wire.plates = built ?? null
    }
    return result
  }

  for (const visual of visuals) {
    const member = visual !== null && typeof visual === 'object' ? visual.member : null
    if (member === null || typeof member !== 'object') {
      result.skipped += 1
      continue
    }
    if (hidden.has(member.id)) {
      result.hidden += 1
      continue
    }
    const inactiveHere = inactive.has(member.id) || visual.inactive === true
    const object = visual.kind === 'plate' ? deps.solidPlate?.(visual) : deps.solidMember?.(visual)
    if (object === null || object === undefined) {
      result.skipped += 1
      continue
    }
    if (inactiveHere) {
      // 未激活：幽灵材质 + 虚线边由 builder 的外部钩子处理（视口提供）。
      deps.markInactive?.(object)
      result.inactiveObjects.push(object)
    } else if (visual.kind === 'plate') {
      result.plateObjects.push(object)
    } else {
      result.memberObjects.push(object)
    }
  }
  return result
}
