/**
 * `@building-in-one/bio-plugin-struct-quantity-takeoff` 的服务端入口（ADR-0105）。
 *
 * 在 `apply(ctx)` 时登记只读 HTTP 路由与三类 AI 工具；不写文档、不提供求解能力。
 * 卸载 / 切换 profile 时通过 `ctx.effect` 反序注销，路由与工具随之消失。
 */
import type { Context, Disposable, HttpRouteRegistry, ToolRegistry } from '@building-in-one/bio-sdk'
import type { MaterialTakeoffAnalysisPort } from '@building-in-one/bio-plugin-struct-material-takeoff'

import { createQuantityTakeoffHttpRoute } from './http.ts'
import { quantityTakeoffTools } from './tools.ts'
import type {
  QuantityTakeoffProjectWriter,
  QuantityTakeoffProjectWriteInput,
} from './tools.ts'

export * from './quantity.ts'
export * from './csv.ts'
export * from './http.ts'
export * from './tools.ts'

/** 插件 id（与 profile 清单 / 客户端模块 / 验收一致）。 */
export const QUANTITY_TAKEOFF_PLUGIN_ID = 'bio-plugin-struct-quantity-takeoff'

interface BioFacade {
  readonly tools?: ToolRegistry
  readonly http?: HttpRouteRegistry
}

/**
 * 解析当前装配的结构编排服务；用 `ctx.get` 而不是 `inject`，使工具 / 路由登记
 * 不成为插件装载的硬门槛（与材料统计 / 多高层同一取舍）。
 */
function resolveAnalysis(ctx: Context): MaterialTakeoffAnalysisPort | undefined {
  try {
    const value = ctx.get('structAnalysis') as unknown
    if (value === null || typeof value !== 'object') return undefined
    const candidate = value as { readonly document?: unknown }
    if (typeof candidate.document !== 'function') return undefined
    return value as MaterialTakeoffAnalysisPort
  } catch {
    return undefined
  }
}

const plugin = {
  id: QUANTITY_TAKEOFF_PLUGIN_ID,
  apply(ctx: Context): void {
    const bio = ctx.get('bio') as BioFacade | undefined
    const analysis = (): MaterialTakeoffAnalysisPort | undefined => resolveAnalysis(ctx)
    const now = (): string => new Date().toISOString()
    const disposables: Disposable[] = []

    const writeProjectText: QuantityTakeoffProjectWriter = async (
      input: QuantityTakeoffProjectWriteInput,
    ) => {
      const tool = bio?.tools?.get('file.write')
      if (tool === undefined) {
        throw new Error(
          '当前宿主没有登记 file.write 项目文件工具，无法把工程量 CSV 写到当前项目目录；' +
            '请改用界面「导出 CSV」或确认宿主启用了项目文件工具。',
        )
      }
      return tool.execute(
        {
          path: input.path,
          content: input.content,
          overwrite: true,
          createDirs: false,
        },
        input.execution,
      )
    }

    try {
      if (bio?.tools !== undefined) {
        const tools = quantityTakeoffTools({ analysis, writeProjectText, now })
        for (const tool of tools) disposables.push(bio.tools.register(tool))
      }
      if (bio?.http !== undefined) {
        disposables.push(bio.http.register(createQuantityTakeoffHttpRoute(analysis, { now })))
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
          console.error('[bio-plugin-struct-quantity-takeoff] 注销贡献失败', error)
        }
      }
    })
  },
}

export default plugin
