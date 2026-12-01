/**
 * 镜像 / 阵列命令表（P211）。
 *
 * 与 `geo-edit-commands.js` 的关系：那边已有移动/旋转/缩放/复制，这里只补
 * 「镜像…」与「阵列…」两条命令，并复用同一份变换选择元数据
 * `transformSelectionSpec`——选中的对象必须存在、可见、未锁定、且不是标注；
 * 无选择时命令进入 `awaitSelection`，预选满足则直接开对话框。
 *
 * 本文件仍是**纯描述符**：不碰 DOM、不发请求；对话框、当前 CPlane 解析、
 * 批量 create/update 都由 `index.js` 注入的 actions 完成。
 */

import { editStateReason, transformSelectionSpec } from './geo-edit-commands.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  // 镜像：一条竖线 + 两侧对称的折线，一眼看出“关于中间平面翻过去”。
  mirror: svg(
    '<path d="M12 3v18" stroke-dasharray="3 2"/>' +
      '<path d="M8 7L4 12l4 5M16 7l4 5-4 5"/>',
  ),
  // 阵列：3×2 的点阵，右下角一个高亮，表示“复制成多份”。
  array: svg(
    '<rect x="3" y="4" width="4" height="4"/><rect x="10" y="4" width="4" height="4"/>' +
      '<rect x="17" y="4" width="4" height="4"/><rect x="3" y="12" width="4" height="4"/>' +
      '<rect x="10" y="12" width="4" height="4"/><rect x="17" y="12" width="4" height="4" fill="currentColor" fill-opacity="0.25"/>',
  ),
}

/** 命令 id：与既有 `cad3d.edit.*` 并列，不覆盖任何已有命令。 */
export const MIRROR_ARRAY_COMMAND_IDS = Object.freeze({
  mirror: 'cad3d.edit.mirror',
  array: 'cad3d.edit.array',
})

/**
 * 构造镜像/阵列命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{mirror: () => Promise<object>|object, array: () => Promise<object>|object}} options.actions
 */
export function createGeoMirrorArrayCommands({
  getState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '镜像/阵列操作失败。',
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command({ id, title, order, icon, action, hint, selection }) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-edit',
      groupLabel: '编辑',
      order,
      size: 'small',
      icon: ICONS[icon],
      // C1：可用性只看 loaded/busy；选择走 selection 元数据，无选择时进入
      // awaitSelection，预选满足直接开对话框（与 P242 的删除/隐藏同口径）。
      enabled: () => editStateReason(getState()) === '',
      disabledReason: () => editStateReason(getState()),
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
      ...(selection === undefined ? {} : { selection }),
    }
  }

  return [
    command({
      id: MIRROR_ARRAY_COMMAND_IDS.mirror,
      title: '镜像…',
      order: 562,
      icon: 'mirror',
      action: () => actions.mirror(),
      selection: transformSelectionSpec('镜像'),
      hint:
        '选取要镜像的对象：预选直接执行，否则先进入选择；' +
        '再选择镜像平面（当前 CPlane 或世界 XY/YZ/ZX）：复制保留源对象并选中副本，' +
        '移动直接反射原对象；两种模式都是一条 undo',
    }),
    command({
      id: MIRROR_ARRAY_COMMAND_IDS.array,
      title: '阵列…',
      order: 564,
      icon: 'array',
      action: () => actions.array(),
      selection: transformSelectionSpec('阵列'),
      hint:
        '选取要阵列的对象：预选直接执行，否则先进入选择；' +
        '再选择矩形（X/Y/Z 数量 1–50、总数 ≤500）或环形（2–200 份、0–360°）复制阵列；' +
        '源保留、副本选中，一次批量创建 = 一条 undo',
    }),
  ]
}
