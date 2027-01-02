import { t } from './i18n.js'
/**
 * 对话框打开入口（P325）：**优先平台统一壳**。
 *
 * ## 为什么需要这一层
 *
 * 平台在 P318 给了 `api.openDialogShell`：标题/说明/正文/页脚/错误条/尺寸档/
 * 焦点策略/关闭焦点归还都由 bio-ui 负责。但结构工作台的 20 来个对话框仍是
 * 各自 `api.openDialog({...})`，于是：
 *
 *  - 标题下的说明有的有、有的没有（同一个 `description` 字段各写各的）；
 *  - 窗口宽度是 460–1080 的散点（`size` 档位与显式 `width/height` 混用）；
 *  - 错误显示位置各不相同（有的正文内联、有的页脚上方）；
 *  - 关闭后焦点回不到打开前的控件（平台 `openDialog` 本身处理了，但那些
 *    自建窗口的路径没有）。
 *
 * 这里的迁移是**只换打开函数**：`DialogShellHandle` 继承 `DialogHandle`，
 * `handle.body / footer / setError / setOnSubmit / close / onClose` 全部继续
 * 可用，所以调用点的正文/页脚/业务逻辑一行都不用改。
 *
 * ## 旧宿主怎么办
 *
 * 嵌入式宿主或单测替身可能只有 `api.openDialog`：退回它，行为与 P318 之前
 * 完全一致。两个能力都没有时，调用方按原来的错误路径处理（`canOpenDialog`
 * 返回 false），不静默当成"用户取消"。
 */

/**
 * 宿主是否提供了对话框能力（壳或旧窗口）。
 *
 * @param {unknown} api 客户端插件 facade
 * @returns {boolean}
 */
export function canOpenDialog(api) {
  if (api === null || typeof api !== 'object') return false
  return typeof api.openDialogShell === 'function' || typeof api.openDialog === 'function'
}

/**
 * 打开一个对话框；有平台壳时走壳，否则退回旧 `openDialog`。
 *
 * @template T
 * @param {object} api 客户端插件 facade
 * @param {object} options 与 `DialogOptions` 同形（壳额外接受 `description`/
 *   `actions`/`content`，旧 `openDialog` 会忽略未知字段）
 * @returns {T} 对话框句柄（`DialogShellHandle` 或 `DialogHandle`）
 */
export function openWorkbenchDialog(api, options) {
  if (!canOpenDialog(api)) {
    throw new Error(
      t('workbench.auto.36448f67e8') +
        t('workbench.auto.8885e0db3a'),
    )
  }
  const open = typeof api.openDialogShell === 'function' ? api.openDialogShell : api.openDialog
  return open(options)
}
