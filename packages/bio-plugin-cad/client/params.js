/**
 * 客户端可调参数的默认值：**唯一来源**。
 *
 * 服务端插件 Config（`src/index.ts` 的 `CAD_CONFIG`）与这里保持一致；
 * 客户端挂载时从宿主 `/api/settings` 读到有效值后覆盖它们。
 * 改默认值只改这一处（外加服务端 Config 的同一组数字，见该文件的注释）。
 *
 * 单位都是图纸单位（mm）；圆角/倒角取 0 表示"只收角"。
 */
export const PARAM_DEFAULTS = {
  filletRadius: 200,
  chamferDistance: 200,
  arrayRows: 2,
  arrayCols: 2,
  arrayStepX: 3000,
  arrayStepY: 3000,
  polarCount: 6,
  polarAngle: 360,
  scaleFactor: 2,
  divideSegments: 3,
  measureDistance: 1000,
}
