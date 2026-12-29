/**
 * `@building-in-one/bio-plugin-struct-drawings` —— 结构制图插件的
 * **服务端半边**。
 *
 * 图纸生成、投影、SVG/DXF 序列化、对话框与浏览器下载全部在 `client/` 下
 * （纯 JS，浏览器与 Node 单测同一份实现）。服务端不注册服务、不开 HTTP
 * 路由、不写项目文档：绘图对话框只读取宿主已有的
 * `GET /api/struct/document.json`，在浏览器里按所选规格/方向生成图纸并下载。
 *
 * 这里只导出稳定契约常量与一个最小的合法 cordis 组件（`apply` 为空）。
 * profile 清单的 `entry` 是**服务端**装载入口，loader 会 `import()` 它并
 * `ctx.use()`；返回带 `apply` 的对象是最小的合法形态。没有 `inject`：不依赖
 * 任何槽位，装不装都不影响其它插件。
 */

/** 插件 id，与 profile 清单、客户端模块、Ribbon 页签前缀保持一致。 */
export const STRUCT_DRAWINGS_PLUGIN_ID = 'bio-plugin-struct-drawings'

/** 只读输入契约：绘图数据来自当前结构文档，不新增服务端能力。 */
export const STRUCT_DRAWINGS_INPUT = '/api/struct/document.json'

/** 图纸输出契约版本（版面/投影口径变化时进位）。 */
export const STRUCT_DRAWINGS_SPEC_VERSION = 1

/** 最小 cordis 组件：服务端没有贡献（全部能力都是客户端纯函数 + facade 注册）。 */
const plugin = {
  id: STRUCT_DRAWINGS_PLUGIN_ID,
  apply(): void {
    // 服务端不注册任何能力；制图在 client/ 下完成。
  },
}

export default plugin
