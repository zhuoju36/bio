/**
 * 块命令表（P241）：创建块 / 插入块 / 炸开实例 / 块实例变换。
 *
 * 与其它 `geo-*-commands.js` 一样是**纯描述符**：不碰 DOM、不发请求。
 * 对话框、脚本事务（创建定义 + 替换实例 + 删除原对象）与 `/api/geo/block/explode`
 * 都由 `index.js` 注入的 actions 完成。
 *
 * 启用判据放在这里而不是按钮回调里：功能区禁用态、命令行执行、浏览器行按钮
 * 三处用同一句话解释“为什么点不了”。
 */

import { blockDefinitionsIn, isBlockDefinition, isBlockInstance } from './geo-model.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  // 创建块：一块拼图从散件里合起来。
  create: svg(
    '<path d="M4 7l6-3 6 3-6 3-6-3z"/><path d="M4 12l6 3 6-3"/>' +
      '<path d="M4 17l6 3 6-3"/><path d="M18 6l3 2-3 2"/>',
  ),
  // 插入块：方块落到插入点。
  insert: svg(
    '<rect x="4" y="4" width="9" height="9" rx="1"/>' +
      '<path d="M17 9v10M12 14h10" stroke-dasharray="2 2"/>' +
      '<path d="M9 17l-3 3-2-2 3-3"/>',
  ),
  // 炸开：方块裂成三片。
  explode: svg(
    '<rect x="4" y="4" width="7" height="7" rx="1"/>' +
      '<rect x="13" y="3" width="7" height="7" rx="1"/>' +
      '<rect x="4" y="13" width="7" height="7" rx="1"/>' +
      '<path d="M13 13l7 7M20 13l-7 7"/>',
  ),
  // 变换：三个轴向箭头。
  transform: svg(
    '<path d="M12 21V3M12 3l-3 4M12 3l3 4"/>' +
      '<path d="M3 12h18M21 12l-4-3M21 12l-4 3"/>' +
      '<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  ),
}

/** 块命令 id（与既有 `cad3d.*` 命名并列，不覆盖任何已有命令）。 */
export const BLOCK_COMMAND_IDS = Object.freeze({
  create: 'cad3d.block.create',
  insert: 'cad3d.block.insert',
  explode: 'cad3d.block.explode',
  edit: 'cad3d.block.edit',
})

function selectedObjects(state) {
  const document = state?.document
  const ids = Array.isArray(state?.selectedIds) ? state.selectedIds : []
  const objects = Array.isArray(document?.objects) ? document.objects : []
  return ids
    .map((id) => objects.find((object) => object?.id === id))
    .filter((object) => object !== undefined)
}

/** 创建块：至少一个可见/未锁定的模型空间对象，且不能直接选块定义。 */
export function blockCreateReason(state) {
  if (state?.loaded !== true) return '几何文档尚未加载。'
  if (state?.busy === true) return '正在执行其它几何操作，请稍候。'
  const selected = selectedObjects(state)
  if (selected.length === 0) return '先选择要做成块的对象。'
  if (selected.some((object) => isBlockDefinition(object))) {
    return '块定义不能直接再做成块；请选择模型空间对象或块实例（嵌套块）。'
  }
  return null
}

/** 插入块：文档里至少有一份块定义。 */
export function blockInsertReason(state) {
  if (state?.loaded !== true) return '几何文档尚未加载。'
  if (state?.busy === true) return '正在执行其它几何操作，请稍候。'
  if (blockDefinitionsIn(state.document).length === 0) {
    return '文档里还没有块定义；先用「创建块…」建立一个。'
  }
  return null
}

/** 炸开：恰好选中一个块实例。 */
export function blockExplodeReason(state) {
  if (state?.loaded !== true) return '几何文档尚未加载。'
  if (state?.busy === true) return '正在执行其它几何操作，请稍候。'
  const selected = selectedObjects(state)
  if (selected.length !== 1) return '炸开块实例需要恰好选中一个块实例。'
  if (!isBlockInstance(selected[0])) return '选中的对象不是块实例。'
  return null
}

/** 实例变换：恰好选中一个块实例。 */
export function blockEditReason(state) {
  return blockExplodeReason(state)
}

/**
 * 构造块命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{create:Function, insert:Function, explode:Function, edit:Function}} options.actions
 */
export function createGeoBlockCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '块操作失败。',
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command({ id, title, order, icon, reason, action, hint }) {
    return {
      id,
      title,
      tab: 'edit',
      group: 'cad3d-block',
      groupLabel: '块',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => reason(getState()) === null,
      disabledReason: () => {
        const message = reason(getState())
        return message === null ? '' : message
      },
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  return [
    command({
      id: BLOCK_COMMAND_IDS.create,
      title: '创建块…',
      order: 700,
      icon: 'create',
      reason: blockCreateReason,
      action: () => actions.create(),
      hint:
        '把选中对象复制成块定义（局部坐标）；可选「保留原对象」或「替换为块实例」。' +
        '替换时定义、实例与删除原对象在同一脚本事务里完成（一条 undo）。',
    }),
    command({
      id: BLOCK_COMMAND_IDS.insert,
      title: '插入块…',
      order: 710,
      icon: 'insert',
      reason: blockInsertReason,
      action: () => actions.insert(),
      hint: '选择块定义、插入点、旋转角（度）与等比缩放；一次插入 = 一条 undo。',
    }),
    command({
      id: BLOCK_COMMAND_IDS.explode,
      title: '炸开块实例',
      order: 720,
      icon: 'explode',
      reason: blockExplodeReason,
      action: () => actions.explode(),
      hint:
        '把块实例展开成世界坐标普通几何（嵌套块递归展平）；一次事务 = 一条 undo。' +
        '非等比缩放/缺定义/成环会被拒绝并给出原文原因。',
    }),
    command({
      id: BLOCK_COMMAND_IDS.edit,
      title: '块实例变换…',
      order: 730,
      icon: 'transform',
      reason: blockEditReason,
      action: () => actions.edit(),
      hint: '编辑选中块实例的插入点/旋转/缩放；定义内部几何只读。',
    }),
  ]
}
