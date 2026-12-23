/**
 * 「设置 → 界面 → 3D 视图」分区：三维视口背景颜色。
 *
 * ## 为什么放在薄插件里，而不是某个专业插件
 *
 * 背景色是 CAD3D / 结构 / BIM **共用**的视口偏好：它不是项目字段，也不改
 * 文档格式；放进某一个专业插件会让另外两个专业的设置入口消失。薄插件是
 * 唯一同时被这些 profile 装配的三维界面归属地，因此这里只声明一个用户级
 * 分区，偏好读写全部委托给 `@building-in-one/bio-viewport`（核心负责存储
 * 与广播，视口渲染即时响应）。本文件不碰渲染、不碰 light/dark tone。
 *
 * ## 状态与控件
 *
 * - 背景模式：`default`（保留各视图自己的默认背景，不同视图可以不同）/
 *   `custom`（用同一个颜色覆盖所有 3D 视图）；
 * - `custom` 下提供预设色板（`ColorPalette`，互斥选择）、取色器 + `#RRGGBB`
 *   输入（`ColorInput`，非法 hex 就地报错且**不回调**，因此不会落库）；
 * - 「恢复默认」写回 `default`，不删除用户上次选的自定义色，切回 `custom`
 *   时沿用（仅当前页面会话）；
 * - 写入偏好即广播，视口核心订阅后即时重绘；本分区也订阅同一广播，外部
 *   变化（另一个设置页/窗口）会同步回控件。
 *
 * ## 与 UI 原语的关系
 *
 * 每行是 `FormRow`，整块是 `Card`，按钮/下拉/色板/颜色输入全部由设置分区
 * 上下文注入的 `bio-ui` 原语提供；本文件不写 `.bio-settings-row-*` DOM，
 * 也不写颜色/尺寸样式。`default` 时自定义控件用 `hidden` 收起而不是禁用，
 * 避免把“当前不会生效的控件”留在焦点顺序里。
 */
import {
  isViewportBackgroundHex,
  normalizeViewportBackgroundPreference,
  readViewportBackgroundPreference,
  subscribeViewportBackgroundPreference,
  writeViewportBackgroundPreference,
} from '@building-in-one/bio-viewport'
import { DEFAULT_CUSTOM_BACKGROUND, VIEWPORT_BACKGROUND_PRESETS } from './background-presets.js'
import { t } from './i18n.js'

/** 设置分区 id；与插件命名空间一致，避免和 `bio.display` 等分区混用。 */
export const VIEWPORT_SETTINGS_SECTION_ID = 'bio.viewport'

const MODE_DEFAULT = 'default'
const MODE_CUSTOM = 'custom'

/** 预设显示文案：色值文件只放数据，文案在词条表里按 id 取。 */
function presetLabel(id) {
  return t(`viewport.settings.background.preset.${id}`)
}

/** 3D 视图设置分区（当前只有背景颜色）。 */
export const viewportBackgroundSettings = {
  id: VIEWPORT_SETTINGS_SECTION_ID,
  get title() {
    return t('viewport.settings.title')
  },
  get description() {
    return t('viewport.settings.description')
  },
  // 界面语言 10 / 主题 20：背景色排在其后，保持“语言 → 主题 → 三维视图”的
  // 阅读顺序。
  order: 30,
  group: 'interface',
  icon: '▣',
  render(container, context) {
    const { Button, Card, ColorInput, ColorPalette, FormRow, Select } = context.ui
    /** 渲染期间创建的句柄：卸载时逐个 destroy，样式引用计数才能归零。 */
    const handles = []

    let preference = normalizeViewportBackgroundPreference(
      readViewportBackgroundPreference(),
    )
    // `default` 模式下没有“上次自定义色”的持久化字段；首次进入设置页用第一
    // 项预设作为切换 custom 的起点，之后在本次渲染内记住用户改过的颜色。
    let customColor = preference === MODE_DEFAULT ? DEFAULT_CUSTOM_BACKGROUND : preference

    // ── 背景模式 ─────────────────────────────────────────────
    const modeSelect = Select({
      id: 'bio-viewport-background-mode',
      name: 'viewport-background-mode',
      ariaLabel: t('viewport.settings.background.mode'),
      options: [
        { value: MODE_DEFAULT, label: t('viewport.settings.background.mode.default') },
        { value: MODE_CUSTOM, label: t('viewport.settings.background.mode.custom') },
      ],
      value: preference === MODE_DEFAULT ? MODE_DEFAULT : MODE_CUSTOM,
      onChange: (value) => {
        // 切到 custom 时立即写一个合法自定义色（预设起点或上次自定义色），
        // 而不是停留在 default；之后用户再用预设/取色器/输入框细调。
        commit(value === MODE_DEFAULT ? MODE_DEFAULT : customColor)
      },
    })
    handles.push(modeSelect)
    const modeRow = FormRow({
      label: t('viewport.settings.background.mode'),
      hint: t('viewport.settings.background.modeHint'),
      control: modeSelect.element,
    })
    handles.push(modeRow)

    // ── 预设色板（选择预设 = custom，不是 default）─────────────
    const palette = ColorPalette({
      colors: VIEWPORT_BACKGROUND_PRESETS.map((preset) => ({
        color: preset.color,
        label: presetLabel(preset.id),
      })),
      value: customColor,
      ariaLabel: t('viewport.settings.background.presetsAria'),
      columns: 6,
      onSelect: (color) => commit(color),
    })
    handles.push(palette)
    const presetRow = FormRow({
      label: t('viewport.settings.background.presets'),
      hint: t('viewport.settings.background.presetsHint'),
      control: palette.element,
    })
    handles.push(presetRow)

    // ── 取色器 + #RRGGBB（非法 hex 由 ColorInput 就地报错且不回调）──
    const colorInput = ColorInput({
      value: customColor,
      label: t('viewport.settings.background.colorAria'),
      pickerLabel: t('viewport.settings.background.pickerAria'),
      hexLabel: t('viewport.settings.background.hexAria'),
      placeholder: t('viewport.settings.background.hexPlaceholder'),
      onChange: (value) => commit(value),
    })
    handles.push(colorInput)
    const colorRow = FormRow({
      label: t('viewport.settings.background.customColor'),
      hint: t('viewport.settings.background.customColorHint'),
      control: colorInput.element,
    })
    handles.push(colorRow)

    // ── 恢复默认（卡片头右侧）──────────────────────────────────
    const resetButton = Button({
      label: t('viewport.settings.background.reset'),
      variant: 'secondary',
      size: 'sm',
      title:
        preference === MODE_DEFAULT
          ? t('viewport.settings.background.resetDisabled')
          : t('viewport.settings.background.resetTitle'),
      disabled: preference === MODE_DEFAULT,
      onClick: () => commit(MODE_DEFAULT),
    })
    handles.push(resetButton)

    const card = Card({
      title: t('viewport.settings.background.title'),
      description: t('viewport.settings.background.description'),
      actions: resetButton.element,
      children: [modeRow.element, presetRow.element, colorRow.element],
    })
    handles.push(card)
    container.append(card.element)

    /**
     * 把偏好同步到全部控件。
     *
     * 不写存储、不发广播——只负责“当前值 → 界面”，所以写入路径（控件
     * 回调）与订阅路径（外部变化）都调用它，不会互相递归。
     */
    function applyPreference(rawNext) {
      const next = normalizeViewportBackgroundPreference(rawNext)
      const custom = next !== MODE_DEFAULT
      if (custom) customColor = next
      preference = next
      modeSelect.update({ value: custom ? MODE_CUSTOM : MODE_DEFAULT })
      // 隐藏时也保留上次自定义色，切回 custom 不用重新挑。
      palette.update({ value: customColor })
      colorInput.update({ value: customColor })
      presetRow.element.hidden = !custom
      colorRow.element.hidden = !custom
      resetButton.update({
        disabled: !custom,
        title: custom
          ? t('viewport.settings.background.resetTitle')
          : t('viewport.settings.background.resetDisabled'),
      })
    }

    /** 规范值 → 写偏好（核心负责 localStorage + 广播）→ 同步本地界面。 */
    function commit(rawValue) {
      const text = typeof rawValue === 'string' ? rawValue.trim() : ''
      // 非法值不能按 `normalize` 的“回退 default”写进存储——那会把用户
      // 上一个合法自定义色悄悄清掉。未知输入直接忽略（UI 正常不会走到）。
      if (text !== MODE_DEFAULT && !isViewportBackgroundHex(text)) return
      const next = normalizeViewportBackgroundPreference(text)
      // 点当前已选中的色块/重复提交同一个值不算变更：不重复写存储与广播。
      if (next !== preference) writeViewportBackgroundPreference(next)
      applyPreference(next)
    }

    // 订阅在控件之后建立：存储里的当前值同步回来，外部写入也会更新这里的
    // 模式、色板和取色器。卸载时先退订，避免回调碰到已销毁的控件。
    const unsubscribe = subscribeViewportBackgroundPreference((next) => {
      applyPreference(next)
    })
    // 不依赖“订阅是否立即回调”的实现细节：显式把刚读到的值同步一次。
    applyPreference(preference)

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (typeof unsubscribe === 'function') unsubscribe()
      for (const handle of handles) {
        try {
          handle?.destroy?.()
        } catch (error) {
          // 一个控件清理失败不能阻止其它控件/样式引用归零；与外壳卸载的
          // 兜底口径一致（见 shell.ts 的 unmount 处理）。
          console.error('[bio-plugin-viewport] 背景设置清理失败：', error)
        }
      }
      handles.length = 0
    }
  },
}

/** 供 `client/index.js` 注册时使用（命名和默认导出一致，便于测试按名取）。 */
export default viewportBackgroundSettings
