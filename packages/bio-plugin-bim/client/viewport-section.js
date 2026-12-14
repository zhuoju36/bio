/**
 * 视口侧的剖切句柄：把 `section-cut.js` 的领域状态接到内核 `createSection`。
 *
 * 职责很窄：
 *  - 汇总当前所有链接 provider 的模型材质（`provider.materials()`），让内核
 *    把同一个裁剪平面挂到每份材质上；
 *  - 暴露 `apply(cut)`（状态 → 平面 → 材质 → 示意面）、`attach(material)`
 *    （新建材质立即继承当前剖切）与 `dispose()`（清裁剪面、摘示意面）。
 *
 * 只挂**模型材质**、不碰 `renderer.clippingPlanes`：网格/灯光/剖切面示意等
 * 辅助对象因此不被裁掉，与 CAD3D 的约定一致。
 */

import { createSection } from '@building-in-one/bio-viewport'

import { sectionCutPlane } from './section-cut.js'

/**
 * @param {{
 *   scene?: import('three').Scene | null,
 *   providers?: Map<string, { materials?: () => Array<import('three').Material | null | undefined> }>,
 *   helper?: boolean,
 *   helperSize?: number,
 *   colors?: { surface?: number, border?: number },
 * }} options
 */
export function createViewportSection(options = {}) {
  const scene = options.scene ?? null
  const providers = options.providers ?? new Map()

  const kernel = createSection({
    scene,
    ...(options.helper === undefined ? {} : { helper: options.helper }),
    ...(options.helperSize === undefined ? {} : { helperSize: options.helperSize }),
    ...(options.colors === undefined ? {} : { colors: options.colors }),
    materials: () => {
      const materials = []
      for (const provider of providers.values()) {
        if (provider === null || provider === undefined) continue
        if (typeof provider.materials !== 'function') continue
        const list = provider.materials()
        if (!Array.isArray(list)) continue
        for (const material of list) materials.push(material)
      }
      return materials
    },
  })

  return {
    /** 应用领域剖切状态；返回内核诊断。 */
    apply(cut) {
      return kernel.apply(sectionCutPlane(cut))
    },
    /**
     * 新建材质立即挂上当前裁剪平面（provider 的 `ensureMaterial` 调用）。
     * 关闭剖切时内核会把材质裁剪面清成 null，不会留下旧平面。
     */
    attach(material) {
      kernel.attach(material)
    },
    /** 把当前裁剪平面刷到回调给出的全部材质（返回材质数）。 */
    applyMaterials(force = false) {
      return kernel.applyMaterials(force)
    },
    info() {
      return kernel.info()
    },
    state() {
      return kernel.state
    },
    planes() {
      return kernel.planes
    },
    dispose() {
      kernel.dispose()
    },
  }
}
