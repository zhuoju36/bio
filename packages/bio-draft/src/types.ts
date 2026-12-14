/**
 * 图纸契约（L2 基础专业）。
 *
 * 定位见 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md)：
 * CAD 编辑是**基础专业**——一个有自己文档模型、零依赖、
 * 可被所有工程专业依赖的插件。
 *
 * 两条硬约束：
 *
 *  1. **不暴露第三方类型**。契约里的 `DraftEntity` 是 BiO 自己的扁平表示，
 *     不是 acadrust / cadcraft 的实体类型。换后端不应改契约。
 *  2. **图元没有专业语义**。这里只有线、圆、弧、多段线——没有梁、墙、管。
 *     "这些线怎么变成梁柱"是**专业插件**的规则，不是本契约的事。
 */

/**
 * 图元种类的**运行时清单**（与 {@link EntityKind} 同一份事实）。
 *
 * 存在的理由：后端返回的 `kind` 是文件里的字符串，契约侧需要一个"认识哪些值"的
 * 判断（不认识 → `other`）。类型与清单分开写必然漂移，所以类型由清单推导。
 */
export const DRAFT_ENTITY_KINDS = [
  'line',
  'circle',
  'arc',
  'polyline',
  'point',
  'text',
  'mtext',
  'polyline3d',
  'face3d',
  'hatch',
  'insert',
  'dimension',
  'viewport',
  'ellipse',
  'spline',
  'other',
] as const

/**
 * 图元种类。
 *
 * P6.2 新增三种**面来源**（`polyline3d` / `face3d` / `hatch`，见
 * `docs/adr/0038-surface-triangulation.md`）：它们没有二维 `points`，
 * 几何在 {@link DraftEntity.points3d} / {@link DraftEntity.loops} 上。
 *
 * P326 新增两种**曲线来源**（`ellipse` / `spline`，见 draft-rs
 * `docs/dxf-flat-contract.md`）：同样没有二维 `points`，几何在
 * {@link DraftEntity.center}… / {@link DraftEntity.controlPoints}… 上。
 *
 * > 新值是**新增枚举**，不是"改旧值的含义"：按 `kind` 分支的旧代码必须给
 * > 未知（或本次不处理的）kind 一个兜底分支，旧六种 kind 的 `points` 布局不变。
 */
export type EntityKind = (typeof DRAFT_ENTITY_KINDS)[number]

/**
 * HATCH 的一条边界环（图纸单位）：每个点是 `[x, y, z]`，**首尾不重复**。
 *
 * 环就是文件里的顺序，契约**不区分外环 / 岛**：需要内外判断时由调用方按
 * 面积或"点在多边形内"自行判定（ADR-0038：P6.2 只取第一环）。
 */
export type DraftLoop = readonly (readonly [number, number, number])[]

/**
 * 一个图元的扁平表示。
 *
 * `points` 的语义随 `kind` 变化（**旧六种 kind 的布局与语义完全不变**）：
 *
 * | kind | points | 新增可选字段 |
 * |---|---|---|
 * | `line` | `[x0, y0, x1, y1]` | `points3d`（真实 Z） |
 * | `circle` | `[cx, cy, r]` | `elevation`、`normal` |
 * | `arc` | `[cx, cy, r, startAngle, endAngle]`（弧度） | `elevation`、`normal` |
 * | `polyline` | `[x0, y0, x1, y1, …]`（顶点） | `points3d`、`elevation`、`closed`、`bulges` |
 * | `point` / `text` / `mtext` | `[x, y]`（插入点） | `points3d`（仅 `point`）、文字排版字段 |
 * | `polyline3d` | **空** | `points3d`、`closed` |
 * | `face3d` | **空** | `points3d`（3 或 4 个顶点） |
 * | `hatch` | **空** | `loops`、`arcApprox` |
 * | `ellipse` | **空** | `center`、`majorAxis`、`ratio`、`startParam`、`endParam`、`extrusion` |
 * | `spline` | **空** | `degree`、`controlPoints`、`knots`、`weights`、`fitPoints`、`closed`、`periodic`、`planar`、`extrusion` |
 * | `other` | 空 | — |
 *
 * 所有新增字段都是**可选**的：不认识它们的旧调用方直接忽略即可，行为与升级前
 * 一致（draft-rs 的兼容性原则）。
 */
export interface DraftEntity {
  readonly kind: EntityKind
  /** 原始 DXF 类型名，便于排查（`other` 时尤其有用）。 */
  readonly rawType: string
  /** 所属图层名。 */
  readonly layer: string
  /** 扁平二维坐标。 */
  readonly points: readonly number[]
  /** 文字内容（`text` / `mtext`；`mtext` 的段落标记已转成换行）。 */
  readonly text?: string
  /**
   * 扁平三维坐标 `[x0, y0, z0, …]`（图纸单位）。
   *
   * 有真实 Z 的图元（三维图）用它；二维图纸里全 0，此时数值与 `points` 一致。
   * `line` / `point` / `polyline` / `polyline3d` / `face3d` 可能出现。
   */
  readonly points3d?: readonly number[]
  /**
   * HATCH 的边界环（仅 `hatch`），按**文件顺序**排列，含 islands。
   *
   * 每个环是 `[x, y, z]` 的序列，**首尾不重复**（闭合性由首尾隐含）。
   * 契约不判定外环 / 岛——P6.2 只取第一环，多环整图元跳过（带洞区域归 P6.3）。
   */
  readonly loops?: readonly DraftLoop[]
  /** 多段线 / 样条是否闭合（`polyline` / `polyline3d` / `spline`；恒写，不靠调用方推断）。 */
  readonly closed?: boolean
  /** OCS 平面的 Z（`circle` / `arc` 的圆心 z、`polyline` 的标高）。 */
  readonly elevation?: number
  /** 每个顶点的 bulge（仅 `polyline`）；全 0 时省略。 */
  readonly bulges?: readonly number[]
  /** 挤出方向（`circle` / `arc`）；缺省 `(0,0,1)` 时省略。 */
  readonly normal?: readonly [number, number, number]
  /**
   * HATCH 边界里含有非直线段（弧 / 椭圆 / bulge / 样条），已按弦或拟合点离散。
   *
   * 它只表示"这里的坐标是近似"，**不**表示离散精度可调：弦步长固定 10°。
   */
  readonly arcApprox?: true

  // ── 椭圆 / 样条（P326） ──────────────────────────────────────
  /*
   * 两种新 kind 都没有 `points`：几何字段全部是新增的可选字段，旧调用方忽略
   * 即可。单位都是**图纸单位**（不是米），坐标系是 DXF 的 WCS（与 draft-rs
   * `docs/dxf-flat-contract.md` 的 P326 节逐字段对应）。
   */
  /** `ellipse` 中心 `[x,y,z]`（WCS，图纸单位）。 */
  readonly center?: readonly [number, number, number]
  /** `ellipse` 长轴端点**相对中心**的向量 `[x,y,z]`（WCS，DXF 语义）。 */
  readonly majorAxis?: readonly [number, number, number]
  /** `ellipse` 短轴 / 长轴比（`0 < ratio ≤ 1`）。 */
  readonly ratio?: number
  /** `ellipse` 起始参数角（弧度，DXF **参数角**，不是几何极角）。 */
  readonly startParam?: number
  /** `ellipse` 终止参数角（弧度；整椭圆是 `2π`）。 */
  readonly endParam?: number
  /** `ellipse` / `spline` 的挤出方向（OCS 法向）；缺省 `(0,0,1)` 时省略。 */
  readonly extrusion?: readonly [number, number, number]
  /** `spline` 的次数（DXF 组码 71，原样转达，不 clamp）。 */
  readonly degree?: number
  /** `spline` 控制点：扁平 `[x0,y0,z0,…]`（WCS，图纸单位）。 */
  readonly controlPoints?: readonly number[]
  /** `spline` 节点向量（DXF 原始扁平节点，**重复节点原样保留**）。 */
  readonly knots?: readonly number[]
  /** `spline` 权值（长度 = 控制点数；非有理样条由后端补全 `1`）。 */
  readonly weights?: readonly number[]
  /** `spline` 拟合点：扁平 `[x0,y0,z0,…]`（WCS）；没有时省略。 */
  readonly fitPoints?: readonly number[]
  /** `spline` 是否周期（DXF 组码 70 bit 1；不重新推断）。 */
  readonly periodic?: boolean
  /** `spline` 是否平面（DXF 组码 70 bit 3；DWG 来源可能为 `false`）。 */
  readonly planar?: boolean

  // ── 块 / 布局 / 标注 / 视口（P317） ─────────────────────────
  /** 所属布局名（仅图纸空间图元）；缺省 = 模型空间。 */
  readonly layout?: string
  /** `insert` 引用的块名。 */
  readonly blockName?: string
  /** `insert` 的 X/Y/Z 比例；全 1 时省略。 */
  readonly scale?: readonly [number, number, number]
  /** `insert` 的旋转角（弧度）/ `dimension` 的尺寸线方向 / 文字旋转角。 */
  readonly rotation?: number
  /** `insert` 的块属性（ATTRIB）。 */
  readonly attributes?: readonly DraftAttribute[]
  /** `dimension` 的子类型（P317 只保证线性 / 对齐）。 */
  readonly dimType?: DraftDimensionType
  /** `dimension` 的文字中点（WCS）。 */
  readonly textPoint?: readonly [number, number, number]
  /** `dimension` 的实测值（DXF 组码 42）。 */
  readonly measurement?: number
  /** `dimension` 的标注样式名 / `text` / `mtext` 的文字样式名。 */
  readonly style?: string
  /** 文字高度（图纸单位，DXF 组码 40）：`text` / `mtext`；缺省时渲染方按样式高度。 */
  readonly textHeight?: number
  /**
   * 宽高比：`text` 自己的（DXF 组码 41）。
   *
   * `mtext` 没有逐图元的宽高比，这个值是**文字样式的**（只读派生值）；
   * 改它不会写回 MTEXT 实体本身（要改请改文字样式）。
   */
  readonly widthFactor?: number
  /** 文字倾斜角（弧度，DXF 组码 50/51 以度存储）；缺省 0。 */
  readonly oblique?: number
  /** `dimension` / `mtext` 的附着点（1–9）。 */
  readonly attachment?: number
  /** `dimension` 的文字旋转角（弧度）。 */
  readonly textRotation?: number
  /**
   * `text` 的水平对齐（DXF 组码 72）：0 左 / 1 中 / 2 右 / 3 对齐 / 4 中间 / 5 适应。
   *
   * 0 是 DXF 的缺省值，但契约**恒写**（后端读出来就给），调用方不必推断。
   */
  readonly halign?: number
  /** `text` 的垂直对齐（DXF 组码 73）：0 基线 / 1 底 / 2 中 / 3 顶。 */
  readonly valign?: number
  /**
   * `text` 的对齐点（DXF 组码 11/21/31，WCS）。
   *
   * `alignmentPoint` **优先于插入点**（`points`）作为绘制锚点；文件里没有
   * 11 组码时后端填插入点，因此它出现时一定可用。
   */
  readonly alignmentPoint?: readonly [number, number, number]
  /** `mtext` 的行距因子（DXF 组码 44）；缺省 1。 */
  readonly lineSpacing?: number
  /** `mtext` 的绘制方向（DXF 组码 72）：1 左→右 / 3 上→下 / 5 随样式。 */
  readonly direction?: number
  /** `viewport` 的纸面宽 / `mtext` 的参考宽度（图纸单位）。 */
  readonly width?: number
  readonly height?: number
  /** `viewport` 的模型视图中心。 */
  readonly viewCenter?: readonly [number, number]
  /** `viewport` 的模型可见高度（模型单位）。 */
  readonly viewHeight?: number
  /** `viewport` 的 DXF 视口编号（≥2；1 是纸框，不出现）。 */
  readonly viewportId?: number
  /** `viewport` 是否被锁定。 */
  readonly locked?: boolean
}

/** 块属性（INSERT 上的 ATTRIB）。 */
export interface DraftAttribute {
  readonly tag: string
  readonly value: string
}

/**
 * DIMENSION 的子类型。
 *
 * P317 只保证 `linear` 与 `aligned`：其它子类型（半径 / 直径 / 角度 / 坐标 /
 * 弧长）读入时归 `other` 并计入 `skipped`，写出会显式报错。
 */
export type DraftDimensionType = 'linear' | 'aligned'

/**
 * 块定义（DXF BLOCKS 段的一个 BLOCK…ENDBLK）。
 *
 * `entities` 与顶层图元同构，但**只属于这个块**：它们不参与模型空间渲染，
 * 只有被 `insert` 引用时才显示。
 */
export interface DraftBlock {
  readonly name: string
  /** 插入基点 `[x, y, z]`。 */
  readonly basePoint: readonly [number, number, number]
  readonly description?: string
  /** 匿名块（`*D1` / `*U2` 等，通常由标注/填充生成）；UI 不应列它。 */
  readonly anonymous?: boolean
  readonly entities: readonly DraftEntity[]
}

/** 图纸空间布局（DXF LAYOUT；不含 `Model`）。 */
export interface DraftLayout {
  readonly name: string
  readonly tabOrder: number
  /** 纸张宽度（mm，来自 PlotSettings）；未知为 0。 */
  readonly paperWidth: number
  /** 纸张高度（mm）；未知为 0。 */
  readonly paperHeight: number
  readonly flags?: number
  readonly plotRotation?: number
}

/**
 * 外部参照（带 xref 标志的块记录 + 指向它的第一个 INSERT 的变换）。
 *
 * 参照内容不在本文件里：调用方按 `path` 另行读取。写入只登记参照表，
 * 不把被参照文件的图元合并进来（那等于"绑定"）。
 */
export interface DraftXref {
  /** 块记录名（也是参照名） */
  readonly name: string
  /** 参照文件路径（DXF 组码 1） */
  readonly path: string
  readonly insertPoint?: readonly [number, number, number]
  readonly scale?: readonly [number, number, number]
  readonly rotation?: number
  readonly overlay?: boolean
  readonly unloaded?: boolean
}

/**
 * 命名编组（DXF ACAD_GROUP 字典）。
 *
 * `entities` 是**顶层图元数组的下标**（0 起），不是 DXF 句柄：句柄在写出时
 * 会重新分配，下标在"读入 → 写出 → 再读入"里稳定。
 */
export interface DraftGroup {
  readonly name: string
  readonly description?: string
  readonly unselectable?: boolean
  readonly entities: readonly number[]
}

/**
 * 图层颜色（P325）。
 *
 * 以前图层在契约里只有名字，于是 2D 的"图层颜色"只能做成**会话级显示覆盖**
 * （刷新即丢、存盘不保留）。颜色其实是图纸数据的一部分：同事打开同一张图
 * 应看到同一套图层色。这里把颜色并入文档契约。
 *
 * `rgb` 是唯一格式 `#rrggbb`（小写）。`aci` 只在源头是 DXF 索引色（组码 62）
 * 时出现，写出时优先按它还原——索引色跟随 CAD 配色表，与真彩色不是一回事。
 */
export interface DraftLayerColor {
  /** 图层名（与 `DraftDocument.layers` 里的名字一致） */
  readonly name: string
  /** 显示色 `#rrggbb`（小写） */
  readonly rgb: string
  /** DXF 索引色（1–255）；真彩色时没有 */
  readonly aci?: number
}

/** 二维包围盒。 */
export interface DraftBBox {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/**
 * 标注样式（对应 DXF DIMSTYLE）。
 *
 * 只收界面与渲染真正用到的参数。DIMSTYLE 里还有公差、换算单位、箭头块等
 * 几十个字段，本契约**不假装支持**：它们既不进模型，也没有对应界面。
 *
 * 单位都是图纸单位（与 `DraftEntity.points` 同一坐标系）；`scale` 是
 * AutoCAD 的 DIMSCALE（总比例），渲染时尺寸 = 参数 × `scale`。
 */
export interface DraftDimStyle {
  /** 样式名（DXF 表名不区分大小写，但保留原名的大小写） */
  readonly name: string
  /** 标注文字高度（DIMTXT） */
  readonly textHeight: number
  /** 箭头大小（DIMASZ） */
  readonly arrowSize: number
  /** 尺寸界线相对尺寸界线原点的偏移（DIMEXO） */
  readonly extensionOffset: number
  /** 尺寸界线超出尺寸线的长度（DIMEXE） */
  readonly extensionExtend: number
  /** 尺寸线与文字之间的间隙（DIMGAP） */
  readonly dimLineGap: number
  /** 线性标注小数位（0–6，DIMDEC） */
  readonly precision: number
  /** 标注总比例（DIMSCALE），> 0 */
  readonly scale: number
  /** 标注文字使用的文字样式名（DIMTXSTY） */
  readonly textStyle: string
  /**
   * 标注颜色 `#rrggbb`（DIMCLRD）。
   *
   * DXF 的 DIMSTYLE 只存 ACAD 索引色：写回时取**最接近**的索引色，因此
   * 重新打开后颜色可能略有偏差（不是静默丢弃，但也不是真彩色）。
   */
  readonly color?: string
}

/**
 * 文字样式（对应 DXF STYLE）。
 *
 * **没有颜色字段**：DXF 的 STYLE 表不存颜色，文字颜色来自图元/图层。
 * 这里不提供写不进文件的参数，避免"改了却静默丢失"。
 */
export interface DraftTextStyle {
  /** 样式名 */
  readonly name: string
  /**
   * 字体族（对应 DXF 主字体文件名，组码 3）。
   *
   * 可以是 SHX 名（`txt`）或字体文件名（`simsun.ttf`）；浏览器渲染时按
   * 系统已安装字体匹配，缺字体则回退到系统默认字体（不阻塞打开）。
   */
  readonly fontFamily: string
  /** 大字体文件名（组码 4，中文图纸常见 `bigfont.shx`） */
  readonly bigFont?: string
  /** 固定文字高度（0 = 可变，由文字图元自己的高度决定） */
  readonly height: number
  /** 宽高比（组码 41），> 0 */
  readonly widthFactor: number
  /** 倾斜角（弧度；DXF 组码 50 以度存储） */
  readonly oblique: number
}

/** 内置标注样式 `Standard`（与 AutoCAD 的 DXF 缺省一致）。 */
export const STANDARD_DIM_STYLE: DraftDimStyle = Object.freeze({
  name: 'Standard',
  textHeight: 2.5,
  arrowSize: 2.5,
  extensionOffset: 0.625,
  extensionExtend: 1.25,
  dimLineGap: 0.625,
  precision: 2,
  scale: 1,
  textStyle: 'Standard',
})

/** 内置文字样式 `Standard`（字体族 `txt`，高度为可变）。 */
export const STANDARD_TEXT_STYLE: DraftTextStyle = Object.freeze({
  name: 'Standard',
  fontFamily: 'txt',
  height: 0,
  widthFactor: 1,
  oblique: 0,
})

/**
 * 保存时发现并回退的样式引用（悬空 style 名）。
 *
 * `message` 是给人看的中文；保存接口把它作为 warning 返回，界面据此提示，
 * **不静默**把实体改成 Standard。
 */
export interface DraftStyleWarning {
  /**
   * `dimension` / `text` / `mtext`：图元引用了不存在的样式；
   * `dimension-style`：标注样式引用了不存在的文字样式（DIMTXSTY）。
   */
  readonly kind: 'dimension' | 'text' | 'mtext' | 'dimension-style'
  /** 悬空样式名（文件里引用的那个） */
  readonly style: string
  /** 回退后的样式名（恒为 `Standard`） */
  readonly fallback: string
  /** 图元在本次输入里的位置（顶层下标；块内图元时为 `块名#序号`） */
  readonly where: string
  /** 可读说明 */
  readonly message: string
}


/** 图元查询条件。全部为 AND 语义。 */
export interface DraftQuery {
  /** 限定图层（精确匹配）。 */
  readonly layers?: readonly string[]
  /** 限定种类。 */
  readonly kinds?: readonly EntityKind[]
  /** 限定包围盒（只做粗筛，用图元的坐标范围判断相交）。 */
  readonly bbox?: DraftBBox
}

/**
 * 只读图纸文档。
 *
 * **只读**是刻意的：编辑能力（选择集、命令、撤销）属于**编辑引擎**，
 * 不属于"读一张图"这件事。V0 先冻结只读契约，编辑随后在它之上叠加。
 */
export interface DraftDocument {
  /** 实际解析出的格式。 */
  readonly format: 'dxf' | 'dwg'
  /** 图层名（按文件顺序）。 */
  readonly layers: readonly string[]
  /**
   * 图层颜色（P325）；没有颜色的图层不出现（UI 用默认色板）。
   *
   * 与 `layers` 并行而不是把 `layers` 改成对象：既有调用方（AI 工具、导入
   * 预览、DXF 导出）都按 `string[]` 消费图层名，改形状会把影响面扩大到
   * 每个消费者；颜色是**新增能力**，用新增字段表达。
   */
  readonly layerColors: readonly DraftLayerColor[]
  /** 二维包围盒；无图元时为 `null`。 */
  readonly bbox: DraftBBox | null
  /**
   * 后端无法处理的图元数。
   *
   * **必须如实暴露**——静默丢弃会让用户以为"图读全了"，
   * 而实际上少了东西。这与导入 IFC 时报告 `dropped` 是同一条原则。
   */
  readonly skipped: number
  /**
   * 图纸的**长度单位**（DXF `$INSUNITS`，原始枚举值）。
   *
   * 只在文件真的写了该变量且不为 0（"无单位"）时出现——0 与缺失同义，
   * 因为"无单位"必须由用户显式选，不能猜（ADR-0038）。
   * 6 = m、4 = mm、5 = cm、1 = in、2 = ft……完整映射由导入规则负责，
   * **契约不做映射**：它只如实转达文件里的数。
   */
  readonly insunits?: number
  /** 块定义（BLOCKS）；没有时为 `[]`。 */
  readonly blocks: readonly DraftBlock[]
  /** 图纸空间布局（不含 `Model`）；没有时为 `[]`。 */
  readonly layouts: readonly DraftLayout[]
  /** 外部参照表；没有时为 `[]`。 */
  readonly xrefs: readonly DraftXref[]
  /** 命名编组；没有时为 `[]`。 */
  readonly groups: readonly DraftGroup[]
  /**
   * 标注样式表；至少含内置 `Standard`（旧图没有 DIMSTYLE 表时由契补充）。
   */
  readonly dimStyles: readonly DraftDimStyle[]
  /** 文字样式表；至少含内置 `Standard`。 */
  readonly textStyles: readonly DraftTextStyle[]
  /** 当前标注样式名（`$DIMSTYLE`）；缺失/悬空时回退 `Standard`。 */
  readonly dimStyleCurrent: string
  /** 当前文字样式名（`$TEXTSTYLE`）；缺失/悬空时回退 `Standard`。 */
  readonly textStyleCurrent: string
  /** 按条件取图元。 */
  entities(query?: DraftQuery): readonly DraftEntity[]
}

/**
 * 读取后端。
 *
 * 这是一个 **SPI**：具体实现可以是 Rust→WASM（acadrust）、Node 原生、
 * 或测试用的内存实现。契约只要求它能读字节、给出扁平图元。
 */
export interface DraftBackend {
  /** 后端标识，写进溯源。 */
  readonly name: string
  /** 后端版本。 */
  readonly version: string
  /**
   * 读取图纸，返回**本契约约定的**扁平 JSON。
   *
   * 之所以是 JSON 而不是 TypedArray：最小实现阶段图元种类多、字段差异大，
   * JSON 接线成本最低。契约稳定后换编码不改接口形状。
   */
  read(bytes: Uint8Array, format: 'auto' | 'dxf' | 'dwg'): string
  /**
   * 把扁平 JSON 写成图纸字节。
   *
   * **未支持的图元类型必须抛错，不能静默丢弃。**
   * 静默丢图元比报错危险得多——用户会以为保存成功，实际少了东西。
   */
  write(json: string, format: 'dxf'): Uint8Array
}

/** 写图纸的输入。 */
export interface DraftSaveInput {
  /** 图层名。 */
  readonly layers: readonly string[]
  /** 图层颜色（P325）；缺省时图层按后端默认色写出。 */
  readonly layerColors?: readonly DraftLayerColor[]
  /** 要写出的图元。 */
  readonly entities: readonly DraftEntity[]
  /**
   * 图纸长度单位（DXF `$INSUNITS`，原始枚举值 0..20；0 = 无单位）。
   *
   * 缺省 = 不写该变量。它只是**解释语义**：写回时原样写入，**不缩放任何图元**。
   */
  readonly insunits?: number
  /** 块定义；缺省不写。 */
  readonly blocks?: readonly DraftBlock[]
  /** 布局；缺省时只写模型空间（后端会保留默认布局）。 */
  readonly layouts?: readonly DraftLayout[]
  /** 外部参照表；缺省不写。 */
  readonly xrefs?: readonly DraftXref[]
  /** 命名编组；成员是 `entities` 的下标。 */
  readonly groups?: readonly DraftGroup[]
  /** 标注样式表；缺省写内置 `Standard`。 */
  readonly dimStyles?: readonly DraftDimStyle[]
  /** 文字样式表；缺省写内置 `Standard`。 */
  readonly textStyles?: readonly DraftTextStyle[]
  /** 当前标注样式名；缺省 `Standard`（必须在 `dimStyles` 里）。 */
  readonly dimStyleCurrent?: string
  /** 当前文字样式名；缺省 `Standard`（必须在 `textStyles` 里）。 */
  readonly textStyleCurrent?: string
}

/** 图纸服务（挂到 `ctx.draft`）。 */
export interface DraftService {
  readonly backend: string
  readonly version: string
  /** 打开一张图纸。 */
  open(bytes: Uint8Array, format?: 'auto' | 'dxf' | 'dwg'): Promise<DraftDocument>
  /**
   * 存回图纸。v0 只保证 DXF（DWG 写出后置，见 ADR-0010 的阶段 S5）。
   */
  save(input: DraftSaveInput, format?: 'dxf'): Promise<Uint8Array>
}

/** 图纸服务占用的 ctx 槽位名。 */
export const DRAFT_SERVICE_SLOT = 'draft'

// ───────────────────────────── 几何运算 ─────────────────────────────

/**
 * 二维点。
 *
 * 几何运算的输入输出用它，而不是扁平数组——求交/切分的接口里
 * "一对坐标"是个语义单位，用 `{ x, y }` 比 `[x, y]` 更难接错。
 */
export interface DraftPoint {
  readonly x: number
  readonly y: number
}

/**
 * 参与几何运算的图元：扁平图元 + id。
 *
 * id 由调用方给（编辑器里就是图元 id），运算结果用它指回原图元；
 * 契约不规定 id 怎么分配。
 */
export interface DraftGeometryEntity extends DraftEntity {
  readonly id: number
}

/** 一对图元的交点。 */
export interface DraftIntersection {
  readonly x: number
  readonly y: number
  /** 参与求交的第一个图元 id */
  readonly a: number
  /** 参与求交的第二个图元 id */
  readonly b: number
}

/** 批量求交的结果。 */
export interface DraftIntersectionResult {
  /** 全部交点（两两求交，跨图元对不去重） */
  readonly points: readonly DraftIntersection[]
  /** 包围盒剪枝之后**实际做了精确求交**的图元对数 */
  readonly testedPairs: number
  /** 没有可求交几何的图元数（点、文字等） */
  readonly skipped: number
}

/** 切分产出的一段图元。 */
export interface DraftPiece {
  readonly kind: EntityKind
  readonly layer: string
  readonly points: readonly number[]
  /**
   * 场景会话分配的新图元 id（≥ 1e9）。
   *
   * 无状态通道不填，由编辑器自己分配；场景通道必须采用它，
   * 客户端与服务端的图元集合才能保持一致。
   */
  readonly id?: number
}

/** 一个图元被切开的结果。 */
export interface DraftSplit {
  readonly sourceId: number
  readonly pieces: readonly DraftPiece[]
}

/** 批量切分的结果。 */
export interface DraftSplitResult {
  /** 只含**真的被切开**的图元；没切开的图元不出现 */
  readonly splits: readonly DraftSplit[]
  /** 没被切成（切点不在其上 / 图元不可切）的图元数 */
  readonly skipped: number
}

/** 求交并切分的结果（组合命令）。 */
export interface DraftBreakResult extends DraftSplitResult {
  /** 找到的交点数（**去重后**；三条线交于一点只算一个） */
  readonly intersections: number
}

/**
 * 几何运算后端（SPI）。
 *
 * 实现可以是 Rust→WASM（`draft-geom`）、Node 原生或测试替身。
 * 与 {@link DraftBackend} 分开：格式解析要用 acadrust（wasm 3.7 MB），
 * 几何内核只依赖 serde（wasm 196 KB），两者编译成本差两个数量级。
 */
export interface DraftGeomBackend {
  /** 后端标识（写进溯源）。 */
  readonly name: string
  readonly version: string
  /** 批量求交：`n` 个图元两两求交。 */
  intersections(entities: readonly DraftGeometryEntity[]): DraftIntersectionResult
  /**
   * 按点批量切分：把图元在给定点处切开，**不删材料**。
   *
   * `tolerance` 是"点落在图元上"的判定半径（世界坐标），默认 1e-6。
   */
  splitAtPoints(
    entities: readonly DraftGeometryEntity[],
    points: readonly DraftPoint[],
    tolerance?: number,
  ): DraftSplitResult
  /**
   * 批量修剪：剪掉每个目标图元**两端伸出边界**的部分。
   *
   * 只保留最外侧两个交点之间的那一段；交点少于两个（含端点上的交点）
   * 时该图元计入 `skipped`——只切一刀时"该留哪边"没有唯一答案。
   */
  trimOuter(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  /**
   * 批量延伸：把每个目标图元的**两端**都延伸到最近的边界。
   *
   * 没有边界的端保持不动；两端都没有边界时计入 `skipped`。
   * 圆是闭合图元，没有端点，跳过。
   */
  extendEnds(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  /**
   * 求交 + 在交点处切分（一次调用）。
   *
   * 语义等价于"先求交、再按点切分"，但省掉一整趟实体序列化：
   * 客户端不必把同一批图元发两遍，交点也不必经过 JSON。
   */
  breakAtIntersections(entities: readonly DraftGeometryEntity[]): DraftBreakResult
  /**
   * 求交 + 切分，**列式二进制**进出（格式见 draft-rs 的 `parcel.rs`）。
   *
   * 调用方（浏览器）负责编码图元与解码结果；服务端只把它原样转给 wasm，
   * 不做任何解析——这正是这条通道省下来的时间。
   */
  breakAtIntersectionsBytes(parcel: Uint8Array): Uint8Array
  /**
   * 建立场景会话：图元留在内核内存里，后续调用只传句柄。
   *
   * `parcel` 是列式二进制图元（由调用方编码）；返回的句柄由调用方负责释放。
   */
  createScene(parcel: Uint8Array): number
  /** 释放场景；返回是否真的存在过。 */
  dropScene(handle: number): boolean
  /** 在场景上求交 + 切分（返回 DGR1 字节）。 */
  sceneBreakAtIntersections(handle: number): Uint8Array
  /** 在场景上批量修剪（返回 DGS1 字节）。 */
  sceneTrimOuter(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array
  /** 在场景上批量延伸（返回 DGS1 字节）。 */
  sceneExtendEnds(
    handle: number,
    targetIds: readonly number[],
    boundaryIds: readonly number[],
  ): Uint8Array
}
