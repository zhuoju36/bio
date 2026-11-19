/**
 * CAD 基础插件的客户端模块。
 *
 * 提供图纸视口与图层面板。它是**基线 bundle 的一部分**，
 * 因此每个专业 profile 都会加载它（ADR-0012）。
 *
 * 这个模块由应用动态 import 后调用 `apply(api)`——插件自己决定挂什么面板，
 * 应用不需要知道"图纸视口"这个名字。
 */
import { draftLayersPanel } from './layers.js'
import { draftViewportPanel } from './viewport.js'

export default {
  id: 'bio-plugin-cad',
  apply(api) {
    const disposers = [
      api.registerPanel(draftViewportPanel),
      api.registerPanel(draftLayersPanel),
    ]
    return () => {
      for (const dispose of disposers) dispose()
    }
  },
}
