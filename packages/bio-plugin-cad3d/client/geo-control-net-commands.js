/**
 * 原生控制网命令（S5/P258）**描述符层**：可用性、参数校验、命令表。
 *
 * 与 `geo-surface-analysis.js` 同构：本文件只做"为什么点不了 + 建什么参数"，
 * 真正的请求与覆盖层更新由 `index.js` 注入的 actions 完成。
 *
 * 四条命令（功能区「曲面 → 控制网」组）：
 *
 * | 命令 id | 作用 | 可用条件 |
 * |---|---|---|
 * | `cad3d.surface.control-net` | 控制网曲面…（建/显示） | 原生 sidecar 可用 |
 * | `cad3d.surface.control-pole` | 移动极点…（SetPole） | 已有控制网 |
 * | `cad3d.surface.control-net-rebuild` | 重建控制网面 | 已有控制网 |
 * | `cad3d.surface.control-net-off` | 关闭控制网 | 已有控制网 |
 *
 * **能力表 false 时明确禁用**：理由来自原生可用性视图（无 binary / 握手失败 /
 * 该构建未声明控制网），命令 `disabledReason` 就是该原文；`enabled()` 为 false
 * 时命令不会发请求，也不会伪造一个控制网。
 *
 * 为什么"建/显示"是一条命令：原生控制网在 sidecar session 里，读回控制网与
 * 重建未修剪面是同一次链路的两个产物；把"建"和"显示"拆成两步会让用户看到
 * "建好了但没显示"的中间态。
 */

import {
  CONTROL_NET_COMMAND_IDS,
  buildDefaultControlNetSpec,
  buildControlNetSpecFromSelection,
  controlNetReason,
} from './geo-control-net.js'

/** 图标（24×24 stroke）。 */
function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  show: svg('<path d="M4 4h16v16H4z"/><path d="M8 8h8v8H8z" opacity="0.5"/><path d="M4 12h16M12 4v16"/>'),
  pole: svg('<path d="M4 18l5-5 4 3 7-9"/><circle cx="9" cy="13" r="1.6"/><circle cx="13" cy="16" r="1.6"/><circle cx="20" cy="7" r="1.6"/>'),
  rebuild: svg('<path d="M4 12a8 8 0 1 1 2.4 5.7"/><path d="M4 12H8M4 12V8"/>'),
  off: svg('<path d="M5 5l14 14"/><path d="M4 4h16v16H4z" opacity="0.4"/>'),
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
            : '原生控制网操作失败。'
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
 * 构造控制网命令表。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照
 * @param {() => object} options.getControlState 控制网会话快照（status/net/busy）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {{show:Function,pole:Function,rebuild:Function,off:Function}} options.actions
 */
export function createGeoControlNetCommands({
  getGeoState,
  getControlState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  /** 能力原因：null = 原生可用。 */
  const capabilityReason = () => controlNetReason(getControlState()?.status ?? null)

  /** 已有控制网的原因：null = 可以操作。 */
  const existingReason = () => {
    const state = getControlState()
    const capability = capabilityReason()
    if (capability !== null) return capability
    if (state?.busy === true) return '正在执行原生控制网操作，请稍候。'
    if (state?.net === null || state?.net === undefined) {
      return '还没有控制网曲面：先运行「控制网曲面…」建一张。'
    }
    return null
  }

  /** 建/显示：原生可用即可（未选中曲面时用默认 3×3 控制网）。 */
  const createReason = () => {
    const capability = capabilityReason()
    if (capability !== null) return capability
    const state = getControlState()
    if (state?.busy === true) return '正在执行原生控制网操作，请稍候。'
    const geo = getGeoState()
    if (geo?.busy === true) return '正在执行几何操作，请稍候。'
    const ids = Array.isArray(geo?.selectedIds) ? geo.selectedIds : []
    if (ids.length > 1) return `控制网一次只处理 1 张曲面（当前选中 ${ids.length} 个对象）。`
    const built = buildControlNetSpecFromSelection(geo ?? {})
    if (ids.length === 1 && built.ok !== true) return built.message
    return null
  }

  const command = (id, title, order, icon, reason, action, hint, extra = {}) => ({
    id,
    title,
    tab: 'model',
    group: 'cad3d-surface-net',
    groupLabel: '控制网',
    order,
    size: 'small',
    icon: ICONS[icon],
    enabled: () => reason() === null,
    disabledReason: () => reason() ?? '',
    // 禁用时即使被直接调用（命令行/脚本）也只报告原因：能力不可用就不发请求，
    // 不从一条被禁用的命令里"钻"出一个原生会话。
    run: () => {
      const disabled = reason()
      if (disabled !== null) {
        report(disabled, 'error')
        return
      }
      return runAction(action, report, refresh)
    },
    ...(hint === undefined ? {} : { hint }),
    ...extra,
  })

  return [
    command(
      CONTROL_NET_COMMAND_IDS.show,
      '控制网曲面…',
      460,
      'show',
      createReason,
      () => actions.show(),
      '原生 sidecar：用极点网建 B 样条曲面并显示控制网 + 未修剪面（不写文档）；未选中曲面时用默认 3×3 控制网',
    ),
    command(
      CONTROL_NET_COMMAND_IDS.pole,
      '移动极点…',
      461,
      'pole',
      existingReason,
      () => actions.pole(),
      'SetPole：输入极点 (u,v) 的新坐标 → 重建未修剪面（原生 sidecar；每次一个极点）',
    ),
    command(
      CONTROL_NET_COMMAND_IDS.rebuild,
      '重建控制网面',
      462,
      'rebuild',
      existingReason,
      () => actions.rebuild(),
      '按当前控制网重建未修剪面并刷新网格/面积（只读刷新，不改控制网）',
    ),
    command(
      CONTROL_NET_COMMAND_IDS.off,
      '关闭控制网',
      463,
      'off',
      existingReason,
      () => actions.off(),
      '关闭原生控制网会话并释放 sidecar 曲面/进程；覆盖层清空',
    ),
  ]
}

/**
 * 建控制网时的 spec：优先用选中四角曲面（2×2 精确极点），否则默认 3×3。
 *
 * 返回 `{ok, spec, source:'selection'|'default', objectId?}`，供命令层决定提示文案。
 */
export function resolveControlNetSpec(geoState, defaultSpec = buildDefaultControlNetSpec) {
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  if (ids.length === 0) {
    return { ok: true, spec: defaultSpec(), source: 'default' }
  }
  const built = buildControlNetSpecFromSelection(geoState ?? {})
  if (built.ok !== true) return built
  return { ok: true, spec: built.spec, source: 'selection', objectId: built.objectId }
}
