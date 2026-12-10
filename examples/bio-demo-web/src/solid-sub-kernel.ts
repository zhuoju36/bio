/**
 * 未绑定子内核的**明确拒绝**替身（服务层装配用）。
 *
 * ## 为什么需要它
 *
 * demo 的 `/api/geo/shape|surface|curve|brep` 是 `SolidKernel` 的扩展
 * （`GeoShapeKernel` / `GeoSurfaceKernel` / `GeoCurveKernel` / `GeoBrepKernel`）：
 * wasm 由 `SolidKernelClient` 实现，geom 由 `GeomRustKernel` 实现 shape / surface /
 * curve 三个（brep 仍未绑定）；native 与其它后端都没有这些扩展。服务端不能用
 * "backend !== 'wasm' 就退出"（那正是 P316 要拆掉的卡点），也不能把这些路由
 * 悄悄变成 404。
 *
 * 做法：服务照常装配；没有实现的后端用一个"每个方法都回 503"的替身。这样
 * 路由/能力门禁的行为不变——请求合法、只是当前后端不具备该扩展——
 * 错误码仍是 `solid-kernel-unavailable`（503）。
 *
 * 替身只用 `Proxy` 覆盖方法读取：调用方拿到的是 async 函数，不会误以为它是
 * 真的内核对象（`then` / `toJSON` 等特殊键返回 undefined，避免把替身当成
 * Promise 或被 JSON 序列化）。
 */

import { solidError } from '@building-in-one/bio-solid'
import type { KernelBackend } from '@building-in-one/bio-solid'

/**
 * 构造一个"所有方法都明确拒绝"的子内核替身。
 *
 * @param backend 当前实际后端（写进错误文案，便于部署排查）
 * @param feature 能力/接口名（`shape` / `surface` / `curve` / `brep`）
 */
export function unavailableSubKernel<T extends object>(
  backend: KernelBackend,
  feature: string,
): T {
  const reject = async (): Promise<never> => {
    throw solidError(
      'solid-kernel-unavailable',
      `后端 ${backend} 未绑定几何 ${feature} 扩展（Geo${feature[0]?.toUpperCase() ?? ''}${feature.slice(1)}Kernel）；` +
        '该路径是 wasm 后端的扩展能力，要用它请设置 BIO_GEOMETRY_RUNTIME=wasm。',
      'backend',
    )
  }
  return new Proxy({} as T, {
    get(_target, property) {
      if (typeof property !== 'string') return undefined
      // 不要把替身伪装成 thenable / JSON 对象。
      if (property === 'then' || property === 'toJSON' || property === 'constructor') return undefined
      return reject
    },
  })
}
