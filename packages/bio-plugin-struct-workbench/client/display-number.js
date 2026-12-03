/**
 * 显示层数字格式化（工作台侧的**单一入口**）。
 *
 * 实现住在结构插件 `bio-plugin-struct/client/display-number.js`：单位换算与
 * 数值格式化是同一份"显示口径"，工作台已经单向依赖它的 `units.js`（见
 * `client/units.js` 文件头），这里只做 re-export，不另写第二套规则。
 *
 * 为什么路径是 `../bio-plugin-struct/display-number.js`：浏览器里客户端插件按
 * `/plugins/<id>/<文件>` 下发，这个相对路径正好指向结构插件的真实实现；Node 里
 * 由 `packages/bio-plugin-struct-workbench/bio-plugin-struct/display-number.js`
 * 的桥转回同一份源码。两个环境都只有一份模块状态。
 *
 * 所有面向用户的数字（结果面板、状态栏耗时、色标刻度、toast）都应经过
 * `formatDisplayNumber(value, options)`；**不要**在面板里再写 `toFixed()` /
 * `toPrecision()`，否则同一个数在不同面板会出现不同位数。
 */

export * from '../bio-plugin-struct/display-number.js'
