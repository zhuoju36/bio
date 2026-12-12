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
    'sunlight.footer': '拖动时刻滑块即时更新太阳方向与阴影；累计日照见「累计日照」面板。',

    // ── 累计日照（M2）────────────────────────────────────────────
    'sunlight.analysis.panel.title': '累计日照',
    'sunlight.analysis.group.params': '分析参数',
    'sunlight.analysis.group.results': '结果摘要',
    'sunlight.analysis.field.start': '开始时刻',
    'sunlight.analysis.field.end': '结束时刻',
    'sunlight.analysis.field.step': '时间步长',
    'sunlight.analysis.field.max-samples': '采样上限',
    'sunlight.analysis.field.max-samples-hint': '超过上限按均匀跨步降采样；顶点模式默认 20000',
    'sunlight.analysis.button.run': '执行分析',
    'sunlight.analysis.button.cancel': '取消',
    'sunlight.analysis.progress': '{done} / {total} 个采样点',
    'sunlight.analysis.progress-idle': '未开始',
    'sunlight.analysis.status.idle': '就绪',
    'sunlight.analysis.status.running': '正在计算…',
    'sunlight.analysis.status.done': '已完成',
    'sunlight.analysis.status.cancelled': '已取消',
    'sunlight.analysis.status.error': '执行失败',
    'sunlight.analysis.mode.worker': 'worker',
    'sunlight.analysis.mode.inline': 'inline（主线程分块）',
    'sunlight.analysis.mode.reason': '；原因：{reason}',
    'sunlight.analysis.readout.samples': '采样点',
    'sunlight.analysis.readout.instants': '时刻数',
    'sunlight.analysis.readout.step': '步长',
    'sunlight.analysis.readout.mode': '模式',
    'sunlight.analysis.readout.mean': '平均',
    'sunlight.analysis.readout.min': '最小',
    'sunlight.analysis.readout.max': '最大',
    'sunlight.analysis.readout.window': '时间窗',
    'sunlight.analysis.readout.compliance': '规范达标率',
    'sunlight.analysis.compliance-placeholder': '—（规范判定将在 M3 提供）',
    'sunlight.analysis.explain':
      '当前结果基于 {samples} 个采样点、{instants} 个时刻、步长 {step} 分钟、模式 {mode}。',
    'sunlight.analysis.stale': '参数或场景已变化：当前结果可能已过期，请重新执行。',
    'sunlight.analysis.colorbar.title': '累计日照（h）',
    'sunlight.analysis.colorbar.note': '0 – {hours} h（时间窗 {minutes} 分钟）',
    'sunlight.analysis.zero-samples': '该时间窗内没有任何地平线以上的时刻；请检查计算日与时间窗。',
    'sunlight.analysis.error.no-viewport': '三维视口未就绪：没有 api.viewport 时读不到场景网格，无法做累计日照分析。',
    'sunlight.analysis.error.no-model': '当前场景没有可分析的三角网格：请先在三维视口里加载或创建体块。',
    'sunlight.analysis.error.no-samples': '场景里没有可用顶点：请检查模型是否为空或已被隐藏。',
    'sunlight.analysis.error.bad-window': '时间窗或步长不合法：{reason}',
    'sunlight.analysis.error.run': '分析失败：{reason}',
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
    'sunlight.footer': 'Dragging the time slider updates the sun direction and shadows immediately; see the Cumulative sunlight panel for totals.',

    // needs-review: M2, machine-translated
    'sunlight.analysis.panel.title': 'Cumulative sunlight',
    'sunlight.analysis.group.params': 'Analysis settings',
    'sunlight.analysis.group.results': 'Result summary',
    'sunlight.analysis.field.start': 'Start time',
    'sunlight.analysis.field.end': 'End time',
    'sunlight.analysis.field.step': 'Time step',
    'sunlight.analysis.field.max-samples': 'Sample limit',
    'sunlight.analysis.field.max-samples-hint': 'Above the limit, samples are decimated by a uniform stride; vertex mode defaults to 20000',
    'sunlight.analysis.button.run': 'Run analysis',
    'sunlight.analysis.button.cancel': 'Cancel',
    'sunlight.analysis.progress': '{done} / {total} sample points',
    'sunlight.analysis.progress-idle': 'Not started',
    'sunlight.analysis.status.idle': 'Ready',
    'sunlight.analysis.status.running': 'Computing…',
    'sunlight.analysis.status.done': 'Done',
    'sunlight.analysis.status.cancelled': 'Cancelled',
    'sunlight.analysis.status.error': 'Failed',
    'sunlight.analysis.mode.worker': 'worker',
    'sunlight.analysis.mode.inline': 'inline (main-thread chunks)',
    'sunlight.analysis.mode.reason': '; reason: {reason}',
    'sunlight.analysis.readout.samples': 'Samples',
    'sunlight.analysis.readout.instants': 'Instants',
    'sunlight.analysis.readout.step': 'Step',
    'sunlight.analysis.readout.mode': 'Mode',
    'sunlight.analysis.readout.mean': 'Mean',
    'sunlight.analysis.readout.min': 'Min',
    'sunlight.analysis.readout.max': 'Max',
    'sunlight.analysis.readout.window': 'Window',
    'sunlight.analysis.readout.compliance': 'Compliance rate',
    'sunlight.analysis.compliance-placeholder': '— (code compliance arrives in M3)',
    'sunlight.analysis.explain':
      'Current result uses {samples} sample points, {instants} instants, step {step} min, mode {mode}.',
    'sunlight.analysis.stale': 'Settings or scene changed: this result may be stale; run the analysis again.',
    'sunlight.analysis.colorbar.title': 'Cumulative sunlight (h)',
    'sunlight.analysis.colorbar.note': '0 – {hours} h (window {minutes} min)',
    'sunlight.analysis.zero-samples': 'No instant in this window is above the horizon; check the analysis day and time window.',
    'sunlight.analysis.error.no-viewport': '3D viewport is not ready: without api.viewport the scene mesh cannot be read, so cumulative sunlight analysis is unavailable.',
    'sunlight.analysis.error.no-model': 'The scene has no analyzable triangle mesh: load or create a block in the 3D viewport first.',
    'sunlight.analysis.error.no-samples': 'The scene has no usable vertices: check whether the model is empty or hidden.',
    'sunlight.analysis.error.bad-window': 'Invalid time window or step: {reason}',
    'sunlight.analysis.error.run': 'Analysis failed: {reason}',
  },
}

registerCatalog('sunlight', sunlightMessages)

/** 默认导出同一份表：i18n 覆盖率脚本按它统计词条。 */
export default sunlightMessages
