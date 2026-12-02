/**
 * `@building-in-one/bio-plugin-viewport` 的稳定契约常量。
 *
 * 服务端（`src/index.ts`）与浏览器侧（`client/index.js`）各有一份镜像，
 * 由 `client/test/index.test.js` 钉住一致——客户端模块是服务端原样下发的
 * 浏览器文件，不能 import 本包的 `dist`。
 */

/** 插件 id，与 profile 清单、客户端静态目录 `/plugins/<id>/` 一致。 */
export const PLUGIN_ID = 'bio-plugin-viewport'

/**
 * 三维视口能力标签。
 *
 * 专业插件/宿主据此判断"当前 profile 声明了三维视口能力"，**不**用它
 * 判断视口是否真的可用：能力标签是装配期声明，视口实现始终来自
 * `@building-in-one/bio-viewport` 库。
 */
export const VIEWPORT3D_CAPABILITY = 'viewport3d'

/** 本插件对宿主声明的 capability 清单（只读）。 */
export const VIEWPORT_PLUGIN_CAPABILITIES: readonly string[] = Object.freeze([
  VIEWPORT3D_CAPABILITY,
])
