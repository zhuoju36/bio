/**
 * `@building-in-one/bio-plugin-struct-material-takeoff` —— 结构材料统计默认内置
 * 插件的服务端入口（ADR-0086）。
 *
 * 插件在 `apply(ctx)` 时把只读 HTTP 路由与三类 AI 工具登记进 `ctx.bio`；不写文档、
 * 不提供求解能力、不依赖多高层 Addon。卸载 / 切换 profile 时通过 `ctx.effect`
 * 反序注销，路由与工具随之消失。
 */
import type { Context, Disposable, HttpRouteRegistry, ToolRegistry } from '@building-in-one/bio-sdk'

import { createMaterialTakeoffHttpRoute } from './http.ts'
import { materialTakeoffTools } from './tools.ts'
import type {
  MaterialTakeoffProjectWriteInput,
  MaterialTakeoffProjectWriter,
} from './tools.ts'
import type { MaterialTakeoffAnalysisPort } from './takeoff.ts'

export * from './takeoff.ts'
export * from './csv.ts'
export * from './http.ts'
export * from './tools.ts'

/** 插件 id（与 profile 清单 / 客户端模块 / 验收一致）。 */
export const MATERIAL_TAKEOFF_PLUGIN_ID = 'bio-plugin-struct-material-takeoff'

interface BioFacade {
  readonly tools?: ToolRegistry
  readonly http?: HttpRouteRegistry
}

/**
 * 解析当前装配的结构编排服务。
 *
 * 用 `ctx.get` 而不是 `inject`：工具 / 路由是否登记不成为插件装载的硬门槛，
 * 与多高层插件同一取舍；默认 struct profile 里工作台始终先装载，正常情况随时可用。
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
  id: MATERIAL_TAKEOFF_PLUGIN_ID,
  apply(ctx: Context): void {
    const bio = ctx.get('bio') as BioFacade | undefined
    const analysis = (): MaterialTakeoffAnalysisPort | undefined => resolveAnalysis(ctx)
    const now = (): string => new Date().toISOString()
    const disposables: Disposable[] = []

    const writeProjectText: MaterialTakeoffProjectWriter = async (
      input: MaterialTakeoffProjectWriteInput,
    ) => {
      const tool = bio?.tools?.get('file.write')
      if (tool === undefined) {
        throw new Error(
          '当前宿主没有登记 file.write 项目文件工具，无法把材料统计 CSV 写到当前项目目录；' +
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
        const tools = materialTakeoffTools({ analysis, writeProjectText, now })
        for (const tool of tools) disposables.push(bio.tools.register(tool))
      }
      if (bio?.http !== undefined) {
        disposables.push(bio.http.register(createMaterialTakeoffHttpRoute(analysis, { now })))
      }
    } catch (error) {
      // 半登记比"没登记"更难查：先撤回本次已登记的路由 / 工具，再把原始错误抛回。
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
          console.error('[bio-plugin-struct-material-takeoff] 注销贡献失败', error)
        }
      }
    })
  },
}

export default plugin
