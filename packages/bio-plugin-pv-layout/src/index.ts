import type { Context, Disposable, HttpRouteRegistry } from '@building-in-one/bio-sdk'

import { createPvProjectHttpRoute, PV_PROJECT_SERVICE_ID } from './http.ts'

export * from './http.ts'

/** 插件 id（与配置清单、客户端模块保持一致）。 */
export const PV_LAYOUT_PLUGIN_ID = 'bio-plugin-pv-layout'

interface BioFacade {
  readonly http?: HttpRouteRegistry
}

/**
 * 光伏布置插件的服务端半边：只注册 `/api/pv/project`。
 *
 * 面板、场景 provider、项目文件保存 / 打开与 AI 工具都在客户端；服务端
 * 用 `bio-pv-core` 保证校验与派生只有一份实现。没有 `bio.http` 的旧宿主
 * 不会让整个配置启动失败，客户端会收到接口缺失的可读错误。
 */
const plugin = {
  id: PV_LAYOUT_PLUGIN_ID,
  apply(ctx: Context): void {
    const bio = ctx.get('bio') as BioFacade | undefined
    const disposables: Disposable[] = []
    try {
      if (bio?.http !== undefined) {
        disposables.push(bio.http.register(createPvProjectHttpRoute()))
      }
    } catch (error) {
      for (const dispose of [...disposables].reverse()) {
        try {
          dispose()
        } catch {
          // 回滚失败不掩盖原始错误。
        }
      }
      throw error
    }
    ctx.effect(() => () => {
      for (const dispose of [...disposables].reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-pv-layout] 注销贡献失败', error)
        }
      }
    })
  },
}

export { PV_PROJECT_SERVICE_ID }
export default plugin
