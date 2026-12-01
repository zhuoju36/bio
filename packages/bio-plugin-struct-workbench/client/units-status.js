/**
 * 状态栏「模型单位」常驻项（P161）。
 *
 * 为什么单独一条，而不是并进状态文本：单位是**整份模型的显示口径**，从打开
 * 文档到求解、切工况、锁定/解锁都不变；状态文本会被求解回执、命令回执、
 * 「未保存」等一次性消息覆盖，把单位写进去会跟着消失。反过来，单位也不该
 * 复述求解/派生信息——两件事分开，各自稳定。
 *
 * 为什么文案来自 `t()`：外壳在切语言时统一重刷状态项（`refreshStatusItems`），
 * 只有把文案保持成函数才能跟着变；这里不能把 `t()` 在注册时求值成字符串。
 *
 * 这是**说明**不是设置：单位由文档层 SI + 界面工程单位约定决定，没有"切换
 * 单位"的动作，所以该项不挂 `onClick`，只提供 `title` 解释口径
 * （见 `docs/adr/0017-struct-core-and-specializations.md` §一）。
 */

import { t } from './i18n.js'
import { forceUnit, lengthUnit, momentUnit, stressUnit } from './units.js'

/** 稳定 id：验收脚本与用户偏好都按它定位，不能随文案变。 */
export const UNITS_STATUS_ITEM_ID = 'struct-workbench.units'

/**
 * 造状态栏单位项。
 *
 * 不依赖 store：显示口径与文档/结果状态无关。外壳没有 `registerStatusItem`
 * 时由装配层跳过（见 `index.js` 的 `registerStatusItem` 兜底）。
 *
 * @returns {object} `bio-ui` 的 StatusItem
 */
export function createUnitsStatusItem() {
  return {
    id: UNITS_STATUS_ITEM_ID,
    // 状态栏按钮的 `data-command`：验收脚本/选择器按稳定命令名找它，与 id 同值。
    commandId: UNITS_STATUS_ITEM_ID,
    // 文案在 render 时现取：设置里切单位系统后，状态栏下一次刷新就是新口径
    // （不再是"单位：m · kN"这种写死的旧值）。
    text: () =>
      t('workbench.units.status', { length: lengthUnit(), force: forceUnit() }),
    title: () =>
      t('workbench.units.status-title', {
        length: lengthUnit(),
        force: forceUnit(),
        moment: momentUnit(),
        stress: stressUnit(),
      }),
    tone: () => 'muted',
    // 排在求解状态（0）之后；模型锁是 leading 区，两者不在同一容器里比较。
    order: 20,
  }
}
