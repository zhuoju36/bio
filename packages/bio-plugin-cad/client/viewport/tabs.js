/**
 * ribbon 的标签页与分组：**从命令注册表派生**，不再手写。
 *
 * 新增命令只动 `commands.js`，按钮自动出现。
 */
import { buildRibbonTabs } from '../commands.js'

export const RIBBON_TABS = buildRibbonTabs()
