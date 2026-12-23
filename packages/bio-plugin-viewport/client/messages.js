/**
 * 3D 视口薄插件的客户端词条（命名空间 `viewport`）。
 *
 * 与 struct / files 插件同一约定：中文是源、英文逐条对应；这里只收
 * 「设置 → 界面 → 3D 视图」分区自己的文案。偏好读写/广播的契约在
 * `@building-in-one/bio-viewport`，不在这里。
 */
import { registerCatalog } from '@building-in-one/bio-i18n'

/** 视口插件词条：locale → key → 文案。 */
export const viewportMessages = {
  'zh-CN': {
    // ── 设置分区 ───────────────────────────────────────────────
    'viewport.settings.title': '3D 视图',
    'viewport.settings.description':
      'CAD3D、结构与 BIM 共用的三维显示偏好；保存在本机浏览器，不是项目字段，也不会改变文档格式。',

    // ── 背景颜色 ───────────────────────────────────────────────
    'viewport.settings.background.title': '背景颜色',
    'viewport.settings.background.description':
      '用户级设置，跟随所有 3D 视图；浅色背景会自动调整图例与 HUD 的对比度，网格和坐标轴保持原有配色。',
    'viewport.settings.background.mode': '背景模式',
    'viewport.settings.background.mode.default': '保留各视图默认',
    'viewport.settings.background.mode.custom': '自定义颜色',
    'viewport.settings.background.modeHint':
      '「保留各视图默认」沿用每个视图自己的默认背景（不同视图可以不同）；选「自定义颜色」后，下面的颜色会覆盖所有 3D 视图。',
    'viewport.settings.background.presets': '预设颜色',
    'viewport.settings.background.presetsHint':
      '点击色块立即设为自定义背景；选择预设不会把背景变回「默认」。',
    'viewport.settings.background.presetsAria': '背景颜色预设',
    'viewport.settings.background.customColor': '自定义颜色',
    'viewport.settings.background.customColorHint':
      '使用取色器或输入 #RRGGBB；合法颜色立即生效，非法值不会写入。',
    'viewport.settings.background.colorAria': '自定义背景颜色',
    'viewport.settings.background.pickerAria': '选择背景颜色',
    'viewport.settings.background.hexAria': '背景颜色十六进制值',
    'viewport.settings.background.hexPlaceholder': '#RRGGBB',
    'viewport.settings.background.reset': '恢复默认',
    'viewport.settings.background.resetTitle': '恢复为各视图自己的默认背景',
    'viewport.settings.background.resetDisabled': '当前已经使用各视图默认背景',
    'viewport.settings.background.preset.dark': '深色',
    'viewport.settings.background.preset.graphite': '石墨',
    'viewport.settings.background.preset.black': '纯黑',
    'viewport.settings.background.preset.ocean': '深海蓝',
    'viewport.settings.background.preset.lightGray': '浅灰',
    'viewport.settings.background.preset.paper': '纸白',
  },
  'en-US': {
    // needs-review: 机翻，等译者复核
    'viewport.settings.title': '3D view',
    'viewport.settings.description':
      'Shared 3D display preferences for CAD3D, structure, and BIM. Stored in this browser; not a project field and does not change the document format.',

    'viewport.settings.background.title': 'Background color',
    'viewport.settings.background.description':
      'A user-level setting that follows every 3D view. Light backgrounds automatically adjust legend and HUD contrast; grid and axes keep their existing colors.',
    'viewport.settings.background.mode': 'Background mode',
    'viewport.settings.background.mode.default': 'Keep each view’s default',
    'viewport.settings.background.mode.custom': 'Custom color',
    'viewport.settings.background.modeHint':
      '“Keep each view’s default” uses each view’s own default background (they can differ). Choosing “Custom color” applies the color below to every 3D view.',
    'viewport.settings.background.presets': 'Preset colors',
    'viewport.settings.background.presetsHint':
      'Click a swatch to set a custom background immediately; choosing a preset does not switch back to the view default.',
    'viewport.settings.background.presetsAria': 'Background color presets',
    'viewport.settings.background.customColor': 'Custom color',
    'viewport.settings.background.customColorHint':
      'Use the picker or enter #RRGGBB; valid colors take effect immediately and invalid values are not saved.',
    'viewport.settings.background.colorAria': 'Custom background color',
    'viewport.settings.background.pickerAria': 'Pick a background color',
    'viewport.settings.background.hexAria': 'Background color hex value',
    'viewport.settings.background.hexPlaceholder': '#RRGGBB',
    'viewport.settings.background.reset': 'Restore default',
    'viewport.settings.background.resetTitle': 'Restore each view’s own default background',
    'viewport.settings.background.resetDisabled':
      'Already using each view’s default background',
    'viewport.settings.background.preset.dark': 'Dark',
    'viewport.settings.background.preset.graphite': 'Graphite',
    'viewport.settings.background.preset.black': 'Black',
    'viewport.settings.background.preset.ocean': 'Deep ocean',
    'viewport.settings.background.preset.lightGray': 'Light gray',
    'viewport.settings.background.preset.paper': 'Paper',
  },
}

registerCatalog('viewport', viewportMessages)

/** 默认导出同一份表：`scripts/i18n-coverage.mjs` 按默认导出统计词条。 */
export default viewportMessages
