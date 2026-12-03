/**
 * **Node 解析桥**（不是浏览器模块）。
 *
 * 客户端插件在浏览器里按 `/plugins/<id>/<文件>` 静态下发，因此跨插件引用写作
 * `../bio-plugin-struct/display-number.js` 在浏览器里正好解析到结构插件真正下发
 * 的那份。Node 里相对路径按源文件目录解析，会落到本目录；这个文件把它转回仓库
 * 里的真实实现，保证两个环境只有一份格式化规则（与同目录 `units.js` 同理）。
 *
 * 浏览器永远不会请求本文件。
 */
export * from '../../bio-plugin-struct/client/display-number.js'
