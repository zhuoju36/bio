/**
 * 荷载组合的自动生成：读取生成器清单、让用户选择生成器、调用数据源写入。
 *
 * 入口只属于「定义荷载组合」对话框（Ribbon 荷载页不再有独立的「生成组合」
 * 命令）。生成是文档写操作：仍复用写入口的锁定 / 求解守卫，成功后才通知并
 * 重读文档；失败原因原样交给调用方的通知 / 页脚错误条，不吞掉。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { guardModelEdit } from './lock-rules.js'
import { createDialogKit } from './load-editor-dialog.js'

export const GENERATE_COMBINATIONS_DIALOG_ID = 'struct-workbench.generate-combinations'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 规范化生成器清单。
 *
 * 数据源可能给 `[{ id, label }]`、`["id"]`、`{ generators: [...] }` 或
 * `{ list: [...] }`（桥接层版本不同）。**无法识别返回 `undefined`**（不是空数组）
 * ——前者是"宿主没提供清单"，后者是"提供了但没有生成器"，两者的下一步不同。
 *
 * @param {unknown} value
 * @returns {{ id: string, label: string }[] | undefined}
 */
export function normalizeGenerators(value) {
  const list = Array.isArray(value)
    ? value
    : Array.isArray(value?.generators)
      ? value.generators
      : Array.isArray(value?.list)
        ? value.list
        : undefined
  if (list === undefined) return undefined
  const generators = []
  for (const item of list) {
    if (typeof item === 'string' && item !== '') {
      generators.push({ id: item, label: item })
      continue
    }
    if (item === null || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || item.id === '') continue
    generators.push({
      id: item.id,
      label: typeof item.label === 'string' && item.label !== '' ? item.label : item.id,
    })
  }
  return generators.length === 0 ? undefined : generators
}

/**
 * 读数据源上的生成器清单（可选能力）。
 *
 * 返回 `undefined` = 宿主没提供/读失败；调用方据此退回 prompt 或报错。
 * 读失败不抛给命令调用方：清单缺失是装配状态，不是用户操作失败。
 */
export async function readCombinationGenerators(source) {
  if (source === null || typeof source !== 'object') return undefined
  for (const name of ['combinationGenerators', 'generators', 'listCombinationGenerators']) {
    const value = source[name]
    if (typeof value !== 'function') continue
    try {
      return normalizeGenerators(await value.call(source))
    } catch (error) {
      console.warn(`[bio-workbench-client] 读取组合生成器清单失败（${name}）`, error)
      return undefined
    }
  }
  return undefined
}

/**
 * 用平台非模态对话框让用户选生成器。
 *
 * @param {object} api
 * @param {readonly {id:string,label:string}[]} generators
 * @param {(message:string, kind?:string) => void} notify
 * @returns {Promise<string|undefined>} 取消 / 无法打开时返回 undefined
 */
function askGeneratorInDialog(api, generators, notify) {
  if (!canOpenDialog(api)) return undefined
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let handle
    try {
      // P155：与其它对话框同一套外壳（compact 档 + 页脚按钮 + ✕/Esc）。
      handle = openWorkbenchDialog(api, {
        id: GENERATE_COMBINATIONS_DIALOG_ID,
        title: t('workbench.load.generate-title'),
        size: 'compact',
        height: 240,
        modal: false,
        onClose: () => finish(undefined),
      })
    } catch (error) {
      notify(t('workbench.load.generate-dialog-failed', { message: messageOf(error) }), 'error')
      finish(undefined)
      return
    }
    const doc = handle?.body?.ownerDocument ?? globalThis.document
    if (handle === null || handle === undefined || doc === null || doc === undefined) {
      finish(undefined)
      return
    }
    const kit = createDialogKit(api, doc)
    const label = doc.createElement('label')
    label.className = 'bio-form-inline-title'
    label.textContent = t('workbench.load.generator-label')
    const select = kit.select({
      className: 'bio-generate-combinations-generator',
      options: generators.map((generator) => ({
        value: generator.id,
        label: generator.label,
      })),
      value: generators[0].id,
    })
    const note = kit.note(
      'bio-generate-combinations-note',
      t('workbench.load.generate-note', { count: generators.length }),
    )
    const content = kit.element('div', 'bio-dialog-form bio-dialog-form--padded')
    content.append(label, select.element, note)
    handle.body.append(content)

    const actions = kit.element('div', 'bio-dialog-footer-actions')
    const cancel = kit.button({
      label: t('dialog.cancel'),
      className: 'bio-generate-combinations-cancel',
      size: 'sm',
      variant: 'secondary',
      onClick: () => {
        handle.close?.()
        finish(undefined)
      },
    })
    const confirm = kit.button({
      label: t('workbench.dialog.generate'),
      className: 'bio-generate-combinations-confirm',
      size: 'sm',
      variant: 'primary',
      onClick: () => {
        const value = select.value
        // 先落定选择再关窗：真实对话框的 close 会同步回调 onClose，若先 close，
        // onClose 会把结果抢先固定成 undefined，用户选中的生成器就丢了。
        finish(typeof value === 'string' && value !== '' ? value : undefined)
        handle.close?.()
      },
    })
    actions.append(cancel.element, confirm.element)
    handle.footer.append(actions)
    handle.setOnSubmit?.(() => {
      const value = select.value
      finish(typeof value === 'string' && value !== '' ? value : undefined)
      handle.close?.()
    })
    handle.focusInitial?.()
  })
}

/**
 * 创建自动组合生成控制器。
 *
 * @param {{
 *   api?: object,
 *   source?: object,
 *   store?: object,
 *   prompt?: (message: string, initial?: string) => unknown,
 *   notify?: (message: string, kind?: string) => void,
 *   onGenerated?: (result: {added?: unknown[], skipped?: unknown[]}) => void | Promise<void>,
 * }} options
 * @returns {{ generate: (generatorId?: string) => Promise<boolean> }}
 */
export function createCombinationGenerator({
  api,
  source,
  store,
  prompt: promptOption,
  notify,
  onGenerated,
} = {}) {
  const report =
    typeof notify === 'function'
      ? notify
      : (message, kind = 'info') => {
          try {
            api?.notify?.(message, kind)
          } catch (error) {
            console.error('[bio-workbench-client] 提示条写入失败', error)
          }
        }
  const promptFn =
    typeof promptOption === 'function'
      ? promptOption
      : typeof api?.ui?.prompt === 'function'
        ? async (message, initial) =>
            api.ui.prompt({
              title: t('workbench.load.generate-prompt-title'),
              label: t('workbench.load.generate-prompt-label'),
              message,
              value: initial,
            })
        : undefined

  let generating = false

  return {
    /** 生成组合（`generatorId` 缺省时先让用户选生成器）。 */
    async generate(generatorId) {
      if (!guardModelEdit(store?.state ?? store, 'generate', report)) return false
      if (generating) return false
      if (
        source === null ||
        typeof source !== 'object' ||
        typeof source.generateCombinations !== 'function'
      ) {
        report(t('workbench.load.generate-no-entry'), 'error')
        return false
      }

      let chosen = generatorId
      if (typeof chosen !== 'string' || chosen === '') {
        const generators = await readCombinationGenerators(source)
        if (generators !== undefined) {
          chosen = await askGeneratorInDialog(api, generators, report)
        } else if (promptFn !== undefined) {
          const answer = await promptFn(
            t('workbench.load.generate-no-list'),
            'gb50068-auto',
          )
          chosen = typeof answer === 'string' ? answer.trim() : undefined
        } else {
          report(t('workbench.load.generate-no-input'), 'error')
          return false
        }
      }
      if (typeof chosen !== 'string' || chosen === '') return false

      generating = true
      try {
        const result = await source.generateCombinations(chosen)
        if (result !== null && typeof result === 'object' && result.ok === false) {
          report(result?.error?.message ?? t('workbench.load.generate-failed'), 'error')
          return false
        }
        const added = Array.isArray(result?.added) ? result.added.length : 0
        const skipped = Array.isArray(result?.skipped) ? result.skipped.length : undefined
        const message = t('workbench.load.generated', {
          added: String(added),
          skipped:
            skipped === undefined || skipped === 0
              ? ''
              : t('workbench.load.generated-skipped', { count: skipped }),
        })
        report(message, 'info')
        try {
          api?.setStatus?.(message + t('workbench.undo-suffix'))
        } catch (error) {
          console.error('[bio-workbench-client] 状态栏写入失败', error)
        }
        if (typeof source.reload === 'function') {
          try {
            await source.reload()
          } catch (error) {
            console.warn('[bio-workbench-client] 写操作后重读快照失败', error)
          }
        }
        await onGenerated?.(result)
        return true
      } catch (error) {
        // 服务端原因（"没有恒载工况，无法判定分项系数"）原样显示。
        report(messageOf(error), 'error')
        return false
      } finally {
        generating = false
      }
    },
  }
}
