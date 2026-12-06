/**
 * 原生 3dm 导入 sidecar 的公开契约与**线协议**类型。
 *
 * 解析后端有两种：C++/OpenNURBS 的 `3dm-sidecar`（首选）与 Python `rhino3dm`
 * 脚本（回退）。两者输出同一份 NDJSON（protocol 1），所以下面的协议类型对
 * 两种后端都适用；`backend` 只用于统计与排障。
 *
 * 为什么单独成包：`bio-3dm` 的 wasm 路径在解析前就把输入上限钉死在 64 MiB，
 * 而 1.73 GiB 的 Rhino 文件在 wasm 里会因 4 GB 地址空间直接 `Aborted()`。
 * 原生 Python `rhino3dm`（MIT）能读同一份文件（实测 68 s / 113,988 对象），
 * 所以这里用“子进程 + 逐行 NDJSON”把解析能力借出来，同时让 Node 只持有
 * ArchDocument 本身（对象层，不含原始文件字节）。
 *
 * 错误是**值的一部分**：sidecar 起不来（没装 Python / 没装 rhino3dm）与
 * “文件坏了”是两种完全不同的处置，调用方按 `code` 分支，不要匹配 message。
 * “文件能读、但某些对象类型不支持”仍属于部分成功，写在 `warnings` 里。
 */

import type { ArchDocument } from '@building-in-one/bio-geo'

/** NDJSON 线协议版本。sidecar 与解析器都写死 1；升级协议时两边一起改。 */
export const BIO_3DM_NATIVE_PROTOCOL_VERSION = 1

/**
 * 默认整体超时（毫秒）。
 *
 * 1.73 GiB 文件实测原生读取约 68 s；300 s 给慢磁盘/更大文件留余量，同时
 * 避免一个卡死的 sidecar 永远占住 HTTP 请求。调用方可以按文件大小调大。
 */
export const DEFAULT_SIDECAR_TIMEOUT_MS = 300_000

/**
 * 解析后端。
 *
 * - `native-cpp`：`tools/3dm-sidecar`（C++ / OpenNURBS），首选；
 * - `python`：`tools/rhino3dm-sidecar/import_3dm.py`，开发机回退。
 *
 * 两种后端输出同一份 NDJSON，调用方通常**不需要**按后端分支；它只出现在
 * `stats.backend` 里，用于验收“这次到底跑的是哪个进程”。
 */
export type Native3dmBackend = 'native-cpp' | 'python'

/** 原生 3dm 导入的可选参数。 */
export interface Import3dmFromPathOptions {
  /**
   * Python 解释器路径。缺省按 `BIO_3DM_NATIVE_PYTHON` → 开发用 venv →
   * `python3` → `python` 的顺序探测（见 `resolveNative3dm`）。
   */
  readonly pythonPath?: string
  /**
   * Python sidecar 脚本路径。缺省指向仓库内 `tools/rhino3dm-sidecar/import_3dm.py`。
   *
   * 显式给出时**默认**表示“调用方在配置 Python 回退”（单测用假脚本、部署用
   * 自定义脚本），不再探测 C++ 二进制；要让二进制仍然优先，请显式传
   * `backend: 'auto'`。
   */
  readonly sidecarPath?: string
  /**
   * 解析后端选择：`'auto'`（缺省）先用 C++ 二进制、找不到再回退 Python；
   * `'native'` 只用 C++ 二进制（找不到直接报错，适合验收/生产）；
   * `'python'` 只用 Python（显式回退）。`stats.backend` 用更具体的
   * `'native-cpp'`。
   */
  readonly backend?: 'auto' | 'native' | 'python'
  /**
   * 显式指定 C++ sidecar 可执行文件；优先于 `BIO_3DM_NATIVE_BIN` 与自动发现。
   * 指向不存在的文件时直接报错，不静默回退 Python（避免“配了却跑了另一个”）。
   */
  readonly binaryPath?: string
  /**
   * 二进制发现参数覆盖（测试/部署注入）：环境变量值、PATH、仓库根目录。
   * 缺省分别取 `process.env.BIO_3DM_NATIVE_BIN`、`process.env.PATH` 与本仓库根。
   */
  readonly binaryDiscovery?: Native3dmBinaryDiscoveryInput
  /** 整体超时（毫秒），从 spawn 到进程退出；默认 `DEFAULT_SIDECAR_TIMEOUT_MS`。 */
  readonly timeoutMs?: number
  /** 追加/覆盖传给 sidecar 的环境变量（不会清空继承的 `process.env`）。 */
  readonly env?: Readonly<Record<string, string>>
  /**
   * 进度回调：每解析 N 个对象调用一次（当前 N=500），用于长任务日志/HTTP
   * 流式提示。回调抛错会终止导入（调用方负责不抛）。
   */
  readonly onProgress?: (progress: Native3dmProgress) => void
  /**
   * 是否导入 Brep（多重曲面）。缺省 true。
   *
   * M1-B2 起默认走**中性 B-Rep**：sidecar 用 `--breps-topology` 输出完整拓扑，
   * 本包直接落成文档 `brep` 对象，**不调用 OCCT**。显式 false 表示保持旧行为
   * （Brep 跳过 + 明确告警）。
   */
  readonly breps?: boolean
  /**
   * Brep 导入的兜底策略（M1-B2）：
   * - `'none'`（缺省）：只用中性拓扑；没有 `topology` 的旧 faces-only 行跳过并
   *   明确告警，不悄悄调 OCCT；
   * - `'occt'`：显式要求旧 P362 路径（`--breps` → OCCT 重建 `polysurface`）。
   *
   * 这条开关存在的意义是**可回退**，不是默认路径；验收“零重建”时断言它。
   */
  readonly brepFallback?: 'none' | 'occt'
  /** 是否请求 `--breps-topology`（缺省 true）；只在 `brepFallback='none'` 时有意义。 */
  readonly brepTopology?: boolean
  /**
   * 是否导入块定义/块实例（R5，缺省 true）。
   *
   * 只在 C++ 后端生效：`--no-blocks` 让 sidecar 不输出 block-definition 行。
   * Python 回退后端本来就不输出块（它没有实现定义内几何的导入），所以这里
   * 不能把“没块”误报成“文档里没有块”。
   */
  readonly blocks?: boolean
  /** 是否导入组（R5，缺省 true）；`--no-groups` 关闭。 */
  readonly groups?: boolean
  /** 是否导入用户字符串/不透明用户数据（R5，缺省 true）；`--no-user-data` 关闭。 */
  readonly userData?: boolean
  /** 显式 OCCT sidecar 可执行文件；只在 `brepFallback='occt'` 时使用。 */
  readonly occtBinPath?: string
  /**
   * 注入 Brep 转换器（单测 fake）；只在 `brepFallback='occt'` 时使用。
   */
  readonly brepImporter?: import('./brep.ts').BrepImporter
  /**
   * 最多读取多少个 Brep；缺省 `BIO_3DM_MAX_BREPS`（200）。
   *
   * `0` 表示**全量**（不传 `--breps-limit`），这是 M1-B2 的新语义：206 MiB /
   * 30,552 Brep 的性能验收需要全量。OCCT 回退路径仍把 0 当“关闭”（旧语义），
   * 因为整份文件的精确重建没有实用价值。
   */
  readonly maxBreps?: number
  /** Brep 转换总时长预算（毫秒）；缺省 `BIO_3DM_BREP_BUDGET_MS`（120 s）。 */
  readonly brepBudgetMs?: number
  /** Brep 转换期间允许的进程 RSS（字节）；缺省 `BIO_3DM_BREP_MAX_RSS_MB`（4 GiB）。 */
  readonly brepMaxRssBytes?: number
  /** 传给 OCCT 三角化的弦高（米）；缺省 sidecar 的 0.5。 */
  readonly brepDeflection?: number
  /** 传给 OCCT 三角化的角度容差（弧度）；缺省 sidecar 的 0.5。 */
  readonly brepAngle?: number
}

/**
 * 二进制发现参数（纯函数发现的输入）。
 *
 * `envValue` 为 `undefined` 时读进程环境；显式传空串表示“没有设置”，用于
 * 单测构造确定的发现路径。
 */
export interface Native3dmBinaryDiscoveryInput {
  readonly envValue?: string | undefined
  readonly pathValue?: string
  readonly repoRoot?: string
}

/** 进度快照（只在解析期间有意义，不写进最终 stats）。 */
export interface Native3dmProgress {
  /** 已经处理的对象记录数。 */
  readonly objects: number
  /** 从 spawn 到此刻的毫秒数。 */
  readonly elapsedMs: number
}

/** 原生导入的统计数字。服务端原样放进响应，便于验收与排障。 */
export interface Import3dmNativeStats {
  /** 实际读取的绝对路径（相对路径会按服务端 cwd 解析）。 */
  readonly filePath: string
  /** 文件字节数（`fs.stat`）。 */
  readonly bytes: number
  /** 文件里声明的对象总数（sidecar header）。 */
  readonly objectCount: number
  /**
   * 成功写进 ArchDocument 的对象数。
   *
   * 注意：一个 3dm Extrusion 会落成**两个**文档对象（轮廓曲线 + extrude-surface），
   * 所以有 Extrusion 的文件里这个数可能大于源对象表中的可导入对象数。
   */
  readonly importedObjects: number
  /** 被 sidecar 跳过的对象数（不支持的几何类型；如 Brep）。 */
  readonly skippedObjects: number
  /**
   * 被映射层拒掉的对象数：sidecar 读出来了，但坐标重合/法线非法等让
   * ArchDocument 校验无法接受（每个对象都有对应 warning）。用它核对
   * `objectCount = importedObjects + skippedObjects + rejectedObjects + failedObjects`。
   */
  readonly rejectedObjects: number
  /** 按 sidecar 的 Rhino 类型名统计的跳过数，如 `{ Brep: 30552 }`。 */
  readonly skippedByKind: Readonly<Record<string, number>>
  /** sidecar 逐对象读取失败的数量（几何损坏/权限等问题，仍继续处理其余对象）。 */
  readonly failedObjects: number
  /** 导入后的文档图层数。 */
  readonly layerCount: number
  /** 源文件的单位短名（`m`/`mm`/`ft`/`unknown`），已换算到米。 */
  readonly sourceUnits: string
  /** 1 个源单位 = 多少米（未知单位按 1）。 */
  readonly metersPerUnit: number
  /** sidecar 自己报告的解析耗时（毫秒）。 */
  readonly sidecarElapsedMs: number
  /** Node 侧从开始到返回的总耗时（毫秒）。 */
  readonly elapsedMs: number
  /** sidecar 进程的峰值 RSS（字节；取不到时为 0）。 */
  readonly sidecarRssBytes: number
  /** 本次实际使用的解析后端；验收时用它确认“走的是 C++ 还是 Python”。 */
  readonly backend: Native3dmBackend
  /** 使用 C++ 后端时的可执行文件路径（Python 后端省略）。 */
  readonly sidecarBinaryPath?: string
  /** 实际使用的 Brep 导入模式：中性拓扑 / OCCT 回退 / 关闭。 */
  readonly brepMode: 'neutral' | 'occt' | 'off'
  /** 成功落成文档 `brep` 对象的中性拓扑数（M1-B2 验收主指标）。 */
  readonly brepsTopology: number
  /** 只有 faces、没有 `topology` 的旧 Brep 行数（按不完整中性 Brep 导入）。 */
  readonly brepsFacesOnly: number
  /** 成功转成文档 `polysurface` 的 OCCT 重建 Brep 数（仅 `brepFallback='occt'`）。 */
  readonly brepsImported: number
  /** 未导入的 Brep 数：3dm sidecar 跳过 + 转换失败 + 预算停止。 */
  readonly brepsSkipped: number
  /**
   * 是否命中 Brep 预算（`BIO_3DM_MAX_BREPS` / 总时长 / RSS），或 OCCT 不可用
   * 导致 Brep 整体未转换。用于验收时区分"能力不支持"与"这次配额用完"。
   */
  readonly brepsBudgetHit: boolean
  /** 中性 Brep 行 JSON 的累计字节数（输出体积报告用；仅 neutral 模式非 0）。 */
  readonly brepsJsonBytes: number
  /** 成功导入的块定义数（R5）。 */
  readonly blocks: number
  /** 成功导入的块实例数（含块定义内部嵌套实例，R5）。 */
  readonly blockInstances: number
  /** 成功导入的组数（成员映射不到的对象会逐条丢弃并告警，R5）。 */
  readonly groups: number
  /** 对象/图层/文档级用户字符串总条数（R5）。 */
  readonly userStrings: number
  /** 按原始字节保留的未知类用户数据条数（R5）。 */
  readonly userDataOpaque: number
}

/** 导入结果：合法 ArchDocument v3 + 逐条可读的告警 + 统计。 */
export interface Import3dmNativeResult {
  readonly document: ArchDocument
  readonly warnings: string[]
  readonly stats: Import3dmNativeStats
}

/** 原生 sidecar 的可用性探测结果（服务端据此返回 503 + 安装说明）。 */
export interface Native3dmAvailability {
  readonly available: boolean
  /** 探测成功时的 C++ 可执行文件路径（`3dm-sidecar`）。 */
  readonly binaryPath?: string
  /** 探测成功时的解析后端；Python 未装但二进制可用时为 `native-cpp`。 */
  readonly backend?: Native3dmBackend
  /** 探测成功时的 Python 解释器路径（Python 后端或双后端都可用时给出）。 */
  readonly pythonPath?: string
  /** sidecar 脚本路径（无论是否可用都会给出，便于报错里说明）。 */
  readonly sidecarPath: string
  /** rhino3dm 版本（探测成功时）。 */
  readonly rhino3dmVersion?: string
  /** 不可用的原因（中文，可直接展示给用户）。 */
  readonly reason?: string
}

/** 错误码。调用方按 code 分支，不要匹配 message。 */
export const BIO_3DM_NATIVE_ERROR_CODES = [
  /** 找不到 Python / rhino3dm / sidecar 脚本，无法开始解析。 */
  'bio-3dm-native-unavailable',
  /** 路径不是可读的普通文件（不存在/是目录/为空）。 */
  'bio-3dm-native-invalid-path',
  /** 解释器存在但无法 spawn（权限、架构不匹配等）。 */
  'bio-3dm-native-spawn-failed',
  /** 整体超时，sidecar 已被强杀。 */
  'bio-3dm-native-timeout',
  /** 进程非零退出，且没有先给出可读的 error 行。 */
  'bio-3dm-native-exit',
  /** sidecar 主动报告的读取失败（坏文件/不支持的 3dm 版本）。 */
  'bio-3dm-native-sidecar-error',
  /** NDJSON 协议错误：坏 JSON、首行不是 header、缺 done、done 后还有记录。 */
  'bio-3dm-native-protocol',
  /** 映射出的 ArchDocument 没通过 `bio-geo` 校验。 */
  'bio-3dm-native-invalid-document',
] as const

export type Bio3dmNativeErrorCode = (typeof BIO_3DM_NATIVE_ERROR_CODES)[number]

/**
 * 原生 sidecar 错误。
 *
 * `details` 只放排障用的结构化信息（退出码、stderr 尾部、sidecar 原始 code），
 * 不进用户可见文案；message 负责可读解释。
 */
export class Bio3dmNativeError extends Error {
  readonly code: Bio3dmNativeErrorCode
  readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: Bio3dmNativeErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'Bio3dmNativeError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

/* ─────────────────────────── NDJSON 线协议 ───────────────────────────
 *
 * 首行 header（单位/图层/对象总数），之后每个可导入对象一行 object，
 * 最后一行 done（告警 + 统计）。sidecar 侧的硬失败写 error 行后以非零退出。
 *
 * 不支持的几何（Brep/块实例…）**不逐行输出**：1.73 GiB 文件里有 10 万+ 个
 * Brep，逐行会把“跳过”变成几十 MB 的噪声。sidecar 只在
 * `done.stats.skippedByKind` 里给按类型汇总的计数，Node 侧生成一条聚合 warning。
 *
 * Extrusion 是例外：它能给出轮廓 + 向量，sidecar 发 `kind:'extrusion'` 行
 * （`profile` 与曲线行同构 + `vector`/`cappedTop`/`cappedBottom`/`profileCount`），
 * Node 侧落成“轮廓曲线 + extrude-surface”。
 */

/** header 里的单条图层记录；`index` 就是数组下标，对象用 `layerIndex` 指回来。 */
export interface Native3dmLayerRecord {
  /** 3dm 图层 GUID；可能为空串（没有图层表的导出器）。 */
  readonly id?: string | null
  readonly name?: string
  readonly fullPath?: string
  /** 父图层 GUID；根图层为 null/全零。 */
  readonly parentId?: string | null
  /** `#RRGGBB`；缺省表示跟随主题。 */
  readonly color?: string | null
  readonly visible?: boolean
  readonly locked?: boolean
  /** R5：图层用户字符串（3dm ON_Layer 的 ON_UserStringList）。 */
  readonly userStrings?: Readonly<Record<string, string>>
}

/** 首行：单位、图层表、对象总数。 */
export interface Native3dmHeaderRecord {
  readonly type: 'header'
  readonly protocol?: number
  /** 单位短名（`m`/`mm`/…）；无法识别时为 `unknown`。 */
  readonly units?: string
  /** 1 个源单位 = 多少米；无法识别时为 null（调用方按米处理并告警）。 */
  readonly metersPerUnit?: number | null
  /** 3dm 对象表里的对象总数（含被跳过的 Brep）。 */
  readonly objectCount?: number
  readonly layers?: readonly Native3dmLayerRecord[]
  /** R5：文档级用户字符串（3dm document user text）。 */
  readonly userStrings?: Readonly<Record<string, string>>
  /** R5：文档级不透明用户数据（当前 sidecar 不产出，保留协议位）。 */
  readonly userData?: readonly Native3dmUserDataRecord[]
}

/**
 * 一条对象记录。
 *
 * 字段按 kind 取用；解析器只校验“当前 kind 需要的字段”，其余字段忽略。
 * 坐标一律是**文件单位**（未换算），换算发生在 Node 侧，这样 sidecar 不需要
 * 知道 ArchDocument 只支持米。
 */
export interface Native3dmObjectRecord {
  readonly type: 'object'
  /** Rhino 类型名的小写形式：point/line/polyline/arc/spline/circle/ellipse/mesh/extrusion；
   * 不支持的模块（brep/instance-reference/…）也会给出，便于聚合统计。 */
  readonly kind: string
  /** 3dm 对象 GUID；仅用于排障，ArchDocument 的 id 由计数器重新编号。 */
  readonly id?: string
  /** 1-based 对象序号，用于 warning 里的“第 N 个对象”。 */
  readonly index?: number
  /** 对象所属图层 GUID。 */
  readonly layerId?: string | null
  /** 对象所属图层下标（与 header.layers 对应；优先于 GUID）。 */
  readonly layerIndex?: number
  readonly name?: string
  /** 仅当 Rhino 颜色来源是“对象颜色”时给出。 */
  readonly color?: string | null
  readonly visible?: boolean
  readonly locked?: boolean

  /** point。 */
  readonly point?: readonly number[]
  /** line。 */
  readonly start?: readonly number[]
  readonly end?: readonly number[]
  /** polyline / spline：拟合点/控制点（文件单位）。 */
  readonly points?: readonly (readonly number[])[]
  readonly closed?: boolean
  /** arc：经过点（端点用 start/end）。 */
  readonly through?: readonly number[]
  /** circle。 */
  readonly center?: readonly number[]
  readonly normal?: readonly number[]
  readonly radius?: number
  /** ellipse（可选；旧 sidecar 不产出）：center/normal + 长短轴 + 角度。 */
  readonly majorRadius?: number
  readonly minorRadius?: number
  readonly rotation?: number
  readonly startAngle?: number
  readonly endAngle?: number
  /** mesh：扁平数组，positions 为 x,y,z 连续；indices 每 3 个一三角。 */
  readonly positions?: readonly number[]
  readonly indices?: readonly number[]
  readonly normals?: readonly number[] | null

  /**
   * instance-reference（R5）：被实例化的 3dm 块定义 guid。
   *
   * 只出现在 sidecar 的顶层/定义内 instance-reference 行；Node 侧按
   * `block-definition.id` → 文档 `blk-N` 映射，映射不到就告警跳过该实例。
   */
  readonly definitionId?: string
  /** instance-reference：4×4 变换，按 `transformOrder` 解释。 */
  readonly transform?: readonly number[]
  /** instance-reference：矩阵口径；当前 sidecar 恒为 `row-major`。 */
  readonly transformOrder?: string

  /** R5：对象用户字符串（3dm ON_UserStringList）。 */
  readonly userStrings?: Readonly<Record<string, string>>
  /** R5：不透明用户数据（未知类才有 dataBase64）。 */
  readonly userData?: readonly Native3dmUserDataRecord[]

  /**
   * extrusion：外层 3D 轮廓。字段与普通曲线行**同构**（kind + 几何字段），
   * 但没有 type/id/layerIndex：它随 extrusion 行一起出现，图层/样式用父行的。
   */
  readonly profile?: Native3dmObjectRecord
  /** extrusion：拉伸向量（文件单位，从 pathStart 指向 pathEnd）。 */
  readonly vector?: readonly number[]
  /** extrusion：顶面是否有封盖（文档 extrude-surface 不表达封盖）。 */
  readonly cappedTop?: boolean
  /** extrusion：底面是否有封盖。 */
  readonly cappedBottom?: boolean
  /** extrusion：轮廓曲线数（含内层洞；文档只导入外层，>1 时告警）。 */
  readonly profileCount?: number
}

/** done 行里的统计（sidecar 侧）。字段都可缺省，解析器按 0 兜底。 */
export interface Native3dmDoneStats {
  readonly objectCount?: number
  readonly importedObjects?: number
  readonly elapsedMs?: number
  readonly skippedByKind?: Readonly<Record<string, number>>
  readonly failedObjects?: number
  readonly layerCount?: number
  readonly unitSystem?: string
  readonly maxRssBytes?: number
  /** P362 `--breps` 的转换计数（旧 sidecar 没有这几项）。 */
  readonly brepsEmitted?: number
  readonly brepsFaces?: number
  readonly brepsLimited?: number
  readonly brepsFailed?: number
  /** R5 块/组/用户数据计数（旧 sidecar 没有这些项）。 */
  readonly blockDefinitions?: number
  readonly blockInstances?: number
  readonly groups?: number
  readonly userStrings?: number
  readonly userDataOpaque?: number
  readonly userDataUnsupported?: number
  readonly blockDefinitionsFailed?: number
}

/** R5：sidecar 输出的一条不透明用户数据。 */
export interface Native3dmUserDataRecord {
  /** 写数据的应用/插件 uuid。 */
  readonly pluginId: string
  /** 3dm 用户数据类 uuid。 */
  readonly classId?: string
  /** 类名/描述，仅排障。 */
  readonly className?: string
  /** 未知类的原始记录字节（base64）；已知类没有。 */
  readonly dataBase64?: string
  /** 原始记录写入时的 3dm archive 版本（未知类才有）。 */
  readonly archiveVersion?: number
}

/** R5：块定义记录（定义内几何复用 object 记录形状）。 */
export interface Native3dmBlockDefinitionRecord {
  readonly type: 'block-definition'
  /** 3dm 实例定义 guid；顶层/嵌套实例用 `definitionId` 指回来。 */
  readonly id?: string
  readonly index?: number
  readonly name?: string
  readonly description?: string
  readonly objectCount?: number
  readonly objects?: readonly Native3dmObjectRecord[]
  /** 定义自身的用户字符串（ON_InstanceDefinition 的 ON_UserStringList）。 */
  readonly userStrings?: Readonly<Record<string, string>>
  /** 定义内被跳过的几何（按 Rhino 类型名聚合）。 */
  readonly skippedByKind?: Readonly<Record<string, number>>
}

/** R5：组记录（成员是 3dm 对象 guid）。 */
export interface Native3dmGroupRecord {
  readonly type: 'group'
  readonly id?: string
  readonly index?: number
  readonly name?: string
  readonly memberCount?: number
  readonly memberIds?: readonly string[]
}

/** 末行：sidecar 级告警（单位识别、读对象失败等）+ 统计。 */
export interface Native3dmDoneRecord {
  readonly type: 'done'
  readonly warnings?: readonly string[]
  readonly stats?: Native3dmDoneStats
}

/** 硬失败：sidecar 已无法继续，写完本行后以非零码退出。 */
export interface Native3dmErrorRecord {
  readonly type: 'error'
  readonly code?: string
  readonly message?: string
}

/** 一行反序列化后的值（外部输入，必须当 unknown 校验）。 */
export type Native3dmRecord =
  | Native3dmHeaderRecord
  | Native3dmObjectRecord
  | Native3dmBlockDefinitionRecord
  | Native3dmGroupRecord
  | Native3dmDoneRecord
  | Native3dmErrorRecord
