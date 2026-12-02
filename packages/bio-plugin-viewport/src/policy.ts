/**
 * 三维视口薄插件的**默认编排策略**。
 *
 * 这里只放"宿主怎么创建/驱动视口"的策略，不放视口实现：
 *
 *  - `maxPixelRatio`：DPR 上限。与 `@building-in-one/bio-viewport` 的缺省
 *    值一致（`min(devicePixelRatio, 2)`），但由薄插件显式声明，宿主可以按
 *    部署环境覆盖；
 *  - `autoStart`：创建后是否立即请求首帧（内核缺省 true）；
 *  - `loop`：循环策略。内核是**按需渲染**（`requestRender()`），
 *    `'on-demand'` 是唯一被支持的取值；写成字段是为了让"没有常驻 rAF"成为
 *    可审计的装配契约，而不是散落在各专业插件里的约定。
 *
 * 薄插件不复制内核的渲染循环：`loop` 只是标签，真正的调度仍由
 * `createViewportHost` 的 `requestRender()` / 帧回调完成。
 */

/** 薄插件的视口编排策略（只读快照）。 */
export interface Viewport3dPolicy {
  /** DPR 上限；缺省 2（与内核一致）。 */
  readonly maxPixelRatio: number
  /** 创建后是否立即请求首帧；缺省 true。 */
  readonly autoStart: boolean
  /** 渲染循环策略；内核只有按需渲染，当前唯一合法值 `'on-demand'`。 */
  readonly loop: 'on-demand'
}

/** 缺省策略：DPR 上限 2、自动首帧、按需渲染。 */
export const DEFAULT_VIEWPORT_POLICY: Viewport3dPolicy = Object.freeze({
  maxPixelRatio: 2,
  autoStart: true,
  loop: 'on-demand',
})

/** DPR 上限的合法区间：低于 0.5 会明显糊，高于 4 没有现实收益。 */
export const MIN_PIXEL_RATIO = 0.5
/** DPR 上限的合法区间上界。 */
export const MAX_PIXEL_RATIO = 4

/**
 * 合并/校验策略。
 *
 * 非法值**抛错**而不是静默回退：策略是装配契约，部署方写错时应当启动即失败
 * （profile 装配诊断可读），而不是在某个视口上表现为"怎么比别的专业糊"。
 */
export function normalizeViewportPolicy(
  input: Partial<Viewport3dPolicy> = {},
): Viewport3dPolicy {
  const maxPixelRatio = input.maxPixelRatio ?? DEFAULT_VIEWPORT_POLICY.maxPixelRatio
  if (!Number.isFinite(maxPixelRatio) || maxPixelRatio < MIN_PIXEL_RATIO || maxPixelRatio > MAX_PIXEL_RATIO) {
    throw new Error(
      `viewport3d 策略非法：maxPixelRatio=${String(maxPixelRatio)}，` +
        `应在 [${MIN_PIXEL_RATIO}, ${MAX_PIXEL_RATIO}] 内。`,
    )
  }
  const loop = input.loop ?? DEFAULT_VIEWPORT_POLICY.loop
  if (loop !== 'on-demand') {
    throw new Error(`viewport3d 策略非法：loop=${JSON.stringify(loop)}（当前只支持 'on-demand'）。`)
  }
  return Object.freeze({
    maxPixelRatio,
    autoStart: input.autoStart ?? DEFAULT_VIEWPORT_POLICY.autoStart,
    loop,
  })
}

/**
 * 把设备 DPR 夹到策略上限。
 *
 * 这是**策略**而非内核复制：内核仍然在自己的 `pixelRatio` 缺省里做同样的
 * 安全夹取；薄插件只是把这个值显式算出来，让宿主能读到一个确定数字
 * （诊断/验收需要），而不是在两次调用间依赖全局 `devicePixelRatio`。
 */
export function clampDevicePixelRatio(devicePixelRatio: number, maxPixelRatio: number): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) return 1
  const limit = Number.isFinite(maxPixelRatio) && maxPixelRatio > 0 ? maxPixelRatio : DEFAULT_VIEWPORT_POLICY.maxPixelRatio
  return Math.min(devicePixelRatio, limit)
}
