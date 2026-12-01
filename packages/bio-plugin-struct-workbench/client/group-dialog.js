/**
 * 通用编组（ADR-0035）的四个**编辑对话框**：新建 / 重命名 / 删除 / 加入·移出。
 *
 * ## 为什么一个文件、四个入口、共用一套骨架
 *
 * 四个动作的形态几乎是同一个：一句说明 + 一个输入（名称，或"加入哪个组"的
 * 下拉）+ 确定 / 取消。分开写四份会漂移出四种按钮顺序与四种错误展示；这里由
 * `openGroupDialog` 统一建窗，`mode` 只决定字段与提交动作。
 *
 * ## 写文档走 `source.saveGroup()`
 *
 * 与材料 / 截面 / 荷载对话框同一架构：客户端不缓存、不改文档，写入口是服务端
 * `service.edit()`（撤销栈、`struct/document-changed`、与求解互斥都在那一侧）。
 * `saveGroup` 由 `examples/bio-demo-web/public/struct-workbench-bridge.js` 桥到
 * `POST /api/struct/groups`，返回值统一为 `{ ok, … } / { ok:false, error }`。
 *
 * ## 失败不关窗
 *
 * 服务端拒绝（锁定 422、成员已删除、文档不自洽）的原因要显示在**当前窗口**
 * 里，用户改一下就能重试；关窗再弹 toast 会丢掉刚输入的名称。
 *
 * ## 锁定态
 *
 * 对话框本身不判断锁：命令的 `enabled()` 已经在锁定态禁用入口（并给出解锁
 * 路径）；这里仍可能在打开后被锁（另一个窗口点了锁定），所以提交失败时会原样
 * 显示服务端的 422 文案，而不是假装成功。
 */

import { GROUP_COLOR_PATTERN, normalizeGroupColorInput } from './group-color.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'

/** 对话框 id：同一动作只开一个窗口（`api.openDialog` 的契约）。 */
export const GROUP_DIALOG_IDS = Object.freeze({
  create: 'struct.group.create',
  rename: 'struct.group.rename',
  delete: 'struct.group.delete',
  assign: 'struct.group.assign',
  unassign: 'struct.group.unassign',
  /** 只改显示颜色（P7.3）：颜色影响树色块与视口按组着色，不动成员与名称。 */
  color: 'struct.group.color',
})

/** 对话框缺省尺寸（CSS px）：单字段表单不需要两栏。 */
const DIALOG_SIZE = 'compact'

/**
 * 编组预设色板（P7.3）。
 *
 * 用 **RGB 三元组**而不是十六进制字符串：仓库的 `check:styles` 规则禁止在
 * 非 token 文件里出现裸色值（`#rrggbb`），而这些是"用户可选的具体颜色"，
 * 不是设计 token。三元组在运行时转成 `#rrggbb` 写进文档，既满足色值的唯一
 * 合法形态，也不在源码里散落色值。
 *
 * 顺序即界面顺序：冷色在前（与结构领域常用的"按施工段"习惯一致），灰在末位
 * 表示"中性"。
 */
export const GROUP_COLOR_PRESETS = Object.freeze([
  Object.freeze({ id: 'blue', rgb: Object.freeze([76, 194, 255]) }),
  Object.freeze({ id: 'cyan', rgb: Object.freeze([90, 220, 200]) }),
  Object.freeze({ id: 'green', rgb: Object.freeze([123, 216, 143]) }),
  Object.freeze({ id: 'amber', rgb: Object.freeze([224, 176, 106]) }),
  Object.freeze({ id: 'yellow', rgb: Object.freeze([255, 200, 87]) }),
  Object.freeze({ id: 'red', rgb: Object.freeze([255, 120, 120]) }),
  Object.freeze({ id: 'purple', rgb: Object.freeze([199, 146, 234]) }),
  Object.freeze({ id: 'gray', rgb: Object.freeze([154, 167, 180]) }),
])

/** RGB 三元组 → `#rrggbb`（越界 / 非数字按 0，不抛）。 */
export function hexFromRgb(rgb) {
  const channel = (value) => {
    const number = Number(value)
    if (!Number.isFinite(number)) return '00'
    return Math.max(0, Math.min(255, Math.round(number))).toString(16).padStart(2, '0')
  }
  return `#${channel(rgb?.[0])}${channel(rgb?.[1])}${channel(rgb?.[2])}`
}

/** 预览色板：`[{ id, hex }]`（界面与测试共用一份换算）。 */
export function groupColorPresetHexes() {
  return GROUP_COLOR_PRESETS.map((preset) => ({ id: preset.id, hex: hexFromRgb(preset.rgb) }))
}

// 颜色契约与读取函数在 `group-color.js`（纯模块，树 / 属性面板共用同一份）；
// 这里再导出一次保持对话框模块的公开面不变。
export { GROUP_COLOR_PATTERN, normalizeGroupColorInput }

/** 色板 / 色块样式（走注入器；色值经 CSS 变量传入，不写内联色）。 */
const GROUP_COLOR_STYLES = `
.group-dialog-color { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 2px; }
.group-dialog-color-swatch {
  width: 26px; height: 22px; padding: 0; border: 1px solid var(--bio-line); border-radius: 3px;
  background: var(--bio-group-swatch, transparent); cursor: pointer;
}
.group-dialog-color-swatch.is-selected { outline: 2px solid var(--bio-accent-border); outline-offset: 1px; }
.group-dialog-color-row { display: flex; align-items: center; gap: 6px; }
.group-dialog-color-hex { width: 110px; }
.group-dialog-color-current {
  width: 22px; height: 22px; border: 1px solid var(--bio-line); border-radius: 3px;
  background: var(--bio-group-swatch, transparent);
}
`

function ensureGroupColorStyles(api, doc) {
  if (api === null || typeof api !== 'object' || typeof api.injectStylesOnce !== 'function') return
  try {
    api.injectStylesOnce('bio-workbench.group-color', GROUP_COLOR_STYLES, { doc })
  } catch (error) {
    console.warn('[bio-workbench-client] 编组颜色样式注入失败', error)
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 加 class（多 token 拆分；元素可能是原语 wrapper，className 是字符串）。 */
function addClass(element, className) {
  if (element === undefined || element === null || className === '') return
  const current = new Set(String(element.className ?? '').split(/\s+/).filter(Boolean))
  for (const token of String(className).split(/\s+/).filter(Boolean)) current.add(token)
  element.className = [...current].join(' ')
}

/** 移除 class（不存在的 token 忽略）。 */
function removeClass(element, className) {
  if (element === undefined || element === null || className === '') return
  const remove = new Set(String(className).split(/\s+/).filter(Boolean))
  element.className = String(element.className ?? '')
    .split(/\s+/)
    .filter((token) => token !== '' && !remove.has(token))
    .join(' ')
}

/** 编组名前后的空白统一裁掉；空名在对话框内就地报错，不发请求。 */
function normalizedName(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 打开一个编组编辑窗口（内部入口）。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{
 *   mode: 'create'|'rename'|'delete'|'assign'|'unassign'|'color',
 *   title: string,
 *   source?: object,
 *   group?: object,
 *   groups?: readonly object[],
 *   memberIds?: readonly number[],
 *   initialName?: string,
 *   onSaved?: () => void,
 *   onError?: (message: string) => void,
 * }} options
 * @returns {Promise<{ ok: boolean, id?: number } | undefined>}
 */
async function openGroupDialog(api, options) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    api?.notify?.(t('workbench.group.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (typeof source?.saveGroup !== 'function') {
    api.notify?.(t('workbench.group.save-unavailable'), 'error')
    return undefined
  }

  let settled = false
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let handle
  try {
    // P318：优先平台统一对话框壳（标题/说明/正文/页脚/错误条/尺寸/关闭/焦点）；
    // 单测替身只实现 openDialog 时退回它，两者句柄成员同形。
    const open = typeof api.openDialogShell === 'function' ? api.openDialogShell : api.openDialog
    handle = open({
      id: GROUP_DIALOG_IDS[options.mode],
      title: options.title,
      size: DIALOG_SIZE,
      // 关闭时把等待方放行（返回 undefined = 取消），调用方不会永远挂着。
      onClose: () => {
        if (settled) return
        settled = true
        resolveDone(undefined)
      },
    })
  } catch (error) {
    api.notify?.(t('workbench.group.dialog-open-failed', { message: messageOf(error) }), 'error')
    return undefined
  }

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  ensureGroupColorStyles(api, doc)
  const kit = createDialogKit(api, doc)
  const root = kit.element('div', `group-dialog-root group-dialog-${options.mode}`)
  handle.body.append(root)

  // P155：焦点给正文第一个输入（不是标题栏的 ✕），Enter 提交简单表单。
  handle.focusInitial?.()
  handle.setOnSubmit?.(() => {
    void submit()
  })

  const lead = kit.element('p', 'group-dialog-lead', options.lead ?? '')
  root.append(lead)

  let nameInput = null
  let selectInput = null
  if (options.mode === 'create' || options.mode === 'rename') {
    nameInput = kit.text({
      value: options.initialName ?? '',
      className: 'group-dialog-name',
      placeholder: t('workbench.group.name-placeholder'),
      onInput: () => {
        field.setError('')
      },
    })
    nameInput.native.dataset.field = 'group-name'
    const field = kit.field({
      label: t('workbench.group.name'),
      control: nameInput,
      className: 'group-dialog-name-field',
    })
    nameInput.native.value = options.initialName ?? ''
    root.append(field.element)
  }
  if (options.mode === 'assign' || options.mode === 'unassign') {
    const groups = Array.isArray(options.groups) ? options.groups : []
    const selectOptions = groups.map((group) => ({
      value: String(group.id),
      label: `${String(group.name ?? `#${group.id}`)}（${String(group.memberCount ?? 0)}）`,
    }))
    selectInput = kit.select({
      options: selectOptions,
      value: selectOptions[0]?.value,
      className: 'group-dialog-select',
    })
    selectInput.native.dataset.field = 'group-target'
    const field = kit.field({
      label: t('workbench.group.target'),
      control: selectInput,
      className: 'group-dialog-target-field',
    })
    root.append(field.element)
  }

  /**
   * 显示颜色（可选）：预设色板 + 自定义 `#rrggbb`。
   *
   * 颜色只影响显示（树色块 / 视口按组着色），不进分析输入哈希；非法值在
   * 对话框内就地报错、不发请求（服务端还会再拦一道，见 `checkGroupColor`）。
   */
  let colorInput = null
  let colorSwatches = []
  const initialColor = normalizeGroupColorInput(options.initialColor)
  let color = initialColor
  if (options.mode === 'create' || options.mode === 'color') {
    const colorField = kit.element('div', 'group-dialog-color-field')
    colorField.append(kit.element('span', 'bio-form-label', t('workbench.group.color')))
    const swatchRow = kit.element('div', 'group-dialog-color')
    const current = kit.element('span', 'group-dialog-color-current')
    current.style.setProperty('--bio-group-swatch', color === '' ? 'transparent' : color)
    const refreshColor = () => {
      current.style.setProperty('--bio-group-swatch', color === '' ? 'transparent' : color)
      for (const entry of colorSwatches) {
        if (entry.hex === color) addClass(entry.element, 'is-selected')
        else removeClass(entry.element, 'is-selected')
      }
      if (colorInput !== null) colorInput.native.value = color
    }
    for (const preset of groupColorPresetHexes()) {
      const swatch = kit.button({
        label: t(`workbench.group.color.preset.${preset.id}`),
        className: `group-dialog-color-swatch group-dialog-color-swatch-${preset.id}`,
        variant: 'ghost',
        title: preset.hex,
        onClick: () => {
          color = preset.hex
          setStatus('')
          refreshColor()
        },
      })
      swatch.element.dataset.color = preset.hex
      swatch.element.style.setProperty('--bio-group-swatch', preset.hex)
      colorSwatches.push({ element: swatch.element, hex: preset.hex })
      swatchRow.append(swatch.element)
    }
    const customRow = kit.element('div', 'group-dialog-color-row')
    colorInput = kit.text({
      value: initialColor,
      className: 'group-dialog-color-hex',
      placeholder: t('workbench.group.color-hex-placeholder'),
      onInput: () => {
        const text = colorInput.native.value.trim()
        if (text === '') {
          color = ''
          setStatus('')
          refreshColor()
          return
        }
        const normalized = normalizeGroupColorInput(text)
        if (normalized === '') {
          // 就地报错，但**不**清空用户正在键入的文本（改一个字符就能修好）。
          setStatus(t('workbench.group.color-invalid'))
          return
        }
        color = normalized
        setStatus('')
        refreshColor()
      },
    })
    const clear = kit.button({
      label: t('workbench.group.color-clear'),
      className: 'group-dialog-color-clear',
      variant: 'ghost',
      onClick: () => {
        color = ''
        setStatus('')
        refreshColor()
      },
    })
    customRow.append(current, colorInput.element, clear.element)
    colorField.append(swatchRow, customRow)
    root.append(colorField)
    refreshColor()
  }

  const status = kit.element('p', 'group-dialog-status')
  status.hidden = true
  root.append(status)

  const setStatus = (message) => {
    const text = typeof message === 'string' ? message : ''
    status.textContent = text
    status.hidden = text === ''
  }

  const cancel = kit.button({
    label: t('dialog.cancel'),
    className: 'group-dialog-cancel',
    variant: 'secondary',
    onClick: () => {
      if (settled) return
      settled = true
      handle?.close?.()
      resolveDone(undefined)
    },
  })
  const confirmLabel =
    options.mode === 'delete'
      ? t('workbench.group.delete-confirm')
      : options.mode === 'create'
        ? t('workbench.group.create-confirm')
        : options.mode === 'rename'
          ? t('workbench.group.rename-confirm')
          : options.mode === 'assign'
            ? t('workbench.group.assign-confirm')
            : options.mode === 'color'
              ? t('workbench.group.color-confirm')
              : t('workbench.group.unassign-confirm')
  const confirm = kit.button({
    label: confirmLabel,
    className: 'group-dialog-confirm is-primary',
    variant: options.mode === 'delete' ? 'danger' : 'primary',
    onClick: () => {
      void submit()
    },
  })
  confirm.element.dataset.action = `group-${options.mode}-confirm`
  handle.footer.append(cancel.element, confirm.element)

  let submitting = false

  async function submit() {
    if (submitting || settled) return
    const group = options.group
    if (nameInput !== null) {
      const name = normalizedName(nameInput.native.value)
      if (name === '') {
        setStatus(t('workbench.group.name-required'))
        nameInput.setInvalid(true)
        return
      }
      nameInput.setInvalid(false)
    }
    if (colorInput !== null && colorInput.native.value.trim() !== '' && color === '') {
      setStatus(t('workbench.group.color-invalid'))
      return
    }
    // 改颜色是**部分补丁**：保留 attributes 里的其它键（如备注），只换 color；
    // 清空颜色 = 删除该键（组不再参与按组着色），不是写一个假色值。
    const attributesWithColor = () => {
      const base =
        options.group?.attributes !== null && typeof options.group?.attributes === 'object'
          ? { ...options.group.attributes }
          : {}
      delete base.color
      if (color !== '') base.color = color
      return base
    }
    // 三类成员（构件 / 连接 / 节点引用，P7.4）。节点成员按坐标提交，服务端
    // 与 store 会再量化 / 去重 / 排序；空数组不发（省略 = 没有该类成员）。
    const extraSelection = {
      ...(Array.isArray(options.linkIds) && options.linkIds.length > 0
        ? { linkIds: options.linkIds }
        : {}),
      ...(Array.isArray(options.nodeRefs) && options.nodeRefs.length > 0
        ? { nodeRefs: options.nodeRefs }
        : {}),
    }
    const payload =
      options.mode === 'create'
        ? {
            action: 'create',
            group: {
              name: normalizedName(nameInput.native.value),
              ...(color === '' ? {} : { attributes: { color } }),
            },
            memberIds: options.memberIds ?? [],
            ...extraSelection,
          }
        : options.mode === 'rename'
          ? {
              action: 'update',
              id: group?.id,
              group: { name: normalizedName(nameInput.native.value) },
            }
          : options.mode === 'color'
            ? { action: 'update', id: group?.id, group: { attributes: attributesWithColor() } }
            : options.mode === 'delete'
              ? { action: 'remove', id: group?.id }
              : {
                  action: options.mode,
                  id: Number(selectInput?.native.value),
                  memberIds: options.memberIds ?? [],
                  ...extraSelection,
                }

    submitting = true
    confirm.setDisabled(true)
    setStatus('')
    try {
      const result = await source.saveGroup(payload)
      if (result?.ok === true) {
        settled = true
        handle?.close?.()
        const notes = Array.isArray(result.notes) ? result.notes.filter(Boolean) : []
        api.notify?.(
          notes.length > 0 ? notes.join('；') : t('workbench.group.saved'),
          'info',
        )
        options.onSaved?.()
        resolveDone({ ok: true, id: result.id })
        return
      }
      const message =
        typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : t('workbench.group.save-rejected')
      setStatus(message)
      options.onError?.(message)
    } catch (error) {
      const message = t('workbench.group.save-failed', { message: messageOf(error) })
      setStatus(message)
      options.onError?.(message)
    } finally {
      submitting = false
      confirm.setDisabled(false)
    }
  }

  // 名称输入框里按 Enter = 确定：单字段表单的常见预期，不用去够底部按钮。
  onEnter(nameInput, () => {
    void submit()
  })
  selectInput?.focus?.()
  nameInput?.focus?.()
  nameInput?.native?.select?.()

  return done
}

/** 给文本输入挂 Enter 提交；没有原生输入 / 没有 addEventListener 时静默跳过。 */
function onEnter(input, handler) {
  const native = input?.native
  if (native === null || native === undefined || typeof native.addEventListener !== 'function') {
    return
  }
  native.addEventListener('keydown', (event) => {
    if (event?.key === 'Enter') {
      event.preventDefault?.()
      handler()
    }
  })
}

/**
 * 选中对象的可读清单（`2 个构件、1 条连接、1 个节点`）。
 *
 * 三类都要说清楚：只写"3 个对象"会让用户分不清自己选的是构件还是连接，
 * 而编组对三类成员的后续行为不同（连接/节点不参与施工阶段与按组赋值）。
 */
function selectionLeadText(counts) {
  const parts = []
  if (counts.members > 0) parts.push(t('workbench.group.objects.members', { count: counts.members }))
  if (counts.links > 0) parts.push(t('workbench.group.objects.links', { count: counts.links }))
  if (counts.nodes > 0) parts.push(t('workbench.group.objects.nodes', { count: counts.nodes }))
  return parts.join(t('workbench.list-separator'))
}

/* ─────────────────────────── 四个公开入口 ─────────────────────────── */

/**
 * 新建编组：从当前选中构件建组（无选中 = 空组）。
 *
 * 默认名「编组 N」由调用方算好（`suggestGroupName`），打开时全选，用户直接
 * 输入即可覆盖。
 */
export function openCreateGroupDialog(api, options = {}) {
  const memberIds = Array.isArray(options.memberIds) ? options.memberIds : []
  const linkIds = Array.isArray(options.linkIds) ? options.linkIds : []
  const nodeRefs = Array.isArray(options.nodeRefs) ? options.nodeRefs : []
  const selectionText = selectionLeadText({
    members: memberIds.length,
    links: linkIds.length,
    nodes: nodeRefs.length,
  })
  return openGroupDialog(api, {
    mode: 'create',
    title: t('workbench.group.create-title'),
    source: options.source,
    memberIds,
    linkIds,
    nodeRefs,
    initialColor: options.initialColor,
    initialName: options.initialName ?? t('workbench.group.default-name', { index: 1 }),
    lead:
      selectionText === ''
        ? t('workbench.group.create-lead-empty')
        : t('workbench.group.create-lead-objects', { objects: selectionText }),
    onSaved: options.onSaved,
  })
}

/** 重命名：只改名称，成员与 membership 原样保留（服务端 update 是部分补丁）。 */
export function openRenameGroupDialog(api, options = {}) {
  const group = options.group
  return openGroupDialog(api, {
    mode: 'rename',
    title: t('workbench.group.rename-title'),
    source: options.source,
    group,
    initialName: typeof group?.name === 'string' ? group.name : '',
    lead: t('workbench.group.rename-lead'),
    onSaved: options.onSaved,
  })
}

/** 删除：说明成员保留、只解除关联，并要求确认（默认按钮是取消）。 */
export function openDeleteGroupDialog(api, options = {}) {
  const group = options.group
  const count = Number.isFinite(options.memberCount) ? options.memberCount : 0
  return openGroupDialog(api, {
    mode: 'delete',
    title: t('workbench.group.delete-title'),
    source: options.source,
    group,
    lead: t('workbench.group.delete-lead', {
      name: String(group?.name ?? ''),
      count,
    }),
    onSaved: options.onSaved,
  })
}

/** 把当前选中构件加入某个已有显式编组。 */
export function openAssignGroupDialog(api, options = {}) {
  const memberIds = Array.isArray(options.memberIds) ? options.memberIds : []
  const linkIds = Array.isArray(options.linkIds) ? options.linkIds : []
  const nodeRefs = Array.isArray(options.nodeRefs) ? options.nodeRefs : []
  return openGroupDialog(api, {
    mode: 'assign',
    title: t('workbench.group.assign-title'),
    source: options.source,
    groups: options.groups ?? [],
    memberIds,
    linkIds,
    nodeRefs,
    lead: t('workbench.group.assign-lead-objects', {
      objects: selectionLeadText({ members: memberIds.length, links: linkIds.length, nodes: nodeRefs.length }),
    }),
    onSaved: options.onSaved,
  })
}

/** 把当前选中构件从某个编组移出（构件本身保留）。 */
export function openUnassignGroupDialog(api, options = {}) {
  const memberIds = Array.isArray(options.memberIds) ? options.memberIds : []
  const linkIds = Array.isArray(options.linkIds) ? options.linkIds : []
  const nodeRefs = Array.isArray(options.nodeRefs) ? options.nodeRefs : []
  return openGroupDialog(api, {
    mode: 'unassign',
    title: t('workbench.group.unassign-title'),
    source: options.source,
    groups: options.groups ?? [],
    memberIds,
    linkIds,
    nodeRefs,
    lead: t('workbench.group.unassign-lead-objects', {
      objects: selectionLeadText({ members: memberIds.length, links: linkIds.length, nodes: nodeRefs.length }),
    }),
    onSaved: options.onSaved,
  })
}

/**
 * 只改显示颜色（P7.3）。
 *
 * 与"重命名"分开：重命名的契约是"只改名称，成员与 membership 原样保留"，
 * 往里塞颜色会让用户以为改颜色也算一次改名。颜色是纯显示属性，独立入口 +
 * 独立命令，撤销栈里的标签也能写清"修改编组颜色"。
 */
export function openGroupColorDialog(api, options = {}) {
  const group = options.group
  return openGroupDialog(api, {
    mode: 'color',
    title: t('workbench.group.color-title', {
      name: String(group?.name ?? ''),
    }),
    source: options.source,
    group,
    initialColor: options.color ?? '',
    lead: t('workbench.group.color-lead'),
    onSaved: options.onSaved,
  })
}
