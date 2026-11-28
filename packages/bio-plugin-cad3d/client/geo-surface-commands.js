/**
 * 曲面编辑命令（建模页「曲面编辑」组，P192/M3 收尾）。
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.surface.sew` | 缝合曲面… | ≥2 个生成曲面文档对象（拉伸/旋转/放样/扫掠/补面/矩形面） |
 * | `cad3d.surface.trim` | 修剪曲面… | 恰好 1 个生成曲面文档对象 |
 *
 * 本文件是**纯描述符 + 纯 builder**：不碰 DOM、不发请求。命令层判断
 * "为什么点不了"；真正的 surfaceId 确保、内核 POST 与结果采纳由 `index.js`
 * 注入的 actions 完成。失败原文由 `notify` 原样显示（不加工内核 message）。
 *
 * 为什么命令 id 用 `cad3d.surface.*` 而不是 `cad3d.brep.*`：这两个操作编辑的是
 * **曲面**（输入是文档曲面对象），结果恰好与 B-rep 编辑共用 `brep-N` 结果列表；
 * id 表达输入域，分组表达能力域。
 */

import { findObject, isSurfaceObject } from './geo-model.js'
import { normalizeCPlane } from './geo-cplane.js'

/** 曲面编辑操作（与内核 `GeoBrepSurfaceOpKind` 一致）。 */
export const SURFACE_EDIT_KINDS = Object.freeze(['sew', 'trim'])

/** 通知里的操作名（命令标题另有稳定文案）。 */
export const SURFACE_EDIT_LABELS = Object.freeze({
  sew: '缝合曲面',
  trim: '修剪曲面',
})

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
  return isSurfaceObject(object)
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
 * @param {'sew'|'trim'} mode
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
  const notSurface = objects.find((object) => !isGeneratedSurfaceObject(object))
  if (notSurface !== undefined) {
    return `只接受曲面对象；选中的 ${String(notSurface.id)} 不是曲面（kind=${String(notSurface.kind)}）。`
  }
  if (mode === 'sew' && objects.length < 2) {
    return `缝合至少需要 2 个曲面（当前选中 ${objects.length} 个）。`
  }
  if (mode === 'trim' && objects.length !== 1) {
    return `修剪需要恰好 1 个曲面（当前选中 ${objects.length} 个）。`
  }
  return null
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
 * 构造曲面编辑命令表。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照（document/selectedIds/loaded/busy）
 * @param {() => object} options.getKernelState 实体会话快照（kernel.ready/busy）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {{sew: () => Promise<object>, trim: () => Promise<object>}} options.actions
 */
export function createGeoSurfaceCommands({
  getGeoState,
  getKernelState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const reasonFor = (mode) => () => surfaceEditReason(getGeoState(), getKernelState(), mode)

  const command = (id, title, order, icon, mode, action, hint) => {
    const reason = reasonFor(mode)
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

  return [
    command(
      'cad3d.surface.sew',
      '缝合曲面…',
      445,
      'sew',
      'sew',
      () => actions.sew(),
      '选中 ≥2 个曲面，按内核容差缝成壳/复合体；结果进 B-rep 结果列表',
    ),
    command(
      'cad3d.surface.trim',
      '修剪曲面…',
      446,
      'trim',
      'trim',
      () => actions.trim(),
      '选中 1 个曲面，按当前工作平面（可沿法向偏移）修剪；结果进 B-rep 结果列表',
    ),
  ]
}
