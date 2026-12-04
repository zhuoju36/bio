/**
 * 变形放大倍数的**显示与输入**（纯函数 + 非模态对话框）。
 *
 * 用户裁决（P72）：放大只有两种模式——
 *
 *  - **自适应**（`auto`，默认）：程序按包围盒对角线与当前工况最大位移算出
 *    一个能看清变形的倍数（公式在 `store.js` 的 `effectiveDeformationScale`）；
 *  - **用户指定**（`custom`）：用户输入倍数，**输入 1 就是真实位移**。
 *
 * 没有单独的"1× 模式"：1 是用户指定的一个普通取值，图例里写明"真实比例"，
 * 避免用户以为 1 是一个与自适应并列的第三种算法。
 *
 * ## 为什么对话框单独一层
 *
 * 功能区命令（`view-commands.js`）是纯数据，要能在 Node 里 import；而对话框
 * 需要 DOM。这里把"输入校验"（纯函数）与"拼 DOM"分开：校验可以单测，DOM 只
 * 在真的点「用户指定」时才碰，且文档对象从 `api.openDialog` 返回的句柄里取
 * （测试用同形的假句柄即可，不 import bio-ui）。
 */
import { t } from './i18n.js'

/** 放大模式：`auto` 自适应 / `custom` 用户指定。 */
export const DEFORMATION_SCALE_MODES = Object.freeze(['auto', 'custom'])

/** 对话框 id（平台按 id 单实例；重复点「用户指定」只聚焦已有窗口）。 */
export const DEFORMATION_SCALE_DIALOG_ID = 'struct.deformation-scale'

/** 是合法的放大模式。 */
export function isDeformationScaleMode(mode) {
  return DEFORMATION_SCALE_MODES.includes(mode)
}

/**
 * 倍数的显示文本：最多 4 位有效数字，去掉无意义的尾零。
 *
 * 为什么不用固定小数：自适应倍数可能从 1.3 到 1000，固定 2 位会让标题过长；
 * 4 位有效数字足够让用户核对"和公式算出来的是同一个数"（验收按 1 位小数比）。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function formatDeformationScale(value) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number) || number <= 0) return '—'
  return String(Number(number.toPrecision(4)))
}

/**
 * 解析用户输入 → 倍数；非法返回 `null`（调用方显式报错，不静默改成 1）。
 *
 * 只接受**大于 0 的有限数**：0、负数、`NaN`、`Infinity`、空串、带单位的
 * 文本全部拒绝。结果保留 4 位有效数字（用户输入 37.23456 → 37.23）。
 *
 * @param {unknown} input 输入框的 `value` 或任意值
 * @returns {number | null}
 */
export function parseDeformationScaleInput(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) && input > 0 ? Number(input.toPrecision(4)) : null
  }
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (text === '') return null
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) return null
  return Number(value.toPrecision(4))
}

/** 小工具：带 class 的元素（对话框只用得到这几个属性）。 */
function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== undefined) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * 打开「指定变形放大倍数」非模态小对话框。
 *
 * 非模态（不传 `modal`）：用户要能一边调倍数一边看画布上的变形大小，这正是
 * 平台对话框（`openDialog`）与 SAP2000 那类模态窗口的区别。确定后回写
 * `store.scale` 并切到 `custom`；取消不改任何状态。
 *
 * @param {{
 *   api: { openDialog?: (options: object) => object },
 *   value: number,
 *   onConfirm: (value: number) => void,
 * }} options
 * @returns {object | null} 句柄；宿主没有对话框能力时 `null`
 */
export function openDeformationScaleDialog({ api, value, onConfirm } = /** @type {any} */ ({})) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') return null
  if (typeof onConfirm !== 'function') return null

  // P318：宿主有统一壳 + NumberInput 时走原语路径（步进/单位后缀/就地校验，
  // 颜色与间距由 token 决定，不再写内联样式）；旧宿主/单测替身退回下面的
  // 既有实现，类名与行为保持不变。
  const ui = api.ui
  if (
    typeof api.openDialogShell === 'function' &&
    ui !== null &&
    typeof ui === 'object' &&
    typeof ui.NumberInput === 'function'
  ) {
    const shell = api.openDialogShell({
      id: DEFORMATION_SCALE_DIALOG_ID,
      title: t('struct.result.scaleMode.dialog.title'),
      size: 'compact',
      description: t('struct.result.scaleMode.dialog.hint'),
    })
    const doc = shell.body.ownerDocument ?? shell.root.ownerDocument
    const root = doc.createElement('div')
    root.className = 'deformation-scale-root'
    const control = ui.NumberInput({
      value,
      min: 0,
      step: 0.1,
      precision: 4,
      unit: '×',
      ariaLabel: t('struct.result.scaleMode.dialog.label'),
    })
    control.element.classList.add('deformation-scale-field')
    control.input.classList.add('deformation-scale-input')
    const hint = doc.createElement('p')
    hint.className = 'deformation-scale-hint'
    hint.textContent = t('struct.result.scaleMode.dialog.hint')
    root.append(control.element, hint)
    shell.body.append(root)

    const confirm = () => {
      const parsed = parseDeformationScaleInput(control.value)
      if (parsed === null) {
        // 就地报错、不关窗：清空/手滑时用户能接着改，不用重新点开。
        control.setError(t('struct.result.scaleMode.dialog.invalid'))
        return
      }
      onConfirm(parsed)
      shell.close()
    }
    shell.setActions([
      { label: t('dialog.cancel'), closeOnClick: true },
      { label: t('dialog.ok'), variant: 'primary', onClick: confirm },
    ])
    shell.setOnSubmit(confirm)
    shell.focusInitial()
    return shell
  }

  const handle = api.openDialog({
    id: DEFORMATION_SCALE_DIALOG_ID,
    title: t('struct.result.scaleMode.dialog.title'),
    // 小对话框：只有一个输入 + 一行说明 + 两个按钮。
    width: 380,
    height: 210,
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return handle

  const root = element(doc, 'div', 'deformation-scale-root')
  root.style.cssText =
    'display:flex;flex-direction:column;gap:8px;padding:10px 12px;' +
    'font:12px/1.5 ui-sans-serif,system-ui,sans-serif;color:#d8e2ec;'

  const field = element(doc, 'label', 'deformation-scale-field')
  field.style.cssText = 'display:flex;align-items:center;gap:8px;'
  const caption = element(
    doc,
    'span',
    'deformation-scale-label',
    t('struct.result.scaleMode.dialog.label'),
  )
  caption.style.cssText = 'color:#9fb0c0;flex:1 1 auto;'
  const input = doc.createElement('input')
  input.className = 'deformation-scale-input'
  input.type = 'number'
  input.step = 'any'
  input.min = '0'
  input.value = formatDeformationScale(value)
  input.style.cssText =
    'width:130px;height:24px;padding:0 6px;border:1px solid #33414e;border-radius:var(--bio-radius-md);' +
    'background:#16202b;color:#d8e2ec;font:12px ui-sans-serif,system-ui,sans-serif;'
  field.append(caption, input)

  const hint = element(
    doc,
    'div',
    'deformation-scale-hint',
    t('struct.result.scaleMode.dialog.hint'),
  )
  hint.style.cssText = 'color:#8fa3b5;font-size:11px;line-height:1.5;'

  const error = element(doc, 'div', 'deformation-scale-error', '')
  error.style.cssText = 'color:#ff9d9d;font-size:11px;line-height:1.5;display:none;'

  root.append(field, hint, error)
  handle.body.append(root)

  const confirm = () => {
    const parsed = parseDeformationScaleInput(input.value)
    if (parsed === null) {
      // 就地报错、不关窗：清空/手滑时用户能接着改，不用重新点开。
      error.textContent = t('struct.result.scaleMode.dialog.invalid')
      error.style.display = 'block'
      return
    }
    onConfirm(parsed)
    handle.close()
  }

  const cancel = element(doc, 'button', 'deformation-scale-cancel', t('dialog.cancel'))
  cancel.type = 'button'
  cancel.addEventListener('click', () => handle.close())
  const ok = element(doc, 'button', 'deformation-scale-ok', t('dialog.ok'))
  ok.type = 'button'
  ok.style.cssText =
    'border-color:#2f6b8a;background:#173244;color:#cfe9ff;height:26px;padding:0 12px;' +
    'border:1px solid #33414e;border-radius:var(--bio-radius-md);cursor:pointer;'
  ok.addEventListener('click', confirm)
  input.addEventListener('keydown', (event) => {
    if (event?.key === 'Enter') confirm()
  })

  const footer = handle.footer
  if (footer !== null && footer !== undefined && typeof footer.append === 'function') {
    footer.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding:8px 12px;'
    const cancelStyle =
      'height:26px;padding:0 12px;border:1px solid #33414e;border-radius:var(--bio-radius-md);' +
      'background:#16202b;color:#cfe0ee;cursor:pointer;'
    cancel.style.cssText = cancelStyle
    footer.append(cancel, ok)
  } else {
    // 宿主没有给 footer（假句柄/旧平台）时，按钮退到 body 末尾，功能不丢。
    root.append(cancel, ok)
  }
  if (typeof input.select === 'function') input.select()
  else if (typeof input.focus === 'function') input.focus()
  return handle
}
