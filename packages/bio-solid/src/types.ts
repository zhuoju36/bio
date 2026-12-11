/**
 * 三维实体内核契约（L2 基础专业）。
 *
 * 定位见 [ADR-0054](../../../docs/adr/0054-occt-wasm-first-3d-cad-kernel.md)：
 * 浏览器只收网格、边线与拾取 ID；精确 B-Rep 在内核（先 wasm worker，
 * 后续可换原生 OCCT）里，BiO 上层只依赖本契约。
 *
 * 三条硬约束：
 *
 *  1. **不暴露第三方类型**。这里的 `MeshData` / `MassProperties` 是 BiO 自己的
 *     表示，不是 OCCT 的 `TopoDS_Shape` / `GProp_GProps`。换内核不改契约。
 *  2. **单位一律 SI（米、平方米、立方米、千克）**。工程单位换算在 UI 层。
 *  3. **边界是字节/JSON**。`Uint8Array` 只出现在 import/export 的字节边界；
 *     HTTP 层负责 base64（见 `base64.ts`）。契约不依赖 DOM，也不依赖 Node。
 */

/**
 * 三维点 / 向量：`[x, y, z]`（米）。
 *
 * 用定长元组而不是 `{x,y,z}`：网格与射线都是列式数据，
 * 元组能直接展开成三个数，跨 JSON / TypedArray 边界时不会出现字段名漂移。
 */
export type Vec3 = readonly [number, number, number]

/**
 * 内核会话里的实体 id（**不是**文档层实体 id）。
 *
 * 由内核分配、在 dispose 之前唯一。文档层要持久化的是 STEP/IGES/BREP
 * 字节或特征参数，不是这个 id——把会话 id 写进文档会让重开文档后引用悬空。
 */
export type BodyId = string

/** 内核错误码。HTTP 层按它决定 400/404/422/503（见 `errors.ts`）。 */
export const SOLID_ERROR_CODES = [
  /** 内核不可用：缺少 wasm / 加载失败 / 被显式禁用。HTTP 503。 */
  'solid-kernel-unavailable',
  /** worker 崩溃（wasm trap / OOM 退出），请求可重试。HTTP 503。 */
  'solid-kernel-crashed',
  /** 单操作超时（主线程终止 worker 隔离）。HTTP 503。 */
  'solid-timeout',
  /** wasm 线性内存超过预算，拒绝继续建体。HTTP 503。 */
  'solid-memory-limit',
  /** 请求参数不合法（缺字段 / 非有限数 / 未知枚举）。HTTP 400。 */
  'solid-invalid-parameter',
  /** body 不存在或已 dispose。HTTP 404。 */
  'solid-body-not-found',
  /** 内核操作失败（布尔失败、形状为空、OCCT 异常）。HTTP 422。 */
  'solid-operation-failed',
  /** 导入失败（文件损坏 / 格式不匹配）。HTTP 422。 */
  'solid-import-failed',
  /** 导出失败。HTTP 422。 */
  'solid-export-failed',
  /** 该格式在本期不支持（例如 STL 导入）。HTTP 400。 */
  'solid-unsupported-format',
  /** 导入原始字节超过上限。HTTP 413（HTTP 层）/ 400（worker 层）。 */
  'solid-too-large',
  /** 网格结构不自洽（内核 bug 或调用方改了网格）。HTTP 422。 */
  'solid-invalid-mesh',
  /** worker 忙 / 队列请求过多。HTTP 503。 */
  'solid-worker-busy',
  /**
   * 请求了只有原生后端才可能提供的能力，而当前后端不是 native。HTTP 503。
   *
   * 与 `solid-kernel-unavailable` 分开：调用方能据此区分"内核坏了"与
   * "这个功能本来就不在 wasm 计划内，要么换后端、要么改需求"。
   */
  'geometry-native-required',
  /**
   * 指定了 native 运行时，但原生 sidecar 不可用（未配置 / 探测失败 / RPC 未实现）。HTTP 503。
   *
   * 这条错误**必须由工厂返回，不允许静默回退到 wasm**：部署方要的是原生
   * 的内存/并发能力，悄悄换成 wasm 会让"配置生效了吗"无法判断。
   */
  'geometry-native-unavailable',
] as const

/** 内核错误码。 */
export type SolidErrorCode = (typeof SOLID_ERROR_CODES)[number]

/**
 * 结构化内核错误。
 *
 * 它是**值**不是 `Error` 子类：契约要在 worker / HTTP / 浏览器之间原样传输，
 * `Error` 的 stack 跨结构化克隆会丢，子类也无法在 JSON 里辨识。
 */
export interface SolidKernelError {
  readonly code: SolidErrorCode
  readonly message: string
  /** 出错的请求字段（`size`、`bodyId`、`format` …），便于前端定位。 */
  readonly field?: string
}

/** 轴对齐包围盒（米）。 */
export interface SolidBBox {
  readonly min: Vec3
  readonly max: Vec3
}

/**
 * 质量属性。
 *
 * - `volume` / `area` 来自 OCCT 的 `GProp_GProps`（B-Rep 精确积分，
 *   不受网格容差影响）；
 * - `inertia` 是**关于质心**的 3×3 惯性矩阵，行主序 9 个数，单位 kg·m²；
 *   只有需要时才算（`query.mass` 的 `withInertia` 未开时省略）。
 */
export interface MassProperties {
  readonly volume: number
  readonly area: number
  readonly centroid: Vec3
  readonly inertia?: readonly number[]
  readonly bounds: SolidBBox
}

/** 网格细节层次。调用方只给 LOD 时由内核映射成 chord/angle。 */
export const TESSELLATION_LODS = ['coarse', 'medium', 'fine'] as const
export type TessellationLod = (typeof TESSELLATION_LODS)[number]

/**
 * 网格化参数。
 *
 * - `chord`：线性偏差（米）。曲面到弦的最大距离，越小越细；
 * - `angle`：角度偏差（弧度）。相邻三角面法线夹角上限；
 * - `lod`：预设。显式 `chord` / `angle` 优先于 `lod` 中对应的项。
 *
 * 缺省值由内核决定（`medium`：chord=0.005 m、angle≈0.5 rad）。真实零件
 * 应按尺寸取 chord（例如 10 m 构件用 0.01 m，而不是 0.001 m）。
 */
export interface TessellationOptions {
  readonly chord?: number
  readonly angle?: number
  readonly lod?: TessellationLod
}

/** 一条边线折线（世界坐标，米）。 */
export interface MeshEdge {
  /** 扁平坐标 `[x0,y0,z0, x1,y1,z1, …]`，每条边一份。 */
  readonly points: Float32Array
  /**
   * 相邻面的 faceId（0 基，对应 `faceOfTriangle` 与 `tessellate.faceCount`）。
   * 本期 may be omitted：B-Rep 边的邻接映射不在 P8.0 范围。
   */
  readonly faceIds?: Uint32Array
}

/**
 * 三角网格。
 *
 * 列式布局：`positions` / `normals` 每 3 个数一个顶点，`indices` 每 3 个
 * 是一个三角形的顶点下标。`faceOfTriangle` 每个三角形一项，指向
 * `[0, faceCount)` 的 B-Rep 面序号（用于选择高亮与按面着色）。
 *
 * 顶点是**按面展开**的（不跨面共享）：同一位置的顶点在不同面上有不同法线，
 * 这样才能保留 CAD 的硬边；代价是顶点数比焊接网格多。
 */
export interface MeshData {
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
  readonly faceOfTriangle: Uint32Array
  readonly edges: readonly MeshEdge[]
}

/** 射线（世界坐标，米）。`direction` 由内核归一化，调用方不必先归一。 */
export interface SolidRay {
  readonly origin: Vec3
  readonly direction: Vec3
}

/** 射线命中。`faceId` 是 B-Rep 面序号（与 `tessellate` 的 faceCount 同口径）。 */
export interface RayHit {
  readonly faceId: number
  readonly point: Vec3
  /** 沿射线方向的参数距离（米）；`point = origin + direction * distance`。 */
  readonly distance: number
  /** 命中处面法线（未定向，可能朝内）；内核能给时提供。 */
  readonly normal?: Vec3
}

/** 交换格式。`stl` 本期只导出（STL 是无拓扑的三角面片，不是 B-Rep）。 */
export const IO_FORMATS = ['step', 'iges', 'stl', 'brep'] as const
export type IoFormat = (typeof IO_FORMATS)[number]

/** 可导入的格式。STL 导入不在 P8.0 范围（见 ADR-0054 §4 的范围说明）。 */
export const IMPORT_FORMATS = ['step', 'iges', 'brep'] as const
export type ImportFormat = (typeof IMPORT_FORMATS)[number]

/** 基本体种类。 */
export const PRIMITIVE_KINDS = ['box', 'cylinder', 'cone', 'sphere'] as const
export type PrimitiveKind = (typeof PRIMITIVE_KINDS)[number]

/**
 * 建体参数。
 *
 * `size` 的含义随 `kind`：
 *
 * | kind | size |
 * |---|---|
 * | `box` | `[dx, dy, dz]`（三边） |
 * | `cylinder` | `[radius, height]`（第三项忽略） |
 * | `cone` | `[radius1, radius2, height]` |
 * | `sphere` | `[radius]` |
 *
 * 全部为 SI 米，必须有限且 > 0（cone 的 radius2 可为 0，得到尖锥）。
 */
export interface CreateBodySpec {
  readonly kind: PrimitiveKind
  readonly size: readonly number[]
  /** 建体后平移（米）；缺省原点。 */
  readonly position?: Vec3
}

/** 建体结果。 */
export interface CreateBodyResult {
  readonly bodyId: BodyId
  readonly mass: MassProperties
  /** B-Rep 面数（Faces）；选择/高亮用。 */
  readonly faceCount: number
}

/** 布尔运算种类。 */
export const BOOLEAN_OPS = ['union', 'cut', 'common'] as const
export type BooleanOp = (typeof BOOLEAN_OPS)[number]

/** 布尔结果：产生**新** body，输入 body 保留（调用方自己 dispose）。 */
export interface BooleanResult {
  readonly bodyId: BodyId
  readonly mass: MassProperties
  readonly faceCount: number
}

/** 旋转参数：绕 `axis` 过 `center`（缺省原点）旋转 `angle` 弧度。 */
export interface RotateSpec {
  readonly axis: Vec3
  readonly angle: number
  readonly center?: Vec3
}

/**
 * 变换参数。
 *
 * 变换顺序固定为 **缩放 → 旋转 → 平移**（与常见 CAD 的"先缩放、再旋转、
 * 再移动"一致），并就地替换 body 的几何（bodyId 不变）。
 * `scale` 是绕原点的**均匀**缩放（非均匀缩放会让圆变椭圆，B-Rep 需 GTransform，
 * P8.0 不做）。
 */
export interface TransformSpec {
  readonly bodyId: BodyId
  readonly translate?: Vec3
  readonly rotate?: RotateSpec
  readonly scale?: number
}

/** 变换结果。 */
export interface TransformResult {
  readonly bodyId: BodyId
  readonly mass: MassProperties
  readonly faceCount: number
}

/** 网格化结果。 */
export interface TessellationResult {
  readonly mesh: MeshData
  readonly faceCount: number
  /** = `faceOfTriangle.length` = `indices.length / 3`；冗余但便于前端断言。 */
  readonly triangleCount: number
}

/** 查询参数（判别联合）。 */
export type SolidQuery =
  | { readonly kind: 'mass'; readonly withInertia?: boolean }
  | { readonly kind: 'bbox' }
  | { readonly kind: 'valid' }
  | { readonly kind: 'ray'; readonly ray: SolidRay }

/** 查询结果（与 {@link SolidQuery} 一一对应）。 */
export type SolidQueryResult =
  | { readonly kind: 'mass'; readonly mass: MassProperties }
  | { readonly kind: 'bbox'; readonly bounds: SolidBBox }
  | { readonly kind: 'valid'; readonly valid: boolean }
  | { readonly kind: 'ray'; readonly hit: RayHit | null }

/** 导入结果。 */
export interface ImportResult {
  readonly bodyId: BodyId
  readonly mass: MassProperties
  readonly faceCount: number
}

/** 导出结果：字节在契约里，base64 由 HTTP 边界做。 */
export interface ExportResult {
  readonly bytes: Uint8Array
  /** 建议文件名（不含路径），例如 `body-3.step`。 */
  readonly filename: string
}

/* ─────────────────────── 后端能力协商（K1） ─────────────────────── */

/**
 * 内核后端。
 *
 * `wasm` = `opencascade.js` worker（完整契约实现）；
 * `native` = 原生 OCCT sidecar（同一契约，K2/K3 按需绑定）；
 * `geom` = geom-rs 的 `geom-sidecar --model` 常驻会话（P316；实体建体/布尔/
 * 变换/网格/查询可用，曲线/曲面/IO 未绑定，见 `geomKernelCapabilities`）。
 *
 * 三者共用同一份 {@link SolidKernel} 契约与能力闸门；后端只改声明，不改
 * 调用方分支的语义。
 */
export const KERNEL_BACKENDS = ['wasm', 'native', 'geom'] as const
export type KernelBackend = (typeof KERNEL_BACKENDS)[number]

/**
 * 能力项：一个可被独立协商/闸门拦截的功能粒度。
 *
 * 为什么用扁平布尔表而不是嵌套结构：能力要跨 HTTP、写进 UI 开关、
 * 逐项被能力闸门（{@link requireKernelFeature}）查询；嵌套只会让"哪一项
 * 不满足"在错误信息里丢字段。
 */
export const KERNEL_FEATURES = [
  /** 精确曲线（圆/弧/椭圆/样条/NURBS）。 */
  'curve',
  /**
   * 曲线自交检测（P5：同一条曲线在不同参数处经过同一点）。
   *
   * 只有 geom 后端绑定（`geomKernelCapabilities` 为 true）；wasm / native
   * 都没有该能力，报告 false 并由能力闸门回 503。它与 `curve` 是**两个**
   * 能力位：geom 的曲线构造仍未绑定（`curve:false`），但自交检测 op 可用。
   */
  'curveSelfIntersect',
  /** 几何曲面构造（拉伸/旋转/放样/扫掠/patch）。 */
  'surface',
  /**
   * B-rep 实体能力（建体/布尔等基础实体路径；圆角/倒角/抽壳等细分编辑
   * 能力有独立能力位，见 `brepFillet` / `brepBlend` / `brepUntrim`）。
   *
   * 该位为 true 只表示本后端声明的实体/B-rep 路径可用，不替细分编辑项背书。
   */
  'brep',
  /** 曲面控制网（NURBS 控制点读/改）。只有原生后端规划该能力。 */
  'surfaceControlNet',
  /**
   * 修剪历史（可回滚的 trim 记录）。只有原生后端规划该能力。
   *
   * **当前没有任何绑定路径**：wasm 恒 false；native 的
   * `capabilitiesFromHandshake`（`bio-occt-native/src/kernel.ts`）不推导这一位，
   * 所以即便 sidecar 齐全也恒 false。要真正启用需先在内核侧实现并可查询。
   */
  'trimHistory',
  /** 反修剪（untrim，恢复被裁掉的曲面区域）。只有原生后端规划该能力。 */
  'untrim',
  /** 曲面混合 / 混接（BlendSrf，G1/G2 过渡面）。只有原生后端规划该能力。 */
  'surfaceBlend',
  /**
   * 曲面圆角（FilletSrf，两张面之间的定半径过渡）。只有原生后端规划。
   *
   * **当前没有任何绑定路径**：wasm 恒 false；native 的
   * `capabilitiesFromHandshake` 不推导这一位（它绑定的是 `brepFillet`，即
   * B-rep 边圆角），所以即便 sidecar 齐全也恒 false。
   */
  'surfaceFillet',
  /** 曲面匹配（MatchSrf，G0/G1/G2 边界匹配）。只有原生后端规划。 */
  'surfaceMatch',
  /** 曲面网格（NetworkSrf，U×V 曲线网络建面）。只有原生后端规划。 */
  'surfaceNetwork',
  /**
   * B-rep 边圆角（FilletEdge：在多重曲面的边上滚出定半径过渡面）。
   *
   * 与 `surfaceFillet` 的区别：那个是两张曲面之间的 FilletSrf，这里是**实体/
   * 壳的边**。wasm 后端没有这一步（`BRepFilletAPI_MakeFillet` 未接线），
   * native K3 也还没绑定 B-rep 编辑，因此两边都为 false；P266 只登记能力表并
   * 明确禁用命令，不拿曲面圆角近似。
   */
  'brepFillet',
  /** B-rep 边混接（BlendEdge：变半径/G2 过渡的边圆角）。同上，native-only。 */
  'brepBlend',
  /**
   * 面级反修剪（Untrim：把一张面恢复成它所属曲面的**未修剪**边界）。
   *
   * 需要"从 B-Rep 面取底层曲面 + 重建未修剪边界"的 B-rep 编辑能力；wasm 没有
   * 该步骤，native K3 的 `untrim` 是控制网语义（`rebuildFace`），不是 B-Rep
   * 面的反修剪。P266 明确禁用命令并逐条说明阻塞点。
   */
  'brepUntrim',
] as const
export type KernelFeature = (typeof KERNEL_FEATURES)[number]

/**
 * 只能在原生后端提供的能力项。
 *
 * 这是一份**静态分类**，不属于某个后端的运行时状态：wasm 能力表里这些项
 * 恒为 false，因此能力闸门遇到它们时可以明确回 `geometry-native-required`，
 * 而不是"不支持"或静默降级。后端即使未来在 native 侧实现了某项，它仍然
 * 属于 native-only（wasm 不会补上）。
 */
export const NATIVE_ONLY_FEATURES = [
  'surfaceControlNet',
  'trimHistory',
  'untrim',
  'surfaceBlend',
  'surfaceFillet',
  'surfaceMatch',
  'surfaceNetwork',
  // P266 面级 B-rep 编辑三项：wasm 没有对应 OCCT 调用；native 侧**已绑定**
  // （`bio-occt-native/src/kernel.ts` 的 capabilitiesFromHandshake 按握手
  // filletBrepEdges / blendBrepEdges / untrimBrepFace 逐项打开——sidecar 未声明
  // 时为 false）。
  'brepFillet',
  'brepBlend',
  'brepUntrim',
] as const satisfies readonly KernelFeature[]
export type NativeOnlyFeature = (typeof NATIVE_ONLY_FEATURES)[number]

/**
 * 内核能力表（`SolidKernel.capabilities`，也由 `GET /api/solid/status` 返回）。
 *
 * 调用方**先看能力、再决定是否发请求**；能力表之外的失败才是异常。
 * `occtVersion` 与 `SolidKernelStatus.version` 同口径，用于把结果溯源到
 * 具体构建（wasm 启动前是 `unknown`，启动后是 `opencascade.js@x.y.z`）。
 */
export interface KernelCapabilities {
  readonly backend: KernelBackend
  /** OCCT 构建标识，例如 `opencascade.js@1.1.1`；未启动时带 `unknown`。 */
  readonly occtVersion: string
  readonly curve: boolean
  /** 曲线自交检测（可选接口 {@link GeoCurveSelfIntersectKernel}）。 */
  readonly curveSelfIntersect: boolean
  readonly surface: boolean
  readonly brep: boolean
  readonly surfaceControlNet: boolean
  readonly trimHistory: boolean
  readonly untrim: boolean
  readonly surfaceBlend: boolean
  readonly surfaceFillet: boolean
  readonly surfaceMatch: boolean
  readonly surfaceNetwork: boolean
  readonly brepFillet: boolean
  readonly brepBlend: boolean
  readonly brepUntrim: boolean
  /**
   * native-only 能力清单（与 {@link NATIVE_ONLY_FEATURES} 同一份分类）。
   *
   * 放进能力表而不是让调用方自己 import 常量：HTTP 客户端只拿到 JSON，
   * 需要它来标注"该功能需要原生后端"以及预检失败时该不该提示换后端。
   */
  readonly nativeOnly: readonly NativeOnlyFeature[]
}

/**
 * 内核运行状态（`GET /api/solid/status` 的**运行状态**部分）。
 *
 * 后端与能力（`backend` / `capabilities` / `features`）不在这里：它们同步来自
 * {@link SolidKernel.capabilities}，HTTP 层把两者组合成一个响应，避免把
 * "worker 状态"与"契约能力"混成同一次跨线程往返。
 */
export interface SolidKernelStatus {
  /** wasm 构建标识，例如 `opencascade.js@1.1.1`。 */
  readonly version: string
  /** wasm 二进制大小（字节，磁盘上）。 */
  readonly wasmBytes: number
  /** wasm 线性内存当前字节数；`rssBytes` 是进程常驻内存。 */
  readonly memory: { readonly heapBytes: number; readonly rssBytes: number }
  /** 当前存活的 body 数。 */
  readonly bodies: number
  /** 当前存活 body 的 id（可选；UI/验收用它定位新体，旧实现可只报数量）。 */
  readonly bodyIds?: readonly string[]
  /** 启动（含 wasm 编译）耗时，毫秒。 */
  readonly loadMs: number
}

/**
 * 内核（SPI）。
 *
 * 实现可以是 OCCT wasm worker（本期）、原生 OCCT sidecar（后续）或测试替身。
 * 所有方法都可能以 {@link SolidKernelError} 拒绝；调用方按 `code` 分支，
 * 不要按 message 字符串匹配。
 */
export interface SolidKernel {
  readonly version: string
  /**
   * 后端 + 能力表。**同步可读**（不触发 worker 启动 / sidecar 握手），
   * 上层在发第一个请求前就能判断"这条路走不走得通"。
   */
  readonly capabilities: KernelCapabilities
  status(): Promise<SolidKernelStatus>
  create(spec: CreateBodySpec): Promise<CreateBodyResult>
  boolean(op: BooleanOp, a: BodyId, b: BodyId): Promise<BooleanResult>
  transform(spec: TransformSpec): Promise<TransformResult>
  tessellate(bodyId: BodyId, options?: TessellationOptions): Promise<TessellationResult>
  query(bodyId: BodyId, query: SolidQuery): Promise<SolidQueryResult>
  import(format: ImportFormat, bytes: Uint8Array): Promise<ImportResult>
  export(bodyId: BodyId, format: IoFormat): Promise<ExportResult>
  /** 释放 body；不存在时返回 `false`（幂等调用方的判据）。 */
  dispose(bodyId: BodyId): Promise<boolean>
  /** 关闭内核（释放 worker / wasm）。之后所有操作为 `solid-kernel-unavailable`。 */
  close(): Promise<void>
}

/* ─────────────────────── 几何 shape（P169/M1b） ─────────────────────── */

/**
 * 轻量几何 shape 的种类。
 *
 * 与 body 的区别：body 是封闭实体（体积/布尔/IO），shape 是草图层的一根线、
 * 一个点或一张面。M1b 只需要"建出来、网格化、射线拾取、释放"，不参与布尔。
 */
export type GeoShapeKind = 'vertex' | 'edge' | 'polyline' | 'face'

/**
 * 建 shape 的参数（判别联合）。
 *
 * 坐标为 SI 米。`face` 是**共面**多边形，点按顺序给出、不重复首点；
 * `polyline` 的 `closed` 为真时由内核补闭合段，调用方同样不要重复首点。
 */
export type GeoShapeSpec =
  | { kind: 'vertex'; point: Vec3 }
  | { kind: 'edge'; start: Vec3; end: Vec3 }
  | { kind: 'polyline'; points: readonly Vec3[]; closed: boolean }
  | { kind: 'face'; points: readonly Vec3[] }

/**
 * 内核会话里的几何 shape id。
 *
 * 与 {@link BodyId} 分开命名空间（实际实现用 `shape-N`），避免调用方把
 * body 的 id 传给 shape 操作时得到"看起来成功"的错配。
 */
export type GeoShapeId = string

/** shape 的基本信息（建/更新时返回）。 */
export interface GeoShapeInfo {
  shapeId: GeoShapeId
  kind: GeoShapeKind
  bounds: SolidBBox
  /** vertex/edge/wire 0；face 1。 */
  faceCount: number
  /** edge/wire 的 GProp 长度（米）。 */
  length?: number
  /** face 的面积（平方米）。 */
  area?: number
}

/** shape 的网格化结果。 */
export interface GeoShapeTessellation {
  mesh: MeshData
  faceCount: number
}

/** shape 的射线命中（`distance` 口径与 {@link RayHit} 相同）。 */
export interface GeoShapeRayHit {
  faceId: number
  point: Vec3
  distance: number
  normal?: Vec3
}

/**
 * 几何 shape 内核（SPI）。
 *
 * 独立于 {@link SolidKernel}：body 契约不因 M1b 改变，后续原生 sidecar 可以
 * 只实现本接口而不碰实体路径。实现必须保证：
 * - `update` 先建新 shape，失败时不破坏旧 shape；
 * - `dispose` 幂等，不存在时返回 `false`；
 * - 不存在（或已释放）的 shape 一律 `solid-body-not-found`，message 带 shapeId。
 */
export interface GeoShapeKernel {
  createGeoShape(spec: GeoShapeSpec): Promise<GeoShapeInfo>
  updateGeoShape(shapeId: GeoShapeId, spec: GeoShapeSpec): Promise<GeoShapeInfo>
  tessellateGeoShape(
    shapeId: GeoShapeId,
    options?: TessellationOptions,
  ): Promise<GeoShapeTessellation>
  raycastGeoShape(shapeId: GeoShapeId, ray: SolidRay): Promise<GeoShapeRayHit | null>
  disposeGeoShape(shapeId: GeoShapeId): Promise<boolean>
}

/* ─────────────────────── 几何曲面（M3） ─────────────────────── */

/**
 * 曲面体种类。
 *
 * 与 {@link GeoShapeKind} 的区别：shape 是草图层的一根线/一张面；曲面是
 * "由一张或多张 B-Rep 面组成的壳体/实体"（拉伸、旋转、放样、扫掠、patch），
 * 带面积、包围盒与网格化。M3 只做构造与显示，不参与布尔/射线拾取/IO。
 */
export type GeoSurfaceKind = 'planar' | 'extrude' | 'revolve' | 'loft' | 'sweep' | 'patch'

/**
 * 构造曲面的参数（判别联合）。
 *
 * 全部坐标/单位是 SI 米，角度是弧度。多边形按顺序给点、**不重复首点**
 * （内核自动补闭合段）；`loft` 的每个截面点数必须一致（内核对齐边数）；
 * `patch` 的 2–4 条边界折线按环顺序给出、首尾相接，每条至少 2 点。
 *
 * `patch` 的 2 条边界走 `BRepOffsetAPI_ThruSections`（直纹面），3–4 条走
 * `BRepOffsetAPI_MakeFilling`（边界约束填充面）。这就是 Rhino `EdgeSrf`
 * 的“2–4 边建面”语义；4 条的既有四边补面行为不变。
 *
 * 拉伸/旋转/扫掠的轮廓用闭合多边形（内部先建平面面再扫），所以结果通常是
 * 带端盖的实体；`loft` 的结果是壳体（是否封口由 spec 表达力之外的实现决定）。
 */
export type GeoSurfaceSpec =
  | { kind: 'planar'; points: readonly Vec3[] }
  | { kind: 'extrude'; profile: readonly Vec3[]; vector: Vec3 }
  | {
      kind: 'revolve'
      profile: readonly Vec3[]
      axisOrigin: Vec3
      axisDirection: Vec3
      angle: number
    }
  | { kind: 'loft'; sections: readonly (readonly Vec3[])[] }
  | { kind: 'sweep'; profile: readonly Vec3[]; path: readonly Vec3[] }
  | { kind: 'patch'; boundaries: readonly (readonly Vec3[])[] }

/**
 * 内核会话里的曲面 id。
 *
 * 与 {@link BodyId} / {@link GeoShapeId} 分开命名空间（实现用 `surface-N`），
 * 把 body/shape 的 id 传给曲面操作会得到 `solid-body-not-found`。
 */
export type GeoSurfaceId = string

/** 曲面的基本信息（建面时返回）。 */
export interface GeoSurfaceInfo {
  surfaceId: GeoSurfaceId
  kind: GeoSurfaceKind
  /** B-Rep 精确表面积（平方米，GProp 积分，不受网格容差影响）。 */
  area: number
  bounds: SolidBBox
  /** B-Rep 面数（壳/实体可能多张面）。 */
  faceCount: number
}

/** 曲面的网格化结果。 */
export interface GeoSurfaceTessellation {
  mesh: MeshData
  faceCount: number
  /**
   * 接缝边数量（同一张 face 内出现两次的边）；缺省/0 表示没有闭合接缝。
   * 这是**检测**结果，不改变几何；调整接缝需要 NURBS 控制网（native-only）。
   */
  seamCount?: number
}

/**
 * 几何曲面内核（SPI）。
 *
 * 独立于 {@link SolidKernel} 与 {@link GeoShapeKernel}：现有 body/shape 契约
 * 不因 M3 改变。实现必须保证：
 * - `createGeoSurface` 失败时不留下半成品；
 * - `disposeGeoSurface` 幂等，不存在时返回 `false`；
 * - 不存在（或已释放）的曲面一律 `solid-body-not-found`，message 带 surfaceId。
 */
export interface GeoSurfaceKernel {
  createGeoSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo>
  disposeGeoSurface(surfaceId: GeoSurfaceId): Promise<boolean>
  tessellateGeoSurface(
    surfaceId: GeoSurfaceId,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation>
}

/* ─────────────────────── 曲面控制网（K3 native-only） ─────────────────────── */

/**
 * 一张 B 样条曲面的控制网。
 *
 * `poles[u][v]` 的 u/v 是 **0 基**下标（与 OCCT 的 1 基数组不同）。控制网是
 * 曲面的**唯一真实表示**：不像拟合点样条那样只承诺"经过这些点"，改一个极点
 * 就精确改变曲面。`weights === null` 表示非有理曲面（不是"空权值表"）。
 *
 * 该类型只由 native-only 的 {@link GeoSurfaceControlNetKernel} 返回；wasm
 * 后端不实现控制网能力（`capabilities.surfaceControlNet === false`）。
 */
export interface GeoSurfaceControlNet {
  readonly surfaceId: GeoSurfaceId
  readonly degreeU: number
  readonly degreeV: number
  /** `poles[u][v]`；行数 >= degreeU+1、列数 >= degreeV+1。 */
  readonly poles: readonly (readonly Vec3[])[]
  /** 有理曲面的权值，形状与 poles 一致；非有理为 `null`。 */
  readonly weights: readonly (readonly number[])[] | null
  /** OCCT 的 `IsRational()`；全等权重的有理数据会被 OCCT 判为非有理。 */
  readonly rational: boolean
  readonly knotsU: readonly number[]
  readonly knotsV: readonly number[]
  readonly multiplicitiesU: readonly number[]
  readonly multiplicitiesV: readonly number[]
  readonly periodic: boolean
}

/**
 * 建 B 样条曲面的参数（clamped 均匀节点由内核生成）。
 *
 * 只暴露控制网构造：调用方要的是"读/改极点"这一条路径，不引入第二种曲面
 * 参数化（拉伸/旋转等仍走 {@link GeoSurfaceKernel} 的 `GeoSurfaceSpec`）。
 */
export interface GeoBsplineSurfaceSpec {
  /** `poles[u][v]`，u 行 / v 列；每边至少 2 个极点，上限由后端声明。 */
  readonly poles: readonly (readonly Vec3[])[]
  /** 可选权值，形状与 poles 一致；给出即按有理曲面构造。 */
  readonly weights?: readonly (readonly number[])[]
  /** 可选阶数；缺省取 min(3, 行数-1) / min(3, 列数-1)。 */
  readonly degreeU?: number
  readonly degreeV?: number
}

/** 改一个曲面极点（0 基下标）。 */
export interface GeoSurfacePoleEdit {
  readonly u: number
  readonly v: number
  readonly point: Vec3
}

/** 未修剪面重建参数。 */
export interface GeoUntrimOptions {
  /**
   * 建面的 B-Rep 容差（米）。缺省由内核决定（native 为 1e-7 m）。
   *
   * 容差不是"几何精度"的全局开关：它只影响 `BRepBuilderAPI_MakeFace` 对
   * 曲面自然边界的判定；改极点后的曲面形状本身不受它影响。
   */
  readonly tolerance?: number
  /** 重建后网格化的容差；缺省 medium。 */
  readonly tessellation?: TessellationOptions
}

/**
 * 从未修剪曲面重建出来的面。
 *
 * `faceId` 是**会话内**的面句柄（不是 `GeoSurfaceId`）：它只用于诊断/后续
 * 扩展，不承诺能再传给别的操作。当前实现重建即网格化，`mesh` 随结果返回。
 */
export interface GeoUntrimmedFace {
  /** 来源曲面（控制网仍可继续读/改）。 */
  readonly surfaceId: GeoSurfaceId
  readonly faceId: string
  readonly faceCount: number
  readonly triangleCount: number
  /** 面精确面积（平方米，GProp 积分）。 */
  readonly area: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
}

/**
 * 曲面控制网扩展（native-only：`surfaceControlNet` / `untrim`）。
 *
 * 为什么不并进 {@link GeoSurfaceKernel}：wasm 后端不实现这两项，并进去会让
 * 每个后端都写一遍"抛不支持"的桩，也违反"能力表之外的失败才是异常"。
 * 调用方必须先查 `capabilities.surfaceControlNet` / `capabilities.untrim`，
 * 再决定是否拿到本接口。
 *
 * K3 的 `untrimGeoSurface` 语义是**从一张未修剪的 B 样条曲面按自然参数域
 * 重建面**（并网格化）；它不处理"从已修剪的面恢复被裁区域"的历史/区域
 * 运算——那仍属于未来 `untrim` 的完整语义，调用方不要把它当撤销 trim。
 */
export interface GeoSurfaceControlNetKernel {
  /** 用控制网建 B 样条曲面。 */
  createGeoBsplineSurface(spec: GeoBsplineSurfaceSpec): Promise<GeoSurfaceControlNet>
  /** 读控制网；曲面不存在时 `solid-body-not-found`。 */
  readGeoSurfaceControlNet(surfaceId: GeoSurfaceId): Promise<GeoSurfaceControlNet>
  /**
   * 改一个极点并重建曲面（同一 `surfaceId`）。
   *
   * 单极点而不是批量：原生 sidecar 的 `setSurfacePole` 是一次调用一个极点，
   * 批量编辑无法在该协议上做到"全成或全不改"；把非原子语义藏进数组 API
   * 会让失败后"改了哪几个"变得不可判断。
   */
  setGeoSurfacePole(
    surfaceId: GeoSurfaceId,
    edit: GeoSurfacePoleEdit,
  ): Promise<GeoSurfaceControlNet>
  /**
   * 从未修剪曲面重建面并网格化。
   *
   * 只对 {@link createGeoBsplineSurface} 造出的曲面有效；不存在时
   * `solid-body-not-found`。曲面保留，结果是一次性的面句柄 + 网格。
   */
  untrimGeoSurface(
    surfaceId: GeoSurfaceId,
    options?: GeoUntrimOptions,
  ): Promise<GeoUntrimmedFace>
}

/* ─────────────────────── 几何曲线（P170/M2b） ─────────────────────── */

/**
 * 曲线种类。
 *
 * 与草图层 `GeoShapeSpec` 的折线不同：这里的曲线是**精确曲线**
 * （圆 / 三点弧 / 椭圆 / 拟合点样条 / NURBS 控制点曲线），由 OCCT 的
 * `Geom_Circle`、`Geom_TrimmedCurve`、`Geom_Ellipse`、`Geom_BSplineCurve`
 * 承载，长度来自精确积分而不是折线近似。
 *
 * 样条是**拟合点**（fit points）而不是 NURBS 控制点：契约只承诺曲线经过
 * 这些点（逼近容差内），不暴露极点/权值/节点向量。需要真正控制点表示时用
 * `GeoCurveKernel.createGeoNurbsCurve`（kind 为 `nurbs`）。
 */
export type GeoCurveKind = 'circle' | 'arc' | 'ellipse' | 'spline' | 'nurbs'

/**
 * 建曲线参数（判别联合）。
 *
 * 坐标 SI（米）。约定：
 * - `normal` 不必归一化，内核会归一；零向量非法；
 * - `circle.radius` 必须 > 0；
 * - `arc` 的三点按顺序给出（起点 / 经过点 / 终点），必须互不重合且不共线；
 * - `ellipse.rotation` 是绕 `normal` 的弧度，0 表示长轴沿全局 X 在法平面上的投影；
 *   OCCT 要求 `majorRadius >= minorRadius`（长轴不得短于短轴）；
 * - `spline.fitPoints` 是**拟合点**（按顺序、不含重复首点）：open ≥ 2、
 *   closed ≥ 3；闭合样条由内核在末尾补一次首点再转成周期 B 样条。
 *   相邻点不得重合（会让逼近矩阵退化）。
 */
export type GeoCurveSpec =
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number }
  | { kind: 'arc'; start: Vec3; through: Vec3; end: Vec3 }
  | {
      kind: 'ellipse'
      center: Vec3
      normal: Vec3
      majorRadius: number
      minorRadius: number
      rotation: number
    }
  | { kind: 'spline'; fitPoints: readonly Vec3[]; closed: boolean }

/**
 * 内核会话里的曲线 id（实现用 `curve-N`）。
 *
 * 与 `BodyId` / `GeoShapeId` 分开命名空间：把 body/shape 的 id 传进曲线操作
 * 会得到 `solid-body-not-found`，而不是误操作另一个对象。
 */
export type GeoCurveId = string

/** 曲线基本信息（建曲线、偏移曲线时返回）。 */
export interface GeoCurveInfo {
  curveId: GeoCurveId
  kind: GeoCurveKind
  /**
   * 精确长度（米）：圆/弧/样条来自 B-Rep 线性积分（GProp），椭圆来自参数积分
   * （OCCT 的 GProp 对椭圆边实测偏高 0.13%，达不到 0.1% 的校验口径）。
   * 偏移曲线是 OCCT 对 `Geom_OffsetCurve` 的 B-Rep 离散，长度是**该离散边**
   * 的积分（见 `offsetGeoCurve` 的注释）。
   */
  length: number
  /**
   * 包围盒（米）。来自 `BRepBndLib.AddOptimal`（曲线的紧盒）：不用
   * `BRepBndLib.Add` 是因为它对 BSpline 取控制点盒、对 `Geom_OffsetCurve`
   * 取保守盒——实测 3 点样条会报到 `y∈[0,1.375]`（真实峰值 1）。紧盒按
   * OCCT 容差放大 `1e-7` m，仍是上界。
   */
  bounds: SolidBBox
}

/**
 * 曲线段：把一条已有曲线按归一化参数切出来的一段（`split` / `trim` 的结果）。
 *
 * 段有**新的 curveId**，源曲线保留。几何上它是"源曲线的子区间"，不是新的
 * 解析曲线族，所以 `kind` 报的是**源曲线族**，`parameterRange` 说清是哪一段；
 * 需要判断"这是不是整条曲线"时看 `parameterRange`，不要按 `kind` 反推。
 *
 * 段一律按开放曲线处理（采样 `closed=false`、包含两个端点）。
 */
export interface GeoCurveSegment extends GeoCurveInfo {
  /** 段在**源曲线**归一化参数上的区间（`[0,1]`，按源曲线参数区间线性归一）。 */
  readonly parameterRange: readonly [number, number]
}

/**
 * 两条曲线的交点。
 *
 * **口径 = 精确求交**：两条曲线各自建 B-Rep 边后交给
 * `BRepAlgoAPI_Section`，交点取自结果里的顶点（OCCT 求交容差 ~1e-7，
 * 实测与解析值相差 1e-14 量级）。不是最近点近似。
 *
 * `parameterA` / `parameterB` 是把交点分别**投影**回两条曲线得到的归一化
 * 参数（与 {@link GeoCurveProjection.parameter} 同口径）：点来自求交，参数
 * 来自投影，参数精度受投影容差限制（对定位/分割够用，不要用参数反算交点）。
 *
 * 两条曲线在一段区间上重合（交集不是有限点集）时**不返回交点**，而是报
 * `solid-operation-failed`——返回无穷多个点里的几个会让调用方误以为求交成功。
 */
export interface GeoCurveIntersection {
  readonly point: Vec3
  readonly parameterA: number
  readonly parameterB: number
  /** 交点到两条曲线的最大距离（米）；精确求交下是 OCCT 容差量级。 */
  readonly separation: number
}

/** 曲线采样参数。 */
export interface GeoCurveTessellationOptions {
  /** 分段数；圆/椭圆/样条缺省 64，弧缺省 32。给定时优先于 `chord`。 */
  segments?: number
  /** 弦高（米）。只给 `chord` 时由内核换算成足够的分段数。 */
  chord?: number
}

/**
 * 曲线采样结果。
 *
 * `points` 是**有序**采样点（世界坐标，米），首尾**不重复**：
 * - 闭合曲线（圆/椭圆/闭合样条）`closed=true`，`points` 不重复首点；
 * - 开放曲线（弧/开放样条/`split`/`trim` 的段）`closed=false`，包含两个端点。
 */
export interface GeoCurveTessellation {
  points: Vec3[]
  closed: boolean
  /** 与 {@link GeoCurveInfo.length} 同口径的精确长度（米），不是折线长。 */
  length: number
}

/**
 * 投影点。
 *
 * `parameter` 归一化到 `[0,1]`：`0` 是曲线参数 `FirstParameter`，`1` 是
 * `LastParameter`（闭合曲线的 0 与 1 是同一个点）。内核在 OCCT 的原始参数
 * （圆/椭圆为角度弧度）上算出最近点后按该区间线性归一。
 */
export interface GeoCurveProjection {
  point: Vec3
  distance: number
  parameter: number
}

/**
 * 定数/定距等分的请求参数（二选一，恰好一个）。
 *
 * - `segments`：**段数**（不是点数），整数 ≥ 2；内核按弧长均分，圆/弧等
 *   闭合曲线的接缝不计入重复点；
 * - `distance`：弧长间距（米），有限且 > 0；末端不足一个间距时如实给出
 *   `remainder`，不把端点硬算成一个等分点。
 */
export type GeoCurveDivideRequest =
  | { readonly segments: number }
  | { readonly distance: number }

/** 一个等分点：世界坐标 + 源曲线归一化参数。 */
export interface GeoCurveDivisionPoint {
  readonly point: Vec3
  /** 归一化到 `[0,1]`（与 {@link GeoCurveProjection.parameter} 同口径）。 */
  readonly parameter: number
}

/**
 * 定数/定距等分结果。
 *
 * `points` 只含**内部分点**：开放曲线不含两个端点，闭合曲线不含与接缝重合的
 * 那个重复点——Rhino 的 Divide 也是这样做的，调用方可以直接把这些点建成点对象。
 * `parameters` 与 `points` 一一对应，可用于打断/修剪。
 */
export interface GeoCurveDivision {
  /** 等分点（不含端点/接缝重复点）。 */
  readonly points: readonly GeoCurveDivisionPoint[]
  /** 请求的分段方式回显（count 模式为段数；distance 模式为间距）。 */
  readonly segments: number
  /** 曲线精确长度（米，与 {@link GeoCurveInfo.length} 同口径）。 */
  readonly length: number
  /** 定距等分时最后一个不满间距的余数（米）；定数等分为 0。 */
  readonly remainder: number
  /** 曲线是否闭合；闭合曲线没有“端点”。 */
  readonly closed: boolean
}

/**
 * 真 NURBS 曲线规格（控制点表示）。
 *
 * 与 {@link GeoCurveSpec} 的 `spline` 区别：`spline` 给**拟合点**，曲线只承诺
 * 在这些点附近；这里的 `poles` 是控制点，曲线由控制点 + 权 + 节点向量唯一
 * 确定。构造直接走 OCCT 的 `Geom_BSplineCurve`，不做逼近。
 *
 * 校验口径（worker 进 OCCT 前判掉，错误码 `solid-invalid-parameter`）：
 * - `degree` 为 1..25 的整数（OCCT 的 `MaxDegree()`），且 `poles.length >= degree + 1`；
 * - `weights` 可选。给出即按有理曲线构造，长度必须等于 `poles.length`，每项有限且 > 0；
 *   所有权重都相等时 OCCT 会退化成非有理（`IsRational()` 为 false），这是数学定义，
 *   不是数据丢失；
 * - `knots` 与 `multiplicities` 等长（>= 2），`knots` 严格升序、有限；
 * - 非周期：`sum(multiplicities) === poles.length + degree + 1`，每个重数 1..degree+1；
 * - 周期：首尾重数必须相等且 1..degree，`sum(multiplicities) - multiplicities[0]
 *   === poles.length`（OCCT 的周期曲线把首尾节点视为同一个，所以首/尾只计一次）；
 *   取首尾重数 = degree 时就是常见的 `sum = poles.length + degree`；
 * - `periodic` 必须原样传给 OCCT：把周期数据按非周期构造、或反过来，OCCT 会
 *   抛裸异常（契约层不能替调用方改写曲线性质）。
 */
export interface GeoNurbsCurveSpec {
  readonly degree: number
  readonly poles: readonly Vec3[]
  /** 可选权值（有理曲线）；长度 = poles。 */
  readonly weights?: readonly number[]
  readonly knots: readonly number[]
  readonly multiplicities: readonly number[]
  readonly periodic: boolean
}

/**
 * 一条 spline / NURBS 曲线的真实控制点数据（{@link GeoCurveKernel.readGeoCurveControlPoints}）。
 *
 * `rational` / `weights` 以 OCCT 的 `IsRational()` 为准：非有理曲线
 * `weights` 为 `null`（不是空数组）；全等权重的曲线也会被判为非有理。
 * `poles` / `knots` / `multiplicities` 是 OCCT **存储的**数组（周期曲线是
 * 压缩后的周期表示，不是展开成 `poles + degree + 1` 的节点序列）。
 */
export interface GeoCurveControlPoints {
  readonly degree: number
  readonly rational: boolean
  readonly periodic: boolean
  readonly poles: readonly Vec3[]
  readonly weights: readonly number[] | null
  readonly knots: readonly number[]
  readonly multiplicities: readonly number[]
}

/**
 * 节点插入/删除的结果：编辑后的完整控制点 + 曲线信息。
 *
 * 比 `setGeoCurvePoles` / `setGeoCurveWeights` 多返回控制点，因为节点编辑会
 * 改变极点与节点的数量：调用方（下一步的极点增删 / 周期曲线 UI）必须拿到
 * 新结构才能继续算下标、画控制多边形。节点编辑不改变几何，所以 `info.length`
 * 沿用编辑前的精确弧长（避免 GProp 因分段变化产生的数值跳变），`info.bounds`
 * 按新表示重算；`curveId` 不变。
 */
export interface GeoCurveKnotEditResult extends GeoCurveControlPoints {
  readonly info: GeoCurveInfo
}

/** 改一个控制点：`index` 是 0 基极点下标。 */
export interface GeoCurvePoleEdit {
  readonly index: number
  readonly point: Vec3
}

/** 改一个权值：`index` 是 0 基极点下标（只有有理曲线有可改的权）。 */
export interface GeoCurveWeightEdit {
  readonly index: number
  readonly weight: number
}

/**
 * 几何曲线内核（SPI）。
 *
 * 独立于 {@link SolidKernel} / {@link GeoShapeKernel}：曲线路径不碰实体布尔，
 * 后续原生 sidecar 可以只实现本接口。实现必须保证：
 * - `dispose` 幂等，不存在时返回 `false`；
 * - 不存在（或已释放）的曲线一律 `solid-body-not-found`，message 带 curveId；
 * - 非法 spec / 非法参数一律 `solid-invalid-parameter` 且不破坏 worker；
 * - 编辑类方法（求交/分割/修剪/偏移）**不改变源曲线**，只产生新 id；
 * - 控制点编辑（`setGeoCurvePoles` / `setGeoCurveWeights`）是**同一 id 的重建**：
 *   先建新曲线、算好长度/包围盒，成功后才替换表项，失败时旧曲线保持可用。
 * - 节点编辑（`insertGeoCurveKnot` / `removeGeoCurveKnot`）同样是同一 id 的重建，
 *   并且返回编辑后的控制点；圆/弧/椭圆/段（trimmed/offset）一律报
 *   `solid-invalid-parameter`（它们没有自己的节点向量）。
 */
export interface GeoCurveKernel {
  createGeoCurve(spec: GeoCurveSpec): Promise<GeoCurveInfo>
  /**
   * 用真 NURBS 控制点建曲线（{@link GeoNurbsCurveSpec}）。
   *
   * 结果 kind 为 `nurbs`，进同一个 `curve-N` 命名空间，可 tessellate /
   * project / dispose / split / trim（偏移不支持：NURBS 没有平面法向）。
   */
  createGeoNurbsCurve(spec: GeoNurbsCurveSpec): Promise<GeoCurveInfo>
  /**
   * 读一条曲线的真实控制点数据。
   *
   * 只对 `spline` / `nurbs` 有效（内核对象确实是 `Geom_BSplineCurve`）；
   * 圆 / 弧 / 椭圆返回 `null`——它们是解析二次曲线，没有"唯一"的 NURBS 控制点
   * 表示，不做隐式转换。`split` / `trim` 出来的段（`Geom_TrimmedCurve`）也返回
   * `null`：段只是源曲线上的参数区间，不拥有自己的控制点数组。
   */
  readGeoCurveControlPoints(curveId: GeoCurveId): Promise<GeoCurveControlPoints | null>
  /**
   * 改一个/多个 pole 后重建 curve + edge（**同一 curveId**），返回新 length/bounds。
   *
   * 实现用当前 poles/weights/knots/mults 的副本构造新 `Geom_BSplineCurve`
   * （不在共享 curve 上原地修改），构造 + 建边 + 长度/包围盒全部成功后才替换
   * 表项；任何一步失败都不改 Map，旧曲线继续可用。`periodic` 原样保留。
   */
  setGeoCurvePoles(
    curveId: GeoCurveId,
    edits: readonly GeoCurvePoleEdit[],
  ): Promise<GeoCurveInfo>
  /**
   * 改一个/多个权值后重建（只有 `rational` 曲线可改）。
   *
   * 非有理曲线没有权值表，报 `solid-invalid-parameter`；重建语义与
   * `setGeoCurvePoles` 相同（失败不改旧曲线）。
   */
  setGeoCurveWeights(
    curveId: GeoCurveId,
    edits: readonly GeoCurveWeightEdit[],
  ): Promise<GeoCurveInfo>
  /**
   * 在参数 `u` 处插入节点 `times` 次（默认 1），返回编辑后的控制点 + info。
   *
   * 只对 `spline` / `nurbs`（内核对象是 `Geom_BSplineCurve`）有效；圆 / 弧 /
   * 椭圆 / split-trim-offset 的段报 `solid-invalid-parameter`。
   *
   * 参数口径：
   * - `u` 是**曲线参数**（OCCT 参数空间，不是归一化 [0,1]），必须严格落在
   *   `(knots[0], knots[last])` 与曲线实际参数区间内部，不能是端点；
   * - `times` 是正整数且不超过 `degree`；`u` 落在已有节点上时会把该节点重数
   *   增加 `times`（内部节点重数不得超过 `degree`）；
   * - 插入不改变曲线几何，只改变极点/节点表示（length 在容差内不变）。
   *
   * 实现用当前数据的副本调用 OCCT `InsertKnot(u, times, tol, true)`，成功后
   * 同一 curveId 重建 curve + edge；失败不改 Map。周期标志原样保留。
   */
  insertGeoCurveKnot(
    curveId: GeoCurveId,
    u: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult>
  /**
   * 删除第 `index` 个 **distinct** 节点（1 基）`times` 次（默认 1）。
   *
   * 只对 `spline` / `nurbs` 有效（错误码同 `insertGeoCurveKnot`）。约束：
   * - `index` 在 `1..NbKnots`，且必须是参数区间内部的节点——首尾节点（以及
   *   非 clamped 曲线的辅助端点节点）不能删除；
   * - `times` 是正整数且不超过该节点的重数；重数递减到 0 时整个节点移除；
   * - 删除必须保持曲线几何（OCCT 容差内），不能保形时报
   *   `solid-operation-failed`，原曲线不变。
   *
   * 返回编辑后的完整控制点 + 重算后的 info（同一 curveId）。
   */
  removeGeoCurveKnot(
    curveId: GeoCurveId,
    index: number,
    times?: number,
  ): Promise<GeoCurveKnotEditResult>
  disposeGeoCurve(curveId: GeoCurveId): Promise<boolean>
  tessellateGeoCurve(
    curveId: GeoCurveId,
    options?: GeoCurveTessellationOptions,
  ): Promise<GeoCurveTessellation>
  projectPointToGeoCurve(
    curveId: GeoCurveId,
    point: Vec3,
  ): Promise<GeoCurveProjection | null>
  /**
   * 精确求交（B-Rep section，见 {@link GeoCurveIntersection}）。
   *
   * 交点按曲线 A 的参数升序返回；两条曲线在一段区间上重合时报
   * `solid-operation-failed`（交集不是有限点集）。
   */
  intersectGeoCurves(a: GeoCurveId, b: GeoCurveId): Promise<GeoCurveIntersection[]>
  /**
   * 按弧长等分曲线（Rhino Divide）：**只读**，不改变源曲线、不注册新曲线。
   *
   * - `segments`：段数（整数 ≥ 2），用 OCCT `GCPnts_UniformAbscissa`
   *   在弧长上均分；开放曲线返回 N−1 个内部分点，闭合曲线返回 N 个点
   *   （接缝只出现一次）。
   * - `distance`：弧长间距（米），按 `0, d, 2d, …` 取点；最后一个不满
   *   间距的余数写入 `remainder`，不把端点当成等分点。
   *
   * 参数归一化口径与 {@link GeoCurveProjection.parameter} 相同。非法参数
   * （0/负数/非整数/两个字段都给）报 `solid-invalid-parameter`。
   */
  divideGeoCurve(
    curveId: GeoCurveId,
    request: GeoCurveDivideRequest,
  ): Promise<GeoCurveDivision>
  /**
   * 按归一化参数把曲线切成 `parameters.length + 1` 段。
   *
   * `parameters` 是**内部分割点**，必须严格升序且落在 `(0,1)`；源曲线保留。
   * 返回的段按参数升序排列。
   */
  splitGeoCurve(
    curveId: GeoCurveId,
    parameters: readonly number[],
  ): Promise<GeoCurveSegment[]>
  /**
   * 取 `[start, end]`（归一化参数，`0 <= start < end <= 1`）这一段。
   *
   * 与 `split` 共用同一条切段路径，只是只返回一段；源曲线保留。
   */
  trimGeoCurve(curveId: GeoCurveId, start: number, end: number): Promise<GeoCurveSegment>
  /**
   * 平面偏移曲线（`Geom_OffsetCurve`）。
   *
   * 口径：
   * - `distance` 带符号，**正 = 向曲线外侧**（圆/弧/椭圆是离心方向，半径增大）；
   *   负 = 向内侧；
   * - 只支持圆 / 三点弧 / 椭圆（解析二次曲线）。样条不支持——实测
   *   `Geom_OffsetCurve` 在 BSpline 基曲线上的采样与解析偏移不符（2.96 m 的
   *   样条偏移 0.5 m 后得到 1.85 m 的边），不能当正确结果返回；
   * - 源曲线保留，结果按源曲线族报 `kind`（偏移后的圆仍是圆）；长度是
   *   B-Rep 离散边的积分，椭圆偏移的离散误差见实现注释。
   */
  offsetGeoCurve(curveId: GeoCurveId, distance: number): Promise<GeoCurveInfo>
}

/* ─────────────── 曲线自交检测（P5，可选能力） ─────────────── */

/**
 * 曲线的一个自交点：同一条曲线在**两个不同参数**处经过同一点。
 *
 * `parameterA` / `parameterB` 是曲线上的归一化参数（`[0,1]`，与
 * {@link GeoCurveProjection.parameter} 同口径），且恒有
 * `parameterA < parameterB`；`point` 取 `parameterA` 处的求值点。
 *
 * `transverse === false` 表示相切自触（两处切向平行）：它是真实的零维自交，
 * 但曲线没有横穿自身；内核同时会把原因写进 `warnings`，调用方不应把
 * `false` 当成"无交点"。
 */
export interface GeoCurveSelfIntersectPoint {
  readonly point: Vec3
  readonly parameterA: number
  readonly parameterB: number
  readonly transverse: boolean
}

/**
 * 曲线自交检测扩展（可选能力，`capabilities.curveSelfIntersect`）。
 *
 * 为什么不并进 {@link GeoCurveKernel}：wasm / native 后端都没有自交检测，
 * 并进去会强迫每个后端实现一个"抛不支持"的桩，也违反"能力表之外的失败
 * 才是异常"。调用方必须先查 `capabilities.curveSelfIntersect`，再决定是否
 * 拿到本接口；方法内部仍按契约抛 `solid-*` 错误。
 *
 * 检测口径由后端实现声明（geom 后端走协议 §12 `curve.self_intersect`）：
 * - 闭合曲线的参数 0/1 接缝**不是**自交，不返回；
 * - 曲线沿一段区间与自身重合（非零维交集）时**不伪造无穷多点**，只通过
 *   `warnings` 说明；
 * - `warnings` 是后端对"相切/重合/降级"的可读说明，调用方必须原样展示，
 *   不能吞掉。
 */
export interface GeoCurveSelfIntersectKernel {
  /** 自交检测：返回曲线与自身相交的点，`warnings` 里是相切/重合说明。 */
  selfIntersectGeoCurve(
    curveId: GeoCurveId,
    options?: { tolerance?: number },
  ): Promise<{
    points: readonly GeoCurveSelfIntersectPoint[]
    warnings: readonly string[]
  }>
}

/* ─────────────────────── B-rep 编辑（M4） ─────────────────────── */

/**
 * B-rep 编辑操作（判别联合）。
 *
 * 全部输入是**会话对象 id**，不修改源对象，只产生新的 {@link GeoBrepResult.brepId}
 * （实现用 `brep-N` 命名空间）。源可以是 body（实体）或面 shape/曲面：
 * 加厚（thicken）与偏移（offset）天然作用于面，其余操作按各自几何要求校验。
 *
 * v1 的圆角/倒角是**全部边**：`BRepFilletAPI_MakeFillet/MakeChamfer` 逐边 Add。
 * 选择单条边需要稳定的 edge id，本期没有，所以契约不暴露 `edgeIds`——等
 * 拾取/选择层能给出稳定 id 再加，避免调用方按顺序传边而误操作。
 *
 * `shell.faceIds` 的编号与 `tessellate` 的 `faceId` **同口径**：按 OCCT
 * `TopExp_Explorer` 的面遍历顺序（0 基）。这些面是**开口**（要被移除的面）；
 * 不给 `faceIds` 时做成无开口的封闭空腔（见实现说明），做不出来时报 422，
 * 不拿近似结果冒充成功。
 */
export type GeoBrepOp =
  | { kind: 'fillet'; bodyId: string; radius: number }
  | { kind: 'chamfer'; bodyId: string; distance: number }
  | { kind: 'shell'; bodyId: string; thickness: number; faceIds?: number[] }
  | { kind: 'offset'; bodyId: string; distance: number }
  | { kind: 'thicken'; bodyId: string; thickness: number }
  | { kind: 'section'; bodyId: string; otherBodyId: string }

/**
 * 按平面修剪的保留侧。
 *
 * `positive` = 保留平面法向一侧（`dot(p - origin, normal) >= 0`）；
 * `negative` = 保留反向一侧。用显式枚举而不是"把法向取反"：调用方要表达的
 * 是"留哪边"，自己翻转法向容易把平面朝向和保留侧混在一起。
 */
export const GEO_TRIM_KEEP_SIDES = ['positive', 'negative'] as const
export type GeoTrimKeepSide = (typeof GEO_TRIM_KEEP_SIDES)[number]

/**
 * 修剪平面：过 `origin`、法向 `normal`，按 `keepSide` 保留一侧。
 *
 * `normal` 不必归一化（内核会归一），但**不能是零向量**——零法向意味着裁切
 * 方向未定义，属于参数错误（400），不能默认成某个方向。
 */
export interface GeoTrimPlane {
  readonly origin: Vec3
  readonly normal: Vec3
  readonly keepSide: GeoTrimKeepSide
}

/**
 * 按闭合曲线修剪的保留侧。
 *
 * `inside` = 保留闭合边界围出的区域；`outside` = 保留区域之外。
 * 与平面修剪的 `positive/negative` 是两套口径：那套相对"平面法向"，这套相对
 * "闭合边界的内部/外部"，不要把两者互相翻译。
 */
export const GEO_TRIM_CURVE_KEEPS = ['inside', 'outside'] as const
export type GeoTrimCurveKeep = (typeof GEO_TRIM_CURVE_KEEPS)[number]

/**
 * 闭合修剪边界：一个**闭合多边形**的点列（按环顺序，不重复首点、≥3 点）。
 *
 * 用点列而不是精确曲线 id：内核按边界围出的平面区域切成棱柱，再与源曲面做
 * 精确布尔。曲线（圆/椭圆/样条）在文档层已采样成同一口径的闭合多边形
 * （`closedCurvePoints`），内核不需要再维护第三套"曲线 → 区域"的解释。
 */
export interface GeoTrimCurveCutter {
  readonly points: readonly Vec3[]
}

/**
 * B-rep 快照的编解码器标识（**谁写的这份字节**）。
 *
 * 快照字节不是自描述的：`occt-brep@1` 是 OCCT `BRepTools::Write` 文本，
 * `geom-brep@1`（legacy 字符串载体）与 `geom-brep@2`（结构化 JSON 载体）用于 geom 后端。
 * 还原方必须先看 `codec` 再决定怎么读；
 * 不认识/不匹配就报 `solid-import-failed`（422），**不按"看起来像 OCCT"
 * 去猜**——猜错会把别人的字节喂给本后端，损坏数据或读出错误几何。
 *
 * 新增后端时在这里追加 codec 并同步文档层（`bio-geo` 的
 * `GEO_POLYSURFACE_BREP_CODECS`，依赖方向不允许 bio-geo import bio-solid）。
 */
export const GEO_BREP_CODECS = ['occt-brep@1', 'geom-brep@1', 'geom-brep@2'] as const
export type GeoBrepCodec = (typeof GEO_BREP_CODECS)[number]

/** 是否是已知的 B-rep 快照 codec（校验外部输入的纯函数）。 */
export function isGeoBrepCodec(value: unknown): value is GeoBrepCodec {
  return typeof value === 'string' && (GEO_BREP_CODECS as readonly string[]).includes(value)
}

/**
 * 曲面重建链的一步（trimmed/joined/offset/shell/flip 的执行面）。
 *
 * 与 `bio-geo` 的 `GeoSurfaceChainStep` 结构对齐，但这里只保留内核需要的字段：
 * 来源 id/历史属于文档层，内核只按点列与 spec 重放几何。顺序是**从内到外**：
 * 基础曲面在前，`trim`/`sew`/`offset`/`shell`/`flip` 在后。
 *
 * 栈语义：`surface`/`offset`/`shell`/`flip` 都是弹 1 压 1（深度不变）；
 * `trim` 也是弹 1 压 1；`sew.sourceCount` 表示弹出最近 N 个结果缝合。
 * 链尾必须是产生**新结果种类**的步骤（trim/sew/offset/shell/flip），
 * 只有基础曲面的对象直接走 `/api/geo/surface`，不套链。
 *
 * `offset` 的距离带符号（正 = 沿源曲面法向）；`shell` 的厚度必须 > 0，
 * 语义是把面/壳加厚为实体（= Rhino `Shell` 对单面的行为）；`flip` 只翻转
 * 结果朝向（`TopoDS_Shape.Reverse`），不镜像、不改坐标。
 */
export type GeoBrepChainStep =
  | { readonly type: 'surface'; readonly spec: GeoSurfaceSpec }
  /**
   * 以**已持久化的多重曲面 B-rep 字节**作为链的底（P266）。
   *
   * 为什么需要它：`offset-surface` / `shell-surface` 的语义是"来源曲面 + 一个
   * 弹 1 压 1 的步骤"，而多重曲面的几何真值是 `brep`（codec + dataBase64）而不是可重放的
   * 曲面链。加一种底步骤，S4 的偏移/壳就能直接作用于多面 B-Rep，不需要为
   * "多重曲面偏移"再复制一套文档对象与显示链。
   *
   * `codec` / `dataBase64` 是 `captureGeoBrep` 写出的快照（`codec` + 字节的
   * base64）；解析/大小限制与 `POST /api/solid/brep/restore` 同一口径。链底
   * 的 codec 必须是后端认识的，否则在还原时 422。
   */
  | {
      readonly type: 'brep'
      readonly codec: GeoBrepCodec
      readonly dataBase64: string
    }
  | {
      readonly type: 'trim'
      readonly keep: GeoTrimCurveKeep
      readonly cutters: readonly GeoTrimCurveCutter[]
    }
  | { readonly type: 'sew'; readonly sourceCount: number }
  | { readonly type: 'offset'; readonly distance: number }
  | { readonly type: 'shell'; readonly thickness: number }
  | { readonly type: 'flip' }

/**
 * 曲面级 B-rep 操作种类：缝合 / 修剪 / 偏移 / 壳 / 翻转。
 *
 * 与 {@link GeoBrepOp} 分开：这些操作不是"给 applyGeoBrep 传一个 op"，
 * 而是独立方法（输入是 surface 数组、修剪平面或闭合边界）或重建链步骤，
 * 结果同样进 `brep-N`。
 */
export type GeoBrepSurfaceOpKind = 'sew' | 'trim' | 'offset' | 'shell' | 'flip'

/**
 * B-rep 结果种类。
 *
 * 前六种来自 {@link GeoBrepOp}（`applyGeoBrep`），后两种来自曲面级操作
 * （{@link GeoBrepKernel.sewGeoSurfaces} / {@link GeoBrepKernel.trimGeoSurface}）。
 * 结果共用 `brep-N` 命名空间，所以 `kind` 必须能区分来源。
 */
export type GeoBrepResultKind =
  | GeoBrepOp['kind']
  | GeoBrepSurfaceOpKind
  /** 从多重曲面 BRep 快照还原出来的结果（P259）。 */
  | 'polysurface'

/**
 * B-rep 编辑结果。
 *
 * `volume` 只在结果有实体体积时给出（截面通常只有边，没有体积）；
 * `area` 是结果所有面的精确积分（纯边截面的 area 为 0，用 tessellate 的
 * `mesh.edges` 判断"非空"）。`bounds` / `faceCount` / `valid` 的口径与
 * {@link MassProperties} / `query.valid` 一致：`valid` 来自
 * `BRepCheck_Analyzer`，不是"没抛异常"。
 */
export interface GeoBrepResult {
  /** 新会话对象（`brep-N`）；源对象不受影响，需单独 dispose。 */
  brepId: string
  kind: GeoBrepResultKind
  /** 实体体积（立方米）；面/边结果没有体积，省略。 */
  volume?: number
  /** 结果表面面积（平方米；纯边截面为 0）。 */
  area: number
  bounds: SolidBBox
  faceCount: number
  valid: boolean
  /**
   * 可选告警：几何做出来了但语义与请求不完全一致（例如"只对部分边倒圆角"）。
   *
   * 与错误不同——结果是**可用**的，调用方不应因为它失败；但也不应把
   * `valid:true` 当成"请求的每一步都精确完成"。只有后端确实知道差异时才填
   * （geom 的 `note` / `requestedEdges !== filletedEdges` / `sewn:false`），
   * wasm / native 暂时不填。空数组与省略等价。
   */
  readonly warnings?: readonly string[]
}

/**
 * 多重曲面快照的边（P259）：扁平坐标 + 相邻面索引。
 *
 * `points` 是 `MeshData.edges` 的同口径折线（世界坐标，米）；`faceIndices`
 * 是 `topology.faces` 的 0 基索引。BRep 边本身不携带稳定的「面 → 边」表，
 * 这里只如实透传 tessellate 能给出的邻接，不用几何位置反推。
 */
export interface GeoBrepEdgeInfo {
  readonly points: Float32Array
  readonly faceIndices: Uint32Array
}

/** 多重曲面快照的拓扑摘要：面面积 + 逐面三角数 + 边折线 + 是否封闭实体。 */
export interface GeoBrepTopology {
  readonly solid: boolean
  readonly faceAreas: readonly number[]
  /**
   * 与 `faceAreas` 一一对应的**逐面三角形数**（P261）。
   *
   * `mesh.faceOfTriangle` 的三角形按面顺序连续追加；存计数比存整份映射省
   * 4 字节/三角，客户端用前缀和即可把命中的三角形映射回 B-Rep 面号。
   * 未三角化的面计数为 0，数组长度恒等于 `faceAreas.length`。
   */
  readonly faceTriangleCounts: readonly number[]
  readonly edges: readonly GeoBrepEdgeInfo[]
}

/**
 * 多面 B-rep 快照（P259）：codec + 精确 BRep 字节 + 拓扑 + 显示网格。
 *
 * 这是 `polysurface` 文档对象的来源：内核负责把当前结果写成可持久化的
 * 字节，文档层只存 `codec`/字节/拓扑/网格，不保存 `brep-N` id（worker 重启
 * 后 id 表会丢，字节不会）。`restoreGeoBrep` 收到**整个快照**（而不是裸字节），
 * 先按 `codec` 判断"这份字节是不是我写的"再读，因此跨后端复用一份文档时
 * 失败是显式的 422，而不是把别的后端的字节读成空形状或错误几何。
 */
export interface GeoBrepSnapshot {
  /** 谁写的这份字节（`occt-brep@1` = 本仓库的 wasm/native OCCT 后端）。 */
  readonly codec: GeoBrepCodec
  /** 精确 B-Rep 字节；语义由 `codec` 决定（`occt-brep@1` 是 BREP 文本）。 */
  readonly data: Uint8Array
  readonly topology: GeoBrepTopology
  /** 显示网格（三角化结果；已含边折线）。 */
  readonly mesh: MeshData
  readonly area: number
  readonly bounds: SolidBBox
  readonly valid: boolean
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
}

/**
 * B-rep 编辑内核（SPI）。
 *
 * 与 body / shape / surface / curve 共用同一个 worker 的串行通道，但结果有
 * **独立命名空间**：`brep-N`。实现必须保证：
 * - `applyGeoBrep` 失败时不留下半成品，也不修改源对象；
 * - `disposeGeoBrep` 幂等，不存在时返回 `false`；
 * - 不存在（或已释放）的 brep 一律 `solid-body-not-found`，message 带 brepId；
 * - 非法操作参数一律 `solid-invalid-parameter`（HTTP 400），几何做不出来时
 *   才是 `solid-operation-failed`（HTTP 422）。
 */
export interface GeoBrepKernel {
  applyGeoBrep(op: GeoBrepOp): Promise<GeoBrepResult>
  /**
   * 缝合多个曲面体（OCCT `BRepBuilderAPI_Sewing`）。
   *
   * - `surfaceIds` 必须是 **GeoSurfaceKernel** 的 `surface-N`：至少 2 个、
   *   互不重复；不存在/已释放的 id 报 `solid-body-not-found`（404）。
   * - `tolerance` 是缝合容差（米），缺省 1e-6（OCCT 默认）；必须有限且 > 0。
   * - 共边的面会缝成**壳**；不共边的面也会被 sew 打包成一个复合体（不是壳，
   *   但 `valid` 仍可能为 true）。契约只承诺"调用 OCCT 缝合并如实报告"，
   *   调用方不能把"成功"当成"得到单一壳"——按 `faceCount` / `valid` 判断。
   * - 源曲面保留；结果是新 `brep-N`，需单独 dispose。
   */
  sewGeoSurfaces(
    surfaceIds: readonly GeoSurfaceId[],
    tolerance?: number,
  ): Promise<GeoBrepResult>
  /**
   * 按无限平面修剪一个曲面体，只保留 `plane.keepSide` 一侧。
   *
   * 实现是**精确 B-Rep 布尔交**（按平面定向的半空间盒 ∩ 源形状，盒边长取源
   * 包围盒对角线的 2 倍），不是网格裁切或包围盒近似。平面把对象整块裁掉时
   * 结果为空，报 `solid-operation-failed`（422），不返回 0 面积的成功结果。
   * 源曲面保留；结果是新 `brep-N`，需单独 dispose。
   */
  trimGeoSurface(
    surfaceId: GeoSurfaceId,
    plane: GeoTrimPlane,
  ): Promise<GeoBrepResult>
  /**
   * 按闭合边界修剪一个曲面体，保留 `keep` 一侧（inside = 边界围出的区域）。
   *
   * 实现是**精确 B-Rep 布尔**：每条闭合边界按点列建平面面，沿其法向拉成穿过
   * 源曲面的棱柱，`inside` 取交集、`outside` 取差集。因此边界必须**闭合且
   * 共面**（非共面在 `cutters` 上回 422，不替调用方猜一个投影方向）。
   *
   * 多条边界按顺序依次应用：`inside` 求交、`outside` 求差——语义是"同时保留
   * 每条边界圈住的区域 / 同时避开每条边界圈住的区域"。
   *
   * 源曲面保留；结果是新 `brep-N`。整个结果被裁空时回 422，不返回 0 面积成功。
   */
  trimGeoSurfaceByCurves(
    surfaceId: GeoSurfaceId,
    cutters: readonly GeoTrimCurveCutter[],
    keep: GeoTrimCurveKeep,
  ): Promise<GeoBrepResult>
  /**
   * 重放一条曲面重建链（`trimmed-surface` / `joined-surface` 的显示与面积来源）。
   *
   * 语义与 `bio-geo` 的 `resolveSurfaceChain` 一致：基础曲面 → `trim` → `sew`，
   * 从内到外。中间形状只在本次调用内存在（实现负责释放），只有最终结果进
   * `brep-N`；失败时不留半成品，也不注册空结果。
   *
   * `kind` 取链上**最后一个 trim/sew 步骤**（`trimmed-surface` 是 `trim`，
   * `joined-surface` 是 `sew`）；空的/只含 surface 的链是参数错误（400）。
   */
  buildGeoSurfaceChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult>
  /**
   * 把一个 `brep-N` 结果捕获成**可持久化快照**（P259）。
   *
   * 返回 `codec='occt-brep@1'` + 字节 + 拓扑 + 显示网格；调用方负责把
   * `codec`/`data` 存进文档（`polysurface`），不依赖 `brep-N` 存活。源结果
   * 不被 dispose、不被修改。
   */
  captureGeoBrep(brepId: string): Promise<GeoBrepSnapshot>
  /**
   * 把一个 `surface-N` 曲面捕获成同样格式的快照（P259）。
   *
   * 单张基础曲面没有 `brep-N` id，但同样需要一个精确快照才能写成 `polysurface`；
   * 语义与 {@link captureGeoBrep} 相同（含 `codec`），只是来源命名空间不同。
   */
  captureGeoSurface(surfaceId: GeoSurfaceId): Promise<GeoBrepSnapshot>
  /**
   * 把 `brepId` 的**一张面**捕获成独立的 `GeoBrepSnapshot`（P261 ExtractSrf）。
   *
   * `faceId` 是 `captureGeoBrep` 拓扑里 `faceAreas` 的 0 基索引（内核
   * `TopExp_Explorer` 顺序）。返回的快照只含该面：BRep 字节是单张面、网格只
   * 有该面的三角形、面积是精确面面积；源结果不被修改。
   *
   * 越界 `faceId` 是参数错误（400 `solid-invalid-parameter`），内部失败报
   * `solid-operation-failed`（422），都不返回空形状。
   */
  captureGeoBrepFace(brepId: string, faceId: number): Promise<GeoBrepSnapshot>
  /**
   * 把 `brepId` 的**一组面**缝成一个独立快照（P266 面级 Split）。
   *
   * 与 {@link captureGeoBrepFace} 的区别是**多张面**：`faceIds` 是
   * `captureGeoBrep` 拓扑里 `faceAreas` 的 0 基索引集合。实现必须把选中的面
   * 按 `BRepBuilderAPI_Sewing` 缝回壳（共边的面重新合并成一条边），而不是把
   * 每张面单独打包成复合体——否则分割结果里每张面都是孤岛，边相邻面与
   * 后续的面级编辑都会失真。
   *
   * 约束（`solid-invalid-parameter`，400，不进 OCCT）：`faceIds` 非空、互不
   * 重复、每项是非负整数；越界索引报参数错误而**不静默丢弃**（丢弃会让"分割"
   * 少一块）。实现按升序重排后缝合，结果与调用方顺序无关。
   *
   * 源结果不被修改；越界/内部失败不返回空形状。
   */
  captureGeoBrepFaces(
    brepId: string,
    faceIds: readonly number[],
  ): Promise<GeoBrepSnapshot>
  /**
   * 用快照还原一个**新的** `brep-N`（P259）。
   *
   * **先判 codec**：不等于本后端写出的 codec → `solid-import-failed`（422），
   * message 写明双方 codec（例如"快照 codec=occt-brep@1，当前后端 geom-brep@1"），
   * 不尝试读取。codec 匹配后，字节损坏/校验失败同样是 `solid-import-failed`
   * （422），message 区分数据损坏与几何非法；任何失败都不返回空形状。
   *
   * 还原结果与捕获时的精确几何一致，需要单独 `disposeGeoBrep`。快照里除
   * `codec`/`data` 之外的字段（拓扑/网格/面积）不参与还原，只用于文档显示。
   */
  restoreGeoBrep(snapshot: GeoBrepSnapshot): Promise<GeoBrepResult>
  tessellateGeoBrep(
    brepId: string,
    options?: TessellationOptions,
  ): Promise<GeoSurfaceTessellation>
  disposeGeoBrep(brepId: string): Promise<boolean>
}

/**
 * 内核工厂（SPI）。
 *
 * 上层（profile / 服务端）通过它拿一个内核，而不是直接 import OCCT。
 * 具体工厂决定 wasm 路径、worker 数、超时与内存预算。
 */
export interface SolidKernelFactory {
  /** 工厂名，写进溯源。 */
  readonly name: string
  /** 创建一个内核会话；失败时以 {@link SolidKernelError} 拒绝。 */
  create(): Promise<SolidKernel>
}
