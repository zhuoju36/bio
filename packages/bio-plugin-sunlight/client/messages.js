/**
 * 日照插件的客户端词条（命名空间 `sunlight`）。
 *
 * 约定与其它客户端插件一致：
 *  - 中文是**源**（界面文案以它为准）；
 *  - 英文是机翻，逐条标 `needs-review`，等译者复核；
 *  - 经纬度/时刻/角度这些**数据**不翻译，进 `{latitude}` 之类的占位符；
 *  - 页签标题、页签分组标题、面板标题、命令标题与提示都走这里。
 */

import { registerCatalog } from '@building-in-one/bio-i18n'

/** 日照插件词条：locale → key → 文案。 */
export const sunlightMessages = {
  'zh-CN': {
    // ── 页签 / 分组 / 面板 ─────────────────────────────────────
    'sunlight.tab.title': '日照',
    'sunlight.tab.empty-title': '暂无可用日照命令',
    'sunlight.tab.empty-hint': '当前宿主没有三维视口或功能区命令 API；参数面板仍可打开。',
    'sunlight.group.site': '场地与气象',
    'sunlight.group.time': '时刻与阴影',
    'sunlight.group.analysis': '太阳位置',
    'sunlight.panel.title': '日照参数',

    // ── 命令 ───────────────────────────────────────────────────
    'sunlight.command.toggle': '太阳轨迹',
    'sunlight.command.toggle-hint': '显示或隐藏太阳轨迹弧线与太阳位置小球',
    'sunlight.command.now': '当前时刻',
    'sunlight.command.now-hint': '把计算日与时刻设为系统当前时间',
    'sunlight.command.date': '计算日：{name}',
    'sunlight.command.date-hint': '在大寒日 / 冬至日 / 夏至日 / 春秋分之间切换',
    'sunlight.command.shadow': '阴影：{state}',
    'sunlight.command.shadow-hint': '打开或关闭方向光的实时投影',
    'sunlight.command.on': '开',
    'sunlight.command.off': '关',

    // ── 场地与气象 ─────────────────────────────────────────────
    'sunlight.field.city': '城市',
    'sunlight.field.latitude': '纬度（°）',
    'sunlight.field.longitude': '经度（°）',
    'sunlight.field.true-north': '真北偏角（°）',
    'sunlight.field.true-north-hint': '真北在图纸北（+Y）顺时针的方位角；0 表示图纸北即真北',
    'sunlight.field.custom': '自定义',

    // ── 时刻与阴影 ─────────────────────────────────────────────
    'sunlight.field.date': '计算日',
    'sunlight.field.time': '时刻',
    'sunlight.field.shadow': '实时阴影',
    'sunlight.field.path': '太阳轨迹',
    'sunlight.field.step': '轨迹步长（min）',

    // ── 太阳位置读数 ───────────────────────────────────────────
    'sunlight.readout.altitude': '高度角',
    'sunlight.readout.azimuth': '方位角',
    'sunlight.readout.declination': '赤纬',
    'sunlight.readout.eot': '均时差',
    'sunlight.readout.sunrise': '日出',
    'sunlight.readout.sunset': '日落',
    'sunlight.readout.solar-noon': '正午',
    'sunlight.readout.polar-day': '极昼：当日太阳不落',
    'sunlight.readout.polar-night': '极夜：当日太阳不升',
    'sunlight.readout.below-horizon': '太阳在地平线以下（夜间，不投影）',
    'sunlight.readout.minutes': '{count} 分钟',

    // ── 降级提示 ───────────────────────────────────────────────
    'sunlight.viewport-missing': '三维视口未就绪：当前宿主没有 api.viewport，日照阴影不会出现在视口里。',
    'sunlight.viewport-waiting': '三维视口还没有宿主：阴影与太阳轨迹会在三维视口创建后自动出现。',
    'sunlight.empty-scene':
      '当前场景还没有模型：太阳轨迹要按模型尺寸定位，加载模型后才会显示（阴影仍按默认尺度工作）。',
    'sunlight.tab-missing': '当前宿主没有功能区页签 API（registerRibbonTab），日照页签无法显示。',
    'sunlight.command-missing': '当前宿主没有功能区（registerRibbonCommand），日照命令无法注册。',
    'sunlight.command-needs-viewport': '三维视口未就绪：没有 api.viewport 时无法把太阳光与轨迹加进场景。',
    'sunlight.footer': '拖动时刻滑块即时更新太阳方向与阴影；分析结果将在 M2 提供。',
  },
  'en-US': {
    // needs-review: 全部为机翻，等译者复核
    'sunlight.tab.title': 'Sunlight',
    'sunlight.tab.empty-title': 'No sunlight commands available',
    'sunlight.tab.empty-hint': 'This host has no 3D viewport or ribbon command API; the settings panel still opens.',
    'sunlight.group.site': 'Site & climate',
    'sunlight.group.time': 'Time & shadows',
    'sunlight.group.analysis': 'Sun position',
    'sunlight.panel.title': 'Sunlight settings',

    'sunlight.command.toggle': 'Sun path',
    'sunlight.command.toggle-hint': 'Show or hide the sun path arc and the sun marker',
    'sunlight.command.now': 'Now',
    'sunlight.command.now-hint': 'Set the analysis date and time to the current system time',
    'sunlight.command.date': 'Analysis day: {name}',
    'sunlight.command.date-hint': 'Cycle through Major Cold / winter solstice / summer solstice / equinox',
    'sunlight.command.shadow': 'Shadows: {state}',
    'sunlight.command.shadow-hint': 'Turn the directional light shadow casting on or off',
    'sunlight.command.on': 'on',
    'sunlight.command.off': 'off',

    'sunlight.field.city': 'City',
    'sunlight.field.latitude': 'Latitude (°)',
    'sunlight.field.longitude': 'Longitude (°)',
    'sunlight.field.true-north': 'True north offset (°)',
    'sunlight.field.true-north-hint': 'Clockwise bearing of true north from drawing north (+Y); 0 means drawing north is true north',
    'sunlight.field.custom': 'Custom',

    'sunlight.field.date': 'Analysis day',
    'sunlight.field.time': 'Time',
    'sunlight.field.shadow': 'Real-time shadows',
    'sunlight.field.path': 'Sun path',
    'sunlight.field.step': 'Path step (min)',

    'sunlight.readout.altitude': 'Altitude',
    'sunlight.readout.azimuth': 'Azimuth',
    'sunlight.readout.declination': 'Declination',
    'sunlight.readout.eot': 'Equation of time',
    'sunlight.readout.sunrise': 'Sunrise',
    'sunlight.readout.sunset': 'Sunset',
    'sunlight.readout.solar-noon': 'Solar noon',
    'sunlight.readout.polar-day': 'Polar day: the sun never sets',
    'sunlight.readout.polar-night': 'Polar night: the sun never rises',
    'sunlight.readout.below-horizon': 'Sun below the horizon (night, no shadows)',
    'sunlight.readout.minutes': '{count} min',

    'sunlight.viewport-missing': '3D viewport is not ready: this host has no api.viewport, so sunlight shadows cannot be shown.',
    'sunlight.viewport-waiting': 'The 3D viewport has no host yet; shadows and the sun path appear once it is created.',
    'sunlight.empty-scene':
      'No model in the scene yet: the sun path is sized from the model, so it appears only after a model is loaded.',
    'sunlight.tab-missing': 'This host has no ribbon tab API (registerRibbonTab); the Sunlight tab cannot be shown.',
    'sunlight.command-missing': 'This host has no ribbon (registerRibbonCommand); sunlight commands cannot be registered.',
    'sunlight.command-needs-viewport': '3D viewport is not ready: without api.viewport the sun light and path cannot be added to the scene.',
    'sunlight.footer': 'Dragging the time slider updates the sun direction and shadows immediately; analysis results arrive in M2.',
  },
}

registerCatalog('sunlight', sunlightMessages)

/** 默认导出同一份表：i18n 覆盖率脚本按它统计词条。 */
export default sunlightMessages
