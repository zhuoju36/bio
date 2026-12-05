import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import { defineConfig } from '@building-in-one/bio-core'
import type {
  DraftBlock,
  DraftBreakResult,
  DraftDocument,
  DraftGeomBackend,
  DraftGeometryEntity,
  DraftGroup,
  DraftIntersectionResult,
  DraftNativeSidecarBackend,
  DraftNativeSidecarRunOptions,
  DraftPoint,
  DraftSaveInput,
  DraftService,
  DraftSidecarDone,
  DraftSidecarGroup,
  DraftSidecarStats,
  DraftSplitResult,
} from '@building-in-one/bio-draft'
import {
  createDraftNativeSidecarBackend,
  createDraftNodeBackend,
  createDraftService,
  createGeomNodeBackend,
  resolveDraftSidecarBinaryPath,
} from '@building-in-one/bio-draft'

import { DrawingStore } from './drawings.ts'
import { cadTools } from './tools.ts'
import type { CadFiles, CadGeometry } from './tools.ts'

/**
 * CAD 基础插件。
 *
 * 按 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md)，
 * CAD 是**基础专业**：不依赖任何工程专业，但可被所有工程专业依赖。
 * 在 profile 里它属于**基线 bundle**（ADR-0012），因此每个专业 profile 都含它。
 *
 * 它提供的 `ctx.cad` 只做一件事：**把图纸文件读成扁平图元**。
 * 编辑引擎与 UI 面板不在这里——那是应用层与专业的内容。
 *
 * > 热改配置会**重建插件实例**（loader 的 `entry.update` → `refresh`），
 * > 因此配置在构造函数里读一次即可，不需要在实例上做响应式更新。
 */
export const CAD_CONFIG = defineConfig({
  label: '图纸',
  description: '2D 图纸读写。所有专业共享的基础能力。',
  fields: {
    draftModule: {
      kind: 'string',
      label: '读取内核（wasm 路径）',
      default: '',
      description: 'draft-rs 的 draft_io.js 路径；留空则读环境变量 DRAFT_MODULE',
    },
    geomModule: {
      kind: 'string',
      label: '几何内核（wasm 路径）',
      default: '',
      description: 'draft-geom 的 draft_geom.js 路径；留空则读环境变量 DRAFT_GEOM_MODULE',
    },
    sidecarBin: {
      kind: 'string',
      label: 'DWG 原生解析 sidecar（路径）',
      default: '',
      description:
        'draft-sidecar 可执行文件路径；留空则读 DRAFT_SIDECAR_BIN，再探测随包/开发态路径。' +
        '缺失时 DXF 不受影响，DWG 打开会给出可操作错误。',
    },
    inkLayer: {
      kind: 'string',
      label: '绘图层',
      default: '梁',
      volatile: true,
      description: '画线工具把新图元放进这个图层',
    },
    autoFit: {
      kind: 'boolean',
      label: '打开后自动适应窗口',
      default: true,
      volatile: true,
    },
    // 这组默认值与 client/params.js 的 PARAM_DEFAULTS 保持一致
    filletRadius: {
      kind: 'number',
      label: '圆角半径',
      default: 200,
      min: 0,
      step: 10,
      volatile: true,
      description: '「圆角」工具用；0 = 只把两条线收到角点',
    },
    chamferDistance: {
      kind: 'number',
      label: '倒角距离',
      default: 200,
      min: 0,
      step: 10,
      volatile: true,
      description: '「倒角」工具每条边退让的距离',
    },
    arrayRows: {
      kind: 'number',
      label: '阵列行数',
      default: 2,
      min: 1,
      step: 1,
      volatile: true,
    },
    arrayCols: {
      kind: 'number',
      label: '阵列列数',
      default: 2,
      min: 1,
      step: 1,
      volatile: true,
    },
    arrayStepX: {
      kind: 'number',
      label: '阵列列距',
      default: 3000,
      min: 0,
      step: 100,
      volatile: true,
    },
    arrayStepY: {
      kind: 'number',
      label: '阵列行距',
      default: 3000,
      min: 0,
      step: 100,
      volatile: true,
    },
    polarCount: {
      kind: 'number',
      label: '环形阵列个数',
      default: 6,
      min: 2,
      max: 100,
      step: 1,
      volatile: true,
      description: '「环形阵列」的总个数（含原对象）',
    },
    polarAngle: {
      kind: 'number',
      label: '环形阵列张角',
      default: 360,
      min: -360,
      max: 360,
      step: 15,
      volatile: true,
      description: '总张角（度）；负值表示顺时针',
    },
    scaleFactor: {
      kind: 'number',
      label: '缩放比例',
      default: 2,
      min: 0.01,
      step: 0.1,
      volatile: true,
    },
    divideSegments: {
      kind: 'number',
      label: '定数等分段数',
      default: 3,
      min: 2,
      step: 1,
      volatile: true,
    },
    measureDistance: {
      kind: 'number',
      label: '定距等分距离',
      default: 1000,
      min: 1,
      step: 50,
      volatile: true,
    },
  },
})

/**
 * DWG 原生 sidecar 的**随包 / 开发态**候选路径。
 *
 * 优先级由 {@link resolveDraftSidecarBinaryPath} 决定：设置里的显式路径 →
 * `DRAFT_SIDECAR_BIN` → 这里。候选同时覆盖：
 *
 *  - 桌面端安装包把 `draft-sidecar` 放在主程序同目录 / `sidecar/`；
 *  - 仓库开发态 `bio` 与 `draft-rs` 是兄弟目录（debug 产物也列上）。
 *
 * 路径不存在只表示"DWG 不可用"，不影响 DXF；插件构造不会因此失败。
 */
function draftSidecarCandidates(): string[] {
  const HERE = dirname(fileURLToPath(import.meta.url))
  const executableDir = dirname(process.execPath)
  return [
    resolve(executableDir, 'draft-sidecar'),
    resolve(executableDir, 'sidecar', 'draft-sidecar'),
    resolve(HERE, '../../../../draft-rs/target/release/draft-sidecar'),
    resolve(HERE, '../../../../draft-rs/target/debug/draft-sidecar'),
    resolve(process.cwd(), '../draft-rs/target/release/draft-sidecar'),
    resolve(process.cwd(), '../draft-rs/target/debug/draft-sidecar'),
    resolve(process.cwd(), 'draft-sidecar'),
  ]
}

/**
 * DWG 编组导入情况（2D-B）。
 *
 * sidecar 输出的是成员**句柄**；本插件在组装文档时已映射成实体下标。这里
 * 保留一份"导入过程发生了什么"的报告，供服务端/客户端给可读提示：
 *
 * - `danglingHandles`：成员句柄不在本次顶层输出里（截断 / top-level 模式下
 *   块内实体 / 文件损坏）。它们被丢掉，但组本身保留；
 * - `empty`：映射后一个成员都不剩的组数；
 * - `duplicateNames`：同名组（DXF 组名不区分大小写）。
 *
 * 没有编组时字段缺省（`undefined`），不制造"0 个组"的噪音。
 */
export interface CadDwgGroupImport {
  /** sidecar 输出的 group 行数（能解析成 GROUP 对象的字典项）。 */
  readonly total: number
  /** 进入 `DraftDocument.groups` 的组数。 */
  readonly imported: number
  /** 映射后没有任何成员的组数。 */
  readonly empty: number
  /** 被丢掉的成员句柄数（成员不在本次顶层输出里）。 */
  readonly danglingHandles: number
  /** GROUP 对象标了 unnamed 的组数。 */
  readonly unnamed: number
  /** 重名组（大小写不敏感；只列后来者，便于提示）。 */
  readonly duplicateNames: readonly string[]
}

/** `ctx.cad.openDwgFile` 的返回：文档 + 截断统计（+ sidecar 峰值内存 + 编组导入报告）。 */
export interface CadDwgOpenResult {
  readonly document: DraftDocument
  /** sidecar 的 `done` 行：截断 / 文件总实体数 / 块名清单 / 块内跳过数。 */
  readonly done: DraftSidecarDone
  /** `--stats` 的 stderr 统计（含 sidecar 峰值 RSS）；没有时缺省。 */
  readonly stats?: DraftSidecarStats
  /** 编组导入报告；文件没有编组时缺省。 */
  readonly groups?: CadDwgGroupImport
}

/** `ctx.cad.loadDwgBlocks` 的返回：只要块定义，不组装整张图。 */
export interface CadDwgBlocksResult {
  readonly blocks: readonly DraftBlock[]
  /** 请求了但文件里没有（或名字拼错）的块名；不静默丢。 */
  readonly missing: readonly string[]
  /** sidecar 的 `done` 行（耗时 / 块名清单）。 */
  readonly done: DraftSidecarDone
}

/** `ctx.cad.streamDwgFile` 的返回：只统计、不组装文档。 */
export interface CadDwgIndexResult {
  readonly done: DraftSidecarDone
  readonly stats?: DraftSidecarStats
}

/** `ctx.cad` 的服务面。 */
export interface CadService {
  /** 后端标识（写进溯源）。 */
  readonly backend: string
  readonly version: string
  /** 打开一张图纸。 */
  open(bytes: Uint8Array, format?: 'auto' | 'dxf' | 'dwg'): Promise<DraftDocument>
  /**
   * 按**路径**打开 DWG（原生 sidecar）：不把文件读进 JS，适用于 218MB 级图纸。
   *
   * 这是桌面端的主路径；调用方应先看 {@link dwgSidecarAvailable}，缺失时
   * 给出可操作提示（不要回退到 `open(bytes)`）。
   */
  openDwgFile(path: string, options?: DraftNativeSidecarRunOptions): Promise<CadDwgOpenResult>
  /**
   * 按需加载 DWG 的指定块定义（2D-B）。
   *
   * 透传 sidecar `--block-names`，用 `stream` 只收集 `block` 行、不组装整张图；
   * 因此 top-level 首屏之后拉 1–3 个块不会重新付出整图组装成本。
   */
  loadDwgBlocks(
    path: string,
    names: readonly string[],
    options?: DraftNativeSidecarRunOptions,
  ): Promise<CadDwgBlocksResult>
  /**
   * 按路径**只流式解析、不组装文档**（后台全量索引/预热的入口）。
   *
   * 不占 Node 内存；只返回 `done` 统计。首屏打开后需要全量实体时再调用，
   * 不要阻塞首屏。
   */
  streamDwgFile(path: string, options?: DraftNativeSidecarRunOptions): Promise<CadDwgIndexResult>
  /** 当前 profile 是否探测到 DWG 原生 sidecar。 */
  readonly dwgSidecarAvailable: boolean
  /** 探测到的 sidecar 路径（写日志/排查用）；不可用时 `null`。 */
  readonly dwgSidecarPath: string | null
  /** 存回图纸（v0 只保证 DXF）。 */
  save(input: DraftSaveInput): Promise<Uint8Array>
  /**
   * 批量求交：`n` 个图元两两求交。
   *
   * 与客户端的单点求交**分工不同**：整张图的批量运算有包围盒剪枝，
   * 也不该为每对图元跨一次边界（见 draft-geom）。
   */
  intersections(entities: readonly DraftGeometryEntity[]): DraftIntersectionResult
  /**
   * 按点批量切分：把图元在给定点处切开，**不删材料**。
   *
   * 两点之间删材料是交互式 BREAK 的事，不该由批量运算替用户决定。
   */
  splitAtPoints(
    entities: readonly DraftGeometryEntity[],
    points: readonly DraftPoint[],
    tolerance?: number,
  ): DraftSplitResult
  /**
   * 批量修剪：剪掉每个目标图元两端伸出边界的部分。
   *
   * 「目标」与「边界」由调用方分开给——默认选中是目标、其余可见图元是边界，
   * 编辑器不替用户决定。
   */
  trimOuter(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  /**
   * 批量延伸：把每个目标图元的两端延伸到最近的边界。
   */
  extendEnds(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  /**
   * 求交 + 在交点处切分（一次调用）。
   *
   * 客户端原先要发两次请求、把同一批图元编码两遍；合并后交点不再经过 JSON。
   */
  breakAtIntersections(entities: readonly DraftGeometryEntity[]): DraftBreakResult
  /** 求交 + 切分，列式二进制进出（宿主只转发，不解析）。 */
  breakAtIntersectionsBytes(parcel: Uint8Array): Uint8Array
  /** 建立场景会话（parcel 图元），返回句柄。 */
  createScene(parcel: Uint8Array): number
  /** 释放场景。 */
  dropScene(handle: number): boolean
  /** 场景上求交 + 切分（DGR1）。 */
  sceneBreakAtIntersections(handle: number): Uint8Array
  /** 场景上批量修剪（DGS1）。 */
  sceneTrimOuter(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array
  /** 场景上批量延伸（DGS1）。 */
  sceneExtendEnds(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array
  /** 配置里的绘图层。 */
  readonly inkLayer: string
  /** 打开后是否自动适应窗口。 */
  readonly autoFit: boolean
}

/**
 * 汇总编组导入报告（纯函数，便于在测试里直接断言）。
 *
 * `documentGroups` 是映射后的契约组；`lines` 是 sidecar 原始 group 行；
 * `entityHandles` 是本次顶层输出的实体句柄。三者对不上时如实计数，
 * 不把"丢掉的句柄"算成导入成功。
 */
export function summarizeGroupImport(
  documentGroups: readonly DraftGroup[],
  lines: readonly DraftSidecarGroup[],
  entityHandles: ReadonlySet<number>,
): CadDwgGroupImport | undefined {
  if (lines.length === 0 && documentGroups.length === 0) return undefined
  let danglingHandles = 0
  let unnamed = 0
  const seen = new Set<string>()
  const duplicateNames: string[] = []
  for (const line of lines) {
    if (line.unnamed === true) unnamed += 1
    for (const handle of line.handles) {
      if (!entityHandles.has(handle)) danglingHandles += 1
    }
    const key = line.name.toLowerCase()
    if (seen.has(key)) duplicateNames.push(line.name)
    else seen.add(key)
  }
  return {
    total: lines.length,
    imported: documentGroups.length,
    empty: documentGroups.filter((group) => group.entities.length === 0).length,
    danglingHandles,
    unnamed,
    duplicateNames,
  }
}

declare module 'cordis' {
  interface Context {
    cad: CadService
  }
}

interface CadPluginConfig {
  readonly draftModule?: string
  readonly geomModule?: string
  readonly sidecarBin?: string
  readonly inkLayer?: string
  readonly autoFit?: boolean
}

/** 插件默认导出：`static Config` 让设置页自动出现，不需要写界面代码。 */
export default class CadPlugin extends Service implements CadService {
  static inject = ['bio']
  static Config = CAD_CONFIG

  /**
   * ⚠️ 必须是 `private` 而**不是** `#service`。
   *
   * cordis 的 `ctx.cad` 是按访问生成的可追踪**代理**；方法在代理上调用时
   * `this` 是代理而不是实例，JS 原生私有字段（`#x`）在代理下直接抛
   * "Cannot read private member from an object whose class did not declare it"。
   * TypeScript 的 `private` 只在编译期检查，运行时是普通属性，不受影响。
   */
  private readonly service: DraftService
  /** DWG 原生 sidecar；未探测到时为 `null`（DXF 仍可用）。 */
  private readonly sidecar: DraftNativeSidecarBackend | null
  private readonly sidecarPath: string | null
  /** 几何内核按需加载：没配路径时图纸读写仍然可用。 */
  private geom: DraftGeomBackend | undefined
  private readonly geomModule: string | undefined
  readonly inkLayer: string
  readonly autoFit: boolean
  /** 工具调用方打开的无头图纸（与浏览器里用户正在编辑的图不同步，见 ADR-0016）。 */
  private readonly drawings = new DrawingStore()

  constructor(ctx: Context, config: CadPluginConfig = {}) {
    super(ctx, 'cad')

    // wasm 产物路径由配置或环境给出：平台不硬编码对 Rust 仓库的依赖（同 femrs 的做法）
    // 用 || 而不是 ??：schema 的默认值是空串，
    // 空串必须视为「未设置」才能回退到环境变量
    const modulePath = config.draftModule || process.env['DRAFT_MODULE']
    if (!modulePath) {
      throw new Error(
        '缺少 draft-rs 的 wasm 路径：请在设置里填「读取内核」，' +
          '或设置 DRAFT_MODULE 环境变量指向 draft_io.js',
      )
    }
    this.service = createDraftService(createDraftNodeBackend({ modulePath }))
    // DWG sidecar 是**可选**的：没有它，DXF 读写、编辑、导出照常工作；
    // 只有打开 DWG 时给可操作错误（不回退成 wasm 读字节）。
    const sidecarResolution = resolveDraftSidecarBinaryPath({
      configured: config.sidecarBin,
      env: process.env,
      candidates: draftSidecarCandidates(),
      exists: existsSync,
    })
    this.sidecarPath = sidecarResolution.path
    this.sidecar =
      sidecarResolution.path === null
        ? null
        : createDraftNativeSidecarBackend({ binPath: sidecarResolution.path })
    // 几何内核是**可选的**：没有它，图纸读写、编辑、导出全都照常工作
    this.geomModule = config.geomModule
    this.inkLayer = config.inkLayer ?? '梁'
    this.autoFit = config.autoFit ?? true

    this.registerTools(ctx)
  }

  /**
   * 把能力登记到 `ctx.bio.tools`。
   *
   * 中间用箭头函数转一层而不是直接传 `this`：cordis 的 `ctx.cad` 是代理，
   * 方法里的 `this` 是代理而非实例；箭头函数捕的是构造期的真实实例。
   *
   * 热改配置会重建插件实例，因此用 `ctx.effect` 保证旧实例的工具被注销——
   * 否则新实例登记同名工具会直接撞上"工具重名"。
   */
  private registerTools(ctx: Context): void {
    const geometry: CadGeometry = {
      intersections: (entities) => this.intersections(entities),
      breakAtIntersections: (entities) => this.breakAtIntersections(entities),
      trimOuter: (targets, boundaries) => this.trimOuter(targets, boundaries),
      extendEnds: (targets, boundaries) => this.extendEnds(targets, boundaries),
    }
    // 文件进出只做"按给的路径读写"：是否允许这个路径属于策略层（ADR-0016 §二）。
    const files: CadFiles = {
      open: (bytes, format) => this.service.open(bytes, format),
      save: (input) => this.service.save(input),
      read: (path) => readFile(path),
      write: (path, bytes) => writeFile(path, bytes),
    }
    const handles = cadTools({ store: this.drawings, geometry, files }).map((tool) =>
      ctx.bio.tools.register(tool),
    )
    ctx.effect(() => () => {
      for (const handle of handles) handle()
    })
  }

  /** 取几何内核；未配置时给出可操作的错误，而不是笼统的失败。 */
  private geometry(): DraftGeomBackend {
    if (this.geom !== undefined) return this.geom
    const modulePath = this.geomModule || process.env['DRAFT_GEOM_MODULE']
    if (!modulePath) {
      throw new Error(
        '缺少 draft-geom 的 wasm 路径：请在设置里填「几何内核」，' +
          '或设置 DRAFT_GEOM_MODULE 环境变量指向 draft_geom.js',
      )
    }
    this.geom = createGeomNodeBackend({ modulePath })
    return this.geom
  }

  intersections(entities: readonly DraftGeometryEntity[]): DraftIntersectionResult {
    return this.geometry().intersections(entities)
  }

  splitAtPoints(
    entities: readonly DraftGeometryEntity[],
    points: readonly DraftPoint[],
    tolerance?: number,
  ): DraftSplitResult {
    return this.geometry().splitAtPoints(entities, points, tolerance)
  }

  trimOuter(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult {
    return this.geometry().trimOuter(targets, boundaries)
  }

  extendEnds(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult {
    return this.geometry().extendEnds(targets, boundaries)
  }

  breakAtIntersections(entities: readonly DraftGeometryEntity[]): DraftBreakResult {
    return this.geometry().breakAtIntersections(entities)
  }

  breakAtIntersectionsBytes(parcel: Uint8Array): Uint8Array {
    return this.geometry().breakAtIntersectionsBytes(parcel)
  }

  createScene(parcel: Uint8Array): number {
    return this.geometry().createScene(parcel)
  }

  dropScene(handle: number): boolean {
    return this.geometry().dropScene(handle)
  }

  sceneBreakAtIntersections(handle: number): Uint8Array {
    return this.geometry().sceneBreakAtIntersections(handle)
  }

  sceneTrimOuter(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array {
    return this.geometry().sceneTrimOuter(handle, targetIds, boundaryIds)
  }

  sceneExtendEnds(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array {
    return this.geometry().sceneExtendEnds(handle, targetIds, boundaryIds)
  }

  get backend(): string {
    return this.service.backend
  }

  get version(): string {
    return this.service.version
  }

  open(bytes: Uint8Array, format: 'auto' | 'dxf' | 'dwg' = 'auto'): Promise<DraftDocument> {
    return this.service.open(bytes, format)
  }

  get dwgSidecarAvailable(): boolean {
    return this.sidecar !== null
  }

  get dwgSidecarPath(): string | null {
    return this.sidecarPath
  }

  /** 取 sidecar；不可用时给出"装什么/怎么指"的可操作错误。 */
  private requireSidecar(): DraftNativeSidecarBackend {
    if (this.sidecar !== null) return this.sidecar
    throw new Error(
      '打开 DWG 需要原生 draft-sidecar：未找到可执行文件（DRAFT_SIDECAR_BIN 与随包路径都没有）。' +
        '桌面端安装包应随包携带；开发环境可运行 bash draft-rs/scripts/build-sidecar.sh，' +
        '或设置 DRAFT_SIDECAR_BIN=/path/to/draft-sidecar。不会回退到 wasm。',
    )
  }

  async openDwgFile(
    path: string,
    options: DraftNativeSidecarRunOptions = {},
  ): Promise<CadDwgOpenResult> {
    const sidecar = this.requireSidecar()
    let done: DraftSidecarDone | undefined
    let stats: DraftSidecarStats | undefined
    // 编组导入报告：sidecar 给句柄，后端已映射成下标；这里同时记下顶层实体
    // 句柄集合与 group 原始行，才能如实报告"哪些成员是悬空的"。
    const entityHandles = new Set<number>()
    const groupLines: DraftSidecarGroup[] = []
    const document = await sidecar.openStream(
      path,
      {
        entity: (entity) => {
          if (typeof entity.handle === 'number') entityHandles.add(entity.handle)
        },
        group: (group) => {
          groupLines.push(group)
        },
        done: (value) => {
          done = value
        },
        stats: (value) => {
          stats = value
        },
      },
      // 文件里可能是 DXF 内容改了扩展名：让 sidecar 按文件头判断，
      // 但统计必须开（没有 done/峰值内存就无法如实报告截断）。
      { ...options, stats: true },
    )
    if (done === undefined) {
      throw new Error('draft-sidecar 没有返回 done 统计：无法确认是否截断')
    }
    const groups = summarizeGroupImport(document.groups, groupLines, entityHandles)
    return {
      document,
      done,
      ...(stats === undefined ? {} : { stats }),
      ...(groups === undefined ? {} : { groups }),
    }
  }

  async loadDwgBlocks(
    path: string,
    names: readonly string[],
    options: DraftNativeSidecarRunOptions = {},
  ): Promise<CadDwgBlocksResult> {
    const sidecar = this.requireSidecar()
    const loaded = await sidecar.loadBlocks(path, names, options)
    return { blocks: loaded.blocks, missing: loaded.missing, done: loaded.done }
  }

  async streamDwgFile(
    path: string,
    options: DraftNativeSidecarRunOptions = {},
  ): Promise<CadDwgIndexResult> {
    const sidecar = this.requireSidecar()
    let stats: DraftSidecarStats | undefined
    const done = await sidecar.stream(
      path,
      {
        stats: (value) => {
          stats = value
        },
      },
      { ...options, stats: true },
    )
    return { done, ...(stats === undefined ? {} : { stats }) }
  }

  save(input: DraftSaveInput): Promise<Uint8Array> {
    return this.service.save(input)
  }
}
