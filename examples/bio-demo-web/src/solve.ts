import type { AnalysisModel, ProjectDocument, Provenance } from '@zhuoju36/bio-struct-analysis'
// 编排服务面的类型住在 workbench（`ctx.structAnalysis` 就是它）；`import type` 运行时被擦除，
// 所以这里只表达"我要的是编排服务"，不引入对工作台实现的运行时依赖。
import type { StructAnalysisService } from '@zhuoju36/bio-plugin-struct-workbench'
import { StructModelStore } from '@zhuoju36/bio-struct-model'

import { loadProjectDocument } from './document.ts'
import { buildWorkspace } from './model.ts'

/**
 * 演示的求解请求/响应：**服务端逻辑**，与 HTTP 分开，便于直接测试。
 *
 * 求解入口是工作台（`ctx.structAnalysis`），不是某个插件的方法：
 *
 * ```
 * open(document)         ← 文档（不是 IR）
 * run()                  ← 检查 → 派生 → 选求解器 → 求解 → 缓存
 * run.result             ← SolveResult
 * ```
 *
 * 这里**不缓存任何结果**：过期判定归工作台（按 `inputHash` 重新派生比对）。
 * 服务端每次请求都重新 `open`，所以"这份结果对应哪份输入"永远由工作台回答，
 * 而不是由本文件记一个"上次算过"的布尔值（ADR-0017 §一）。
 */

/** 一次求解请求。 */
export interface SolveRequest {
  /** 工作区 id；省略时用演示默认（`portal-frame`）。 */
  readonly workspace?: string
  /** 截面覆写：构件 id → 毫米记号（界面习惯，装配时换算）。 */
  readonly sections?: Readonly<Record<string, string>>
  /**
   * 直接提交的原始文档（JSON 值），用于打开**外部/旧版**文档。
   *
   * 给了它就忽略 `workspace`/`sections`：文档自己描述几何与荷载，
   * 再叠工作区的截面覆写只会产生一份"谁也没配置过"的混合输入。
   * 版本门在 {@link loadProjectDocument} 里，不在 HTTP 层重复实现。
   */
  readonly document?: unknown
}

/** 一个工况/组合的结果，已转成 JSON 友好的普通数组（`Float64Array` 不能直接序列化）。 */
export interface SolvedCase {
  readonly name: string
  readonly displacements: readonly number[]
  readonly reactions: readonly number[]
}

/** 响应里关于"算的是哪份文档"的信息。 */
export interface SolvedDocument {
  readonly formatVersion: number
  readonly guid: string
  readonly name: string
  /**
   * 来源版本：出现即"这份文档已由 v1 自动升级为 v2"。
   *
   * 界面要据此提示"这份文档已升级"——静默升级等于让用户以为打开的仍是原文件。
   */
  readonly migratedFrom?: 1
}

/** 一次求解的完整响应。 */
export interface SolveResponse {
  readonly workspaceId: string
  /** 实际打开的文档描述；界面据此显示文档名与版本。 */
  readonly document: SolvedDocument
  readonly dofs: number
  readonly nodes: AnalysisModel['nodes']
  /** 派生规则指纹（规则变了但 IR 未变时，仍能看出结果来自哪套规则）。 */
  readonly derivationFingerprint: string
  /** 编排层的耗时（检查/派生/校验/求解，毫秒）。 */
  readonly elapsedMs: number
  readonly solverId: string
  /** 与 `provenance.inputHash` 同源，但这里是**完整**派生 IR 的哈希。 */
  readonly inputHash: string
  readonly cases: readonly SolvedCase[]
  readonly provenance: Provenance
}

/** 求解前的输入：文档 + 供界面显示的 IR。 */
interface ResolvedInput {
  readonly workspaceId: string
  readonly document: ProjectDocument
  readonly analysis: AnalysisModel
  readonly migratedFrom?: 1
}

/** 把 `SolveResult.cases` 的索引结构转成有序数组；缺位移/反力时给空数组而不是 `undefined`。 */
function casesOf(result: {
  readonly cases: Readonly<
    Record<string, { readonly displacements?: Float64Array; readonly reactions?: Float64Array }>
  >
}): readonly SolvedCase[] {
  return Object.entries(result.cases).map(([name, value]) => ({
    name,
    displacements: value.displacements ? Array.from(value.displacements) : [],
    reactions: value.reactions ? Array.from(value.reactions) : [],
  }))
}

/**
 * 把请求解析成一份可打开的 v2 文档。
 *
 * 两条入口共用同一道版本门：工作区模板与直接提交的原始文档都过
 * {@link loadProjectDocument}，因此"v1 自动升级 / v2 直接打开 / 其它版本报错"
 * 只有一个实现。
 */
function resolveInput(request: SolveRequest): ResolvedInput {
  if (request.document !== undefined) {
    const loaded = loadProjectDocument(request.document)
    // 严格打开 + 派生一次：这份 IR 只用于响应里的结点表与自由度，
    // 真正的求解输入由工作台自己从同一份文档派生。
    const derived = StructModelStore.from(loaded.document).derive()
    return {
      workspaceId: request.workspace ?? loaded.document.name,
      document: loaded.document,
      analysis: derived.model,
      ...(loaded.migratedFrom === undefined ? {} : { migratedFrom: loaded.migratedFrom }),
    }
  }

  const workspace = buildWorkspace(request.workspace ?? 'portal-frame', request.sections ?? {})
  return {
    workspaceId: workspace.info.id,
    document: workspace.document,
    analysis: workspace.analysis,
    ...(workspace.migratedFrom === undefined ? {} : { migratedFrom: workspace.migratedFrom }),
  }
}

/**
 * 装配/加载文档 → 打开 → 求解。
 *
 * 不吞任何失败：未知工作区、文档不自洽、版本不受支持、选不出求解器、
 * 求解器报错都会抛出可操作错误，由 HTTP 层转成响应里的 `error`。
 */
export async function solveRequest(
  service: StructAnalysisService,
  request: SolveRequest = {},
): Promise<SolveResponse> {
  const input = resolveInput(request)

  // 打开的是**文档**：工作台自己派生 IR、算 inputHash、选求解器。
  // 调用方手里的 `input.analysis` 只用于界面显示（结点表 / 自由度），不参与求解。
  service.open(input.document)
  const run = await service.run()

  return {
    workspaceId: input.workspaceId,
    document: {
      formatVersion: input.document.formatVersion,
      guid: input.document.guid,
      name: input.document.name,
      ...(input.migratedFrom === undefined ? {} : { migratedFrom: input.migratedFrom }),
    },
    dofs: input.analysis.dofs,
    nodes: input.analysis.nodes,
    derivationFingerprint: run.derivedFingerprint,
    elapsedMs: run.elapsedMs,
    solverId: run.solverId,
    inputHash: run.inputHash,
    cases: casesOf(run.result),
    provenance: run.result.provenance,
  }
}
