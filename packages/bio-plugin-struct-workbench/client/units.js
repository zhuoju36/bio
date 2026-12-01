/**
 * 单位换算（工作台侧）—— **单一实现转出**。
 *
 * 换算函数全部住在结构插件的 `client/units.js`：结构与工作台显示的是**同一个
 * 物理量**，各写一份必然漂移成"结果表按 kN、视口色标按 N"，而两个数都看起来
 * 正常。这里只做 re-export，历史调用方（`tables.js` / `selected-result.js` /
 * `properties.js` / …）不需要改 import 路径。
 *
 * 路径为什么是 `../bio-plugin-struct/units.js`：浏览器里客户端插件按
 * `/plugins/<id>/<文件>` 下发，这个相对路径归一化成
 * `/plugins/bio-plugin-struct/units.js`（结构插件真实实现）；Node 里由
 * `packages/bio-plugin-struct-workbench/bio-plugin-struct/units.js` 的桥转回
 * 同一份源码。两个环境都只有一份模块状态（单位系统切换同时生效）。
 */
export * from '../bio-plugin-struct/units.js'
