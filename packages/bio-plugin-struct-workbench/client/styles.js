/**
 * 面板里共用的几个内联样式。
 *
 * 为什么用内联样式而不是新增 CSS 类：本插件的面板要被任何宿主加载，
 * 而宿主的样式表不一定包含本插件新增的类。`bio-ui` 只保证
 * `bio-panel-pad` / `bio-muted` / `bio-kv` / `bio-code` 这几个通用类；
 * 标题层级、过期告警这类"没有样式就看不出来"的东西自带最小样式，
 * 避免宿主漏了 CSS 时把过期告警和普通说明长得一样。
 */

/** 面板/一级标题。 */
export const HEADING_STYLE =
  'margin:0 0 8px;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#7d8b9a'

/** 二级标题（分组名、工况名、组合名）。 */
export const SUBHEADING_STYLE = 'margin:12px 0 4px;font-size:12px;color:#d6e2ee'

/** 说明性小字。 */
export const NOTE_STYLE = 'margin:4px 0 0;font-size:11px;color:#7d8b9a;line-height:1.5'

/** 过期/失败这类必须显眼的告警。 */
export const ALERT_STYLE =
  'margin:8px 0;padding:8px 10px;border:1px solid #ff6b6b;border-radius:var(--bio-radius-md);' +
  'background:#2a1515;color:#ffd7d7;font-size:12px;line-height:1.5'

/** 通过/正常提示。 */
export const OK_STYLE =
  'margin:8px 0;padding:6px 10px;border:1px solid #2f6b4f;border-radius:var(--bio-radius-md);' +
  'background:#12251b;color:#a8e6c1;font-size:12px'

/** 无法判断（`none`）的提示：刻意与"通过"用不同颜色，避免被扫读成绿色。 */
export const NONE_STYLE =
  'margin:8px 0;padding:6px 10px;border:1px solid #8a6d2f;border-radius:var(--bio-radius-md);' +
  'background:#241f12;color:#f0d79a;font-size:12px'

/** 列表：去掉默认圆点与缩进，保持面板紧凑。 */
export const LIST_STYLE = 'margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px'
