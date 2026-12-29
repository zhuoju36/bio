/**
 * **Node 解析桥**（不是浏览器模块）：见同目录 `units.js` 的同一约定。
 *
 * 浏览器里 `../bio-plugin-struct/run-combinations-dialog.js` 解析到基础结构插件
 * 下发的真实实现；Node 里本文件把它转回 `packages/bio-plugin-struct/client/`。
 */
export * from '../../bio-plugin-struct/client/run-combinations-dialog.js'
