/**
 * 曲面命令（P238：按曲线创建 + P192 曲面编辑）。
 *
 * 创建（曲面页「创建」组，主入口）：
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.surface.planar` | 平面面… | 1 条闭合平面曲线（v4 boundaries） |
 * | `cad3d.surface.extrude` | 拉伸面… | 1 条闭合曲线；方向 + 距离 → profile/vector |
 * | `cad3d.surface.revolve` | 旋转面… | 1 条闭合曲线；轴 + 角度 |
 * | `cad3d.surface.loft` | 放样面… | ≥2 条闭合截面曲线，按选择顺序 |
 * | `cad3d.surface.sweep` | 扫掠面… | 1 条开放轨道 + 1 条闭合轮廓 |
 * | `cad3d.surface.patch` | 四边补面… | 2–4 条边界曲线（创建需恰好 4 条，见下） |
 *
 * 编辑（曲面页「编辑」组，P192）：
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.surface.sew` | 缝合曲面… | ≥2 个生成曲面文档对象（拉伸/旋转/放样/扫掠/补面/矩形面） |
 * | `cad3d.surface.trim` | 修剪曲面… | 恰好 1 个生成曲面文档对象 |
 *
 * 历史编辑（S3，写入文档、一条 undo、可恢复）：
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.surface.join` | 连接曲面…（Join） | ≥2 个曲面 → `joined-surface`（保留来源历史） |
 * | `cad3d.surface.trim-curve` | 按曲线修剪… | 1 个曲面 + ≥1 条闭合边界曲线 → `trimmed-surface` |
 * | `cad3d.surface.untrim` | 恢复修剪… | 恰好 1 个 `trimmed-surface` → 删除修剪历史、恢复来源 |
 *
 * 与 `sew` / `trim`（按平面）的区别：后两者只产生**内核 B-rep 结果**（`brep-N`，
 * 不进文档、不能撤销）；`join` / `trim-curve` 写**文档对象**（保留 `sources` /
 * `source+cutters` 历史），一条 undo，`untrim` 可恢复。两条路径都保留，命令标题
 * 与 hint 明确区分，避免"缝合/连接"被当成同一件事。
 *
 * 本文件是**纯描述符 + 纯 builder**：不碰 DOM、不发请求。命令层判断
 * "为什么点不了"；真正的选择复核、`session.create` 与结果选中由 `index.js`
 * 注入的 actions 完成。失败原文由 `notify` 原样显示（不加工服务端 message）。
 *
 * 为什么创建命令读**当前选择**而不是进入点选模式：v4 曲面的输入就是曲线引用，
 * 用户已经在视口/项目浏览器里选好了 1..N 条曲线；再点一次会丢掉选择顺序
 * （loft/patch 的顺序有语义），也会让"选择"和"命令"出现两份事实来源。
 *
 * 为什么命令 id 用 `cad3d.surface.*` 而不是 `cad3d.brep.*`：编辑操作编辑的是
 * **曲面**（输入是文档曲面对象），结果恰好与 B-rep 编辑共用 `brep-N` 结果列表；
 * id 表达输入域，分组表达能力域。
 */

import {
  GEO_CURVE_KINDS,
  GEO_KERNEL_SURFACE_KINDS,
  closedCurvePolygon,
  findObject,
  formatNumber,
  isKernelSurfaceObject,
  polygonArea,
  sampleCurveObject,
} from './geo-model.js'
import { curvePrimitive } from './geo-curve-primitive.js'
import { normalizeCPlane } from './geo-cplane.js'
import {
  isNurbsSurfaceObject,
  nurbsSurfaceNativeSpec,
  poleGridShape,
} from './geo-nurbs-surface.js'

/** 曲面编辑操作（与内核 `GeoBrepSurfaceOpKind` 一致）。 */
export const SURFACE_EDIT_KINDS = Object.freeze(['sew', 'trim'])

/** 通知里的操作名（命令标题另有稳定文案）。 */
export const SURFACE_EDIT_LABELS = Object.freeze({
  sew: '缝合曲面',
  trim: '修剪曲面',
  join: '连接曲面',
  'trim-curve': '按曲线修剪',
  untrim: '恢复修剪',
  'offset-srf': '偏移曲面',
  shell: '壳曲面',
  'edge-srf': '边缘曲面',
})

/** 历史编辑操作（写文档、一条 undo、可恢复）。 */
export const SURFACE_HISTORY_KINDS = Object.freeze(['join', 'trim-curve', 'untrim'])

/** 按曲线修剪的保留侧（与内核 `GeoTrimCurveKeep` 一致）。 */
export const SURFACE_TRIM_CURVE_KEEPS = Object.freeze(['inside', 'outside'])

/** 按曲线修剪保留侧的中文标签（对话框 select 用；值仍是契约枚举）。 */
export const SURFACE_TRIM_CURVE_KEEP_LABELS = Object.freeze({
  inside: '保留边界内部',
  outside: '保留边界外部',
})

/** 恢复修剪的命令 id（index.js 与验收脚本共用）。 */
export const SURFACE_UNTRIM_COMMAND_ID = 'cad3d.surface.untrim'

/**
 * 修剪平面沿当前工作平面法向的偏移范围（米）。
 *
 * 与「剖切」的 offset 同一量级：±50 m 足够覆盖民用建筑单层尺度，同时让
 * 误输入（比如把毫米当米）在对话框里就被拦住。
 */
export const SURFACE_TRIM_OFFSET_LIMIT = 50

/** 修剪保留侧（与内核 `GeoTrimKeepSide` 一致）。 */
export const SURFACE_TRIM_KEEP_SIDES = Object.freeze(['positive', 'negative'])

/** 保留侧的中文标签（对话框 select 用；值仍是契约枚举）。 */
export const SURFACE_TRIM_KEEP_SIDE_LABELS = Object.freeze({
  positive: '保留法向一侧（+）',
  negative: '保留反向一侧（−）',
})

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  sew: svg('<path d="M3 7h8v10H3z"/><path d="M13 7h8v10h-8z"/><path d="M11 9v6"/><path d="M9 11h4M9 13h4"/>'),
  trim: svg('<path d="M4 5h16v14H4z"/><path d="M12 3v18"/><path d="M8 9l4 3-4 3"/>'),
  join: svg('<path d="M3 8h7v8H3z"/><path d="M14 8h7v8h-7z"/><path d="M10 12h4"/><path d="M11 9v6M13 9v6"/>'),
  'trim-curve': svg('<path d="M3 18C7 17 7 7 12 7s5 10 9 9"/><path d="M6 4l12 16M18 4L6 20"/>'),
  untrim: svg('<path d="M4 5h16v14H4z"/><path d="M12 3v18" opacity="0.4"/><path d="M9 12h6M12 9v6"/>'),
  'offset-srf': svg('<path d="M3 17c4-6 8-6 12 0"/><path d="M3 12c4-6 8-6 12 0" opacity="0.55"/><path d="M18 7v6M15 10h6"/>'),
  shell: svg('<path d="M4 5h16v14H4z"/><path d="M8 9h8v6H8z"/><path d="M12 2v2M12 20v2"/>'),
  'edge-srf': svg('<path d="M3 19C7 14 7 6 12 6s5 8 9 3"/><path d="M3 5h4M17 19h4"/><path d="M6 12h12" opacity="0.5"/>'),
  flip: svg('<path d="M12 3v18"/><path d="M4 8l4-4 4 4M4 16l4 4 4-4"/><path d="M16 7h4v10h-4" opacity="0.55"/>'),
  rebuild: svg('<path d="M4 12a8 8 0 0 1 13-6"/><path d="M20 12a8 8 0 0 1-13 6"/><path d="M17 3v4h-4M7 21v-4h4"/>'),
  seam: svg('<path d="M5 5v14M19 5v14"/><path d="M5 7c4 2 10 2 14 0M5 17c4-2 10-2 14 0"/><path d="M9 12h6" opacity="0.55"/>'),
  blend: svg('<path d="M4 19V7c8 0 8 10 16 10" opacity="0.55"/><path d="M4 19c8 0 8-10 16-10"/>'),
  'fillet-srf': svg('<path d="M4 20V10a6 6 0 0 1 6-6h10"/><path d="M8 20v-8a2 2 0 0 1 2-2h8" opacity="0.55"/>'),
  'match-srf': svg('<path d="M4 5h16M4 19h16"/><path d="M4 5c6 4 10 6 16 8" opacity="0.55"/><path d="M7 9l-3-4 5-1M17 15l3 4-5 1"/>'),
  'network-srf': svg('<path d="M3 7h18M3 12h18M3 17h18"/><path d="M7 3v18M12 3v18M17 3v18" opacity="0.55"/>'),
  extract: svg('<path d="M4 5h9v14H4z"/><path d="M13 7h7v10h-7z" opacity="0.55"/><path d="M15 12h3M16.5 10.5v3"/>'),
  explode: svg('<path d="M12 12l-6-7M12 12l6-7M12 12l-7 5M12 12l7 5M12 12v8"/><circle cx="12" cy="12" r="1.6"/>'),
  'face-color': svg('<path d="M4 5h16v14H4z"/><path d="M12 5v14"/><path d="M4 12h8" opacity="0.55"/><path d="M15 9h3v3h-3z" opacity="0.55"/>'),
  split: svg('<path d="M4 5h16v14H4z"/><path d="M12 3v18"/><path d="M4 5l8 14M20 5l-8 14" opacity="0.55"/>'),
  sweep2: svg('<path d="M4 18C6 10 10 6 18 5"/><path d="M6 20C10 14 14 10 20 9"/><path d="M4 18l2 2M10 12l3 3M18 5l2 4" opacity="0.6"/>'),
  extend: svg('<path d="M4 6h10v12H4z"/><path d="M14 6h6v12h-6" stroke-dasharray="2 2"/><path d="M11 12h7M15 9l3 3-3 3"/>'),
  'fillet-edge': svg('<path d="M4 20V9a5 5 0 0 1 5-5h11"/><path d="M8 20v-7a1 1 0 0 1 1-1h9" opacity="0.55"/><path d="M3 21h18" opacity="0.35"/>'),
  'blend-edge': svg('<path d="M4 20V9a5 5 0 0 1 5-5h11"/><path d="M4 20c0-6 4-10 12-11" opacity="0.55"/><path d="M3 21h18" opacity="0.35"/>'),
  'untrim-face': svg('<path d="M4 5h16v14H4z"/><path d="M8 9h8v6H8z" opacity="0.55"/><path d="M2 12h3M19 12h3M12 2v3M12 19v3" opacity="0.55"/>'),
}

function fail(message, code = 'surface-edit-unavailable') {
  return { ok: false, code, message }
}

/**
 * 生成曲面文档对象：六种曲面 kind 都算。
 *
 * 复用 `geo-model` 的 `isSurfaceObject`（与曲面内核会话同一份 kind 表），不在命令
 * 层再维护一份——两处清单漂移会让"能显示但不能编辑"或反之。
 */
export function isGeneratedSurfaceObject(object) {
  return isKernelSurfaceObject(object)
}

/** 从 `geoSession.getState()` 取选中对象（保持选择顺序；已删除的 id 被过滤掉）。 */
export function selectedSurfaceObjects(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds) ? geoState.selectedIds : []
  const objects = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(String(id))
    else objects.push(object)
  }
  return { objects, missing }
}

/**
 * 命令为什么不可用；可用时返回 null。
 *
 * 顺序按用户最容易先撞到的原因：内核忙/未就绪 → 文档未加载 → 没选/类型不对 →
 * 数量不对。文案要能直接行动（"先选中…"而不是"选择无效"）。
 *
 * @param {object} geoState `geoSession.getState()` 快照
 * @param {object} kernelState `solidSession.getState()` 快照（内核 ready/busy）
 * @param {'sew'|'trim'|'scalar'} mode `scalar` = 偏移/壳这种"恰好 1 个曲面"的历史
 *   命令（P266 起也接受多重曲面：多面 B-Rep 直接作为内核偏移/壳的链底）
 */
export function surfaceEditReason(geoState, kernelState, mode) {
  if (kernelState?.busy === true) return '正在执行三维操作，请稍候。'
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (kernelState?.kernel?.ready !== true) {
    const message = kernelState?.kernel?.message
    return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
  }
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const { objects, missing } = selectedSurfaceObjects(geoState)
  if (missing.length > 0) return '选中的对象已不存在，请重新选择。'
  if (objects.length === 0) {
    return mode === 'sew'
      ? '先选中至少 2 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面）。'
      : '先选中 1 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面）。'
  }
  // P266：偏移/壳也接受多重曲面（多面 B-Rep 作链底）。其余模式仍只吃曲面：
  // 缝合/修剪是曲面级操作，把多重曲面塞进去语义会变（它已经是持久化 B-Rep）。
  const allowedForMode = (object) =>
    isGeneratedSurfaceObject(object) ||
    (mode === 'scalar' && isRecord(object) && object.kind === 'polysurface')
  const notSurface = objects.find((object) => !allowedForMode(object))
  if (notSurface !== undefined) {
    return mode === 'scalar'
      ? `只接受曲面或多重曲面；选中的 ${String(notSurface.id)} 是 ${String(notSurface.kind)}。`
      : `只接受曲面对象；选中的 ${String(notSurface.id)} 不是曲面（kind=${String(notSurface.kind)}）。`
  }
  if (mode === 'sew' && objects.length < 2) {
    return `缝合至少需要 2 个曲面（当前选中 ${objects.length} 个）。`
  }
  if ((mode === 'trim' || mode === 'scalar') && objects.length !== 1) {
    return mode === 'scalar'
      ? `偏移/壳需要恰好 1 个曲面或 1 个多重曲面（当前选中 ${objects.length} 个）。`
      : `修剪需要恰好 1 个曲面（当前选中 ${objects.length} 个）。`
  }
  return null
}

/**
 * 历史编辑命令的**状态**前提（P254/C2）：忙 / 内核 / 文档。
 *
 * Join 与按曲线修剪把“选择对不对”交给 `selection` 计划（无选择时命令仍启动，
 * 进入 awaitSelection），因此按钮可用性只保留这些与选择无关的前提；选择规则
 * 仍由 {@link surfaceHistoryReason} 在动作/对话框提交时复核。
 *
 * @param {object} geoState
 * @param {object} kernelState
 * @returns {string|null}
 */
export function surfaceHistoryBaseReason(geoState, kernelState) {
  if (kernelState?.busy === true) return '正在执行三维操作，请稍候。'
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (kernelState?.kernel?.ready !== true) {
    const message = kernelState?.kernel?.message
    return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
  }
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  return null
}

/** 是否是“可作为修剪边界”的闭合曲线（闭合性来自 primitive 提示）。 */
export function isClosedCurveObject(object) {
  const primitive = curvePrimitive(object)
  if (primitive === undefined) return false
  if (primitive.kind === 'circle' || primitive.kind === 'ellipse') return true
  if (primitive.kind === 'polyline' || primitive.kind === 'spline') return primitive.closed === true
  return false
}

/** 可作为修剪边界的曲线 kind（闭合性由 `check` 判；曲线统一后只有 nurbs-curve）。 */
const TRIM_CUTTER_KINDS = Object.freeze(['nurbs-curve'])

/**
 * 「连接曲面…」（Join）的选择计划（P254/C2）：只吃 ≥2 个曲面。
 *
 * 预选 2 个以上曲面时直接开对话框；无预选时进入 awaitSelection，点选/框选
 * 多个曲面后 Enter 完成。曲线混入会被选择阶段按类型拒绝（不再靠按钮禁用）。
 */
export const SURFACE_JOIN_SELECTION = Object.freeze({
  label: '曲面',
  kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS]),
  min: 2,
  action: '连接',
})

/**
 * 「多重曲面…」（P259）的选择计划：≥1 个曲面。
 *
 * 单张基础曲面也允许——它同样需要一个精确 BRep 快照才能脱离 surface-N；
 * 多张曲面先按 Join 的语义缝合，再把结果整体捕获。
 */
export const SURFACE_POLYSURFACE_SELECTION = Object.freeze({
  label: '曲面',
  kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS]),
  min: 1,
  action: '多重曲面',
})

/* ───────────────── 多重曲面子对象命令（P261） ───────────────── */

/** ExtractSrf：把选中面提取成新的多重曲面对象。 */
export const SURFACE_EXTRACT_FACE_COMMAND_ID = 'cad3d.surface.extract-face'
/** Explode：按面炸开多重曲面（原对象删除，一条 undo）。 */
export const SURFACE_EXPLODE_COMMAND_ID = 'cad3d.surface.explode'
/** 清除选中面的颜色覆盖（恢复对象/图层色）。 */
export const SURFACE_FACE_COLOR_CLEAR_COMMAND_ID = 'cad3d.surface.face-color-clear'

/* ───────────────── P266 面级 Split / 重建 / 能力阻塞 ───────────────── */

/** 面级分割（按选中的面或边把多重曲面拆成多个对象）。 */
export const SURFACE_SPLIT_COMMAND_ID = 'cad3d.surface.split'
/** 面级编辑后重建（内核重新捕获快照写回同一个对象，一条 undo）。 */
export const SURFACE_POLY_REBUILD_COMMAND_ID = 'cad3d.surface.polysurface-rebuild'
/** 边圆角 FilletEdge：能力表 brepFillet 为 native-only，本批明确禁用。 */
export const SURFACE_FILLET_EDGE_COMMAND_ID = 'cad3d.surface.fillet-edge'
/** 边混接 BlendEdge：能力表 brepBlend 为 native-only，本批明确禁用。 */
export const SURFACE_BLEND_EDGE_COMMAND_ID = 'cad3d.surface.blend-edge'
/** 面反修剪 Untrim（面级）：能力表 brepUntrim 为 native-only，本批明确禁用。 */
export const SURFACE_UNTRI_M_FACE_COMMAND_ID = 'cad3d.surface.untrim-face'

/**
 * 面级分割的选择计划：多重曲面的**面或边**（两种模式共用一个命令）。
 *
 * `required: true` 让命令一进入就切到子对象档（面/边 chips 都在提示行）：
 * 分割必须知道"沿哪里切开"，预选整对象没有意义。C3 的 `kinds` 允许两档，
 * 点面/点边都能进候选；动作层再判"只选了一种"。
 */
export const SURFACE_POLY_SPLIT_SELECTION = Object.freeze({
  label: '多重曲面面/边',
  min: 1,
  action: '分割',
  subObjects: Object.freeze({
    kinds: Object.freeze(['poly-face', 'poly-edge']),
    min: 1,
    label: '多重曲面面/边',
    action: '分割',
    required: true,
  }),
})

/**
 * 边圆角的选择计划（P269）：多重曲面的**边**，一条或多条。
 *
 * `required: true` 让命令一进入就切到子对象档（只给「边」chip）：圆角必须
 * 知道"圆哪条边"，预选整对象没有意义。面/对象混选在动作层拒绝（一次只处理
 * 1 个多重曲面的边）。
 */
export const SURFACE_POLY_FILLET_SELECTION = Object.freeze({
  label: '多重曲面边',
  min: 1,
  action: '圆角',
  subObjects: Object.freeze({
    kinds: Object.freeze(['poly-edge']),
    min: 1,
    label: '多重曲面边',
    action: '圆角',
    required: true,
  }),
})

/** 边混接的选择计划（P305）：多重曲面的边，一条或多条。 */
export const SURFACE_POLY_BLEND_SELECTION = Object.freeze({
  label: '多重曲面边',
  min: 1,
  action: '混接',
  subObjects: Object.freeze({
    kinds: Object.freeze(['poly-edge']),
    min: 1,
    label: '多重曲面边',
    action: '混接',
    required: true,
  }),
})

/**
 * 面混接的选择计划（P305）：同一个自由边界环上的**两条**开放边界边。
 *
 * `min: 2` 让进入命令时就必须有两条边；动作层再判"恰好 2 条且同一个对象"，
 * 多选/少选都明确拒绝（面混接面必须由一整圈边界围成）。
 */
export const SURFACE_POLY_BLEND_SURFACE_SELECTION = Object.freeze({
  label: '多重曲面边界边',
  min: 2,
  max: 2,
  action: '混接曲面',
  subObjects: Object.freeze({
    kinds: Object.freeze(['poly-edge']),
    min: 2,
    max: 2,
    label: '多重曲面边界边',
    action: '混接曲面',
    required: true,
  }),
})

/**
 * 面级反修剪的选择计划（P307）：多重曲面的**面**，恰好 1 张。
 *
 * `required: true` 让命令一进入就切到子对象档（只给「面」chip）：反修剪必须
 * 知道"去哪个面的修剪边界"，预选整对象没有意义。动作层再判"恰好 1 张面、
 * 同一个多重曲面"，多张面/多对象给可操作错误（一次一条 undo）。
 */
export const SURFACE_POLY_UNTRI_M_SELECTION = Object.freeze({
  label: '多重曲面面',
  min: 1,
  action: '反修剪',
  subObjects: Object.freeze({
    kinds: Object.freeze(['poly-face']),
    min: 1,
    label: '多重曲面面',
    action: '反修剪',
    required: true,
  }),
})

/** 重建多重曲面的对象选择计划：≥1 个多重曲面。 */
export const SURFACE_POLY_REBUILD_SELECTION = Object.freeze({
  label: '多重曲面',
  kinds: Object.freeze(['polysurface']),
  min: 1,
  action: '重建',
})

/**
 * 能力阻塞原因（P266 的面级 B-rep 三项）。
 *
 * 与 {@link surfaceNativeBlockedReason} 分开：那一条说的是"wasm 不支持、切
 * native 可解"，而这三项在 K3 native 上也还是 false（B-rep 编辑未绑定），
 * 文案必须把两条都说出来，否则用户会切到 native 再撞一次墙。
 */
export function surfaceNativeBrepBlockedReason(feature, label, detail) {
  return (
    `${label}需要原生 OCCT 的 B-rep 编辑能力 ${feature}（后端未绑定该功能）：` +
    'wasm 能力表为 false，K3 native 的 brep 也未绑定；' +
    `本版本只登记能力表与命令禁用原因，不伪造结果。${detail}`
  )
}

/**
 * 面子对象选择计划（ExtractSrf / 清除面颜色共用）：
 * `subObjects.required` 让命令一进入就切到「面」档，点对象不会被误当成输入。
 */
export const SURFACE_POLY_FACE_SELECTION = Object.freeze({
  label: '多重曲面面',
  min: 1,
  action: '提取面',
  subObjects: Object.freeze({
    kinds: Object.freeze(['poly-face']),
    min: 1,
    label: '多重曲面面',
    action: '提取面',
    required: true,
  }),
})

/** Explode 的对象选择计划：≥1 个多重曲面。 */
export const SURFACE_EXPLODE_SELECTION = Object.freeze({
  label: '多重曲面',
  kinds: Object.freeze(['polysurface']),
  min: 1,
  action: '炸开',
})

/**
 * 面命令的基础闸门：ExtractSrf/Explode 需要内核（restore + 逐面捕获）。
 * 清颜色只改文档样式，不要求内核就绪。
 */
function polySurfaceFaceBaseReason(geoState, kernelState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  if (kernelState !== undefined && kernelState?.kernel?.ready !== true) {
    const message = kernelState?.kernel?.message
    return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
  }
  return null
}

/**
 * 面级分割为什么不可用（P266）；可用时返回 null。
 *
 * 只判"能不能开工"（忙/内核/文档），与 ExtractSrf 同一口径；"选的面/边够不够、
 * 分不分得开"由动作层用纯函数判（`splitFaceGroupsByFace` / `splitFaceGroupsByEdges`），
 * 因为那些结论要在拿到选中子对象后才知道。
 */
export function surfaceSplitReason(geoState, kernelState) {
  return polySurfaceFaceBaseReason(geoState, kernelState)
}

/**
 * 重建多重曲面为什么不可用（P266）；可用时返回 null。
 *
 * 重建要内核 restore + capture：内核没就绪时按钮禁用并给原因；选择是否恰好
 * 是多重曲面由动作层复核（selection 计划只允许 polysurface）。
 */
export function surfacePolyRebuildReason(geoState, kernelState) {
  return polySurfaceFaceBaseReason(geoState, kernelState)
}

/**
 * 边圆角为什么不可用（P269）；可用时返回 null。
 *
 * 判两件事：文档可编辑（忙/未加载）与**原生能力**。边圆角不是 wasm 能力，
 * `brepFillet` 恒为 native-only；`nativeState` 是 `brepSession.state()` 的
 * 原生能力快照（`nativeStatus` 字段），`null` 表示还没查完——此时禁用并显示
 * "正在读取…"，不假装可用。文案必须带 `brepFillet`：P266 的禁用断言按
 * 能力项名定位，换实现不能改变"为什么点不了"。
 */
export function surfacePolyFilletReason(geoState, kernelState, nativeState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const native = nativeState?.nativeStatus ?? nativeState ?? null
  if (native === null || native === undefined) {
    return '正在读取原生 B-rep 边圆角能力（brepFillet；首次查询可能启动 sidecar）…'
  }
  if (native.available !== true || native.brepFillet !== true) {
    const detail =
      typeof native.reason === 'string' && native.reason.trim() !== ''
        ? native.reason.trim()
        : '原生 sidecar 不可用（原因未知）。'
    return (
      '边圆角（FilletEdge）需要原生 OCCT 能力 brepFillet（wasm 后端恒为 false，' +
      `只有 sidecar 握手声明 filletBrepEdges 才可用）；当前不可用：${detail}`
    )
  }
  return null
}

/**
 * 边混接为什么不可用（P305）；可用时返回 null。
 *
 * 与 `surfacePolyFilletReason` 同口径：文档可编辑 + 原生能力 `brepBlend`
 * （握手 `blendBrepEdges`）。没查过原生状态时禁用并显示"正在读取…"。
 */
export function surfacePolyBlendReason(geoState, kernelState, nativeState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const native = nativeState?.nativeStatus ?? nativeState ?? null
  if (native === null || native === undefined) {
    return '正在读取原生 B-rep 边混接能力（brepBlend；首次查询可能启动 sidecar）…'
  }
  if (native.available !== true || native.brepBlend !== true) {
    const detail =
      typeof native.reason === 'string' && native.reason.trim() !== ''
        ? native.reason.trim()
        : '原生 sidecar 不可用（原因未知）。'
    return (
      '边混接（BlendEdge）需要原生 OCCT 能力 brepBlend（wasm 后端恒为 false，' +
      `只有 sidecar 握手声明 blendBrepEdges 才可用）；当前不可用：${detail}`
    )
  }
  return null
}

/**
 * 面混接为什么不可用（P305）；可用时返回 null。
 *
 * 原生能力项是 `surfaceBlend`（握手 `blendBrepSurfaces`）；选择是否恰好两条
 * 同一个自由边界环的边由动作层判。
 */
export function surfaceBlendReason(geoState, kernelState, nativeState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const native = nativeState?.nativeStatus ?? nativeState ?? null
  if (native === null || native === undefined) {
    return '正在读取原生曲面混接能力（surfaceBlend；首次查询可能启动 sidecar）…'
  }
  if (native.available !== true || native.surfaceBlend !== true) {
    const detail =
      typeof native.reason === 'string' && native.reason.trim() !== ''
        ? native.reason.trim()
        : '原生 sidecar 不可用（原因未知）。'
    return (
      '混接曲面（Surface Blend）需要原生 OCCT 能力 surfaceBlend（wasm 后端恒为 false，' +
      `只有 sidecar 握手声明 blendBrepSurfaces 才可用）；当前不可用：${detail}`
    )
  }
  return null
}

/**
 * 面级反修剪为什么不可用（P307）；可用时返回 null。
 *
 * 与边圆角同一判据：文档可编辑 + **原生能力** `brepUntrim`（由 sidecar 握手
 * `untrimBrepFace` 推导）。wasm 后端恒为 false；`nativeState` 为 null 表示
 * 能力还没查完——禁用并说"正在读取"，不假装可用。选择是否恰好是 1 张面由
 * 动作层复核（选择计划只允许 poly-face）。
 */
export function surfacePolyUntrimReason(geoState, kernelState, nativeState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const native = nativeState?.nativeStatus ?? nativeState ?? null
  if (native === null || native === undefined) {
    return '正在读取原生 B-rep 面级反修剪能力（brepUntrim；首次查询可能启动 sidecar）…'
  }
  if (native.available !== true || native.brepUntrim !== true) {
    const detail =
      typeof native.reason === 'string' && native.reason.trim() !== ''
        ? native.reason.trim()
        : '原生 sidecar 不可用（原因未知）。'
    return (
      '面级反修剪（Untrim 面）需要原生 OCCT 能力 brepUntrim（wasm 后端恒为 false，' +
      `只有 sidecar 握手声明 untrimBrepFace 才可用）；当前不可用：${detail}`
    )
  }
  return null
}

/**
 * 多重曲面命令为什么不可用（P259）；可用时返回 null。
 *
 * 与 Join 的区别：允许 1 个曲面；且明确拒绝"已经是多重曲面"的对象——它本来就
 * 是持久化 BRep，再捕获一次只会产生重复对象。
 */
export function surfacePolySurfaceReason(geoState, kernelState) {
  const base = surfaceHistoryBaseReason(geoState, kernelState)
  if (base !== null) return base
  const { surfaces, cutters, others, missing } = surfaceHistorySelection(geoState)
  if (missing.length > 0) return '选中的对象已不存在，请重新选择。'
  if (others.length > 0) {
    const first = others[0]
    if (first?.kind === 'polysurface') {
      return `选中的 ${String(first.id)} 已经是多重曲面（持久化 BRep 快照），不需要再捕获。`
    }
    return `只接受曲面；选中的 ${String(first?.id)} 是 ${String(first?.kind)}。`
  }
  if (surfaces.length === 0) {
    return '先选中至少 1 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面/修剪/缝合/偏移/壳），再生成多重曲面。'
  }
  if (cutters.length > 0) {
    return `多重曲面命令只接受曲面；当前选择里还有 ${cutters.length} 条曲线，请取消选择曲线后重试。`
  }
  return null
}

/**
 * 文档快照 `{codec, dataBase64}` 的形状复核（与服务端同一口径：没有 codec 不猜）。
 */
function isBrepSnapshot(value) {
  return (
    isRecord(value) &&
    typeof value.codec === 'string' &&
    value.codec !== '' &&
    typeof value.dataBase64 === 'string' &&
    value.dataBase64 !== ''
  )
}

/** 构造 `polysurface` 创建 payload：来源历史 + 内核快照（P259）。
 *
 * 快照来自 `POST /api/solid/brep/snapshot`，已经是服务端编码好的
 * `brep{codec, dataBase64}/topology/mesh/area/bounds/valid`；这里只做**形状**复核，避免把
 * 缺字段的响应带进文档（真正校验仍由服务端写闸门做）。
 */
export function buildPolySurfacePayload(sourceIds, snapshot) {
  if (!Array.isArray(sourceIds) || sourceIds.length === 0) {
    return fail('多重曲面至少需要 1 个来源曲面。', 'surface-edit-invalid')
  }
  const sources = []
  for (const id of sourceIds) {
    if (typeof id !== 'string' || id === '') {
      return fail('多重曲面来源必须是非空曲面 id。', 'surface-edit-invalid')
    }
    if (sources.includes(id)) {
      return fail(`多重曲面来源不能重复（${id} 出现了两次）。`, 'surface-edit-invalid')
    }
    sources.push(id)
  }
  if (!isRecord(snapshot)) {
    return fail('多重曲面需要内核快照（brep/topology/mesh）。', 'surface-edit-invalid')
  }
  if (!isBrepSnapshot(snapshot.brep)) {
    return fail('内核快照缺少 brep{codec, dataBase64}；无法持久化精确 B-Rep。', 'surface-edit-invalid')
  }
  if (!isRecord(snapshot.topology) || !Array.isArray(snapshot.topology.faces)) {
    return fail('内核快照缺少 topology.faces。', 'surface-edit-invalid')
  }
  if (!isRecord(snapshot.mesh) || typeof snapshot.mesh.positionsBase64 !== 'string') {
    return fail('内核快照缺少显示网格（mesh.positionsBase64）。', 'surface-edit-invalid')
  }
  if (typeof snapshot.area !== 'number' || !Number.isFinite(snapshot.area)) {
    return fail('内核快照缺少有限面积 area。', 'surface-edit-invalid')
  }
  if (!isRecord(snapshot.bounds) || !Array.isArray(snapshot.bounds.min) || !Array.isArray(snapshot.bounds.max)) {
    return fail('内核快照缺少包围盒 bounds。', 'surface-edit-invalid')
  }
  return {
    ok: true,
    payload: {
      kind: 'polysurface',
      sources,
      brep: snapshot.brep,
      topology: snapshot.topology,
      mesh: snapshot.mesh,
      area: snapshot.area,
      bounds: snapshot.bounds,
      valid: snapshot.valid === true,
    },
  }
}

/**
 * 「按曲线修剪…」的选择计划（P254/C2）：**两组**有序输入。
 *
 * 第一组 = 恰好 1 个被修剪曲面，第二组 = ≥1 条闭合切割曲线。预选已同时
 * 具备两者时直接开对话框（预选优先）；否则先选曲面、Enter，再选切割曲线、
 * Enter（Esc 回退上一组）。
 */
export const SURFACE_TRIM_CURVE_SELECTION = Object.freeze([
  Object.freeze({
    label: '被修剪曲面',
    kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS]),
    min: 1,
    max: 1,
    action: '按曲线修剪',
  }),
  Object.freeze({
    label: '闭合边界曲线',
    kinds: TRIM_CUTTER_KINDS,
    min: 1,
    action: '按曲线修剪',
    check: (state, object) =>
      isClosedCurveObject(object)
        ? null
        : `选中的 ${object.id} 不是闭合曲线：只接受提示为圆/椭圆的曲线，或 closed:true 的折线/样条。`,
  }),
])

/** 偏移曲面选择计划：恰好 1 个曲面或多重曲面。 */
export const SURFACE_OFFSET_SELECTION = Object.freeze({
  label: '曲面或多重曲面',
  kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS, 'polysurface']),
  min: 1,
  max: 1,
  action: '偏移曲面',
})

/** 壳曲面选择计划：恰好 1 个曲面或多重曲面。 */
export const SURFACE_SHELL_SELECTION = Object.freeze({
  label: '曲面或多重曲面',
  kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS, 'polysurface']),
  min: 1,
  max: 1,
  action: '壳曲面',
})

/** 单张曲面编辑选择计划（翻转方向 / 接缝检查）：恰好 1 个基础/历史曲面。 */
export const SURFACE_SINGLE_SELECTION = Object.freeze({
  label: '曲面',
  kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS]),
  min: 1,
  max: 1,
  action: '编辑曲面',
})

/** 重建曲面选择计划：≥1 个基础/历史曲面。 */
export const SURFACE_REBUILD_SELECTION = Object.freeze({
  label: '曲面',
  kinds: Object.freeze([...GEO_KERNEL_SURFACE_KINDS]),
  min: 1,
  action: '重建曲面',
})

/** EdgeSrf 选择计划：2–4 条开放边界曲线。 */
export const SURFACE_EDGE_SELECTION = Object.freeze({
  label: '边界曲线（2–4 条开放曲线）',
  kinds: GEO_CURVE_KINDS,
  min: 2,
  max: 4,
  action: '边缘建面',
  check: (state, object) =>
    isClosedCurveObject(object)
      ? `边界 ${object.id} 是闭合曲线；EdgeSrf 只接受开放边（圆/闭合折线请改用「平面面」）。`
      : null,
})

/** NetworkSrf 选择计划：2–4 条开放曲线。 */
export const SURFACE_NETWORK_SELECTION = Object.freeze({
  label: '曲线网边界（2–4 条开放曲线）',
  kinds: GEO_CURVE_KINDS,
  min: 2,
  max: 4,
  action: '网格曲面',
  check: (state, object) =>
    isClosedCurveObject(object)
      ? `曲线 ${object.id} 是闭合曲线；曲线网只接受开放曲线（闭合边界请用「平面面」或「按曲线修剪」）。`
      : null,
})

/** MatchSrf 选择计划：两步有序（第 1 步源 NURBS 控制网面，第 2 步目标 NURBS 控制网面）。 */
export const SURFACE_MATCH_SELECTION = Object.freeze([
  Object.freeze({
    label: '被修改的源 NURBS 曲面',
    kinds: Object.freeze(['nurbs-surface']),
    min: 1,
    max: 1,
    action: '匹配曲面',
  }),
  Object.freeze({
    label: '目标 NURBS 曲面',
    kinds: Object.freeze(['nurbs-surface']),
    min: 1,
    max: 1,
    action: '匹配曲面',
  }),
])

/* ─────────────────────── Phase 3：Sweep2 / ExtendSrf ─────────────────────── */

export const SURFACE_SWEEP2_COMMAND_ID = 'cad3d.surface.sweep2'
export const SURFACE_EXTEND_COMMAND_ID = 'cad3d.surface.extend'
export const SURFACE_EXTEND_SIDES = Object.freeze(['u0', 'u1', 'v0', 'v1'])
export const SURFACE_EXTEND_KINDS = Object.freeze(['extrude-surface', 'nurbs-surface'])

/** 双轨扫掠选择计划：第 1 步 2 条开放轨道，第 2 步 1–2 条横截面曲线（开放/闭合均可）。 */
export const SURFACE_SWEEP2_SELECTION = Object.freeze([
  Object.freeze({
    label: '两条轨道曲线（开放曲线）',
    kinds: GEO_CURVE_KINDS,
    min: 2,
    max: 2,
    action: '双轨扫掠',
    check: (_state, object) =>
      isClosedCurveObject(object)
        ? `轨道 ${object.id} 是闭合曲线；双轨扫掠的两条轨道必须是开放曲线。`
        : null,
  }),
  Object.freeze({
    label: '横截面曲线（1–2 条）',
    kinds: GEO_CURVE_KINDS,
    min: 1,
    max: 2,
    action: '双轨扫掠',
  }),
])

/** 延伸曲面选择计划：恰好 1 个拉伸面或 NURBS 控制网面。 */
export const SURFACE_EXTEND_SELECTION = Object.freeze({
  label: '拉伸面或 NURBS 曲面',
  kinds: SURFACE_EXTEND_KINDS,
  min: 1,
  max: 1,
  action: '延伸曲面',
})

function dist3(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale3(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2])
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : null
}

/** 按弧长均匀重采样开放折线到指定顶点数（至少 2 点）。 */
export function sampleOpenCurveByArcLength(points, count = 17) {
  if (!Array.isArray(points) || points.length < 2 || count < 2) return null
  const cum = [0]
  for (let i = 1; i < points.length; i += 1) {
    cum.push(cum[i - 1] + dist3(points[i - 1], points[i]))
  }
  const total = cum[cum.length - 1]
  if (!(total > 1e-12)) return null
  const out = []
  let seg = 0
  for (let k = 0; k < count; k += 1) {
    const target = (total * k) / (count - 1)
    while (seg + 1 < cum.length - 1 && cum[seg + 1] < target) seg += 1
    const len = cum[seg + 1] - cum[seg]
    const alpha = len > 1e-12 ? Math.min(1, Math.max(0, (target - cum[seg]) / len)) : 0
    const p0 = points[seg]
    const p1 = points[seg + 1]
    out.push([
      p0[0] + (p1[0] - p0[0]) * alpha,
      p0[1] + (p1[1] - p0[1]) * alpha,
      p0[2] + (p1[2] - p0[2]) * alpha,
    ])
  }
  return out
}

function rotateVectorAlign(v, uFrom, uTo) {
  const dot = Math.max(-1, Math.min(1, dot3(uFrom, uTo)))
  if (dot > 1 - 1e-12) return v
  if (dot < -1 + 1e-12) {
    let ortho = normalize3(cross3(uFrom, [0, 0, 1]))
    if (ortho === null) ortho = normalize3(cross3(uFrom, [1, 0, 0]))
    if (ortho === null) return scale3(v, -1)
    // 180 deg rotation around ortho: 2*(v·ortho)*ortho - v
    return sub3(scale3(ortho, 2 * dot3(v, ortho)), v)
  }
  const k = normalize3(cross3(uFrom, uTo))
  if (k === null) return v
  const angle = Math.acos(dot)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const kCrossV = cross3(k, v)
  const kDotV = dot3(k, v)
  return add3(
    add3(scale3(v, cos), scale3(kCrossV, sin)),
    scale3(k, kDotV * (1 - cos)),
  )
}

function mapCurveBetweenPoints(points, srcA, srcB, dstA, dstB) {
  const srcSpan = sub3(srcB, srcA)
  const dstSpan = sub3(dstB, dstA)
  const srcLen = Math.hypot(srcSpan[0], srcSpan[1], srcSpan[2])
  const dstLen = Math.hypot(dstSpan[0], dstSpan[1], dstSpan[2])
  const uFrom = normalize3(srcSpan)
  const uTo = normalize3(dstSpan)
  const ratio = srcLen > 1e-9 && dstLen > 1e-9 ? dstLen / srcLen : 1
  return points.map((pt) => {
    const rel = sub3(pt, srcA)
    const rotated = uFrom && uTo ? rotateVectorAlign(rel, uFrom, uTo) : rel
    return add3(dstA, scale3(rotated, ratio))
  })
}

/**
 * 双轨扫掠纯几何构造器（Sweep2）：2 条开放轨道 + 1–2 条横截面 → 内核 GeoSurfaceSpec。
 *
 * - 闭合轮廓（1 条）：沿两条轨道弧长等距采样 17 个截面站，生成 `{kind:'loft', sections}`；
 * - 开放截面（1 条或 2 条）：首尾衔接生成 4 边闭环，构造 `{kind:'patch', boundaries}`。
 */
export function buildSweep2KernelSpec(rail1Points, rail2Points, sectionEntries, options = {}) {
  if (!Array.isArray(rail1Points) || rail1Points.length < 2) {
    return createFail('双轨扫掠第 1 条轨道至少需要 2 个顶点。')
  }
  if (!Array.isArray(rail2Points) || rail2Points.length < 2) {
    return createFail('双轨扫掠第 2 条轨道至少需要 2 个顶点。')
  }
  if (!Array.isArray(sectionEntries) || sectionEntries.length < 1 || sectionEntries.length > 2) {
    return createFail('双轨扫掠需要 1–2 条横截面曲线。')
  }
  const stationCount = 17
  const r1 = sampleOpenCurveByArcLength(rail1Points, stationCount)
  const rawR2 = options.reverseRail2 === true ? [...rail2Points].reverse() : rail2Points
  const r2 = sampleOpenCurveByArcLength(rawR2, stationCount)
  if (r1 === null || r2 === null) {
    return createFail('双轨扫掠轨道长度为零，无法重采样截面站。')
  }

  if (sectionEntries.length === 2) {
    const s0 = sectionEntries[0]
    const s1 = sectionEntries[1]
    if (s0?.closed === true || s1?.closed === true) {
      return createFail('双截面双轨扫掠当前仅支持开放截面桥接；闭合轮廓请只选 1 条截面。')
    }
    if (!Array.isArray(s0?.points) || s0.points.length < 2 || !Array.isArray(s1?.points) || s1.points.length < 2) {
      return createFail('双轨扫掠的截面至少需要 2 个顶点。')
    }
    const orientTo = (pts, pStart, pEnd) => {
      const fwd = dist3(pts[0], pStart) + dist3(pts[pts.length - 1], pEnd)
      const rev = dist3(pts[pts.length - 1], pStart) + dist3(pts[0], pEnd)
      return rev < fwd ? [...pts].reverse() : [...pts]
    }
    const startSec = orientTo(s0.points, r1[0], r2[0])
    const endSec = orientTo(s1.points, r1[r1.length - 1], r2[r2.length - 1])
    return {
      ok: true,
      spec: {
        kind: 'patch',
        boundaries: [r1, endSec, [...r2].reverse(), [...startSec].reverse()],
      },
      closedProfile: false,
      stationCount,
    }
  }

  const sec = sectionEntries[0]
  if (!sec || !Array.isArray(sec.points) || sec.points.length < 2) {
    return createFail('双轨扫掠截面至少需要 2 个顶点。')
  }
  if (sec.closed === true) {
    if (sec.points.length < 3) return createFail('闭合扫掠截面至少需要 3 个顶点。')
    // 找截面上最接近两条轨道起点的锚点，建局部相似变换沿双轨放样。
    let idxA = 0
    let idxB = 0
    let bestA = Infinity
    let bestB = Infinity
    for (let i = 0; i < sec.points.length; i += 1) {
      const dA = dist3(sec.points[i], r1[0])
      const dB = dist3(sec.points[i], r2[0])
      if (dA < bestA) { bestA = dA; idxA = i }
      if (dB < bestB) { bestB = dB; idxB = i }
    }
    if (idxA === idxB) {
      idxB = (idxA + Math.floor(sec.points.length / 2)) % sec.points.length
    }
    const srcA = sec.points[idxA]
    const srcB = sec.points[idxB]
    const sections = []
    for (let k = 0; k < stationCount; k += 1) {
      sections.push(mapCurveBetweenPoints(sec.points, srcA, srcB, r1[k], r2[k]))
    }
    return {
      ok: true,
      spec: { kind: 'loft', sections },
      closedProfile: true,
      stationCount,
    }
  }

  // 1 条开放截面：首尾映射成起止边界并用 4 边 patch 生成光顺桥接面。
  const fwd = dist3(sec.points[0], r1[0]) + dist3(sec.points[sec.points.length - 1], r2[0])
  const rev = dist3(sec.points[sec.points.length - 1], r1[0]) + dist3(sec.points[0], r2[0])
  const oriented = rev < fwd ? [...sec.points].reverse() : [...sec.points]
  const srcA = oriented[0]
  const srcB = oriented[oriented.length - 1]
  const startSec = mapCurveBetweenPoints(oriented, srcA, srcB, r1[0], r2[0])
  const endSec = mapCurveBetweenPoints(oriented, srcA, srcB, r1[r1.length - 1], r2[r2.length - 1])
  return {
    ok: true,
    spec: {
      kind: 'patch',
      boundaries: [r1, endSec, [...r2].reverse(), [...startSec].reverse()],
    },
    closedProfile: false,
    stationCount,
  }
}

/** 从当前 geoState 解析双轨扫掠的输入（2 开放轨道 + 1–2 横截面）。 */
export function resolveSweep2Spec(geoState, options = {}) {
  const { ids, objects, missing } = selectedCurveObjects(geoState)
  if (missing.length > 0) return createFail('选中的曲线已不存在，请重新选择。')
  if (ids.length < 3 || ids.length > 4) {
    return createFail(`双轨扫掠需要 2 条开放轨道 + 1–2 条横截面曲线（当前 ${ids.length} 条）。`)
  }
  const document = geoState?.document
  for (const object of objects) {
    if (!GEO_CURVE_KINDS.includes(object.kind)) {
      return createFail(`双轨扫掠只接受曲线；选中的 ${String(object.id)} 是 ${String(object.kind)}。`)
    }
  }
  // 先挑出 2 条轨道（优先取开放曲线的前两条；若同时有闭合曲线，闭合曲线自然归截面）。
  const openCurves = []
  const closedCurves = []
  for (const object of objects) {
    const poly = closedPolygonOf(document, object)
    if (poly !== null) closedCurves.push({ object, closed: true, points: poly })
    else {
      const pts = openWirePointsOf(document, object)
      if (pts === null) return createFail(`曲线 ${String(object.id)} 解析不出至少 2 个顶点。`)
      openCurves.push({ object, closed: false, points: pts })
    }
  }
  if (openCurves.length < 2) {
    return createFail(`双轨扫掠需要至少 2 条开放轨道曲线（当前仅 ${openCurves.length} 条开放曲线）。`)
  }
  const rails = openCurves.slice(0, 2)
  const sections = [...openCurves.slice(2), ...closedCurves]
  const built = buildSweep2KernelSpec(rails[0].points, rails[1].points, sections, options)
  if (!built.ok) return built
  return {
    ok: true,
    spec: built.spec,
    closedProfile: built.closedProfile,
    rails: rails.map((entry) => entry.object),
    sections: sections.map((entry) => entry.object),
  }
}

/**
 * 延伸拉伸曲面（extrude-surface）：沿当前拉伸方向把长度增加 distance > 0（1 次 update / undo）。
 */
export function extendExtrudeSurfacePatch(object, distance) {
  if (!isRecord(object) || object.kind !== 'extrude-surface') {
    return fail('延伸拉伸面需要 extrude-surface 对象。', 'surface-edit-invalid')
  }
  if (typeof distance !== 'number' || !Number.isFinite(distance) || !(distance > 0)) {
    return fail('延伸距离必须是大于 0 的有限数（米）。', 'surface-edit-invalid')
  }
  const vec = object.vector
  if (!Array.isArray(vec) || vec.length !== 3 || !vec.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return fail('拉伸面缺少有效向量 vector，无法延伸。', 'surface-edit-invalid')
  }
  const len = Math.hypot(vec[0], vec[1], vec[2])
  if (!(len > 1e-12)) {
    return fail('拉伸面向量长度为零，无法确定延伸方向。', 'surface-edit-invalid')
  }
  const nextLen = len + distance
  const scale = nextLen / len
  return {
    ok: true,
    patch: { vector: [vec[0] * scale, vec[1] * scale, vec[2] * scale] },
    previousLength: len,
    nextLength: nextLen,
  }
}

/**
 * 延伸 NURBS 控制网边界（u0/u1/v0/v1）：沿边界外切方向平滑外推边界控制点行/列（1 次 update / undo）。
 */
export function extendNurbsSurfacePatch(object, side, distance) {
  if (!isNurbsSurfaceObject(object)) {
    return fail('延伸控制网边界需要 nurbs-surface 对象。', 'surface-edit-invalid')
  }
  if (!SURFACE_EXTEND_SIDES.includes(side)) {
    return fail(`边界必须为 ${SURFACE_EXTEND_SIDES.join(' / ')}（当前 ${String(side)}）。`, 'surface-edit-invalid')
  }
  if (typeof distance !== 'number' || !Number.isFinite(distance) || !(distance > 0)) {
    return fail('延伸距离必须是大于 0 的有限数（米）。', 'surface-edit-invalid')
  }
  const shape = poleGridShape(object.poles)
  if (shape === null || shape.rows < 2 || shape.columns < 2) {
    return fail('NURBS 曲面极点网至少需要 2×2 才能外推边界。', 'surface-edit-invalid')
  }
  const poles = object.poles.map((row) => row.map((pt) => [pt[0], pt[1], pt[2]]))
  if (side === 'u0' || side === 'u1') {
    const bIdx = side === 'u0' ? 0 : shape.rows - 1
    const iIdx = side === 'u0' ? 1 : shape.rows - 2
    for (let v = 0; v < shape.columns; v += 1) {
      const dir = normalize3(sub3(poles[bIdx][v], poles[iIdx][v]))
      if (dir === null) return fail(`边界 ${side} 存在重合控制点，无法外推切向。`, 'surface-edit-invalid')
      poles[bIdx][v] = add3(poles[bIdx][v], scale3(dir, distance))
    }
  } else {
    const bIdx = side === 'v0' ? 0 : shape.columns - 1
    const iIdx = side === 'v0' ? 1 : shape.columns - 2
    for (let u = 0; u < shape.rows; u += 1) {
      const dir = normalize3(sub3(poles[u][bIdx], poles[u][iIdx]))
      if (dir === null) return fail(`边界 ${side} 存在重合控制点，无法外推切向。`, 'surface-edit-invalid')
      poles[u][bIdx] = add3(poles[u][bIdx], scale3(dir, distance))
    }
  }
  return { ok: true, patch: { poles }, side, distance }
}

/**
 * 当前选择拆成"曲面 / 闭合边界 / 其它"三类（按选择顺序；缺失对象单列）。
 *
 * trim-curve 是唯一的混合选择命令：1 个曲面 + N 条闭合曲线。拆开后再判数量，
 * 用户能看到"哪一类选错了"而不是一句"选择无效"。
 */
export function surfaceHistorySelection(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  const surfaces = []
  const cutters = []
  const others = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) {
      missing.push(String(id))
    } else if (isGeneratedSurfaceObject(object)) {
      surfaces.push(object)
    } else if (isClosedCurveObject(object)) {
      cutters.push(object)
    } else {
      others.push(object)
    }
  }
  return { surfaces, cutters, others, missing }
}

/**
 * 历史编辑命令为什么不可用；可用时返回 null。
 *
 * - `join`：≥2 个曲面（写 joined-surface，保留来源历史）；
 * - `trim-curve`：恰好 1 个曲面 + ≥1 条闭合曲线（写 trimmed-surface）；
 * - `untrim`：恰好 1 个 trimmed-surface（删除修剪历史，恢复来源）。
 *
 * 与 `surfaceEditReason` 共用前半段状态检查（忙/内核/文档），但选择规则不同：
 * 那两条命令只吃曲面，这里的 trim-curve 是混合选择。
 */
export function surfaceHistoryReason(geoState, kernelState, mode) {
  if (kernelState?.busy === true) return '正在执行三维操作，请稍候。'
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (kernelState?.kernel?.ready !== true) {
    const message = kernelState?.kernel?.message
    return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
  }
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const { surfaces, cutters, others, missing } = surfaceHistorySelection(geoState)
  if (missing.length > 0) return '选中的对象已不存在，请重新选择。'
  if (mode === 'untrim') {
    const all = [...surfaces, ...cutters, ...others]
    if (all.length === 0) return '先选中 1 个修剪面（trimmed-surface），再恢复修剪。'
    if (all.length !== 1) {
      return `恢复修剪需要恰好 1 个修剪面（当前选中 ${all.length} 个对象）。`
    }
    const [target] = all
    if (target.kind !== 'trimmed-surface') {
      return `恢复修剪只接受修剪面（trimmed-surface）；选中的 ${String(target.id)} 是 ${String(target.kind)}。`
    }
    return null
  }
  if (others.length > 0) {
    return `只接受曲面或闭合边界曲线；选中的 ${String(others[0].id)} 是 ${String(others[0].kind)}。`
  }
  if (mode === 'join') {
    if (surfaces.length === 0) return '先选中至少 2 个曲面，再连接（保留来源历史）。'
    if (surfaces.length < 2) {
      return `连接至少需要 2 个曲面（当前选中 ${surfaces.length} 个）；单张面请直接使用原曲面。`
    }
    if (cutters.length > 0) {
      return `连接只接受曲面；当前选择里还有 ${cutters.length} 条曲线，请取消选择曲线后重试。`
    }
    return null
  }
  // trim-curve
  if (surfaces.length === 0 && cutters.length === 0) {
    return '先选中 1 个曲面 + 至少 1 条闭合边界曲线（圆/椭圆/闭合多段线/闭合样条）。'
  }
  if (surfaces.length === 0) {
    return '按曲线修剪需要 1 个被修剪的曲面；当前只选中了边界曲线。'
  }
  if (surfaces.length > 1) {
    return `按曲线修剪需要恰好 1 个曲面（当前选中 ${surfaces.length} 个）。`
  }
  if (cutters.length === 0) {
    return '按曲线修剪需要至少 1 条闭合边界曲线（圆/椭圆/闭合多段线/闭合样条）。'
  }
  return null
}

/**
 * 当前选择里的闭合边界 → 多边形顶点（按选择顺序），并做客户端可判的预检。
 *
 * 内核按曲线修剪要求边界**闭合且共面**；这里提前把"非共面/退化"变成可操作
 * 原因（零请求零写入），而不是先写文档再让显示失败。平面判定与平面面命令同
 * 一口径（`boundaryPlanarity` + 文档容差）。
 */
export function resolveTrimCutterPolygons(geoState) {
  const document = geoState?.document
  const { cutters } = surfaceHistorySelection(geoState)
  if (cutters.length === 0) {
    return fail('按曲线修剪需要至少 1 条闭合边界曲线。', 'surface-edit-invalid')
  }
  const tolerance =
    Number.isFinite(document?.tolerance) && document.tolerance > 0 ? document.tolerance : 1e-6
  const limit = Math.max(tolerance, 1e-9)
  const polygons = []
  for (let index = 0; index < cutters.length; index += 1) {
    const cutter = cutters[index]
    const polygon = closedPolygonOf(document, cutter)
    if (polygon === null) {
      return fail(
        `修剪边界 ${String(cutter.id)} 不是闭合曲线：只接受 circle / ellipse，或 closed:true 的 polyline / spline。`,
        'surface-edit-invalid',
      )
    }
    if (!(polygonArea(polygon) > 1e-12)) {
      return fail(`修剪边界 ${String(cutter.id)} 面积退化，围不出可修剪的区域。`, 'surface-edit-invalid')
    }
    const planarity = boundaryPlanarity(polygon)
    if (planarity.planar !== true || planarity.deviation > limit) {
      return fail(
        `修剪边界 ${String(cutter.id)} 不共面（最大偏差 ${formatNumber(planarity.deviation, 6)} m）；` +
          '内核按曲线修剪要求边界落在同一平面上。',
        'surface-edit-invalid',
      )
    }
    polygons.push(polygon)
  }
  return { ok: true, polygons, cutterIds: cutters.map((cutter) => cutter.id) }
}

/**
 * `{kind:'trimmed-surface', source, cutters, keep}`（`POST /api/geo/objects`）。
 *
 * 本地拦注定 422 的形态（空 id、重复边界、把曲面自己当边界、保留侧拼错）；
 * 边界是否共面、是否与曲面相交由内核判，错误原文由命令层原样显示。
 */
export function buildTrimCurvePayload(surfaceId, cutterIds, keep) {
  if (typeof surfaceId !== 'string' || surfaceId === '') {
    return fail('按曲线修剪需要被修剪曲面的 id（sf-N）。', 'surface-edit-invalid')
  }
  if (!Array.isArray(cutterIds) || cutterIds.length === 0) {
    return fail('按曲线修剪至少需要 1 条闭合边界曲线。', 'surface-edit-invalid')
  }
  const cutters = []
  for (const id of cutterIds) {
    if (typeof id !== 'string' || id === '') {
      return fail('修剪边界必须是非空曲线 id。', 'surface-edit-invalid')
    }
    if (id === surfaceId) {
      return fail('修剪边界不能是被修剪曲面自己。', 'surface-edit-invalid')
    }
    if (cutters.includes(id)) {
      return fail(`修剪边界不能重复（${id} 出现了两次）。`, 'surface-edit-invalid')
    }
    cutters.push(id)
  }
  if (!SURFACE_TRIM_CURVE_KEEPS.includes(keep)) {
    return fail(
      `保留侧必须是 ${SURFACE_TRIM_CURVE_KEEPS.join(' / ')}（当前 ${String(keep)}）。`,
      'surface-edit-invalid',
    )
  }
  return { ok: true, payload: { kind: 'trimmed-surface', source: surfaceId, cutters, keep } }
}

/**
 * `{kind:'joined-surface', sources}`（`POST /api/geo/objects`）。
 *
 * Join 与 Sew 的区别：Join 写文档对象、保留 `sources` 历史、一条 undo；Sew
 * 只产生内核 `brep-N` 结果。这里只校验"≥2、不重复、非空"，能否接合由内核在
 * 显示/预览时如实报告（不承诺单壳）。
 */
export function buildJoinPayload(sourceIds) {
  if (!Array.isArray(sourceIds) || sourceIds.length === 0) {
    return fail('连接至少需要 2 个曲面。', 'surface-edit-invalid')
  }
  const sources = []
  for (const id of sourceIds) {
    if (typeof id !== 'string' || id === '') {
      return fail('连接来源必须是非空曲面 id。', 'surface-edit-invalid')
    }
    if (sources.includes(id)) {
      return fail(`连接来源不能重复（${id} 出现了两次）。`, 'surface-edit-invalid')
    }
    sources.push(id)
  }
  if (sources.length < 2) {
    return fail(`连接至少需要 2 个曲面（当前 ${sources.length} 个）。`, 'surface-edit-invalid')
  }
  return { ok: true, payload: { kind: 'joined-surface', sources } }
}

/**
 * 构造 `POST /api/solid/brep/sew` 的请求体。
 *
 * 本地先拦"不可能被内核接受"的形态（<2、重复、空 id、坏容差）；能不能缝成壳
 * 交给内核——这里不替内核猜结果。
 *
 * @param {readonly string[]} surfaceIds 内核 `surface-N`（不是文档 sf id）
 * @param {number} [tolerance] 缺省时不写字段（内核用 OCCT 默认 1e-6）
 */
export function buildSewPayload(surfaceIds, tolerance) {
  if (!Array.isArray(surfaceIds)) {
    return fail('缝合需要 surfaceIds 数组。', 'brep-invalid-parameter')
  }
  const ids = []
  for (const current of surfaceIds) {
    if (typeof current !== 'string' || current.trim() === '') {
      return fail('surfaceIds 必须是非空字符串（surface-N）。', 'brep-invalid-parameter')
    }
    if (ids.includes(current)) {
      return fail(`surfaceIds 不能重复（${current} 出现了两次）。`, 'brep-invalid-parameter')
    }
    ids.push(current)
  }
  if (ids.length < 2) {
    return fail(
      `缝合至少需要 2 个曲面（当前 ${ids.length} 个）。`,
      'brep-invalid-parameter',
    )
  }
  if (tolerance === undefined) return { ok: true, payload: { surfaceIds: ids } }
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
    return fail('缝合容差必须是大于 0 的有限数（米）。', 'brep-invalid-parameter')
  }
  return { ok: true, payload: { surfaceIds: ids, tolerance } }
}

/**
 * 由当前工作平面 + 偏移构造内核修剪平面：`origin = CPlane.origin + normal*offset`，
 * `normal = CPlane.normal`，保留侧原样。
 *
 * 用 `normalizeCPlane` 而不是直接读字段：CPlane 可能来自调试钩子/脚本的半成品，
 * 缺轴时回退到 World XY 比把 `undefined` 发给内核好；范围与枚举仍在这里拒。
 *
 * @param {object} cplane 当前工作平面（`activeCPlane` 或 `geo.cplane()`）
 * @param {number} offset 沿法向的偏移（米，−50..50）
 * @param {'positive'|'negative'} keepSide
 */
export function trimPlaneOf(cplane, offset, keepSide) {
  const plane = normalizeCPlane(cplane)
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    return fail('修剪平面偏移必须是有限数（米）。', 'brep-invalid-parameter')
  }
  if (Math.abs(offset) > SURFACE_TRIM_OFFSET_LIMIT) {
    return fail(
      `修剪平面偏移必须在 ±${SURFACE_TRIM_OFFSET_LIMIT} m 以内（当前 ${offset}）。`,
      'brep-invalid-parameter',
    )
  }
  if (!SURFACE_TRIM_KEEP_SIDES.includes(keepSide)) {
    return fail(
      `保留侧必须是 ${SURFACE_TRIM_KEEP_SIDES.join(' / ')}（当前 ${String(keepSide)}）。`,
      'brep-invalid-parameter',
    )
  }
  const origin = [0, 1, 2].map((axis) => plane.origin[axis] + plane.normal[axis] * offset)
  return {
    ok: true,
    plane: {
      origin,
      normal: [...plane.normal],
      keepSide,
    },
  }
}

/** 与其它命令表一致的失败播报：动作返回 `{ok:false,message}` 时原文透出。 */
function runAction(action, report, refresh) {
  return (async () => {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '曲面编辑失败。'
        report(message, 'error')
        return
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  })()
}

/**
 * S4 高级曲面编辑：选择规则与 payload（纯函数，命令/测试共用）。
 *
 * 与 S3 的 trim/join 共用“状态 → 选择 → payload”的层次：命令层只判
 * 忙/内核/文档/选择数量；几何可行性（能不能偏移/加厚/2 边建面）交给内核
 * 预览，失败时零写入。
 */
export const SURFACE_OFFSET_SRF_COMMAND_ID = 'cad3d.surface.offset-srf'
export const SURFACE_SHELL_COMMAND_ID = 'cad3d.surface.shell'
export const SURFACE_EDGE_SRF_COMMAND_ID = 'cad3d.surface.edge-srf'
export const SURFACE_FLIP_COMMAND_ID = 'cad3d.surface.flip'
export const SURFACE_REBUILD_COMMAND_ID = 'cad3d.surface.rebuild'
export const SURFACE_SEAM_COMMAND_ID = 'cad3d.surface.seam'
/** P259：把曲面/Join/Sew 的内核结果持久化成多重曲面文档对象。 */
export const SURFACE_POLYSURFACE_COMMAND_ID = 'cad3d.surface.polysurface'

/**
 * P274：曲线网建面（NetworkSrf）命令 id。
 *
 * `cad3d.surface.network` 是 P274 的真实入口（按 native 握手
 * `surfaceNetwork` 启用 / 禁用）；`network-srf` 是 P257 登记的旧 id，
 * p238/ribbon/p257 验收仍按它断言，因此保留为**始终禁用**的兼容入口，
 * 文案明确"已由新入口接管"，不再伪造第二个可点按钮。
 */
export const SURFACE_NETWORK_COMMAND_ID = 'cad3d.surface.network'
export const SURFACE_NETWORK_SRF_COMMAND_ID = 'cad3d.surface.network-srf'

/** NetworkSrf 的曲线数量：2–4 条（2 条截面放样 / 3–4 条闭环填充）。 */
export const SURFACE_NETWORK_MIN = 2
export const SURFACE_NETWORK_MAX = 4

/** EdgeSrf 的边界数量：内核 `patch` spec 支持 2–4 条。 */
export const SURFACE_EDGE_MIN = 2
export const SURFACE_EDGE_MAX = 4

/** 阻塞能力的稳定原因（能力表 false 时 UI 只显示它，不发请求）。 */
export function surfaceNativeBlockedReason(feature, label) {
  return (
    `${label}需要原生 OCCT 能力 ${feature}（当前 wasm 后端为 false）；` +
    '本版本只登记能力表/API 契约，不伪造结果。切到 native 并绑定该功能后再启用。'
  )
}

/** EdgeSrf 选择：2–4 条曲线（开放/闭合都行；闭合边界按首尾相接建面）。 */
export function surfaceEdgeSelection(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  const curves = []
  const others = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(String(id))
    else if (GEO_CURVE_KINDS.includes(object.kind)) curves.push(object)
    else others.push(object)
  }
  return { curves, others, missing }
}

/** EdgeSrf 为什么不可用；可用时返回 null。 */
export function surfaceEdgeReason(geoState, kernelState) {
  const base = surfaceHistoryBaseReason(geoState, kernelState)
  if (base !== null) return base
  const { curves, others, missing } = surfaceEdgeSelection(geoState)
  if (missing.length > 0) return '选中的对象已不存在，请重新选择。'
  if (others.length > 0) {
    return `边缘曲面只接受曲线边界；选中的 ${String(others[0].id)} 是 ${String(others[0].kind)}。`
  }
  if (curves.length < SURFACE_EDGE_MIN) {
    return `边缘曲面需要 2–4 条边界曲线（当前 ${curves.length} 条）。`
  }
  if (curves.length > SURFACE_EDGE_MAX) {
    return `边缘曲面最多 4 条边界曲线（当前 ${curves.length} 条）。`
  }
  return null
}

/**
 * NetworkSrf 选择：2–4 条曲线对象（开放/闭合都先收进来，闭合在 resolve 里拒绝）。
 *
 * 与 EdgeSrf 的选择分层一致：命令层只判数量/类型，几何合法性（闭合/采样点
 * 不足）在 `resolveNetworkSurfaceSpec` 里给可操作原因，零请求零写入。
 */
export function surfaceNetworkSelection(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  const curves = []
  const others = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(String(id))
    else if (GEO_CURVE_KINDS.includes(object.kind)) curves.push(object)
    else others.push(object)
  }
  return { curves, others, missing }
}

/**
 * NetworkSrf 为什么不可用；可用时返回 null。
 *
 * 与其它 native-only 能力的区别：它不看 wasm 内核 `kernel.ready`，只看
 * **原生 sidecar 实际声明的 networkSurface**（`nativeState.nativeStatus`
 * 来自 `GET /api/native/surface/status`）。没有 binary / 旧构建 / 握手未
 * 声明时禁用，`disabledReason` 带 `surfaceNetwork` 与 `native` 原文，命令
 * 不发请求、不伪造面。
 *
 * @param {object} geoState `geoSession.getState()`
 * @param {object} kernelState 实体会话快照（本命令不要求 wasm 内核就绪，保留参数与
 *   其它命令同签名）
 * @param {object|null} nativeState `{ nativeStatus }` 或 status 本身；null = 还没查完
 */
export function surfaceNetworkReason(geoState, kernelState, nativeState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  // kernelState 目前不参与判断：曲线网建面完全走原生 sidecar，wasm 内核
  // 是否 ready 与它无关；保留形参是为了命令工厂统一签名。
  void kernelState
  const native = nativeState?.nativeStatus ?? nativeState ?? null
  if (native === null || native === undefined) {
    return '正在读取原生曲线网建面能力（surfaceNetwork；首次查询可能启动 native sidecar）…'
  }
  if (native.available !== true || native.surfaceNetwork !== true) {
    const detail =
      typeof native.reason === 'string' && native.reason.trim() !== ''
        ? native.reason.trim()
        : 'native sidecar 未报告可用的 networkSurface 能力。'
    return (
      '曲线网建面（NetworkSrf）需要原生 OCCT 能力 surfaceNetwork（wasm 后端恒为 false，' +
      '只有 native sidecar 握手声明 networkSurface 才可用）；当前不可用：' +
      detail
    )
  }
  return null
}

/**
 * 当前选择 → 原生 `networkSurface` 请求体（2–4 条曲线）。
 *
 * 分组口径：4 条给 `uCount: 2` → 2×2 曲线网（两条 U + 两条 V）；3 条按 3 边
 * 单闭环填充；2 条按两张截面放样。曲线必须是开放曲线（闭合曲线自己围区域，
 * 与网络边界语义不同），且采样后至少 2 点。
 */
export function resolveNetworkSurfaceSpec(geoState) {
  const { curves, others, missing } = surfaceNetworkSelection(geoState)
  if (missing.length > 0) return fail('选中的对象已不存在，请重新选择。', 'surface-edit-invalid')
  if (others.length > 0) {
    return fail(
      `曲线网建面只接受曲线；选中的 ${String(others[0].id)} 是 ${String(others[0].kind)}。`,
      'surface-edit-invalid',
    )
  }
  if (curves.length < SURFACE_NETWORK_MIN || curves.length > SURFACE_NETWORK_MAX) {
    return fail(
      `曲线网建面需要 2–4 条曲线（当前 ${curves.length} 条）。`,
      'surface-edit-invalid',
    )
  }
  const document = geoState?.document
  const sampledCurves = []
  for (const curve of curves) {
    const sampled = sampleCurveObject(document, curve)
    if (!Array.isArray(sampled?.points) || sampled.points.length < 2) {
      return fail(`曲线 ${curve.id} 采样不足 2 点，无法建面。`, 'surface-edit-invalid')
    }
    if (sampled.closed === true) {
      return fail(
        `曲线 ${curve.id} 是闭合曲线；曲线网只接受开放曲线（闭合边界请用「平面面」或「按曲线修剪」）。`,
        'surface-edit-invalid',
      )
    }
    sampledCurves.push(sampled.points.map((point) => [point[0], point[1], point[2]]))
  }
  const spec = { curves: sampledCurves }
  if (curves.length === 4) spec.uCount = 2
  return { ok: true, spec, curves }
}

/**
 * 原生曲线网结果快照 → `polysurface` 创建 payload（P274）。
 *
 * `sources` 为空：这张面来自曲线，不是某个曲面对象的派生；几何真值以
 * `brep`（`{codec, dataBase64}`）为准（与 P259 的 BRep restore 同语义）。字段缺失/无效直接
 * 拒绝，不让半成品进文档。
 */
export function buildNetworkSurfacePayload(snapshot) {
  if (!isRecord(snapshot)) {
    return fail('曲线网建面需要原生快照（brep/topology/mesh）。', 'surface-edit-invalid')
  }
  if (!isBrepSnapshot(snapshot.brep)) {
    return fail('原生曲线网快照缺少 brep{codec, dataBase64}；无法持久化精确 B-Rep。', 'surface-edit-invalid')
  }
  if (!isRecord(snapshot.topology) || !Array.isArray(snapshot.topology.faces)) {
    return fail('原生曲线网快照缺少 topology.faces。', 'surface-edit-invalid')
  }
  if (!isRecord(snapshot.mesh) || typeof snapshot.mesh.positionsBase64 !== 'string') {
    return fail('原生曲线网快照缺少显示网格（mesh.positionsBase64）。', 'surface-edit-invalid')
  }
  if (typeof snapshot.area !== 'number' || !Number.isFinite(snapshot.area) || snapshot.area <= 0) {
    return fail('原生曲线网快照缺少有限正面积 area。', 'surface-edit-invalid')
  }
  if (!isRecord(snapshot.bounds) || !Array.isArray(snapshot.bounds.min) || !Array.isArray(snapshot.bounds.max)) {
    return fail('原生曲线网快照缺少包围盒 bounds。', 'surface-edit-invalid')
  }
  if (snapshot.valid !== true) {
    return fail('原生曲线网快照 valid 不为 true；不能把无效面写进文档。', 'surface-edit-invalid')
  }
  return {
    ok: true,
    payload: {
      kind: 'polysurface',
      sources: [],
      brep: snapshot.brep,
      topology: snapshot.topology,
      mesh: snapshot.mesh,
      area: snapshot.area,
      bounds: snapshot.bounds,
      valid: true,
    },
  }
}

/* ─────────────────────── 曲面匹配（P306 MatchSrf） ─────────────────────── */

/**
 * P306：曲面匹配命令 id。
 *
 * `cad3d.surface.match` 是真实入口（按 native 握手 `matchSurface` 启用/禁用）；
 * P257 登记的 `cad3d.surface.match-srf` 保持**始终禁用**（p257 验收按它断言
 * native 阻塞），文案指向新入口，不再伪造第二个可点按钮。
 */
export const SURFACE_MATCH_COMMAND_ID = 'cad3d.surface.match'
export const SURFACE_MATCH_LEGACY_COMMAND_ID = 'cad3d.surface.match-srf'

/** 四条自然边界等参边（未修剪 B 样条面没有任意裁剪边）。 */
export const SURFACE_MATCH_SIDES = Object.freeze(['v0', 'v1', 'u0', 'u1'])

/** 匹配连续级别；G2 只在两侧跨边界方向同规格时可精确做到。 */
export const SURFACE_MATCH_CONTINUITIES = Object.freeze(['G0', 'G1', 'G2'])

const SURFACE_MATCH_SIDE_LABELS = Object.freeze({
  v0: 'V=0 边',
  v1: 'V=1 边',
  u0: 'U=0 边',
  u1: 'U=1 边',
})

const SURFACE_MATCH_CONTINUITY_LABELS = Object.freeze({
  G0: 'G0 位置',
  G1: 'G1 切向',
  G2: 'G2 曲率',
})

/** 边/连续级别的中文标签（对话框 select 用；值仍是契约枚举）。 */
export function surfaceMatchSideLabel(side) {
  return SURFACE_MATCH_SIDE_LABELS[side] ?? String(side)
}

export function surfaceMatchContinuityLabel(continuity) {
  return SURFACE_MATCH_CONTINUITY_LABELS[continuity] ?? String(continuity)
}

/**
 * 匹配选择：恰好 2 个 `nurbs-surface`（第一个 = 被修改的源面，第二个 = 目标面）。
 *
 * 与 NetworkSrf 的选择分层一致：命令层只判数量/类型，几何规格（次数/极点是否
 * 同规格、能不能精确匹配）由 native sidecar 判定并返回可操作 422。
 */
export function surfaceMatchSelection(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  const surfaces = []
  const others = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(String(id))
    else if (isNurbsSurfaceObject(object)) surfaces.push(object)
    else others.push(object)
  }
  return { surfaces, others, missing }
}

/**
 * MatchSrf 为什么不可用；可用时返回 null。
 *
 * 与 NetworkSrf 同口径：只看原生 sidecar 实际声明的 `matchSurface`（不看 wasm
 * 内核）。没有 binary / 旧构建时禁用，`disabledReason` 带 `surfaceMatch` 与
 * native 原文，命令不发请求、不伪造匹配。
 */
export function surfaceMatchReason(geoState, kernelState, nativeState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  // kernelState 不参与判断：匹配完全走原生 sidecar，wasm 内核是否 ready
  // 与它无关；保留形参只为与其它命令工厂同签名。
  void kernelState
  const native = nativeState?.nativeStatus ?? nativeState ?? null
  if (native === null || native === undefined) {
    return '正在读取原生曲面匹配能力（surfaceMatch；首次查询可能启动 native sidecar）…'
  }
  if (native.available !== true || native.surfaceMatch !== true) {
    const detail =
      typeof native.reason === 'string' && native.reason.trim() !== ''
        ? native.reason.trim()
        : 'native sidecar 未报告可用的 matchSurface 能力。'
    return (
      '曲面匹配（MatchSrf）需要原生 OCCT 能力 surfaceMatch（wasm 后端恒为 false，' +
      '只有 native sidecar 握手声明 matchSurface 才可用）；当前不可用：' +
      detail
    )
  }
  return null
}

/**
 * 当前选择 + 选项 → 原生 `matchSurface` 请求体。
 *
 * 只支持**非有理 NURBS 控制网面**（`nurbs-surface`）：精确匹配依赖极点整行就是
 * 边界等参曲线的控制点；参数曲面（拉伸/旋转/放样…）没有可改的控制网，显式
 * 拒绝而不是把边界采样后拟合成一张"看起来匹配"的面。
 *
 * @param {object} geoState `geoSession.getState()`
 * @param {{continuity?: 'G0'|'G1'|'G2', sourceSide?: string, targetSide?: string}} [options]
 */
export function resolveSurfaceMatchSpec(geoState, options = {}) {
  const continuity = options.continuity ?? 'G1'
  const sourceSide = options.sourceSide ?? 'v0'
  const targetSide = options.targetSide ?? 'v0'
  if (!SURFACE_MATCH_CONTINUITIES.includes(continuity)) {
    return fail(
      `连续级别必须是 G0/G1/G2（收到 ${String(continuity)}）。`,
      'surface-edit-invalid',
    )
  }
  for (const [field, side] of [
    ['源边', sourceSide],
    ['目标边', targetSide],
  ]) {
    if (!SURFACE_MATCH_SIDES.includes(side)) {
      return fail(
        `${field}必须是 u0/u1/v0/v1（曲面四条自然边界等参曲线；收到 ${String(side)}）。`,
        'surface-edit-invalid',
      )
    }
  }
  const { surfaces, others, missing } = surfaceMatchSelection(geoState)
  if (missing.length > 0) return fail('选中的对象已不存在，请重新选择。', 'surface-edit-invalid')
  if (others.length > 0) {
    return fail(
      `曲面匹配只接受 NURBS 控制网面（nurbs-surface）；选中的 ${String(others[0].id)} 是 ` +
        `${String(others[0].kind)}。参数曲面（拉伸/旋转/放样/补面/多重曲面）没有可改的控制网，` +
        '本命令不做采样拟合，请改用 NURBS 曲面。',
      'surface-edit-invalid',
    )
  }
  if (surfaces.length !== 2) {
    return fail(
      `曲面匹配需要恰好 2 个 NURBS 控制网面（当前 ${surfaces.length} 个）：先选被匹配/修改的` +
        '源面，再选目标面。',
      'surface-edit-invalid',
    )
  }
  const [source, target] = surfaces
  for (const object of surfaces) {
    if (object.weights !== undefined) {
      return fail(
        `曲面 ${object.id} 是有理（加权）NURBS 曲面；精确匹配只支持非有理控制网` +
          '（有理权值会改变极点与边界控制点的对应关系），请先移除权值。',
        'surface-edit-invalid',
      )
    }
  }
  const sourceSpec = nurbsSurfaceNativeSpec(source)
  const targetSpec = nurbsSurfaceNativeSpec(target)
  if (sourceSpec === null || targetSpec === null) {
    return fail(
      '控制网数据不完整（缺极点/次数，或极点网格不是矩形）；请先修复曲面再匹配。',
      'surface-edit-invalid',
    )
  }
  return {
    ok: true,
    spec: { source: sourceSpec, target: targetSpec, sourceSide, targetSide, continuity },
    source,
    target,
  }
}

/**
 * 建议一组边界：按两侧边界极点的端点+中点距离找最贴近的一对（含反向）。
 *
 * 只是**对话框默认值**，不是匹配结论：两侧极点数量不同、端点距离一样近时
 * 给出空对象（让用户自己选）。选错也只会导致 sidecar 明确拒绝或匹配到别的边，
 * 不会静默改坏几何——真正的判定始终在原生侧。
 */
export function suggestMatchSides(source, target) {
  const boundaryOf = (object, side) => {
    const poles = object?.poles
    const shape = poleGridShape(poles)
    if (shape === null) return null
    const points = []
    if (side === 'v0' || side === 'v1') {
      const column = side === 'v0' ? 0 : shape.columns - 1
      for (let u = 0; u < shape.rows; u += 1) points.push(poles[u][column])
    } else {
      const row = side === 'u0' ? 0 : shape.rows - 1
      for (let v = 0; v < shape.columns; v += 1) points.push(poles[row][v])
    }
    return points
  }
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  let best = null
  for (const sourceSide of SURFACE_MATCH_SIDES) {
    const left = boundaryOf(source, sourceSide)
    if (left === null) continue
    for (const targetSide of SURFACE_MATCH_SIDES) {
      const right = boundaryOf(target, targetSide)
      if (right === null || right.length !== left.length) continue
      let forward = 0
      let reversed = 0
      for (let index = 0; index < left.length; index += 1) {
        forward += distance(left[index], right[index])
        reversed += distance(left[index], right[right.length - 1 - index])
      }
      const cost = Math.min(forward, reversed)
      if (best === null || cost < best.cost) {
        best = { sourceSide, targetSide, cost }
      }
    }
  }
  return best
}

/**
 * 原生匹配快照 → 源曲面的 update 补丁（只改极点，行列/次数不变）。
 *
 * 匹配只改极点，文档里的节点向量是 clamped 均匀生成、与极点数量绑定，因此
 * 一条 `update({poles})` 即可写回（一条 undo）。网格/面积/BRep 由原生会话按
 * 新极点重建；服务端不写文档。
 */
export function buildMatchSurfacePatch(source, snapshot) {
  if (!isRecord(snapshot)) {
    return fail('曲面匹配需要原生快照（poles/brep/网格）。', 'surface-edit-invalid')
  }
  if (!isBrepSnapshot(snapshot.brep)) {
    return fail('原生匹配快照缺少 brep{codec, dataBase64}；无法持久化精确 B-Rep。', 'surface-edit-invalid')
  }
  if (snapshot.valid !== true) {
    return fail('原生匹配快照 valid 不为 true；不能把无效面写进文档。', 'surface-edit-invalid')
  }
  const poles = snapshot.poles
  const shape = poleGridShape(poles)
  if (shape === null) {
    return fail('原生匹配快照的 poles 不是矩形网格。', 'surface-edit-invalid')
  }
  const sourceShape = poleGridShape(source?.poles)
  if (
    sourceShape !== null &&
    (shape.rows !== sourceShape.rows || shape.columns !== sourceShape.columns)
  ) {
    return fail(
      `原生匹配结果的极点网格（${shape.rows} × ${shape.columns}）与源曲面 ` +
        `（${sourceShape.rows} × ${sourceShape.columns}）不一致；匹配不应改变极点数量。`,
      'surface-edit-invalid',
    )
  }
  const cloned = []
  for (let u = 0; u < poles.length; u += 1) {
    const row = poles[u]
    if (!Array.isArray(row) || row.length !== shape.columns) {
      return fail(`原生匹配快照 poles[${u}] 列数不一致。`, 'surface-edit-invalid')
    }
    const parsedRow = []
    for (let v = 0; v < row.length; v += 1) {
      const point = row[v]
      if (
        !Array.isArray(point) ||
        point.length !== 3 ||
        !point.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
      ) {
        return fail(`原生匹配快照 poles[${u}][${v}] 不是 3 个有限数值。`, 'surface-edit-invalid')
      }
      parsedRow.push([point[0], point[1], point[2]])
    }
    cloned.push(parsedRow)
  }
  return { ok: true, patch: { poles: cloned }, shape }
}

/** 偏差数字的可读格式：小于 1e-3 用科学计数法，否则保留 6 位。 */
function formatMatchNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  if (Math.abs(value) < 1e-3) return value.toExponential(3)
  return formatNumber(value, 6)
}

/**
 * 匹配结果 → 一条如实的中文摘要（通知/对话框/AI 都用它，避免多处漂移）。
 *
 * 只报**实测**偏差：G0 是边界到目标曲面的最大投影距离，G1 是法向夹角，G2 是
 * 主曲率差；不承诺"完全贴合"——数字就是结论。
 */
export function matchSurfaceReport(snapshot) {
  const deviation = isRecord(snapshot?.deviation) ? snapshot.deviation : {}
  const continuity = SURFACE_MATCH_CONTINUITIES.includes(snapshot?.continuity)
    ? snapshot.continuity
    : 'G0'
  const sideText =
    `${surfaceMatchSideLabel(snapshot?.sourceSide)} ← ${surfaceMatchSideLabel(snapshot?.targetSide)}`
  const orientation = snapshot?.orientation === 'reversed' ? '（反向对齐）' : ''
  const position = formatMatchNumber(deviation.maxPosition)
  const angle = formatMatchNumber(deviation.maxNormalAngleDeg)
  const curvature = formatMatchNumber(deviation.maxCurvatureDelta)
  if (continuity === 'G2') {
    return `${surfaceMatchContinuityLabel('G2')}匹配 ${sideText}${orientation}：最大缝隙 ${position} m，法向夹角 ${angle}°，主曲率差 ${curvature} 1/m。`
  }
  if (continuity === 'G1') {
    return `${surfaceMatchContinuityLabel('G1')}匹配 ${sideText}${orientation}：最大缝隙 ${position} m，法向夹角 ${angle}°。`
  }
  return `${surfaceMatchContinuityLabel('G0')}匹配 ${sideText}${orientation}：最大缝隙 ${position} m（G0 只对齐位置，法向夹角 ${angle}°）。`
}

/** `{kind:'offset-surface', source, distance}`。 */
export function buildOffsetSurfacePayload(sourceId, distance) {  if (typeof sourceId !== 'string' || sourceId === '') {
    return fail('偏移曲面需要来源曲面 id（sf-N）。', 'surface-edit-invalid')
  }
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) {
    return fail('偏移距离必须是非零有限数（正 = 沿源曲面法向）。', 'surface-edit-invalid')
  }
  return { ok: true, payload: { kind: 'offset-surface', source: sourceId, distance } }
}

/** `{kind:'shell-surface', source, thickness}`。 */
export function buildShellSurfacePayload(sourceId, thickness) {
  if (typeof sourceId !== 'string' || sourceId === '') {
    return fail('壳曲面需要来源曲面 id（sf-N）。', 'surface-edit-invalid')
  }
  if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
    return fail('壳壁厚必须是大于 0 的有限数。', 'surface-edit-invalid')
  }
  return { ok: true, payload: { kind: 'shell-surface', source: sourceId, thickness } }
}

/**
 * 当前选择 → 内核 `patch` spec（EdgeSrf 预览/写文档共用）。
 *
 * 边界必须是**开放曲线**：2 条建直纹面，3–4 条建填充面。闭合曲线（圆/闭合
 * 折线）自己围出区域，和 Rhino EdgeSrf 的“边”语义不同；本版本显式拒绝，
 * 让用户改用「平面面」或「按曲线修剪」，而不是猜一个建面方向。
 */
export function resolveEdgeSurfaceSpec(geoState) {
  const { curves, others, missing } = surfaceEdgeSelection(geoState)
  if (missing.length > 0) return fail('选中的对象已不存在，请重新选择。', 'surface-edit-invalid')
  if (others.length > 0) {
    return fail(
      `边缘曲面只接受曲线边界；选中的 ${String(others[0].id)} 是 ${String(others[0].kind)}。`,
      'surface-edit-invalid',
    )
  }
  if (curves.length < SURFACE_EDGE_MIN || curves.length > SURFACE_EDGE_MAX) {
    return fail(
      `边缘曲面需要 2–4 条边界曲线（当前 ${curves.length} 条）。`,
      'surface-edit-invalid',
    )
  }
  const document = geoState?.document
  const boundaries = []
  for (const curve of curves) {
    const sampled = sampleCurveObject(document, curve)
    if (!Array.isArray(sampled?.points) || sampled.points.length < 2) {
      return fail(`边界 ${curve.id} 采样不足 2 点，无法建面。`, 'surface-edit-invalid')
    }
    if (sampled.closed === true) {
      return fail(
        `边界 ${curve.id} 是闭合曲线；EdgeSrf 只接受开放边（圆/闭合折线请改用「平面面」）。`,
        'surface-edit-invalid',
      )
    }
    boundaries.push(sampled.points)
  }
  return { ok: true, spec: { kind: 'patch', boundaries }, curves }
}

/** `{kind:'patch-surface', boundaries}`（2–4 条边界；内核按 2 直纹 / 3–4 填充）。 */
export function buildEdgeSurfacePayload(boundaryIds) {
  if (!Array.isArray(boundaryIds)) {
    return fail('边缘曲面需要边界曲线 id 数组。', 'surface-edit-invalid')
  }
  const boundaries = []
  for (const id of boundaryIds) {
    if (typeof id !== 'string' || id === '') {
      return fail('边界必须是非空曲线 id（cv-N）。', 'surface-edit-invalid')
    }
    if (boundaries.includes(id)) {
      return fail(`边界不能重复（${id} 出现了两次）。`, 'surface-edit-invalid')
    }
    boundaries.push(id)
  }
  if (boundaries.length < SURFACE_EDGE_MIN || boundaries.length > SURFACE_EDGE_MAX) {
    return fail(
      `边缘曲面需要 2–4 条边界曲线（当前 ${boundaries.length} 条）。`,
      'surface-edit-invalid',
    )
  }
  return { ok: true, payload: { kind: 'patch-surface', boundaries } }
}

/**
 * 方向翻转的 update 补丁：把 `options.flipped` 取反，其余 options 原样保留。
 *
 * 用 update 而不是新对象：翻转是**表示层**属性（面积/坐标不变），一次 undo；
 * 来源曲面/历史链不变。平面面自 S4 起也允许 options，因此六个基础曲面与
 * 偏移/壳历史面都能翻转。
 */
export function buildFlipPatch(object) {
  if (!isRecord(object) || typeof object.id !== 'string') {
    return fail('翻转方向需要恰好 1 个曲面。', 'surface-edit-invalid')
  }
  const options = isRecord(object.options) ? object.options : {}
  const flipped = options.flipped === true
  return {
    ok: true,
    patch: { options: { ...options, flipped: !flipped } },
    nextFlipped: !flipped,
  }
}

/**
 * 构造曲面编辑命令表。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照（document/selectedIds/loaded/busy）
 * @param {() => object} options.getKernelState 实体会话快照（kernel.ready/busy）
 * @param {() => object} [options.getNativeSurfaceState] 原生曲面能力快照
 *   （`controlNetSession.getState().status` 或 `{nativeStatus}`；P274）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {{sew: () => Promise<object>, trim: () => Promise<object>}} options.actions
 */
export function createGeoSurfaceCommands({
  getGeoState,
  getKernelState,
  getNativeBrepState,
  getNativeSurfaceState,
  notify,
  refreshRibbon,
  actions,
}) {
  const nativeBrepStateOf = () =>
    typeof getNativeBrepState === 'function' ? getNativeBrepState() : null
  const nativeSurfaceStateOf = () =>
    typeof getNativeSurfaceState === 'function' ? getNativeSurfaceState() : null
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const reasonFor = (mode) => () => surfaceEditReason(getGeoState(), getKernelState(), mode)
  const historyReasonFor = (mode) => () => surfaceHistoryReason(getGeoState(), getKernelState(), mode)
  const networkReasonFor = () =>
    surfaceNetworkReason(getGeoState(), getKernelState(), nativeSurfaceStateOf())
  const matchReasonFor = () =>
    surfaceMatchReason(getGeoState(), getKernelState(), nativeSurfaceStateOf())

  /** 能力阻塞命令：始终禁用，disabledReason 就是能力表结论，不发请求。 */
  const blockedCommand = (id, title, order, icon, reason, hint) => ({
    id,
    title,
    tab: 'model',
    group: 'cad3d-surface',
    groupLabel: '曲面编辑',
    order,
    size: 'small',
    icon: ICONS[icon],
    enabled: () => false,
    disabledReason: () => reason,
    run: () => report(reason, 'error'),
    ...(hint === undefined ? {} : { hint }),
  })

  const command = (id, title, order, icon, reason, action, hint) => {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-surface',
      groupLabel: '曲面编辑',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => reason() === null,
      // 功能区只在禁用时读 disabledReason，但命令表测试/命令行也要拿到稳定字符串。
      disabledReason: () => reason() ?? '',
      run: () => runAction(action, report, refresh),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  /**
   * P254/C2：把选择从可用性拆出来的历史编辑命令。
   *
   * 按钮只在忙/内核/文档状态上禁用；“选对没有”由 `selection` 计划在执行阶段
   * 处理（无选择 → awaitSelection）。动作/对话框提交时仍用
   * `surfaceHistoryReason` 复核选择，确保对话框非模态改选后不写错。
   */
  const adaptiveCommand = (id, title, order, icon, mode, action, hint) => ({
    ...command(id, title, order, icon, historyReasonFor(mode), action, hint),
    enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
    disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    selection: mode === 'join' ? SURFACE_JOIN_SELECTION : SURFACE_TRIM_CURVE_SELECTION,
  })

  return [
    command(
      'cad3d.surface.sew',
      '缝合曲面…',
      445,
      'sew',
      reasonFor('sew'),
      () => actions.sew(),
      '内核缝合（临时结果）：选中 ≥2 个曲面按容差缝成壳/复合体，进 B-rep 结果列表，不写文档',
    ),
    command(
      'cad3d.surface.trim',
      '修剪曲面…',
      446,
      'trim',
      reasonFor('trim'),
      () => actions.trim(),
      '按平面修剪（临时结果）：选中 1 个曲面，按当前工作平面修剪，结果进 B-rep 结果列表',
    ),
    adaptiveCommand(
      'cad3d.surface.join',
      '连接曲面…',
      447,
      'join',
      'join',
      () => actions.join(),
      'Join（保留历史）：选中 ≥2 个曲面写成一个 joined-surface 文档对象；一条 undo，可在项目浏览器里再编辑/删除',
    ),
    adaptiveCommand(
      'cad3d.surface.trim-curve',
      '按曲线修剪…',
      448,
      'trim-curve',
      'trim-curve',
      () => actions.trimCurve(),
      '先选 1 个曲面、再选 ≥1 条闭合切割曲线（或预选两者），按边界修剪成 trimmed-surface 文档对象（保留 source/cutters 历史）；一条 undo',
    ),
    command(
      'cad3d.surface.untrim',
      '恢复修剪…',
      449,
      'untrim',
      historyReasonFor('untrim'),
      () => actions.untrim(),
      '选中 1 个 trimmed-surface：删除修剪历史并恢复来源曲面；一条 undo',
    ),
    {
      ...command(
        SURFACE_OFFSET_SRF_COMMAND_ID,
        '偏移曲面…',
        450,
        'offset-srf',
        reasonFor('scalar'),
        () => actions.offsetSrf(),
        'OffsetSrf：先选曲面/多重曲面（或预选），输入偏移距离并实时预览后生成 offset-surface；一条 undo',
      ),
      selection: SURFACE_OFFSET_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_SHELL_COMMAND_ID,
        '壳曲面…',
        451,
        'shell',
        reasonFor('scalar'),
        () => actions.shell(),
        'Shell：先选曲面/多重曲面（或预选），输入壁厚并实时预览后生成实体（shell-surface）；一条 undo',
      ),
      selection: SURFACE_SHELL_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_EDGE_SRF_COMMAND_ID,
        '边缘曲面…',
        452,
        'edge-srf',
        () => surfaceEdgeReason(getGeoState(), getKernelState()),
        () => actions.edgeSrf(),
        'EdgeSrf：按顺序选 2–4 条开放边界曲线建 patch-surface（2 条直纹、3–4 条填充），预览确认后创建；一条 undo',
      ),
      selection: SURFACE_EDGE_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_FLIP_COMMAND_ID,
        '翻转方向…',
        453,
        'flip',
        reasonFor('trim'),
        () => actions.flip(),
        '把选中曲面的法向取反（options.flipped，面积/坐标不变）；支持先点命令后选曲面，一条 undo',
      ),
      selection: SURFACE_SINGLE_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_REBUILD_COMMAND_ID,
        '重建曲面…',
        454,
        'rebuild',
        () => {
          const state = getGeoState()
          if (state?.busy === true) return '正在执行几何操作，请稍候。'
          if (getKernelState()?.kernel?.ready !== true) return '三维内核未就绪。'
          if (state?.selectedIds?.length > 0 || state?.selectedId) {
            const { objects } = selectedSurfaceObjects(state)
            if (objects.length > 0) return null
          }
          return '先选中至少 1 个曲面，再重建它的内核结果。'
        },
        () => actions.rebuild(),
        '按当前文档定义重放选中曲面的内核 B-Rep/网格（支持先点命令后选曲面）；失败只进面板错误',
      ),
      selection: SURFACE_REBUILD_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_SEAM_COMMAND_ID,
        '接缝检查…',
        455,
        'seam',
        reasonFor('trim'),
        () => actions.seam(),
        '检查选中曲面的接缝边数量（闭合/旋转面；支持先点命令后选曲面）；只报告事实，不改几何',
      ),
      selection: SURFACE_SINGLE_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_POLYSURFACE_COMMAND_ID,
        '多重曲面…',
        452.5,
        'join',
        () => surfacePolySurfaceReason(getGeoState(), getKernelState()),
        () => actions.polysurface(),
        'Polysurface：把选中曲面（或 Join/Sew 结果）的精确 B-Rep/拓扑/网格存成 polysurface 文档对象；保存/重开保留，一条 undo',
      ),
      // 选择计划：≥1 个曲面；无预选时进入 awaitSelection（P254 同一条路径）。
      selection: SURFACE_POLYSURFACE_SELECTION,
      enabled: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceHistoryBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_EXTRACT_FACE_COMMAND_ID,
        '提取面…',
        452.6,
        'extract',
        () => polySurfaceFaceBaseReason(getGeoState(), getKernelState()),
        () => actions.extractFace(),
        'ExtractSrf：把选中的多重曲面面逐一提取成新的 polysurface 文档对象（每张面一个对象）；来源保留，一条 undo',
      ),
      selection: SURFACE_POLY_FACE_SELECTION,
      enabled: () => polySurfaceFaceBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => polySurfaceFaceBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_EXPLODE_COMMAND_ID,
        '炸开多重曲面…',
        452.7,
        'explode',
        () => polySurfaceFaceBaseReason(getGeoState(), getKernelState()),
        () => actions.explode(),
        'Explode：选中的多重曲面按面炸开成多个 polysurface 对象，原对象删除；同一条 undo 可整体恢复',
      ),
      selection: SURFACE_EXPLODE_SELECTION,
      enabled: () => polySurfaceFaceBaseReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => polySurfaceFaceBaseReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_FACE_COLOR_CLEAR_COMMAND_ID,
        '清除面颜色…',
        452.8,
        'face-color',
        () => polySurfaceFaceBaseReason(getGeoState(), undefined),
        () => actions.clearFaceColor(),
        '删除选中面的颜色覆盖，恢复对象/图层色（只改样式，一条 undo）',
      ),
      selection: SURFACE_POLY_FACE_SELECTION,
      enabled: () => polySurfaceFaceBaseReason(getGeoState(), undefined) === null,
      disabledReason: () => polySurfaceFaceBaseReason(getGeoState(), undefined) ?? '',
    },
    {
      ...command(
        SURFACE_SPLIT_COMMAND_ID,
        '分割多重曲面…',
        452.9,
        'split',
        () => surfaceSplitReason(getGeoState(), getKernelState()),
        () => actions.splitPolySurface(),
        'Split：选中多重曲面的面或边把对象拆成多个 polysurface（面 = 选中面一块/其余一块；边 = 按剪开的边取连通分量）；原对象删除，结果记录 editHistory，一条 undo',
      ),
      selection: SURFACE_POLY_SPLIT_SELECTION,
      enabled: () => surfaceSplitReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfaceSplitReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_POLY_REBUILD_COMMAND_ID,
        '重建多重曲面…',
        452.95,
        'rebuild',
        () => surfacePolyRebuildReason(getGeoState(), getKernelState()),
        () => actions.rebuildPolySurface(),
        'Rebuild：用内核重新捕获选中多重曲面的 B-Rep/拓扑/网格写回同一个对象（面级编辑后刷新）；保留样式/逐面颜色/溯源，一条 undo',
      ),
      selection: SURFACE_POLY_REBUILD_SELECTION,
      enabled: () => surfacePolyRebuildReason(getGeoState(), getKernelState()) === null,
      disabledReason: () => surfacePolyRebuildReason(getGeoState(), getKernelState()) ?? '',
    },
    {
      ...command(
        SURFACE_FILLET_EDGE_COMMAND_ID,
        '边圆角…',
        452.97,
        'fillet-edge',
        () =>
          surfacePolyFilletReason(
            getGeoState(),
            getKernelState(),
            nativeBrepStateOf(),
          ),
        () => actions.filletPolySurfaceEdges(),
        'FilletEdge：选中多重曲面的边 → 半径 → 原生 BRepFilletAPI 预览并写回同一个对象；' +
          '一条 undo，失败保留原对象（wasm 无此能力，只有原生 sidecar 声明 filletBrepEdges 时启用）',
      ),
      selection: SURFACE_POLY_FILLET_SELECTION,
      enabled: () =>
        surfacePolyFilletReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) === null,
      disabledReason: () =>
        surfacePolyFilletReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) ?? '',
    },
    {
      ...command(
        SURFACE_BLEND_EDGE_COMMAND_ID,
        '边混接…',
        452.98,
        'blend-edge',
        () =>
          surfacePolyBlendReason(
            getGeoState(),
            getKernelState(),
            nativeBrepStateOf(),
          ),
        () => actions.blendPolySurfaceEdges(),
        'BlendEdge：选中多重曲面的边 → 连续性 G1/G2 + 常量/两端不同/沿边变半径 → ' +
          '原生 BRepFilletAPI 预览并写回同一个对象；一条 undo，失败保留原对象',
      ),
      selection: SURFACE_POLY_BLEND_SELECTION,
      enabled: () =>
        surfacePolyBlendReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) === null,
      disabledReason: () =>
        surfacePolyBlendReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) ?? '',
    },
    {
      ...command(
        SURFACE_UNTRI_M_FACE_COMMAND_ID,
        '反修剪面…',
        452.99,
        'untrim-face',
        () =>
          surfacePolyUntrimReason(
            getGeoState(),
            getKernelState(),
            nativeBrepStateOf(),
          ),
        () => actions.untrimPolySurfaceFace(),
        'Untrim（面级）：选中多重曲面的 1 张面 → 原生 sidecar 取该面底层 B 样条曲面，' +
          '按自然参数域重建未修剪面并替换（尽量缝合相邻面）；其它面/逐面颜色不变，' +
          '一条 undo，失败保留原对象（wasm 无此能力，只有原生 sidecar 声明 untrimBrepFace 时启用）',
      ),
      selection: SURFACE_POLY_UNTRI_M_SELECTION,
      enabled: () =>
        surfacePolyUntrimReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) === null,
      disabledReason: () =>
        surfacePolyUntrimReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) ?? '',
    },
    {
      ...command(
        'cad3d.surface.blend',
        '混接曲面…',
        456,
        'blend',
        () =>
          surfaceBlendReason(
            getGeoState(),
            getKernelState(),
            nativeBrepStateOf(),
          ),
        () => actions.blendPolySurfaceSurfaces(),
        'Surface Blend：选中同一个自由边界环上的两条开放边界边 → G0/G1 → ' +
          '原生 BRepOffsetAPI_MakeFilling 生成过渡面（面/壳），写回同一个对象；' +
          '一条 undo，G2 明确不支持，G1 未达相切阈值时如实失败',
      ),
      selection: SURFACE_POLY_BLEND_SURFACE_SELECTION,
      enabled: () =>
        surfaceBlendReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) === null,
      disabledReason: () =>
        surfaceBlendReason(
          getGeoState(),
          getKernelState(),
          nativeBrepStateOf(),
        ) ?? '',
    },
    blockedCommand(
      'cad3d.surface.fillet-srf',
      '曲面圆角…',
      457,
      'fillet-srf',
      surfaceNativeBlockedReason('surfaceFillet', '曲面圆角（FilletSrf）'),
      'FilletSrf：能力表 surfaceFillet 为 native-only；wasm 未实现，本版本不伪造',
    ),
    blockedCommand(
      'cad3d.surface.match-srf',
      '匹配曲面…',
      458,
      'match-srf',
      surfaceNativeBlockedReason('surfaceMatch', '匹配曲面（MatchSrf）'),
      'MatchSrf：能力表 surfaceMatch 为 native-only；wasm 未实现，本版本不伪造',
    ),
    {
      ...command(
        SURFACE_NETWORK_COMMAND_ID,
        '网格曲面…',
        458.5,
        'network-srf',
        networkReasonFor,
        () => actions.networkSrf(),
        'NetworkSrf：按组或依次选 2–4 条开放曲线（支持先点命令后选），原生 sidecar 用 GeomFill 建 B 样条面；' +
          '结果写成 polysurface 文档对象（一条 undo，端点不接/面无效 422，不伪造）',
      ),
      selection: SURFACE_NETWORK_SELECTION,
    },
    {
      ...command(
        SURFACE_MATCH_COMMAND_ID,
        '匹配曲面…',
        458.6,
        'match-srf',
        matchReasonFor,
        () => actions.matchSrf(),
        'MatchSrf：先选被修改的源 NURBS 控制网面、再选目标 NURBS 控制网面（支持先点命令后逐个拾取），' +
          '把源面边界按 G0/G1/G2 精确匹配到目标边界；只支持沿边同规格（G1/G2 还需跨边界同规格），' +
          '其它显式拒绝；失败零写入，成功改源面极点（一条 undo）',
      ),
      selection: SURFACE_MATCH_SELECTION,
    },
    {
      ...command(
        SURFACE_SWEEP2_COMMAND_ID,
        '双轨扫掠…',
        458.7,
        'sweep2',
        () => surfaceHistoryBaseReason(getGeoState(), getKernelState()),
        () => actions.sweep2(),
        'Sweep2：按顺序选 2 条开放轨道 + 1–2 条横截面曲线（支持先点命令后选、反转第二轨、实时预览），生成 polysurface；一条 undo',
      ),
      selection: SURFACE_SWEEP2_SELECTION,
    },
    {
      ...command(
        SURFACE_EXTEND_COMMAND_ID,
        '延伸曲面…',
        458.8,
        'extend',
        () => surfaceHistoryBaseReason(getGeoState(), getKernelState()),
        () => actions.extendSrf(),
        'ExtendSrf：选中 1 张拉伸面（extrude-surface）或 NURBS 曲面（nurbs-surface），指定延伸距离/边界外推延伸；一条 undo',
      ),
      selection: SURFACE_EXTEND_SELECTION,
    },
    blockedCommand(
      SURFACE_NETWORK_SRF_COMMAND_ID,
      '网格曲面（旧入口）…',
      459,
      'network-srf',
      '旧入口 cad3d.surface.network-srf 已由 cad3d.surface.network 接管（P274 native 能力 surfaceNetwork）；' +
        '本入口始终禁用，不伪造结果；无 binary 时新入口的 disabledReason 会给出 BIO_OCCT_NATIVE_BIN 原因。',
      '旧入口 cad3d.surface.network-srf：P274 native 能力 surfaceNetwork 已由同组「网格曲面…」' +
        '（cad3d.surface.network）接管；本入口始终禁用，不伪造结果。',
    ),
  ]
}

/* ─────────────────────── 按曲线创建曲面（P238） ─────────────────────── */

/** 六种按曲线创建的曲面；顺序即「创建」组显示顺序（ribbon-layout 另管版式）。 */
export const SURFACE_CREATE_KINDS = Object.freeze([
  'planar',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'patch',
])

/** 命令 id / 对话框 kind / 对象 kind 的稳定映射。 */
export const SURFACE_CREATE_COMMAND_IDS = Object.freeze({
  planar: 'cad3d.surface.planar',
  extrude: 'cad3d.surface.extrude',
  revolve: 'cad3d.surface.revolve',
  loft: 'cad3d.surface.loft',
  sweep: 'cad3d.surface.sweep',
  patch: 'cad3d.surface.patch',
})

/** 中文名（对话框标题 / 通知 / 按钮 title 共用一份，避免两处漂移）。 */
export const SURFACE_CREATE_LABELS = Object.freeze({
  planar: '平面面',
  extrude: '拉伸面',
  revolve: '旋转面',
  loft: '放样面',
  sweep: '扫掠面',
  patch: '四边补面',
})

/** 闭合轮廓的 kind 口径（与 bio-geo `GeoClosedCurveKind` 一致）。 */
/** 已在 C2 接入 awaitSelection 的按曲线创建命令（P289：六种全部接入）。 */
export const MIGRATED_SURFACE_CREATE_KINDS = Object.freeze([
  'planar',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'patch',
])

/**
 * 按曲线创建命令的选择计划（P254/C2 + P289）。
 *
 * 只声明**结构性**输入（曲线 kind 与数量），不在这里判“闭合/共面/点数一致”：
 * 那些是几何合法性，继续由 `resolveSurfaceCreateSelection` 复核并**原地**在
 * 命令行提示里报错（零写入）。这样“预选一条开放曲线 → 命令启动并内联报错”
 * 的口径不变，同时无选择时命令可以进入 awaitSelection。
 *
 * 顺序有语义：loft 的截面顺序、sweep 的轨道/轮廓、patch 的边界环顺序都按选择
 * 先后传给 builder。
 *
 * P289：planar/patch 也纳入选择阶段——Rhino 里命令先启动、再提示选曲线；
 * “没选就点不了”的旧习惯被移除，patch 的数量口径收紧到恰好 4 条（创建契约）。
 */
export const SURFACE_CREATE_SELECTION = Object.freeze({
  planar: Object.freeze({
    label: '闭合平面曲线',
    kinds: Object.freeze([...GEO_CURVE_KINDS]),
    min: 1,
    max: 1,
    action: '创建平面面',
  }),
  extrude: Object.freeze({
    label: '闭合轮廓曲线',
    kinds: Object.freeze([...GEO_CURVE_KINDS]),
    min: 1,
    max: 1,
    action: '拉伸',
  }),
  revolve: Object.freeze({
    label: '闭合轮廓曲线',
    kinds: Object.freeze([...GEO_CURVE_KINDS]),
    min: 1,
    max: 1,
    action: '旋转',
  }),
  loft: Object.freeze({
    label: '截面曲线',
    kinds: Object.freeze([...GEO_CURVE_KINDS]),
    min: 2,
    action: '放样',
  }),
  sweep: Object.freeze({
    label: '扫掠曲线（1 开放轨道 + 1 闭合轮廓）',
    kinds: Object.freeze([...GEO_CURVE_KINDS]),
    min: 2,
    max: 2,
    action: '扫掠',
  }),
  patch: Object.freeze({
    label: '边界曲线（按环顺序，4 条）',
    kinds: Object.freeze([...GEO_CURVE_KINDS]),
    min: 4,
    max: 4,
    action: '补面',
  }),
})

/**
 * 按曲线创建命令的**状态**前提（不含选择）：忙 / 未加载。
 *
 * P289：六种命令都用它算 enabled / disabledReason——选择不再是“按钮是否可点”
 * 的闸门，命令启动后由 awaitSelection + 命令行提示接管。
 *
 * @param {object} geoState
 * @returns {string|null}
 */
export function surfaceCreateCommandReason(geoState) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  return null
}

function createFail(message, code = 'surface-create-invalid') {
  return { ok: false, code, message }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 有限三元坐标（避免畸形坐标把 Newell 面积算成 NaN 后静默通过）。 */
function isFiniteVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((entry) => Number.isFinite(entry))
}

/**
 * 当前选择（保留顺序、去重；兼容只有 `selectedId` 的旧快照）。
 *
 * 顺序有语义：loft 的截面顺序、patch 的边界环顺序都直接来自这里；选择集在
 * 视口/项目浏览器里点选的先后就是 `selectedIds` 的先后（`normalizeSelection`
 * 保序，见 geo-session.js）。
 */
function rawSelectionIds(geoState) {
  const source =
    Array.isArray(geoState?.selectedIds) && geoState.selectedIds.length > 0
      ? geoState.selectedIds
      : typeof geoState?.selectedId === 'string'
        ? [geoState.selectedId]
        : []
  const ids = []
  const seen = new Set()
  for (const id of source) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** 从 `geoSession.getState()` 取选中的曲线对象（保持选择顺序；缺失对象单列）。 */
export function selectedCurveObjects(geoState) {
  const document = geoState?.document
  const ids = rawSelectionIds(geoState)
  const objects = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(id)
    else objects.push(object)
  }
  return { ids, objects, missing }
}

/** 闭合曲线 → 多边形顶点；不闭合/不可解析返回 null。 */
function closedPolygonOf(document, object) {
  if (!isRecord(object) || !isClosedCurveObject(object)) return null
  return closedCurvePolygon(document, object)
}

/**
 * 开放曲线 → 采样顶点；闭合曲线返回 null。
 *
 * 扫掠轨道、patch 边界都走这个口径：能解析出 ≥2 个顶点即可（内核建 wire 的
 * 最低要求），不承诺几何光顺/相接——那由内核判。
 */
function openWirePointsOf(document, object) {
  if (!isRecord(object) || !GEO_CURVE_KINDS.includes(object.kind)) return null
  const sampled = sampleCurveObject(document, object)
  if (sampled.closed === true || !Array.isArray(sampled.points) || sampled.points.length < 2) {
    return null
  }
  return sampled.points
}

/**
 * 闭合多边形是否共面（Newell 法向 + 最大点面距）。
 *
 * 平面面必须落在单一平面上：内核 planar 用点列建平面；不共面的闭合折线能通过
 * 文档校验，但 surface-spec/内核会失败，用户只会在画面上看到"建了但不显示"。
 * 在对话框里提前给出偏差，用户能回去改曲线。
 *
 * @returns {{planar:boolean, deviation:number}} deviation 单位为米。
 */
export function boundaryPlanarity(points) {
  if (!Array.isArray(points) || points.length < 3) {
    return { planar: false, deviation: Number.POSITIVE_INFINITY }
  }
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!isFiniteVec3(current) || !isFiniteVec3(next)) {
      return { planar: false, deviation: Number.POSITIVE_INFINITY }
    }
    nx += (current[1] - next[1]) * (current[2] + next[2])
    ny += (current[2] - next[2]) * (current[0] + next[0])
    nz += (current[0] - next[0]) * (current[1] + next[1])
  }
  const length = Math.hypot(nx, ny, nz)
  if (!(length > 0) || !Number.isFinite(length)) {
    return { planar: false, deviation: Number.POSITIVE_INFINITY }
  }
  const normal = [nx / length, ny / length, nz / length]
  const origin = points[0]
  let deviation = 0
  for (const point of points) {
    const distance = Math.abs(
      (point[0] - origin[0]) * normal[0] +
        (point[1] - origin[1]) * normal[1] +
        (point[2] - origin[2]) * normal[2],
    )
    if (distance > deviation) deviation = distance
  }
  return { planar: true, deviation }
}

/** 空选择的提示：每条命令只教用户这一次该选什么。 */
export function surfaceCreateEmptySelectionMessage(kind) {
  switch (kind) {
    case 'planar':
      return '先选中 1 条闭合平面曲线（圆/椭圆/闭合多段线/闭合样条）。'
    case 'extrude':
    case 'revolve':
      return `先选中 1 条闭合轮廓曲线（圆/椭圆/闭合多段线/闭合样条），再${SURFACE_CREATE_LABELS[kind]}。`
    case 'loft':
      return '先按顺序选中至少 2 条闭合截面曲线（放样按选择顺序一一对应）。'
    case 'sweep':
      return '先选中 1 条开放轨道 + 1 条闭合轮廓（顺序不限，按闭合性识别）。'
    case 'patch':
      return '先按环顺序选中 2–4 条边界曲线（创建需要恰好 4 条）。'
    default:
      return '先选中曲线。'
  }
}

/**
 * 复核一次选择能否生成指定曲面；非法时给可操作原因（不抛异常）。
 *
 * P289 起这是命令唯一的“准备就绪”闸门：命令本身始终可启动（先提示选曲线），
 * 选择的具体合法性（闭合/共面/点数/数量）在这里复核，原因由命令行提示会话
 * **原地**显示——零写入，不再有“按钮灰着但不解释”的状态。
 *
 * @returns {{ok:true, selection:object} | {ok:false, message:string}}
 */
export function resolveSurfaceCreateSelection(geoState, kind) {
  const document = geoState?.document
  if (geoState?.loaded !== true) return createFail('几何文档尚未加载。')
  const { ids, objects, missing } = selectedCurveObjects(geoState)
  if (missing.length > 0) {
    return createFail(`选中的对象已不存在（${missing.join('、')}），请重新选择。`)
  }
  if (ids.length === 0) return createFail(surfaceCreateEmptySelectionMessage(kind))
  const notCurve = objects.find((object) => !GEO_CURVE_KINDS.includes(object.kind))
  if (notCurve !== undefined) {
    return createFail(
      `只接受曲线对象；选中的 ${String(notCurve.id)} 是 ${String(notCurve.kind)}。`,
    )
  }
  const tolerance =
    Number.isFinite(document?.tolerance) && document.tolerance > 0 ? document.tolerance : 1e-6

  switch (kind) {
    case 'planar': {
      if (ids.length !== 1) {
        return createFail(
          `平面面需要恰好 1 条闭合平面曲线（当前 ${ids.length} 条）：内核 planar 只支持` +
            '单条外边界，带洞面请用修剪曲面表达。',
        )
      }
      const boundary = objects[0]
      const polygon = closedPolygonOf(document, boundary)
      if (polygon === null) {
        return createFail(
          `平面面的边界 ${String(boundary.id)} 不是闭合曲线：只接受 circle / ellipse，或` +
            ' closed:true 的 polyline / spline；请先闭合或改用闭合曲线。',
        )
      }
      if (!(polygonArea(polygon) > 1e-12)) {
        return createFail(`平面面的边界 ${String(boundary.id)} 面积退化，无法围出平面。`)
      }
      const planarity = boundaryPlanarity(polygon)
      const limit = Math.max(tolerance, 1e-9)
      if (planarity.planar !== true || planarity.deviation > limit) {
        return createFail(
          `平面面的边界 ${String(boundary.id)} 不在同一平面上（最大偏差 ` +
            `${formatNumber(planarity.deviation, 6)} m）；请先把它投影到工作平面上。`,
        )
      }
      return {
        ok: true,
        selection: { kind, boundaries: [boundary.id], polygons: [polygon] },
      }
    }
    case 'extrude':
    case 'revolve': {
      if (ids.length !== 1) {
        return createFail(
          `${SURFACE_CREATE_LABELS[kind]}需要恰好 1 条闭合轮廓曲线（当前 ${ids.length} 条）。`,
        )
      }
      const profile = objects[0]
      const polygon = closedPolygonOf(document, profile)
      if (polygon === null) {
        return createFail(
          `${SURFACE_CREATE_LABELS[kind]}的轮廓 ${String(profile.id)} 不是闭合曲线：只接受` +
            ' circle / ellipse，或 closed:true 的 polyline / spline。',
        )
      }
      if (!(polygonArea(polygon) > 1e-12)) {
        return createFail(`${SURFACE_CREATE_LABELS[kind]}的轮廓 ${String(profile.id)} 面积退化。`)
      }
      return { ok: true, selection: { kind, profile: profile.id, polygon } }
    }
    case 'loft': {
      if (ids.length < 2) {
        return createFail(
          `放样面至少需要 2 条闭合截面曲线（当前 ${ids.length} 条）：请按住 Ctrl/⌘ 连续选择，` +
            '选择顺序就是截面顺序。',
        )
      }
      const sections = []
      const counts = []
      for (let index = 0; index < objects.length; index += 1) {
        const section = objects[index]
        const polygon = closedPolygonOf(document, section)
        if (polygon === null) {
          return createFail(
            `放样面的第 ${index + 1} 条截面 ${String(section.id)} 不是闭合曲线：只接受` +
              ' circle / ellipse，或 closed:true 的 polyline / spline。',
          )
        }
        if (!(polygonArea(polygon) > 1e-12)) {
          return createFail(`放样面的第 ${index + 1} 条截面 ${String(section.id)} 面积退化。`)
        }
        sections.push(polygon)
        counts.push(polygon.length)
      }
      const expected = counts[0]
      for (let index = 1; index < counts.length; index += 1) {
        if (counts[index] !== expected) {
          return createFail(
            `放样面各截面顶点数必须一致（第 1 条 ${expected} 个，第 ${index + 1} 条 ` +
              `${counts[index]} 个）：内核 loft 按序号一一对应，请改用点数相同的截面。`,
          )
        }
      }
      return { ok: true, selection: { kind, sections: objects.map((object) => object.id), polygons: sections } }
    }
    case 'sweep': {
      if (ids.length !== 2) {
        return createFail(
          `扫掠面需要 1 条开放轨道 + 1 条闭合轮廓（当前 ${ids.length} 条）；` +
            '请按任意顺序选中这两条曲线。',
        )
      }
      const closed = []
      const open = []
      for (const object of objects) {
        if (closedPolygonOf(document, object) !== null) closed.push(object)
        else if (openWirePointsOf(document, object) !== null) open.push(object)
        else {
          return createFail(
            `扫掠面的 ${String(object.id)} 既不是闭合轮廓，也解析不出至少 2 个路径顶点。`,
          )
        }
      }
      if (closed.length !== 1 || open.length !== 1) {
        return createFail(
          `扫掠面需要恰好 1 条闭合轮廓 + 1 条开放轨道（当前闭合 ${closed.length} 条、` +
            `开放 ${open.length} 条）。`,
        )
      }
      return {
        ok: true,
        selection: {
          kind,
          rail: open[0].id,
          profile: closed[0].id,
          profilePolygon: closedPolygonOf(document, closed[0]),
          // 预览/内核 spec 需要轨道的采样点：与 `openWirePointsOf` 同一口径。
          railPoints: openWirePointsOf(document, open[0]),
        },
      }
    }
    case 'patch': {
      if (ids.length < 2 || ids.length > 4) {
        return createFail(
          `四边补面需要 2–4 条边界曲线（当前 ${ids.length} 条）；创建时需要恰好 4 条。`,
        )
      }
      const boundaryPoints = []
      for (let index = 0; index < objects.length; index += 1) {
        const boundary = objects[index]
        const points = openWirePointsOf(document, boundary)
        if (points === null) {
          return createFail(
            `四边补面的第 ${index + 1} 条边界 ${String(boundary.id)} 解析不出至少 2 个顶点。`,
          )
        }
        boundaryPoints.push(points)
      }
      if (ids.length !== 4) {
        return createFail(
          `四边补面创建需要恰好 4 条边界曲线（当前 ${ids.length} 条）：v4 契约与内核只支持` +
            '四边；请再选边界（选择顺序就是环顺序）。',
        )
      }
      return {
        ok: true,
        selection: {
          kind,
          boundaries: objects.map((object) => object.id),
          // 环顺序就是选择顺序：预览按这个顺序建 patch 面，用户改选即刻反映。
          boundaryPoints,
        },
      }
    }
    default:
      return createFail(`未知的曲面创建 kind：${String(kind)}。`)
  }
}

/** 对话框里的选择摘要：明确顺序，避免"圈选了一堆但不知道哪条是第 1 段"。 */
export function describeSurfaceCreateSelection(geoState, kind) {
  const { ids, objects, missing } = selectedCurveObjects(geoState)
  if (missing.length > 0) return `选择已失效：${missing.join('、')} 不存在。`
  if (ids.length === 0) return '尚未选中曲线。'
  const rows = objects.map(
    (object, index) => `${index + 1}. ${String(object.id)}（${String(object.kind)}）`,
  )
  if (kind === 'loft') return `截面顺序：${rows.join('；')}`
  if (kind === 'patch') return `边界环顺序：${rows.join('；')}`
  return `选中曲线：${rows.join('；')}`
}

/** 解析 & 校验曲面 options（扁平 JSON 标量键值袋，与 bio-geo 校验同口径）。 */
export function normalizeSurfaceOptions(value) {
  if (value === undefined || value === null) return { ok: true, options: {} }
  if (!isRecord(value)) return createFail('options 必须是扁平对象（键值袋）。')
  const entries = Object.entries(value)
  if (entries.length > 32) {
    return createFail(`options 最多 32 项（当前 ${entries.length} 项）。`)
  }
  const options = {}
  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > 64) {
      return createFail('options 的键长度必须在 1..64 字符之间。')
    }
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      options[key] = entry
      continue
    }
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      options[key] = entry
      continue
    }
    return createFail(
      `options.${key} 的值只能是字符串/布尔/有限数字（嵌套结构等内核契约明确后再支持）。`,
    )
  }
  return { ok: true, options }
}

/** 解析「额外选项」文本框：空/`{}` 合法；非法 JSON / 嵌套/数组给原文式原因。 */
export function parseSurfaceOptionsText(text) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: true, options: {} }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return createFail(
      `额外选项不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!isRecord(raw)) return createFail('额外选项必须是 JSON 对象（例如 {"cap":true}）。')
  return normalizeSurfaceOptions(raw)
}

/**
 * 把对话框字段（闭合/实体复选框 + 额外 JSON）合成 options。
 *
 * 闭合/实体目前**只透传**：文档层与内核契约还没有这两个键的语义，先随对象保存
 * 并在 surface-spec 里透出，避免"UI 上设了、一存就丢"。额外 JSON 里的同名键
 * 被复选框覆盖（复选框是更显式的意图）。
 */
export function surfaceOptionsFromFields(fields = {}) {
  const extra = parseSurfaceOptionsText(
    typeof fields.extraOptions === 'string' ? fields.extraOptions : '',
  )
  if (!extra.ok) return extra
  const options = { ...extra.options }
  if (fields.closed === true) options.closed = true
  if (fields.solid === true) options.solid = true
  return normalizeSurfaceOptions(options)
}

/** 拉伸：方向向量归一化 × 距离；方向为零/距离非正都内联报错（不静默夹值）。 */
export function buildExtrudeVector(values = {}) {
  const { dx, dy, dz, distance } = values
  for (const [field, value] of [
    ['dx', dx],
    ['dy', dy],
    ['dz', dz],
  ]) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, code: 'surface-create-invalid', field, message: '拉伸方向必须是有限数。' }
    }
  }
  const length = Math.hypot(dx, dy, dz)
  if (!(length > 0)) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'dx',
      message: '拉伸方向向量不能为零（dx/dy/dz 不能全为 0）。',
    }
  }
  if (typeof distance !== 'number' || !Number.isFinite(distance) || !(distance > 0)) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'distance',
      message: '拉伸距离必须大于 0（米）。',
    }
  }
  const scale = distance / length
  return { ok: true, vector: [dx * scale, dy * scale, dz * scale] }
}

/** 旋转：轴原点/方向 + 角度（度，对话框口径）→ 文档口径（米、弧度）。 */
export function buildRevolveAxis(values = {}) {
  for (const field of ['ox', 'oy', 'oz', 'dx', 'dy', 'dz']) {
    const value = values[field]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        ok: false,
        code: 'surface-create-invalid',
        field,
        message: '旋转轴原点/方向必须是有限数。',
      }
    }
  }
  const length = Math.hypot(values.dx, values.dy, values.dz)
  if (!(length > 0)) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'dx',
      message: '旋转轴方向向量不能为零（dx/dy/dz 不能全为 0）。',
    }
  }
  const angle = values.angleDegrees
  if (typeof angle !== 'number' || !Number.isFinite(angle) || !(angle > 0) || angle > 360) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'angle',
      message: '旋转角必须在 (0, 360] 度之间（360 表示整圈）。',
    }
  }
  return {
    ok: true,
    axisOrigin: [values.ox, values.oy, values.oz],
    axisDirection: [values.dx, values.dy, values.dz],
    angle: (angle * Math.PI) / 180,
  }
}

/**
 * 选择 + 对话框参数 → `POST /api/geo/objects` 的请求体。
 *
 * 只做本地确定性校验（方向/轴/角度/options）；引用存在性、闭合性、共面性已在
 * `resolveSurfaceCreateSelection` 复核。返回体与 v4 字段一一对应，**不改 schema**。
 */
export function buildSurfaceCreatePayload(kind, selection, values = {}) {
  if (!isRecord(selection) || selection.kind !== kind) {
    return createFail('曲面选择已失效，请重新选择。')
  }
  const optionsResult = normalizeSurfaceOptions(values.options)
  if (!optionsResult.ok) return optionsResult
  const options = optionsResult.options
  const withOptions = (payload) =>
    Object.keys(options).length > 0 ? { ...payload, options } : payload
  switch (kind) {
    case 'planar':
      if (!Array.isArray(selection.boundaries) || selection.boundaries.length === 0) {
        return createFail('平面面缺少边界曲线。')
      }
      // v4 的 GeoPlanarSurfaceDef 没有 options 字段（HTTP 白名单也不收）：
      // 平面面的生成选项无处保存，显式拒绝而不是发出必 400 的请求。
      if (Object.keys(options).length > 0) {
        return createFail('平面面 v4 schema 没有 options 字段；closed/solid/额外选项对它不适用。')
      }
      return { ok: true, payload: { kind: 'planar-surface', boundaries: [...selection.boundaries] } }
    case 'extrude': {
      if (typeof selection.profile !== 'string') return createFail('拉伸面缺少闭合轮廓曲线。')
      const vector = buildExtrudeVector(values)
      if (!vector.ok) return vector
      return {
        ok: true,
        payload: withOptions({
          kind: 'extrude-surface',
          profile: selection.profile,
          vector: vector.vector,
        }),
      }
    }
    case 'revolve': {
      if (typeof selection.profile !== 'string') return createFail('旋转面缺少闭合轮廓曲线。')
      // 对话框传 angleDegrees；直接调用方用 angle 也认（同一份输入，不另造契约）。
      const axis = buildRevolveAxis({ ...values, angleDegrees: values.angleDegrees ?? values.angle })
      if (!axis.ok) return axis
      return {
        ok: true,
        payload: withOptions({
          kind: 'revolve-surface',
          profile: selection.profile,
          axisOrigin: axis.axisOrigin,
          axisDirection: axis.axisDirection,
          angle: axis.angle,
        }),
      }
    }
    case 'loft':
      if (!Array.isArray(selection.sections) || selection.sections.length < 2) {
        return createFail('放样面至少需要 2 条截面曲线。')
      }
      return { ok: true, payload: withOptions({ kind: 'loft-surface', sections: [...selection.sections] }) }
    case 'sweep':
      if (typeof selection.rail !== 'string' || typeof selection.profile !== 'string') {
        return createFail('扫掠面需要 1 条轨道 + 1 条闭合轮廓。')
      }
      return {
        ok: true,
        payload: withOptions({
          kind: 'sweep-surface',
          rail: selection.rail,
          profile: selection.profile,
        }),
      }
    case 'patch':
      if (!Array.isArray(selection.boundaries) || selection.boundaries.length !== 4) {
        return createFail('四边补面创建需要恰好 4 条边界曲线。')
      }
      return {
        ok: true,
        payload: withOptions({ kind: 'patch-surface', boundaries: [...selection.boundaries] }),
      }
    default:
      return createFail(`未知的曲面创建 kind：${String(kind)}。`)
  }
}

/**
 * 选择 + 参数 → **内核** `GeoSurfaceSpec`（P289 实时预览用）。
 *
 * 与 `buildSurfaceCreatePayload` 的关系：payload 是文档层 v4 请求体（引用曲线
 * id，服务端再解析成点列）；预览需要在**写文档之前**让内核先建一张临时面，
 * 所以这里把选择里已经算好的多边形/采样点直接映射成内核 spec。
 *
 * 与 `bio-geo` 的 `resolveBaseSurface` 逐字段对齐（同一份判别联合）：
 *  - planar → points；extrude → profile + vector；revolve → profile + 轴 + 弧度；
 *  - loft → sections；sweep → profile + path；patch → boundaries。
 *
 * 失败口径与 payload 相同：本地确定性校验（零方向/零距离/越界角）返回原因，
 * 调用方把原因留在提示行、不发预览请求。
 *
 * @param {'planar'|'extrude'|'revolve'|'loft'|'sweep'|'patch'} kind
 * @param {object} selection `resolveSurfaceCreateSelection` 的 selection
 * @param {object} [values] 参数（dx/dy/dz/distance/ox/oy/oz/angleDegrees）
 * @returns {{ok:true, spec:object} | {ok:false, message:string}}
 */
export function buildSurfacePreviewSpec(kind, selection, values = {}) {
  if (!isRecord(selection) || selection.kind !== kind) {
    return createFail('曲面选择已失效，请重新选择。')
  }
  switch (kind) {
    case 'planar': {
      const points = Array.isArray(selection.polygons) ? selection.polygons[0] : undefined
      if (!Array.isArray(points) || points.length < 3) return createFail('平面面缺少边界多边形。')
      return { ok: true, spec: { kind: 'planar', points } }
    }
    case 'extrude': {
      const profile = selection.polygon
      if (!Array.isArray(profile) || profile.length < 3) return createFail('拉伸面缺少轮廓多边形。')
      const vector = buildExtrudeVector(values)
      if (!vector.ok) return vector
      return { ok: true, spec: { kind: 'extrude', profile, vector: vector.vector } }
    }
    case 'revolve': {
      const profile = selection.polygon
      if (!Array.isArray(profile) || profile.length < 3) return createFail('旋转面缺少轮廓多边形。')
      const axis = buildRevolveAxis({
        ...values,
        angleDegrees: values.angleDegrees ?? values.angle,
      })
      if (!axis.ok) return axis
      return {
        ok: true,
        spec: {
          kind: 'revolve',
          profile,
          axisOrigin: axis.axisOrigin,
          axisDirection: axis.axisDirection,
          angle: axis.angle,
        },
      }
    }
    case 'loft': {
      const sections = Array.isArray(selection.polygons) ? selection.polygons : []
      if (sections.length < 2) return createFail('放样面至少需要 2 条截面多边形。')
      return { ok: true, spec: { kind: 'loft', sections } }
    }
    case 'sweep': {
      const profile = selection.profilePolygon
      const path = selection.railPoints
      if (!Array.isArray(profile) || profile.length < 3) return createFail('扫掠面缺少轮廓多边形。')
      if (!Array.isArray(path) || path.length < 2) return createFail('扫掠面缺少轨道采样点。')
      return { ok: true, spec: { kind: 'sweep', profile, path } }
    }
    case 'patch': {
      const boundaries = Array.isArray(selection.boundaryPoints) ? selection.boundaryPoints : []
      if (boundaries.length < 2 || boundaries.length > 4) {
        return createFail('四边补面需要 2–4 条边界多边形。')
      }
      return { ok: true, spec: { kind: 'patch', boundaries } }
    }
    default:
      return createFail(`未知的曲面创建 kind：${String(kind)}。`)
  }
}

/* ──────────────── 按曲线创建的命令表（P238） ──────────────── */function createIcons() {
  return {
    planar: svg(
      '<path d="M4 16l5-9 11 3-5 9-11-3z"/>' +
        '<circle cx="4" cy="16" r="1.3" fill="currentColor" stroke="none"/>' +
        '<circle cx="9" cy="7" r="1.3" fill="currentColor" stroke="none"/>' +
        '<circle cx="20" cy="10" r="1.3" fill="currentColor" stroke="none"/>' +
        '<circle cx="15" cy="19" r="1.3" fill="currentColor" stroke="none"/>',
    ),
    surface: svg('<path d="M4 16l4-9 12 3-4 9-12-3z"/><path d="M8 7l12 3M4 16l12 3"/>'),
    extrude: svg('<path d="M4 15l4-8h9l-4 8H4z"/><path d="M8 7v8M17 7v8M4 15l3-2M17 7l-3 2"/>'),
    revolve: svg('<path d="M12 3v18"/><path d="M7 7c4-2 8-2 10 0M7 17c4 2 8 2 10 0"/><path d="M17 5l2 2-2 2M17 15l2 2-2 2"/>'),
    loft: svg('<path d="M4 8h8l4 3H8L4 8z"/><path d="M4 8v10h8v-7M12 8l4 3v10l-4-3M8 18l4 3 4-3"/>'),
    sweep: svg('<path d="M3 17c4-1 5-9 9-9s5 6 9 5"/><path d="M8 13l-2 4 4 1M16 8l3-1 1 4"/>'),
    patch: svg('<path d="M4 18c2-8 6-12 16-14"/><path d="M4 18c6 1 12 0 16-14"/><path d="M12 3v15"/>'),
  }
}

const SURFACE_CREATE_HINTS = Object.freeze({
  planar: '命令启动后提示选择 1 条闭合平面曲线，Enter 创建平面面（引用曲线，改曲线后重建）；一条 undo',
  extrude: '命令启动后逐步提示轮廓 / 方向 / 距离（默认 CPlane 法向、1 m）；Enter 接受默认，Esc 零写入取消',
  revolve: '命令启动后逐步提示轮廓 / 轴起点 / 轴方向 / 角度（默认 Z 法向、360°）；Enter 接受默认',
  loft: '命令启动后提示按顺序选择 ≥2 条闭合截面曲线，确认后创建 loft-surface；一条 undo',
  sweep: '命令启动后提示选择 1 条开放轨道 + 1 条闭合轮廓，确认后创建 sweep-surface',
  patch: '命令启动后提示按环顺序选择 4 条边界曲线，确认后创建 patch-surface',
})

/**
 * 构造按曲线创建曲面的命令表（P238；P289 改为命令行逐步提示）。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照（document/selectedIds/loaded/busy）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {Record<string, () => Promise<object>|object>} options.actions 每条 kind 的
 *   命令行提示会话入口（返回 `{awaitSelection:true, prompt}` 时命令栏保持打开）
 */
export function createGeoSurfaceCreateCommands({
  getGeoState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const icons = createIcons()

  /**
   * 执行一条命令的提示会话入口。
   *
   * 关键约束：`run` 在**同步**路径上必须把 `{awaitSelection, prompt}` 直接返回，
   * 因为命令栏（`executeCommandById`）只在 `command.run()` 的同步返回值里读
   * 这个字段来决定“保持命令栏打开、显示提示行”。提示会话入口本身是同步的，
   * 所以这里不能用 `async` 包一层把回执变成 Promise。
   */
  function run(kind) {
    let result
    try {
      result = actions[kind]()
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
      refresh()
      return { ok: false }
    }
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      // 异步入口（老宿主/测试注入 Promise）：先交回执，收尾在 then 里做。
      return Promise.resolve(result).then(
        (resolved) => finishRun(kind, resolved),
        (error) => {
          report(error instanceof Error ? error.message : String(error), 'error')
          refresh()
          return { ok: false }
        },
      )
    }
    return finishRun(kind, result)
  }

  function finishRun(kind, result) {
    // 会话已启动（等用户输入/已画出预览）不是失败：原因写在提示行里，
    // 不再额外弹 toast（否则同一条错误会出现两次）。
    if (
      result !== null &&
      typeof result === 'object' &&
      result.ok === false &&
      result.active !== true
    ) {
      report(
        typeof result.message === 'string' && result.message !== ''
          ? result.message
          : `${SURFACE_CREATE_LABELS[kind] ?? '曲面'}启动失败。`,
        'error',
      )
    }
    refresh()
    if (result !== null && typeof result === 'object') {
      // `awaitSelection` 是命令栏的“等待用户输入”回执：output 显示提示行、
      // 命令栏不关闭，Enter/Esc 继续落回本会话。
      if (result.awaitSelection === true) {
        return {
          ok: result.ok !== false,
          awaitSelection: true,
          prompt: typeof result.prompt === 'string' ? result.prompt : '',
        }
      }
      return { ok: result.ok !== false }
    }
    return { ok: true }
  }

  return SURFACE_CREATE_KINDS.map((kind, index) => {
    const selection = SURFACE_CREATE_SELECTION[kind]
    return {
      id: SURFACE_CREATE_COMMAND_IDS[kind],
      title: `${SURFACE_CREATE_LABELS[kind]}…`,
      tab: 'model',
      group: 'cad3d-surface-create',
      groupLabel: '创建',
      order: 430 + index,
      size: 'small',
      icon: icons[kind],
      // P289：六种都先把“选择”移到执行阶段（Rhino 口径：命令先启动，再提示
      // 选曲线）；有预选时直接进入参数提示，无预选时进入 awaitSelection。
      enabled: () => surfaceCreateCommandReason(getGeoState()) === null,
      disabledReason: () => surfaceCreateCommandReason(getGeoState()) ?? '',
      run: () => run(kind),
      hint: SURFACE_CREATE_HINTS[kind],
      selection,
    }
  })
}
