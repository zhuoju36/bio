/**
 * **Node 解析桥**（不是浏览器模块）：见同目录 `units.js` / `result-color.js` 的同一约定。
 *
 * 浏览器里 `../bio-plugin-struct/design-flow.js` 解析到
 * `/plugins/bio-plugin-struct/design-flow.js`（基础结构插件下发的真实实现）；
 * Node 里本文件把它转回 `packages/bio-plugin-struct/client/design-flow.js`。
 */
export * from '../../bio-plugin-struct/client/design-flow.js'
