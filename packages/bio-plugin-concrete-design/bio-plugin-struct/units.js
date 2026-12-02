/**
 * **Node 解析桥**（不是浏览器模块）：见同目录 `result-color.js` 的同一约定。
 *
 * 浏览器里 `../bio-plugin-struct/units.js` 解析到
 * `/plugins/bio-plugin-struct/units.js`（基础结构插件下发的真实实现，与视口/
 * 钢结构插件共享同一个模块实例 = 同一份单位系统）；
 * Node 里本文件把它转回 `packages/bio-plugin-struct/client/units.js`。
 */
export * from '../../bio-plugin-struct/client/units.js'
