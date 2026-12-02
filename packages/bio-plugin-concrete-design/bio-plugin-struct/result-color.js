/**
 * **Node 解析桥**（不是浏览器模块）：见钢插件同目录 `result-color.js` 的同一约定。
 *
 * 浏览器里 `../bio-plugin-struct/result-color.js` 解析到
 * `/plugins/bio-plugin-struct/result-color.js`（基础结构插件下发的真实实现，
 * 与基础视口共享同一个模块实例 = 同一个注册表）；
 * Node 里本文件把它转回 `packages/bio-plugin-struct/client/result-color.js`，
 * 这样混凝土插件的 `node --test client/*.test.js` 不需要打包或别名。
 */
export * from '../../bio-plugin-struct/client/result-color.js'
