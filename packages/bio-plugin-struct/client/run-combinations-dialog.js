import { t } from './i18n.js'
/**
 * 构件验算插件的「选择验算组合」对话框（钢 / 混凝土 / 铝合金 / 木结构共用）。
 *
 * 只负责收集选择，不发起验算；返回 `Promise<string[] | undefined>`：
 * 确认返回按文档顺序的组合名，取消 / 关闭返回 `undefined`。四个材料插件各自
 * 保留自己的 UI kit（`el` / `openDialog` / `addButton` / `errorBox`），这里通过
 * 参数注入，避免再复制一份对话框逻辑。
 *
 * @param {{
 *   api: object,
 *   combinations?: readonly string[],
 *   prefix: string,
 *   id?: string,
 *   title?: string,
 *   el: Function,
 *   openDialog: Function,
 *   addButton: Function,
 *   useDialogError: Function,
 *   errorBox: Function,
 * }} options
 * @returns {Promise<string[] | undefined>}
 */
export function openCombinationPicker(options) {
  const {
    api,
    prefix,
    el,
    openDialog,
    addButton,
    useDialogError,
    errorBox,
  } = options
  const combinations = []
  const seen = new Set()
  for (const name of Array.isArray(options.combinations) ? options.combinations : []) {
    if (typeof name !== 'string' || name === '' || seen.has(name)) continue
    seen.add(name)
    combinations.push(name)
  }

  const error = errorBox()
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let settled = false
  let dialog = null
  const finish = (names) => {
    if (settled) return
    settled = true
    try {
      dialog?.close?.()
    } catch {
      // 关窗失败不影响选择结果。
    }
    resolveDone(names)
  }

  const rows = combinations.map((name) => {
    const input = el('input', {
      type: 'checkbox',
      checked: true,
      'data-combination': name,
    })
    return {
      name,
      input,
      label: el('label', { class: `${prefix}-check` }, [
        input,
        el('span', { text: name }),
      ]),
    }
  })
  const count = el('span', { class: `${prefix}-note`, 'data-role': 'combination-count' })
  const updateCount = () => {
    const selected = rows.filter((row) => row.input.checked).length
    count.textContent = t('struct.auto.98d7eae607', { p0: selected, p1: rows.length })
  }
  const selectAll = el('button', {
    class: `${prefix}-btn`,
    type: 'button',
    text: t('struct.auto.750c0541d5'),
    'data-role': 'combination-select-all',
  })
  selectAll.addEventListener('click', () => {
    for (const row of rows) row.input.checked = true
    updateCount()
  })
  const clear = el('button', {
    class: `${prefix}-btn`,
    type: 'button',
    text: t('struct.auto.68de756b75'),
    'data-role': 'combination-clear',
  })
  clear.addEventListener('click', () => {
    for (const row of rows) row.input.checked = false
    updateCount()
  })
  for (const row of rows) row.input.addEventListener('change', updateCount)

  const content = el('div', {}, [
    el('p', {
      class: `${prefix}-note`,
      text: t('struct.auto.08630b676d'),
    }),
    el('div', { class: `${prefix}-toolbar` }, [selectAll, clear, count]),
    el('div', { class: `${prefix}-combination-list`, 'data-role': 'combination-list' }, rows.map((row) => row.label)),
    error.node,
  ])

  dialog = openDialog(api, {
    id: options.id ?? `${prefix}.run-combinations`,
    title: options.title ?? t('struct.auto.9a2c8a0955'),
    content,
    onClose: () => finish(undefined),
  })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('struct.auto.d1374e017e'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('struct.auto.95d28504e4'),
    () => {
      error.clear()
      const selected = rows.filter((row) => row.input.checked).map((row) => row.name)
      if (selected.length === 0) throw new Error(t('struct.auto.83ac78b3f8'))
      finish(selected)
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  updateCount()
  return done
}
