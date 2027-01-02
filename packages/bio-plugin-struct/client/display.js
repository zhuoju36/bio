/**
 * 显示模式（`wire` 点线 / `solid` 实体）与"按模式建图元"的**单一决策点**。
 *
 * P157 起，**面**的显示与框架解耦：`surfaceDisplayMode`（线框 / 填充 / 实体 / 隐藏）
 * 决定板 / 墙画轮廓、画填充面还是干脆不画（见 `surface-display.js`）。
 * `displayMode` 仍然只决定框架与节点的画法；两者互不影响。
 *
 * 为什么抽成独立模块：`viewport.js` 依赖 three 与 `/vendor/jsm/**`，Node 测试
 * import 不了它；而"`wire` 模式**绝不能**去建逐构件实体几何"是性能契约的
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
import { t } from './i18n.js'
import { surfaceDisplayPath } from './surface-display.js'

/**
 * 允许的显示模式；顺序即视图菜单里的顺序（点线在前 = 默认）。
 *
 * P313 增加 `hidden`：框架显示组的「隐藏」——构件图元一条不建，与面的
 * `hidden` 同一语义（数据仍在，只是不画/不拾取）。
 */
export const DISPLAY_MODES = Object.freeze(['wire', 'solid', 'hidden'])

/** 默认显示模式：用户裁决"默认只需要用点和线显示节点和构件"。 */
export const DEFAULT_DISPLAY_MODE = 'wire'

/** 显示模式的界面名（菜单 / 图例共用一份文案）。 */
export const DISPLAY_MODE_LABELS = Object.freeze({
  get wire() { return t('struct.display.wire') },
  get solid() { return t('struct.display.solid') },
  get hidden() { return t('struct.display.hidden') },
})

/** `value` 是否是合法显示模式。 */
export function isDisplayMode(value) {
  return value === 'wire' || value === 'solid' || value === 'hidden'
}

/**
 * 模式 → 构建路径。非法值一律按默认 `wire` 处理（宁可画轻的，不要
 * 因为一个坏偏好去建 10 万份逐构件实体几何）。
 *
 * @param {unknown} mode
 * @returns {'wire'|'solid'|'hidden'}
 */
export function displayPath(mode) {
  if (mode === 'solid') return 'solid'
  if (mode === 'hidden') return 'hidden'
  return 'wire'
}

/** 构件是不是能画成一条线（与 `wire.js` 的过滤判据一致，用来数被跳过的构件）。 */
function isWireSegment(member) {
  if (member === null || typeof member !== 'object') return false
  if (!isVec3(member.from) || !isVec3(member.to)) return false
  return distance(member.from, member.to) > 1e-6
}

/**
 * 按显示模式构建**面**的图元（板 / 墙 / 壳）。
 *
 * 与框架解耦后，面有五种路径（P339 / P14 用户裁决）：
 *  - `wire`：只建轮廓批次（一个带索引 `LineSegments`，与 P156 之前一致）；
 *  - `translucent`：逐块建**零厚度**填充面，但用半透明材质（P14）——能看见
 *    板/墙背后的框架，又保留面的三角形；
 *  - `filled`：逐块建**零厚度**不透明填充面（不显示板厚）；
 *  - `solid`：逐块按实际板厚挤出棱柱（看到厚度/侧面）；
 *  - `hidden`：面不建任何图元，也不进拾取/包围盒（数据与模型树不动）。
 *
 * 为什么单独导出：视口在"只切面显示模式"时只重建这一层，不重建框架
 * （10 万构件的线框重建是秒级成本）。整模型重建路径也复用它，保证两条
 * 路径对"面画什么"只有一份判断。
 *
 * 隐藏构件（`hiddenIds`）在这里过滤，`surfaceHidden` 单独计数——它表示
 * "被面显示模式藏掉的面"，与用户显式隐藏的构件不是同一件事。
 *
 * @param {{
 *   surfaceMode?: unknown,
 *   visuals?: readonly {member: object, corners?: number[][]|null, thickness?: number}[],
 *   selectedId?: number|null,
 *   selectedIds?: Iterable<number>,
 *   inactiveIds?: Iterable<number>,
 *   hiddenIds?: Iterable<number>,
 *   groupColors?: Map<number, number[]>,
 * }} input `visuals` 只应包含面；框架图元由调用方自己建
 * @param {{
 *   translucentPlate?: (visual: object) => object|null,
 *   filledPlate?: (visual: object) => object|null,
 *   solidPlate?: (visual: object) => object|null,
 *   markInactive?: (object: object) => void,
 *   wirePlates?: (plates: readonly object[], options: object) => object|null,
 * }} builders 真实实现由视口注入；测试用计数替身。
 *   `translucent` / `filled` 都是零厚度面，但材质不同：前者半透明、后者不透明；
 *   `solid` 用 `solidPlate`（按板厚挤出）。
 * @returns {{
 *   surfacePath: 'wire'|'translucent'|'filled'|'solid'|'hidden',
 *   plateObjects: object[], inactiveObjects: object[],
 *   wirePlates: object|null,
 *   skipped: number, hidden: number, surfaceHidden: number,
 * }}
 */
export function buildSurfaceDisplay(input, builders) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const deps = builders !== null && typeof builders === 'object' ? builders : {}
  const path = surfaceDisplayPath(source.surfaceMode)
  const visuals = Array.isArray(source.visuals) ? source.visuals : []
  const selectedId = Number.isFinite(source.selectedId) ? source.selectedId : null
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
  const groupColors =
    source.groupColors !== null &&
    source.groupColors !== undefined &&
    typeof source.groupColors.get === 'function'
      ? source.groupColors
      : null

  const result = {
    surfacePath: path,
    plateObjects: [],
    inactiveObjects: [],
    wirePlates: null,
    skipped: 0,
    hidden: 0,
    surfaceHidden: 0,
  }
  if (path === 'hidden') {
    // 隐藏模式：合法面一律不建；坏视觉行仍按"几何无效"报，不混进 surfaceHidden。
    // 角点校验与 wire/filled 两条路径同一口径——切到隐藏不能让"几何无效"的
    // 诊断数量悄悄变化（用户看到的模型是同一份）。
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
      const corners = Array.isArray(visual.corners) ? visual.corners : null
      if (corners === null || (corners.length !== 3 && corners.length !== 4)) {
        result.skipped += 1
        continue
      }
      result.surfaceHidden += 1
    }
    return result
  }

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
    if (path === 'translucent' || path === 'filled' || path === 'solid') {
      // 半透 / 填充 / 实体都接受三角 / 四角面。半透与填充是零厚度平面，
      // 只有 `solid` 才按 `visual.thickness` 挤出（P339：填充不显示厚度）。
      const surfaceCorners = Array.isArray(visual.corners) ? visual.corners : null
      if (
        surfaceCorners === null ||
        (surfaceCorners.length !== 3 && surfaceCorners.length !== 4)
      ) {
        result.skipped += 1
        continue
      }
      const build =
        path === 'solid'
          ? deps.solidPlate
          : path === 'translucent'
            ? deps.translucentPlate
            : deps.filledPlate
      const object = build?.(visual)
      if (object === null || object === undefined) {
        result.skipped += 1
        continue
      }
      if (inactiveHere) {
        // 未激活：幽灵材质 + 虚线边由 builder 的外部钩子处理（视口提供）。
        deps.markInactive?.(object)
        result.inactiveObjects.push(object)
      } else {
        result.plateObjects.push(object)
      }
      continue
    }
    const corners = Array.isArray(visual.corners) ? visual.corners : null
    if (corners === null || (corners.length !== 3 && corners.length !== 4)) {
      result.skipped += 1
      continue
    }
    plateDescriptors.push({
      id: member.id,
      corners,
      inactive: inactiveHere,
      // 只导荷面（`surface.behavior = 'none'`）由视口从文档快照带进来；线框
      // 轮廓沿用同一灰色，和填充 / 半透 / 实体路径保持一个颜色口径。
      loadOnly: visual.loadOnly === true,
    })
  }

  if (plateDescriptors.length > 0) {
    const built = deps.wirePlates?.(plateDescriptors, {
      selectedId: selectedIds === null ? selectedId : null,
      selectedIds,
      inactiveIds: inactive,
      groupColors,
    })
    result.wirePlates = built ?? null
  }
  return result
}

/**
 * 按显示模式构建模型图元。
 *
 * `wire` 路径的**框架/节点**只调 `builders.wire*`，一次也不调
 * `builders.solidMember`——10 万构件时的 draw call 与几何数量由这一点保证。
 * **体块**是三维实体，有自己的「体块显示」开关（显示 / 隐藏），不受框架
 * 显示模式影响：`kind: 'body'` 的视觉行无论框架是 wire / solid / hidden，
 * 都只交给 `builders.solidBody` 建真实体积网格。
 * **面**则按独立的 `surfaceMode` 走 `buildSurfaceDisplay`：`translucent` /
 * `filled` 建零厚度面（材质不同），`solid` 才挤棱柱（P157 / P339 有意为之：
 * 框架仍然轻量，面单独填充）。
 *
 * @param {{
 *   mode?: unknown,
 *   surfaceMode?: unknown,
 *   visuals?: readonly {
 *     kind?: 'member'|'plate'|'body', member: object, size?: {b:number,h:number},
 *     corners?: number[][]|null, thickness?: number, kindName?: string,
 *     points?: number[][]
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
 *
 * @param {{
 *   solidMember?: (visual: object) => object|null,
 *   solidBody?: (visual: object) => object|null,
 *   translucentPlate?: (visual: object) => object|null,
 *   solidPlate?: (visual: object) => object|null,
 *   markInactive?: (object: object) => void,
 *   wireMembers?: (members: readonly object[], options: object) => object|null,
 *   wireNodes?: (nodes: readonly object[], options: object) => object|null,
 *   wirePlates?: (plates: readonly object[], options: object) => object|null,
 * }} builders 真实实现由视口注入；测试用计数替身
 * @returns {{
 *   path: 'wire'|'solid'|'hidden',
 *   surfacePath: 'wire'|'translucent'|'filled'|'solid'|'hidden',
 *   memberObjects: object[], bodyObjects: object[], plateObjects: object[],
 *   inactiveObjects: object[],
 *   wire: {members:object|null, nodes:object|null, plates:object|null},
 *   skipped: number,
 *   hidden: number,
 *   surfaceHidden: number,
 * }} `wire.members/nodes/plates` 是 builder 返回的**批次记录**（含 object）。
 */
export function buildModelDisplay(input, builders) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const deps = builders !== null && typeof builders === 'object' ? builders : {}
  const path = displayPath(source.mode)
  const surfacePath = surfaceDisplayPath(source.surfaceMode)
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
    surfacePath,
    memberObjects: [],
    bodyObjects: [],
    plateObjects: [],
    inactiveObjects: [],
    wire: { members: null, nodes: null, plates: null },
    skipped: 0,
    hidden: 0,
    surfaceHidden: 0,
  }

  // 面视觉行单独收集：框架与面各走各的构建路径（P157 的核心解耦）。
  const plateVisuals = []
  // 体块视觉行同样单独收集：它不参与框架的 wire/solid/hidden 三选一。
  const bodyVisuals = []
  /** 面的公共入参：三条路径（整模型/仅面）用同一份口径。 */
  const surfaceInput = {
    surfaceMode: source.surfaceMode,
    visuals: plateVisuals,
    selectedId,
    selectedIds,
    inactiveIds: inactive,
    hiddenIds: hidden,
    groupColors,
  }
  /**
   * 体块始终作为实体网格构建：显示与否只由 `solidDisplayMode` 在进入这里
   * 之前决定（隐藏的体块已从视觉行过滤），框架显示模式不能把体块一起藏掉。
   */
  const buildBodyObjects = () => {
    for (const visual of bodyVisuals) {
      const member = visual !== null && typeof visual === 'object' ? visual.member : null
      if (member === null || typeof member !== 'object') {
        result.skipped += 1
        continue
      }
      if (hidden.has(member.id)) {
        result.hidden += 1
        continue
      }
      const object = deps.solidBody?.(visual)
      if (object === null || object === undefined) {
        result.skipped += 1
        continue
      }
      if (inactive.has(member.id) || visual.inactive === true) {
        deps.markInactive?.(object)
        result.inactiveObjects.push(object)
      } else {
        result.bodyObjects.push(object)
      }
    }
  }

  if (path === 'wire' || path === 'hidden') {
    const memberDescriptors = []
    for (const visual of visuals) {
      const member = visual !== null && typeof visual === 'object' ? visual.member : null
      if (visual !== null && typeof visual === 'object' && visual.kind === 'plate') {
        plateVisuals.push(visual)
        continue
      }
      if (visual !== null && typeof visual === 'object' && visual.kind === 'body') {
        bodyVisuals.push(visual)
        continue
      }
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
      // 框架「隐藏」：构件线段一条不建（面在上面已单独收集，仍按面显示模式画）。
      if (path === 'hidden') continue
      const inactiveHere = inactive.has(member.id) || visual.inactive === true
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

    if (path === 'wire' && memberDescriptors.length > 0) {
      const built = deps.wireMembers?.(memberDescriptors, {
        selectedId: selectedIds === null ? selectedId : null,
        selectedIds,
        inactiveIds: inactive,
        cloud,
        groupColors,
      })
      result.wire.members = built ?? null
    }
    // 点显示开关（P313）：默认显示；`showNodes === false` 时不建结点批次，
    // 结点因此也不进拾取/框选。框架 `hidden` 与结点开关互相独立：可以只留
    // 结点、也可以两者都藏。
    if (source.showNodes !== false && nodes.length > 0) {
      const built = deps.wireNodes?.(nodes, { selectedNodeIds: source.selectedNodeIds })
      result.wire.nodes = built ?? null
    }
    buildBodyObjects()
    mergeSurfaceResult(result, buildSurfaceDisplay(surfaceInput, deps))
    return result
  }

  for (const visual of visuals) {
    const member = visual !== null && typeof visual === 'object' ? visual.member : null
    if (visual !== null && typeof visual === 'object' && visual.kind === 'plate') {
      plateVisuals.push(visual)
      continue
    }
    if (visual !== null && typeof visual === 'object' && visual.kind === 'body') {
      bodyVisuals.push(visual)
      continue
    }
    if (member === null || typeof member !== 'object') {
      result.skipped += 1
      continue
    }
    if (hidden.has(member.id)) {
      result.hidden += 1
      continue
    }
    const inactiveHere = inactive.has(member.id) || visual.inactive === true
    const object = deps.solidMember?.(visual)
    if (object === null || object === undefined) {
      result.skipped += 1
      continue
    }
    if (inactiveHere) {
      // 未激活：幽灵材质 + 虚线边由 builder 的外部钩子处理（视口提供）。
      deps.markInactive?.(object)
      result.inactiveObjects.push(object)
    } else {
      result.memberObjects.push(object)
    }
  }
  // P313 点显示：实体框架也画结点批次（与线框一致）。结点只进场景、不进
  // `framePickables`——3D Points 的 raycast 阈值是 1 个世界单位，混进拾取
  // 列表会抢在构件之前命中且没有 memberId，表现为"点构件选不中"。
  if (source.showNodes !== false && nodes.length > 0) {
    const built = deps.wireNodes?.(nodes, { selectedNodeIds: source.selectedNodeIds })
    result.wire.nodes = built ?? null
  }
  buildBodyObjects()
  mergeSurfaceResult(result, buildSurfaceDisplay(surfaceInput, deps))
  return result
}

/**
 * 把面构建结果并入整模型结果。
 *
 * 只做字段搬运，不重新判断路径——不能让"整模型重建"和"仅重建面"两条
 * 路径出现第二套面语义。
 *
 * @param {object} result {@link buildModelDisplay} 的返回值
 * @param {ReturnType<typeof buildSurfaceDisplay>} surface
 */
function mergeSurfaceResult(result, surface) {
  result.surfacePath = surface.surfacePath
  result.plateObjects.push(...surface.plateObjects)
  result.inactiveObjects.push(...surface.inactiveObjects)
  result.wire.plates = surface.wirePlates
  result.skipped += surface.skipped
  result.hidden += surface.hidden
  result.surfaceHidden = surface.surfaceHidden
}
