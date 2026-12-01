/**
 * **Node 解析桥**（不是浏览器模块）：见 workbench 同路径文件。
 *
 * 浏览器里 `../bio-plugin-struct/units.js` 解析到
 * `/plugins/bio-plugin-struct/units.js`（结构插件下发的真实实现）；
 * Node 里本文件把它转回 `packages/bio-plugin-struct/client/units.js`。
 */
export * from '../../bio-plugin-struct/client/units.js'
