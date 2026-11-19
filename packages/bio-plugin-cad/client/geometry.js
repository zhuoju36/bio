/**
 * 几何工具的入口：按主题拆到 `geometry/` 下，这里只做汇总导出。
 *
 * - `primitives`：基元、求交、投影、弧
 * - `fillet`：圆角 / 倒角
 * - `transforms`：镜像 / 旋转 / 缩放
 * - `measure`：弧长与等分
 *
 * 都是纯函数（不碰 DOM），因此 Node 可以直接单测。
 */
export * from './geometry/primitives.js'
export * from './geometry/fillet.js'
export * from './geometry/transforms.js'
export * from './geometry/measure.js'
