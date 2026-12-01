import { readFile, writeFile } from 'node:fs/promises'

import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import { defineConfig } from '@building-in-one/bio-core'
import type {
  DraftBreakResult,
  DraftDocument,
  DraftGeomBackend,
  DraftGeometryEntity,
  DraftIntersectionResult,
  DraftPoint,
  DraftSaveInput,
  DraftService,
  DraftSplitResult,
} from '@building-in-one/bio-draft'
import { createDraftNodeBackend, createDraftService, createGeomNodeBackend } from '@building-in-one/bio-draft'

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

/** `ctx.cad` 的服务面。 */
export interface CadService {
  /** 后端标识（写进溯源）。 */
  readonly backend: string
  readonly version: string
  /** 打开一张图纸。 */
  open(bytes: Uint8Array, format?: 'auto' | 'dxf' | 'dwg'): Promise<DraftDocument>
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

declare module 'cordis' {
  interface Context {
    cad: CadService
  }
}

interface CadPluginConfig {
  readonly draftModule?: string
  readonly geomModule?: string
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

  save(input: DraftSaveInput): Promise<Uint8Array> {
    return this.service.save(input)
  }
}
