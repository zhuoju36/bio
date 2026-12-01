/**
 * **Node 解析桥**（不是浏览器模块）。
 *
 * 客户端插件在浏览器里按 `/plugins/<id>/<文件>` 静态下发（目录即插件 id），
 * 因此跨插件引用写作 `../bio-plugin-struct/units.js` 在浏览器里正好解析到
 * `/plugins/bio-plugin-struct/units.js`——结构插件真正下发的那份。
 * Node 里相对路径按源文件目录解析，`../bio-plugin-struct/units.js` 会落到
 * 本目录；这个文件把它转回仓库里的真实实现，保证**两个环境只有一份换算**。
 *
 * 浏览器永远不会请求本文件（`/plugins/bio-plugin-struct-workbench/units.js`
 * + `../...` 归一化后指向另一个插件目录），所以它只是测试/Node 的桥。
 */
export * from '../../bio-plugin-struct/client/units.js'
