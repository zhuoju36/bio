/**
 * `opencascade.js@1.1.1` 的 Node 装载器。
 *
 * ## 为什么需要这一层
 *
 * 包里的 `dist/opencascade.wasm.js` 同时有：
 * - `export default opencascade;`（ESM 语法）
 * - `__dirname` 分支与顶层 `run()`（CJS/浏览器脚本形态）
 *
 * Node 24 对这种"像 ESM 又像 CJS"的 `.js` 会报
 * `ERR_AMBIGUOUS_MODULE_SYNTAX`。**不能改包源码**（node_modules 会被重装），
 * 所以这里把 dist JS 复制成一个临时 `.cjs`，把唯一一行默认导出换成
 * `module.exports = opencascade;`，再用 `createRequire` 加载。
 *
 * ## 为什么传 wasmBinary
 *
 * Node 下 `locateFile` 会走 `fetch`/`import.meta.url` 路径，容易在 worker 里
 * 找不到文件。直接把 48–66 MB 的 wasm 读成 Buffer 传给 Emscripten 最稳；
 * 代价是启动时多一次 66 MB 读盘（实测 ~50 ms，远小于 wasm 编译）。
 *
 * ## 文件系统
 *
 * 该构建的 Emscripten FS 是 MEMFS（**不是**宿主 FS）。OCCT 的 STEP/IGES/BREP
 * 读写只认**相对路径**（带前导 `/` 的绝对路径在这个绑定里会写到奇怪的名字，
 * 实测过），所以 `IO` 一律用唯一的相对文件名，并在 `finally` 里 unlink。
 */

import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { solidError } from '@building-in-one/bio-solid'

/** embind 对象的最小公共面：所有句柄都能 delete。 */
export interface OcctDeletable {
  delete(): void
}

/** embind 枚举值（`TopAbs_ShapeEnum.TopAbs_FACE` → `{ value: 4 }`）。 */
export interface OcctEnumValue {
  readonly value: number
}

/** `TopoDS_Shape`。 */
export interface OcctShape extends OcctDeletable {
  IsNull(): boolean
  ShapeType(): OcctEnumValue
  Orientation_1(): OcctEnumValue
  IsSame(other: OcctShape): boolean
  /** `TopoDS_Shape.Reverse()`：翻转朝向（不改坐标），用于曲面方向翻转。 */
  Reverse(): void
}

/**
 * embind 的 `TopoDS_Face` / `TopoDS_Wire` / `TopoDS_Edge` / `TopoDS_Vertex`。
 *
 * 运行时有**类型检查**：`BRep_Tool.Triangulation` 只认 `TopoDS_Face` 实例，
 * `BRepBuilderAPI_MakeFace_15` 只认 `TopoDS_Wire` 实例；传基类 `TopoDS_Shape`
 * 会抛 BindingError。类型层它们有相同的成员，所以用别名区分"这里是哪种 shape"，
 * 调用点必须来自对应的 cast 方法（`TopoDS.Face_1` / `MakePolygon.Wire()`）。
 */
export type OcctFace = OcctShape
/** 见 {@link OcctFace}。 */
export type OcctWire = OcctShape
/** 见 {@link OcctFace}。 */
export type OcctEdge = OcctShape
/** 见 {@link OcctFace}。 */
export type OcctVertex = OcctShape

/** `gp_Pnt`。 */
export interface OcctPoint extends OcctDeletable {
  X(): number
  Y(): number
  Z(): number
  Transformed(trsf: OcctTrsf): OcctPoint
}

/** `gp_Vec`。 */
export interface OcctVector extends OcctDeletable {
  X(): number
  Y(): number
  Z(): number
}

/** `gp_Dir`。 */
export interface OcctDirection extends OcctDeletable {
  X(): number
  Y(): number
  Z(): number
}

/** `gp_Ax1`。 */
export interface OcctAxis extends OcctDeletable {}

/** `gp_Ax2`：曲线平面（原点 + 法向 + X 方向）。 */
export interface OcctAxis2 extends OcctDeletable {
  Location(): OcctPoint
  Direction(): OcctDirection
  XDirection(): OcctDirection
}

/**
 * `Geom_Curve` 的普通对象面（`Handle_Geom_Curve::get()` 的返回值）。
 *
 * embind 把句柄与几何对象分成两个类型：句柄有 `get()`/`IsNull()`，
 * 几何对象才有 `FirstParameter` / `LastParameter` / `Value`。
 */
export interface OcctGeometryCurve extends OcctDeletable {
  FirstParameter(): number
  LastParameter(): number
  Value(parameter: number): OcctPoint
}

/** `Handle_Geom_Curve`（智能指针包装；`get()` 返回不拥有的裸对象）。 */
export interface OcctCurveHandle extends OcctDeletable {
  IsNull(): boolean
  operator_bool(): boolean
  get(): OcctGeometryCurve
}

/** `GC_MakeCircle` 的 `Value()`：返回 `Handle_Geom_Circle`。 */
export interface OcctCurveMaker extends OcctDeletable {
  IsDone(): boolean
  Value(): OcctCurveHandle
}

/** `TColgp_Array1OfPnt`（拟合点/控制点数组；`_2` = `(Lower, Upper)`）。 */
export interface OcctPntArray extends OcctDeletable {
  SetValue(index: number, point: OcctPoint): void
  Value(index: number): OcctPoint
  Length(): number
  Upper(): number
}

/** `TColStd_Array1OfReal`（knots / weights；`_2` = `(Lower, Upper)`）。 */
export interface OcctRealArray extends OcctDeletable {
  SetValue(index: number, value: number): void
  Value(index: number): number
  Length(): number
  Upper(): number
}

/** `TColStd_Array1OfInteger`（节点重数；`_2` = `(Lower, Upper)`）。 */
export interface OcctIntegerArray extends OcctDeletable {
  SetValue(index: number, value: number): void
  Value(index: number): number
  Length(): number
  Upper(): number
}

/**
 * `GeomAPI_PointsToBSpline`（拟合点 → B 样条）。
 *
 * 结果方法是 `Curve()`（不是 `Value()`）；返回 `Handle_Geom_BSplineCurve`，
 * 必须再经 `Handle_Geom_Curve_2(raw)` 上转成 `Handle_Geom_Curve` 才能建边
 * （直接把手柄传给 `MakeEdge_24` 会报 BindingError）。
 */
export interface OcctSplineMaker extends OcctDeletable {
  IsDone(): boolean
  Curve(): OcctCurveHandle
}

/**
 * `Geom_BSplineCurve` 独有的周期化与控制点读取方法。
 *
 * 只有 B 样条有 `SetPeriodic()`；在圆/椭圆裸对象上调会抛 BindingError，
 * 所以单独用这个子类型而不是塞进 {@link OcctGeometryCurve}。
 *
 * ## 读控制点必须用 `_1`（输出参数）重载
 *
 * spike 实测（opencascade.js@1.1.1，1/4 圆有理二次）：
 * - `Poles_2()` / `Knots_2()` / `Multiplicities_2()` 是**副本**：
 *   在返回的数组上 `SetValue` 不影响曲线，`delete()` 后长度也不变；
 * - `Weights_2()` 是 `const TColStd_Array1OfReal&` 的**引用包装**：
 *   对它 `SetValue` 会抛 `BindingError`，`delete()` 之后同一条曲线的长度
 *   实测从 π/2（1.5707966）掉到 ~0——内部权值表被释放了。所以**绝不能删**
 *   `Weights_2()`；
 * - 四个 `_1` 重载都是"填调用方数组"的形式，没有别名/所有权问题，
 *   读控制点一律走 `_1`（数组由调用方按 `NbPoles/NbKnots` 分配，负责 delete）。
 *
 * 即便 `Poles_2()` 是副本也不能拿它原地改曲线（改副本不影响曲线），
 * 重建必须像 `solid-worker.ts` 那样用副本数组构造新 `Geom_BSplineCurve`。
 */
export interface OcctBSplineCurve extends OcctGeometryCurve {
  SetPeriodic(): void
  Degree(): number
  IsRational(): boolean
  IsPeriodic(): boolean
  NbPoles(): number
  NbKnots(): number
  /**
   * 在参数 `u` 处插入节点（P218）。**spike 实测 4 参，没有默认值**：
   * `(u, m, parametricTolerance, add)`（对应 OCCT 头文件的
   * `(U, M=1, ParametricTolerance=0.0, Add=true)`，本构建必须给全 4 个）。
   * `add=true` 时落在已有节点上会增加该节点重数；插入不改变曲线几何。
   */
  InsertKnot(u: number, m: number, parametricTolerance: number, add: boolean): void
  /**
   * 删除节点的重数（P218）。**spike 实测 3 参**：`(index, m, tolerance)`。
   *
   * 关键语义（OCCT 7.6 `Geom_BSplineCurve::RemoveKnot`，与直觉不同）：
   * `m` 是**删除后保留的重数**，不是删除次数；`m=0` 表示整个节点移除。
   * 因此"重数减 1"要传 `mults[index]-1`，传 `mults[index]` 会让 OCCT 直接
   * 返回 `true` 但不改曲线（spike 实测的坑）。返回 `false` 表示无法在
   * tolerance 内保形删除。
   */
  RemoveKnot(index: number, m: number, tolerance: number): boolean
  /**
   * 参数区间内第一个/最后一个 distinct 节点的下标（1 基）。
   *
   * 非 clamped 曲线在节点数组两端还有辅助节点（`knots[0]` / `knots[last]`
   * 之外的部分不在 `[FirstParameter, LastParameter]` 上）；这两个方法给出
   * 合法节点编辑范围，不能只按 `NbKnots` 判断首尾。
   */
  FirstUKnotIndex(): number
  LastUKnotIndex(): number
  /** 输出参数重载：用曲线的极点填 `poles`（长度必须 = NbPoles）。 */
  Poles_1(poles: OcctPntArray): void
  /** 输出参数重载：用曲线的节点填 `knots`（长度必须 = NbKnots）。 */
  Knots_1(knots: OcctRealArray): void
  /** 输出参数重载：用曲线的节点重数填 `multiplicities`（长度必须 = NbKnots）。 */
  Multiplicities_1(multiplicities: OcctIntegerArray): void
  /** 输出参数重载：用曲线的权值填 `weights`（长度必须 = NbPoles，且曲线有理）。 */
  Weights_1(weights: OcctRealArray): void
}

/** `GeomAPI_ProjectPointOnCurve`。 */
export interface OcctProjector extends OcctDeletable {
  NbPoints(): number
  LowerDistance(): number
  LowerDistanceParameter(): number
  NearestPoint(): OcctPoint
}

/** `gp_Trsf`。 */
export interface OcctTrsf extends OcctDeletable {
  SetScaleFactor(factor: number): void
  SetRotation_1(axis: OcctAxis, angle: number): void
  SetTranslation_1(vector: OcctVector): void
  SetTranslationPart(vector: OcctVector): void
  Multiply(other: OcctTrsf): void
  Form(): OcctEnumValue
  Transforms_1(point: OcctPoint): OcctPoint
}

/** `GProp_GProps`。 */
export interface OcctMassProps extends OcctDeletable {
  Mass(): number
  CentreOfMass(): OcctPoint
  MatrixOfInertia(): { Value(row: number, column: number): number; delete(): void }
}

/** `Bnd_Box`。 */
export interface OcctBounds extends OcctDeletable {
  GetXmin(): number
  GetXmax(): number
  GetYmin(): number
  GetYmax(): number
  GetZmin(): number
  GetZmax(): number
}

/** `Poly_Triangulation`。 */
export interface OcctTriangulation extends OcctDeletable {
  NbNodes(): number
  NbTriangles(): number
  Node(index: number): OcctPoint
  Triangle(index: number): { Value(index: number): number; delete(): void }
}

/** `Handle_Poly_Triangulation`（`BRep_Tool.Triangulation` 的返回值）。 */
export interface OcctTriangulationHandle extends OcctDeletable {
  operator_bool(): boolean
  IsNull(): boolean
  get(): OcctTriangulation
}

/** `TopLoc_Location`。 */
export interface OcctLocation extends OcctDeletable {
  Transformation(): OcctTrsf
}

/** `TopExp_Explorer`。 */
export interface OcctExplorer extends OcctDeletable {
  More(): boolean
  Current(): OcctShape
  Next(): void
}

/**
 * `TopExp_Explorer` 的构造器。
 *
 * 这个绑定只有两个构造重载：`_1` 是无参默认构造（0 参），`_2` 是
 * `(shape, toFind, toAvoid)` **三参**。按 2 参调用会抛
 * `BindingError: ... expected (3) parameters`，整个请求失败（p169 spike 实测）。
 * 所以这里用显式签名而不是可变参数构造器，让漏参/错参在类型检查就暴露。
 */
export type OcctExplorerConstructor = new (
  shape: OcctShape,
  toFind: OcctEnumValue,
  toAvoid: OcctEnumValue,
) => OcctExplorer

/** `BRepAdaptor_Curve`。 */
export interface OcctCurve extends OcctDeletable {
  FirstParameter(): number
  LastParameter(): number
  Value(parameter: number): OcctPoint
}

/** `GCPnts_QuasiUniformDeflection`。 */
export interface OcctDeflection extends OcctDeletable {
  IsDone(): boolean
  NbPoints(): number
  Value(index: number): OcctPoint
}

/**
 * `GCPnts_UniformAbscissa`：按弧长均分取参数（P298 的 Divide）。
 *
 * 只声明用到的三个方法：`Parameter(i)` 取第 i 个（1 基）参数，点坐标再由
 * `BRepAdaptor_Curve.Value(u)` 求——这个绑定没有暴露 `Point(i)`（实测只有
 * `NbPoints/Parameter/IsDone`），别按 OCCT 文档里的 `Point` 去调。
 *
 * 两个重载：
 * - `_4(adaptor, nbPoints, tolerance)`：均分点个数（含两端点）；
 * - `_2(adaptor, abscissa, tolerance)`：按弧长间距取点（含起点与末端）。
 */
export interface OcctUniformAbscissa extends OcctDeletable {
  IsDone(): boolean
  NbPoints(): number
  Parameter(index: number): number
}

/** `IntCurvesFace_ShapeIntersector`。 */
export interface OcctIntersector extends OcctDeletable {
  Load(shape: OcctShape, tolerance: number): void
  Perform_1(line: OcctLine, first: number, last: number): void
  PerformNearest(line: OcctLine, first: number, last: number): void
  IsDone(): boolean
  NbPnt(): number
  SortResult(): void
  Face(index: number): OcctShape
  Pnt(index: number): OcctPoint
  WParameter(index: number): number
}

/** `gp_Lin`。 */
export interface OcctLine extends OcctDeletable {}

/** `STEPControl_Writer` / `IGESControl_Writer` 的公共面。 */
export interface OcctWriter extends OcctDeletable {
  Transfer(shape: OcctShape, mode: OcctEnumValue, asIs: boolean): OcctEnumValue
  Write(name: string): OcctEnumValue
}

/** `STEPControl_Reader` / `IGESControl_Reader` 的公共面。 */
export interface OcctReader extends OcctDeletable {
  ReadFile(name: string): OcctEnumValue
  TransferRoots(): number
  OneShape(): OcctShape
}

/** `IGESControl_Writer`（文件名写出是 `Write_2`，`Write_1` 是未绑定的 ostream）。 */
export interface OcctIgesWriter extends OcctDeletable {
  AddShape(shape: OcctShape): boolean
  Write_2(name: string, ascii: boolean): boolean
}

/** `BRepCheck_Analyzer`。 */
export interface OcctAnalyzer extends OcctDeletable {
  IsValid_2(): boolean
}

/** 扫掠/拉伸/旋转/填充构造器的公共结果面（`BRepBuilderAPI_MakeShape`）。 */
export interface OcctShapeMaker extends OcctDeletable {
  Shape(): OcctShape
  IsDone(): boolean
}

/** `BRepOffsetAPI_ThruSections`（放样）。`AddWire` 的第二参可选。 */
export interface OcctThruSectionsMaker extends OcctShapeMaker {
  AddWire(wire: OcctWire, withCheck?: boolean): void
  CheckCompatibility(check: boolean): void
  Build(): void
}

/** `BRepOffsetAPI_MakeFilling`（四边 patch）。`Add_1` 需要显式 `isBound`。 */
export interface OcctFillingMaker extends OcctShapeMaker {
  Add_1(edge: OcctEdge, order: OcctEnumValue, isBound: boolean): void
  Build(): void
}

/**
 * `BRepFilletAPI_MakeFillet` / `BRepFilletAPI_MakeChamfer`（M4）。
 *
 * 本构建的 `Add` 重载后缀（spike 实测）：`Add_2(radius, edge)` 是两个圆角
 * 都用的形式；`Add_3(radius1, radius2, edge)` 是变半径圆角。这里只声明 v1
 * 需要的等半径形式，选边能力留给以后的 edgeId 契约。
 */
export interface OcctFilletMaker extends OcctShapeMaker {
  Add_2(radius: number, edge: OcctEdge): void
  Build(): void
}

/** 倒角构造器：`Add_2(distance, edge)`；`Add_3` 是 (d1, d2, edge, face)。 */
export interface OcctChamferMaker extends OcctShapeMaker {
  Add_2(distance: number, edge: OcctEdge): void
  Build(): void
}

/**
 * `BRepBuilderAPI_Sewing`（M3 收尾：曲面缝合）。
 *
 * 本构建的构造器**只绑了 5 参形式** `(tolerance, option1..option4)`（spike
 * 实测：0–4 参会抛 `BindingError: expected (5) parameters`），四个 option 是
 * OCCT 默认值 `true` 的展开。`Perform` 也**必须**显式传进度指示器句柄
 * （`Perform()` 0 参会抛 `expected 1 args`），空句柄
 * `Handle_Message_ProgressIndicator_1()` 即可。
 */
export interface OcctSewingMaker extends OcctDeletable {
  Add(shape: OcctShape): void
  Perform(progress: OcctProgressHandle): void
  SewedShape(): OcctShape
}

/**
 * `TopTools_ListOfShape`（开口面的闭合列表）。
 *
 * 本构建只绑了 `Append_1(shape)` 与 `Append_3(range)`；没有 `Append` 无后缀
 * 方法，也没有迭代器。我们只需要"追加面"，所以只声明 `Append_1` / `Size`。
 */
export interface OcctShapeList extends OcctDeletable {
  Append_1(shape: OcctShape): void
  Size(): number
}

/**
 * `BRepOffsetAPI_MakeThickSolid`（抽壳/加厚）。
 *
 * 基类没有可访问构造器，必须用子类 `BRepOffsetAPI_MakeThickSolid_1()`（零参）
 * 再调方法；`MakeThickSolidByJoin` 的 9 个参数是 OCCT 默认值的展开（embind
 * 没有默认参数）：`(S, ClosingFaces, Offset, Tol, Mode, Intersection,
 * SelfInter, Join, RemoveIntEdges)`。
 *
 * `MakeThickSolidBySimple` 在本构建上对**实体**会返回不可读的 `Shape()`
 * （spike 抛裸指针值），对**面**正常；实现只把它用于加厚面。
 */
export interface OcctThickSolidMaker extends OcctShapeMaker {
  MakeThickSolidBySimple(shape: OcctShape, offset: number): void
  MakeThickSolidByJoin(
    shape: OcctShape,
    closingFaces: OcctShapeList,
    offset: number,
    tolerance: number,
    mode: OcctEnumValue,
    intersection: boolean,
    selfIntersection: boolean,
    join: OcctEnumValue,
    removeInternalEdges: boolean,
  ): void
  Build(): void
}

/** `BRepOffsetAPI_MakeOffsetShape`（偏移）。基类无构造器，用 `_1()` 零参子类。 */
export interface OcctOffsetShapeMaker extends OcctShapeMaker {
  PerformBySimple(shape: OcctShape, offset: number): void
  PerformByJoin(
    shape: OcctShape,
    offset: number,
    tolerance: number,
    mode: OcctEnumValue,
    intersection: boolean,
    selfIntersection: boolean,
    join: OcctEnumValue,
    removeInternalEdges: boolean,
  ): void
  Build(): void
}

/** `BRepMesh_IncrementalMesh`。 */
export interface OcctMesher extends OcctDeletable {
  IsDone(): boolean
  GetStatusFlags(): number
}

/** `BRepBuilderAPI_MakeVertex`。 */
export interface OcctVertexMaker extends OcctDeletable {
  Vertex(): OcctVertex
}

/** `BRepBuilderAPI_MakeEdge_3(gp_Pnt, gp_Pnt)`。 */
export interface OcctEdgeMaker extends OcctDeletable {
  Edge(): OcctEdge
}

/** `BRepBuilderAPI_MakePolygon_1()`。 */
export interface OcctPolygonMaker extends OcctDeletable {
  Add_1(point: OcctPoint): void
  Close(): void
  Wire(): OcctWire
}

/** `BRepBuilderAPI_MakeFace_15(wire, onlyPlane)`。 */
export interface OcctFaceMaker extends OcctDeletable {
  Face(): OcctFace
}

/** `BRep_Builder`。 */
export interface OcctBuilder extends OcctDeletable {}

/** `Handle_Message_ProgressIndicator`（空句柄即可，OCCT 允许）。 */
export interface OcctProgressHandle extends OcctDeletable {}

/** Emscripten FS 的 MEMFS 子集。 */
export interface OcctFs {
  writeFile(name: string, data: Uint8Array): void
  readFile(name: string): Uint8Array
  unlink(name: string): void
}

/** 构造器（embind 重载已由后缀区分；参数类型在各调用点断言）。 */
export type OcctConstructor<T> = new (...args: unknown[]) => T

/** 实际用到的 OCCT API。只声明用到的那部分，避免把整个 embind 面搬进来。 */
export interface OcctModule {
  readonly HEAPU8: Uint8Array
  readonly FS: OcctFs

  readonly BRepPrimAPI_MakeBox_1: OcctConstructor<{ Shape(): OcctShape } & OcctDeletable>
  /**
   * `BRepPrimAPI_MakeBox_4(gp_Ax2, dx, dy, dz)`（M3 收尾修剪的半空间盒）。
   *
   * 用带 `gp_Ax2` 的重载而不是 `_2(gp_Pnt, dx, dy, dz)`：修剪平面法向是
   * 任意方向，盒必须按平面定向（局部 z 沿保留侧），全局轴对齐的盒切不出
   * 斜平面。
   */
  readonly BRepPrimAPI_MakeBox_4: OcctConstructor<{ Shape(): OcctShape } & OcctDeletable>
  readonly BRepPrimAPI_MakeCylinder_1: OcctConstructor<{ Shape(): OcctShape } & OcctDeletable>
  readonly BRepPrimAPI_MakeCone_1: OcctConstructor<{ Shape(): OcctShape } & OcctDeletable>
  readonly BRepPrimAPI_MakeSphere_1: OcctConstructor<{ Shape(): OcctShape } & OcctDeletable>

  readonly BRepAlgoAPI_Fuse_3: OcctConstructor<{ Shape(): OcctShape; IsDone?(): boolean } & OcctDeletable>
  readonly BRepAlgoAPI_Cut_3: OcctConstructor<{ Shape(): OcctShape; IsDone?(): boolean } & OcctDeletable>
  readonly BRepAlgoAPI_Common_3: OcctConstructor<{ Shape(): OcctShape; IsDone?(): boolean } & OcctDeletable>

  /**
   * 曲面缝合（M3 收尾）。只有 5 参构造器；`Perform` 必须传进度句柄
   * （见 {@link OcctSewingMaker}）。
   */
  readonly BRepBuilderAPI_Sewing: new (
    tolerance: number,
    option1: boolean,
    option2: boolean,
    option3: boolean,
    option4: boolean,
  ) => OcctSewingMaker

  readonly BRepBuilderAPI_Transform_2: OcctConstructor<{ Shape(): OcctShape } & OcctDeletable>
  /** 几何 shape（P169/M1b）：顶点 / 两点边 / 折线 wire / 平面面。 */
  readonly BRepBuilderAPI_MakeVertex: new (point: OcctPoint) => OcctVertexMaker
  readonly BRepBuilderAPI_MakeEdge_3: new (
    start: OcctPoint,
    end: OcctPoint,
  ) => OcctEdgeMaker
  readonly BRepBuilderAPI_MakePolygon_1: new () => OcctPolygonMaker
  readonly BRepBuilderAPI_MakeFace_15: new (
    wire: OcctWire,
    onlyPlane: boolean,
  ) => OcctFaceMaker
  /**
   * 精确曲线（P170/M2b）：`_24` 是「整条 Geom_Curve」重载
   * `MakeEdge(const Handle(Geom_Curve)&)`；曲线句柄由
   * `Handle_Geom_Curve_2(raw)` 从 `Geom_Circle/Ellipse/TrimmedCurve` 上转。
   */
  readonly BRepBuilderAPI_MakeEdge_24: new (curve: OcctCurveHandle) => OcctEdgeMaker
  /** `GC_MakeCircle_2` = `(gp_Ax2, Standard_Real)`，`Value()` 给 `Handle_Geom_Circle`。 */
  readonly GC_MakeCircle_2: new (axis: OcctAxis2, radius: number) => OcctCurveMaker
  /** `GC_MakeEllipse_2` = `(gp_Ax2, major, minor)`，`Value()` 给 `Handle_Geom_Ellipse`。 */
  readonly GC_MakeEllipse_2: new (
    axis: OcctAxis2,
    majorRadius: number,
    minorRadius: number,
  ) => OcctCurveMaker
  /** `GC_MakeArcOfCircle_4` = 三点 `(start, through, end)`，`Value()` 给修剪曲线。 */
  readonly GC_MakeArcOfCircle_4: new (
    start: OcctPoint,
    through: OcctPoint,
    end: OcctPoint,
  ) => OcctCurveMaker
  /** `Handle_Geom_Curve_2(const Geom_Curve&)`：从裸几何对象升成句柄（加引用计数）。 */
  readonly Handle_Geom_Curve_2: new (curve: OcctGeometryCurve) => OcctCurveHandle
  /** `GeomAPI_ProjectPointOnCurve_3` = `(P, C, Umin, Umax)`。 */
  readonly GeomAPI_ProjectPointOnCurve_3: new (
    point: OcctPoint,
    curve: OcctCurveHandle,
    first: number,
    last: number,
  ) => OcctProjector
  /**
   * 曲线编辑（P170/M2b）的绑定。embind 的重载后缀与 OCCT 头文件顺序不一致，
   * 下面记录的是本构建（opencascade.js@1.1.1）的**实测**签名：
   * - `TColgp_Array1OfPnt_2(Lower, Upper)`；
   * - `GeomAPI_PointsToBSpline_2(Points, DegMin, DegMax, Continuity, Tol3D)`：5 参；
   * - `Geom_TrimmedCurve(Basis, U1, U2, Sense, AdjustPeriodic)`：5 参（默认值没绑上）；
   * - `Geom_OffsetCurve(Basis, Offset, V, isNotCheckC0)`：4 参；
   * - `BRepAlgoAPI_Section_3(S1, S2, PerformNow)`：3 参，`_1` 是 0 参默认构造、
   *   `_2` 是 1 参曲面重载；第三参必须是 `true`，传 `false` 会跳过计算。
   *
   * 两个裸对象（TrimmedCurve / OffsetCurve）的**生命周期**：`new` 出来后立刻
   * `Handle_Geom_Curve_2(raw)` 上转，此后由 OCCT 引用计数管；**不能**再对裸
   * 对象 `delete()`，否则句柄悬空、wasm 崩（实测 `table index out of bounds`）。
   */
  readonly TColgp_Array1OfPnt_2: new (lower: number, upper: number) => OcctPntArray
  readonly TColStd_Array1OfReal_2: new (lower: number, upper: number) => OcctRealArray
  readonly TColStd_Array1OfInteger_2: new (lower: number, upper: number) => OcctIntegerArray
  /**
   * 真 NURBS 曲线（阶段 B）。embind 按头文件顺序给重载编号：
   * - `_1(Poles, Knots, Mults, Degree, Periodic)`：非有理；
   * - `_2(Poles, Weights, Knots, Mults, Degree, Periodic, CheckRational)`：有理。
   *
   * 本构建**没有默认参数**，5/7 个参数必须给全（传 4 个会抛
   * `BindingError: expected (5) parameters`，spike 实测）。`Periodic` 原样
   * 传入：周期数据用 false 构造、或非周期数据用 true 构造，OCCT 会抛裸值。
   *
   * 周期数据的重数口径见 `packages/bio-solid/src/geo-curve.ts` 的
   * `parseGeoNurbsCurveSpec`：`sum(mults) - mults[0] == NbPoles`。
   */
  readonly Geom_BSplineCurve_1: new (
    poles: OcctPntArray,
    knots: OcctRealArray,
    multiplicities: OcctIntegerArray,
    degree: number,
    periodic: boolean,
  ) => OcctBSplineCurve
  readonly Geom_BSplineCurve_2: new (
    poles: OcctPntArray,
    weights: OcctRealArray,
    knots: OcctRealArray,
    multiplicities: OcctIntegerArray,
    degree: number,
    periodic: boolean,
    checkRational: boolean,
  ) => OcctBSplineCurve
  readonly GeomAPI_PointsToBSpline_2: new (
    points: OcctPntArray,
    degreeMin: number,
    degreeMax: number,
    continuity: OcctEnumValue,
    tolerance: number,
  ) => OcctSplineMaker
  readonly Geom_TrimmedCurve: new (
    curve: OcctCurveHandle,
    u1: number,
    u2: number,
    sense: boolean,
    adjustPeriodic: boolean,
  ) => OcctGeometryCurve
  readonly Geom_OffsetCurve: new (
    curve: OcctCurveHandle,
    offset: number,
    direction: OcctDirection,
    isNotCheckC0: boolean,
  ) => OcctGeometryCurve
  readonly BRepAlgoAPI_Section_3: new (
    shape1: OcctShape,
    shape2: OcctShape,
    performNow: boolean,
  ) => OcctShapeMaker
  readonly BRepMesh_IncrementalMesh_2: OcctConstructor<OcctMesher>
  /**
   * 曲面构造（M3）。embind 的重载后缀与 OCCT 头文件顺序**不一致**，
   * 这里记录 spike 实测结果（传错参数量会抛 BindingError）：
   * - `MakePrism_1(shape, vec, copy, canonize)`：4 参；
   * - `MakeRevol_2(shape, axis, angle)`：3 参；
   * - `ThruSections(isSolid, ruled, pres3d)`：3 参（没有默认值可用）；
   * - `MakePipe_1(spine, profile)`：2 参；
   * - `MakeFilling(degree, nbPtsOnCur, nbIter, anisotropie, tol2d, tol3d,
   *   tolAng, tolCurv, maxDeg, maxSegments)`：10 参。
   */
  readonly BRepPrimAPI_MakePrism_1: new (
    shape: OcctShape,
    vector: OcctVector,
    copy: boolean,
    canonize: boolean,
  ) => OcctShapeMaker
  readonly BRepPrimAPI_MakeRevol_2: new (
    shape: OcctShape,
    axis: OcctAxis,
    angle: number,
  ) => OcctShapeMaker
  readonly BRepOffsetAPI_ThruSections: new (
    isSolid: boolean,
    ruled: boolean,
    pres3d: number,
  ) => OcctThruSectionsMaker
  readonly BRepOffsetAPI_MakePipe_1: new (
    spine: OcctWire,
    profile: OcctShape,
  ) => OcctShapeMaker
  readonly BRepOffsetAPI_MakeFilling: new (
    degree: number,
    nbPtsOnCur: number,
    nbIter: number,
    anisotropie: boolean,
    tol2d: number,
    tol3d: number,
    tolAng: number,
    tolCurv: number,
    maxDeg: number,
    maxSegments: number,
  ) => OcctFillingMaker
  /**
   * B-rep 编辑（M4）的构造器。embind 重载后缀按**头文件顺序**，不是按
   * "常用优先"——以下签名全部是 spike 实测（传错参数量会抛 BindingError）：
   * - `BRepFilletAPI_MakeFillet(shape, ChFi3d_FilletShape)`：**2 参**
   *   （OCCT 头文件里 `FShape` 有默认值，但这个构建没绑默认参数）；
   * - `BRepFilletAPI_MakeChamfer(shape)`：1 参；
   * - `BRepOffsetAPI_MakeThickSolid` / `MakeOffsetShape` 的**基类没有构造器**，
   *   只能用 `_1()`（零参）；
   * - `TopTools_ListOfShape` 基类也没有构造器，用 `TopTools_ListOfShape_1()`。
   */
  readonly BRepFilletAPI_MakeFillet: new (
    shape: OcctShape,
    filletShape: OcctEnumValue,
  ) => OcctFilletMaker
  readonly BRepFilletAPI_MakeChamfer: new (shape: OcctShape) => OcctChamferMaker
  readonly BRepOffsetAPI_MakeThickSolid_1: new () => OcctThickSolidMaker
  readonly BRepOffsetAPI_MakeOffsetShape_1: new () => OcctOffsetShapeMaker
  readonly TopTools_ListOfShape_1: new () => OcctShapeList
  readonly ChFi3d_FilletShape: {
    readonly ChFi3d_Rational: OcctEnumValue
  }
  readonly BRepOffset_Mode: {
    readonly BRepOffset_Skin: OcctEnumValue
  }
  readonly GeomAbs_JoinType: {
    readonly GeomAbs_Arc: OcctEnumValue
  }
  /** `_2` 是三参重载 `(shape, toFind, toAvoid)`；见 {@link OcctExplorerConstructor}。 */
  readonly TopExp_Explorer_2: OcctExplorerConstructor
  readonly TopLoc_Location_1: OcctConstructor<OcctLocation>
  readonly GProp_GProps_1: OcctConstructor<OcctMassProps>
  readonly Bnd_Box_1: OcctConstructor<OcctBounds>

  readonly gp_Trsf_1: OcctConstructor<OcctTrsf>
  readonly gp_Vec_4: OcctConstructor<OcctVector>
  readonly gp_Pnt_3: OcctConstructor<OcctPoint>
  readonly gp_Dir_4: OcctConstructor<OcctDirection>
  readonly gp_Ax1_2: OcctConstructor<OcctAxis>
  /** `gp_Ax2_3` = `(P, N)`；`gp_Ax2_2` = `(P, N, Vx)`（绕法向的 X 方向）。 */
  readonly gp_Ax2_3: new (point: OcctPoint, normal: OcctDirection) => OcctAxis2
  readonly gp_Ax2_2: new (
    point: OcctPoint,
    normal: OcctDirection,
    xDirection: OcctDirection,
  ) => OcctAxis2
  readonly gp_Lin_3: OcctConstructor<OcctLine>

  readonly IntCurvesFace_ShapeIntersector: OcctConstructor<OcctIntersector>
  readonly STEPControl_Writer_1: OcctConstructor<OcctWriter>
  readonly STEPControl_Reader_1: OcctConstructor<OcctReader>
  readonly IGESControl_Writer_1: OcctConstructor<OcctIgesWriter>
  readonly IGESControl_Reader_1: OcctConstructor<OcctReader>
  readonly BRep_Builder: OcctConstructor<OcctBuilder>
  readonly Handle_Message_ProgressIndicator_1: OcctConstructor<OcctProgressHandle>
  readonly BRepCheck_Analyzer: OcctConstructor<OcctAnalyzer>
  readonly BRepAdaptor_Curve_2: OcctConstructor<OcctCurve>
  readonly GCPnts_QuasiUniformDeflection_2: OcctConstructor<OcctDeflection>
  readonly GCPnts_UniformAbscissa_2: OcctConstructor<OcctUniformAbscissa>
  readonly GCPnts_UniformAbscissa_4: OcctConstructor<OcctUniformAbscissa>
  readonly TopoDS_Shape: OcctConstructor<OcctShape>

  readonly BRepGProp: {
    VolumeProperties_1(
      shape: OcctShape,
      props: OcctMassProps,
      onlyClosed: boolean,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void
    SurfaceProperties_1(
      shape: OcctShape,
      props: OcctMassProps,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void
    /** `BRepGProp::LinearProperties`：边/线框长度（米）。 */
    LinearProperties(
      shape: OcctShape,
      props: OcctMassProps,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void
  }
  readonly BRepBndLib: {
    Add(shape: OcctShape, bounds: OcctBounds, useTriangulation: boolean): void
    /**
     * `AddOptimal(S, B, useTriangulation, useShapeTolerance)`：数值寻优的**紧**
     * 包围盒。`Add` 对 BSpline 用控制点盒、对 `Geom_OffsetCurve` 用保守盒
     * （实测 3 点样条 y 上界 1.375 而真实峰值 1；圆外偏后盒到 ±2.517）。
     */
    AddOptimal(
      shape: OcctShape,
      bounds: OcctBounds,
      useTriangulation: boolean,
      useShapeTolerance: boolean,
    ): void
  }
  readonly BRep_Tool: {
    /** 只认 `TopoDS_Face` 实例，传基类 shape 会 BindingError。 */
    Triangulation(face: OcctFace, location: OcctLocation): OcctTriangulationHandle
    /** 返回顶点坐标（顶点句柄本身不含坐标，坐标在 `TopoDS_Vertex` 的几何点上）。 */
    Pnt(vertex: OcctVertex): OcctPoint
  }
  readonly BRepTools: {
    Write_2(shape: OcctShape, name: string, progress: OcctProgressHandle): boolean
    Read_2(
      shape: OcctShape,
      name: string,
      builder: OcctBuilder,
      progress: OcctProgressHandle,
    ): boolean
  }
  readonly TopoDS: {
    Face_1(shape: OcctShape): OcctFace
    Edge_1(shape: OcctShape): OcctEdge
    Vertex_1(shape: OcctShape): OcctVertex
  }
  readonly TopAbs_ShapeEnum: {
    TopAbs_FACE: OcctEnumValue
    TopAbs_EDGE: OcctEnumValue
    /** 求交结果的顶点（`BRepAlgoAPI_Section` 的交点）。 */
    TopAbs_VERTEX: OcctEnumValue
    TopAbs_SHAPE: OcctEnumValue
  }
  /** 填充/patch 约束的连续性阶数；曲线拟合用 C1（2 点直线也能降到 1 次）。 */
  readonly GeomAbs_Shape: {
    GeomAbs_C0: OcctEnumValue
    GeomAbs_C1: OcctEnumValue
    GeomAbs_C2: OcctEnumValue
  }
  readonly STEPControl_StepModelType: {
    STEPControl_AsIs: OcctEnumValue
  }
}

/** 加载结果：模块 + 溯源数字。 */
export interface OcctLoadResult {
  readonly oc: OcctModule
  /** 例如 `opencascade.js@1.1.1`。 */
  readonly version: string
  /** wasm 文件字节数。 */
  readonly wasmBytes: number
  /** 从读文件到模块 ready 的墙钟毫秒。 */
  readonly loadMs: number
  readonly wasmPath: string
  readonly wrapperPath: string
}

/** 安装/构建指引：能力缺失时原样给用户看，不要只说"内核不可用"。 */
export const OCCT_INSTALL_HINT =
  '需要 examples/bio-demo-web 安装 opencascade.js@1.1.1（pnpm install），' +
  '并保证 dist/opencascade.wasm.wasm 存在；或用 BIO_SOLID_OCCT_DIR 指向自定义构建的 dist 目录。'

/** 把 dist 的 ESM 尾巴换成 CJS 导出；失败时明确报"不是预期的 1.1.1 构建"。 */
function toCommonJs(source: string, wasmJsPath: string): string {
  const marker = /export\s+default\s+opencascade\s*;?\s*$/
  if (!marker.test(source)) {
    throw solidError(
      'solid-kernel-unavailable',
      `opencascade.wasm.js 不是预期形态（末尾缺少 export default）：${wasmJsPath}。${OCCT_INSTALL_HINT}`,
    )
  }
  return source.replace(marker, 'module.exports = opencascade;\n')
}

/** 解析 opencascade.js 的 dist 目录：环境变量优先，其次从包解析。 */
function resolveDistDir(): { distDir: string; packageJsonPath: string } {
  const override = process.env.BIO_SOLID_OCCT_DIR
  if (override !== undefined && override.length > 0) {
    return { distDir: override, packageJsonPath: join(dirname(override), 'package.json') }
  }
  const require = createRequire(import.meta.url)
  let packageJsonPath: string
  try {
    packageJsonPath = require.resolve('opencascade.js/package.json')
  } catch {
    throw solidError('solid-kernel-unavailable', `找不到 opencascade.js。${OCCT_INSTALL_HINT}`)
  }
  return { distDir: join(dirname(packageJsonPath), 'dist'), packageJsonPath }
}

function readPackageVersion(packageJsonPath: string): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      const version = (parsed as { version?: unknown }).version
      if (typeof version === 'string' && version.length > 0) return version
    }
  } catch {
    // 版本读不到不是致命错误；仍可加载，只是溯源写 unknown。
  }
  return 'unknown'
}

/**
 * 加载 OCCT wasm 模块。
 *
 * 同步读 66 MB 文件会阻塞 worker 事件循环约 50 ms，但 worker 只服务内核请求，
 * 可接受；放到异步反而会让"启动超时"的因果链更难读。
 */
export async function loadOcct(): Promise<OcctLoadResult> {
  const started = performance.now()
  const { distDir, packageJsonPath } = resolveDistDir()
  const wasmJsPath = join(distDir, 'opencascade.wasm.js')
  const wasmPath = join(distDir, 'opencascade.wasm.wasm')
  if (!existsSync(wasmJsPath) || !existsSync(wasmPath)) {
    throw solidError(
      'solid-kernel-unavailable',
      `opencascade.js dist 不完整（缺 ${!existsSync(wasmJsPath) ? 'opencascade.wasm.js' : 'opencascade.wasm.wasm'}）：${distDir}。${OCCT_INSTALL_HINT}`,
    )
  }

  const version = `opencascade.js@${readPackageVersion(packageJsonPath)}`
  const wasmBytes = statSync(wasmPath).size
  const source = readFileSync(wasmJsPath, 'utf8')
  const commonJs = toCommonJs(source, wasmJsPath)

  // 临时 CJS 包装：放在系统临时目录，不写仓库；多 worker 共用同一份时
  // 用 pid 后缀写再 rename，避免读到写了一半的文件。
  const wrapperDir = join(tmpdir(), 'bio-solid-occt')
  mkdirSync(wrapperDir, { recursive: true })
  const wrapperPath = join(wrapperDir, `${version.replace(/[^a-zA-Z0-9._-]/g, '-')}.cjs`)
  const needsWrite =
    !existsSync(wrapperPath) || statSync(wrapperPath).size !== Buffer.byteLength(commonJs, 'utf8')
  if (needsWrite) {
    const temporary = `${wrapperPath}.${process.pid}.tmp`
    writeFileSync(temporary, commonJs, 'utf8')
    // rename 在同一文件系统内是原子的；两个 worker 同时写同一个目标也安全。
    const { renameSync } = createRequire(import.meta.url)('node:fs') as {
      renameSync(from: string, to: string): void
    }
    renameSync(temporary, wrapperPath)
  }

  const require = createRequire(import.meta.url)
  let factory: unknown
  try {
    factory = require(wrapperPath)
  } catch (error) {
    throw solidError(
      'solid-kernel-unavailable',
      `opencascade.js CJS 包装加载失败：${error instanceof Error ? error.message : String(error)}。${OCCT_INSTALL_HINT}`,
    )
  }
  if (typeof factory !== 'function') {
    throw solidError(
      'solid-kernel-unavailable',
      `opencascade.js 包装没有导出构造函数（${typeof factory}）：${wrapperPath}`,
    )
  }

  const wasmBinary = readFileSync(wasmPath)
  let oc: OcctModule
  try {
    const created: unknown = await new (factory as OcctConstructor<Promise<OcctModule>>)({
      wasmBinary,
    })
    oc = created as OcctModule
  } catch (error) {
    throw solidError(
      'solid-kernel-unavailable',
      `opencascade.js 初始化失败：${error instanceof Error ? error.message : String(error)}。${OCCT_INSTALL_HINT}`,
    )
  }
  if (oc.HEAPU8 === undefined || typeof oc.FS?.writeFile !== 'function') {
    throw solidError(
      'solid-kernel-unavailable',
      'opencascade.js 初始化结果缺少 HEAPU8/FS，加载方式可能已变化。',
    )
  }

  return {
    oc,
    version,
    wasmBytes,
    loadMs: performance.now() - started,
    wasmPath,
    wrapperPath,
  }
}
