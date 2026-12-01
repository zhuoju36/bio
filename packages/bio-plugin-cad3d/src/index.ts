/**
 * `@building-in-one/bio-plugin-cad3d` —— 三维 CAD 插件的**服务端半边**。
 *
 * 按 ADR-0012，profile 决定装哪些插件；按 ADR-0054，**三维内核（OCCT wasm）
 * 跑在服务端，浏览器只收网格/边线**。本插件负责的是浏览器的三维视口与命令，
 * 内核 HTTP 端点（`/api/solid/*`）由 P8.0 的宿主实现提供——所以这里**不注册
 * 任何业务服务**，也不 import 内核：
 *
 *  - 内核未就绪（503 / 端点尚未合并）时，客户端仍能装配：视口显示空网格，
 *    命令禁用并说明原因，不伪造几何，也不阻塞 profile；
 *  - 服务端保留一个合法的 cordis 组件而不是把清单 entry 指向客户端目录，
 *    与 `bio-plugin-files` 同一形态：loader 的 `entry` 是服务端装载入口。
 *
 * 没有 `inject` / `requires`：本插件不依赖任何槽位，装不装都不影响其它插件。
 */

/** 插件 id，与 profile 清单、面板/命令 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-cad3d'

/** 最小 cordis 组件：服务端没有可注册的东西。 */
const plugin = {
  id: PLUGIN_ID,
  apply(): void {
    // 三维内核与 `/api/solid/*` 属于宿主（P8.0）；本插件只在浏览器里装配视口。
  },
}

export default plugin
