/**
 * 几何对象在**现有 three.js 视口**里的覆盖层 + 拾取。
 *
 * 覆盖层不重建场景/相机/渲染器，只往 `viewport.js` 暴露的 scene 里加一个
 * `THREE.Group`：
 *  - 点：每个点一个 `THREE.Points`（圆点，选中放大并变色）；
 *  - 直线/多段线：`THREE.LineSegments`（选中变色；闭合折线补回边）；
 *  - 圆/弧/椭圆/样条：`THREE.Line` 绘制采样折线，闭合曲线首尾相连，
 *    选中高亮与直线同一套材质逻辑（P170/M2a）；
 *  - 矩形面：两个三角形的 `THREE.Mesh`（DoubleSide、半透明）+ 边界线；
 *  - 三角网格（P176/M5b）：文档自带 base64 几何，画成 `THREE.Mesh` +
 *    `MeshStandardMaterial`（token 色、DoubleSide），与点/线/面一样参与拾取；
 *  - 生成曲面（P172/M3）：网格来自 `geo-surface-session.js` 的内核
 *    tessellate（positions/normals/indices + edges），同样半透明 + 边界线，
 *    与平面面共用拾取优先级；内核还没就绪时**不画**，状态由面板显示；
 *  - 拾取：Raycaster 命中后整理成 `{id, kind, distance}`，交给 `pickByPriority`
 *    统一执行「点 > 线 > 面 > 网格」；子对象命令可用 `pickAt(x, y, {kinds})`
 *    只接受允许的对象 kind 并穿透不可用的历史曲面（P310）；阈值按相机距离
 *    换算成屏幕像素；
 *  - 空白点击：`onPick(null)`，由命令层决定清空选择；
 *  - 工作平面（M7）：独立于文档层的 CPlane 网格 + 拾取/网格吸附口径；切换由
 *    命令层调 `setCPlane`，网格随平面立起来（Front/Right），不重建场景。
 *
 * 颜色从 `--bio-*` token 读（three 的材质只吃数字，读不到时用同一套缺省色），
 * 不留裸色值到 CSS 之外。
 *
 * 锁定（P171）：锁定层/对象仍**绘制**但置灰、降透明，且不参与选择——
 * 这是"看得见但不能操作"的视觉反馈，不能靠隐藏来回避（用户需要知道层上有东西）。
 */

import * as THREE from 'three'

import {
  GEO_PICK_PRIORITY,
  buildDrawData,
  closedCurveVertices,
  collectBounds,
  effectiveGeoStyle,
  findObject,
  isArchDocument,
  isMeshObject,
  isObjectLocked,
  isObjectVisible,
  isSurfaceObject,
  objectCenter,
  objectOutline,
  pickAllowedKinds,
  projectPointToScreen,
} from './geo-model.js'
import {
  controlNetSegments,
  controlPointFocusObjectIds,
  controlPointGroups,
  groupPositions,
} from './geo-controlpoints.js'
import {
  CONTROL_POINT_MARKER_HALF_PX,
  controlPointCentroid,
  controlPointSelectionKey,
  controlPointScreenBoxSelect,
  controlPointTransformPositions,
  sameControlPointSelection,
} from './geo-controlpoint-edit.js'
import { ANNOTATION_LABEL_MIN_PIXELS, isAnnotationKind } from './geo-annotation.js'
import { createGrid, createSection } from '@building-in-one/bio-viewport'

import {
  WORLD_CPLANE,
  cplaneToWorld,
  normalizeCPlane,
  pickRayToCPlane,
} from './geo-cplane.js'
import { DISPLAY_GHOST_OPACITY, normalizeDisplayMode } from './geo-display.js'
import {
  GUMBALL_SCALE_MAX,
  GUMBALL_SCALE_MIN,
  angleFromRay,
  axisFromTabCycle,
  axisParameterFromRay,
  axisUnitVector,
  chooseGumballHandle,
  intersectRayPlane,
  nearestAxisToDirection,
  parseDragNumber,
  scaleFromRay,
} from './geo-gumball.js'
import {
  selectInRect,
  selectInRectIndexed,
  selectMeshSubObjectsInRect,
  selectPolySurfaceSubObjectsInRect,
} from './geo-select.js'
import {
  formatSubSelectionState,
  meshSubModeOfKind,
  meshTriangleVertices,
  normalizeSubMode,
  normalizeSubSelectionList,
  subSelectionKey,
} from './geo-subobject.js'
import {
  buildMeshTopology,
  closestPointOnSegment,
  meshEdgePositions,
  meshSubKindLabel,
  meshVertexPosition,
  topologyEdgeIndex,
  nearestMeshVertex,
} from './geo-mesh-topology.js'
import {
  expandPolyRenderBuffers,
  polyEdgeByVertices,
  polyEdgePositionsArray,
  polyFaceHighlightBuffers,
  polyTopologyFromMesh,
} from './geo-mesh-poly.js'
import { polyMeshSubObjectCentroid } from './geo-mesh-poly-edit.js'
import { pickSnapCandidate, snapCandidates, snapLabel, snapRadius } from './geo-snap.js'
import { worldPerPixelAt } from './gizmo-layout.js'
import { collectAffectedIds, selectionCenter } from './geo-transform.js'
import { curvePrimitive } from './geo-curve-primitive.js'
import {
  ZEBRA_STRIPE_FREQUENCY,
  attachZebraShader,
  detachZebraShader,
} from './geo-zebra.js'
import {
  controlNetPoles as nativeControlNetPoles,
  controlNetSegments as nativeControlNetSegments,
} from './geo-control-net.js'
import {
  CurveBatchBuilder,
  centerOfFlat,
  combinePlanHash,
  flattenSegmentPairs,
  flattenSegments,
  pointEntryGeometryHash,
  segmentEntryGeometryHash,
} from './geo-curve-batch.js'
import {
  SURFACE_BASE_ALPHA,
  SurfaceBatchBuilder,
  boundsOfSurfaceGeometry,
  sphereOfBounds,
} from './geo-surface-batch.js'
import {
  BREP_BATCH_RECORDS_PER_CHUNK,
  createBrepBatchBuilder,
} from './geo-brep-batch.js'
import { BREP_FINE_MIN_PIXELS } from './geo-brep-tessellation.js'

/**
 * 走连续折线（`THREE.Line`）绘制的曲线种类。
 *
 * 曲线统一（ADR-0061 / R4）后，直线/圆弧/椭圆/多段线/复合曲线与 NURBS 一样
 * 都放在 `data.curves` 里（`segments` 是采样折线、`closed` 表示闭合），不再进
 * 旧 `data.lines` / `data.polylines`。这份清单漏掉 typed kind 时，新建的
 * 直线/圆/弧/椭圆/多段线会被构建出来却**不进绘制层**（属性面板能看到、视口
 * 看不到）。因此这里必须覆盖 `GEO_CURVE_KINDS` 的全部可显示种类。
 */
const SAMPLED_CURVE_KINDS = Object.freeze([
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
])

/**
 * 删除可以走增量脏更新的文档对象类型（P301）：它们都在合批几何里，
 * 不需要为“删除一条”重新采样整份文档。注释/块/曲面/网格不在其中——它们
 * 有独立的 three 对象（Sprite / 展开图元 / 网格），必须整层重建才不残留。
 */
const BATCHABLE_DELETE_KINDS = new Set([
  'point',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
])

/** 覆盖层样式；只在拾取模式切换画布光标。 */
export const GEO_VIEWPORT_STYLES = `
.bio-cad3d-canvas.bio-cad3d-picking {
  cursor: crosshair;
}
.bio-cad3d-geo-hint {
  position: absolute;
  left: 50%;
  bottom: 44px;
  transform: translateX(-50%);
  max-width: calc(100% - var(--bio-space-8));
  padding: var(--bio-space-1) var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.5 ui-sans-serif, system-ui, sans-serif;
  pointer-events: none;
  z-index: 3;
}
.bio-cad3d-geo-hint[hidden] {
  display: none;
}
/* 框选橡皮筋：半透明矩形；右→左（交叉选择）用实线边框区分方向。 */
.bio-cad3d-box {
  position: absolute;
  left: var(--bio-box-left, 0px);
  top: var(--bio-box-top, 0px);
  width: var(--bio-box-width, 0px);
  height: var(--bio-box-height, 0px);
  border: 1px dashed var(--bio-accent);
  background: var(--bio-sel);
  opacity: 0.45;
  pointer-events: none;
  z-index: 3;
}
.bio-cad3d-box.is-crossing {
  border-style: solid;
}
.bio-cad3d-box[hidden] {
  display: none;
}
/* 捕捉标记：小方框 + 类型文字（端点/中点/中心/网格）。 */
.bio-cad3d-snap {
  position: absolute;
  left: var(--bio-snap-x, 0px);
  top: var(--bio-snap-y, 0px);
  width: 11px;
  height: 11px;
  transform: translate(-50%, -50%);
  border: 1px solid var(--bio-warn);
  pointer-events: none;
  z-index: 4;
}
.bio-cad3d-snap-label {
  position: absolute;
  left: 14px;
  top: -5px;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-warn);
  font: var(--bio-font-xs) / 1.4 ui-sans-serif, system-ui, sans-serif;
  white-space: nowrap;
}
.bio-cad3d-snap[hidden] {
  display: none;
}
`

/** token 读不到时的缺省色（与 `--bio-accent` / `--bio-text-dim` / `--bio-warn` 同值）。 */
const FALLBACK_COLORS = Object.freeze({
  point: 0x4cc2ff,
  line: 0xa9b8c6,
  surface: 0x4cc2ff,
  selected: 0xffb454,
  /** 锁定对象的灰：`--bio-text-dim` 读不到时用它，灰度足够低但不至于看不见。 */
  locked: 0x8b929c,
  /** 控制点/控制网：与普通点（蓝）/选中（橙）都区分开的青绿。 */
  control: 0x2fd6a5,
})

/** 顶点/边子对象拾取的屏幕收口半径（px）：比点/线对象拾取更紧，避免误选。 */
const MESH_SUB_PICK_RADIUS_PX = 12

/**
 * 合批阈值（P295）：小文档继续走"每对象一个 three 对象"的既有路径，
 * 让全部小夹具真机验收与基线行为**完全一致**；只有对象数达到阈值才合批。
 * 10 万曲线文档远超阈值，收益在规模侧。
 */
const CURVE_BATCH_THRESHOLD = 256
const POINT_BATCH_THRESHOLD = 128
const MESH_SUB_EDGE_PICK_RADIUS_PX = 10

/**
 * 曲面/网格合批阈值（P4）：候选数达到阈值才合批。
 *
 * 阈值刻意比曲线（256）低：曲面每个对象都要建几何 + 材质 + 边界线，
 * 单对象成本高得多；64 个曲面已经值得合并，而小文档（验收夹具里的几个面）
 * 继续走逐对象路径，保证既有逐对象语义/材质计数完全不变。
 */
const SURFACE_BATCH_THRESHOLD = 64
/** M3：B-Rep bbox 占位合批阈值（可见占位少于该数保持逐对象，口径与 M1/M2 一致）。 */
const BREP_BATCH_THRESHOLD = 512
/** 曲面 LOD：屏幕直径 < 18 px 用 bbox 占位；回到 > 36 px 才恢复完整网格（滞回）。 */
const SURFACE_LOD_PROXY_PX = 18
const SURFACE_LOD_FULL_PX = 36
/** 三角形太少时 LOD 只多一次 draw call 不省几何，保持完整网格。 */
const SURFACE_LOD_MIN_TRIANGLES = 64

function readTokenColor(doc, token, fallback) {
  try {
    const value = globalThis.getComputedStyle?.(doc?.documentElement)?.getPropertyValue(token)?.trim()
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
      return Number.parseInt(value.slice(1), 16)
    }
  } catch {
    // 无 DOM / 无样式环境：用缺省色。
  }
  return fallback
}

/** 普通对象（非 null/数组）：子对象状态/拾取参数校验用。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * ByLayer 颜色：对象/图层给的 `#RRGGBB` 优先，没有时回落到主题色。
 * 数值解析放在这里，`geo-model` 只负责给出字符串，不知道 three 的颜色口径。
 */
function colorFromDefinition(definition, fallback) {
  const value = definition?.color
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
    return Number.parseInt(value.slice(1), 16)
  }
  return fallback
}

function pointMaterial(color, size, opacity = 0.95) {
  return new THREE.PointsMaterial({
    color,
    size,
    sizeAttenuation: false,
    transparent: true,
    opacity,
    depthWrite: false,
  })
}

/** P2 验收摘要的 32 位混合（数量级 0.1 mm 量化，和几何指纹同口径）。 */
function digestMixNumber(hash, value) {
  const quantized = Math.round((Number.isFinite(value) ? value : 0) * 10000)
  return Math.imul((hash ^ (quantized >>> 0)) >>> 0, 16777619) >>> 0
}

function digestMixString(hash, text) {
  let next = hash
  for (let index = 0; index < text.length; index += 1) {
    next = Math.imul((next ^ text.charCodeAt(index)) >>> 0, 16777619) >>> 0
  }
  return next
}

function digestObjectHash(id, text) {
  return digestMixString(2166136261 >>> 0, `${id}|${text}`)
}

/**
 * 在视口里挂几何覆盖层。
 *
 * @param {object} session 几何会话（subscribe/getState）
 * @param {object} view `viewport.js` 暴露的 `{scene,camera,renderer,domElement,controls,requestRender,addBoundsProvider}`
 * @param {{
 *   onPick?: (hit: {id:string, kind:string, distance:number}|null, modifiers:object, pointer:{clientX:number, clientY:number}) => void,
 *   onDoubleClick?: () => void,
 *   onKeyDown?: (event: KeyboardEvent) => void,
 *   surfaceSession?: {subscribe: Function, get: Function},
 *   cplane?: object,
 *   gridEnabled?: boolean,
 *   gumballEnabled?: boolean,
 * }} [options]
 * @returns {{
 *   dispose: () => void,
 *   project: (id:string) => {x:number, y:number}|null,
 *   setPicking: (on:boolean) => void,
 *   pickAt: (clientX:number, clientY:number) => object|null,
 *   pickCPlanePoint: (clientX:number, clientY:number) => object|null,
 *   setHint: (text:string) => void,
 *   setCPlane: (plane:object) => object,
 *   getCPlane: () => object,
 *   setGridVisible: (enabled:boolean) => boolean,
 *   cplaneGridInfo: () => {present:boolean, visible:boolean, generation:number},
 * }}
 */
export function createGeoViewportOverlay(session, view, options = {}) {
  const scene = view?.scene
  const camera = view?.camera
  const renderer = view?.renderer
  const element = view?.domElement ?? renderer?.domElement
  /** 生成曲面的内核网格会话（P172）；测试/无内核环境下可以为空。 */
  const surfaceSession = options.surfaceSession ?? null
  /**
   * 中性 Brep 显示网格的解析器（M2-B）：返回三角化调度器缓存里的网格，或 null。
   * 视口不 fetch、不写文档；缓存失效（几何变了）由调度器/本函数一起兜住。
   */
  const brepMeshSource = options.brepMesh ?? null
  function brepMeshFor(id, brep) {
    if (typeof brepMeshSource === 'function') {
      try {
        return brepMeshSource(id, brep) ?? null
      } catch {
        return null
      }
    }
    if (brepMeshSource instanceof Map) return brepMeshSource.get(id) ?? null
    return null
  }
  /** M3：该 Brep 当前画的是粗档还是细档（null=未知/未缓存）。 */
  function brepMeshTierFor(id) {
    if (brepMeshTierSource === null) return null
    try {
      const tier = brepMeshTierSource(id)
      return tier === 'fine' ? 'fine' : tier === 'coarse' ? 'coarse' : null
    } catch {
      return null
    }
  }
  /** P4：合批开关/阈值来自覆盖层创建参数（重建的 options 是重建参数，不是这些）。 */
  const surfaceBatchEnabled = options.surfaceBatch !== false
  const surfaceBatchThreshold = Number.isInteger(options.surfaceBatchThreshold)
    ? options.surfaceBatchThreshold
    : SURFACE_BATCH_THRESHOLD
  /**
   * M3：B-Rep bbox 占位合批开关/阈值。小文档（< threshold 个占位）保持逐对象，
   * 保证 M1/M2 的既有像素/拾取口径不变；大文档（206 MiB 全量 30,552 Brep）
   * 才合批。
   */
  let brepBatchEnabled = options.brepBatch !== false
  const brepBatchThreshold = Number.isInteger(options.brepBatchThreshold)
    ? options.brepBatchThreshold
    : BREP_BATCH_THRESHOLD
  const brepBatchRecordsPerChunk = Number.isInteger(options.brepBatchRecordsPerChunk)
    ? options.brepBatchRecordsPerChunk
    : BREP_BATCH_RECORDS_PER_CHUNK
  /** 粗档/细档状态查询（M3）：调度器 info(id).tier；缺省视为未知（只补粗档）。 */
  const brepMeshTierSource =
    typeof options.brepMeshTier === 'function' ? options.brepMeshTier : null
  if (scene === undefined || camera === undefined || element === undefined) {
    return {
      dispose() {},
      project: () => null,
      setPicking() {},
      pickAt: () => null,
      bodyInfo: () => null,
      bodyObjects: () => [],
      pickCPlanePoint: () => null,
      setHint() {},
      // 交互式绘制（P236）：没有视口时状态机仍可跑，但没有可画的橡皮筋。
      setDrawActive: (on) => on === true,
      setDrawPreview: () => null,
      drawPreviewInfo: () => ({
        visible: false,
        points: [],
        closed: false,
        mode: null,
        cursor: null,
        objectCount: 0,
      }),
      // P245：SDF 预览没有视口时不画，但接口保持可调用（不抛异常）。
      setSdfPreview: () => null,
      sdfPreviewInfo: () => ({
        visible: false,
        objectId: null,
        triangleCount: 0,
        vertexCount: 0,
        objectCount: 0,
        bounds: null,
      }),
      sdfPreviewObjects: () => [],
      // P246/M1：网格编辑预览没有视口时不画，但接口保持可调用（不抛异常）。
      setMeshEditPreview: () => null,
      meshEditPreviewInfo: () => ({
        visible: false,
        objectId: null,
        op: null,
        triangleCount: 0,
        vertexCount: 0,
        objectCount: 0,
      }),
      // S5/P258：原生控制网与曲面分析覆盖层同理（没有视口时保持可调用）。
      setControlNet: () => ({
        visible: false,
        surfaceId: null,
        poleCount: 0,
        segmentCount: 0,
        objectCount: 0,
      }),
      controlNetInfo: () => ({
        visible: false,
        surfaceId: null,
        poleCount: 0,
        segmentCount: 0,
        objectCount: 0,
      }),
      setControlNetEditable: (on) => on === true,
      controlNetMarkers: () => [],
      controlNetDragInfo: () => null,
      pickControlNetPoleAt: () => null,
      setSurfaceAnalysis: () => ({
        visible: false,
        objectId: null,
        mode: null,
        objectCount: 0,
      }),
      surfaceAnalysisInfo: () => ({
        visible: false,
        objectId: null,
        mode: null,
        objectCount: 0,
      }),
      // P253/M5：只读分析覆盖层与网格显示开关同理（没有视口时保持可调用）。
      setMeshAnalysis: () => ({
        visible: false,
        objectId: null,
        mode: null,
        objectCount: 0,
      }),
      meshAnalysisInfo: () => ({
        visible: false,
        objectId: null,
        mode: null,
        objectCount: 0,
      }),
      setMeshDisplayOptions: () => ({
        normals: { enabled: false, objectId: null, segmentCount: 0 },
        meshMaterialCount: 0,
      }),
      meshDisplayInfo: () => ({
        normals: { enabled: false, objectId: null, segmentCount: 0 },
        meshMaterialCount: 0,
      }),
      setCPlane: () => normalizeCPlane(options.cplane ?? WORLD_CPLANE),
      getCPlane: () => normalizeCPlane(options.cplane ?? WORLD_CPLANE),
      // P271：没有视口时网格不画，但显示开关保持可调用（不抛异常）。
      setGridVisible: (enabled) => enabled !== false,
      cplaneGridInfo: () => ({
        present: false,
        visible: false,
        generation: 0,
      }),
      // P200 子对象：没有视口时拾取/高亮都不可用，但接口保持可调用（不抛异常）。
      pickMeshFaceAt: () => null,
      setSubSelection: () => ({ selection: null, text: '子对象：无', highlighted: false }),
      subSelectionInfo: () => ({
        selection: null,
        text: '子对象：无',
        highlighted: false,
        highlightObjectCount: 0,
      }),
      // 控制点（阶段 A）：没有视口时开关仍可调用，但没有可画的覆盖层。
      setControlPoints: (enabled) => enabled === true,
      // Gumball 开关（P270）：没有视口时只回报状态，没有可隐藏/重建的组。
      setGumballEnabled: (enabled) => enabled === true,
      controlPointInfo: () => ({
        enabled: false,
        objectIds: [],
        objectCount: 0,
        groupCount: 0,
        pointCount: 0,
        virtualPointCount: 0,
        segmentCount: 0,
        markerCount: 0,
        selectedCount: 0,
      }),
      controlPointMarkers: () => [],
      controlPointDragInfo: () => null,
      pickControlPointAt: () => null,
      controlPointBoxSelect: () => ({ ok: false, reason: '三维视口尚未就绪。' }),
      // 命名视图（P212）：没有视口时相机状态不可读写，接口保持可调用。
      cameraState: () => null,
      setCameraState: () => ({ ok: false, message: '三维视口尚未就绪，无法加载视图。' }),
      // M2-B：没有视口时不调度/不画，但接口保持可调用（不抛异常）。
      collectBrepTessellationCandidates: () => [],
      updateBrepMesh: () => false,
      brepMeshInfo: () => ({ cached: false, triangleCount: 0, vertexCount: 0 }),
      brepVisualInfo: () => ({
        objects: 0,
        meshObjects: 0,
        bboxPicks: 0,
        batched: false,
        batchedEntry: false,
      }),
    }
  }

  const doc = element.ownerDocument ?? globalThis.document
  const colors = {
    point: readTokenColor(doc, '--bio-accent', FALLBACK_COLORS.point),
    line: readTokenColor(doc, '--bio-text-dim', FALLBACK_COLORS.line),
    surface: readTokenColor(doc, '--bio-accent', FALLBACK_COLORS.surface),
    selected: readTokenColor(doc, '--bio-warn', FALLBACK_COLORS.selected),
    locked: readTokenColor(doc, '--bio-text-dim', FALLBACK_COLORS.locked),
    control: readTokenColor(doc, '--bio-success', FALLBACK_COLORS.control),
    text: readTokenColor(doc, '--bio-text', FALLBACK_COLORS.line),
  }

  const root = new THREE.Group()
  root.name = 'bio-geo-overlay'
  scene.add(root)

  /* ── 控制点模式（阶段 A）：只画覆盖层，点对象本身仍是唯一可拖拽真值 ── */

  /**
   * 控制点模式开关由命令层持有（`geo-controlpoints.js` 的
   * `createControlPointState`），这里只存一份镜像并订阅重绘：
   *  - 视口不自己决定“哪些对象该显示控制点”，只用纯函数算焦点对象；
   *  - 控制点标记**不参与拾取**：底层 `pt-N` 点对象已经可拾取，多点一份
   *    命中目标只会让点选优先级出现重复；
   *  - 标记用小方块纹理 + 青绿色，与普通圆点区分；选中控制点用橙色。
   */
  let controlPointMode = options.controlPoints?.get?.()?.enabled === true
  let controlPointTexture = null
  /** 本次重建实际画出的曲线（调试/验收读；证明样式开关没有漏掉某个 kind）。 */
  let curveRenderInfo = { count: 0, ids: [], kinds: [] }
  /** 本次重建实际画出的多段线（顶点/线段数；P267 验证据此确认偶数段没丢）。 */
  let polylineRenderInfo = { count: 0, entries: [] }
  let controlPointRenderInfo = {
    enabled: controlPointMode,
    objectIds: [],
    objectCount: 0,
    groupCount: 0,
    pointCount: 0,
    segmentCount: 0,
    markerCount: 0,
  }
  /**
   * 虚拟控制点的屏幕/世界坐标与拾取入口。
   *
   * 标记点用两个 `THREE.Points`（普通/选中）批量画；Raycaster 命中 Points 时
   * 给的 `index` 就是该批次里的序号，所以这里按同一顺序保存描述，拾取只查表。
   */
  let controlPointMarkerSets = []
  /** 拖动中的本地预览（不写文档）：按控制点引用键保存新坐标。 */
  let controlPointPreviews = []
  /** 当前控制点拖拽（pointerdown 起、pointerup/取消止）。 */
  let controlPointDrag = null

  /**
   * 交互式绘制（P236）：橡皮筋预览 + 光标取点。
   *
   * 预览是**纯客户端临时几何**：独立 Group 不进文档、不参与拾取，也不随
   * `rebuild()` 清理（否则每次文档变化都会把橡皮筋闪掉）。命令层通过
   * `setDrawPreview` 更新，`setDrawActive` 打开/关闭光标取点通道。
   */
  let drawActive = false
  const drawPreviewGroup = new THREE.Group()
  drawPreviewGroup.name = 'bio-geo-draw-preview'
  scene.add(drawPreviewGroup)
  let drawPreviewState = { visible: false, points: [], closed: false, mode: null, cursor: null }

  /**
   * SDF 预览（P245）：服务端内核返回的近似网格，只画不拾取。
   *
   * 独立 Group、不随文档 `rebuild()` 清理：SDF 树在客户端会话里，文档变化
   * （例如把预览转成网格对象）不应该把预览闪掉；预览的清理由命令层显式
   * `setSdfPreview(null)` 负责。材质用主题 success 色 + 半透明，和文档网格
   * （accent 蓝）区分；不参与 Raycaster，避免抢已有对象的点选。
   */
  const sdfPreviewGroup = new THREE.Group()
  sdfPreviewGroup.name = 'bio-geo-sdf-preview'
  scene.add(sdfPreviewGroup)
  let sdfPreviewState = {
    visible: false,
    objectId: null,
    triangleCount: 0,
    vertexCount: 0,
  }
  /** P301：预览也参与拾取/框选，并跟随 SDF 会话的选中态换高亮色。 */
  let sdfPreviewSelected = null
  let sdfPreviewBounds = null
  let sdfPreviewSource = null

  /**
   * 网格编辑预览（P246/M1）：Weld/Unweld/清理/法向/补洞在**写文档前**被内核
   * 算过一遍，结果以半透明网格盖在原对象上，让用户先看到"确认后长什么样"。
   *
   * 与 SDF 预览同一取舍：独立 Group、不随文档 rebuild() 清理（文档还没变）、
   * 不参与 Raycaster（不抢已有对象的点选），清理由命令层显式
   * `setMeshEditPreview(null)` 负责。材质用主题 accent 色，与 SDF 的 success
   * 色区分；线框叠加顶边，顶点数/三角数由预览状态报告。
   */
  const meshEditPreviewGroup = new THREE.Group()
  meshEditPreviewGroup.name = 'bio-geo-mesh-edit-preview'
  scene.add(meshEditPreviewGroup)
  let meshEditPreviewState = {
    visible: false,
    objectId: null,
    op: null,
    triangleCount: 0,
    vertexCount: 0,
  }

  /**
   * 曲面命令行实时预览（P289）：提示会话每改一次参数，把内核临时面（create →
   * tessellate → dispose）的网格交到这里。
   *
   * 与 SDF/网格编辑预览同一取舍：独立 Group、不随文档 rebuild() 清理（文档还
   * 没变）、不参与 Raycaster（不抢已有对象的点选）；清理由命令层显式
   * `setSurfacePreview(null)` 负责——取消/提交/失败都要清，否则会留下一张
   * 永远不写进文档的“幽灵面”。
   */
  const surfacePreviewGroup = new THREE.Group()
  surfacePreviewGroup.name = 'bio-geo-surface-preview'
  scene.add(surfacePreviewGroup)
  let surfacePreviewState = {
    visible: false,
    kind: null,
    triangleCount: 0,
    vertexCount: 0,
  }

  /**
   * 网格只读分析覆盖层（M5/P253）：曲率 / 拔模角 / 边界与非流形边 / 法向。
   *
   * 与编辑预览同一取舍：独立 Group、**只画不拾取**、不写文档。分析结果由
   * `/api/mesh/analyze` 算（内核权威数字），视口只负责把逐顶点/逐面值映射成颜色；
   * 清理由命令层显式 `setMeshAnalysis(null)` 或文档重建（`clearOverlay`）负责。
   *
   * 颜色语义：
   *  - 曲率：蓝（低）→ 青 → 绿 → 黄 → 红（高），对 min..max 线性映射；
   *  - 拔模角：红 = 倒扣（<0°）、橙 = 0..3° 拔模不足、绿 = ≥3°（可脱模）；
   *  - 边界边 = 主题 warning，非流形边 = 主题 danger（选中色）；
   *  - 法向 = 顶点法向短线（只对当前对象，避免整场网格把画面糊住）。
   */
  const meshAnalysisGroup = new THREE.Group()
  meshAnalysisGroup.name = 'bio-geo-mesh-analysis'
  scene.add(meshAnalysisGroup)
  let meshAnalysisState = {
    visible: false,
    objectId: null,
    mode: null,
    kind: null,
    vertexValueCount: 0,
    faceValueCount: 0,
    min: null,
    max: null,
    direction: null,
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    segmentCount: 0,
  }
  /** 网格显示选项（M5/P253）：法向/背面/线框/平滑。只作用网格面，不碰点线曲面。 */
  let meshDisplayOptions = {
    normals: false,
    backface: true,
    wireframe: false,
    smooth: true,
  }
  /** 本层创建的网格面材质（`addMesh` 登记）；显示选项只刷新这些。 */
  let meshMaterials = []
  /** 法向覆盖层当前画的对象（null = 没画）。 */
  let meshNormalsInfo = { enabled: false, objectId: null, segmentCount: 0 }

  function disposeMeshAnalysisObjects() {
    for (const child of [...meshAnalysisGroup.children]) {
      meshAnalysisGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
  }

  /** 曲率 → 颜色（蓝→青→绿→黄→红）；`t` 已归一化到 0..1。 */
  function curvatureColor(t) {
    const value = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0.5
    const stops = [
      [0.22, 0.55, 1.0],
      [0.0, 0.9, 0.95],
      [0.25, 0.85, 0.35],
      [1.0, 0.85, 0.2],
      [1.0, 0.28, 0.25],
    ]
    const scaled = value * (stops.length - 1)
    const index = Math.min(stops.length - 2, Math.floor(scaled))
    const local = scaled - index
    const from = stops[index]
    const to = stops[index + 1]
    return [
      from[0] + (to[0] - from[0]) * local,
      from[1] + (to[1] - from[1]) * local,
      from[2] + (to[2] - from[2]) * local,
    ]
  }

  /** 拔模角 → 颜色：倒扣红、0..3° 橙、≥3° 绿（5° 参考线）。 */
  function draftColor(angleDeg) {
    if (!Number.isFinite(angleDeg)) return [0.7, 0.7, 0.7]
    if (angleDeg < 0) return [0.95, 0.25, 0.22]
    if (angleDeg < 3) return [1.0, 0.6, 0.15]
    return [0.25, 0.82, 0.38]
  }

  /** 法向覆盖层的世界坐标线段（位置 + 法向 × 长度）。 */
  function normalsSegments(record) {
    const positions = record?.positions
    if (positions === undefined || positions.length < 9) {
      return { positions: [], segmentCount: 0 }
    }
    const normals = record.normals
    const vertexCount = Math.floor(positions.length / 3)
    // 长度按包围盒对角线取 4%，避免大模型上法向线看不见、小模型上糊成一团。
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let index = 0; index < positions.length; index += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], positions[index + axis])
        max[axis] = Math.max(max[axis], positions[index + axis])
      }
    }
    let diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])
    if (!(diagonal > 0)) diagonal = 1
    const scale = diagonal * 0.04
    const values = []
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      if (normals === undefined || normals === null) continue
      const nx = normals[vertex * 3]
      const ny = normals[vertex * 3 + 1]
      const nz = normals[vertex * 3 + 2]
      const px = positions[vertex * 3]
      const py = positions[vertex * 3 + 1]
      const pz = positions[vertex * 3 + 2]
      if (
        !Number.isFinite(px) ||
        !Number.isFinite(py) ||
        !Number.isFinite(pz) ||
        !Number.isFinite(nx) ||
        !Number.isFinite(ny) ||
        !Number.isFinite(nz)
      ) {
        continue
      }
      values.push(px, py, pz, px + nx * scale, py + ny * scale, pz + nz * scale)
    }
    return { positions: values, segmentCount: values.length / 6 }
  }

  /**
   * 设置/清除分析覆盖层。
   *
   * `analysis` 形状：`{objectId, mode:'curvature'|'draft'|'edges'|'normals',
   * values?, min?, max?, direction?, boundaryEdges?, nonManifoldEdges?}`；
   * null/缺对象时只清空（返回可见性快照，不抛）。
   */
  function setMeshAnalysis(analysis) {
    disposeMeshAnalysisObjects()
    const reset = {
      visible: false,
      objectId: null,
      mode: null,
      kind: null,
      vertexValueCount: 0,
      faceValueCount: 0,
      min: null,
      max: null,
      direction: null,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      segmentCount: 0,
    }
    if (analysis === null || typeof analysis !== 'object') {
      meshAnalysisState = reset
      view.requestRender?.()
      return meshAnalysisInfo()
    }
    const objectId = typeof analysis.objectId === 'string' ? analysis.objectId : null
    const record = objectId === null ? undefined : meshGeometryById.get(objectId)
    const mode = typeof analysis.mode === 'string' ? analysis.mode : null
    if (record === undefined || mode === null) {
      meshAnalysisState = { ...reset, objectId }
      view.requestRender?.()
      return meshAnalysisInfo()
    }
    const positions = record.positions
    const indices = record.indices

    if (mode === 'curvature') {
      const values = Array.isArray(analysis.values) ? analysis.values : []
      const min = Number.isFinite(analysis.min) ? analysis.min : 0
      const max = Number.isFinite(analysis.max) ? analysis.max : 0
      const span = max - min
      const colors = []
      const vertexCount = Math.floor(positions.length / 3)
      for (let vertex = 0; vertex < vertexCount; vertex += 1) {
        const value = Number.isFinite(values[vertex]) ? values[vertex] : min
        const t = span > 1e-12 ? (value - min) / span : 0.5
        const color = curvatureColor(t)
        colors.push(color[0], color[1], color[2])
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(positions), 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geometry.setIndex(Array.from(indices))
      geometry.computeVertexNormals()
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.renderOrder = 4
      mesh.userData.bioMeshAnalysis = 'curvature'
      meshAnalysisGroup.add(mesh)
      meshAnalysisState = {
        ...reset,
        visible: true,
        objectId,
        mode,
        kind: typeof analysis.curvature === 'string' ? analysis.curvature : 'gaussian',
        vertexValueCount: values.length,
        min,
        max,
        segmentCount: 1,
      }
    } else if (mode === 'draft') {
      const values = Array.isArray(analysis.values) ? analysis.values : []
      const draftPositions = []
      const draftColors = []
      const triangleCount = Math.floor(indices.length / 3)
      for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const ia = indices[triangle * 3]
        const ib = indices[triangle * 3 + 1]
        const ic = indices[triangle * 3 + 2]
        if (ia === undefined || ib === undefined || ic === undefined) continue
        const color = draftColor(values[triangle])
        for (const vertex of [ia, ib, ic]) {
          draftPositions.push(
            positions[vertex * 3],
            positions[vertex * 3 + 1],
            positions[vertex * 3 + 2],
          )
          draftColors.push(color[0], color[1], color[2])
        }
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(draftPositions, 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(draftColors, 3))
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.renderOrder = 4
      mesh.userData.bioMeshAnalysis = 'draft'
      meshAnalysisGroup.add(mesh)
      meshAnalysisState = {
        ...reset,
        visible: true,
        objectId,
        mode,
        kind: 'draft',
        faceValueCount: values.length,
        min: Number.isFinite(analysis.min) ? analysis.min : null,
        max: Number.isFinite(analysis.max) ? analysis.max : null,
        direction: Array.isArray(analysis.direction) ? [...analysis.direction] : null,
        segmentCount: 1,
      }
    } else if (mode === 'edges') {
      // 与面板点击高亮同一份拓扑：边界边 warning、非流形边 danger；两种颜色画进
      // 同一个 LineSegments（顶点色），避免两条 draw call 的可见性不同步。
      const topology = record.topology
      if (topology === null || typeof topology !== 'object' || !Array.isArray(topology.edges)) {
        meshAnalysisState = { ...reset, objectId }
        view.requestRender?.()
        return meshAnalysisInfo()
      }
      const showBoundary = analysis.boundary !== false
      const showNonManifold = analysis.nonManifold !== false
      const edgePositions = []
      const edgeColors = []
      for (const edge of topology.edges) {
        const isBoundary = showBoundary && edge.count === 1
        const isNonManifold = showNonManifold && edge.count >= 3
        if (!isBoundary && !isNonManifold) continue
        const ax = positions[edge.a * 3]
        const ay = positions[edge.a * 3 + 1]
        const az = positions[edge.a * 3 + 2]
        const bx = positions[edge.b * 3]
        const by = positions[edge.b * 3 + 1]
        const bz = positions[edge.b * 3 + 2]
        if (
          !Number.isFinite(ax) ||
          !Number.isFinite(ay) ||
          !Number.isFinite(az) ||
          !Number.isFinite(bx) ||
          !Number.isFinite(by) ||
          !Number.isFinite(bz)
        ) {
          continue
        }
        const color = isBoundary ? [1.0, 0.78, 0.2] : [1.0, 0.3, 0.3]
        edgePositions.push(ax, ay, az, bx, by, bz)
        edgeColors.push(color[0], color[1], color[2], color[0], color[1], color[2])
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(edgeColors, 3))
      const material = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      })
      const lines = new THREE.LineSegments(geometry, material)
      lines.renderOrder = 6
      lines.userData.bioMeshAnalysis = 'edges'
      meshAnalysisGroup.add(lines)
      meshAnalysisState = {
        ...reset,
        visible: edgePositions.length > 0,
        objectId,
        mode,
        kind: 'edges',
        boundaryEdges: Number.isFinite(analysis.boundaryEdges)
          ? analysis.boundaryEdges
          : topology.boundaryEdgeCount,
        nonManifoldEdges: Number.isFinite(analysis.nonManifoldEdges)
          ? analysis.nonManifoldEdges
          : topology.nonManifoldEdgeCount,
        segmentCount: edgePositions.length / 6,
      }
    } else if (mode === 'normals') {
      const segment = normalsSegments(record)
      if (segment.positions.length < 6) {
        meshAnalysisState = { ...reset, objectId }
        view.requestRender?.()
        return meshAnalysisInfo()
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(segment.positions, 3))
      const material = new THREE.LineBasicMaterial({
        color: colors.control,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      })
      const lines = new THREE.LineSegments(geometry, material)
      lines.renderOrder = 7
      lines.userData.bioMeshAnalysis = 'normals'
      meshAnalysisGroup.add(lines)
      meshAnalysisState = {
        ...reset,
        visible: true,
        objectId,
        mode,
        kind: 'normals',
        segmentCount: segment.segmentCount,
      }
    } else {
      meshAnalysisState = { ...reset, objectId }
    }
    view.requestRender?.()
    return meshAnalysisInfo()
  }

  /** 分析覆盖层状态（验收断言"真的进了渲染层"，而不只是命令返回 ok）。 */
  function meshAnalysisInfo() {
    return {
      ...meshAnalysisState,
      objectCount: meshAnalysisGroup.children.length,
    }
  }

  /* ───────────── S5/P258：曲面只读分析覆盖层（曲率 / 拔模 / 断面） ───────────── */

  /**
   * 曲面分析覆盖层：与网格分析**同一套颜色语义**，只是几何来源不同。
   *
   * 网格分析从 `meshGeometryById`（文档网格对象）取几何；曲面分析从
   * `surfaceSession.get(objectId).mesh`（内核 tessellate 的结果）取——这正是
   * 视口画那张曲面用的同一份网格，所以着色不会与曲面错位。
   *
   * 断面只画线段（`segments` 每 6 个数一段），统计不画（只进面板）。
   */
  const surfaceAnalysisGroup = new THREE.Group()
  surfaceAnalysisGroup.name = 'bio-geo-surface-analysis'
  scene.add(surfaceAnalysisGroup)
  let surfaceAnalysisState = {
    visible: false,
    objectId: null,
    mode: null,
    kind: null,
    vertexValueCount: 0,
    faceValueCount: 0,
    min: null,
    max: null,
    segmentCount: 0,
    totalLength: null,
  }

  function disposeSurfaceAnalysisObjects() {
    for (const child of [...surfaceAnalysisGroup.children]) {
      surfaceAnalysisGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
  }

  function surfaceAnalysisInfo() {
    return {
      ...surfaceAnalysisState,
      objectCount: surfaceAnalysisGroup.children.length,
    }
  }

  /**
   * 设置/清除曲面分析覆盖层。
   *
   * `analysis` 形状：`{objectId, mode:'curvature'|'draft'|'section', values?,
   * min?, max?, segments?, segmentCount?, totalLength?}`；null/缺网格时只清空
   * （返回可见性快照，不抛）。
   */
  function setSurfaceAnalysis(analysis) {
    disposeSurfaceAnalysisObjects()
    const reset = {
      visible: false,
      objectId: null,
      mode: null,
      kind: null,
      vertexValueCount: 0,
      faceValueCount: 0,
      min: null,
      max: null,
      segmentCount: 0,
      totalLength: null,
    }
    if (analysis === null || typeof analysis !== 'object') {
      surfaceAnalysisState = reset
      view.requestRender?.()
      return surfaceAnalysisInfo()
    }
    const objectId = typeof analysis.objectId === 'string' ? analysis.objectId : null
    const record = objectId === null ? undefined : surfaceSession?.get?.(objectId)
    const mode = typeof analysis.mode === 'string' ? analysis.mode : null
    const mesh = record?.mesh
    if (
      mesh === undefined ||
      mesh === null ||
      !Array.isArray(mesh.positions) ||
      !Array.isArray(mesh.indices) ||
      mode === null
    ) {
      surfaceAnalysisState = { ...reset, objectId }
      view.requestRender?.()
      return surfaceAnalysisInfo()
    }
    const positions = mesh.positions
    const indices = mesh.indices

    if (mode === 'curvature') {
      const values = Array.isArray(analysis.values) ? analysis.values : []
      const min = Number.isFinite(analysis.min) ? analysis.min : 0
      const max = Number.isFinite(analysis.max) ? analysis.max : 0
      const span = max - min
      const vertexCount = Math.floor(positions.length / 3)
      const colors = []
      for (let vertex = 0; vertex < vertexCount; vertex += 1) {
        const value = Number.isFinite(values[vertex]) ? values[vertex] : min
        const t = span > 1e-12 ? (value - min) / span : 0.5
        const color = curvatureColor(t)
        colors.push(color[0], color[1], color[2])
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(positions), 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geometry.setIndex(indices)
      geometry.computeVertexNormals()
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const object = new THREE.Mesh(geometry, material)
      object.renderOrder = 4
      object.userData.bioSurfaceAnalysis = 'curvature'
      surfaceAnalysisGroup.add(object)
      surfaceAnalysisState = {
        ...reset,
        visible: true,
        objectId,
        mode,
        kind: typeof analysis.curvature === 'string' ? analysis.curvature : 'gaussian',
        vertexValueCount: values.length,
        min,
        max,
        segmentCount: 1,
      }
    } else if (mode === 'draft') {
      const values = Array.isArray(analysis.values) ? analysis.values : []
      const draftPositions = []
      const draftColors = []
      const triangleCount = Math.floor(indices.length / 3)
      for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const ia = indices[triangle * 3]
        const ib = indices[triangle * 3 + 1]
        const ic = indices[triangle * 3 + 2]
        if (ia === undefined || ib === undefined || ic === undefined) continue
        const color = draftColor(values[triangle])
        for (const vertex of [ia, ib, ic]) {
          draftPositions.push(
            positions[vertex * 3],
            positions[vertex * 3 + 1],
            positions[vertex * 3 + 2],
          )
          draftColors.push(color[0], color[1], color[2])
        }
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(draftPositions, 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(draftColors, 3))
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const object = new THREE.Mesh(geometry, material)
      object.renderOrder = 4
      object.userData.bioSurfaceAnalysis = 'draft'
      surfaceAnalysisGroup.add(object)
      surfaceAnalysisState = {
        ...reset,
        visible: true,
        objectId,
        mode,
        kind: 'draft',
        faceValueCount: values.length,
        min: Number.isFinite(analysis.min) ? analysis.min : null,
        max: Number.isFinite(analysis.max) ? analysis.max : null,
        segmentCount: 1,
      }
    } else if (mode === 'section') {
      const segments = Array.isArray(analysis.segments) ? analysis.segments : []
      const linePositions = []
      for (let index = 0; index + 5 < segments.length; index += 6) {
        linePositions.push(
          segments[index],
          segments[index + 1],
          segments[index + 2],
          segments[index + 3],
          segments[index + 4],
          segments[index + 5],
        )
      }
      if (linePositions.length >= 6) {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute(
          'position',
          new THREE.Float32BufferAttribute(linePositions, 3),
        )
        const material = new THREE.LineBasicMaterial({
          color: colors.selected,
          transparent: true,
          opacity: 0.95,
        })
        const lines = new THREE.LineSegments(geometry, material)
        lines.renderOrder = 6
        lines.userData.bioSurfaceAnalysis = 'section'
        surfaceAnalysisGroup.add(lines)
      }
      surfaceAnalysisState = {
        ...reset,
        visible: true,
        objectId,
        mode,
        kind: 'section',
        segmentCount:
          Number.isFinite(analysis.segmentCount) ? analysis.segmentCount : linePositions.length / 6,
        totalLength: Number.isFinite(analysis.totalLength) ? analysis.totalLength : null,
      }
    } else {
      surfaceAnalysisState = { ...reset, objectId }
    }
    view.requestRender?.()
    return surfaceAnalysisInfo()
  }

  /* ───────── S5/P258：原生控制网覆盖层（未修剪 B 样条面 + 极点 + 控制网） ───────── */

  /**
   * 控制网覆盖层是**独立 Group**，不参与文档选择/拾取优先级：
   *  - 曲面（未修剪面）用半透明 `MeshStandardMaterial` 画，只做视觉参考；
   *  - 控制网线段青绿色、极点用与控制点相同的小方块纹理（视觉上"这是可拖的
   *    极点"，不是普通顶点）；
   *  - 极点标记**可拾取**，但只在 `controlNetEditable` 为真时由命令层开启；
   *    拖动只做本地预览，松开时才回调命令层发 SetPole（一条请求/一次重建面）。
   */
  const controlNetGroup = new THREE.Group()
  controlNetGroup.name = 'bio-geo-control-net'
  scene.add(controlNetGroup)
  let controlNetNet = null
  let controlNetFaceState = null
  let controlNetState = {
    visible: false,
    surfaceId: null,
    degreeU: null,
    degreeV: null,
    rational: false,
    poleCount: 0,
    segmentCount: 0,
    triangleCount: 0,
    area: null,
    editable: false,
  }
  let controlNetPoleEntries = []
  let controlNetMarkerSet = null
  /** 拖动预览：用一份"极点已被替换"的 net 覆盖整张控制网（支持多极点同拖）。 */
  let controlNetPreviewNet = null
  /** 极点选择（0 基 u/v；与 `geo-nurbs-surface.js` 的 normalizePoleSelection 同口径）。 */
  let controlNetSelectedPoles = []
  /** 极点框选模式：命令层进入"控制点编辑"后开启，空白拖拽改为框选极点。 */
  let controlNetPoleSelectMode = false
  let controlNetDrag = null
  let controlNetTexture = null
  let controlNetEditable = false

  function disposeControlNetObjects() {
    for (const child of [...controlNetGroup.children]) {
      controlNetGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
    controlNetMarkerSet = null
    controlNetPoleEntries = []
  }

  function controlNetInfo() {
    return { ...controlNetState, objectCount: controlNetGroup.children.length }
  }

  /**
   * 重画控制网覆盖层。
   *
   * `controlNetPreviewNet` 是"极点已被本地替换"的整张控制网（支持多极点同拖），
   * 所以拖动时画面是真的控制网 + 本地预览，松手前不需要服务端往返。
   */
  function renderControlNet() {
    disposeControlNetObjects()
    const reset = {
      visible: false,
      surfaceId: null,
      degreeU: null,
      degreeV: null,
      rational: false,
      poleCount: 0,
      segmentCount: 0,
      triangleCount: 0,
      area: null,
      editable: controlNetEditable,
    }
    if (controlNetNet === null) {
      controlNetState = reset
      view.requestRender?.()
      return controlNetInfo()
    }
    const net = controlNetPreviewNet ?? controlNetNet
    if (controlNetFaceState !== null && controlNetFaceState.mesh !== null) {
      const mesh = controlNetFaceState.mesh
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3))
      geometry.setIndex(mesh.indices)
      geometry.computeVertexNormals()
      const material = new THREE.MeshStandardMaterial({
        color: colors.surface,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        metalness: 0.05,
        roughness: 0.7,
        flatShading: true,
      })
      const object = new THREE.Mesh(geometry, material)
      object.renderOrder = 2
      object.userData.bioControlNetFace = true
      controlNetGroup.add(object)
    }
    const segments = nativeControlNetSegments(net)
    if (segments.length > 0) {
      const linePositions = []
      for (const segment of segments) {
        linePositions.push(
          segment[0][0], segment[0][1], segment[0][2],
          segment[1][0], segment[1][1], segment[1][2],
        )
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3))
      const material = new THREE.LineBasicMaterial({
        color: colors.control,
        transparent: true,
        opacity: 0.95,
      })
      const lines = new THREE.LineSegments(geometry, material)
      lines.renderOrder = 6
      lines.userData.bioControlNet = true
      controlNetGroup.add(lines)
    }
    const poles = nativeControlNetPoles(net)
    controlNetPoleEntries = poles
    if (poles.length > 0) {
      const markerPositions = []
      for (const pole of poles) markerPositions.push(pole.position[0], pole.position[1], pole.position[2])
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(markerPositions, 3))
      const material = pointMaterial(colors.control, 10, 0.98)
      if (controlNetTexture === null) controlNetTexture = controlPointMarkerTexture()
      if (controlNetTexture !== null) {
        material.map = controlNetTexture
        material.needsUpdate = true
      }
      material.depthTest = false
      registerPointMaterial(material)
      const markers = new THREE.Points(geometry, material)
      markers.renderOrder = 7
      markers.userData.bioControlNetPole = true
      controlNetGroup.add(markers)
      controlNetMarkerSet = {
        object: markers,
        entries: poles.map((pole) => ({ u: pole.u, v: pole.v, position: [...pole.position] })),
      }
    }
    // 已选极点：用橙色、更大的标记压在普通极点上（多选/框选/拖拽时的可见反馈）。
    const selectedKeys = new Set(controlNetSelectedPoles.map((entry) => `${entry.u}:${entry.v}`))
    if (poles.length > 0 && selectedKeys.size > 0) {
      const selectedPositions = []
      for (const pole of poles) {
        if (!selectedKeys.has(`${pole.u}:${pole.v}`)) continue
        selectedPositions.push(pole.position[0], pole.position[1], pole.position[2])
      }
      if (selectedPositions.length > 0) {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(selectedPositions, 3))
        const material = pointMaterial(colors.selected, 15, 1)
        if (controlNetTexture === null) controlNetTexture = controlPointMarkerTexture()
        if (controlNetTexture !== null) {
          material.map = controlNetTexture
          material.needsUpdate = true
        }
        material.depthTest = false
        registerPointMaterial(material)
        const selectedMarkers = new THREE.Points(geometry, material)
        selectedMarkers.renderOrder = 8
        selectedMarkers.userData.bioControlNetPoleSelected = true
        controlNetGroup.add(selectedMarkers)
      }
    }
    // 选择集随文档/极点网变化收敛（极点被删/对象换掉时不留悬挂 key）。
    const available = new Set(poles.map((pole) => `${pole.u}:${pole.v}`))
    controlNetSelectedPoles = controlNetSelectedPoles.filter((entry) =>
      available.has(`${entry.u}:${entry.v}`),
    )
    controlNetState = {
      visible: true,
      surfaceId: net.surfaceId,
      degreeU: net.degreeU,
      degreeV: net.degreeV,
      rational: net.rational === true,
      poleCount: poles.length,
      segmentCount: segments.length,
      triangleCount:
        controlNetFaceState !== null && controlNetFaceState.mesh !== null
          ? Math.floor(controlNetFaceState.mesh.indices.length / 3)
          : 0,
      area: controlNetFaceState !== null && Number.isFinite(controlNetFaceState.area)
        ? controlNetFaceState.area
        : null,
      editable: controlNetEditable,
    }
    view.requestRender?.()
    return controlNetInfo()
  }

  /** 显示/清除控制网（null 只清空；返回可见性快照，不抛）。 */
  function setControlNet(payload) {
    if (payload === null || typeof payload !== 'object') {
      controlNetNet = null
      controlNetFaceState = null
      controlNetPreviewNet = null
      controlNetDrag = null
      return renderControlNet()
    }
    controlNetNet = payload.net ?? null
    controlNetFaceState = payload.face ?? null
    controlNetPreviewNet = null
    return renderControlNet()
  }

  /** 极点是否可拖（命令层在"显示控制网"后开启；关闭/切文档时关掉）。 */
  function setControlNetEditable(on) {
    controlNetEditable = on === true
    if (!controlNetEditable) {
      controlNetPreviewNet = null
      controlNetDrag = null
      controlNetSelectedPoles = []
    }
    controlNetState = { ...controlNetState, editable: controlNetEditable }
    return controlNetInfo()
  }

  /** 极点标记（世界坐标 + 屏幕坐标；验收用真实鼠标事件前先拿到位置）。 */
  function controlNetMarkers() {
    const markers = []
    for (const entry of controlNetPoleEntries) {
      const screen = projectPoint(entry.position)
      markers.push({
        u: entry.u,
        v: entry.v,
        position: [...entry.position],
        screen: screen === null ? null : [screen.x, screen.y],
      })
    }
    return markers
  }

  /**
   * 边框内的极点（窗口/交叉对点而言相同）：用屏幕坐标判断，不用世界坐标猜。
   *
   * 与 `geo-nurbs-surface.js` 的 `polesInRect` 同一口径；这里内联一份是为了
   * 让视口不因一个 12 行的判断多一条 import 边（纯函数本身已有单测）。
   */
  function controlNetPolesInRect(dragRect) {
    const markers = controlNetMarkers()
    const x1 = Math.min(dragRect.start.x, dragRect.end.x)
    const x2 = Math.max(dragRect.start.x, dragRect.end.x)
    const y1 = Math.min(dragRect.start.y, dragRect.end.y)
    const y2 = Math.max(dragRect.start.y, dragRect.end.y)
    return markers.filter((marker) => {
      if (marker.screen === null) return false
      const [x, y] = marker.screen
      return x >= x1 && x <= x2 && y >= y1 && y <= y2
    })
  }

  /** 命中一个极点标记（返回 `{u,v,position}`；没有标记/没命中为 null）。 */
  function pickControlNetPoleAt(clientX, clientY) {
    if (controlNetMarkerSet === null) return null
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    )
    camera.updateMatrixWorld()
    raycaster.setFromCamera(pointerNdc, camera)
    raycaster.params.Points.threshold = 10 * worldPerPixel()
    raycaster.params.Line.threshold = 0
    const intersections = raycaster.intersectObjects([controlNetMarkerSet.object], false)
    const first = intersections[0]
    if (first === undefined || !Number.isInteger(first.index)) return null
    const entry = controlNetMarkerSet.entries[first.index]
    if (entry === undefined) return null
    return { u: entry.u, v: entry.v, position: [...entry.position] }
  }

  /** 控制网当前极点坐标（0 基 u/v）；预览时读的是预览网。 */
  function controlNetPolePosition(u, v) {
    const net = controlNetPreviewNet ?? controlNetNet
    const row = Array.isArray(net?.poles) ? net.poles[u] : undefined
    const point = Array.isArray(row) ? row[v] : undefined
    return Array.isArray(point) && point.length === 3 ? [...point] : null
  }

  /** 极点是否在已选集里。 */
  function isControlNetPoleSelected(u, v) {
    return controlNetSelectedPoles.some((entry) => entry.u === u && entry.v === v)
  }

  /**
   * 极点选择集（命令层/验收读）。返回 0 基 u/v + 当前坐标 + 屏幕坐标。
   */
  function controlNetPoleSelection() {
    return controlNetSelectedPoles.map((entry) => {
      const position = controlNetPolePosition(entry.u, entry.v)
      const screen = position === null ? null : projectPoint(position)
      return {
        u: entry.u,
        v: entry.v,
        ...(position === null ? {} : { position }),
        screen: screen === null ? null : [screen.x, screen.y],
      }
    })
  }

  /** 设置极点选择集（命令层点选/框选后回写；畸形项丢弃）。 */
  function setControlNetPoleSelection(selection) {
    if (!Array.isArray(selection)) {
      controlNetSelectedPoles = []
    } else {
      const seen = new Set()
      controlNetSelectedPoles = []
      for (const entry of selection) {
        if (entry === null || typeof entry !== 'object') continue
        if (!Number.isInteger(entry.u) || entry.u < 0) continue
        if (!Number.isInteger(entry.v) || entry.v < 0) continue
        const key = `${entry.u}:${entry.v}`
        if (seen.has(key)) continue
        seen.add(key)
        controlNetSelectedPoles.push({ u: entry.u, v: entry.v })
      }
      controlNetSelectedPoles.sort((a, b) => (a.u === b.u ? a.v - b.v : a.u - b.u))
    }
    renderControlNet()
    return controlNetPoleSelection()
  }

  /** 极点框选模式：开启后空白拖拽改为框选极点（不改对象选择）。 */
  function setControlNetPoleSelectMode(on) {
    controlNetPoleSelectMode = on === true
    if (!controlNetPoleSelectMode) {
      controlNetSelectedPoles = []
      renderControlNet()
    }
    return { enabled: controlNetPoleSelectMode }
  }

  /** 把"整张控制网里被选中的极点"沿 delta 平移，返回预览网（不改 controlNetNet）。 */
  function previewControlNetWithDelta(delta) {
    const base = controlNetNet
    if (base === null || !Array.isArray(base.poles)) return null
    if (!Array.isArray(delta) || delta.length !== 3) return null
    const poles = base.poles.map((row) => row.map((point) => [...point]))
    for (const entry of controlNetDrag?.entries ?? []) {
      const row = poles[entry.u]
      if (!Array.isArray(row) || row[entry.v] === undefined) continue
      row[entry.v] = [
        entry.start[0] + delta[0],
        entry.start[1] + delta[1],
        entry.start[2] + delta[2],
      ]
    }
    return { ...base, poles }
  }

  /**
   * 开始拖极点：拖动平面过**主**极点、法向为相机视线（与文档控制点同一取舍）。
   *
   * 若主极点在已选集里，则整批选中极点一起拖（一次 delta、一条 undo）；否则只拖
   * 这一个。拖动时只更新本地预览网，松手才回调命令层。
   */
  function beginControlNetPoleDrag(entry, event, ray) {
    const cameraDirection = new THREE.Vector3()
    camera.getWorldDirection(cameraDirection)
    const startPlanePoint = rayPlanePoint(
      ray,
      new THREE.Vector3(...entry.position),
      cameraDirection,
    )
    if (startPlanePoint === null) return false
    const selected = isControlNetPoleSelected(entry.u, entry.v)
    const targets = []
    if (selected && controlNetSelectedPoles.length > 1) {
      for (const candidate of controlNetSelectedPoles) {
        const position = controlNetPolePosition(candidate.u, candidate.v)
        if (position === null) continue
        targets.push({ u: candidate.u, v: candidate.v, start: position })
      }
    }
    if (targets.length === 0) {
      targets.push({ u: entry.u, v: entry.v, start: [...entry.position] })
    }
    controlNetDrag = {
      entry: { u: entry.u, v: entry.v, position: [...entry.position] },
      entries: targets,
      pointers: targets.length,
      pointerId: event.pointerId,
      startPosition: [...entry.position],
      startPlanePoint,
      cameraDirection,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      delta: [0, 0, 0],
      moved: false,
      modifiers: {
        additive: event.ctrlKey === true || event.metaKey === true,
        append: event.shiftKey === true,
      },
      controlsEnabled: view.controls?.enabled !== false,
    }
    if (view.controls !== undefined && view.controls !== null) view.controls.enabled = false
    element.setPointerCapture?.(event.pointerId)
    element.focus?.()
    controlNetPreviewNet = controlNetNet
    setHint(
      targets.length > 1
        ? `控制网：同时拖动 ${targets.length} 个选中极点（松开写文档并重建面；Esc 取消）`
        : `控制网极点 (${entry.u}, ${entry.v})：拖动预览（松开写文档并重建面；Esc 取消）`,
    )
    return true
  }

  function updateControlNetPoleDrag(event) {
    const drag = controlNetDrag
    if (drag === null || event.pointerId !== drag.pointerId) return false
    drag.lastClientX = event.clientX
    drag.lastClientY = event.clientY
    const ray = pointerRay(event.clientX, event.clientY)
    if (ray === null) return false
    const hit = rayPlanePoint(ray, drag.startPlanePoint, drag.cameraDirection)
    if (hit === null) return false
    let position = [hit.x, hit.y, hit.z]
    if (event.shiftKey === true) position = lockControlPointAxis(position, drag.startPosition)
    const delta = [
      position[0] - drag.startPosition[0],
      position[1] - drag.startPosition[1],
      position[2] - drag.startPosition[2],
    ]
    drag.delta = delta
    drag.moved = Math.hypot(delta[0], delta[1], delta[2]) > 1e-9
    controlNetPreviewNet = drag.moved ? previewControlNetWithDelta(delta) : controlNetNet
    setHint(
      drag.entries.length > 1
        ? `控制网：${drag.entries.length} 个极点 Δ=(${delta.map((value) => value.toFixed(3)).join(', ')}) m` +
          '（松开写文档并重建面；Shift 锁轴；Esc 取消）'
        : `控制网极点 (${drag.entry.u}, ${drag.entry.v})：` +
          `(${position.map((value) => value.toFixed(3)).join(', ')}) m` +
          '（松开写文档并重建面；Esc 取消）',
    )
    renderControlNet()
    return true
  }

  /** 结束拖动：`commit=true` 且真的移动了才回调命令层写文档；取消只清预览。 */
  function finishControlNetPoleDrag(commit) {
    const drag = controlNetDrag
    if (drag === null) return null
    controlNetDrag = null
    controlNetPreviewNet = null
    restoreControls(drag.controlsEnabled)
    setHint('')
    const committed = commit === true && drag.moved === true
    const entries = drag.entries.map((entry) => ({
      u: entry.u,
      v: entry.v,
      position: [
        entry.start[0] + drag.delta[0],
        entry.start[1] + drag.delta[1],
        entry.start[2] + drag.delta[2],
      ],
    }))
    // 先清理预览再重画：否则取消拖动会把临时坐标留在画面上。
    renderControlNet()
    if (committed) {
      if (typeof options.onSetControlNetPoles === 'function') {
        void Promise.resolve(options.onSetControlNetPoles(entries, drag.entry)).catch(() => {})
      } else if (typeof options.onSetControlNetPole === 'function' && entries.length === 1) {
        const first = entries[0]
        void Promise.resolve(
          options.onSetControlNetPole(
            { u: first.u, v: first.v, position: first.position },
            first.position,
          ),
        ).catch(() => {})
      }
      return { ...drag, entries, committed: true }
    }
    // 单击（没移动）= 选择极点；Shift/Ctrl 加选由命令层决定。
    if (commit === true && drag.moved !== true) {
      options.onSelectControlNetPole?.(drag.entry, drag.modifiers ?? {})
    }
    return { ...drag, entries, committed: false }
  }

  function controlNetDragInfo() {
    if (controlNetDrag === null) return null
    return {
      u: controlNetDrag.entry.u,
      v: controlNetDrag.entry.v,
      moved: controlNetDrag.moved === true,
      position: [...controlNetDrag.position],
    }
  }

  /** 同步面材质的线框状态：多边形网格隐去内部三角对角线，仅保留 polyEdges 线框。 */
  function applyMeshWireframeState(material) {
    if (material?.userData === undefined) return
    const isMesh = material.userData.bioIsMesh === true
    const wireframeOn =
      displayMode === 'wireframe' || (isMesh && meshDisplayOptions.wireframe === true)
    if (material.userData.bioHasPolyEdges === true) {
      material.wireframe = false
      material.visible = !wireframeOn
      material.userData.bioPolyWireframe = wireframeOn
    } else {
      material.visible = true
      material.wireframe = wireframeOn
      material.userData.bioPolyWireframe = false
    }
  }

  /** 网格面材质继承显示选项：背面（双面/剔除）、线框、平滑/平面着色。 */
  function applyMeshDisplayOptionsToMaterial(material) {
    const base = material?.userData?.bioBase
    if (base === undefined) return
    material.side = meshDisplayOptions.backface === true ? THREE.DoubleSide : THREE.FrontSide
    // 线框与全局显示模式（wireframe）共用同一解析函数，避免状态互盖。
    applyMeshWireframeState(material)
    material.flatShading = meshDisplayOptions.smooth !== true
    material.needsUpdate = true
  }

  function applyMeshDisplayOptions() {
    for (const material of meshMaterials) applyMeshDisplayOptionsToMaterial(material)
  }

  /**
   * 设置网格显示选项（只刷新网格面材质 + 法向覆盖层）。
   *
   * `patch` 是部分更新（`{normals, backface, wireframe, smooth}`），未给的键保持
   * 不变；`normals` 的覆盖层对 `objectId` 画（null 时清掉）。
   */
  function setMeshDisplayOptions(patch, objectId) {
    if (patch !== null && typeof patch === 'object') {
      for (const key of ['normals', 'backface', 'wireframe', 'smooth']) {
        if (typeof patch[key] === 'boolean') meshDisplayOptions[key] = patch[key]
      }
    }
    applyMeshDisplayOptions()
    if (meshDisplayOptions.normals === true) {
      const targetId =
        typeof objectId === 'string' && objectId !== ''
          ? objectId
          : meshAnalysisState.objectId ?? [...meshGeometryById.keys()][0] ?? null
      const record = targetId === null ? undefined : meshGeometryById.get(targetId)
      if (record === undefined) {
        meshNormalsInfo = { enabled: false, objectId: null, segmentCount: 0 }
      } else {
        const segment = normalsSegments(record)
        // 复用分析通道：法向也是一种"分析覆盖层"，避免两套 Group/清理逻辑。
        setMeshAnalysis(
          segment.segmentCount > 0
            ? { objectId: targetId, mode: 'normals' }
            : null,
        )
        meshNormalsInfo = {
          enabled: segment.segmentCount > 0,
          objectId: targetId,
          segmentCount: segment.segmentCount,
        }
      }
    } else if (meshAnalysisState.mode === 'normals') {
      setMeshAnalysis(null)
      meshNormalsInfo = { enabled: false, objectId: null, segmentCount: 0 }
    }
    view.requestRender?.()
    return meshDisplayInfo()
  }

  /** 网格显示选项状态（验收断言材质/覆盖层真的变了）。 */
  function meshDisplayInfo() {
    const sideCount = meshMaterials.filter((material) => material.side === THREE.DoubleSide).length
    return {
      normals: { ...meshNormalsInfo },
      backface: {
        enabled: meshDisplayOptions.backface === true,
        meshMaterialCount: meshMaterials.length,
        doubleSideCount: sideCount,
      },
      wireframe: {
        enabled: meshDisplayOptions.wireframe === true,
        wireframeMaterialCount: meshMaterials.filter(
          (material) =>
            material.wireframe === true || material.userData?.bioPolyWireframe === true,
        ).length,
      },
      smooth: {
        enabled: meshDisplayOptions.smooth === true,
        flatShadingCount: meshMaterials.filter(
          (material) => material.flatShading === true,
        ).length,
      },
      meshMaterialCount: meshMaterials.length,
    }
  }


  /**
   * 注释标签（P217）：文字用 CanvasTexture + Sprite 画。
   *
   * 取舍：
   *  - 文字/引线按**文档字高（世界米）**缩放，但缩得很远时保底 10 px，避免
   *    整片字看不清；尺寸/标高没有 height 字段，按**屏幕 14 px**画；
   *  - 纹理按 `文字` 缓存，文档/选择重建时只重挂 Sprite、不重画 canvas；
   *    缓存上限 300 条（注释数量本身 ≤200，超出时新纹理随 Sprite 释放）。
   */
  const labelTextureCache = new Map()
  /** 屏幕像素字高的标签：相机拉近/拉远时重算世界缩放。 */
  let autoLabels = []
  /** 世界字高的标签：缩放时只做 10 px 下限兜底。 */
  let worldLabels = []
  let annotationRenderInfo = { count: 0, ids: [], labels: [], segments: [] }
  /** 块实例渲染摘要（P241）：实例数/图元数；验收确认块几何真的进了绘制层。 */
  let blockRenderInfo = { count: 0, ids: [], primitives: 0, warnings: [] }

  /** 取/建一张白色文字纹理（材质 color 负责着色，纹理只画白字）。 */
  function annotationLabelTexture(text) {
    const key = typeof text === 'string' ? text : ''
    const cached = labelTextureCache.get(key)
    if (cached !== undefined) return cached
    try {
      const canvas = doc?.createElement?.('canvas')
      const context = canvas?.getContext?.('2d')
      if (canvas === null || canvas === undefined || !context) return null
      const font = '600 48px ui-sans-serif, system-ui, sans-serif'
      context.font = font
      const width = Math.max(48, Math.ceil(context.measureText(key).width) + 32)
      const height = 72
      canvas.width = width
      canvas.height = height
      // 重设尺寸会清空状态，字体要再设一次。
      context.font = font
      context.textBaseline = 'middle'
      context.fillStyle = 'white'
      context.fillText(key, 16, height / 2)
      const texture = new THREE.CanvasTexture(canvas)
      texture.minFilter = THREE.LinearFilter
      texture.magFilter = THREE.LinearFilter
      const entry = { texture, aspect: width / height }
      if (labelTextureCache.size < 300) labelTextureCache.set(key, entry)
      else owned.push(texture)
      return entry
    } catch {
      return null
    }
  }

  function applyLabelScale(item) {
    if (item.worldHeight !== null) {
      const size = Math.max(item.worldHeight, worldPerPixel() * ANNOTATION_LABEL_MIN_PIXELS)
      item.sprite.scale.set(size * item.aspect, size, 1)
      return
    }
    const size = worldPerPixel() * item.pixels
    item.sprite.scale.set(size * item.aspect, size, 1)
  }

  /** 相机变化/重建后重算标签世界尺寸（屏幕像素型与下限兜底）。 */
  function sizeAnnotationLabels() {
    for (const item of autoLabels) applyLabelScale(item)
    for (const item of worldLabels) applyLabelScale(item)
  }

  /** 标签 Sprite：不参与深度写入，避免半透明面把文字切掉。 */
  function addAnnotationLabel(annotation, selected) {
    const label = annotation?.label
    if (label === null || label === undefined) return
    const entry = annotationLabelTexture(label.text)
    if (entry === null) return
    const locked = annotation.locked === true
    const material = new THREE.SpriteMaterial({
      map: entry.texture,
      color: locked ? colors.locked : selected ? colors.selected : colorFromDefinition(annotation, colors.text),
      transparent: true,
      opacity: locked ? 0.5 : 1,
      depthWrite: false,
      // 标注文字永远盖在几何之上：尺寸线/标高三角压住字形会读不清。
      depthTest: false,
      rotation: Number.isFinite(label.rotation) ? label.rotation : 0,
    })
    const sprite = new THREE.Sprite(material)
    sprite.position.set(label.anchor[0], label.anchor[1], label.anchor[2])
    sprite.renderOrder = 12
    sprite.userData.geoId = annotation.id
    sprite.userData.geoKind = annotation.kind
    const item = {
      sprite,
      aspect: entry.aspect,
      worldHeight: Number.isFinite(label.worldHeight) ? label.worldHeight : null,
      pixels: Number.isFinite(label.pixels) ? label.pixels : 14,
    }
    if (item.worldHeight === null) autoLabels.push(item)
    else worldLabels.push(item)
    applyLabelScale(item)
    track(null, material)
    root.add(sprite)
    pickables.push(sprite)
    registerObject(annotation.id, sprite)
    registerLegacyStyle(annotation, [
      {
        material,
        base: colorFromDefinition(annotation, colors.text),
        baseOpacity: 1,
        selectedOpacity: 1,
        lockedOpacity: 0.5,
      },
    ])
    annotationRenderInfo.labels.push({
      id: annotation.id,
      kind: annotation.kind,
      text: label.text,
      anchor: [...label.anchor],
      worldHeight: item.worldHeight,
      pixels: item.worldHeight === null ? item.pixels : null,
      rotation: Number.isFinite(label.rotation) ? label.rotation : 0,
      selected,
      locked,
    })
  }

  /** 一条注释：线段（可拾取）+ 标签（可拾取）；标签永远画在线段之后。 */
  function addAnnotation(annotation, selected) {
    if (Array.isArray(annotation.segments) && annotation.segments.length > 0) {
      const vertices = []
      for (const segment of annotation.segments) vertices.push(segment[0], segment[1])
      addSegments(annotation, vertices, selected)
      annotationRenderInfo.segments.push({
        id: annotation.id,
        kind: annotation.kind,
        count: annotation.segments.length,
      })
    }
    addAnnotationLabel(annotation, selected)
    annotationRenderInfo.count += 1
    annotationRenderInfo.ids.push(annotation.id)
  }

  /** 小方块纹理：无 canvas（纯 Node 测试）时返回 null，退化成圆点。 */
  function controlPointMarkerTexture() {
    if (controlPointTexture !== null) return controlPointTexture
    try {
      const canvas = doc?.createElement?.('canvas')
      const context = canvas?.getContext?.('2d')
      if (canvas === null || canvas === undefined || !context) return null
      canvas.width = 24
      canvas.height = 24
      // 用像素数据画白色小方块：不写任何裸色值（纹理 RGB 会乘材质颜色，
      // 白色遮罩让青绿/橙色标记都能保持自己的颜色）。
      const image = context.createImageData(24, 24)
      for (let y = 5; y < 19; y += 1) {
        for (let x = 5; x < 19; x += 1) {
          const at = (y * 24 + x) * 4
          image.data[at] = 255
          image.data[at + 1] = 255
          image.data[at + 2] = 255
          image.data[at + 3] = 255
        }
      }
      context.putImageData(image, 0, 0)
      controlPointTexture = new THREE.CanvasTexture(canvas)
      owned.push(controlPointTexture)
      return controlPointTexture
    } catch {
      return null
    }
  }

  /** 拖动预览：多选时同时替换所有被拖控制点的坐标，其余仍读文档。 */
  function controlPointPreviewOverride(entry, position) {
    if (controlPointPreviews.length === 0) return position
    const key = controlPointSelectionKey(entry)
    for (const preview of controlPointPreviews) {
      if (preview.key === key) return preview.position
    }
    return position
  }

  /**
   * 释放上一次画出的控制点对象（控制网线 + 标记）。
   *
   * 快路径（文档没变、只换选择）会重画控制点；不清旧对象会在画面上叠出
   * 一份旧标记，也会把几何/材质留在 `owned` 里直到下一次整层重建。
   */
  function clearControlPointObjects() {
    for (const object of controlPointObjects) {
      root.remove(object)
      const geometry = object.geometry
      const material = object.material
      geometry?.dispose?.()
      for (const item of Array.isArray(material) ? material : [material]) item?.dispose?.()
      if (geometry !== undefined) owned = owned.filter((resource) => resource !== geometry)
      for (const item of Array.isArray(material) ? material : [material]) {
        if (item !== undefined) owned = owned.filter((resource) => resource !== item)
      }
    }
    controlPointObjects = []
    controlPointMarkerSets = []
    // 合批材质登记表随覆盖层一起清空：重建后会重新登记（不重复计数）。
    surfaceRegisteredFaceMaterials = new Set()
    surfaceRegisteredLineMaterials = new Set()
  }

  /**
   * 重画控制点覆盖层：控制网（细线、低透明度）+ 控制点小方块。
   *
   * 只画可见且未锁定的对象（隐藏/锁定不显示），焦点对象来自
   * `controlPointFocusObjectIds`（选中对象 + 引用选中点的对象 + 多选集合曲线）。
   */
  function renderControlPoints(document, selectedIdList) {
    clearControlPointObjects()
    controlPointRenderInfo = {
      enabled: controlPointMode,
      objectIds: [],
      objectCount: 0,
      groupCount: 0,
      pointCount: 0,
      virtualPointCount: 0,
      segmentCount: 0,
      markerCount: 0,
      selectedCount: 0,
    }
    if (!controlPointMode || !isArchDocument(document)) return
    const state = session.getState()
    const selection = state?.controlPointSelection ?? null
    const selectionSet = state?.controlPointSelectionSet ?? []
    const focusIds = controlPointFocusObjectIds(document, selectedIdList, selection, selectionSet)
    if (focusIds.length === 0) return
    const selectedSet = new Set(selectedIdList)
    const segmentPositions = []
    const normalMarkers = []
    const selectedMarkers = []
    const normalEntries = []
    const selectedEntries = []
    const pointKeys = new Set()
    const selectedPointKeys = new Set(
      selectionSet.map((entry) => controlPointSelectionKey(entry)).filter((key) => key !== ''),
    )
    /** 控制点选中判定：多选集合优先，兼容旧的单焦点与 point 对象选择。 */
    const isSelectedEntry = (entry, pointId) => {
      if (typeof pointId === 'string' && selectedSet.has(pointId)) return true
      if (selectedPointKeys.has(controlPointSelectionKey(entry))) return true
      return (
        selection !== null &&
        entry.curveId === selection.curveId &&
        entry.groupIndex === selection.groupIndex &&
        entry.pointIndex === selection.pointIndex
      )
    }
    const groupRows = []
    for (const objectId of focusIds) {
      const object = findObject(document, objectId)
      if (object === undefined) continue
      if (!isObjectVisible(document, object) || isObjectLocked(document, object)) continue
      const info = controlPointGroups(document, object.id)
      if (info.groups.length === 0) continue
      controlPointRenderInfo.objectIds.push(objectId)
      for (const group of info.groups) groupRows.push(group)
      for (const segment of controlNetSegments(document, objectId, controlPointPreviewOverride)) {
        segmentPositions.push(
          segment[0][0], segment[0][1], segment[0][2],
          segment[1][0], segment[1][1], segment[1][2],
        )
        controlPointRenderInfo.segmentCount += 1
      }
      for (let groupIndex = 0; groupIndex < info.groups.length; groupIndex += 1) {
        const group = info.groups[groupIndex]
        const positions = groupPositions(document, group, controlPointPreviewOverride)
        for (let pointIndex = 0; pointIndex < positions.length; pointIndex += 1) {
          const position = positions[pointIndex]
          if (!isVec3Point(position)) continue
          const entry =
            group.virtual === true
              ? { ...group.points[pointIndex], position: [...position] }
              : {
                  curveId: object.id,
                  groupIndex,
                  pointIndex,
                  position: [...position],
                  kind: 'point',
                  pointId: group.pointIds[pointIndex],
                }
          const key =
            group.virtual === true
              ? `virtual:${entry.curveId}:${groupIndex}:${pointIndex}`
              : `point:${group.pointIds[pointIndex]}`
          pointKeys.add(key)
          const target = isSelectedEntry(entry, entry.pointId)
            ? selectedMarkers
            : normalMarkers
          const entryTarget = target === selectedMarkers ? selectedEntries : normalEntries
          target.push(position[0], position[1], position[2])
          entryTarget.push(entry)
        }
      }
    }
    controlPointRenderInfo.objectCount = controlPointRenderInfo.objectIds.length
    controlPointRenderInfo.groupCount = groupRows.length
    controlPointRenderInfo.pointCount = pointKeys.size
    controlPointRenderInfo.selectedCount = selectedEntries.length
    controlPointRenderInfo.virtualPointCount = [...pointKeys].filter((key) =>
      key.startsWith('virtual:'),
    ).length
    if (segmentPositions.length > 0) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(segmentPositions, 3))
      const material = new THREE.LineBasicMaterial({
        color: colors.control,
        transparent: true,
        opacity: 0.55,
      })
      const lines = new THREE.LineSegments(geometry, material)
      lines.renderOrder = 3
      lines.userData.bioControlPointNet = true
      track(geometry, material)
      root.add(lines)
      controlPointObjects.push(lines)
    }
    const markerTexture = controlPointMarkerTexture()
    const addMarkers = (positions, entries, color, size, selected) => {
      if (positions.length === 0) return
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      const material = pointMaterial(color, size, 0.98)
      if (markerTexture !== null) {
        material.map = markerTexture
        material.needsUpdate = true
      }
      material.depthTest = false
      registerPointMaterial(material)
      const markers = new THREE.Points(geometry, material)
      markers.renderOrder = 5
      markers.userData.bioControlPointMarker = true
      track(geometry, material)
      root.add(markers)
      controlPointObjects.push(markers)
      controlPointMarkerSets.push({ object: markers, entries, selected: selected === true })
      controlPointRenderInfo.markerCount += positions.length / 3
    }
    addMarkers(normalMarkers, normalEntries, colors.control, 9, false)
    addMarkers(selectedMarkers, selectedEntries, colors.selected, 12, true)
  }

  /** 控制点标记的拾取：Raycaster 命中 Points 的 index 对应该批次 entries。 */
  function pickControlPointAt(clientX, clientY) {
    if (!controlPointMode || controlPointMarkerSets.length === 0) return null
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    )
    camera.updateMatrixWorld()
    raycaster.setFromCamera(pointerNdc, camera)
    const unit = worldPerPixel()
    raycaster.params.Points.threshold = 10 * unit
    raycaster.params.Line.threshold = 0
    const intersections = raycaster.intersectObjects(
      controlPointMarkerSets.map((set) => set.object),
      false,
    )
    for (const intersection of intersections) {
      const set = controlPointMarkerSets.find((candidate) => candidate.object === intersection.object)
      if (set === undefined) continue
      const index = intersection.index
      if (!Number.isInteger(index) || index < 0 || index >= set.entries.length) continue
      return set.entries[index]
    }
    return null
  }

  /**
   * 控制点标记的屏幕坐标（验收用真实鼠标拖动前定位）。
   *
   * 返回 `{curveId, groupIndex, pointIndex, kind, position, x, y}`，只包含当前
   * 实际画出的标记（隐藏/锁定曲线不会出现在这里）。
   */
  function controlPointMarkers() {
    if (!controlPointMode) return []
    const document = session.getState()?.document ?? null
    if (!isArchDocument(document)) return []
    const rect = element.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : element.clientWidth
    const height = rect.height > 0 ? rect.height : element.clientHeight
    if (!(width > 0) || !(height > 0)) return []
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const markers = []
    const selectedKeys = new Set(
      controlPointMarkerSets
        .filter((set) => set.selected === true)
        .flatMap((set) => set.entries.map((entry) => controlPointSelectionKey(entry))),
    )
    for (const set of controlPointMarkerSets) {
      const attribute = set.object.geometry?.getAttribute?.('position')
      if (attribute === undefined) continue
      for (let index = 0; index < set.entries.length; index += 1) {
        const entry = set.entries[index]
        const projected = projectPointToScreen(
          entry.position,
          matrix.elements,
          width,
          height,
        )
        if (projected === null) continue
        const key = controlPointSelectionKey(entry)
        markers.push({
          curveId: entry.curveId,
          groupIndex: entry.groupIndex,
          pointIndex: entry.pointIndex,
          kind: entry.kind,
          pointId: entry.pointId,
          position: [...entry.position],
          selected: selectedKeys.has(key),
          key,
          x: rect.left + projected.x,
          y: rect.top + projected.y,
        })
      }
      if (attribute.count !== set.entries.length) {
        // 防御：条目与顶点必须一一对应，否则拾取会错位（正常构建不会发生）。
        controlPointRenderInfo.markerCount = Math.min(
          controlPointRenderInfo.markerCount,
          set.entries.length,
        )
      }
    }
    return markers
  }

  /**
   * 控制点框选（P292）：用当前画出的标记做窗口/交叉判定，再把命中集合交给
   * 命令层改选择。**只改控制点选择，不改对象框选结果**。
   *
   * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} dragRect 页面坐标
   * @param {{additive?:boolean, append?:boolean}} [modifiers]
   */
  function controlPointBoxSelect(dragRect, modifiers = {}) {
    if (!controlPointMode) return { ok: false, reason: '控制点模式未开启。' }
    const markers = controlPointMarkers()
    const result = controlPointScreenBoxSelect(markers, dragRect, {
      markerHalfPx: CONTROL_POINT_MARKER_HALF_PX,
    })
    if (result.ok !== true) return result
    const mode =
      modifiers.additive === true ? 'remove' : modifiers.append === true ? 'append' : 'replace'
    options.onPickControlPointSet?.(result.entries, { mode, boxMode: result.mode })
    const label = result.mode === 'crossing' ? '交叉选择' : '窗口选择'
    setHint(`${label}：${result.count} 个控制点${mode === 'append' ? '（加选）' : mode === 'remove' ? '（减选）' : ''}`)
    if (boxHintTimer !== null) clearTimeout(boxHintTimer)
    boxHintTimer = setTimeout(() => {
      boxHintTimer = null
      setHint('')
    }, 1600)
    return { ...result, selectionMode: mode }
  }

  /** 拖动状态快照（验收断言拖动中/取消状态）。 */
  function controlPointDragInfo() {
    if (controlPointDrag === null) return null
    return {
      curveId: controlPointDrag.entry.curveId,
      groupIndex: controlPointDrag.entry.groupIndex,
      pointIndex: controlPointDrag.entry.pointIndex,
      count: controlPointDrag.entries.length,
      entries: controlPointDrag.entries.map((entry) => ({
        curveId: entry.curveId,
        groupIndex: entry.groupIndex,
        pointIndex: entry.pointIndex,
        position: [...entry.position],
      })),
      delta: [...controlPointDrag.delta],
      moved: controlPointDrag.moved === true,
      position: [...controlPointDrag.position],
    }
  }

  function isVec3Point(value) {
    return (
      Array.isArray(value) &&
      value.length >= 3 &&
      Number.isFinite(value[0]) &&
      Number.isFinite(value[1]) &&
      Number.isFinite(value[2])
    )
  }

  /**
   * 子对象（网格顶点 / 边 / 面）高亮层（P200/P240）：**不挂在 `root` 下**。
   *
   * `clearOverlay` 每次重建都会清空 root；子对象高亮是“选择状态”而不是文档
   * 内容，文档重建后要按当前 `subObjectState` 重新贴上去，所以它单独挂在
   * scene 上，由 `renderSubSelection` 重建几何。
   */
  const subObjectGroup = new THREE.Group()
  subObjectGroup.name = 'bio-geo-subobject'
  scene.add(subObjectGroup)
  /**
   * 网格边高亮层（P240 面板“边界边/非流形边”点击）：同样不挂 root，
   * 独立于子对象选择，清空/重建文档后由 `renderMeshEdgeHighlight` 重贴。
   */
  const meshEdgeHighlightGroup = new THREE.Group()
  meshEdgeHighlightGroup.name = 'bio-geo-mesh-edges'
  scene.add(meshEdgeHighlightGroup)
  /**
   * 当前子对象状态：`{enabled, subMode, selections}`。
   *
   * P200 时这里只有一个面选择；P240 起多选 + 三档。命令层通过
   * `setSubSelection` 写入，视口只负责画，Esc/换档由命令层状态机处理。
   */
  let subObjectState = { enabled: false, subMode: 'face', selections: [] }
  /** `{objectId, kind:'boundary'|'nonManifold'}`；null = 不高亮。 */
  let meshEdgeHighlightValue = null
  /** 文档网格 id → {positions, indices, topology}：子对象高亮/拾取都用它。 */
  let meshGeometryById = new Map()
  /**
   * 多重曲面 id → {positions, indices, faces, edges}（P261 面/边子对象用）。
   *
   * 与网格记录分开：面号来自文档 `topology.faces` 的逐面 triangleCount，边是
   * 内核边折线（世界坐标），都不是 `buildMeshTopology` 能重建的东西。
   */
  let polySurfaceGeometryById = new Map()

  function disposeSubHighlight() {
    for (const child of [...subObjectGroup.children]) {
      subObjectGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
  }

  function disposeMeshEdgeHighlight() {
    for (const child of [...meshEdgeHighlightGroup.children]) {
      meshEdgeHighlightGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
  }

  /** 规范化视口侧子对象状态（兼容 P200 的单个 selection 入参）。 */
  function normalizeSubObjectState(next) {
    if (next === null || next === undefined || next === false) {
      return { enabled: false, subMode: 'face', selections: [] }
    }
    let list = []
    let enabled = true
    let subMode = null
    if (Array.isArray(next)) {
      list = next
    } else if (isRecord(next)) {
      if (Array.isArray(next.selections)) list = next.selections
      else if (isRecord(next.selection)) list = [next.selection]
      else if (typeof next.kind === 'string') list = [next]
      enabled = next.enabled === true || next.mode === true || list.length > 0
      subMode = normalizeSubMode(next.subMode)
    }
    const selections = normalizeSubSelectionList(list)
    if (subMode === null && selections.length > 0) {
      subMode = meshSubModeOfKind(selections[selections.length - 1].kind)
    }
    return { enabled, subMode: subMode ?? 'face', selections }
  }

  /** 边选择 → 两个端点坐标；优先用当前拓扑的 edgeIndex，几何被换掉时回落到端点。 */
  function subSelectionEdgeEnds(record, selection) {
    if (record === undefined || selection?.kind !== 'mesh-edge') return null
    if (Number.isInteger(selection.edgeIndex)) {
      const edge = record.topology?.edges?.[selection.edgeIndex]
      if (edge !== undefined) {
        const ends = meshEdgePositions(record.positions, edge)
        if (ends !== null) return ends
      }
    }
    if (selection.vertexA === undefined || selection.vertexB === undefined) return null
    const a = meshVertexPosition(record.positions, selection.vertexA)
    const b = meshVertexPosition(record.positions, selection.vertexB)
    return a === null || b === null ? null : { a, b }
  }

  /** 点/边高亮的通用材质：屏幕像素尺寸，穿过实体外壳可见。 */
  function subObjectPointMaterial() {
    return new THREE.PointsMaterial({
      color: colors.selected,
      size: 10,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    })
  }

  function subObjectLineMaterial() {
    return new THREE.LineBasicMaterial({
      color: colors.selected,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    })
  }

  /**
   * 按当前 `subObjectState` 重画子对象高亮。
   *
   * - 顶点：一批 `THREE.Points`（屏幕 10 px，不随距离变小）；
   * - 边：一批 `LineSegments`；
   * - 面：每个面一块半透明三角形 + 三边轮廓（沿用 P200 的视觉）。
   *
   * `depthTest:false` + 高 renderOrder：高亮要能穿过实体外壳看见（CAD 的
   * “选中子对象”惯例），否则闭合网格上的面永远被自己的背面挡住。
   */
  function renderSubSelection() {
    disposeSubHighlight()
    if (subObjectState.enabled !== true || subObjectState.selections.length === 0) {
      view.requestRender?.()
      return
    }
    const vertexPositions = []
    const edgePositions = []
    for (const selection of subObjectState.selections) {
      // P261：多重曲面面/边子对象（B-Rep 面号 + 内核边折线），来源不是网格记录。
      if (selection.kind === 'poly-face' || selection.kind === 'poly-edge') {
        const poly = polySurfaceGeometryById.get(selection.objectId)
        if (poly === undefined) continue
        if (selection.kind === 'poly-edge') {
          const points = poly.edges?.[selection.edgeIndex]?.points
          if (!Array.isArray(points)) continue
          for (let index = 1; index * 3 + 2 < points.length; index += 1) {
            edgePositions.push(
              points[(index - 1) * 3],
              points[(index - 1) * 3 + 1],
              points[(index - 1) * 3 + 2],
              points[index * 3],
              points[index * 3 + 1],
              points[index * 3 + 2],
            )
          }
          continue
        }
        const highlight = polyFaceHighlightGeometry(poly, selection.faceIndex)
        if (highlight === null) continue
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute(
          'position',
          new THREE.Float32BufferAttribute(highlight.positions, 3),
        )
        geometry.computeVertexNormals()
        const material = new THREE.MeshBasicMaterial({
          color: colors.selected,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.62,
          depthTest: false,
          depthWrite: false,
        })
        const mesh = new THREE.Mesh(geometry, material)
        mesh.renderOrder = 5
        mesh.userData.bioSubObject = true
        const edgeGeometry = new THREE.BufferGeometry()
        edgeGeometry.setAttribute(
          'position',
          new THREE.Float32BufferAttribute(highlight.boundary, 3),
        )
        const outline = new THREE.LineSegments(edgeGeometry, subObjectLineMaterial())
        outline.renderOrder = 6
        subObjectGroup.add(mesh, outline)
        continue
      }
      const record = meshGeometryById.get(selection.objectId)
      if (record === undefined) continue
      if (selection.kind === 'mesh-vertex') {
        const point = meshVertexPosition(record.positions, selection.vertexIndex)
        if (point !== null) vertexPositions.push(...point)
        continue
      }
      if (selection.kind === 'mesh-edge') {
        const ends = subSelectionEdgeEnds(record, selection)
        if (ends !== null) {
          edgePositions.push(...ends.a, ...ends.b)
        }
        continue
      }
      if (selection.kind !== 'mesh-face') continue
      const polyHighlight =
        record.polyData !== null && record.polyData !== undefined
          ? polyFaceHighlightBuffers(
              record.positions,
              record.indices,
              record.polyData,
              selection.faceIndex,
            )
          : null
      let fillPositions = null
      let outlinePositions = null
      if (polyHighlight !== null) {
        fillPositions = polyHighlight.positions
        outlinePositions = polyHighlight.boundary
      } else {
        const vertices = meshTriangleVertices(
          record.positions,
          record.indices,
          selection.triangleIndex,
        )
        if (vertices === null) continue
        fillPositions = [...vertices[0], ...vertices[1], ...vertices[2]]
        outlinePositions = [
          ...vertices[0],
          ...vertices[1],
          ...vertices[1],
          ...vertices[2],
          ...vertices[2],
          ...vertices[0],
        ]
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(fillPositions, 3))
      geometry.computeVertexNormals()
      const material = new THREE.MeshBasicMaterial({
        color: colors.selected,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.78,
        depthTest: false,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.renderOrder = 5
      mesh.userData.bioSubObject = true
      const edgeGeometry = new THREE.BufferGeometry()
      edgeGeometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(outlinePositions, 3),
      )
      const outline = new THREE.LineSegments(edgeGeometry, subObjectLineMaterial())
      outline.renderOrder = 6
      subObjectGroup.add(mesh, outline)
    }
    if (vertexPositions.length > 0) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(vertexPositions, 3),
      )
      const points = new THREE.Points(geometry, subObjectPointMaterial())
      points.renderOrder = 7
      points.userData.bioSubObject = true
      subObjectGroup.add(points)
    }
    if (edgePositions.length > 0) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(edgePositions, 3),
      )
      const lines = new THREE.LineSegments(geometry, subObjectLineMaterial())
      lines.renderOrder = 7
      lines.userData.bioSubObject = true
      subObjectGroup.add(lines)
    }
    view.requestRender?.()
  }

  /** 设置子对象状态（规范化后重画高亮）；返回状态快照供命令层/验收读。 */
  function setSubSelection(next) {
    subObjectState = normalizeSubObjectState(next)
    renderSubSelection()
    // 进/出子对象模式会改变 Gumball 是否显示（见 rebuildGumball）。
    rebuildGumball(session.getState())
    return subSelectionInfo()
  }

  /** 子对象高亮状态（验收断言“点网格后亮了顶点/边/面”）。 */
  function subSelectionInfo() {
    const counts = { vertex: 0, edge: 0, face: 0 }
    for (const selection of subObjectState.selections) {
      const kindMode = meshSubModeOfKind(selection.kind)
      if (kindMode !== null) counts[kindMode] += 1
    }
    const last =
      subObjectState.selections.length === 0
        ? null
        : { ...subObjectState.selections[subObjectState.selections.length - 1] }
    return {
      enabled: subObjectState.enabled,
      mode: subObjectState.enabled,
      subMode: subObjectState.subMode,
      selection: last,
      selections: subObjectState.selections.map((selection) => ({ ...selection })),
      count: subObjectState.selections.length,
      counts,
      kindLabels: Object.keys(counts)
        .filter((kind) => counts[kind] > 0)
        .map((kind) => meshSubKindLabel(kind)),
      text: formatSubSelectionState({
        mode: subObjectState.enabled,
        subMode: subObjectState.subMode,
        selections: subObjectState.selections,
      }),
      highlighted: subObjectGroup.children.length > 0,
      highlightObjectCount: subObjectGroup.children.length,
    }
  }

  /** 面板点击「边界边/非流形边」后的高亮：只画线，不改几何/选择。 */
  function renderMeshEdgeHighlight() {
    disposeMeshEdgeHighlight()
    if (meshEdgeHighlightValue === null) {
      view.requestRender?.()
      return
    }
    const record = meshGeometryById.get(meshEdgeHighlightValue.objectId)
    if (record === undefined) {
      view.requestRender?.()
      return
    }
    const positions = []
    for (const edge of record.topology?.edges ?? []) {
      const wanted =
        meshEdgeHighlightValue.kind === 'boundary' ? edge.count === 1 : edge.count >= 3
      if (!wanted) continue
      const ends = meshEdgePositions(record.positions, edge)
      if (ends === null) continue
      positions.push(...ends.a, ...ends.b)
    }
    if (positions.length === 0) {
      view.requestRender?.()
      return
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const material = new THREE.LineBasicMaterial({
      color:
        meshEdgeHighlightValue.kind === 'boundary' ? colors.control : colors.selected,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    })
    const lines = new THREE.LineSegments(geometry, material)
    lines.renderOrder = 4
    meshEdgeHighlightGroup.add(lines)
    view.requestRender?.()
  }

  /**
   * 设置“边界边/非流形边”高亮。
   *
   * @param {{objectId:string, kind:'boundary'|'nonManifold'}|null} next
   * @returns {{objectId:string|null, kind:string|null, edgeCount:number,
   *   highlighted:boolean}}
   */
  function setMeshEdgeHighlight(next) {
    if (
      !isRecord(next) ||
      typeof next.objectId !== 'string' ||
      next.objectId === '' ||
      (next.kind !== 'boundary' && next.kind !== 'nonManifold')
    ) {
      meshEdgeHighlightValue = null
    } else {
      meshEdgeHighlightValue = { objectId: next.objectId, kind: next.kind }
    }
    renderMeshEdgeHighlight()
    return meshEdgeHighlightInfo()
  }

  function meshEdgeHighlightInfo() {
    if (meshEdgeHighlightValue === null) {
      return { objectId: null, kind: null, edgeCount: 0, highlighted: false }
    }
    const record = meshGeometryById.get(meshEdgeHighlightValue.objectId)
    let edgeCount = 0
    for (const edge of record?.topology?.edges ?? []) {
      const wanted =
        meshEdgeHighlightValue.kind === 'boundary' ? edge.count === 1 : edge.count >= 3
      if (wanted) edgeCount += 1
    }
    return {
      objectId: meshEdgeHighlightValue.objectId,
      kind: meshEdgeHighlightValue.kind,
      edgeCount,
      highlighted: meshEdgeHighlightGroup.children.length > 0,
    }
  }


  /* ── 工作平面（M7）：CPlane 网格 ─────────────────────────── */

  /**
   * 网格尺寸/颜色沿用原世界网格（20 m 见方、1 m 格距、两级颜色），只是改为
   * 按 CPlane 的 u/v 映射——切到 Front/Right 时网格跟着竖起来，用户看到的是
   * 当前工作平面，而不是永远躺着的世界 XY。
   *
   * Phase 3 起几何/生命周期归 `bio-viewport` 的 `createGrid`：局部 XY 平面建线、
   * 顶点色（普通线 / 原点中线两色）、显隐只改 `visible`、换平面只换布局 + 摆位。
   */
  const GRID_SPACING = 1
  const GRID_COUNT = 20
  const GRID_COLORS = Object.freeze({ line: 0x22303c, center: 0x35506a })
  /** 20 m 见方 / 1 m 格距 / 半边长 10 格（与旧 `cplaneGridSegments(1,20)` 同口径）。 */
  const CPLANE_GRID_LAYOUT = Object.freeze({
    cell: GRID_SPACING,
    half: (GRID_COUNT / 2) * GRID_SPACING,
    divisions: GRID_COUNT / 2,
  })

  /** 当前工作平面：默认 World XY，命令层通过 `setCPlane` 切换。 */
  let cplane = normalizeCPlane(options.cplane ?? WORLD_CPLANE)
  /** CPlane 网格不进 `root`：`clearOverlay` 会清空 root，而网格只随平面切换重建。 */
  let cplaneGrid = null
  /** 网格材质（顶点色；内核按"外部材质"处理，不随几何重建释放）。 */
  const cplaneGridMaterial = new THREE.LineBasicMaterial({ vertexColors: true })
  /**
   * 网格是否可见（P271）。只控制 `group.visible`：关掉不重建/不移除几何，
   * 工作平面拾取与捕捉都不读这个值。
   */
  let gridVisible = options.gridEnabled !== false

  /** CPlane 的局部 XY → 世界：位置 + 由 xAxis/yAxis/normal 组成的右手基。 */
  function applyCPlaneGridTransform() {
    if (cplaneGrid === null) return
    const basis = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(...cplane.xAxis),
      new THREE.Vector3(...cplane.yAxis),
      new THREE.Vector3(...cplane.normal),
    )
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(basis)
    cplaneGrid.setTransform(
      [...cplane.origin],
      [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
    )
  }

  function disposeCPlaneGrid() {
    if (cplaneGrid === null) return
    cplaneGrid.dispose()
    cplaneGrid = null
    cplaneGridMaterial.dispose()
  }

  /** 按当前 CPlane 重建网格线（几何重建，位置/朝向跟着平面）。 */
  function rebuildCPlaneGrid() {
    if (cplaneGrid === null) {
      cplaneGrid = createGrid({
        scene,
        layout: CPLANE_GRID_LAYOUT,
        material: cplaneGridMaterial,
        // 普通线与原点中线两色：次格/主格同色（旧网格没有主格分级），
        // u/v 轴即过原点的两条中线。
        colors: {
          minor: GRID_COLORS.line,
          major: GRID_COLORS.line,
          axisU: GRID_COLORS.center,
          axisV: GRID_COLORS.center,
        },
        majorEvery: 0,
        visible: gridVisible,
        name: 'bio-cplane-grid',
      })
    } else {
      cplaneGrid.setLayout(CPLANE_GRID_LAYOUT)
      cplaneGrid.setVisible(gridVisible)
    }
    applyCPlaneGridTransform()
  }

  /** 显示/隐藏网格：只改可见性，不重建几何（P271）。 */
  function setGridVisible(enabled) {
    gridVisible = enabled !== false
    cplaneGrid?.setVisible(gridVisible)
    view.requestRender?.()
    return gridVisible
  }

  /** 网格状态快照（验收/调试）：present/visible/代数/子物体数。 */
  function cplaneGridInfo() {
    const info = cplaneGrid === null ? null : cplaneGrid.info()
    return {
      present: info === null ? false : info.present,
      visible: info === null ? false : info.visible,
      generation: info === null ? 0 : info.generation,
      objectCount: info === null ? 0 : info.objectCount,
      segmentCount: info === null ? 0 : info.segmentCount,
      name: info === null ? null : info.name,
      // Phase 3：网格摆位（验收断言切平面后朝向真的变了）。
      position: info === null ? null : info.position,
      quaternion: info === null ? null : info.quaternion,
    }
  }

  /** 切换工作平面：规范化后重建网格并请求一帧；返回生效的平面副本。 */
  function setCPlane(next) {
    cplane = normalizeCPlane(next)
    rebuildCPlaneGrid()
    view.requestRender?.()
    return getCPlane()
  }

  /** 当前工作平面副本（避免外部直接改内部状态）。 */
  function getCPlane() {
    return {
      name: cplane.name,
      origin: [...cplane.origin],
      xAxis: [...cplane.xAxis],
      yAxis: [...cplane.yAxis],
      normal: [...cplane.normal],
    }
  }

  rebuildCPlaneGrid()

  // 命令提示走视口内的一条窄条，而不是 toast：拾取过程中每点一次都弹 toast
  // 会在右下角堆一列，挡住对象面板（P169 真人视觉复核发现）。
  const hint = doc.createElement('div')
  hint.className = 'bio-cad3d-geo-hint'
  hint.setAttribute('role', 'status')
  hint.hidden = true
  element.parentElement?.append(hint)

  function setHint(text) {
    const value = typeof text === 'string' ? text.trim() : ''
    hint.textContent = value
    hint.hidden = value === ''
  }

  // 框选橡皮筋：DOM 覆盖层而不是 three 物体——2D 矩形不需要参与深度/拾取，
  // 用 DOM 可以拿到清晰的 1px 边框与半透明填充，且不加重建几何的负担。
  const box = doc.createElement('div')
  box.className = 'bio-cad3d-box'
  box.hidden = true
  element.parentElement?.append(box)

  // 捕捉标记：小方框（中心在捕捉点）+ 类型文字；DOM 覆盖层，不参与 three 拾取。
  const snapMarker = doc.createElement('div')
  snapMarker.className = 'bio-cad3d-snap'
  snapMarker.setAttribute('data-role', 'cad3d-snap')
  snapMarker.hidden = true
  const snapLabelEl = doc.createElement('span')
  snapLabelEl.className = 'bio-cad3d-snap-label'
  snapMarker.append(snapLabelEl)
  element.parentElement?.append(snapMarker)

  /** 当前覆盖层自己创建、需要在重建/卸载时释放的几何与材质。 */
  let owned = []
  let pickables = []
  /** 锁定层的对象仍参与射线检测，只用来回答“为什么点不中”，绝不进入选择。 */
  let lockedIds = new Set()
  /**
   * 绘制对象 id → 对应的 three 对象（一个几何对象可能有主体 + 边线两个）。
   * Gumball 拖拽时直接平移这些对象做实时预览，避免每帧重采样整份文档。
   */
  let objectsById = new Map()
  /**
   * 大文档的曲线/点合批（P295）；小文档为 null（走既有逐对象路径）。
   * 合批对象不进 `owned`：文档重建时可以复用几何，只改颜色。
   */
  let curveBatch = null
  /** 上一次合批的几何指纹；文档变化但几何未变时复用分块与拾取代理。 */
  let lastCurvePlanHash = null
  let lastPointPlanHash = null
  /**
   * P2 场景增量：合批计划条目按 id 缓存。
   *
   * `segmentEntries` 是**当前分块几何**的来源，`memo` 额外记住采样数组引用，
   * 让全量重建也能复用未改对象的扁平数组/指纹。增量更新直接改这两个结构，
   * 不重建分块。
   */
  let planSegmentEntries = []
  let planPointEntries = []
  /** 当前文档是否真的走了曲线/点合批（混合文档可能只合批其中一种）。 */
  let batchCurvesActive = false
  let batchPointsActive = false
  let planSegmentIndexById = new Map()
  let planPointIndexById = new Map()
  const batchEntryMemo = { segments: new Map(), points: new Map() }
  /**
   * P2：曲线/多段线渲染摘要按 id 维护。增量更新后按文档顺序重排成与全量
   * 重建逐字段一致的 `{count, ids, kinds}` / `{count, entries}`。
   */
  let curveInfoById = new Map()
  let polylineInfoById = new Map()
  /** P2：上一次已落地的 delta revision（同一快照重复 rebuild 不重复应用）。 */
  let lastAppliedDeltaRevision = -1
  /** P2：最近一次场景增量的结果（验收/调试读；回退时带原因）。 */
  let lastSceneDeltaInfo = {
    applied: false,
    revision: null,
    reason: null,
    changed: 0,
    deleted: 0,
    vertices: 0,
    objects: 0,
    surfaces: 0,
    fullRebuilds: 0,
  }
  /**
   * 大文档的批量框选索引（P301）：文档顺序的 `{id, locked, flat|points}`。
   * 曲线直接引用合批计划的扁平坐标，不重新采样；框选只投影 + 矩形判定。
   */
  let boxIndex = null
  /** 诊断：最近一次框选是否走了索引、索引规模（验收/基准读）。 */
  let lastBoxSelectInfo = { indexed: false, entries: 0 }
  /** 上一次重建对应的文档引用：引用相同 = 只有选择/控制点/标注状态变化。 */
  let lastDocument = null
  /**
   * 重建重入闸（P3 性能）：曲面会话在内核网格就绪时会 emit，而 `rebuild` 内部
   * 又会逐面 `ensureSurface`。没有闸门时每次 emit 都强制整场景重建，形成
   * 「重建 → ensureSurface → emit → 重建」的 O(N²) 递归；大文档（上千曲面）
   * 会把主线程钉死。这里合并成「重建中忽略 emit，结束后补一次」。
   */
  let rebuildInProgress = false
  let surfaceRebuildPending = false
  /** 曲面内核网格是逐面异步就绪的；每个都触发整场景重建会退化。合并到
   * 至多 250ms 一次（尾沿），加载期与交互期都只重建少量次数。 */
  let surfaceRebuildTimer = null
  /**
   * 逐对象路径（小文档/块图元）的样式登记，选中变化时就地改材质颜色，
   * 不需要整层重建。`vertexColorIds` 里的对象（逐面颜色多重曲面）不能就地
   * 改色，选中变化时回退整层重建。
   */
  let legacyStyleById = new Map()
  let vertexColorIds = new Set()
  /** 控制点覆盖层对象（控制网线 + 标记），快路径重画时按这个清单释放。 */
  let controlPointObjects = []
  /** 合批调试快照：计划规模、是否复用几何、整层重建 vs 只刷新的次数。 */
  let lastBatchPlanCounts = { curves: 0, points: 0, curveObjects: 0 }
  let lastBatchPlanReused = false
  let fullRebuildCount = 0
  let selectionRefreshCount = 0
  let lastSelectionUpdates = 0
  /** P301：删除走“只脏更新受影响分块”的次数（不进 fullRebuildCount）。 */
  let dirtyUpdateCount = 0
  /**
   * 曲面/网格合批（P4）。与曲线合批一样，合批对象不进 `owned`：文档重建时
   * 可以复用几何，只改顶点色；曲面/网格对象没有独立的 three 对象，
   * Gumball 预览改合批分块里的顶点。
   */
  let surfaceBatch = null
  /** 当前文档是否真的走了曲面合批（小文档/候选不足时为 false）。 */
  let surfaceBatchActive = false
  /** 已进合批的 id 集合：逐对象绘制循环用它跳过重复绘制。 */
  let surfaceBatchIds = new Set()
  /** id → 合批条目（P4 增量更新/LOD/摘要的真相；与 builder 内是同一对象）。 */
  let surfaceEntryById = new Map()
  /** 上一次全量重建的曲面候选（未合批时 sceneDigest 用同一套条目同口径摘要）。 */
  let lastSurfaceCandidates = []
  /** 需要显式报告的回退对象（块图元/缺网格/坏网格/注释）。 */
  let surfaceFallbacks = []
  /** 合批的拾取代理（不进场景，只给 Raycaster）。 */
  let surfaceBatchPickables = []
  /** 合批的渲染对象（分块 + 边界线），用于重挂/摘除时精确比对。 */
  let surfaceBatchObjects = []
  /** 曲面 LOD 的相机变化去抖定时器。 */
  let surfaceLodTimer = null
  let surfaceLodUpdateCount = 0
  let surfaceIncrementalUpdates = 0
  let surfaceSelectionUpdates = 0
  /**
   * M3：网格到达在 50–100 ms 内往往有多个，逐个 `surfaceBatch.flush()` 会重建
   * 同一分块 N 次（暖缓存 200 个网格实测 28 s）。这里把同一轮内的多个条目合并
   * 成一次 flush。
   */
  let surfaceBatchFlushScheduled = false
  /** M3 性能诊断：网格到达后客户端处理耗时（验收定位瓶颈）。 */
  let brepMeshUpdateMs = 0
  let brepMeshUpdateCount = 0
  let brepMeshUpdateMaxMs = 0
  let brepMeshFlushMs = 0
  let brepMeshFlushCount = 0
  /**
   * M3：三角化流式到达时的**渲染节流**（毫秒）。
   *
   * 软件 GL 下渲染一帧 1M+ 三角形要 ~1 s；若每个批次都请求一帧，200 个网格
   * 到达期间的 20+ 帧会把主线程占满，fetch 回调排队 → "粗档完成"反而被拖慢。
   * 这里把流式期间的帧率限制到 ≤1 帧 / 2.5 s（仍能看到逐步成形），队列空闲后
   * 最后一次 flush 会补一帧。
   */
  let lastBrepStreamRenderAt = 0
  let brepStreamRenderTimer = null
  /** M3：bbox 合批占位的选择更新次数（只改顶点色）。 */
  let brepBatchSelectionUpdates = 0
  /**
   * LOD 锁定（验收/截图/像素对比用）：'full' 或 'proxy' 时暂停相机驱动的
   * 自动切档；null = 正常自动 LOD。生产交互不设置，始终为 null。
   */
  let surfaceLodLock = null
  /** 曲面 LOD 档按 id 跨重建保留（重建后不会立刻跳回完整网格）。 */
  const surfaceLodById = new Map()
  /** 已登记到 faceMaterials/lineMaterials 的合批材质（clearOverlay 重置）。 */
  let surfaceRegisteredFaceMaterials = new Set()
  let surfaceRegisteredLineMaterials = new Set()
  /**
   * M3：B-Rep bbox 占位合批。三万个 bbox 线框/拾取盒太贵，合批成少量
   * `LineSegments` + 每分块一个拾取 `Mesh`（不进场景）。
   */
  let brepBatch = null
  let brepBatchActive = false
  /** 合批的拾取代理（不进场景，只给 Raycaster）。 */
  let brepBatchPickables = []
  /** 合批的渲染对象（重挂/摘除时精确比对）。 */
  let brepBatchObjects = []
  let brepBatchRegisteredLineMaterials = new Set()
  /** 最近一次合批摘要（验收/调试；小文档时为 inactive）。 */
  let brepBatchInfoState = { records: 0, groups: 0 }
  /** 圆/弧/样条采样缓存（P295）：跨文档重建复用，键含 LOD 段数。 */
  const curveSampleCache = new Map()
  let disposed = false
  /** 当前选择（来自会话快照）；Gumball、框选与预览共用。 */
  let selectedIdList = []
  /** 捕捉用的几何文档（文档变化时整体替换；候选按当前指针/半径按需重算）。 */
  let snapDocument = null
  /** 最近一次 `updateSnapIndicator` 的候选（调试/状态栏读数量）。 */
  let snapCandidateList = []
  /** 最近一次捕捉命中（指针位置变化时更新；拾取时优先于射线命中）。 */
  let lastSnap = null
  /**
   * 垂足/切点的参考点：最近一次点击捕捉到的世界坐标（Rhino 的“上一次拾取点”）。
   * 命令模式下优先用命令层给的点（命令起点/上一拾取，见 `options.snapReference`）。
   */
  let snapReferencePoint = null

  /* ── 显示分析（M7）：剖切 / 斑马线 / 显示模式 ───────────────── */

  /**
   * 剖切句柄（Phase 3：`bio-viewport` 的 `createSection`）。
   *
   * 内核负责：状态 → `THREE.Plane[]`、逐材质挂 `clippingPlanes`、剖切面示意
   * （半透明矩形 + 边框）的增删与释放。本层只提供"哪些材质该被裁"和
   * "示意面用什么颜色"，不再自己算平面/建示意几何。
   */
  const section = createSection({
    scene,
    helperSize: 20,
    colors: { surface: colors.surface, border: colors.selected },
    materials: () => {
      const materials = []
      root.traverse((object) => {
        // Gumball 手柄永远不被剖切（否则用户看不到自己正在拖的轴）。
        if (object.userData?.gumballAxis !== undefined) return
        const material = object.material
        if (Array.isArray(material)) materials.push(...material)
        else if (material !== undefined) materials.push(material)
      })
      return materials
    },
  })
  /** 当前显示模式（着色/线框/半透明）；新面材质创建时立即继承。 */
  let displayMode = 'shaded'
  /** 斑马线开关；只影响面材质。 */
  let zebraEnabled = false
  /** 本层创建的面材质（曲面/网格）：显示模式与斑马线只作用于它们。 */
  let faceMaterials = []
  /** 点/线材质计数：验收断言“斑马线不作用于点线”用。 */
  let pointMaterialCount = 0
  let lineMaterialCount = 0

  /** 把 three 对象登记到 id 上（预览平移用）。 */
  function registerObject(id, object) {
    if (typeof id !== 'string') return
    const list = objectsById.get(id)
    if (list === undefined) objectsById.set(id, [object])
    else list.push(object)
  }

  const raycaster = new THREE.Raycaster()
  const pointerNdc = new THREE.Vector2()

  function clearOverlay() {
    for (const child of [...root.children]) root.remove(child)
    for (const resource of owned) resource?.dispose?.()
    owned = []
    pickables = []
    boxIndex = null
    lockedIds = new Set()
    objectsById = new Map()
    legacyStyleById = new Map()
    vertexColorIds = new Set()
    controlPointObjects = []
    controlPointMarkerSets = []
    /** 网格几何随文档重建失效；子对象/边高亮由 rebuild 末尾按状态重画。 */
    meshGeometryById = new Map()
    polySurfaceGeometryById = new Map()
    faceMaterials = []
    pointMaterialCount = 0
    lineMaterialCount = 0
    controlPointTexture = null
    // 注释标签的 Sprite 随重建重挂；纹理缓存故意保留（跨重建/跨选择复用）。
    autoLabels = []
    worldLabels = []
    annotationRenderInfo = { count: 0, ids: [], labels: [], segments: [] }
    blockRenderInfo = { count: 0, ids: [], primitives: 0, warnings: [] }
    disposeSubHighlight()
    disposeMeshEdgeHighlight()
    disposeGumball()
    disposeMeshAnalysisObjects()
    meshAnalysisState = {
      visible: false,
      objectId: null,
      mode: null,
      kind: null,
      vertexValueCount: 0,
      faceValueCount: 0,
      min: null,
      max: null,
      direction: null,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      segmentCount: 0,
    }
    meshMaterials = []
    meshNormalsInfo = { enabled: false, objectId: null, segmentCount: 0 }
    // 法向覆盖层依赖具体网格几何：文档重建后旧几何没了，开关口径回到「关」，
    // 而不是留下一个 `enabled:true` 但画面上没有线的假状态。线框/背面/平滑是
    // 材质级开关，保留并在新材质创建时继承。
    meshDisplayOptions = { ...meshDisplayOptions, normals: false }
  }

  function track(geometry, material) {
    owned.push(geometry)
    if (Array.isArray(material)) owned.push(...material.filter(Boolean))
    else if (material) owned.push(material)
  }

  /**
   * 逐对象路径的样式登记（P295）。
   *
   * 选中只改颜色/透明度/点尺寸时需要知道"未选中时的基色与不透明度"，这些值
   * 只有创建材质的那一刻最清楚，所以在创建处登记，不在事后反推。
   */
  function registerLegacyStyle(definition, entries) {
    const id = definition?.id
    if (typeof id !== 'string') return
    let record = legacyStyleById.get(id)
    if (record === undefined) {
      record = { locked: definition.locked === true, entries: [] }
      legacyStyleById.set(id, record)
    }
    if (definition.locked === true) record.locked = true
    for (const entry of entries) {
      if (entry === null || entry === undefined || entry.material === undefined) continue
      record.entries.push(entry)
    }
  }

  /** 把一组样式登记应用到某个选择态（锁定优先于选中，与创建时同一口径）。 */
  function applyLegacyStyle(record, selected) {
    const locked = record.locked === true
    for (const entry of record.entries) {
      const material = entry.material
      if (material === null || material === undefined) continue
      const color = locked ? colors.locked : selected ? colors.selected : entry.base
      if (material.color?.setHex !== undefined) material.color.setHex(color)
      if (Number.isFinite(entry.baseOpacity)) {
        material.opacity = locked
          ? entry.lockedOpacity
          : selected
            ? entry.selectedOpacity
            : entry.baseOpacity
      }
      if (Number.isFinite(entry.baseSize)) {
        material.size = locked ? entry.lockedSize : selected ? entry.selectedSize : entry.baseSize
      }
    }
  }

  /* ── 大文档合批（P295） ─────────────────────────────────────── */

  function disposeBatches() {
    if (curveBatch === null) return
    for (const object of curveBatch.built?.objects ?? []) root.remove(object)
    curveBatch.dispose()
    curveBatch = null
    lastCurvePlanHash = null
    lastPointPlanHash = null
  }

  /** 把（复用的）合批对象重新挂回场景：`clearOverlay` 会清空 root 子节点。 */
  function attachBatchObjects() {
    if (curveBatch?.built === null || curveBatch?.built === undefined) return
    for (const object of curveBatch.built.objects) root.add(object)
  }

  /** 合批材质也要登记：剖切、斑马线/显示模式的"不作用于点线"计数口径不变。 */
  function registerBatchMaterials() {
    if (curveBatch?.lineMaterial !== null && curveBatch?.lineMaterial !== undefined) {
      registerLineMaterial(curveBatch.lineMaterial)
    }
    if (curveBatch?.pointMaterial !== null && curveBatch?.pointMaterial !== undefined) {
      registerPointMaterial(curveBatch.pointMaterial)
    }
  }

  /* ── 曲面/网格合批（P4） ─────────────────────────────────────── */

  /** 释放合批资源（几何/材质/拾取代理）；合批对象不进 `owned`，在这里统一释放。 */
  function disposeSurfaceBatches() {
    if (surfaceBatch === null) {
      surfaceBatchActive = false
      surfaceBatchIds = new Set()
      surfaceBatchPickables = []
      surfaceBatchObjects = []
      return
    }
    for (const object of surfaceBatch.objects()) root.remove(object)
    if (surfaceBatchPickables.length > 0) {
      const proxies = new Set(surfaceBatchPickables)
      pickables = pickables.filter((object) => !proxies.has(object))
    }
    surfaceBatch.dispose()
    surfaceBatch = null
    surfaceBatchActive = false
    surfaceBatchIds = new Set()
    surfaceBatchPickables = []
    surfaceBatchObjects = []
  }

  /** 把（重建/新增的）合批对象挂回场景，并摘掉被替换的旧对象。 */
  function attachSurfaceBatchObjects() {
    if (surfaceBatch === null) return
    const next = surfaceBatch.objects()
    const nextSet = new Set(next)
    for (const object of surfaceBatchObjects) {
      if (!nextSet.has(object)) root.remove(object)
    }
    for (const object of next) {
      if (object.parent !== root) root.add(object)
    }
    surfaceBatchObjects = next
  }

  /** 拾取代理不进场景：合批重建后只替换 Raycaster 目标列表里的那一批。 */
  function refreshSurfaceBatchPickables() {
    if (surfaceBatchPickables.length > 0) {
      const stale = new Set(surfaceBatchPickables)
      pickables = pickables.filter((object) => !stale.has(object))
    }
    const next = surfaceBatch?.pickables ?? []
    surfaceBatchPickables = next
    if (next.length > 0) pickables.push(...next)
  }

  /** 合批面/线材质登记：剖切、斑马线、显示模式与网格显示开关共用既有通道。 */
  function registerSurfaceBatchMaterials() {
    if (surfaceBatch === null) return
    for (const material of surfaceBatch.materials()) {
      if (surfaceRegisteredFaceMaterials.has(material)) continue
      registerFaceMaterial(material)
      surfaceRegisteredFaceMaterials.add(material)
      if (material.userData?.bioSurfaceVariant === 'mesh') {
        meshMaterials.push(material)
        applyMeshDisplayOptionsToMaterial(material)
      }
    }
    for (const material of surfaceBatch.lineMaterials()) {
      if (surfaceRegisteredLineMaterials.has(material)) continue
      registerLineMaterial(material)
      surfaceRegisteredLineMaterials.add(material)
    }
    // 半透明显示模式的 material.opacity 会与顶点 alpha 相乘：把顶点 alpha 反向
    // 放大，避免 0.3 × 0.25 变成几乎看不见的 0.075（旧路径是 min(0.3, 0.25)）。
    surfaceBatch.setAlphaScale(displayMode === 'ghost' ? 1 / SURFACE_BASE_ALPHA : 1)
  }

  /** 任意数组视图（普通数组/TypedArray）→ Float32Array；不合法返回 null。 */
  function toFloat32Array(value) {
    if (value instanceof Float32Array) return value
    if (Array.isArray(value)) return Float32Array.from(value)
    if (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 4) return Float32Array.from(value)
    return null
  }

  /** 任意数组视图 → Uint32Array（顶点索引）；不合法返回 null。 */
  function toIndexArray(value) {
    if (value instanceof Uint32Array) return value
    if (value instanceof Uint16Array || value instanceof Int32Array) return Uint32Array.from(value)
    if (Array.isArray(value)) return Uint32Array.from(value)
    if (ArrayBuffer.isView(value)) return Uint32Array.from(value)
    return null
  }

  /** 深度缓存/内核给出的边折线（`{points}`）→ 扁平线段数组（每段 2 顶点）。 */
  function flattenSurfaceEdges(edges) {
    if (!Array.isArray(edges) || edges.length === 0) return null
    let total = 0
    for (const edge of edges) {
      const points = edge?.points
      if (points === null || points === undefined) continue
      if (!Array.isArray(points) && !ArrayBuffer.isView(points)) continue
      total += Math.floor(points.length / 3) * 3
    }
    if (total < 6) return null
    const flat = new Float32Array(total)
    let cursor = 0
    for (const edge of edges) {
      const points = edge?.points
      if (points === null || points === undefined) continue
      if (!Array.isArray(points) && !ArrayBuffer.isView(points)) continue
      const count = Math.floor(points.length / 3) * 3
      for (let index = 0; index < count; index += 1) flat[cursor + index] = points[index]
      cursor += count
    }
    return flat
  }

  /** 合批条目工厂：统一数组类型、包围盒、LOD 档；无几何返回 null。 */
  function makeSurfaceEntry(options) {
    const {
      definition,
      variant,
      positions,
      indices,
      normals = null,
      baseColors = null,
      edgePositions = null,
    } = options
    const bounds = boundsOfSurfaceGeometry(positions, indices)
    if (bounds === null) return null
    const locked = definition.locked === true
    const id = definition.id
    const sphere = sphereOfBounds(bounds)
    const entry = {
      id,
      kind: options.kind ?? definition.kind,
      variant,
      base: colorFromDefinition(definition, colors.surface),
      locked,
      selected: options.selected === true && !locked,
      positions,
      indices,
      normals,
      baseColors,
      edgePositions,
      bounds,
      center: sphere.center,
      radius: sphere.radius,
      lod: surfaceLodById.get(id) === 'proxy' ? 'proxy' : 'full',
      sourceMesh: options.sourceMesh ?? null,
    }
    return entry
  }

  /**
   * 一个曲面定义 → 合批条目。
   *
   * 三种几何来源：
   *  - `planar-surface`：文档里的三角形（与逐对象 `addSurface` 同口径）；
   *  - `polysurface`：文档保存的 B-Rep 快照网格 + 逐面颜色；
   *  - 其它曲面：内核会话 tessellate 的 `record.mesh`（未就绪不画）。
   */
  function surfaceEntryFromDefinition(definition, selectedSet) {
    if (definition === null || definition === undefined || typeof definition.id !== 'string') {
      return { entry: null, reason: 'invalid-definition' }
    }
    const selected = selectedSet.has(definition.id)
    if (definition.kind === 'planar-surface') {
      const triangles = Array.isArray(definition.triangles) ? definition.triangles : []
      if (triangles.length === 0) return { entry: null, reason: 'invalid-planar' }
      const positions = new Float32Array(triangles.length * 9)
      const indices = new Uint32Array(triangles.length * 3)
      let cursor = 0
      for (const triangle of triangles) {
        if (!Array.isArray(triangle) || triangle.length < 3) {
          return { entry: null, reason: 'invalid-planar' }
        }
        for (let corner = 0; corner < 3; corner += 1) {
          const point = triangle[corner]
          if (!Array.isArray(point) || point.length < 3) {
            return { entry: null, reason: 'invalid-planar' }
          }
          positions[cursor * 3] = point[0]
          positions[cursor * 3 + 1] = point[1]
          positions[cursor * 3 + 2] = point[2]
          indices[cursor] = cursor
          cursor += 1
        }
      }
      const corners = Array.isArray(definition.corners) ? definition.corners : []
      let edgePositions = null
      if (corners.length >= 2) {
        edgePositions = new Float32Array(corners.length * 6)
        for (let index = 0; index < corners.length; index += 1) {
          const a = corners[index]
          const b = corners[(index + 1) % corners.length]
          edgePositions[index * 6] = a[0]
          edgePositions[index * 6 + 1] = a[1]
          edgePositions[index * 6 + 2] = a[2]
          edgePositions[index * 6 + 3] = b[0]
          edgePositions[index * 6 + 4] = b[1]
          edgePositions[index * 6 + 5] = b[2]
        }
      }
      return {
        entry: makeSurfaceEntry({
          definition,
          variant: 'surface',
          positions,
          indices,
          edgePositions,
          selected,
        }),
        reason: null,
      }
    }
    if (definition.kind === 'polysurface') {
      const positions = toFloat32Array(definition.positions)
      const indices = toIndexArray(definition.indices)
      if (positions === null || indices === null) {
        return { entry: null, reason: 'invalid-mesh' }
      }
      const normals =
        definition.normals !== null &&
        definition.normals !== undefined &&
        definition.normals.length === positions.length
          ? toFloat32Array(definition.normals)
          : null
      // 逐面颜色始终算进条目（选中态也不丢）：批路径用逐顶点色实现“选中只改色，
      // 取消选中能还原面颜色”；逐对象路径仍在选中时回退整层重建。
      const baseColors = polySurfaceVertexColorArray(
        definition,
        positions,
        indices,
        colorFromDefinition(definition, colors.surface),
      )
      return {
        entry: makeSurfaceEntry({
          definition,
          variant: 'surface',
          positions,
          indices,
          normals,
          baseColors,
          edgePositions: flattenSurfaceEdges(definition.edges),
          selected,
        }),
        reason: null,
      }
    }
    const record = surfaceSession?.get?.(definition.id)
    const mesh = record?.mesh ?? null
    if (mesh === null || mesh === undefined) {
      return { entry: null, reason: 'mesh-pending' }
    }
    const positions = toFloat32Array(mesh.positions)
    const indices = toIndexArray(mesh.indices)
    if (positions === null || indices === null) {
      return { entry: null, reason: 'invalid-mesh' }
    }
    const normals =
      mesh.normals !== null &&
      mesh.normals !== undefined &&
      mesh.normals.length === positions.length
        ? toFloat32Array(mesh.normals)
        : null
    return {
      entry: makeSurfaceEntry({
        definition,
        variant: 'surface',
        positions,
        indices,
        normals,
        edgePositions: flattenSurfaceEdges(mesh.edges),
        selected,
        sourceMesh: mesh,
      }),
      reason: null,
    }
  }

  /** 统一缓存网格拾取/子对象高亮几何与多边形拓扑映射（避免四处重复）。 */
  function cacheMeshGeometry(id, positions, indices, normals, definition) {
    const polyInfo = polyTopologyFromMesh(definition, positions, indices)
    const faceOfTriangle =
      polyInfo?.faceOfTriangle ??
      (Array.isArray(definition?.faceOfTriangle) ? definition.faceOfTriangle : undefined)
    meshGeometryById.set(id, {
      positions,
      indices,
      normals: normals ?? undefined,
      topology: buildMeshTopology(positions, indices),
      polyData: polyInfo?.polyData ?? null,
      faceOfTriangle,
    })
  }

  /** 三角/多边形网格定义 → 合批条目（`MeshStandardMaterial` 通道）。 */
  function meshEntryFromDefinition(definition, selectedSet) {
    const positions = toFloat32Array(definition.positions)
    const indices = toIndexArray(definition.indices)
    if (positions === null || indices === null) {
      return { entry: null, reason: 'invalid-mesh' }
    }
    const normals =
      definition.normals !== null &&
      definition.normals !== undefined &&
      definition.normals.length === positions.length
        ? toFloat32Array(definition.normals)
        : null
    const polyInfo = polyTopologyFromMesh(definition, positions, indices)
    const edgePositions =
      polyInfo !== null ? polyEdgePositionsArray(positions, polyInfo.polyData.polyEdges) : null
    return {
      entry: makeSurfaceEntry({
        definition,
        variant: 'mesh',
        positions,
        indices,
        normals,
        edgePositions,
        selected: selectedSet.has(definition.id),
      }),
      reason: null,
    }
  }

  /**
   * 全量重建时的曲面/网格候选（可见对象）。
   *
   * 候选与“是否合批”无关：未合批时 `sceneDigest` 也用它按同一套口径算摘要，
   * 这样“合批 vs 逐对象”“增量 vs 全量重建”两两可比。`entry === null` 就是
   * 无法画/无法合批的对象，由 `surfaceFallbacks` 显式报告。
   */
  function collectSurfaceCandidates(data, selectedSet) {
    const candidates = []
    for (const meshDefinition of data.meshes) {
      if (!meshDefinition.visible) continue
      const built = meshEntryFromDefinition(meshDefinition, selectedSet)
      candidates.push({
        id: meshDefinition.id,
        kind: 'mesh',
        entry: built.entry,
        reason: built.reason,
        definition: meshDefinition,
      })
    }
    for (const surface of data.surfaces) {
      if (!surface.visible) continue
      const built = surfaceEntryFromDefinition(surface, selectedSet)
      candidates.push({
        id: surface.id,
        kind: surface.kind,
        entry: built.entry,
        reason: built.reason,
        definition: surface,
      })
    }
    return candidates
  }

  /** 无法合批对象的显式报告（块图元、缺网格、坏网格、平面面坏三角形）。 */
  function collectSurfaceFallbacks(candidates, data) {
    const fallbacks = []
    for (const candidate of candidates) {
      if (candidate.entry !== null) continue
      fallbacks.push({
        id: candidate.id,
        kind: candidate.kind,
        reason: candidate.reason ?? 'unsupported-surface',
      })
    }
    for (const block of data.blocks ?? []) {
      if (!block.visible) continue
      const primitives = Array.isArray(block.primitives) ? block.primitives : []
      const count = primitives.filter(
        (primitive) => primitive.kind === 'mesh' || primitive.kind === 'planar-surface',
      ).length
      if (count > 0) {
        fallbacks.push({
          id: block.id,
          kind: 'block-instance',
          reason: 'block-primitive',
          primitives: count,
        })
      }
    }
    return fallbacks
  }

  /* ── M3：B-Rep bbox 占位合批 ─────────────────────────────────── */

  /** 释放 bbox 合批：摘场景对象、摘拾取代理、释放几何/材质。 */
  function disposeBrepBatches() {
    if (brepBatch === null) {
      brepBatchActive = false
      brepBatchPickables = []
      brepBatchObjects = []
      return
    }
    for (const object of brepBatchObjects) root.remove(object)
    if (brepBatchPickables.length > 0) {
      const stale = new Set(brepBatchPickables)
      pickables = pickables.filter((object) => !stale.has(object))
    }
    brepBatch.dispose()
    brepBatch = null
    brepBatchActive = false
    brepBatchPickables = []
    brepBatchObjects = []
    brepBatchRegisteredLineMaterials = new Set()
    brepBatchInfoState = { records: 0, groups: 0 }
  }

  /**
   * 验收/调试：运行时开关 bbox 合批并立即重建（同一场景前后对比 draw calls）。
   * 返回生效值；产品 UI 不提供入口（M3 验收脚本用）。
   */
  function setBrepBatchEnabled(enabled) {
    brepBatchEnabled = enabled !== false
    rebuild(session.getState(), { force: true })
    return brepBatchEnabled
  }

  /** 把合批渲染对象挂回 root（`clearOverlay` 会清空 root 子节点）。 */
  function attachBrepBatchObjects() {
    if (brepBatch === null) return
    const next = brepBatch.objects()
    const nextSet = new Set(next)
    for (const object of brepBatchObjects) {
      if (!nextSet.has(object)) root.remove(object)
    }
    for (const object of next) {
      if (object.parent !== root) root.add(object)
    }
    brepBatchObjects = next
  }

  /** 拾取代理不进场景：只替换 Raycaster 目标列表里的那一批。 */
  function refreshBrepBatchPickables() {
    if (brepBatchPickables.length > 0) {
      const stale = new Set(brepBatchPickables)
      pickables = pickables.filter((object) => !stale.has(object))
    }
    const next = brepBatch?.pickables() ?? []
    brepBatchPickables = next
    if (next.length > 0) pickables.push(...next)
  }

  /** 合批线材质登记（剖切/显示模式与既有通道一致）。 */
  function registerBrepBatchMaterials() {
    if (brepBatch === null) return
    for (const material of brepBatch.lineMaterials()) {
      if (brepBatchRegisteredLineMaterials.has(material)) continue
      registerLineMaterial(material)
      brepBatchRegisteredLineMaterials.add(material)
    }
  }

  /**
   * 同步 bbox 占位合批。`placeholders` 是本帧所有可见 Brep 占位（没有网格的）；
   * 只重建变化分块。返回 false 表示构建失败（调用方回退逐对象）。
   */
  function syncBrepBatch(placeholders, selectedSet) {
    if (brepBatch === null) {
      try {
        brepBatch = createBrepBatchBuilder({
          baseColor: colors.line,
          selectedColor: colors.selected,
          lockedColor: colors.locked,
          recordsPerChunk: brepBatchRecordsPerChunk,
        })
      } catch {
        brepBatch = null
        return false
      }
    }
    const entries = []
    for (const brep of placeholders) {
      if (brep?.bounds === undefined || brep?.bounds === null) continue
      entries.push({
        id: brep.id,
        bounds: brep.bounds,
        color: typeof brep.color === 'number' ? brep.color : colors.line,
        locked: brep.locked === true,
        selected: selectedSet.has(brep.id) && brep.locked !== true,
      })
    }
    try {
      brepBatch.sync(entries)
      brepBatch.flush()
    } catch {
      disposeBrepBatches()
      return false
    }
    brepBatchActive = true
    brepBatchInfoState = { records: brepBatch.size, groups: brepBatch.info().groups }
    attachBrepBatchObjects()
    registerBrepBatchMaterials()
    refreshBrepBatchPickables()
    return true
  }

  /** 网格到达/对象删除：从 bbox 合批里摘掉该 id（增量，只重建一个分块）。 */
  function removeBrepBatchEntry(id) {
    if (brepBatch === null) return false
    const removed = brepBatch.removeEntry(id)
    if (!removed) return false
    brepBatch.flush()
    attachBrepBatchObjects()
    refreshBrepBatchPickables()
    brepBatchInfoState = { records: brepBatch.size, groups: brepBatch.info().groups }
    view.requestRender?.()
    return true
  }

  /** 选择快路径：只改该记录 8 个顶点色，不重建几何。 */
  function updateBrepBatchSelection(selectedSet, changedIds) {
    if (!brepBatchActive || brepBatch === null) return 0
    const updated = brepBatch.updateSelection(selectedSet, changedIds)
    if (updated > 0) view.requestRender?.()
    return updated
  }

  /**
   * 流式到达期间的节流渲染：≤1 帧 / 2.5 s，并保证尾部补一帧。
   *
   * 只作用于「网格到达触发的视觉更新」；文档重建/选择/相机等交互仍走
   * `view.requestRender()` 立即渲染（用户操作不能被节流）。
   */
  function scheduleBrepStreamRender() {
    if (disposed) return
    const intervalMs = 2500
    const now = performance.now()
    const elapsed = now - lastBrepStreamRenderAt
    if (elapsed >= intervalMs) {
      lastBrepStreamRenderAt = now
      view.requestRender?.()
      return
    }
    if (brepStreamRenderTimer !== null) return
    brepStreamRenderTimer = setTimeout(() => {
      brepStreamRenderTimer = null
      if (disposed) return
      lastBrepStreamRenderAt = performance.now()
      view.requestRender?.()
    }, intervalMs - elapsed)
  }

  /**
   * 合并同一轮内到达的网格：一帧/一个微任务只 flush 一次合批分块。
   *
   * 调用方在批内多次 `updateEntry` 后只调本函数；`flush()` 会重建所有脏分块。
   */
  function scheduleSurfaceBatchFlush() {
    if (surfaceBatchFlushScheduled) return
    surfaceBatchFlushScheduled = true
    queueMicrotask(() => {
      surfaceBatchFlushScheduled = false
      if (disposed || surfaceBatch === null) return
      const started = performance.now()
      surfaceBatch.flush()
      surfaceBatchIds = new Set(surfaceBatch.entryList().map((entry) => entry.id))
      attachSurfaceBatchObjects()
      registerSurfaceBatchMaterials()
      refreshSurfaceBatchPickables()
      scheduleBrepStreamRender()
      brepMeshFlushMs += performance.now() - started
      brepMeshFlushCount += 1
    })
  }

  /** 建/重建曲面合批；构建失败返回 false（调用方回退逐对象路径，不静默画错）。 */
  function syncSurfaceBatch(candidates) {
    const entries = []
    for (const candidate of candidates) {
      if (candidate.entry !== null) entries.push(candidate.entry)
    }
    disposeSurfaceBatches()
    if (entries.length === 0) return false
    const builder = new SurfaceBatchBuilder({
      selected: colors.selected,
      locked: colors.locked,
    })
    try {
      for (const entry of entries) builder.addEntry(entry)
      builder.build()
    } catch {
      builder.dispose()
      return false
    }
    surfaceBatch = builder
    surfaceBatchActive = true
    surfaceBatchIds = new Set(entries.map((entry) => entry.id))
    surfaceEntryById = new Map(entries.map((entry) => [entry.id, entry]))
    // 已删除对象的 LOD 记录不再保留（跨重建只影响内存，不影响绘制）。
    for (const id of [...surfaceLodById.keys()]) {
      if (!surfaceBatchIds.has(id)) surfaceLodById.delete(id)
    }
    attachSurfaceBatchObjects()
    registerSurfaceBatchMaterials()
    refreshSurfaceBatchPickables()
    return true
  }

  /** 屏幕尺寸 LOD 决策（滞回：远处 <18 px 降档，回到 >36 px 才升档）。 */
  function surfaceLodTarget(entry) {
    const triangles = entry.indices.length / 3
    if (triangles <= SURFACE_LOD_MIN_TRIANGLES) return 'full'
    const unit = worldPerPixel()
    if (!(unit > 0)) return 'full'
    const pixels = (2 * (entry.radius ?? 0)) / unit
    if (!Number.isFinite(pixels)) return 'full'
    if (entry.lod === 'proxy') return pixels >= SURFACE_LOD_FULL_PX ? 'full' : 'proxy'
    return pixels <= SURFACE_LOD_PROXY_PX ? 'proxy' : 'full'
  }

  /** 按当前相机重算所有曲面 LOD；只重建档位变化的分组。 */
  function updateSurfaceBatchLod() {
    if (!surfaceBatchActive || surfaceBatch === null) return 0
    let changed = 0
    for (const entry of surfaceBatch.entryList()) {
      const target = surfaceLodLock ?? surfaceLodTarget(entry)
      if (target === entry.lod) continue
      if (!surfaceBatch.setLod(entry.id, target)) continue
      surfaceLodById.set(entry.id, target)
      changed += 1
    }
    if (changed === 0) return 0
    surfaceBatch.flush()
    attachSurfaceBatchObjects()
    refreshSurfaceBatchPickables()
    surfaceLodUpdateCount += 1
    view.requestRender?.()
    return changed
  }

  /**
   * P4 验收：锁定/解锁曲面 LOD 档（'full' | 'proxy' | null）。
   *
   * 像素对比必须比较“同样的完整网格”，否则 0.9% 的差异会来自 LOD 近似而不是
   * 合批本身；截图脚本在按下快门前锁 full，拍完再解锁回自动。
   */
  function setSurfaceLodLock(lock) {
    surfaceLodLock = lock === 'full' || lock === 'proxy' ? lock : null
    if (!surfaceBatchActive || surfaceBatch === null) return surfaceLodLock
    if (surfaceLodLock === null) {
      updateSurfaceBatchLod()
      return null
    }
    let changed = 0
    for (const entry of surfaceBatch.entryList()) {
      if (!surfaceBatch.setLod(entry.id, surfaceLodLock)) continue
      surfaceLodById.set(entry.id, surfaceLodLock)
      changed += 1
    }
    if (changed > 0) {
      surfaceBatch.flush()
      attachSurfaceBatchObjects()
      refreshSurfaceBatchPickables()
      view.requestRender?.()
    }
    return surfaceLodLock
  }

  /** 相机变化去抖 180 ms 后再算 LOD：连续拖拽只算一次，避免每帧重排分块。 */
  function scheduleSurfaceLodUpdate() {
    if (!surfaceBatchActive || surfaceLodTimer !== null || disposed) return
    surfaceLodTimer = setTimeout(() => {
      surfaceLodTimer = null
      if (!disposed) updateSurfaceBatchLod()
    }, 180)
  }

  /**
   * 曲面内核 mesh 到达/更新后的**增量**刷新（P4）。
   *
   * 旧路径每次 `surfaceSession.emit` 都强制整场景 rebuild（900 个曲面 =
   * 每次内核返回都重 decode 整份文档）。合批生效后这里只比对 `record.mesh`
   * 引用：变了就原地重写该对象（同拓扑）或只重建它的分组，绝不整场景重建。
   */
  function refreshSurfaceBatchFromSession() {
    if (!surfaceBatchActive || surfaceBatch === null || !isArchDocument(lastDocument)) {
      return false
    }
    const selectedSet = new Set(selectedIdList)
    let touched = 0
    for (const object of lastDocument.objects) {
      if (!isSurfaceObject(object)) continue
      if (object.kind === 'planar-surface' || object.kind === 'polysurface') continue
      const style = effectiveGeoStyle(lastDocument, object)
      if (!style.visible) continue
      const record = surfaceSession?.get?.(object.id)
      const mesh = record?.mesh ?? null
      const current = surfaceEntryById.get(object.id)
      if (mesh === null || mesh === undefined) {
        // 定义变了：会话先清空旧网格再重建。合批记录必须同步撤掉，不能继续
        // 画上一版几何（旧路径靠整层重建达到同一效果）。
        if (current !== undefined) {
          surfaceBatch.removeEntries([object.id])
          surfaceEntryById.delete(object.id)
          touched += 1
        }
        continue
      }
      if (current !== undefined && current.sourceMesh === mesh) continue
      const definition = {
        id: object.id,
        kind: object.kind,
        locked: style.locked === true,
        ...(typeof style.color === 'string' ? { color: style.color } : {}),
      }
      const built = surfaceEntryFromDefinition(definition, selectedSet)
      if (built.entry === null) continue
      if (current === undefined) {
        surfaceBatch.addEntry(built.entry)
      } else {
        surfaceBatch.updateEntry(built.entry)
      }
      surfaceEntryById.set(object.id, built.entry)
      touched += 1
    }
    if (touched === 0) return false
    surfaceBatch.flush()
    surfaceBatchIds = new Set(surfaceBatch.entryList().map((entry) => entry.id))
    surfaceFallbacks = surfaceFallbacks.filter(
      (fallback) => !surfaceEntryById.has(fallback.id),
    )
    attachSurfaceBatchObjects()
    registerSurfaceBatchMaterials()
    refreshSurfaceBatchPickables()
    surfaceIncrementalUpdates += 1
    view.requestRender?.()
    return true
  }

  /* ── 材质状态：剖切 / 显示模式 / 斑马线（M7） ───────────────── */

  /**
   * 给材质挂当前剖切面（内核 `Section.attach`）。
   *
   * 用**逐材质** `clippingPlanes` 而不是 `renderer.clippingPlanes`：视口里还有
   * 工作平面网格、Gumball、剖切面示意等辅助物，它们不该被剖切（否则用户连
   * “切到哪了”都看不见）。新建材质在创建时调用一次，因此新对象自动继承。
   */
  function attachClipping(material) {
    if (material === null || material === undefined) return
    section.attach(material)
  }

  function registerPointMaterial(material) {
    pointMaterialCount += 1
    attachClipping(material)
  }

  function registerLineMaterial(material) {
    lineMaterialCount += 1
    attachClipping(material)
  }

  /**
   * 把当前显示模式施加到某个面材质。
   *
   * 基准值在材质创建时记进 `userData.bioBase`（选中/锁定会改透明度），
   * 回到「着色」时必须还原**创建时**的透明度，而不是一律 1。
   */
  function applyDisplayModeToMaterial(material) {
    const base = material?.userData?.bioBase
    if (base === undefined) return
    if (displayMode === 'wireframe') {
      material.transparent = base.transparent
      material.opacity = base.opacity
      material.depthWrite = base.depthWrite
    } else if (displayMode === 'ghost') {
      material.transparent = true
      material.opacity = Math.min(base.opacity, DISPLAY_GHOST_OPACITY)
      material.depthWrite = false
    } else {
      material.transparent = base.transparent
      material.opacity = base.opacity
      material.depthWrite = base.depthWrite
    }
    applyMeshWireframeState(material)
    material.needsUpdate = true
  }

  /** 登记一个面材质：记基准值、继承显示模式/斑马线/剖切。 */
  function registerFaceMaterial(material) {
    faceMaterials.push(material)
    material.userData.bioBase = {
      opacity: material.opacity,
      transparent: material.transparent === true,
      depthWrite: material.depthWrite !== false,
    }
    applyDisplayModeToMaterial(material)
    if (zebraEnabled) attachZebraShader(material, ZEBRA_STRIPE_FREQUENCY)
    material.userData.bioZebra = zebraEnabled
    attachClipping(material)
  }

  /** 把材质上的斑马线注入按当前开关同步（点/线材质不进入 faceMaterials）。 */
  function applyZebraToFaceMaterials() {
    for (const material of faceMaterials) {
      if (zebraEnabled) attachZebraShader(material, ZEBRA_STRIPE_FREQUENCY)
      else detachZebraShader(material)
      material.userData.bioZebra = zebraEnabled
    }
  }

  /**
   * 应用剖切状态：内核 `Section.apply` 一次完成平面重算、材质挂载、示意面重建。
   *
   * @param {unknown} state `geo-section.js` 的 SectionState；关闭时 `enabled:false`
   */
  function setSection(state) {
    const enabled = state !== null && typeof state === 'object' && state.enabled === true
    // 关闭时也把 origin/normal/offset/flip 传下去：再次打开能接着上次参数。
    section.apply({
      ...(state !== null && typeof state === 'object' ? state : {}),
      enabled,
    })
    view.requestRender?.()
    return sectionInfo()
  }

  /** 剖切状态（验收脚本断言“材质真的挂了裁剪平面”）。 */
  function sectionInfo() {
    return section.info()
  }

  /** 切换显示模式；返回生效的模式。 */
  function setDisplayMode(mode) {
    displayMode = normalizeDisplayMode(mode)
    for (const material of faceMaterials) applyDisplayModeToMaterial(material)
    view.requestRender?.()
    return displayMode
  }

  /** 显示模式状态（验收脚本用；面材质数含锁定/选中变体）。 */
  function displayInfo() {
    return {
      mode: displayMode,
      faceMaterialCount: faceMaterials.length,
      wireframeCount: faceMaterials.filter(
        (material) =>
          material.wireframe === true || material.userData?.bioPolyWireframe === true,
      ).length,
      ghostedCount: faceMaterials.filter(
        (material) => material.transparent === true && material.opacity <= DISPLAY_GHOST_OPACITY,
      ).length,
    }
  }

  /** 开关斑马线：只改面材质的 shader 注入，点/线不计入。 */
  function setZebra(enabled) {
    zebraEnabled = enabled === true
    applyZebraToFaceMaterials()
    view.requestRender?.()
    return zebraEnabled
  }

  /** 斑马线状态（验收脚本断言“只作用于面/曲面/网格”）。 */
  function zebraInfo() {
    return {
      enabled: zebraEnabled,
      frequency: ZEBRA_STRIPE_FREQUENCY,
      faceMaterialCount: faceMaterials.length,
      zebraMaterialCount: faceMaterials.filter(
        (material) => material.userData?.bioZebra === true,
      ).length,
      pointMaterialCount,
      lineMaterialCount,
    }
  }

  function addPoint(definition, selected) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(definition.position, 3))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.point)
    // 锁定点：灰色 + 半透明 + 更小，仍能看出位置，但一眼就知道不可操作。
    const material = pointMaterial(
      locked ? colors.locked : selected ? colors.selected : base,
      locked ? 5 : selected ? 11 : 7,
      locked ? 0.5 : 0.95,
    )
    registerPointMaterial(material)
    const object = new THREE.Points(geometry, material)
    object.renderOrder = 2
    object.userData.geoId = definition.id
    object.userData.geoKind = 'point'
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    registerObject(definition.id, object)
    registerLegacyStyle(definition, [
      {
        material,
        base,
        baseSize: 7,
        selectedSize: 11,
        lockedSize: 5,
        baseOpacity: 0.95,
        selectedOpacity: 0.95,
        lockedOpacity: 0.5,
      },
    ])
    if (definition.locked === true) lockedIds.add(definition.id)
  }

  function addSegments(definition, segments, selected) {
    if (segments.length < 2) return
    const positions = []
    for (let index = 0; index + 1 < segments.length; index += 2) {
      const a = segments[index]
      const b = segments[index + 1]
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.line)
    const material = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.45 : selected ? 1 : 0.9,
    })
    registerLineMaterial(material)
    const object = new THREE.LineSegments(geometry, material)
    object.renderOrder = 1
    object.userData.geoId = definition.id
    object.userData.geoKind = definition.kind
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    registerObject(definition.id, object)
    registerLegacyStyle(definition, [
      {
        material,
        base,
        baseOpacity: 0.9,
        selectedOpacity: 1,
        lockedOpacity: 0.45,
      },
    ])
    if (definition.locked === true) lockedIds.add(definition.id)
  }

  /**
   * 中性 B-Rep 占位（M1-B2）：bbox 12 条边线框 + 不可见拾取盒。
   *
   * 为什么不画三角面：3dm 导入时中性拓扑没有三角化网格（M2 才做），伪造曲面
   * 会误导用户；线框至少给出准确位置/范围，也能选中看属性。拾取盒让用户点
   * bbox 内部也能选中（纯线框只有点到边附近才命中），不参与渲染（colorWrite
   * 关闭、不写深度）。
   */
  function addBrep(definition, selected) {
    const bounds = definition.bounds
    if (
      !bounds ||
      !Array.isArray(bounds.min) ||
      !Array.isArray(bounds.max) ||
      definition.edges === undefined
    ) {
      return
    }
    addSegments(definition, definition.edges, selected)
    const min = bounds.min
    const max = bounds.max
    const size = [
      Math.max(0, max[0] - min[0]),
      Math.max(0, max[1] - min[1]),
      Math.max(0, max[2] - min[2]),
    ]
    // 0 尺寸的退化 bbox（单点/共面）也允许：BoxGeometry 至少给一个可命中体。
    const geometry = new THREE.BoxGeometry(
      Math.max(size[0], 1e-6),
      Math.max(size[1], 1e-6),
      Math.max(size[2], 1e-6),
    )
    const material = new THREE.MeshBasicMaterial({
      color: colors.line,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      side: THREE.DoubleSide,
    })
    const object = new THREE.Mesh(geometry, material)
    object.position.set(
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    )
    object.renderOrder = 0
    object.userData.geoId = definition.id
    object.userData.geoKind = 'brep'
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    registerObject(definition.id, object)
    if (definition.locked === true) lockedIds.add(definition.id)
  }

  /**
   * 新曲线（圆/弧/椭圆/样条）用 `THREE.Line` 画采样折线。
   *
   * 用连续折线而不是 LineSegments：采样点本身就是顺序的，闭合曲线补一条
   * 回边（`closedCurveVertices` 避免圆/椭圆因采样已含重复首点而画出零长段）。
   */
  function addCurve(definition, selected) {
    const vertices = closedCurveVertices(definition.segments, definition.closed)
    if (vertices.length < 2) return null
    const positions = []
    for (const vertex of vertices) positions.push(vertex[0], vertex[1], vertex[2])
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.line)
    const material = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.45 : selected ? 1 : 0.9,
    })
    registerLineMaterial(material)
    const object = new THREE.Line(geometry, material)
    object.renderOrder = 1
    object.userData.geoId = definition.id
    object.userData.geoKind = definition.kind
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    registerObject(definition.id, object)
    registerLegacyStyle(definition, [
      {
        material,
        base,
        baseOpacity: 0.9,
        selectedOpacity: 1,
        lockedOpacity: 0.45,
      },
    ])
    if (definition.locked === true) lockedIds.add(definition.id)
    return { vertexCount: vertices.length, segmentCount: vertices.length - 1 }
  }

  function addSurface(definition, selected) {
    const positions = []
    for (const triangle of definition.triangles) {
      for (const corner of triangle) positions.push(corner[0], corner[1], corner[2])
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.computeVertexNormals()
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.surface)
    const material = new THREE.MeshBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: locked ? 0.22 : selected ? 0.55 : 0.26,
      depthWrite: false,
    })
    registerFaceMaterial(material)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.renderOrder = 0
    mesh.userData.geoId = definition.id
    mesh.userData.geoKind = 'planar-surface'
    track(geometry, material)
    root.add(mesh)
    pickables.push(mesh)
    registerObject(definition.id, mesh)
    if (definition.locked === true) lockedIds.add(definition.id)

    // 边界线帮助用户在深色背景上看出面的范围；不参与拾取。
    const edgePositions = []
    const corners = definition.corners
    for (let index = 0; index < corners.length; index += 1) {
      const a = corners[index]
      const b = corners[(index + 1) % corners.length]
      edgePositions.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
    const edgeGeometry = new THREE.BufferGeometry()
    edgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3))
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.4 : selected ? 0.95 : 0.55,
    })
    registerLineMaterial(edgeMaterial)
    const outline = new THREE.LineSegments(edgeGeometry, edgeMaterial)
    outline.renderOrder = 1
    track(edgeGeometry, edgeMaterial)
    root.add(outline)
    registerObject(definition.id, outline)
    registerLegacyStyle(definition, [
      {
        material,
        base,
        baseOpacity: 0.26,
        selectedOpacity: 0.55,
        lockedOpacity: 0.22,
      },
      {
        material: edgeMaterial,
        base,
        baseOpacity: 0.55,
        selectedOpacity: 0.95,
        lockedOpacity: 0.4,
      },
    ])
  }

  /**
   * 三角网格（P176/M5b）：几何直接来自文档（base64 已在 `geo-model` 解码），
   * 不经过内核，所以和点/线/面同一次 rebuild 画出来。
   *
   * 用 `MeshStandardMaterial`（视口本来就有环境光 + 两盏方向光）：实体网格要有
   * 明暗才读得出形体；`DoubleSide` 让导入网格即使法向朝内也看得见。锁定层仍
   * 绘制、置灰降透明，并进入 `lockedIds`（点得中但不参与选择）。
   */
  function addMesh(definition, selected) {
    const positions = definition.positions
    const indices = definition.indices
    if (!positions || positions.length < 9 || !indices || indices.length === 0) return
    const polyInfo =
      definition.block !== true ? polyTopologyFromMesh(definition, positions, indices) : null
    const polyData = polyInfo?.polyData ?? null
    const expandedRender =
      polyInfo !== null && polyInfo.poly.cornerNormals instanceof Float32Array
        ? expandPolyRenderBuffers(positions, indices, polyInfo.poly, polyInfo.polyData)
        : null
    const geometry = new THREE.BufferGeometry()
    if (expandedRender !== null) {
      geometry.setAttribute('position', new THREE.BufferAttribute(expandedRender.positions, 3))
      geometry.setAttribute('normal', new THREE.BufferAttribute(expandedRender.normals, 3))
      geometry.setIndex(new THREE.BufferAttribute(expandedRender.indices, 1))
    } else {
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      // 先 setIndex 再算法向：`computeVertexNormals` 在**非索引**几何上会把连续
      // 顶点当成三角形，8 顶点的立方体只算对前 6 个（P253 法向覆盖层发现的历史
      // 顺序问题）。文档网格本来共享顶点，索引化后再算才是面积加权顶点法向。
      geometry.setIndex(new THREE.BufferAttribute(indices, 1))
      if (
        definition.normals &&
        definition.normals.length === positions.length
      ) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(definition.normals, 3))
      } else {
        geometry.computeVertexNormals()
      }
    }
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.surface)
    const material = new THREE.MeshStandardMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.05,
      transparent: locked,
      opacity: locked ? 0.4 : 1,
      depthWrite: locked !== true,
    })
    material.userData.bioIsMesh = true
    material.userData.bioHasPolyEdges = polyData !== null
    registerFaceMaterial(material)
    // M5/P253：网格面材质单独登记——法向/背面/线框/平滑开关只刷新它们，
    // 不碰点/线/曲面材质（与全局显示模式/斑马线的边界一致）。
    meshMaterials.push(material)
    applyMeshDisplayOptionsToMaterial(material)
    const object = new THREE.Mesh(geometry, material)
    object.renderOrder = 0
    object.userData.geoId = definition.id
    // 块内的网格图元仍归属整个实例：子对象模式不能把它当成可编辑网格。
    object.userData.geoKind =
      definition.block === true ? 'block-instance' : definition.kind === 'brep' ? 'brep' : 'mesh'
    // 子对象拾取/高亮要按索引取顶点、按去重边取中点：保存解码后的数组、拓扑与多边形面映射。
    if (definition.block !== true) {
      const normals =
        definition.normals !== undefined &&
        definition.normals !== null &&
        definition.normals.length === positions.length
          ? definition.normals
          : geometry.attributes?.normal?.array
      cacheMeshGeometry(definition.id, positions, indices, normals, definition)
    }
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    registerObject(definition.id, object)
    const legacyTargets = [
      {
        material,
        base,
        baseOpacity: 1,
        selectedOpacity: 1,
        lockedOpacity: 0.4,
      },
    ]
    // ADR-0069 M1：四边/N-gon 多边形网格绘制无内部对角线的多边形轮廓线。
    if (polyData !== null) {
      const edgePositions = polyEdgePositionsArray(positions, polyData.polyEdges)
      if (edgePositions.length > 0) {
        const edgeGeometry = new THREE.BufferGeometry()
        edgeGeometry.setAttribute('position', new THREE.BufferAttribute(edgePositions, 3))
        const edgeMaterial = new THREE.LineBasicMaterial({
          color: locked ? colors.locked : selected ? colors.selected : base,
          transparent: true,
          opacity: locked ? 0.4 : selected ? 0.95 : 0.65,
        })
        registerLineMaterial(edgeMaterial)
        const outline = new THREE.LineSegments(edgeGeometry, edgeMaterial)
        outline.renderOrder = 1
        outline.userData.geoId = definition.id
        outline.userData.bioPolyOutline = true
        track(edgeGeometry, edgeMaterial)
        root.add(outline)
        registerObject(definition.id, outline)
        legacyTargets.push({
          material: edgeMaterial,
          base,
          baseOpacity: 0.65,
          selectedOpacity: 0.95,
          lockedOpacity: 0.4,
        })
      }
    }
    registerLegacyStyle(definition, legacyTargets)
    if (locked) lockedIds.add(definition.id)
  }

  /**
   * 逐面颜色 → 按颜色分组的三角形序号（P261）。同色面共用一个顶点色组；
   * 区间缺失（P259 旧对象）或颜色非法的面跳过，保持对象色。
   */
  function polyFaceColorGroups(faces) {
    if (!Array.isArray(faces)) return []
    const groups = new Map()
    for (const face of faces) {
      if (!isRecord(face)) continue
      const color =
        typeof face.color === 'string' && /^#[0-9a-f]{6}$/i.test(face.color)
          ? face.color
          : null
      if (color === null) continue
      const start = face.triangleStart
      const end = face.triangleEnd
      if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) continue
      const key = color.toLowerCase()
      let group = groups.get(key)
      if (group === undefined) {
        group = { color, triangles: [] }
        groups.set(key, group)
      }
      for (let triangle = start; triangle < end; triangle += 1) {
        group.triangles.push(triangle)
      }
    }
    return [...groups.values()]
  }

  /**
   * 一张 B-Rep 面的高亮几何（P261）：半透明三角形 + **只属于这张面**的边界。
   *
   * 边界从该面三角形的边出现次数算（只被 1 个三角形使用 = 面边界），这样
   * 高亮不会把面内部的三角剖分线也画成轮廓。区间缺失/越界返回 null。
   */
  function polyFaceHighlightGeometry(poly, faceIndex) {
    const face = Array.isArray(poly?.faces) ? poly.faces[faceIndex] : undefined
    const start = face?.triangleStart
    const end = face?.triangleEnd
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
      return null
    }
    const positions = []
    const edgeMap = new Map()
    const pointOf = (vertex) => {
      const base = vertex * 3
      if (base + 2 >= poly.positions.length) return null
      return [poly.positions[base], poly.positions[base + 1], poly.positions[base + 2]]
    }
    for (let triangle = start; triangle < end; triangle += 1) {
      const base = triangle * 3
      if (base + 2 >= poly.indices.length) return null
      const corners = [
        poly.indices[base],
        poly.indices[base + 1],
        poly.indices[base + 2],
      ]
      for (const vertex of corners) {
        const point = pointOf(vertex)
        if (point === null) return null
        positions.push(...point)
      }
      for (let offset = 0; offset < 3; offset += 1) {
        const a = corners[offset]
        const b = corners[(offset + 1) % 3]
        if (!Number.isInteger(a) || !Number.isInteger(b)) continue
        const low = Math.min(a, b)
        const high = Math.max(a, b)
        const key = `${low}:${high}`
        const existing = edgeMap.get(key)
        if (existing === undefined) {
          const pa = pointOf(low)
          const pb = pointOf(high)
          if (pa === null || pb === null) continue
          edgeMap.set(key, { count: 1, pa, pb })
        } else {
          existing.count += 1
        }
      }
    }
    const boundary = []
    for (const edge of edgeMap.values()) {
      if (edge.count !== 1) continue
      boundary.push(...edge.pa, ...edge.pb)
    }
    return { positions, boundary }
  }

  /**
   * 多重曲面逐面颜色 → 逐顶点色数组（P261/P4）。
   *
   * 三角形序号在 `definition.faces[].triangleStart/triangleEnd` 区间内、颜色
   * 合法时才覆盖；区间缺失（旧对象）保持对象色。返回 null 表示没有逐面颜色。
   * 逐对象路径与合批路径共用这一份计算，保证两条渲染路径的顶点色一致。
   */
  function polySurfaceVertexColorArray(definition, positions, indices, base) {
    if (!isRecord(definition) || definition.kind !== 'polysurface') return null
    if (!positions || !indices) return null
    const groups = polyFaceColorGroups(definition.faces)
    if (groups.length === 0) return null
    const baseColor = new THREE.Color(base)
    const colorsArray = new Float32Array(positions.length)
    for (let index = 0; index < colorsArray.length; index += 3) {
      colorsArray[index] = baseColor.r
      colorsArray[index + 1] = baseColor.g
      colorsArray[index + 2] = baseColor.b
    }
    for (const group of groups) {
      const color = new THREE.Color(group.color)
      for (const triangle of group.triangles) {
        const start = triangle * 3
        for (let offset = 0; offset < 3; offset += 1) {
          const vertex = indices[start + offset]
          if (!Number.isInteger(vertex) || vertex < 0) continue
          const base3 = vertex * 3
          if (base3 + 2 >= colorsArray.length) continue
          colorsArray[base3] = color.r
          colorsArray[base3 + 1] = color.g
          colorsArray[base3 + 2] = color.b
        }
      }
    }
    return colorsArray
  }

  /**
   * 生成曲面的内核网格：`positions/normals/indices` 直接进 BufferGeometry，
   * `edges` 单独画一条 LineSegments（可选边界线，不参与拾取）。
   *
   * 用 MeshBasicMaterial 而不是 Standard：覆盖层没有自己的灯光，
   * 依赖场景灯光会让曲面在切换视图时变黑；半透明 + token 色已经够读。
   */
  function addSurfaceMesh(definition, mesh, selected) {
    if (mesh === null || typeof mesh !== 'object') return
    // 曲面网格来自内核/文档解码，可能是 Float32Array/Uint32Array；不能用
    // `Array.isArray` 判（P259 的多重曲面就是 TypedArray，判错会整片不画）。
    const isArrayLike = (value) =>
      Array.isArray(value) || (value !== null && typeof value === 'object' && ArrayBuffer.isView(value))
    if (!isArrayLike(mesh.positions) || !isArrayLike(mesh.indices)) return
    if (mesh.indices.length === 0) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3))
    if (isArrayLike(mesh.normals) && mesh.normals.length === mesh.positions.length) {
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3))
    } else {
      geometry.computeVertexNormals()
    }
    // three r187 的 `BufferAttribute` 只接受 TypedArray：HTTP/文档解出来的普通
    // 数组会让整次 rebuild 抛错（P289 实测：一张生成曲面入库后所有曲线消失）。
    // 会话层已归一化成 TypedArray，这里再兜一次，避免别处直接喂普通数组。
    const indexValues = ArrayBuffer.isView(mesh.indices)
      ? mesh.indices
      : Uint32Array.from(mesh.indices)
    geometry.setIndex(new THREE.BufferAttribute(indexValues, 1))
    const locked = definition.locked === true
    const base = colorFromDefinition(definition, colors.surface)
    /**
     * 逐面颜色（P261）：多重曲面的显示网格按面展开顶点（不同面不共享顶点），
     * 所以一张面一个颜色的最省实现是顶点色——一次 draw call，不需要按颜色拆
     * 多份几何。选中/锁定态仍用整体选中色/锁定色：高亮优先于逐面样式。
     *
     * P4：顶点色数组抽成 `polySurfaceVertexColorArray`，合批条目与逐对象
     * 路径共用同一份计算，`sceneDigest` 才能对两条路径逐字段对比。
     */
    const faceColors =
      definition.kind === 'polysurface' && !locked && !selected
        ? polySurfaceVertexColorArray(definition, mesh.positions, mesh.indices, base)
        : null
    if (faceColors !== null) {
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(faceColors, 3))
    }
    const material = new THREE.MeshBasicMaterial({
      color:
        faceColors !== null
          ? 0xffffff
          : locked
            ? colors.locked
            : selected
              ? colors.selected
              : base,
      ...(faceColors !== null ? { vertexColors: true } : {}),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: locked ? 0.22 : selected ? 0.55 : 0.3,
      depthWrite: false,
    })
    registerFaceMaterial(material)
    const object = new THREE.Mesh(geometry, material)
    object.renderOrder = 0
    object.userData.geoId = definition.id
    object.userData.geoKind = definition.kind
    track(geometry, material)
    root.add(object)
    pickables.push(object)
    registerObject(definition.id, object)
    if (definition.locked === true) lockedIds.add(definition.id)

    // P261：面/边子对象拾取与高亮需要逐面三角形区间、面颜色和 B-Rep 边折线；
    // 与网格记录分开存（面号是文档拓扑，不是网格顶点/边）。
    if (definition.kind === 'polysurface') {
      polySurfaceGeometryById.set(definition.id, {
        positions: mesh.positions,
        indices: mesh.indices,
        normals: Array.isArray(mesh.normals) ? mesh.normals : null,
        faces: Array.isArray(definition.faces) ? definition.faces : [],
        edges: Array.isArray(mesh.edges) ? mesh.edges : [],
        faceCount: Number.isInteger(definition.faceCount) ? definition.faceCount : 0,
        rangesMapped: definition.faceRangesMapped === true,
      })
    }

    // 边界线：内核 tessellate 给的 B-Rep 边（扁平坐标），帮助在半透明面上
    // 读出曲面范围；不着色、不参与拾取。
    const edgePositions = []
    if (Array.isArray(mesh.edges)) {
      for (const edge of mesh.edges) {
        if (!Array.isArray(edge?.points)) continue
        for (let index = 0; index + 2 < edge.points.length; index += 3) {
          edgePositions.push(edge.points[index], edge.points[index + 1], edge.points[index + 2])
        }
      }
    }
    if (edgePositions.length < 6) return
    const edgeGeometry = new THREE.BufferGeometry()
    edgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3))
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: locked ? colors.locked : selected ? colors.selected : base,
      transparent: true,
      opacity: locked ? 0.4 : selected ? 0.95 : 0.55,
    })
    registerLineMaterial(edgeMaterial)
    const outline = new THREE.LineSegments(edgeGeometry, edgeMaterial)
    outline.renderOrder = 1
    track(edgeGeometry, edgeMaterial)
    root.add(outline)
    registerObject(definition.id, outline)
    registerLegacyStyle(definition, [
      {
        material,
        base,
        baseOpacity: 0.3,
        selectedOpacity: 0.55,
        lockedOpacity: 0.22,
      },
      {
        material: edgeMaterial,
        base,
        baseOpacity: 0.55,
        selectedOpacity: 0.95,
        lockedOpacity: 0.4,
      },
    ])
    // 逐面顶点色的对象不能只改材质色：选中时基线的做法是丢掉顶点色重画。
    // 快路径遇到它时回退整层重建（这类对象通常只有个位数）。
    if (faceColors !== null) vertexColorIds.add(definition.id)
  }

  /**
   * 块实例的一个展开图元 → 覆盖层对象。
   *
   * 所有图元都注册在**实例 id** 上：点选/框选/高亮只认整块，内部局部对象
   * 没有独立 id，也就没有“直接编辑内部”的入口。图元的 `kind` 保留原类型，
   * 以便拾取优先级与射线阈值（点/线/面/网格）按真实几何工作。
   */
  function addBlockPrimitive(block, primitive, selected) {
    const base = {
      id: block.id,
      kind: primitive.kind,
      locked: block.locked === true,
      ...(block.color === undefined ? {} : { color: block.color }),
    }
    if (primitive.kind === 'point') {
      addPoint({ ...base, position: primitive.position }, selected)
      return
    }
    if (primitive.kind === 'mesh') {
      addMesh(
        {
          ...base,
          block: true,
          positions: primitive.positions,
          indices: primitive.indices,
          vertexCount: primitive.vertexCount,
          triangleCount: primitive.triangleCount,
        },
        selected,
      )
      return
    }
    if (primitive.kind === 'planar-surface') {
      addSurface(
        { ...base, corners: primitive.corners, triangles: primitive.triangles, area: primitive.area },
        selected,
      )
      return
    }
    if (primitive.kind === 'block-instance') return
    if (primitive.segments !== undefined && primitive.kind !== 'point') {
      if (primitive.label !== undefined) {
        // 块内注释：线段 + 标签都画；标签用屏幕像素字高，不随块缩放失真。
        addAnnotation(
          { ...base, segments: primitive.segments, label: primitive.label, name: block.name },
          selected,
        )
        return
      }
      addCurve(
        {
          ...base,
          segments: primitive.segments,
          closed: primitive.closed === true,
          length: primitive.length,
        },
        selected,
      )
    }
  }

  /** 块实例图元按“面/网格先画、线/点/注释后画”的顺序进覆盖层。 */
  function renderBlocks(blocks, isSelected) {
    for (const block of blocks) {
      if (!block.visible) continue
      blockRenderInfo.count += 1
      blockRenderInfo.ids.push(block.id)
      if (Array.isArray(block.warnings)) blockRenderInfo.warnings.push(...block.warnings)
      const ordered = [
        ...block.primitives.filter(
          (primitive) => primitive.kind === 'mesh' || primitive.kind === 'planar-surface',
        ),
        ...block.primitives.filter(
          (primitive) => primitive.kind !== 'mesh' && primitive.kind !== 'planar-surface',
        ),
      ]
      for (const primitive of ordered) {
        addBlockPrimitive(block, primitive, isSelected(block))
        blockRenderInfo.primitives += 1
      }
    }
  }

  /** 从快照归一化选择：`selectedIds` 是事实来源，旧快照只有 `selectedId`。 */
  function normalizeSelection(snapshot) {
    return Array.isArray(snapshot?.selectedIds)
      ? snapshot.selectedIds.filter((id) => typeof id === 'string')
      : typeof snapshot?.selectedId === 'string'
        ? [snapshot.selectedId]
        : []
  }

  /** 需要合批的可见曲线条数（线/多段线/采样曲线；块图元不算）。 */
  function countBatchableCurves(data) {
    let count = 0
    for (const line of data.lines) if (line.visible) count += 1
    for (const polyline of data.polylines) if (polyline.visible) count += 1
    for (const curve of data.curves) {
      if (!SAMPLED_CURVE_KINDS.includes(curve.kind)) continue
      if (curve.visible) count += 1
    }
    return count
  }

  /**
   * 大文档的合批计划（P295）：把可见曲线/点转成"每段 2 顶点"的扁平数组，
   * 同时算出几何指纹、曲线/多段线渲染摘要。
   *
   * 计划本身不创建 three 对象；指纹与上一次相同（文档只改了颜色/锁定/图层名
   * 等非几何字段）时，直接复用上次的分块几何，只重刷颜色。
   */
  function buildBatchPlan(data, isSelected, batchCurves, batchPoints) {
    const segmentEntries = []
    const pointEntries = []
    const curveInfo = { count: 0, ids: [], kinds: [] }
    const polylineInfo = { count: 0, entries: [] }
    const annotationSegments = []
    if (batchCurves) {
      for (const line of data.lines) {
        if (!line.visible) continue
        const vertices = line.vertices
        if (!Array.isArray(vertices) || vertices.length < 2) continue
        pushSegmentEntry(segmentEntries, line, vertices, false, isSelected(line), () => flattenSegmentPairs(vertices))
      }
      for (const polyline of data.polylines) {
        if (!polyline.visible) continue
        // 多段线顶点是连续的；合批后仍然按"每段 2 顶点"展开，拾取 index>>1
        // 才能一一反查（见 geo-curve-batch.js 的布局说明）。
        const vertices = closedCurveVertices(polyline.vertices, polyline.closed)
        if (vertices.length < 2) continue
        pushSegmentEntry(
          segmentEntries,
          polyline,
          polyline.vertices,
          polyline.closed === true,
          isSelected(polyline),
          () => flattenSegments(vertices),
        )
        polylineInfo.count += 1
        polylineInfo.entries.push({
          id: polyline.id,
          vertexCount: vertices.length,
          segmentCount: vertices.length - 1,
        })
      }
      for (const curve of data.curves) {
        if (!SAMPLED_CURVE_KINDS.includes(curve.kind)) continue
        if (!curve.visible) continue
        const vertices = closedCurveVertices(curve.segments, curve.closed)
        if (vertices.length >= 2) {
          pushSegmentEntry(
            segmentEntries,
            curve,
            curve.segments,
            curve.closed === true,
            isSelected(curve),
            () => flattenSegments(vertices),
          )
        }
        // 摘要口径与旧实现一致：即使采样不足 2 点（不画）也算进 curveInfo。
        curveInfo.count += 1
        curveInfo.ids.push(curve.id)
        curveInfo.kinds.push(curve.kind)
      }
      // 注释引线也进合批（标签文字仍是逐 Sprite：一张文字一张纹理），
      // 避免大文档里"每条注释一个 LineSegments"。
      for (const annotation of data.annotations) {
        if (!annotation.visible) continue
        if (!Array.isArray(annotation.segments) || annotation.segments.length === 0) continue
        pushSegmentEntry(
          segmentEntries,
          annotation,
          annotation.segments,
          false,
          isSelected(annotation),
          () => flattenSegmentPairs(annotation.segments),
        )
        annotationSegments.push({
          id: annotation.id,
          kind: annotation.kind,
          count: annotation.segments.length,
        })
      }
    }
    if (batchPoints) {
      for (const point of data.points) {
        if (!point.visible) continue
        pointEntries.push(pushPointEntry(point, point.position, isSelected(point)))
      }
    }
    // P2：把本计划作为“当前合批条目”的真相（增量更新按 id 改这三个结构）。
    planSegmentEntries = segmentEntries
    planPointEntries = pointEntries
    planSegmentIndexById = new Map()
    for (let index = 0; index < segmentEntries.length; index += 1) {
      planSegmentIndexById.set(segmentEntries[index].id, index)
    }
    planPointIndexById = new Map()
    for (let index = 0; index < pointEntries.length; index += 1) {
      planPointIndexById.set(pointEntries[index].id, index)
    }
    // 清理已删除对象的复用缓存，避免跨文档累积。
    const segmentIds = new Set(segmentEntries.map((entry) => entry.id))
    const pointIds = new Set(pointEntries.map((entry) => entry.id))
    for (const id of [...batchEntryMemo.segments.keys()]) {
      if (!segmentIds.has(id)) batchEntryMemo.segments.delete(id)
    }
    for (const id of [...batchEntryMemo.points.keys()]) {
      if (!pointIds.has(id)) batchEntryMemo.points.delete(id)
    }
    return {
      segmentEntries,
      pointEntries,
      curveInfo,
      polylineInfo,
      annotationSegments,
      curveCount: segmentEntries.length,
      pointCount: pointEntries.length,
      // 指纹按**每条目缓存指纹**组合（P2）：全量重建时未改对象的采样数组引用
      // 不变，条目连同 geometryHash 一起复用，不再重扫 7 万顶点。
      hash: combinePlanHash(segmentEntries, pointEntries),
    }
  }

  /**
   * P2：取/建一条曲线的合批条目。
   *
   * `source` 是采样顶点数组（`curveSampleCache` 命中时跨重建复用同一引用），
   * `closed` 参与闭合语义；两者都没变时直接复用 `flat/center/geometryHash`，
   * 只刷新样式/选中字段。全量重建因此也只对**真正变了**的曲线重算扁平数组。
   */
  function pushSegmentEntry(entries, item, source, closed, selected, flatFactory) {
    const cached = batchEntryMemo.segments.get(item.id)
    let entry
    if (cached !== undefined && cached.source === source && cached.closed === closed) {
      entry = cached.entry
      entry.kind = item.kind
      entry.locked = item.locked === true
      entry.selected = selected === true
      entry.base = colorFromDefinition(item, colors.line)
    } else {
      const flat = flatFactory()
      if (flat === undefined || flat === null || flat.length === 0) return undefined
      entry = {
        id: item.id,
        kind: item.kind,
        locked: item.locked === true,
        selected: selected === true,
        base: colorFromDefinition(item, colors.line),
        flat,
        center: centerOfFlat(flat),
        geometryHash: 0,
      }
      entry.geometryHash = segmentEntryGeometryHash(entry)
      batchEntryMemo.segments.set(item.id, { source, closed, entry })
    }
    entries.push(entry)
    return entry
  }

  /** P2：取/建一个点的合批条目（位置数组来自 buildDrawData，引用稳定）。 */
  function pushPointEntry(item, position, selected) {
    const cached = batchEntryMemo.points.get(item.id)
    // buildDrawData 每次都给点新建坐标数组；按数值比较，避免无意义的条目重建。
    if (
      cached !== undefined &&
      cached.position !== undefined &&
      cached.position[0] === position[0] &&
      cached.position[1] === position[1] &&
      cached.position[2] === position[2]
    ) {
      const entry = cached.entry
      entry.kind = 'point'
      entry.locked = item.locked === true
      entry.selected = selected === true
      entry.base = colorFromDefinition(item, colors.point)
      return entry
    }
    const entry = {
      id: item.id,
      kind: 'point',
      locked: item.locked === true,
      selected: selected === true,
      base: colorFromDefinition(item, colors.point),
      position,
      center: position,
      geometryHash: 0,
    }
    entry.geometryHash = pointEntryGeometryHash(entry)
    batchEntryMemo.points.set(item.id, { position, entry })
    return entry
  }

  /**
   * 建批量框选索引（P301）。
   *
   * 按**文档顺序**遍历，命中合批计划里已有扁平坐标的对象直接复用（无采样、
   * 无复制），其余（网格/曲面/块/注释/被 LOD 剔除的曲线）用 `objectOutline`
   * 生成一次轮廓。隐藏对象不进索引；锁定对象进索引但框选时跳过，保证能像
   * 以前一样提示“命中但被锁定”的数量口径——锁定对象在 `selectInRect` 里也
   * 是直接被跳过，不会出现在 ids 里。
   */
  function buildBoxIndex(document, plan) {
    if (!isArchDocument(document)) return null
    const flatById = new Map()
    if (plan !== null && plan !== undefined) {
      for (const entry of plan.segmentEntries) flatById.set(entry.id, entry.flat)
      for (const entry of plan.pointEntries) flatById.set(entry.id, entry.position)
    }
    const entries = []
    for (const object of document.objects) {
      if (object === null || object === undefined || typeof object.id !== 'string') continue
      if (object.kind === 'block-definition') continue
      const style = effectiveGeoStyle(document, object)
      if (!style.visible) continue
      const flat = flatById.get(object.id)
      if (flat !== undefined) {
        entries.push({ id: object.id, locked: style.locked === true, flat })
        continue
      }
      const outline = objectOutline(document, object)
      if (outline === null || outline.points.length === 0) continue
      entries.push({
        id: object.id,
        locked: style.locked === true,
        points: outline.points,
        closed: outline.closed === true,
      })
    }
    return entries.length > 0 ? entries : null
  }

  /** 建立/复用合批；`force` 为 true 时不看指纹，直接重建。 */
  function syncBatches(plan, selectedSet, force) {
    const reuse =
      force !== true &&
      curveBatch !== null &&
      plan.hash === lastCurvePlanHash &&
      lastPointPlanHash !== null
    if (reuse) {
      curveBatch.syncStyles(plan.segmentEntries, plan.pointEntries, selectedSet)
      attachBatchObjects()
      return { reused: true }
    }
    disposeBatches()
    const builder = new CurveBatchBuilder({
      background: scene.background?.getHex?.() ?? 0x0b1015,
      selected: colors.selected,
      locked: colors.locked,
      ...(Number.isInteger(options.pickBlockSegments)
        ? { pickBlockSegments: options.pickBlockSegments }
        : {}),
    })
    for (const entry of plan.segmentEntries) builder.addSegments(entry)
    for (const entry of plan.pointEntries) builder.addPoint(entry)
    builder.build()
    curveBatch = builder
    attachBatchObjects()
    lastCurvePlanHash = plan.hash
    lastPointPlanHash = 0
    return { reused: false }
  }

  /**
   * 文档引用没变时的快路径（P295）：只有选择/控制点/标注状态变化。
   *
   * 合批文档只重写变化对象的顶点色（不重建几何）；逐对象路径就地改材质
   * 颜色/透明度/点尺寸（多边形逐面顶点色对象回退整层重建）。
   */
  function refreshSnapshotState(snapshot) {
    const document = snapshot?.document ?? null
    const nextSelected = normalizeSelection(snapshot)
    const previousSet = new Set(selectedIdList)
    const nextSet = new Set(nextSelected)
    const changedIds = []
    for (const id of previousSet) if (!nextSet.has(id)) changedIds.push(id)
    for (const id of nextSet) if (!previousSet.has(id)) changedIds.push(id)
    selectedIdList = nextSelected
    selectionRefreshCount += 1
    if (changedIds.length > 0) {
      if (changedIds.some((id) => vertexColorIds.has(id))) {
        rebuild(snapshot, { force: true })
        return
      }
      lastSelectionUpdates = curveBatch?.updateSelection(nextSet, changedIds) ?? 0
      // M3：bbox 合批占位的选中只改该记录 8 个顶点色。
      const brepBatchUpdates = updateBrepBatchSelection(nextSet, changedIds)
      if (brepBatchUpdates > 0) brepBatchSelectionUpdates += brepBatchUpdates
      // P4：合批曲面/网格的选中只改顶点色/边色，不重建几何。
      const surfaceUpdates = surfaceBatch?.updateSelection(nextSet, changedIds) ?? 0
      if (surfaceUpdates > 0) {
        for (const id of changedIds) {
          const record = surfaceBatch?.recordOf?.(id)
          if (record === null || record === undefined) continue
          const entry = surfaceEntryById.get(id)
          if (entry !== undefined) entry.selected = record.selected
        }
        surfaceSelectionUpdates += surfaceUpdates
      }
      for (const candidate of lastSurfaceCandidates) {
        if (candidate.entry === null) continue
        candidate.entry.selected =
          nextSet.has(candidate.entry.id) && candidate.entry.locked !== true
      }
      for (const id of changedIds) {
        const record = legacyStyleById.get(id)
        if (record === undefined) continue
        applyLegacyStyle(record, nextSet.has(id) && record.locked !== true)
      }
      // 注释标签的 `selected` 是渲染摘要的一部分（P217 验收直接读它），
      // 快路径不重建 Sprites，但摘要要跟选择一起更新。
      for (const label of annotationRenderInfo.labels) {
        label.selected = nextSet.has(label.id) && label.locked !== true
      }
    }
    // 控制点/子对象/边高亮/手柄都在选择态里，文档没变也要按新状态重画；
    // 它们都是个位数对象，重画代价与选择变化无关。
    renderControlPoints(document, selectedIdList)
    renderSubSelection()
    renderMeshEdgeHighlight()
    rebuildGumball(snapshot)
    sizeAnnotationLabels()
    view.requestRender?.()
  }

  /**
   * P301：删除是否能走增量路径。
   *
   * 只有“被删对象全在合批几何里、且类型是点/曲线”时才成立。返回 false 让
   * `rebuild` 走原有整层重建——宁可慢一次，也不能为了快少删/多画：
   *  - 注释有独立 Sprite 标签，只删线段会留下文字；
   *  - 网格/曲面/块有独立 three 对象与材质；
   *  - 隐藏/锁定的对象不在合批计划里，删了也没东西可脏更新。
   */
  function canIncrementalDelete(snapshot, ids) {
    if (curveBatch === null || curveBatch.built === null) return false
    if (lastDocument === null || !isArchDocument(snapshot?.document)) return false
    if (!Array.isArray(ids) || ids.length === 0) return false
    const annotationIds = new Set(annotationRenderInfo.ids)
    for (const id of ids) {
      if (typeof id !== 'string' || id === '') return false
      const object = findObject(lastDocument, id)
      if (object === undefined) return false
      if (!BATCHABLE_DELETE_KINDS.has(object.kind)) return false
      if (annotationIds.has(id)) return false
      if (!curveBatch.hasRange(id) && curveBatch.built.pointRanges?.has?.(id) !== true) {
        return false
      }
    }
    return true
  }

  /**
   * P301：删除的脏更新。
   *
   * 服务端删除后文档引用整体变化；通用路径会重建全部合批几何（10 万曲线
   * ≈ 1 s）。这里只把被删记录置 removed、把段压成零长度并涂背景色，上传
   * 受影响分块的 position/color；其它对象、采样缓存、拾取代理都不动。
   *
   * 返回 true = 已处理完；false = 状态不满足，调用方回退整层重建。
   */
  function applyIncrementalDelete(snapshot, ids) {
    if (!canIncrementalDelete(snapshot, ids)) return false
    const removed = curveBatch.removeEntries(ids)
    if (removed.records === 0) return false
    for (const id of ids) lockedIds.delete(id)
    // P2：计划条目/摘要缓存与全量重建同一口径地同步删除（不能只减计数：
    // 下一次增量更新还要按 id 找条目，旧的已删条目会污染指纹与摘要）。
    prunePlanEntriesForRemoved(ids)
    refreshCurveRenderInfo(snapshot.document)
    refreshBatchCounts()
    refreshBoxIndexForIds(snapshot.document, [], ids)
    lastAppliedDeltaRevision = snapshot.revision ?? lastAppliedDeltaRevision
    lastDocument = snapshot.document
    snapDocument = isArchDocument(snapshot.document) ? snapshot.document : null
    snapCandidateList = []
    hideSnap()
    selectedIdList = normalizeSelection(snapshot)
    renderControlPoints(snapshot.document, selectedIdList)
    renderSubSelection()
    renderMeshEdgeHighlight()
    rebuildGumball(snapshot)
    sizeAnnotationLabels()
    dirtyUpdateCount += 1
    view.requestRender?.()
    return true
  }

  /* ── P2 场景增量 ─────────────────────────────────────────── */

  /** 只取变化对象的绘制数据；文档上下文仍是整份，结果与全量重建逐字段一致。 */
  function buildOnlyDrawData(document, ids) {
    const useCurveLod =
      Array.isArray(document.objects) && document.objects.length >= CURVE_BATCH_THRESHOLD
    return buildDrawData(document, {
      onlyIds: ids,
      curveCache: curveSampleCache,
      curveMaxSegments: useCurveLod
        ? (object) => curveDisplaySegments(document, object)
        : undefined,
      curveCull: useCurveLod ? (object) => curveIsSubPixel(document, object) : undefined,
      // M2-B：三角化网格是显示缓存；单对象增量重建与全量重建同一口径。
      brepMesh: brepMeshFor,
    })
  }

  /**
   * 释放某个对象 id 的逐对象 three 资源（曲面/网格/点/注释标签）。
   *
   * 合批曲线/点没有 `objectsById` 条目，删除/更新由 `CurveBatchBuilder` 的
   * 记录操作负责；这里只处理真正挂在场景里的对象。材质/几何从 `owned` 里
   * 摘掉并 dispose，面/点/线材质计数同步扣减（斑马线/显示模式的验收口径）。
   */
  function disposeObjectVisuals(id) {
    const disposedMaterials = new Set()
    const disposedGeometries = new Set()
    const objects = objectsById.get(id)
    if (objects !== undefined) {
      const removed = new Set(objects)
      for (const object of objects) {
        root.remove(object)
        const geometry = object.geometry
        if (geometry !== undefined) {
          disposedGeometries.add(geometry)
          geometry.dispose?.()
        }
        const material = object.material
        const list = Array.isArray(material) ? material : material === undefined ? [] : [material]
        for (const entry of list) {
          if (entry === null || entry === undefined) continue
          disposedMaterials.add(entry)
          entry.dispose?.()
        }
      }
      pickables = pickables.filter((object) => !removed.has(object))
      objectsById.delete(id)
    }
    // 注释标签（Sprite 不进 objectsById 的样式表但会在 labels 清单里）。
    autoLabels = autoLabels.filter((item) => item.sprite?.userData?.geoId !== id)
    worldLabels = worldLabels.filter((item) => item.sprite?.userData?.geoId !== id)
    if (disposedMaterials.size > 0) {
      for (const material of disposedMaterials) {
        if (material.isPointsMaterial === true) {
          pointMaterialCount = Math.max(0, pointMaterialCount - 1)
        } else if (material.isLineBasicMaterial === true) {
          lineMaterialCount = Math.max(0, lineMaterialCount - 1)
        }
      }
      faceMaterials = faceMaterials.filter((material) => !disposedMaterials.has(material))
    }
    if (disposedGeometries.size > 0 || disposedMaterials.size > 0) {
      owned = owned.filter(
        (resource) =>
          resource !== null &&
          resource !== undefined &&
          !disposedGeometries.has(resource) &&
          !disposedMaterials.has(resource),
      )
    }
    legacyStyleById.delete(id)
    vertexColorIds.delete(id)
    lockedIds.delete(id)
    // 子对象拾取/高亮缓存也是按 id 建的；对象换掉/删掉后必须失效，
    // 否则“点已删除的网格”还会命中旧几何。
    meshGeometryById.delete(id)
    polySurfaceGeometryById.delete(id)
  }

  /** 把单个变化对象按全量重建的同一套 add* 路径补回场景。 */
  function addVisualFromData(data, id, isSelected) {
    for (const point of data.points) {
      if (point.id !== id) continue
      if (point.visible) addPoint(point, isSelected(point))
      return 1
    }
    for (const mesh of data.meshes) {
      if (mesh.id !== id) continue
      if (mesh.visible) addMesh(mesh, isSelected(mesh))
      return 1
    }
    for (const brep of data.breps ?? []) {
      if (brep.id !== id) continue
      if (brep.visible) addBrep(brep, isSelected(brep))
      return 1
    }
    for (const surface of data.surfaces) {
      if (surface.id !== id) continue
      if (!surface.visible) return 1
      if (surface.kind === 'polysurface') {
        addSurfaceMesh(surface, surface, isSelected(surface))
        return 1
      }
      if (surface.kind !== 'planar-surface') {
        // 生成曲面：网格在内核会话里；未就绪时不画（与全量重建同口径）。
        const record = surfaceSession?.get?.(surface.id)
        if (record !== undefined && record.mesh !== null && record.mesh !== undefined) {
          addSurfaceMesh(surface, record.mesh, isSelected(surface))
        }
        return 1
      }
      addSurface(surface, isSelected(surface))
      return 1
    }
    return 0
  }

  /** 增量后按文档顺序重排曲线/多段线渲染摘要（与全量重建逐字段一致）。 */
  function refreshCurveRenderInfo(document) {
    const ids = []
    const kinds = []
    const polylineEntries = []
    for (const object of document.objects) {
      const id = object?.id
      if (typeof id !== 'string') continue
      const kind = curveInfoById.get(id)
      if (kind !== undefined) {
        ids.push(id)
        kinds.push(kind)
      }
      const polyline = polylineInfoById.get(id)
      if (polyline !== undefined) polylineEntries.push({ ...polyline })
    }
    curveRenderInfo = { count: ids.length, ids, kinds }
    polylineRenderInfo = { count: polylineEntries.length, entries: polylineEntries }
  }

  /** 增量删除后同步清理计划条目/摘要缓存（保持与全量重建同口径）。 */
  function prunePlanEntriesForRemoved(ids) {
    const removed = new Set(ids)
    if (removed.size === 0) return
    planSegmentEntries = planSegmentEntries.filter((entry) => !removed.has(entry.id))
    planPointEntries = planPointEntries.filter((entry) => !removed.has(entry.id))
    planSegmentIndexById = new Map()
    for (let index = 0; index < planSegmentEntries.length; index += 1) {
      planSegmentIndexById.set(planSegmentEntries[index].id, index)
    }
    planPointIndexById = new Map()
    for (let index = 0; index < planPointEntries.length; index += 1) {
      planPointIndexById.set(planPointEntries[index].id, index)
    }
    for (const id of removed) {
      batchEntryMemo.segments.delete(id)
      batchEntryMemo.points.delete(id)
      curveInfoById.delete(id)
      polylineInfoById.delete(id)
    }
  }

  /**
   * 框选索引的增量补丁：变化的 id 原地替换条目（保持文档顺序），删除的过滤掉，
   * 新出现的（隐藏转可见）追加。合批对象直接复用扁平坐标，不重新采样。
   */
  function refreshBoxIndexForIds(document, changedIds, deletedIds) {
    if (boxIndex === null) return
    const changed = new Set(changedIds)
    const deleted = new Set(deletedIds)
    const seen = new Set()
    const next = []
    const entryFor = (object) => {
      const style = effectiveGeoStyle(document, object)
      if (!style.visible) return null
      const id = object.id
      const flat =
        batchEntryMemo.segments.get(id)?.entry.flat ??
        batchEntryMemo.points.get(id)?.entry.position
      if (flat !== undefined) return { id, locked: style.locked === true, flat }
      const outline = objectOutline(document, object)
      if (outline === null || outline.points.length === 0) return null
      return {
        id,
        locked: style.locked === true,
        points: outline.points,
        closed: outline.closed === true,
      }
    }
    for (const entry of boxIndex) {
      if (deleted.has(entry.id)) continue
      if (!changed.has(entry.id)) {
        next.push(entry)
        seen.add(entry.id)
        continue
      }
      const object = findObject(document, entry.id)
      if (object === undefined) continue
      const replacement = entryFor(object)
      if (replacement !== null) {
        next.push(replacement)
        seen.add(entry.id)
      }
    }
    for (const id of changedIds) {
      if (seen.has(id)) continue
      const object = findObject(document, id)
      if (object === undefined || object.kind === 'block-definition') continue
      const replacement = entryFor(object)
      if (replacement !== null) next.push(replacement)
    }
    boxIndex = next.length > 0 ? next : null
  }

  /** 渲染摘要计数（增量后从计划结构重算，不再依赖旧的递减口径）。 */
  function refreshBatchCounts() {
    lastBatchPlanCounts = {
      curves: planSegmentEntries.length,
      points: planPointEntries.length,
      curveObjects: curveInfoById.size + polylineInfoById.size,
    }
    lastCurvePlanHash = combinePlanHash(planSegmentEntries, planPointEntries)
    lastPointPlanHash = 0
  }

  /**
   * P2：用会话的 `lastDelta` 只更新变化对象。
   *
   * 适用条件（不满足就返回 false，由调用方回退全量重建并在
   * `lastSceneDeltaInfo.reason` 里记录原因）：
   *  - 大文档合批已生效（小文档全量重建本来就 < 几 ms，不值得维护两套路径）；
   *  - 没有新增对象（合批分块/拾取代理的顶点数组是定长的，新增需要重建）；
   *  - 变化对象是合批曲线/点（原地改顶点），或曲面/网格（按 id dispose+重建）；
   *  - 注释/块一律回退：标签 Sprite、块定义展开的增量语义复杂，宁可慢一次。
   *
   * 返回值 true = 场景已更新到新文档，调用方**不要**再全量重建。
   */
  function applyDeltaToScene(snapshot, delta, document) {
    const fail = (reason) => {
      lastSceneDeltaInfo = {
        applied: false,
        revision: delta.revision,
        reason,
        changed: delta.changedIds?.length ?? 0,
        deleted: delta.deletedIds?.length ?? 0,
        vertices: 0,
        objects: 0,
        surfaces: 0,
        fullRebuilds: fullRebuildCount,
      }
      return false
    }
    // 曲线合批与曲面合批任一可用即可走增量：纯曲面大文档没有 256 条曲线，
    // 不能因此退回全场景 rebuild（P4）。
    const curveBatchUsable = curveBatch !== null && curveBatch.built !== null
    const surfaceBatchUsable = surfaceBatch !== null && surfaceBatchActive
    if (!curveBatchUsable && !surfaceBatchUsable) return fail('not-batched')
    if (!isArchDocument(lastDocument) || !isArchDocument(document)) return fail('no-document')
    if (!Array.isArray(delta.changedIds) || !Array.isArray(delta.deletedIds)) {
      return fail('bad-delta')
    }
    if (Array.isArray(delta.addedIds) && delta.addedIds.length > 0) return fail('added-objects')
    const changedIds = delta.changedIds
    const deletedIds = delta.deletedIds
    const changedSet = new Set(changedIds)
    const selectedSet = selectedSetForSnapshot(snapshot)
    const selectedNow = (definition) => definition.locked !== true && selectedSet.has(definition.id)

    // 一次只取变化对象的绘制数据（构建/展开/引用解析都用整份文档作上下文）。
    const data = changedIds.length > 0 ? buildOnlyDrawData(document, changedSet) : null
    const curvesById = new Map()
    const pointsById = new Map()
    const surfacesById = new Map()
    const meshesById = new Map()
    const blocksById = new Map()
    const annotationsById = new Map()
    if (data !== null) {
      for (const item of data.curves) curvesById.set(item.id, item)
      for (const item of data.points) pointsById.set(item.id, item)
      for (const item of data.surfaces) surfacesById.set(item.id, item)
      for (const item of data.meshes) meshesById.set(item.id, item)
      for (const item of data.blocks) blocksById.set(item.id, item)
      for (const item of data.annotations) annotationsById.set(item.id, item)
    }

    // 1) 分类：哪些走合批原地更新、哪些走逐对象替换、哪些必须回退。
    const batchSegments = []
    const batchPoints = []
    const batchSurfaces = []
    /** 变化后不可见（隐藏/图层关）的合批对象：从分块里撤掉，不能继续画。 */
    const batchHidden = []
    const visualIds = []
    const newById = new Map()
    for (const object of document.objects) newById.set(object.id, object)
    for (const id of changedIds) {
      if (typeof id !== 'string' || id === '') return fail('bad-id')
      const oldSegment = batchEntryMemo.segments.get(id)?.entry
      const oldPoint = batchEntryMemo.points.get(id)?.entry
      const curve = curvesById.get(id)
      const point = pointsById.get(id)
      if (curve !== undefined && curve.visible !== true) {
        // 可见性变了：合批记录没有“隐藏”态，隐藏/恢复都回退全量重建。
        if (batchCurvesActive && oldSegment !== undefined) return fail('removed-from-batch')
        visualIds.push(id)
        continue
      }
      if (curve !== undefined) {
        if (batchCurvesActive) {
          if (oldSegment === undefined) return fail('added-to-batch')
          batchSegments.push(curve)
        } else {
          visualIds.push(id)
        }
        continue
      }
      if (point !== undefined && point.visible === true) {
        if (batchPointsActive) {
          if (oldPoint === undefined) return fail('added-to-batch')
          batchPoints.push(point)
        } else {
          visualIds.push(id)
        }
        continue
      }
      if (
        (batchCurvesActive && oldSegment !== undefined) ||
        (batchPointsActive && oldPoint !== undefined)
      ) {
        return fail('removed-from-batch')
      }
      const object = newById.get(id)
      if (object === undefined) return fail('missing-object')
      if (object.kind === 'block-definition' || object.kind === 'block-instance') {
        return fail('block')
      }
      if (isAnnotationKind(object.kind)) return fail('annotation')
      if (surfaceBatchActive && (isMeshObject(object) || isSurfaceObject(object))) {
        const style = effectiveGeoStyle(document, object)
        if (!style.visible) {
          // 隐藏/图层关：合批记录没有“隐藏”态，把该对象的段撤掉（不整层重建）。
          if (surfaceEntryById.get(id) === undefined) {
            visualIds.push(id)
          } else {
            batchHidden.push(id)
          }
          continue
        }
        // 合批曲面/网格：原地改该对象的分块段，不 dispose + 重建 three 对象。
        if (surfaceEntryById.get(id) === undefined) return fail('surface-not-batched')
        batchSurfaces.push(id)
        continue
      }
      visualIds.push(id)
    }
    // 删除：注释/块回退（标签 Sprite / 定义展开），其余按 id 释放。
    const batchDeleted = []
    for (const id of deletedIds) {
      const object = findObject(lastDocument, id)
      if (object === undefined) return fail('delete-missing')
      if (object.kind === 'block-definition' || object.kind === 'block-instance') {
        return fail('delete-block')
      }
      if (isAnnotationKind(object.kind)) return fail('delete-annotation')
      if (
        surfaceBatchActive &&
        surfaceEntryById.get(id) !== undefined &&
        (isMeshObject(object) || isSurfaceObject(object))
      ) {
        batchDeleted.push(id)
      }
    }

    // 2) 合批曲线：原地重写顶点；顶点数变了（采样段数/多段线点数变化）回退。
    let vertexWrites = 0
    for (const curve of batchSegments) {
      const vertices = closedCurveVertices(curve.segments, curve.closed)
      if (vertices.length < 2) return fail('sampled-empty')
      pushSegmentEntry([], curve, curve.segments, curve.closed === true, selectedNow(curve), () =>
        flattenSegments(vertices),
      )
      const entry = batchEntryMemo.segments.get(curve.id)?.entry
      if (entry === undefined) return fail('entry-missing')
      const index = planSegmentIndexById.get(curve.id)
      if (index === undefined) return fail('index-missing')
      if (!curveBatch.updateSegments(curve.id, entry)) return fail('topology')
      planSegmentEntries[index] = entry
      vertexWrites += entry.flat.length
    }
    // 3) 合批点：原地改坐标/颜色。
    for (const point of batchPoints) {
      const entry = pushPointEntry(point, point.position, selectedNow(point))
      if (entry === undefined) return fail('point-entry')
      const index = planPointIndexById.get(point.id)
      if (index === undefined) return fail('point-index')
      if (!curveBatch.updatePoint(point.id, entry)) return fail('point-update')
      planPointEntries[index] = entry
      vertexWrites += 3
    }
    // 3.5) 合批曲面/网格：同一份 entry 工厂按 id 原地更新；拓扑/分组变化时
    // 只重建受影响分组（`resized`/`moved`），不退回全场景 rebuild。
    let surfaceWrites = 0
    let surfaceGroupsRebuilt = 0
    if (batchSurfaces.length > 0) {
      for (const id of batchSurfaces) {
        const object = newById.get(id)
        if (object === undefined) return fail('missing-object')
        const definition = meshesById.get(id) ?? surfacesById.get(id)
        if (definition === undefined) return fail('surface-definition')
        const built =
          object.kind === 'mesh'
            ? meshEntryFromDefinition(definition, selectedSet)
            : surfaceEntryFromDefinition(definition, selectedSet)
        if (built.entry === null) return fail(built.reason ?? 'surface-entry')
        const status = surfaceBatch.updateEntry(built.entry)
        if (status === 'missing') return fail('surface-removed')
        surfaceEntryById.set(id, built.entry)
        if (status !== 'ok') surfaceGroupsRebuilt += 1
        surfaceWrites += built.entry.positions.length
        // 子对象缓存跟随新几何（面号/三角形区间仍来自文档拓扑，同一口径）。
        if (object.kind === 'mesh') {
          cacheMeshGeometry(
            id,
            built.entry.positions,
            built.entry.indices,
            built.entry.normals,
            definition,
          )
        } else if (definition.kind === 'polysurface') {
          polySurfaceGeometryById.set(id, {
            positions: built.entry.positions,
            indices: built.entry.indices,
            normals: built.entry.normals,
            faces: Array.isArray(definition.faces) ? definition.faces : [],
            edges: Array.isArray(definition.edges) ? definition.edges : [],
            faceCount: Number.isInteger(definition.faceCount) ? definition.faceCount : 0,
            rangesMapped: definition.faceRangesMapped === true,
          })
        }
      }
      surfaceBatch.flush()
      surfaceBatchIds = new Set(surfaceBatch.entryList().map((entry) => entry.id))
      attachSurfaceBatchObjects()
      refreshSurfaceBatchPickables()
      surfaceIncrementalUpdates += 1
    }
    // 4) 逐对象（小文档点/未合批曲面/网格）：按 id 释放旧 three 对象，再用
    // 同一套 add* 补回。
    let visualUpdates = 0
    // 隐藏的合批对象：撤掉分块段（顶点压零），与删除共用同一套脏更新；
    // 逐对象路径的隐藏对象由 dispose + addVisualFromData（不可见 → 不重建）处理。
    if (batchHidden.length > 0) {
      surfaceBatch.removeEntries(batchHidden)
      for (const id of batchHidden) {
        surfaceEntryById.delete(id)
        meshGeometryById.delete(id)
        polySurfaceGeometryById.delete(id)
        lockedIds.delete(id)
      }
      surfaceBatchIds = new Set(surfaceBatch.entryList().map((entry) => entry.id))
      attachSurfaceBatchObjects()
      refreshSurfaceBatchPickables()
      surfaceIncrementalUpdates += 1
    }
    if (visualIds.length > 0) {
      for (const id of visualIds) disposeObjectVisuals(id)
      for (const id of visualIds) {
        if (blocksById.has(id)) return fail('block')
        visualUpdates += addVisualFromData(data, id, selectedNow)
      }
    }
    // 5) 删除：合批记录置 removed（顶点压零 + 背景色），逐对象资源释放。
    if (deletedIds.length > 0) {
      if (batchDeleted.length > 0) {
        surfaceBatch.removeEntries(batchDeleted)
        for (const id of batchDeleted) surfaceEntryById.delete(id)
        surfaceBatchIds = new Set(surfaceBatch.entryList().map((entry) => entry.id))
        attachSurfaceBatchObjects()
        refreshSurfaceBatchPickables()
        surfaceIncrementalUpdates += 1
      }
      curveBatch?.removeEntries?.(deletedIds)
      for (const id of deletedIds) disposeObjectVisuals(id)
      prunePlanEntriesForRemoved(deletedIds)
    }
    // 6) 摘要/索引/指纹同步。
    for (const id of changedIds) {
      const object = newById.get(id)
      if (object === undefined) continue
      if (object.kind === 'block-definition' || object.kind === 'block-instance') continue
      lockedIds.delete(id)
      const style = effectiveGeoStyle(document, object)
      if (style.visible && style.locked) lockedIds.add(id)
      const curve = curvesById.get(id)
      if (curve !== undefined) {
        // 可见曲线即使采样不足 2 点（不画进合批）也算进 curveInfo，与全量一致。
        if (SAMPLED_CURVE_KINDS.includes(curve.kind)) {
          curveInfoById.set(id, curve.kind)
          polylineInfoById.delete(id)
        }
      } else if (
        object.kind === 'nurbs-curve' ||
        object.kind === 'trimmed-curve' ||
        object.kind === 'offset-curve'
      ) {
        curveInfoById.delete(id)
        polylineInfoById.delete(id)
      }
      const surface = surfacesById.get(id)
      if (surface !== undefined && surface.kind === 'polysurface' && Array.isArray(surface.faces)) {
        // 逐面颜色多重曲面：逐对象路径选中变化不能就地改色（靠材质重建）；
        // 合批路径用逐顶点色，选中只改顶点色，不进 vertexColorIds。
        if (
          surface.faces.some((face) => face?.color !== undefined) &&
          surfaceEntryById.get(id) === undefined
        ) {
          vertexColorIds.add(id)
        }
      }
    }
    refreshCurveRenderInfo(document)
    refreshBatchCounts()
    lastBatchPlanReused = true
    refreshBoxIndexForIds(document, changedIds, deletedIds)
    lastDocument = document
    snapDocument = isArchDocument(document) ? document : null
    snapCandidateList = []
    hideSnap()
    selectedIdList = normalizeSelection(snapshot)
    renderControlPoints(document, selectedIdList)
    renderSubSelection()
    renderMeshEdgeHighlight()
    rebuildGumball(snapshot)
    sizeAnnotationLabels()
    dirtyUpdateCount += 1
    lastAppliedDeltaRevision = delta.revision
    lastSceneDeltaInfo = {
      applied: true,
      revision: delta.revision,
      reason: null,
      changed: changedIds.length,
      deleted: deletedIds.length,
      vertices: vertexWrites + surfaceWrites,
      objects: visualUpdates,
      surfaces: batchSurfaces.length + batchDeleted.length + batchHidden.length,
      surfaceGroups: surfaceGroupsRebuilt,
      fullRebuilds: fullRebuildCount,
    }
    view.requestRender?.()
    return true
  }

  /** 快照的选择集合（避免每次 changed 对象都新建 Set）。 */
  function selectedSetForSnapshot(snapshot) {
    return new Set(normalizeSelection(snapshot))
  }

  /**
   * 把会话快照同步成覆盖层对象。
   *
   * 小文档（曲线 < 256 条、点 < 128 个）继续走"每对象一个 three 对象"的
   * 既有路径，行为与 P169–P293 的语义完全一致；大文档才合批。文档引用相同
   * 时只刷新选择/高亮状态，不动几何。
   */
  function rebuild(snapshot, options = {}) {
    if (disposed) return
    if (rebuildInProgress) {
      surfaceRebuildPending = true
      return
    }
    rebuildInProgress = true
    try {
      rebuildNow(snapshot, options)
    } finally {
      rebuildInProgress = false
      if (surfaceRebuildPending) {
        surfaceRebuildPending = false
        queueMicrotask(() => {
          if (!disposed) rebuild(session.getState(), { force: true })
        })
      }
    }
  }

  function rebuildNow(snapshot, options = {}) {
    if (disposed) return
    const document = snapshot?.document
    const mutation = snapshot?.lastMutation ?? null
    // P2：带 lastDelta 且非 structural 时只更新变化对象。回退时把原因写进
    // `lastSceneDeltaInfo`，并继续走下面的全量重建（绝不静默画错）。
    const delta = snapshot?.lastDelta ?? null
    if (
      options.force !== true &&
      delta !== null &&
      delta.revision !== lastAppliedDeltaRevision &&
      document !== null &&
      document !== undefined &&
      document !== lastDocument &&
      isArchDocument(document)
    ) {
      if (delta.structural !== true && applyDeltaToScene(snapshot, delta, document)) {
        return
      }
      lastAppliedDeltaRevision = delta.revision
      if (delta.structural === true) {
        lastSceneDeltaInfo = {
          applied: false,
          revision: delta.revision,
          reason: delta.structuralReason ?? 'structural',
          changed: delta.changedIds?.length ?? 0,
          deleted: delta.deletedIds?.length ?? 0,
          vertices: 0,
          objects: 0,
          surfaces: 0,
          fullRebuilds: fullRebuildCount,
        }
      }
    }
    if (
      options.force !== true &&
      mutation !== null &&
      mutation.kind === 'delete' &&
      document !== null &&
      document !== undefined &&
      document !== lastDocument &&
      applyIncrementalDelete(snapshot, mutation.ids)
    ) {
      return
    }
    const sameDocument =
      document !== null && document !== undefined && document === lastDocument
    if (sameDocument && options.force !== true) {
      refreshSnapshotState(snapshot)
      return
    }
    clearOverlay()
    if (document === null || document === undefined) {
      lastDocument = null
      disposeBatches()
      disposeSurfaceBatches()
      disposeBrepBatches()
      lastSurfaceCandidates = []
      surfaceFallbacks = []
      surfaceEntryById = new Map()
      surfaceBatchIds = new Set()
      surfaceLodById.clear()
      planSegmentEntries = []
      planPointEntries = []
      planSegmentIndexById = new Map()
      planPointIndexById = new Map()
      batchCurvesActive = false
      batchPointsActive = false
      batchEntryMemo.segments.clear()
      batchEntryMemo.points.clear()
      curveInfoById = new Map()
      polylineInfoById = new Map()
      fullRebuildCount += 1
      snapDocument = null
      snapCandidateList = []
      snapReferencePoint = null
      curveRenderInfo = { count: 0, ids: [], kinds: [] }
      polylineRenderInfo = { count: 0, entries: [] }
      annotationRenderInfo = { count: 0, ids: [], labels: [], segments: [] }
      blockRenderInfo = { count: 0, ids: [], primitives: 0, warnings: [] }
      controlPointRenderInfo = {
        enabled: controlPointMode,
        objectIds: [],
        objectCount: 0,
        groupCount: 0,
        pointCount: 0,
        segmentCount: 0,
        markerCount: 0,
      }
      hideSnap()
      view.requestRender?.()
      return
    }
    lastDocument = document
    fullRebuildCount += 1
    // 合批视图给采样加缓存与 LOD：圆/弧/椭圆的段数按当前屏幕尺寸收缩，
    // 亚像素曲线直接剔除（采样缓存按 id + 指纹复用，不改文档）。
    // 小文档保持基线的 64 段采样（验收脚本里的圆/弧/NURBS 像素与段数口径
    // 不变）；只有达到合批阈值的文档才启用 LOD 与亚像素剔除。
    const useCurveLod =
      Array.isArray(document.objects) && document.objects.length >= CURVE_BATCH_THRESHOLD
    const data = buildDrawData(document, {
      curveCache: curveSampleCache,
      curveMaxSegments: useCurveLod
        ? (object) => curveDisplaySegments(document, object)
        : undefined,
      curveCull: useCurveLod ? (object) => curveIsSubPixel(document, object) : undefined,
      // M2-B：三角化网格到达后，brep 从 data.breps（bbox 占位）切到 data.meshes。
      brepMesh: brepMeshFor,
    })
    curveRenderInfo = { count: 0, ids: [], kinds: [] }
    polylineRenderInfo = { count: 0, entries: [] }
    // 捕捉候选随文档变化重建；旧标记立即失效（对象可能已被移动/删除）。
    // 候选列表本身按指针位置**惰性**重算（`updateSnapIndicator`），这里不再
    // 对整份文档预生成——10 万曲线时那次预生成是一次全量采样，纯属浪费。
    snapDocument = isArchDocument(document) ? document : null
    snapCandidateList = []
    hideSnap()
    selectedIdList = normalizeSelection(snapshot)
    const selectedSet = new Set(selectedIdList)
    // 锁定对象的置灰样式优先于选中高亮：先选中再锁定（或直接锁定）时，
    // 不能让高亮色把"不可操作"的信号盖掉。
    const isSelected = (definition) =>
      selectedSet.has(definition.id) && definition.locked !== true

    // P4：曲面/网格合批。候选条目与“是否合批”无关——未合批时 sceneDigest
    // 也用同一套条目算摘要，因此「合批 vs 逐对象」「增量 vs 全量重建」两两可比。
    lastSurfaceCandidates = collectSurfaceCandidates(data, selectedSet)
    surfaceFallbacks = collectSurfaceFallbacks(lastSurfaceCandidates, data)
    let surfaceCandidateCount = 0
    for (const candidate of lastSurfaceCandidates) {
      if (candidate.entry !== null) surfaceCandidateCount += 1
    }
    let useSurfaceBatch =
      surfaceBatchEnabled && surfaceCandidateCount >= surfaceBatchThreshold
    if (useSurfaceBatch) useSurfaceBatch = syncSurfaceBatch(lastSurfaceCandidates)
    if (!useSurfaceBatch) disposeSurfaceBatches()
    if (surfaceBatchActive) {
      // 合批对象的子对象拾取/高亮缓存仍按 id 建立：几何数组就是文档/内核的
      // 同一份，子对象命令（顶点/边/面）不需要知道对象是合批画的。
      for (const candidate of lastSurfaceCandidates) {
        const entry = candidate.entry
        if (entry === null) continue
        if (entry.locked === true) lockedIds.add(candidate.id)
        if (candidate.kind === 'mesh') {
          cacheMeshGeometry(
            candidate.id,
            entry.positions,
            entry.indices,
            entry.normals,
            candidate.definition,
          )
          continue
        }
        if (candidate.definition.kind === 'polysurface') {
          polySurfaceGeometryById.set(candidate.id, {
            positions: candidate.definition.positions,
            indices: candidate.definition.indices,
            normals: Array.isArray(candidate.definition.normals)
              ? candidate.definition.normals
              : null,
            faces: Array.isArray(candidate.definition.faces) ? candidate.definition.faces : [],
            edges: Array.isArray(candidate.definition.edges) ? candidate.definition.edges : [],
            faceCount: Number.isInteger(candidate.definition.faceCount)
              ? candidate.definition.faceCount
              : 0,
            rangesMapped: candidate.definition.faceRangesMapped === true,
          })
        }
      }
    }
    /** 已进合批的对象不再走逐对象绘制（同一 id 不能画两遍）。 */
    const batchedSurface = (id) => surfaceBatchActive && surfaceBatchIds.has(id)

    // 网格先画：它是"实体表面"，后画的半透明曲面/线/点仍能叠在上面。
    for (const mesh of data.meshes) {
      if (!mesh.visible) continue
      if (batchedSurface(mesh.id)) continue
      addMesh(mesh, isSelected(mesh))
    }
    for (const surface of data.surfaces) {
      if (!surface.visible) continue
      if (batchedSurface(surface.id)) continue
      if (surface.kind === 'polysurface') {
        // 多重曲面：网格/边折线随文档保存，直接画，不等内核（P259）。
        addSurfaceMesh(surface, surface, isSelected(surface))
        continue
      }
      if (surface.kind !== 'planar-surface') {
        // 生成曲面：文档层只给元数据，网格在内核会话里；未就绪时不画（不伪造）。
        const record = surfaceSession?.get?.(surface.id)
        if (record === undefined || record.mesh === null) continue
        addSurfaceMesh(surface, record.mesh, isSelected(surface))
        continue
      }
      addSurface(surface, isSelected(surface))
    }
    // 中性 B-Rep 占位（M1-B2）：没有 mesh 时画 bbox 线框 + 不可见拾取盒；
    // 有 mesh 的 brep 走上面的 data.meshes 路径，不进这个桶。
    //
    // M3：占位数量达到阈值时改成**合批**（少量 LineSegments + 每分块一个
    // 拾取代理）。小文档保持逐对象，保证既有像素/拾取口径不变。
    const brepPlaceholders = (data.breps ?? []).filter((brep) => brep.visible)
    let useBrepBatch =
      brepBatchEnabled && brepPlaceholders.length >= brepBatchThreshold
    if (useBrepBatch) useBrepBatch = syncBrepBatch(brepPlaceholders, selectedSet)
    if (useBrepBatch) {
      // 合批对象没有 per-object 的 registerLegacyStyle：锁定 id 要在计划层登记，
      // 拾取时才能把命中归到 locked 桶（与逐对象路径同一语义）。
      for (const brep of brepPlaceholders) {
        if (brep.locked === true) lockedIds.add(brep.id)
      }
    } else {
      disposeBrepBatches()
      for (const brep of brepPlaceholders) addBrep(brep, isSelected(brep))
    }
    // 块实例：定义几何已展开成世界坐标图元，整块注册在实例 id 上。
    renderBlocks(data.blocks, isSelected)

    // 大文档合批（P295）。小文档继续逐对象路径，保证既有验收口径不变。
    const batchCurves = countBatchableCurves(data) >= CURVE_BATCH_THRESHOLD
    const batchPoints =
      data.points.filter((point) => point.visible).length >= POINT_BATCH_THRESHOLD
    let batchPlan = null
    if (batchCurves || batchPoints) {
      const plan = buildBatchPlan(data, isSelected, batchCurves, batchPoints)
      batchPlan = plan
      const synced = syncBatches(plan, selectedSet, options.force === true)
      // 锁定对象仍画但仍不可选：合批对象没有 per-object userData，锁定 id 要在
      // 计划层登记，pickAt 才能把命中归到 locked 桶（给"图层已锁定"提示）。
      for (const entry of plan.segmentEntries) {
        if (entry.locked === true) lockedIds.add(entry.id)
      }
      for (const entry of plan.pointEntries) {
        if (entry.locked === true) lockedIds.add(entry.id)
      }
      registerBatchMaterials()
      lastBatchPlanCounts = {
        curves: plan.curveCount,
        points: plan.pointCount,
        curveObjects: plan.curveInfo.count + plan.polylineInfo.count,
      }
      lastBatchPlanReused = synced.reused
      batchCurvesActive = batchCurves
      batchPointsActive = batchPoints
      curveRenderInfo = plan.curveInfo
      polylineRenderInfo = plan.polylineInfo
      boxIndex = buildBoxIndex(document, plan)
      // P2：摘要按 id 建一份，增量更新后按文档顺序重排即可与全量重建一致。
      curveInfoById = new Map()
      for (let index = 0; index < plan.curveInfo.ids.length; index += 1) {
        curveInfoById.set(plan.curveInfo.ids[index], plan.curveInfo.kinds[index])
      }
      polylineInfoById = new Map()
      for (const entry of plan.polylineInfo.entries) {
        polylineInfoById.set(entry.id, { ...entry })
      }
    } else {
      lastBatchPlanCounts = { curves: 0, points: 0, curveObjects: 0 }
      lastBatchPlanReused = false
      planSegmentEntries = []
      planPointEntries = []
      planSegmentIndexById = new Map()
      planPointIndexById = new Map()
      batchEntryMemo.segments.clear()
      batchEntryMemo.points.clear()
      curveInfoById = new Map()
      polylineInfoById = new Map()
      // 小文档逐对象路径：对象数少，保持原来的全量投影口径（不建索引）。
      boxIndex = null
      // 切换到小文档/空文档时必须释放上一份合批：`pickAt` 还会把
      // `curveBatch.built.pickables` 并进射线目标；只清 `pickables` 会把旧文档
      // 的拾取代理留在内存里——点空白处会命中已经不存在的对象 id（P301 实测：
      // 空文档里 SDF 预览旁边点出一个旧 `cv-1`）。几何/材质在小文档路径重新建。
      disposeBatches()
    }
    if (!batchCurves) {
      for (const line of data.lines) {
        if (!line.visible) continue
        addSegments(line, line.vertices, isSelected(line))
      }
      for (const polyline of data.polylines) {
        if (!polyline.visible) continue
        // 多段线的 vertices 是**连续顶点**；`addSegments` 按“端点对”两两消费，
        // 会把 1-2、3-4… 的偶数段全部丢掉（P267 实测：4 点只画出 2 段）。
        // 用连续折线 addCurve；闭合由 closedCurveVertices 补回边。
        const drawn = addCurve(
          { ...polyline, segments: polyline.vertices, closed: polyline.closed === true },
          isSelected(polyline),
        )
        if (drawn !== null) {
          polylineRenderInfo.count += 1
          polylineRenderInfo.entries.push({ id: polyline.id, ...drawn })
        }
      }
      for (const curve of data.curves) {
        if (!SAMPLED_CURVE_KINDS.includes(curve.kind)) continue
        if (!curve.visible) continue
        addCurve(curve, isSelected(curve))
        curveRenderInfo.count += 1
        curveRenderInfo.ids.push(curve.id)
        curveRenderInfo.kinds.push(curve.kind)
      }
    }
    // 注释（P217）：线段沿用 addSegments（可拾取），文字标签用 Sprite。
    // 画在点之前，点仍然压在最上面（引用点优先于它引用的标注）。
    // 大文档里引线已进合批几何，这里只补标签与渲染摘要；小文档保持逐对象。
    if (batchCurves) {
      annotationRenderInfo.segments =
        batchPlan === null ? [] : batchPlan.annotationSegments.map((entry) => ({ ...entry }))
      for (const annotation of data.annotations) {
        if (!annotation.visible) continue
        addAnnotationLabel(annotation, isSelected(annotation))
        annotationRenderInfo.count += 1
        annotationRenderInfo.ids.push(annotation.id)
      }
    } else {
      for (const annotation of data.annotations) {
        if (!annotation.visible) continue
        addAnnotation(annotation, isSelected(annotation))
      }
    }
    if (!batchPoints) {
      for (const point of data.points) {
        if (!point.visible) continue
        addPoint(point, isSelected(point))
      }
    }
    // 标签世界尺寸依赖当前相机（屏幕像素型/最小 10 px 兜底）。
    sizeAnnotationLabels()
    // 控制点覆盖层（阶段 A）：画在几何之后，标记不参与拾取。
    renderControlPoints(document, selectedIdList)
    // 子对象高亮不随选择/文档重建消失：按当前状态重贴（P200/P240）。
    renderSubSelection()
    // 边界边/非流形边高亮同理：面板点击后文档不变，重建时按记录重贴。
    renderMeshEdgeHighlight()
    rebuildGumball(snapshot)
    // P4：按当前相机给合批曲面选 LOD 档（初建时就把远处对象降成 bbox）。
    if (surfaceBatchActive) updateSurfaceBatchLod()
    view.requestRender?.()
  }

  /**
   * 世界单位 / 像素：给定世界点按**该点投影深度**换算；不传点时退回 orbit
   * target 的透视距离（标签等旧调用点保持原行为）。
   *
   * P302：Gumball 必须用物体所在深度，否则"物体不在轨道中心"时手柄会随
   * 相机远近变大变小。透视相机的深度沿视线方向取，正交相机按可视高度。
   */
  function worldPerPixel(worldPoint) {
    const rect = element.getBoundingClientRect()
    const height = rect.height > 0 ? rect.height : element.clientHeight || 1
    const target = view.controls?.target
    const zoom = Number.isFinite(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1
    const projection = camera.isOrthographicCamera === true ? 'orthographic' : 'perspective'
    let distanceAlongView = 0
    if (projection === 'perspective') {
      const reference =
        worldPoint !== undefined && worldPoint !== null
          ? worldPoint
          : target !== undefined && target !== null
            ? target
            : null
      if (reference !== null) {
        const forward = new THREE.Vector3()
        camera.getWorldDirection(forward)
        const delta = reference.clone().sub(camera.position)
        distanceAlongView = Math.abs(delta.dot(forward))
      }
      if (!(distanceAlongView > 1e-9)) {
        distanceAlongView = target ? camera.position.distanceTo(target) : camera.position.length()
      }
      if (!Number.isFinite(distanceAlongView) || distanceAlongView <= 0) distanceAlongView = 1
    }
    const value = worldPerPixelAt({
      projection,
      distanceAlongView,
      fovDeg: camera.fov ?? 45,
      orthographicSpan:
        projection === 'orthographic' ? camera.top - camera.bottom : undefined,
      viewportHeight: height,
      zoom,
    })
    if (value > 0) return value
    // 退路：坏相机状态（NaN fov/zoom）时保持旧的近似公式，绝不把 NaN 写进 scale。
    const fov = ((Number.isFinite(camera.fov) ? camera.fov : 45) * Math.PI) / 180
    let distance = target ? camera.position.distanceTo(target) : camera.position.length()
    if (!Number.isFinite(distance) || distance <= 0) distance = 1
    return (2 * Math.tan(fov / 2) * distance) / height
  }

  /**
   * 曲线世界半径的粗估（LOD/子像素剔除用，只读文档字段，不做采样）。
   *
   * 圆/椭圆/弧/样条/NURBS 用半径或控制点包围盒；trimmed/offset 追源曲线。
   * 估不出来时返回 undefined → 不 LOD、不剔除，保持默认 64 段。
   */
  function curveDisplayRadius(document, def, depth = 0) {
    if (def === null || def === undefined || depth > 8) return undefined
    const pointsRadius = (points) => {
      if (!Array.isArray(points) || points.length === 0) return undefined
      let min = [Infinity, Infinity, Infinity]
      let max = [-Infinity, -Infinity, -Infinity]
      for (const point of points) {
        if (!Array.isArray(point)) return undefined
        for (let axis = 0; axis < 3; axis += 1) {
          if (!Number.isFinite(point[axis])) return undefined
          if (point[axis] < min[axis]) min[axis] = point[axis]
          if (point[axis] > max[axis]) max[axis] = point[axis]
        }
      }
      return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2
    }
    switch (def.kind) {
      case 'nurbs-curve': {
        const primitive = curvePrimitive(def)
        if (primitive !== undefined) {
          if (primitive.kind === 'circle') return primitive.radius
          if (primitive.kind === 'ellipse') return primitive.majorRadius
          if (primitive.kind === 'arc') return primitive.radius
          if (primitive.kind === 'spline') return pointsRadius(primitive.fitPoints)
          if (primitive.kind === 'polyline') return pointsRadius(primitive.vertices)
        }
        return pointsRadius(
          Array.isArray(def.controlPoints) ? def.controlPoints.filter(Array.isArray) : [],
        )
      }
      case 'trimmed-curve':
      case 'offset-curve': {
        const source = findObject(document, def.source)
        return source === undefined ? undefined : curveDisplayRadius(document, source, depth + 1)
      }
      default:
        return undefined
    }
  }

  /** 屏幕尺寸 LOD：每约 6 px 一段，8–64 段；估不出半径时用默认段数。 */
  function curveDisplaySegments(document, def) {
    const radius = curveDisplayRadius(document, def)
    if (!Number.isFinite(radius)) return undefined
    const pixels = (2 * radius) / worldPerPixel()
    if (!Number.isFinite(pixels) || pixels <= 0) return undefined
    return Math.min(64, Math.max(8, Math.ceil(pixels / 6)))
  }

  /** 亚像素剔除：投影直径 < 0.5 px 的采样曲线不画（不写文档、不改选择）。 */
  function curveIsSubPixel(document, def) {
    const radius = curveDisplayRadius(document, def)
    if (!Number.isFinite(radius)) return false
    return (2 * radius) / worldPerPixel() < 0.5
  }

  /** 控制点模式开关：返回生效值；重绘由订阅 `controlPoints` 状态触发。 */
  function setControlPoints(enabled) {
    controlPointMode = enabled === true
    rebuild(session.getState())
    return controlPointMode
  }

  /** 控制点覆盖层状态（验收断言“PointsOn 显示、PointsOff 消失”）。 */
  function controlPointInfo() {
    return {
      ...controlPointRenderInfo,
      objectIds: [...controlPointRenderInfo.objectIds],
      enabled: controlPointMode,
    }
  }

  /* ── Gumball（M7/P195）：三轴平移箭头 + 旋转环 + 缩放手柄 ────── */

  /**
   * Gumball 开关（P270）：由命令层/本机偏好持有，视口只应用。
   *
   * 关闭时 `rebuildGumball` 提前返回，不创建组；选择高亮与变换命令完全不经过
   * 这里，所以“隐藏手柄”不会连带取消选择或禁用移动/旋转/缩放。
   */
  let gumballEnabled = options.gumballEnabled === true
  /** Gumball 的世界中心（选中包围盒中心）；无选择时 null。 */
  let gumballCenter = null
  /** 平移拖拽预览的偏移（世界米），松手提交后清零。 */
  const gumballPreview = new THREE.Vector3()
  /** Gumball 组 + 可拾取手柄（每条记录带 axis/kind，拾取按 kind 定优先级）。 */
  let gumballGroup = null
  let gumballHandles = []
  /** 常量屏幕尺寸：80 px 的箭头长度，随相机距离换算成世界单位。 */
  const GUMBALL_SIZE_PX = 80
  /** 旋转环半径（局部单位，乘 80 px）；放在箭头内侧，不与缩放方块抢空间。 */
  const GUMBALL_RING_RADIUS = 0.62
  /** 缩放手柄离中心距离（局部单位）；在箭头尖（1.0）外留 0.28，避免与轴尖误触。 */
  const GUMBALL_SCALE_DISTANCE = 1.28
  /** 三轴单位方向（Gumball 几何与拖拽共用）。 */
  const AXIS_VECTORS = Object.freeze({
    x: new THREE.Vector3(1, 0, 0),
    y: new THREE.Vector3(0, 1, 0),
    z: new THREE.Vector3(0, 0, 1),
  })
  /**
   * 每个旋转环上用于验收/按下定位的径向点（与该轴垂直）。
   *
   * 取**对角方向**而不是 +X/+Y/+Z：环平面必然包含另外两根轴，若取正轴方向，
   * 环上的定位点会正好落在另一根平移箭杆上，按优先级会选中箭头而不是环。
   */
  const RING_RADIALS = Object.freeze({
    x: new THREE.Vector3(0, 1, 1).normalize(),
    y: new THREE.Vector3(1, 0, 1).normalize(),
    z: new THREE.Vector3(1, 1, 0).normalize(),
  })
  /** 当前 Gumball 拖拽（无拖拽时 null）。 */
  let gumballDrag = null
  /**
   * Gumball 的变换目标（P292）：
   *  - `objects`：选中的对象（旧行为）；
   *  - `control-points`：当前控制点多选集合（控制点模式优先，二者互斥）。
   */
  let gumballTarget = 'objects'
  /** 控制点 Gumball 的选中集合（变换预览/提交都用它）。 */
  let gumballControlPointEntries = []
  let gumballSubObjectEntries = []
  /**
   * 外部目标（P312：实体 / SDF）：文档对象选择为空时，由命令层通过
   * `externalGumballProvider` 提供 `{kind, ids, center}`。视口只负责画手柄、
   * 预览与松手回调，变换写入由 index 调各自会话完成。
   */
  let gumballExternal = null
  /** 外部目标预览时被临时改写的 three 对象（松手/取消要还原）。 */
  let gumballExternalObjects = []

  /** 释放 Gumball 的几何/材质（整层重建时调用）。 */
  function disposeGumball() {
    if (gumballGroup === null) {
      gumballHandles = []
      return
    }
    for (const handle of gumballHandles) {
      handle.object.geometry?.dispose?.()
      if (Array.isArray(handle.object.material)) {
        for (const material of handle.object.material) material?.dispose?.()
      } else {
        handle.object.material?.dispose?.()
      }
    }
    root.remove(gumballGroup)
    gumballGroup = null
    gumballHandles = []
  }

  /**
   * 造 Gumball：三根轴箭头 + 三个旋转环 + 三个缩放手柄 + 中心方块。
   *
   * 轴色用行业惯例的红/绿/蓝（X/Y/Z）而不是主题色：变换手柄的颜色本身是
   * 语义（哪根轴），配色不能随主题漂移。材质关闭深度测试，保证手柄永远在
   * 几何表面之前可点（Rhino 的 Gumball 也总是可见）。
   *
   * 每个手柄都带 `gumballAxis` + `gumballKind` 两个 userData：拾取时按 kind
   * 定优先级（缩放 > 平移 > 旋转 > 中心），而不是让射线距离决定——屏幕常量
   * 尺寸下环与箭头必然在视觉上交叠，距离排序会让“点箭头却选中环”。
   */
  function buildGumballGeometry() {
    const colors = { x: 0xff6b6b, y: 0x7ee787, z: 0x6fb8ff }
    const group = new THREE.Group()
    group.name = 'bio-geo-gumball'
    const handles = []
    const material = (color) =>
      new THREE.MeshBasicMaterial({
        color,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.95,
      })
    const hitMaterial = (color) =>
      new THREE.MeshBasicMaterial({
        color,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0,
      })
    for (const [axis, direction] of Object.entries(AXIS_VECTORS)) {
      // 轴尖正好落在局部 y=1：gumballInfo 的 axes 端点取 center+size，验收脚本
      // 按它按下指针必须真的命中箭头（差 6% 就会点空）。
      // 箭杆从 0.12 开始而不是圆心：中心方块（半宽 0.09）与箭杆根部不再重叠，
      // 中心点击才能稳定命中中心方块（优先级最低，不能被箭杆先吃掉）。
      const shaftGeometry = new THREE.CylinderGeometry(0.035, 0.035, 0.62, 8)
      shaftGeometry.translate(0, 0.43, 0)
      const shaft = new THREE.Mesh(shaftGeometry, material(colors[axis]))
      const headGeometry = new THREE.ConeGeometry(0.085, 0.26, 12)
      headGeometry.translate(0, 0.87, 0)
      const head = new THREE.Mesh(headGeometry, material(colors[axis]))
      // 命中球：圆锥顶点是一个奇点，射线打在“尖上那一像素”会擦面漏掉；给轴尖
      // 补一个不可见球体做拾取目标（three 的 Raycaster 不跳过不可见对象），
      // 用户按箭头尖端拖拽才能稳定命中。
      const tipGeometry = new THREE.SphereGeometry(0.13, 10, 8)
      tipGeometry.translate(0, 1, 0)
      const tipHit = new THREE.Mesh(tipGeometry, hitMaterial(colors[axis]))
      tipHit.visible = false
      // 圆柱/圆锥默认沿 +Y；四元数把 +Y 转到目标轴。
      const axisQuaternion = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        direction,
      )
      for (const object of [shaft, head, tipHit]) {
        object.quaternion.copy(axisQuaternion)
        object.renderOrder = 20
        object.userData.gumballAxis = axis
        object.userData.gumballKind = 'translate'
        group.add(object)
        handles.push({ axis, kind: 'translate', object })
      }

      // 旋转环：Torus 默认法向 +Z；把 +Z 转到目标轴。可见环很细（~1.5 px），
      // 另加一个不可见的粗环做拾取目标，避免用户必须精确点到 2 px 的线。
      const ringGeometry = new THREE.TorusGeometry(GUMBALL_RING_RADIUS, 0.018, 8, 64)
      const ring = new THREE.Mesh(ringGeometry, material(colors[axis]))
      const ringHitGeometry = new THREE.TorusGeometry(GUMBALL_RING_RADIUS, 0.075, 6, 40)
      const ringHit = new THREE.Mesh(ringHitGeometry, hitMaterial(colors[axis]))
      ringHit.visible = false
      const ringQuaternion = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        direction,
      )
      for (const object of [ring, ringHit]) {
        object.quaternion.copy(ringQuaternion)
        object.renderOrder = 20
        object.userData.gumballAxis = axis
        object.userData.gumballKind = 'rotate'
        group.add(object)
        handles.push({ axis, kind: 'rotate', object })
      }

      // 缩放手柄：箭头尖（1.0）外 0.28 的小方块；命中球比方块略大。
      const scaleGeometry = new THREE.BoxGeometry(0.12, 0.12, 0.12)
      scaleGeometry.translate(0, GUMBALL_SCALE_DISTANCE, 0)
      const scaleCube = new THREE.Mesh(scaleGeometry, material(colors[axis]))
      const scaleHitGeometry = new THREE.SphereGeometry(0.15, 10, 8)
      scaleHitGeometry.translate(0, GUMBALL_SCALE_DISTANCE, 0)
      const scaleHit = new THREE.Mesh(scaleHitGeometry, hitMaterial(colors[axis]))
      scaleHit.visible = false
      for (const object of [scaleCube, scaleHit]) {
        object.quaternion.copy(axisQuaternion)
        object.renderOrder = 20
        object.userData.gumballAxis = axis
        object.userData.gumballKind = 'scale'
        group.add(object)
        handles.push({ axis, kind: 'scale', object })
      }
    }
    const centerGeometry = new THREE.BoxGeometry(0.18, 0.18, 0.18)
    const centerCube = new THREE.Mesh(centerGeometry, material(0xffb454))
    centerCube.renderOrder = 20
    centerCube.userData.gumballAxis = 'screen'
    centerCube.userData.gumballKind = 'translate'
    group.add(centerCube)
    handles.push({ axis: 'screen', kind: 'translate', object: centerCube })
    return { group, handles }
  }

  /**
   * 按当前相机在**手柄所在深度**重设世界尺寸，保持 80 px 的屏幕大小。
   *
   * 先把组移到当前中心再取 worldPerPixel：用组位置（含拖拽预览）算深度，
   * 相机平移/拉近时屏幕尺寸不变；用轨道 target 会在物体偏离中心时失真。
   */
  function sizeGumball() {
    if (gumballGroup === null) return
    if (gumballCenter !== null) {
      gumballGroup.position.set(
        gumballCenter.x + gumballPreview.x,
        gumballCenter.y + gumballPreview.y,
        gumballCenter.z + gumballPreview.z,
      )
    }
    const size = Math.max(worldPerPixel(gumballGroup.position) * GUMBALL_SIZE_PX, 1e-9)
    gumballGroup.scale.setScalar(size)
  }

  /**
   * 立即应用 Gumball 开关：关 → 销毁手柄，开 → 按当前选择重建。
   *
   * 不碰 `selectedIdList`，也不调用会话：选择高亮/文档/命令都没有变化，只是
   * 覆盖层的一层辅助物。视口未就绪时仍返回生效值，供重挂后初始化使用。
   */
  function setGumballEnabled(enabled) {
    gumballEnabled = enabled === true
    rebuildGumball(session.getState())
    view.requestRender?.()
    return gumballEnabled
  }

  /** 每次会话快照重建覆盖层时同步 Gumball（选择/文档变化都会走这里）。 */
  function rebuildGumball(snapshot) {
    disposeGumball()
    gumballCenter = null
    gumballTarget = 'objects'
    gumballControlPointEntries = []
    gumballSubObjectEntries = []
    gumballExternal = null
    gumballExternalObjects = []
    gumballPreview.set(0, 0, 0)
    // 开关关闭：只销毁覆盖层，选择高亮/文档/命令状态都不动（P270）。
    if (disposed || gumballEnabled !== true) return
    // ADR-0069 M2：子对象模式有选中项时，在子对象质心显示 Gumball 支持推拉提交；
    // 未选子对象时隐藏，避免遮挡顶点/边拾取。
    if (subObjectState.enabled) {
      if (subObjectState.selections.length === 0) return
      const centroid = polyMeshSubObjectCentroid(
        snapshot?.document ?? null,
        subObjectState.selections,
      )
      if (centroid.ok === true) {
        gumballTarget = 'subobjects'
        gumballSubObjectEntries = subObjectState.selections.map((s) => ({ ...s }))
        gumballCenter = new THREE.Vector3(
          centroid.center[0],
          centroid.center[1],
          centroid.center[2],
        )
        const built = buildGumballGeometry()
        gumballGroup = built.group
        gumballHandles = built.handles
        root.add(gumballGroup)
        sizeGumball()
      }
      return
    }
    // P292：控制点选择优先——Gumball 落在选中控制点集合的质心，作用于这组
    // 控制点；此时不再显示对象 Gumball（二者互斥）。
    const selectionSet = Array.isArray(snapshot?.controlPointSelectionSet)
      ? snapshot.controlPointSelectionSet
      : []
    if (controlPointMode && selectionSet.length > 0) {
      const centroid = controlPointCentroid(snapshot?.document ?? null, selectionSet)
      if (centroid.ok === true) {
        gumballTarget = 'control-points'
        gumballControlPointEntries = selectionSet.map((entry) => ({ ...entry }))
        gumballCenter = new THREE.Vector3(
          centroid.center[0],
          centroid.center[1],
          centroid.center[2],
        )
        const built = buildGumballGeometry()
        gumballGroup = built.group
        gumballHandles = built.handles
        root.add(gumballGroup)
        sizeGumball()
        return
      }
    }
    if (selectedIdList.length === 0) {
      // P312：实体/SDF 选择不是文档对象选择；没有文档选择时由命令层给出外部
      // 目标（中心/可见性由会话解析）。没有中心就不画——不猜位置。
      const external =
        typeof options.externalGumballProvider === 'function'
          ? options.externalGumballProvider()
          : null
      if (
        external === null ||
        typeof external !== 'object' ||
        !Array.isArray(external.center) ||
        external.center.length < 3 ||
        !external.center.every((value) => Number.isFinite(value))
      ) {
        return
      }
      gumballTarget = 'external'
      gumballExternal = {
        kind: typeof external.kind === 'string' ? external.kind : 'external',
        ids: Array.isArray(external.ids) ? external.ids.map(String) : [],
      }
      gumballExternalObjects = Array.isArray(external.objects)
        ? external.objects.filter((object) => object !== null && typeof object === 'object')
        : []
      gumballCenter = new THREE.Vector3(
        external.center[0],
        external.center[1],
        external.center[2],
      )
      const built = buildGumballGeometry()
      gumballGroup = built.group
      gumballHandles = built.handles
      root.add(gumballGroup)
      sizeGumball()
      return
    }
    // 注释没有自己的控制点/可变换几何：选中注释时不显示 Gumball（命令层同时
    // 给出“移动被引用点后自动跟随”的禁用原因）。
    const onlyAnnotations = selectedIdList.every((id) => {
      const object = findObject(snapshot?.document, id)
      return object !== undefined && isAnnotationKind(object.kind)
    })
    if (onlyAnnotations) return
    const center = selectionCenter(snapshot?.document, selectedIdList)
    if (center === null) return
    gumballCenter = new THREE.Vector3(center[0], center[1], center[2])
    const built = buildGumballGeometry()
    gumballGroup = built.group
    gumballHandles = built.handles
    root.add(gumballGroup)
    sizeGumball()
  }

  /** 屏幕射线（Gumball 拖拽用；与拾取的 Raycaster 分开，避免阈值互相污染）。 */
  const gumballRaycaster = new THREE.Raycaster()
  const gumballPointer = new THREE.Vector2()

  function pointerRay(clientX, clientY) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    gumballPointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    )
    camera.updateMatrixWorld()
    gumballRaycaster.setFromCamera(gumballPointer, camera)
    return gumballRaycaster.ray
  }

  /** three 的 Ray → 纯数组；纯函数层（geo-gumball）不 import three。 */
  function toPlainRay(ray) {
    return {
      origin: [ray.origin.x, ray.origin.y, ray.origin.z],
      direction: [ray.direction.x, ray.direction.y, ray.direction.z],
    }
  }

  /** 射线与过 `point`、法向 `normal` 的平面的交点；平行时 null。 */
  function rayPlanePoint(ray, point, normal) {
    const hit = intersectRayPlane(toPlainRay(ray), point.toArray(), normal.toArray())
    return hit === null ? null : new THREE.Vector3(hit[0], hit[1], hit[2])
  }

  /** 射线与轴直线的最近点参数（包装纯函数，保留 three 入参的手感）。 */
  function axisParameterAtRay(ray, center, axis) {
    return axisParameterFromRay(toPlainRay(ray), center.toArray(), axis.toArray())
  }

  /**
   * Gumball 命中：返回 `{axis, kind}`（axis 为 x/y/z/screen，kind 为
   * translate/rotate/scale）；没点中 null。
   *
   * 不按射线距离直接返回：先把所有交点整理成“手柄语义”，交给
   * `chooseGumballHandle` 按缩放 > 平移 > 旋转 > 中心的优先级裁决。
   */
  function pickGumballAt(clientX, clientY) {
    if (gumballGroup === null || gumballGroup.visible !== true) return null
    const ray = pointerRay(clientX, clientY)
    if (ray === null) return null
    const intersections = gumballRaycaster.intersectObjects(
      gumballHandles.map((handle) => handle.object),
      false,
    )
    const hits = []
    for (const intersection of intersections) {
      const axis = intersection.object?.userData?.gumballAxis
      const kind = intersection.object?.userData?.gumballKind
      if (typeof axis === 'string' && typeof kind === 'string') {
        hits.push({ axis, kind, distance: intersection.distance })
      }
    }
    return chooseGumballHandle(hits)
  }

  /** 平移预览：整体平移受影响的绘制对象（不改文档、不发请求）。 */
  function applyTranslatePreview(delta, affectedIds) {
    gumballPreview.copy(delta)
    const matrix = new THREE.Matrix4().makeTranslation(delta.x, delta.y, delta.z)
    for (const id of affectedIds) {
      const objects = objectsById.get(id)
      if (objects !== undefined) {
        for (const object of objects) {
          object.position.copy(delta)
          object.quaternion.identity()
          object.scale.set(1, 1, 1)
        }
      }
      // 合批对象没有独立 Object3D：直接改它那几段的顶点位置。
      curveBatch?.writePreview(id, matrix)
      surfaceBatch?.writePreview(id, matrix)
    }
    sizeGumball()
    view.requestRender?.()
  }

  /**
   * 旋转预览：覆盖层的几何都烘焙在世界坐标、对象自身位于原点，因此对
   * `Object3D` 施加 `world' = R·(world − center) + center` 就能整组绕中心转：
   * 四元数 = R，位置 = center − R·center。松手后重建覆盖层，不留累计变换。
   */
  function applyRotatePreview(center, axis, angle, affectedIds) {
    gumballPreview.set(0, 0, 0)
    const quaternion = new THREE.Quaternion().setFromAxisAngle(axis, angle)
    const offset = center.clone().sub(center.clone().applyQuaternion(quaternion))
    const matrix = new THREE.Matrix4()
      .makeTranslation(center.x, center.y, center.z)
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(quaternion))
      .multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z))
    for (const id of affectedIds) {
      const objects = objectsById.get(id)
      if (objects !== undefined) {
        for (const object of objects) {
          object.quaternion.copy(quaternion)
          object.position.copy(offset)
          object.scale.set(1, 1, 1)
        }
      }
      curveBatch?.writePreview(id, matrix)
      surfaceBatch?.writePreview(id, matrix)
    }
    sizeGumball()
    view.requestRender?.()
  }

  /** 缩放预览：`world' = center + factor·(world − center)`（轴向比例只给一个数）。 */
  function applyScalePreview(center, factor, affectedIds) {
    gumballPreview.set(0, 0, 0)
    const offset = center.clone().multiplyScalar(1 - factor)
    const matrix = new THREE.Matrix4()
      .makeTranslation(center.x, center.y, center.z)
      .multiply(new THREE.Matrix4().makeScale(factor, factor, factor))
      .multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z))
    for (const id of affectedIds) {
      const objects = objectsById.get(id)
      if (objects !== undefined) {
        for (const object of objects) {
          object.quaternion.identity()
          object.position.copy(offset)
          object.scale.setScalar(factor)
        }
      }
      curveBatch?.writePreview(id, matrix)
      surfaceBatch?.writePreview(id, matrix)
    }
    sizeGumball()
    view.requestRender?.()
  }

  function clearPreview(affectedIds) {
    if (gumballTarget === 'external') {
      clearExternalPreview()
      sizeGumball()
      view.requestRender?.()
      return
    }
    gumballPreview.set(0, 0, 0)
    for (const id of affectedIds) {
      const objects = objectsById.get(id)
      if (objects !== undefined) {
        for (const object of objects) {
          object.position.set(0, 0, 0)
          object.quaternion.identity()
          object.scale.set(1, 1, 1)
        }
      }
      curveBatch?.restorePreview(id)
      surfaceBatch?.restorePreview(id)
    }
    sizeGumball()
    view.requestRender?.()
  }

  function gumballAxisName(axis) {
    return axis === 'x' ? 'X' : axis === 'y' ? 'Y' : axis === 'z' ? 'Z' : '屏幕'
  }

  function formatDeltaText(delta) {
    const text = [delta.x, delta.y, delta.z]
      .map((value) => (Math.abs(value) < 5e-4 ? 0 : value).toFixed(3))
      .join(', ')
    return `(${text}) m`
  }

  /** 拖拽 HUD：操作值 +（数值输入态）+（Tab 轴向锁定）。 */
  function formatGumballHint(drag) {
    let line
    if (drag.kind === 'translate') {
      line =
        drag.axis === null
          ? `移动 ${formatDeltaText(drag.delta)}`
          : `移动 ${gumballAxisName(drag.axis)} ${drag.delta.dot(AXIS_VECTORS[drag.axis]).toFixed(3)} m`
    } else if (drag.kind === 'rotate') {
      line = `绕 ${gumballAxisName(drag.axis)} 旋转 ${((drag.angle * 180) / Math.PI).toFixed(1)}°`
    } else {
      line = `缩放 ${gumballAxisName(drag.axis)} ${drag.factor.toFixed(3)}`
    }
    if (drag.numeric === null) {
      line += '（松开提交，一条撤销）'
    } else {
      const prompt =
        drag.kind === 'rotate' ? '角度' : drag.kind === 'scale' ? '比例' : '距离'
      const unit = drag.kind === 'rotate' ? '°' : drag.kind === 'scale' ? '' : ' m'
      const text = drag.numeric.text === '' ? '…' : drag.numeric.text
      line += `｜输入${prompt}：${text}${unit}`
      if (drag.numericError !== '') line += `（${drag.numericError}）`
      line += '（Enter 提交 / Esc 取消）'
    }
    if (drag.lockAxis !== null) line += `｜轴向锁定：${gumballAxisName(drag.lockAxis)}`
    return line
  }

  /** 缩放手柄起始距离兜底：点到轴上（t≈0）时用一个屏幕常量长度，拖拽仍可算比例。 */
  function gumballScaleDistanceFallback() {
    const size = gumballGroup === null ? 1 : gumballGroup.scale.x
    return Math.max(size * GUMBALL_SCALE_DISTANCE, 1e-9)
  }

  /** 按当前手柄 + 按下射线创建拖拽状态；几何/中心不可用时返回 null。 */
  function createGumballDrag(handle, event, ray, center) {
    const cameraDirection = new THREE.Vector3()
    camera.getWorldDirection(cameraDirection)
    // 外部目标（实体/SDF）没有文档对象 id：受影响集合为空，预览直接改 three
    // 对象的 transform，提交回到各自的会话。
    const affected =
      gumballTarget === 'external'
        ? { ok: true, ids: [] }
        : collectAffectedIds(session.getState().document, selectedIdList)
    const drag = {
      axis: handle.axis === 'screen' ? null : handle.axis,
      kind: handle.kind,
      handleAxis: handle.axis,
      lockAxis: null,
      pointerId: event.pointerId,
      startCenter: center.clone(),
      cameraDirection,
      lastRay: toPlainRay(ray),
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      startClientX: event.clientX,
      startClientY: event.clientY,
      baseDelta: new THREE.Vector3(),
      delta: new THREE.Vector3(),
      baseAngle: 0,
      angle: 0,
      startReference: null,
      baseFactor: 1,
      factor: 1,
      startDistance: 0,
      startAxisT: null,
      startPlanePoint: null,
      numeric: null,
      numericError: '',
      affectedIds: affected.ok ? affected.ids : [...selectedIdList],
      controlsEnabled: view.controls?.enabled !== false,
    }
    if (drag.kind === 'translate') {
      if (drag.axis !== null) {
        drag.startAxisT = axisParameterAtRay(ray, center, AXIS_VECTORS[drag.axis])
      } else {
        drag.startPlanePoint = rayPlanePoint(ray, center, cameraDirection)
      }
    } else if (drag.kind === 'rotate') {
      // 按下点相对中心的方向就是 0° 参考；拖动时同一参考下的有符号角即增量。
      const point = rayPlanePoint(ray, center, AXIS_VECTORS[drag.axis])
      drag.startReference = point === null ? null : point.sub(center)
    } else {
      const parameter = axisParameterAtRay(ray, center, AXIS_VECTORS[drag.axis])
      drag.startDistance =
        parameter === null
          ? gumballScaleDistanceFallback()
          : Math.max(Math.abs(parameter), 1e-9)
    }
    return drag
  }

  /** 用新射线刷新拖拽值；返回是否有有效增量（轴平行/平面平行时保持原值）。 */
  function updateGumballDrag(drag, plainRay) {
    drag.lastRay = plainRay
    const center = drag.startCenter.toArray()
    if (drag.kind === 'translate') {
      if (drag.axis !== null) {
        const axis = axisUnitVector(drag.axis)
        const parameter = axisParameterFromRay(plainRay, center, axis)
        if (parameter === null || drag.startAxisT === null) return false
        drag.delta.copy(drag.baseDelta).addScaledVector(AXIS_VECTORS[drag.axis], parameter - drag.startAxisT)
        return true
      }
      const point = intersectRayPlane(plainRay, center, drag.cameraDirection.toArray())
      if (point === null || drag.startPlanePoint === null) return false
      drag.delta
        .copy(drag.baseDelta)
        .add(new THREE.Vector3(point[0], point[1], point[2]).sub(drag.startPlanePoint))
      return true
    }
    if (drag.kind === 'rotate') {
      const axis = axisUnitVector(drag.axis)
      if (drag.startReference === null) {
        const point = intersectRayPlane(plainRay, center, axis)
        if (point === null) return false
        drag.startReference = new THREE.Vector3(point[0], point[1], point[2]).sub(drag.startCenter)
        return true
      }
      const angle = angleFromRay(plainRay, center, axis, drag.startReference.toArray())
      if (angle === null) return false
      drag.angle = drag.baseAngle + angle
      return true
    }
    const factor = scaleFromRay(plainRay, center, axisUnitVector(drag.axis), drag.startDistance, {
      base: drag.baseFactor,
      min: GUMBALL_SCALE_MIN,
      max: GUMBALL_SCALE_MAX,
    })
    if (factor === null) return false
    drag.factor = factor
    return true
  }

  /** 外部目标的平移/旋转/缩放预览：只改 three 对象，不改文档/内核。 */
  function applyExternalPreview(drag) {
    const objects = gumballExternalObjects
    if (drag.kind === 'translate') {
      for (const object of objects) {
        object.position.set(drag.delta.x, drag.delta.y, drag.delta.z)
        object.quaternion.identity()
        object.scale.set(1, 1, 1)
      }
      gumballPreview.copy(drag.delta)
      return
    }
    if (drag.kind === 'rotate') {
      gumballPreview.set(0, 0, 0)
      const quaternion = new THREE.Quaternion().setFromAxisAngle(
        AXIS_VECTORS[drag.axis],
        drag.angle,
      )
      const center = drag.startCenter
      const offset = center.clone().sub(center.clone().applyQuaternion(quaternion))
      for (const object of objects) {
        object.quaternion.copy(quaternion)
        object.position.copy(offset)
        object.scale.set(1, 1, 1)
      }
      return
    }
    gumballPreview.set(0, 0, 0)
    const factor = drag.factor
    const center = drag.startCenter
    const offset = center.clone().multiplyScalar(1 - factor)
    for (const object of objects) {
      object.quaternion.identity()
      object.position.copy(offset)
      object.scale.setScalar(factor)
    }
  }

  /** 还原外部目标的 three 对象 transform（松手/取消都要还原，等会话重建）。 */
  function clearExternalPreview() {
    for (const object of gumballExternalObjects) {
      object.position.set(0, 0, 0)
      object.quaternion.identity()
      object.scale.set(1, 1, 1)
    }
    gumballExternalObjects = []
    gumballPreview.set(0, 0, 0)
  }

  function applyGumballDragPreview(drag) {
    if (gumballTarget === 'external') {
      applyExternalPreview(drag)
      sizeGumball()
      view.requestRender?.()
      return
    }
    if (gumballTarget === 'subobjects') {
      if (drag.kind === 'translate') {
        subObjectGroup.position.copy(drag.delta)
        gumballPreview.copy(drag.delta)
      } else {
        subObjectGroup.position.set(0, 0, 0)
        gumballPreview.set(0, 0, 0)
      }
      sizeGumball()
      view.requestRender?.()
      return
    }
    if (gumballTarget === 'control-points') {
      const document = session.getState()?.document ?? null
      const op = gumballCommitOp(drag)
      const result = controlPointTransformPositions(document, gumballControlPointEntries, op)
      if (result.ok === true) {
        controlPointPreviews = result.entries.map((entry) => ({
          key: controlPointSelectionKey(entry),
          position: [...entry.position],
        }))
      }
      // 控制点本身由预览覆盖层重画；手柄在 rebuild 后整体平移到当前增量位置
      // （旋转/缩放中心不动）。
      rebuild(session.getState())
      gumballPreview.copy(drag.kind === 'translate' ? drag.delta : new THREE.Vector3())
      sizeGumball()
      view.requestRender?.()
      return
    }
    if (drag.kind === 'translate') {
      applyTranslatePreview(drag.delta, drag.affectedIds)
    } else if (drag.kind === 'rotate') {
      applyRotatePreview(drag.startCenter, AXIS_VECTORS[drag.axis], drag.angle, drag.affectedIds)
    } else {
      applyScalePreview(drag.startCenter, drag.factor, drag.affectedIds)
    }
  }

  /** 拖拽是否产生了一个可提交的变化（0 旋转/1 倍缩放不写历史）。 */
  function gumballDragChanged(drag) {
    if (drag.kind === 'translate') return drag.delta.length() > 1e-9
    if (drag.kind === 'rotate') return Math.abs(drag.angle) > 1e-9
    return Math.abs(drag.factor - 1) > 1e-9
  }

  /** 拖拽状态 → 变换 op（rotate/scale 带轴，index 负责补默认中心/批量提交）。 */
  function gumballCommitOp(drag) {
    const center = drag.startCenter.toArray()
    if (drag.kind === 'translate') {
      return { kind: 'move', delta: [drag.delta.x, drag.delta.y, drag.delta.z] }
    }
    const axis = axisUnitVector(drag.axis)
    if (drag.kind === 'rotate') {
      return { kind: 'rotate', angle: drag.angle, axis, center }
    }
    return { kind: 'scale', factor: drag.factor, axis, center }
  }

  /** Tab 锁定：第一次锁当前轴，之后 X→Y→Z→取消；切换时保留已拖出的增量。 */
  function toggleGumballAxisLock(drag) {
    const current = drag.lockAxis
    let next
    if (current === null) {
      next =
        drag.handleAxis === 'screen'
          ? nearestAxisToDirection(drag.lastRay === null ? [] : drag.lastRay.direction)
          : drag.handleAxis
    } else {
      next = axisFromTabCycle(current)
    }
    // 切换参考系前把当前预览值冻结成 base，避免锁定瞬间跳回中心。
    drag.baseDelta.copy(drag.delta)
    drag.baseAngle = drag.angle
    drag.baseFactor = drag.factor
    drag.lockAxis = next
    drag.axis = next === null ? (drag.handleAxis === 'screen' ? null : drag.handleAxis) : next

    const plainRay = drag.lastRay
    if (plainRay !== null) {
      const center = drag.startCenter.toArray()
      if (drag.kind === 'translate') {
        if (drag.axis !== null) {
          drag.startAxisT = axisParameterFromRay(plainRay, center, axisUnitVector(drag.axis))
          drag.startPlanePoint = null
        } else {
          drag.startAxisT = null
          const point = intersectRayPlane(plainRay, center, drag.cameraDirection.toArray())
          drag.startPlanePoint =
            point === null ? null : new THREE.Vector3(point[0], point[1], point[2])
        }
      } else if (drag.kind === 'rotate') {
        const point = intersectRayPlane(plainRay, center, axisUnitVector(drag.axis))
        drag.startReference =
          point === null ? null : new THREE.Vector3(point[0], point[1], point[2]).sub(drag.startCenter)
      } else {
        const parameter = axisParameterFromRay(plainRay, center, axisUnitVector(drag.axis))
        drag.startDistance =
          parameter === null
            ? gumballScaleDistanceFallback()
            : Math.max(Math.abs(parameter), 1e-9)
      }
    }
    setHint(formatGumballHint(drag))
  }

  /** 解析数值输入：数字是否合法 + 缩放比例的范围校验。 */
  function gumballNumericValue(drag) {
    const value = parseDragNumber(drag.numeric?.text ?? '')
    if (value === null) return { ok: false, message: '请输入有效数字。' }
    if (drag.kind === 'scale' && (value < GUMBALL_SCALE_MIN || value > GUMBALL_SCALE_MAX)) {
      return {
        ok: false,
        message: `缩放比例需在 ${GUMBALL_SCALE_MIN}–${GUMBALL_SCALE_MAX} 之间。`,
      }
    }
    return { ok: true, value }
  }

  /** 把已解析的精确值写进拖拽状态并实时预览。 */
  function applyGumballNumericValue(drag, value) {
    if (drag.kind === 'translate') {
      if (drag.axis === null) return
      drag.delta.copy(AXIS_VECTORS[drag.axis]).multiplyScalar(value)
    } else if (drag.kind === 'rotate') {
      drag.angle = (value * Math.PI) / 180
    } else {
      drag.factor = value
    }
    applyGumballDragPreview(drag)
    setHint(formatGumballHint(drag))
  }

  /** 数值输入字符：只接受数字/`.`/`-`，非法组合忽略而不是清空已输入内容。 */
  function appendGumballNumericChar(drag, char) {
    if (drag.numeric === null) {
      if (drag.kind === 'translate' && drag.axis === null) return false
      drag.numeric = { text: '' }
    }
    const text = drag.numeric.text
    if (char === '-') {
      if (text.includes('-')) return true
      drag.numeric.text = `-${text}`
    } else if (char === '.') {
      if (text.includes('.')) return true
      drag.numeric.text = `${text}.`
    } else {
      drag.numeric.text = `${text}${char}`
    }
    drag.numericError = ''
    const parsed = gumballNumericValue(drag)
    if (parsed.ok) applyGumballNumericValue(drag, parsed.value)
    else setHint(formatGumballHint(drag))
    return true
  }

  function backspaceGumballNumeric(drag) {
    if (drag.numeric === null) return
    drag.numeric.text = drag.numeric.text.slice(0, -1)
    drag.numericError = ''
    const parsed = gumballNumericValue(drag)
    if (parsed.ok) applyGumballNumericValue(drag, parsed.value)
    else setHint(formatGumballHint(drag))
  }

  /** 结束拖拽：清预览/恢复相机；commit=true 时提交一次批量变换。 */
  function finishGumballDrag(drag, commit) {
    if (gumballDrag === drag) gumballDrag = null
    if (gumballTarget !== 'control-points') clearPreview(drag.affectedIds)
    controlPointPreviews = []
    restoreControls(drag.controlsEnabled)
    setHint('')
    subObjectGroup.position.set(0, 0, 0)
    const changed = gumballDragChanged(drag)
    // 目标在拖拽开始时固定：控制点/子对象集合被其它操作改掉也不影响这一次提交的语义。
    const target = gumballTarget
    const entries = gumballControlPointEntries.map((entry) => ({ ...entry }))
    const subEntries = gumballSubObjectEntries.map((entry) => ({ ...entry }))
    const external = gumballExternal === null ? null : { ...gumballExternal }
    gumballTarget = 'objects'
    gumballControlPointEntries = []
    gumballSubObjectEntries = []
    gumballExternal = null
    if (!commit || !changed) {
      rebuild(session.getState())
      return false
    }
    if (target === 'subobjects') {
      options.onSubObjectTransformCommit?.({
        op: gumballCommitOp(drag),
        selections: subEntries,
        center: drag.startCenter.toArray(),
      })
      rebuild(session.getState())
      return true
    }
    if (target === 'external') {
      clearExternalPreview()
      options.onExternalTransformCommit?.({
        op: gumballCommitOp(drag),
        target: external?.kind ?? 'external',
        ids: external?.ids ?? [],
        center: drag.startCenter.toArray(),
      })
      rebuild(session.getState())
      return true
    }
    if (target === 'control-points') {
      options.onControlPointTransformCommit?.({
        op: gumballCommitOp(drag),
        entries,
      })
      rebuild(session.getState())
      return true
    }
    options.onTransformCommit?.({
      op: gumballCommitOp(drag),
      ids: [...selectedIdList],
    })
    return true
  }

  /** 给验收/调试用的拖拽状态（HUD 之外的可断言口径）。 */
  function gumballDragInfo() {
    if (gumballDrag === null) return null
    return {
      kind: gumballDrag.kind,
      handleAxis: gumballDrag.handleAxis,
      axis: gumballDrag.axis,
      lockAxis: gumballDrag.lockAxis,
      numeric: gumballDrag.numeric !== null,
      numericText: gumballDrag.numeric?.text ?? '',
      numericError: gumballDrag.numericError,
      delta: [gumballDrag.delta.x, gumballDrag.delta.y, gumballDrag.delta.z],
      angleDeg: (gumballDrag.angle * 180) / Math.PI,
      factor: gumballDrag.factor,
      target: gumballTarget,
      controlPointCount: gumballControlPointEntries.length,
      selectedIds: [...selectedIdList],
      ...(gumballExternal === null
        ? {}
        : { external: gumballExternal.kind, externalIds: [...gumballExternal.ids] }),
    }
  }

  /** Gumball 当前状态投影到页面 CSS 坐标（验收脚本用来定位手柄）。 */
  function gumballInfo() {
    if (gumballEnabled !== true) return null
    if (gumballGroup === null || gumballCenter === null) return null
    const rect = element.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : element.clientWidth
    const height = rect.height > 0 ? rect.height : element.clientHeight
    if (!(width > 0) || !(height > 0)) return null
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const toPage = (world) => {
      const projected = projectPointToScreen(world, matrix.elements, width, height)
      if (projected === null) return null
      return { x: rect.left + projected.x, y: rect.top + projected.y }
    }
    gumballGroup.updateMatrixWorld(true)
    const center = gumballGroup.position.clone()
    const size = gumballGroup.scale.x
    // 轴端点取实际局部坐标 (0,1,0) 的世界位置（scale/rotation 都算进去），而不是
    // 手算 center+size：Gumball 的箭头几何改了长度时这里能自动跟上。
    const axisTip = (axis) =>
      toPage(gumballGroup.localToWorld(AXIS_VECTORS[axis].clone()))
    const pageDirection = (fromPage, toPageValue) => {
      if (fromPage === null || toPageValue === null) return null
      const dx = toPageValue.x - fromPage.x
      const dy = toPageValue.y - fromPage.y
      const length = Math.hypot(dx, dy)
      if (!(length > 0)) return null
      return { x: dx / length, y: dy / length }
    }
    const rotate = {}
    const scale = {}
    for (const axis of ['x', 'y', 'z']) {
      const radial = RING_RADIALS[axis]
      const tangent = new THREE.Vector3().crossVectors(AXIS_VECTORS[axis], radial)
      const localRing = radial.clone().multiplyScalar(GUMBALL_RING_RADIUS)
      const localTangent = localRing.clone().add(tangent.clone().multiplyScalar(0.18))
      const ringPage = toPage(gumballGroup.localToWorld(localRing))
      const tangentPage = toPage(gumballGroup.localToWorld(localTangent))
      rotate[axis] = {
        point: ringPage,
        tangent: pageDirection(ringPage, tangentPage),
      }
      const localScale = AXIS_VECTORS[axis].clone().multiplyScalar(GUMBALL_SCALE_DISTANCE)
      const localOut = AXIS_VECTORS[axis]
        .clone()
        .multiplyScalar(GUMBALL_SCALE_DISTANCE + 0.18)
      const scalePage = toPage(gumballGroup.localToWorld(localScale))
      const outPage = toPage(gumballGroup.localToWorld(localOut))
      scale[axis] = {
        point: scalePage,
        direction: pageDirection(scalePage, outPage),
      }
    }
    return {
      visible: gumballGroup.visible,
      center: toPage(center.toArray()),
      axes: {
        x: axisTip('x'),
        y: axisTip('y'),
        z: axisTip('z'),
      },
      rotate,
      scale,
      sizePx: GUMBALL_SIZE_PX,
      sizeWorld: size,
      target: gumballTarget,
      controlPointCount: gumballControlPointEntries.length,
      selectedIds: [...selectedIdList],
      ...(gumballExternal === null
        ? {}
        : { external: gumballExternal.kind, externalIds: [...gumballExternal.ids] }),
    }
  }

  /** 用当前相机跑一次框选（调试钩子/验收可直接调用，不依赖真实鼠标）。 */
  function selectByRect(drag, modifiers = {}) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return { ok: false, ids: [], mode: 'window' }
    if (drag === null || typeof drag !== 'object') return { ok: false, ids: [], mode: 'window' }
    if (controlNetPoleSelectMode && controlNetEditable && controlNetMarkerSet !== null) {
      // P293：调试钩子与真实鼠标走同一条极点框选路径。
      const mode = (drag.start?.x ?? 0) <= (drag.end?.x ?? 0) ? 'window' : 'cross'
      const hits = controlNetPolesInRect({
        start: { x: drag.start?.x ?? 0, y: drag.start?.y ?? 0 },
        end: { x: drag.end?.x ?? 0, y: drag.end?.y ?? 0 },
      })
      options.onBoxSelectControlNetPoles?.(
        hits.map((hit) => ({ u: hit.u, v: hit.v })),
        modifiers,
        mode,
      )
      return { ok: true, ids: [], poles: hits.map((hit) => ({ u: hit.u, v: hit.v })), mode }
    }
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const local = (point) => ({
      x: (point?.x ?? 0) - rect.left,
      y: (point?.y ?? 0) - rect.top,
    })
    // 大文档走批量索引（P301）：只投影，不再逐对象 sampleCurveObject/分配轮廓；
    // 小文档保持原来的全量投影路径，行为逐像素一致。
    lastBoxSelectInfo = { indexed: boxIndex !== null, entries: boxIndex?.length ?? 0 }
    const result =
      boxIndex !== null
        ? selectInRectIndexed(
            boxIndex,
            matrix.elements,
            rect.width,
            rect.height,
            { start: local(drag.start), end: local(drag.end) },
          )
        : selectInRect(
            session.getState().document,
            matrix.elements,
            rect.width,
            rect.height,
            { start: local(drag.start), end: local(drag.end) },
          )
    // P312：实体 / SDF 不在几何文档里，但框选必须能选中它们。用各自的世界
    // AABB 的 8 个角投影到屏幕：窗口 = 全在框内，交叉 = 任一角在框内；角点
    // 在相机后方（投影失败）时不命中，避免把身后的大体误选进来。
    const boxStart = local(drag.start)
    const boxEnd = local(drag.end)
    const minX = Math.min(boxStart.x, boxEnd.x)
    const maxX = Math.max(boxStart.x, boxEnd.x)
    const minY = Math.min(boxStart.y, boxEnd.y)
    const maxY = Math.max(boxStart.y, boxEnd.y)
    const insideCount = (min, max) => {
      const corners = []
      for (const x of [min[0], max[0]]) {
        for (const y of [min[1], max[1]]) {
          for (const z of [min[2], max[2]]) corners.push([x, y, z])
        }
      }
      let all = true
      let any = false
      for (const corner of corners) {
        const projected = projectPointToScreen(
          corner,
          matrix.elements,
          rect.width,
          rect.height,
        )
        if (projected === null) return { all: false, any: false }
        const inside =
          projected.x >= minX &&
          projected.x <= maxX &&
          projected.y >= minY &&
          projected.y <= maxY
        all = all && inside
        any = any || inside
      }
      return { all, any }
    }
    // 实体几何在 `viewport.js` 的私有 entries 里，覆盖层拿不到；命令层通过
    // `solidBoxTargets()` 给世界 AABB（有效/可见性已由各自会话筛过）。
    const bodyBoxHits = []
    const bodyBoxes =
      typeof options.solidBoxTargets === 'function' ? options.solidBoxTargets() : []
    for (const box of Array.isArray(bodyBoxes) ? bodyBoxes : []) {
      if (
        box === null ||
        typeof box !== 'object' ||
        box.visible === false ||
        !Array.isArray(box.min) ||
        !Array.isArray(box.max)
      ) {
        continue
      }
      const hit = insideCount(box.min, box.max)
      if (result.mode === 'crossing' ? hit.any : hit.all) bodyBoxHits.push(String(box.id))
    }
    const sdfBoxHits = []
    if (sdfPreviewState.visible === true && sdfPreviewBounds !== null) {
      const hit = insideCount(sdfPreviewBounds.min, sdfPreviewBounds.max)
      if ((result.mode === 'crossing' ? hit.any : hit.all) && sdfPreviewState.objectId !== null) {
        sdfBoxHits.push(sdfPreviewState.objectId)
      }
    }
    // 命令层（index）在 onBoxSelect 里过选择过滤器；把**生效后**的 id 返回给
    // 调试钩子，验收读到的就是“真正进入选择的对象”，而不是过滤前的原始命中。
    const handled = options.onBoxSelect?.(result.ids, modifiers, result.mode, {
      bodies: bodyBoxHits,
      sdfs: sdfBoxHits,
    })
    return {
      ok: true,
      ...result,
      bodies: bodyBoxHits,
      sdfs: sdfBoxHits,
      ids: Array.isArray(handled?.ids) ? handled.ids : result.ids,
      excluded: Number.isInteger(handled?.excluded) ? handled.excluded : 0,
    }
  }

  /**
   * 合批代理的射线命中 → 对象 id。
   *
   * 合批几何"第 i 段 = 顶点 2i、2i+1"，`Raycaster` 返回的 `index` 是顶点序号，
   * 所以 `segment = index >> 1` 在分块内 O(1) 反查记录表。点同理（`index`
   * 就是点序号）。非合批对象仍走 `userData.geoId/geoKind`。
   */
  /** 射线命中点的世界坐标（P298：曲线修剪/延伸需要点选位置）。 */
  function intersectionPointOf(intersection) {
    const point = intersection?.point
    if (point === undefined || point === null) return null
    if (![point.x, point.y, point.z].every((value) => Number.isFinite(value))) return null
    return [point.x, point.y, point.z]
  }

  function resolveBatchIntersection(intersection) {
    const userData = intersection.object?.userData ?? {}
    if (userData.bioBrepPick !== undefined) {
      // M3：bbox 合批拾取代理。每个 bbox 固定 12 个三角形，faceIndex/12 → 记录。
      const builder = userData.bioBrepPick.builder
      const groupKey = userData.bioBrepPick.groupKey
      const record = builder?.recordAtTriangle?.(groupKey, intersection.faceIndex) ?? null
      if (record === null) return null
      const point = intersectionPointOf(intersection)
      return {
        id: record.id,
        kind: 'brep',
        distance: intersection.distance,
        ...(point === null ? {} : { point }),
      }
    }
    if (userData.bioCurvePick !== undefined) {
      const chunk = userData.bioCurvePick.chunk
      const index = intersection.index
      if (!Number.isInteger(index) || index < 0) return null
      const record = curveBatch?.built?.records?.[chunk.recordIndex[index >> 1]]
      if (record === undefined || record.removed === true) return null
      const point = intersectionPointOf(intersection)
      return {
        id: record.id,
        kind: record.kind,
        distance: intersection.distance,
        ...(point === null ? {} : { point }),
      }
    }
    if (userData.bioPointPick !== undefined) {
      const chunk = userData.bioPointPick.chunk
      const index = intersection.index
      if (!Number.isInteger(index) || index < 0) return null
      const record = curveBatch?.built?.pointRecords?.[chunk.recordIndex[index]]
      if (record === undefined || record.removed === true) return null
      const point = intersectionPointOf(intersection)
      return {
        id: record.id,
        kind: record.kind,
        distance: intersection.distance,
        ...(point === null ? {} : { point }),
      }
    }
    if (userData.bioSdfPreview === true) {
      const objectId =
        typeof userData.bioSdfObjectId === 'string'
          ? userData.bioSdfObjectId
          : sdfPreviewState.objectId
      if (typeof objectId !== 'string' || objectId === '') return null
      const point = intersectionPointOf(intersection)
      return {
        id: objectId,
        kind: 'sdf',
        distance: intersection.distance,
        ...(point === null ? {} : { point }),
      }
    }
    const { geoId, geoKind } = userData
    if (typeof geoId !== 'string' || typeof geoKind !== 'string') return null
    const point = intersectionPointOf(intersection)
    return {
      id: geoId,
      kind: geoKind,
      distance: intersection.distance,
      ...(point === null ? {} : { point }),
    }
  }

  /**
   * 屏幕坐标拾取；返回 `{id, kind, distance}`（锁定命中带 `locked:true`）或 null。
   *
   * P310：`options.kinds` 是**允许的对象 kind**（子对象命令用）。命中对象 kind
   * 不在集合里时跳过它、继续看下一个交点（穿透），而不是让“最近但用不了”的
   * 历史曲面（offset-surface / shell-surface 引用者）终止拾取；允许集合内多个
   * 对象按距离近者优先。不传 `options` / 空集合沿用原来的优先级语义
   * （点 > 线 > 面 > 网格），对象级选择行为不变。
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {{kinds?: string[]|null}} [options]
   * @returns {{id:string, kind:string, distance:number, locked?:boolean}|null}
   */
  function pickAt(clientX, clientY, options = null) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    )
    camera.updateMatrixWorld()
    raycaster.setFromCamera(pointerNdc, camera)

    const unit = worldPerPixel()
    raycaster.params.Points.threshold = 9 * unit
    raycaster.params.Line.threshold = 7 * unit

    const sdfTargets = sdfPreviewState.visible === true ? [...sdfPreviewGroup.children] : []
    const targetObjects =
      curveBatch?.built === null || curveBatch?.built === undefined
        ? [...pickables, ...sdfTargets]
        : [...pickables, ...curveBatch.built.pickables, ...sdfTargets]
    const intersections = raycaster.intersectObjects(targetObjects, false)
    // `intersections` 已按距离由近到远排序；锁定对象就地打标，由
    // `pickAllowedKinds` 与无过滤时同一份规则处理（跳过 + 兜底提示）。
    const hits = []
    for (const intersection of intersections) {
      const hit = resolveBatchIntersection(intersection)
      if (hit === null) continue
      hits.push(lockedIds.has(hit.id) ? { ...hit, locked: true } : hit)
    }
    return pickAllowedKinds(hits, options?.kinds ?? null)
  }

  /**
   * 网格面拾取（P200 子对象模式）：返回 `{id, kind:'mesh', triangleIndex}`。
   *
   * 与 `pickAt` 分开是刻意的：`pickAt` 按「点 > 线 > 面 > 网格」优先级回答
   * “用户点到哪个对象”，而子对象模式只关心**网格三角面**——鼠标底下同时有
   * 一条曲线和网格时，子对象模式仍应命中网格面。
   *
   * `triangleIndex` 是 three Raycaster 在 indexed BufferGeometry 上返回的
   * `faceIndex`（三角形序号）；命令层再用 `meshFaceFromTriangle` 映射面号。
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {string} [objectId] 只在这个对象上找（再点同一对象换面时用）
   */
  function pickMeshFaceAt(clientX, clientY, objectId) {
    const hit = intersectMeshAt(clientX, clientY, objectId)
    if (hit === null) return null
    return {
      id: hit.id,
      kind: 'mesh',
      triangleIndex: hit.triangleIndex,
      distance: hit.distance,
    }
  }

  /**
   * 子对象模式的网格射线命中：返回最近一个未锁定网格的三角形与交点。
   *
   * 顶点/边拾取都需要“鼠标底下网格表面的点”，面拾取只需要 triangleIndex；
   * 三档共用这一份 raycast，避免阈值/锁定判断各写一遍。
   *
   * @returns {{id:string, triangleIndex:number, point:number[],
   *   distance:number, rect:object}|null}
   */
  function intersectMeshAt(clientX, clientY, objectId, geoKinds = ['mesh']) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    )
    camera.updateMatrixWorld()
    raycaster.setFromCamera(pointerNdc, camera)
    // 子对象拾取不借用点/线的屏幕阈值：阈值会把附近的线也算成命中。
    raycaster.params.Points.threshold = 0
    raycaster.params.Line.threshold = 0
    const filterId = typeof objectId === 'string' && objectId !== '' ? objectId : null
    const intersections = raycaster.intersectObjects(pickables, false)
    for (const intersection of intersections) {
      const { geoId, geoKind } = intersection.object?.userData ?? {}
      if (typeof geoKind !== 'string' || !geoKinds.includes(geoKind)) continue
      if (typeof geoId !== 'string') continue
      // 锁定/隐藏对象不参与子对象选择（隐藏对象不会出现在 pickables 里）。
      if (lockedIds.has(geoId)) continue
      if (filterId !== null && geoId !== filterId) continue
      const triangleIndex =
        Number.isInteger(intersection.faceIndex) && intersection.faceIndex >= 0
          ? intersection.faceIndex
          : 0
      const point = intersection.point
      return {
        id: geoId,
        triangleIndex,
        point: [point.x, point.y, point.z],
        distance: intersection.distance,
        rect,
      }
    }
    return null
  }

  /**
   * 多重曲面边拾取（P261）：对文档里的**内核边折线**做屏幕距离判定。
   *
   * 不用网格三角边：B-Rep 边在低 LOD 下的折线更准（曲线边不会被三角剖分切成
   * 锯齿），而且边选择本来就是对内核边（Extract/属性）操作。10 px 收口与网格
   * 边一致。
   */
  function pickPolySurfaceEdgeAt(clientX, clientY, objectId) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const pointerX = clientX - rect.left
    const pointerY = clientY - rect.top
    const filterId = typeof objectId === 'string' && objectId !== '' ? objectId : null
    let best = null
    for (const [id, poly] of polySurfaceGeometryById) {
      if (filterId !== null && id !== filterId) continue
      if (lockedIds.has(id)) continue
      const edges = Array.isArray(poly.edges) ? poly.edges : []
      for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
        const points = edges[edgeIndex]?.points
        if (!Array.isArray(points) || points.length < 6) continue
        const screens = []
        for (let index = 0; index * 3 + 2 < points.length; index += 1) {
          screens.push(
            projectPointToScreen(
              [points[index * 3], points[index * 3 + 1], points[index * 3 + 2]],
              matrix.elements,
              rect.width,
              rect.height,
            ),
          )
        }
        for (let index = 1; index < screens.length; index += 1) {
          const a = screens[index - 1]
          const b = screens[index]
          if (a === null || b === null) continue
          const dx = b.x - a.x
          const dy = b.y - a.y
          const lengthSquared = dx * dx + dy * dy
          let t = 0
          if (lengthSquared > 1e-9) {
            t = ((pointerX - a.x) * dx + (pointerY - a.y) * dy) / lengthSquared
            t = Math.max(0, Math.min(1, t))
          }
          const screenDistance = Math.hypot(a.x + dx * t - pointerX, a.y + dy * t - pointerY)
          if (screenDistance > MESH_SUB_EDGE_PICK_RADIUS_PX) continue
          if (best !== null && screenDistance >= best.screenDistance) continue
          const from = [
            points[(index - 1) * 3],
            points[(index - 1) * 3 + 1],
            points[(index - 1) * 3 + 2],
          ]
          const to = [points[index * 3], points[index * 3 + 1], points[index * 3 + 2]]
          const point = [
            from[0] + (to[0] - from[0]) * t,
            from[1] + (to[1] - from[1]) * t,
            from[2] + (to[2] - from[2]) * t,
          ]
          best = {
            id,
            edgeIndex,
            point,
            screenDistance,
            distance: camera.position.distanceTo(new THREE.Vector3(...point)),
          }
        }
      }
    }
    if (best === null) return null
    return {
      id: best.id,
      kind: 'polysurface',
      subMode: 'edge',
      edgeIndex: best.edgeIndex,
      point: [...best.point],
      screenDistance: best.screenDistance,
      distance: best.distance,
    }
  }

  /** 三角形序号 → 多重曲面 B-Rep 面号（用文档保存的逐面 triangleCount 区间）。 */
  function polyFaceIndexAtTriangle(poly, triangleIndex) {
    if (!Number.isInteger(triangleIndex) || triangleIndex < 0) return null
    const faces = Array.isArray(poly?.faces) ? poly.faces : []
    for (let index = 0; index < faces.length; index += 1) {
      const face = faces[index]
      const start = face?.triangleStart
      const end = face?.triangleEnd
      if (!Number.isInteger(start) || !Number.isInteger(end)) continue
      if (triangleIndex >= start && triangleIndex < end) return index
    }
    return null
  }

  /**
   * 多重曲面面拾取（P261）：Raycaster 命中的三角形 → B-Rep 面号。
   *
   * 面/三角形映射不可用（P259 旧对象没有 triangleCount）时返回 null，由命令层
   * 提示“请重新生成多重曲面”，不把三角形序号冒充面号。
   */
  function pickPolySurfaceFaceAt(clientX, clientY, objectId) {
    const hit = intersectMeshAt(clientX, clientY, objectId, ['polysurface'])
    if (hit === null) return null
    const poly = polySurfaceGeometryById.get(hit.id)
    if (poly === undefined) return null
    const faceIndex = polyFaceIndexAtTriangle(poly, hit.triangleIndex)
    if (faceIndex === null) return null
    return {
      id: hit.id,
      kind: 'polysurface',
      subMode: 'face',
      faceIndex,
      triangleIndex: hit.triangleIndex,
      point: [...hit.point],
      distance: hit.distance,
    }
  }

  /** 多重曲面子对象拾取入口（P261：面/边；顶点不在 P2 能力内）。 */
  function pickPolySurfaceSubObjectAt(clientX, clientY, kind, objectId) {
    if (kind === 'edge') return pickPolySurfaceEdgeAt(clientX, clientY, objectId)
    if (kind === 'face') return pickPolySurfaceFaceAt(clientX, clientY, objectId)
    return null
  }

  /** 世界点 → 画布内 CSS 坐标；相机后方返回 null。 */
  function screenOfPoint(point) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    return projectPointToScreen(point, matrix.elements, rect.width, rect.height)
  }
  /**
   * 最近顶点拾取（P240）：先取鼠标下网格表面的交点，再找 3D 最近顶点，最后
   * 用**屏幕像素距离**收口（阈值 12 px）——3D 最近不代表屏幕最近（透视/重叠）。
   */
  function pickMeshVertexAt(clientX, clientY, objectId) {
    const hit = intersectMeshAt(clientX, clientY, objectId)
    if (hit === null) return null
    const record = meshGeometryById.get(hit.id)
    if (record === undefined) return null
    const pointerX = clientX - hit.rect.left
    const pointerY = clientY - hit.rect.top
    const candidates = []
    // 命中三角形自己的三个顶点优先：鼠标下的可见顶点就在这三个里，
    // 避免点到被遮挡的背面顶点（3D 最近 ≠ 屏幕最近）。
    const start = hit.triangleIndex * 3
    for (let offset = 0; offset < 3; offset += 1) {
      const vertexIndex = record.indices[start + offset]
      if (!Number.isInteger(vertexIndex) || vertexIndex < 0) continue
      const point = meshVertexPosition(record.positions, vertexIndex)
      if (point !== null) candidates.push({ vertexIndex, point })
    }
    if (candidates.length === 0) {
      const nearest = nearestMeshVertex(record.positions, hit.point)
      if (nearest !== null) candidates.push(nearest)
    }
    let best = null
    for (const candidate of candidates) {
      const screen = screenOfPoint(candidate.point)
      if (screen === null) continue
      const screenDistance = Math.hypot(screen.x - pointerX, screen.y - pointerY)
      if (screenDistance > MESH_SUB_PICK_RADIUS_PX) continue
      if (best === null || screenDistance < best.screenDistance) {
        best = { ...candidate, screenDistance }
      }
    }
    if (best === null) return null
    return {
      id: hit.id,
      kind: 'mesh',
      subMode: 'vertex',
      vertexIndex: best.vertexIndex,
      point: [...best.point],
      screenDistance: best.screenDistance,
      distance: hit.distance,
    }
  }

  /**
   * 最近边拾取（P240）：对全部去重边做点到线段距离，取最近一条，再用最近点
   * 的**屏幕像素距离**收口（阈值 10 px）。
   */
  function pickMeshEdgeAt(clientX, clientY, objectId) {
    const hit = intersectMeshAt(clientX, clientY, objectId)
    if (hit === null) return null
    const record = meshGeometryById.get(hit.id)
    if (record === undefined) return null
    const pointerX = clientX - hit.rect.left
    const pointerY = clientY - hit.rect.top
    const start = hit.triangleIndex * 3
    const triangleEdges = []
    const polyData = record.polyData ?? null
    // 命中三角形的三条边优先：若有多边形拓扑则过滤掉内部三角化对角线。
    for (let offset = 0; offset < 3; offset += 1) {
      const a = record.indices[start + offset]
      const b = record.indices[start + ((offset + 1) % 3)]
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue
      let edgeIndex = undefined
      if (polyData !== null) {
        const polyEdge = polyEdgeByVertices(polyData, a, b)
        if (polyEdge === null) continue
        edgeIndex = polyEdge.index
      }
      const pa = meshVertexPosition(record.positions, a)
      const pb = meshVertexPosition(record.positions, b)
      if (pa === null || pb === null) continue
      triangleEdges.push({ edgeIndex, vertexA: a, vertexB: b, pa, pb })
    }
    let best = null
    const consider = (edge) => {
      const closest = closestPointOnSegment(hit.point, edge.pa, edge.pb)
      if (closest === null) return
      const screen = screenOfPoint(closest)
      if (screen === null) return
      const screenDistance = Math.hypot(screen.x - pointerX, screen.y - pointerY)
      if (screenDistance > MESH_SUB_EDGE_PICK_RADIUS_PX) return
      if (best === null || screenDistance < best.screenDistance) {
        best = { edge, point: closest, screenDistance }
      }
    }
    for (const edge of triangleEdges) consider(edge)
    if (best === null) {
      // 邻近边都不在阈值内：多边形网格只在真实 polyEdges 里找最近边，绝不选到对角线。
      const fallbackEdges =
        polyData !== null
          ? polyData.polyEdges
          : record.topology?.edges ?? []
      let nearest = null
      let bestDistSq = Infinity
      for (const edge of fallbackEdges) {
        const ends = meshEdgePositions(record.positions, edge)
        if (ends === null) continue
        const closest = closestPointOnSegment(hit.point, ends.a, ends.b)
        if (closest === null) continue
        const dx = closest[0] - hit.point[0]
        const dy = closest[1] - hit.point[1]
        const dz = closest[2] - hit.point[2]
        const dSq = dx * dx + dy * dy + dz * dz
        if (dSq < bestDistSq) {
          bestDistSq = dSq
          nearest = { edge, ends }
        }
      }
      if (nearest === null) return null
      consider({
        edgeIndex: nearest.edge.index,
        vertexA: nearest.edge.a,
        vertexB: nearest.edge.b,
        pa: nearest.ends.a,
        pb: nearest.ends.b,
      })
    }
    if (best === null) return null
    const edgeIndex =
      best.edge.edgeIndex ??
      (polyData !== null
        ? polyEdgeByVertices(polyData, best.edge.vertexA, best.edge.vertexB)?.index
        : topologyEdgeIndex(record.topology, best.edge.vertexA, best.edge.vertexB))
    return {
      id: hit.id,
      kind: 'mesh',
      subMode: 'edge',
      ...(Number.isInteger(edgeIndex) ? { edgeIndex } : {}),
      vertexA: best.edge.vertexA,
      vertexB: best.edge.vertexB,
      point: [...best.point],
      screenDistance: best.screenDistance,
      distance: hit.distance,
    }
  }

  /** 统一子对象拾取入口（顶点/边/面）；未知 kind 返回 null。 */
  function pickMeshSubObjectAt(clientX, clientY, kind, objectId) {
    if (kind === 'vertex') return pickMeshVertexAt(clientX, clientY, objectId)
    if (kind === 'edge') return pickMeshEdgeAt(clientX, clientY, objectId)
    if (kind === 'face') {
      const hit = intersectMeshAt(clientX, clientY, objectId)
      if (hit === null) return null
      const record = meshGeometryById.get(hit.id)
      const mapped = record?.faceOfTriangle?.[hit.triangleIndex]
      const faceIndex = Number.isInteger(mapped) ? mapped : hit.triangleIndex
      return {
        id: hit.id,
        kind: 'mesh',
        subMode: 'face',
        faceIndex,
        triangleIndex: hit.triangleIndex,
        point: [...hit.point],
        distance: hit.distance,
      }
    }
    return null
  }

  /**
   * 子对象框选（P240）：用当前相机跑 `selectMeshSubObjectsInRect`，再交给命令层
   * 的 `onSubObjectBoxSelect` 写入子对象状态。
   *
   * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} drag 页面坐标
   * @param {'vertex'|'edge'|'face'} kind
   * @param {{additive?:boolean, append?:boolean}} [modifiers]
   */
  function subObjectBoxSelect(drag, kind, modifiers = {}) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      return { ok: false, selections: [], mode: 'window', rect: null }
    }
    if (drag === null || typeof drag !== 'object') {
      return { ok: false, selections: [], mode: 'window', rect: null }
    }
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const local = (point) => ({
      x: (point?.x ?? 0) - rect.left,
      y: (point?.y ?? 0) - rect.top,
    })
    const document = session.getState().document
    const meshResult = selectMeshSubObjectsInRect(
      document,
      matrix.elements,
      rect.width,
      rect.height,
      { start: local(drag.start), end: local(drag.end) },
      kind,
    )
    // P261：同名操作同时覆盖多重曲面的面/边；两类子对象在同一个框选结果里，
    // 命令层按 kind 各自校验（网格命令不会接受 poly-face，反之亦然）。
    const polyResult = selectPolySurfaceSubObjectsInRect(
      document,
      matrix.elements,
      rect.width,
      rect.height,
      { start: local(drag.start), end: local(drag.end) },
      kind,
    )
    const seen = new Set()
    const selections = []
    for (const selection of [...meshResult.selections, ...polyResult.selections]) {
      const key = subSelectionKey(selection)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      selections.push(selection)
    }
    const objectIds = [...new Set([...meshResult.objectIds, ...polyResult.objectIds])]
    const result = {
      selections,
      objectIds,
      mode: meshResult.mode === 'crossing' ? 'crossing' : 'window',
      rect: meshResult.rect ?? polyResult.rect,
    }
    const handled = options.onSubObjectBoxSelect?.(
      result.selections,
      modifiers,
      result.mode,
      result,
    )
    return {
      ok: true,
      ...result,
      selections: Array.isArray(handled?.selections)
        ? handled.selections
        : result.selections,
      count: Array.isArray(handled?.selections)
        ? handled.selections.length
        : result.selections.length,
    }
  }

  /** 对象中心投影到**页面 CSS 坐标**（调试钩子/验收脚本用）。 */
  function project(id) {
    const document = session.getState().document
    const center = objectCenter(document, id)
    if (center === null) return null
    const rect = element.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : element.clientWidth
    const height = rect.height > 0 ? rect.height : element.clientHeight
    if (!(width > 0) || !(height > 0)) return null
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    const projected = projectPointToScreen(center, matrix.elements, width, height)
    if (projected === null) return null
    return { x: rect.left + projected.x, y: rect.top + projected.y }
  }

  /**
   * 屏幕点 → **当前工作平面**交点（三点设置工作平面用）。
   *
   * 与捕捉无关：命令层要求“没点中已有点时，用光标射线与本平面求交”，
   * 不能依赖捕捉开关/类型，否则关掉网格捕捉就没法在空白处点任意点。
   *
   * @param {number} clientX
   * @param {number} clientY
   * @returns {{point:[number,number,number], u:number, v:number, distance:number}|null}
   */
  function pickCPlanePoint(clientX, clientY) {
    const ray = pointerRay(clientX, clientY)
    if (ray === null) return null
    const hit = pickRayToCPlane(cplane, ray)
    if (hit === null) return null
    return {
      point: [...hit.point],
      u: hit.u,
      v: hit.v,
      distance: hit.distance,
    }
  }

  function setPicking(on) {
    element.classList.toggle('bio-cad3d-picking', on === true)
  }

  /* ── 交互式绘制（P236）：橡皮筋预览 + 绘制态 ──────────────────── */

  /** 释放预览组的几何/材质；预览每帧重画，不能把旧 BufferGeometry 留在显存里。 */
  function disposeDrawPreviewObjects() {
    for (const child of [...drawPreviewGroup.children]) {
      drawPreviewGroup.remove(child)
      child.geometry?.dispose?.()
      const material = child.material
      if (Array.isArray(material)) {
        for (const entry of material) entry?.dispose?.()
      } else {
        material?.dispose?.()
      }
    }
  }

  /** 释放 SDF 预览的几何/材质；不动会话状态。 */
  function disposeSdfPreviewObjects() {
    for (const child of [...sdfPreviewGroup.children]) {
      sdfPreviewGroup.remove(child)
      child.geometry?.dispose?.()
      const material = child.material
      if (Array.isArray(material)) {
        for (const entry of material) entry?.dispose?.()
      } else {
        material?.dispose?.()
      }
    }
  }

  /**
   * 设置/清除 SDF 网格预览。
   *
   * 输入是会话里的 `{mesh:{positions,indices,normals?}, objectId, info}`；这里
   * 只做 three 的包装，不校验语义（会话已把坏响应挡在 `sdf-invalid-response`）。
   * 没有法线时 `computeVertexNormals()` 兜底，保证光照下有体积感。
   *
   * @param {{objectId?:string, mesh?:{positions:Float32Array|number[], indices:Uint32Array|number[], normals?:Float32Array|number[]}, info?:object}|null} preview
   * @param {string|null} [selectedId] SDF 会话当前选中的对象（换高亮色用）
   */
  function setSdfPreview(preview, selectedId = null) {
    sdfPreviewSelected = typeof selectedId === 'string' && selectedId !== '' ? selectedId : null
    // 同一份预览只是选择变化：不动几何/材质，只换一个颜色（SDF 树可能很大）。
    if (
      preview !== null &&
      preview !== undefined &&
      typeof preview === 'object' &&
      preview === sdfPreviewSource &&
      sdfPreviewGroup.children.length > 0
    ) {
      for (const child of sdfPreviewGroup.children) {
        const material = child.material
        if (material?.color?.setHex !== undefined) {
          material.color.setHex(
            sdfPreviewSelected === sdfPreviewState.objectId ? colors.selected : colors.control,
          )
        }
      }
      view.requestRender?.()
      return sdfPreviewInfo()
    }
    disposeSdfPreviewObjects()
    if (preview === null || typeof preview !== 'object') {
      sdfPreviewState = { visible: false, objectId: null, triangleCount: 0, vertexCount: 0 }
      sdfPreviewSource = null
      sdfPreviewBounds = null
      view.requestRender?.()
      return sdfPreviewInfo()
    }
    sdfPreviewSource = preview
    const mesh = preview.mesh
    if (mesh === null || typeof mesh !== 'object') {
      sdfPreviewState = { visible: false, objectId: null, triangleCount: 0, vertexCount: 0 }
      sdfPreviewSource = null
      sdfPreviewBounds = null
      view.requestRender?.()
      return sdfPreviewInfo()
    }
    const positionSource = mesh.positions
    const indexSource = mesh.indices
    const positionsOk =
      positionSource instanceof Float32Array || Array.isArray(positionSource)
    const indicesOk = indexSource instanceof Uint32Array || Array.isArray(indexSource)
    if (!positionsOk || !indicesOk) {
      sdfPreviewState = { visible: false, objectId: null, triangleCount: 0, vertexCount: 0 }
      sdfPreviewSource = null
      sdfPreviewBounds = null
      view.requestRender?.()
      return sdfPreviewInfo()
    }
    const positions = positionSource instanceof Float32Array ? positionSource : Float32Array.from(positionSource)
    const indices = indexSource instanceof Uint32Array ? indexSource : Uint32Array.from(indexSource)
    if (positions.length < 9 || indices.length < 3) {
      sdfPreviewState = { visible: false, objectId: null, triangleCount: 0, vertexCount: 0 }
      sdfPreviewSource = null
      sdfPreviewBounds = null
      view.requestRender?.()
      return sdfPreviewInfo()
    }
    try {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      const normalSource = mesh.normals
      if (
        normalSource !== undefined &&
        (normalSource instanceof Float32Array ||
          (Array.isArray(normalSource) && normalSource.length === positions.length))
      ) {
        geometry.setAttribute(
          'normal',
          new THREE.BufferAttribute(
            normalSource instanceof Float32Array ? normalSource : Float32Array.from(normalSource),
            3,
          ),
        )
      } else {
        geometry.computeVertexNormals()
      }
      geometry.setIndex(new THREE.BufferAttribute(indices, 1))
      const objectId = typeof preview.objectId === 'string' ? preview.objectId : null
      const material = new THREE.MeshStandardMaterial({
        color: sdfPreviewSelected !== null && sdfPreviewSelected === objectId
          ? colors.selected
          : colors.control,
        metalness: 0.05,
        roughness: 0.65,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const meshObject = new THREE.Mesh(geometry, material)
      meshObject.name = 'bio-sdf-preview-mesh'
      meshObject.renderOrder = 4
      meshObject.userData.bioSdfPreview = true
      meshObject.userData.bioSdfObjectId = objectId
      sdfPreviewGroup.add(meshObject)
      // 预览网格也参与“缩放全图”：否则在别的视图建 SDF，用户按 fit 也找不到它。
      let minX = Infinity
      let minY = Infinity
      let minZ = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      let maxZ = -Infinity
      for (let index = 0; index + 2 < positions.length; index += 3) {
        const x = positions[index]
        const y = positions[index + 1]
        const z = positions[index + 2]
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (z < minZ) minZ = z
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
        if (z > maxZ) maxZ = z
      }
      sdfPreviewBounds = Number.isFinite(minX)
        ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
        : null
      sdfPreviewState = {
        visible: true,
        objectId: typeof preview.objectId === 'string' ? preview.objectId : null,
        triangleCount: indices.length / 3,
        vertexCount: positions.length / 3,
      }
    } catch {
      // 坏几何/WebGL 上下文丢失：清空预览，不让一次渲染问题拖垮视口。
      disposeSdfPreviewObjects()
      sdfPreviewState = { visible: false, objectId: null, triangleCount: 0, vertexCount: 0 }
      sdfPreviewSource = null
      sdfPreviewBounds = null
    }
    view.requestRender?.()
    return sdfPreviewInfo()
  }

  /** 预览状态（验收/调试：证明网格真的进了渲染层，而不只是会话里有数据）。 */
  function sdfPreviewInfo() {
    return {
      visible: sdfPreviewState.visible === true,
      objectId: sdfPreviewState.objectId,
      selected: sdfPreviewSelected !== null && sdfPreviewSelected === sdfPreviewState.objectId,
      triangleCount: sdfPreviewState.triangleCount,
      vertexCount: sdfPreviewState.vertexCount,
      objectCount: sdfPreviewGroup.children.length,
      // P312：Gumball 外部目标/框选要世界包围盒；没有预览时为 null。
      bounds:
        sdfPreviewBounds === null
          ? null
          : { min: [...sdfPreviewBounds.min], max: [...sdfPreviewBounds.max] },
    }
  }

  /** 释放网格编辑预览的几何/材质；不动会话状态。 */
  function disposeMeshEditPreviewObjects() {
    for (const child of [...meshEditPreviewGroup.children]) {
      meshEditPreviewGroup.remove(child)
      child.geometry?.dispose?.()
      const material = child.material
      if (Array.isArray(material)) {
        for (const entry of material) entry?.dispose?.()
      } else {
        material?.dispose?.()
      }
    }
  }

  /**
   * 设置/清除网格编辑预览。
   *
   * 输入是会话待应用预览的 `{objectId, op, mesh:{positions,indices,normals?}}`；
   * 这里只做 three 包装，不校验语义（会话已把坏响应挡在 `mesh-invalid-response`）。
   * 没有法线时 `computeVertexNormals()` 兜底。
   *
   * @param {{objectId?:string, op?:string, mesh?:{positions:Float32Array|number[],
   *   indices:Uint32Array|number[]|number[], normals?:Float32Array|number[]}}|null} preview
   */
  /** 预览网格输入规范化：只接受 positions/indices（可选 normals）数组。 */
  function previewMeshGeometry(mesh) {
    if (mesh === null || typeof mesh !== 'object') return null
    const positionSource = mesh.positions
    const indexSource = mesh.indices
    if (
      !(positionSource instanceof Float32Array || Array.isArray(positionSource)) ||
      !(indexSource instanceof Uint32Array || Array.isArray(indexSource))
    ) {
      return null
    }
    const positions =
      positionSource instanceof Float32Array ? positionSource : Float32Array.from(positionSource)
    const indices =
      indexSource instanceof Uint32Array ? indexSource : Uint32Array.from(indexSource)
    if (positions.length < 9 || indices.length < 3) return null
    return { positions, indices, normals: mesh.normals }
  }

  /** 把一份预览网格加进预览层；坏几何跳过（不能让一份坏 parts 清空整层）。 */
  function addMeshEditPreviewObject(mesh) {
    const geometryData = previewMeshGeometry(mesh)
    if (geometryData === null) return null
    try {
      const { positions, indices, normals } = geometryData
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      if (
        normals !== undefined &&
        (normals instanceof Float32Array ||
          (Array.isArray(normals) && normals.length === positions.length))
      ) {
        geometry.setAttribute(
          'normal',
          new THREE.BufferAttribute(
            normals instanceof Float32Array ? normals : Float32Array.from(normals),
            3,
          ),
        )
      } else {
        geometry.computeVertexNormals()
      }
      geometry.setIndex(new THREE.BufferAttribute(indices, 1))
      const material = new THREE.MeshStandardMaterial({
        color: colors.selected,
        metalness: 0.05,
        roughness: 0.6,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const meshObject = new THREE.Mesh(geometry, material)
      meshObject.name = 'bio-mesh-edit-preview-mesh'
      meshObject.renderOrder = 4
      meshObject.userData.bioMeshEditPreview = true
      meshEditPreviewGroup.add(meshObject)
      return { triangleCount: indices.length / 3, vertexCount: positions.length / 3 }
    } catch {
      return null
    }
  }

  function setMeshEditPreview(preview) {
    disposeMeshEditPreviewObjects()
    if (preview === null || typeof preview !== 'object') {
      meshEditPreviewState = {
        visible: false,
        objectId: null,
        op: null,
        triangleCount: 0,
        vertexCount: 0,
        partCount: 0,
      }
      view.requestRender?.()
      return meshEditPreviewInfo()
    }
    // M3/P250：切割的结果是两份网格（preview.parts → meshes），合并/编辑仍是
    // 一份。数组形式统一按 parts 逐个画；单份输入保持 mesh 以兼容旧调用。
    const list = Array.isArray(preview.meshes)
      ? preview.meshes
      : [preview.mesh]
    let triangleCount = 0
    let vertexCount = 0
    let partCount = 0
    for (const mesh of list) {
      const added = addMeshEditPreviewObject(mesh)
      if (added === null) continue
      triangleCount += added.triangleCount
      vertexCount += added.vertexCount
      partCount += 1
    }
    meshEditPreviewState = {
      visible: partCount > 0,
      objectId: typeof preview.objectId === 'string' ? preview.objectId : null,
      op: typeof preview.op === 'string' ? preview.op : null,
      triangleCount,
      vertexCount,
      partCount,
    }
    view.requestRender?.()
    return meshEditPreviewInfo()
  }

  /** 网格编辑预览状态（验收/调试：证明结果真的进了渲染层）。 */
  function meshEditPreviewInfo() {
    return {
      visible: meshEditPreviewState.visible === true,
      objectId: meshEditPreviewState.objectId,
      op: meshEditPreviewState.op,
      triangleCount: meshEditPreviewState.triangleCount,
      vertexCount: meshEditPreviewState.vertexCount,
      partCount: meshEditPreviewState.partCount ?? 0,
      objectCount: meshEditPreviewGroup.children.length,
    }
  }

  /** 释放曲面预览的几何/材质；不动命令会话状态。 */
  function disposeSurfacePreviewObjects() {
    for (const child of [...surfacePreviewGroup.children]) {
      surfacePreviewGroup.remove(child)
      child.geometry?.dispose?.()
      const material = child.material
      if (Array.isArray(material)) {
        for (const entry of material) entry?.dispose?.()
      } else {
        material?.dispose?.()
      }
    }
  }

  /**
   * 设置/清除曲面命令预览（P289）。
   *
   * 输入是会话里的 `{kind, mesh:{positions,indices,normals?}}`；这里只做 three
   * 包装，不校验曲面语义（spec/内核错误已由会话挡在提示行）。没有法线时
   * `computeVertexNormals()` 兜底。半透明 accent 色与文档曲面区分：用户看到
   * 的是“还没写进文档的预览”，不是已存在的对象。
   *
   * @param {{kind?:string, mesh?:{positions:Float32Array|number[],
   *   indices:Uint32Array|number[], normals?:Float32Array|number[]}}|null} preview
   */
  function setSurfacePreview(preview) {
    disposeSurfacePreviewObjects()
    const empty = { visible: false, kind: null, triangleCount: 0, vertexCount: 0 }
    if (preview === null || typeof preview !== 'object') {
      surfacePreviewState = empty
      view.requestRender?.()
      return surfacePreviewInfo()
    }
    const geometryData = previewMeshGeometry(preview.mesh)
    if (geometryData === null) {
      surfacePreviewState = empty
      view.requestRender?.()
      return surfacePreviewInfo()
    }
    try {
      const { positions, indices, normals } = geometryData
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      if (
        normals !== undefined &&
        (normals instanceof Float32Array ||
          (Array.isArray(normals) && normals.length === positions.length))
      ) {
        geometry.setAttribute(
          'normal',
          new THREE.BufferAttribute(
            normals instanceof Float32Array ? normals : Float32Array.from(normals),
            3,
          ),
        )
      } else {
        geometry.computeVertexNormals()
      }
      geometry.setIndex(new THREE.BufferAttribute(indices, 1))
      const material = new THREE.MeshStandardMaterial({
        color: colors.surface,
        metalness: 0.05,
        roughness: 0.6,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      const meshObject = new THREE.Mesh(geometry, material)
      meshObject.name = 'bio-surface-preview-mesh'
      meshObject.renderOrder = 4
      meshObject.userData.bioSurfacePreview = true
      surfacePreviewGroup.add(meshObject)
      surfacePreviewState = {
        visible: true,
        kind: typeof preview.kind === 'string' ? preview.kind : null,
        triangleCount: indices.length / 3,
        vertexCount: positions.length / 3,
      }
    } catch {
      disposeSurfacePreviewObjects()
      surfacePreviewState = empty
    }
    view.requestRender?.()
    return surfacePreviewInfo()
  }

  /** 曲面预览状态（验收/调试：证明预览网格真的进了渲染层）。 */
  function surfacePreviewInfo() {
    return {
      visible: surfacePreviewState.visible === true,
      kind: surfacePreviewState.kind,
      triangleCount: surfacePreviewState.triangleCount,
      vertexCount: surfacePreviewState.vertexCount,
      objectCount: surfacePreviewGroup.children.length,
    }
  }

  /**
   * 设置/清除绘制预览（世界坐标点列）。
   *
   * 只画 `THREE.Line` + 顶点标记：线宽在 WebGL 里不可靠，用颜色/透明度与文档
   * 曲线区分；`depthTest:false` 让橡皮筋不会被已有曲面挡住（CAD 里预览必须
   * 始终可见）。真实几何仍只在提交时写文档。
   *
   * @param {{points?:unknown[], closed?:unknown, mode?:unknown, cursor?:unknown}|null} preview
   */
  function setDrawPreview(preview) {
    disposeDrawPreviewObjects()
    if (preview === null || typeof preview !== 'object') {
      drawPreviewState = {
        visible: false,
        points: [],
        path: [],
        closed: false,
        mode: null,
        cursor: null,
      }
      view.requestRender?.()
      return null
    }
    // `points` 是标记（已取点 + 光标），`path` 是实际曲线采样折线：圆/椭圆/
    // 弧/样条/NURBS 不能把标记直接用直线连起来，否则预览形状是错的（P267）。
    const markerSource = Array.isArray(preview.points) ? preview.points : []
    const pathSource = Array.isArray(preview.path) ? preview.path : markerSource
    const points = []
    for (const point of markerSource) {
      if (!isPoint3(point)) continue
      points.push([point[0], point[1], point[2]])
    }
    const path = []
    for (const point of pathSource) {
      if (!isPoint3(point)) continue
      path.push([point[0], point[1], point[2]])
    }
    // P298：曲线修剪会把一条曲线拆成多段，预览需要多条互不相连的折线；
    // `paths` 为空时退回单条 `path`，旧调用方语义不变。
    const pathList = []
    if (Array.isArray(preview.paths)) {
      for (const candidate of preview.paths) {
        if (!Array.isArray(candidate)) continue
        const row = []
        for (const point of candidate) {
          if (!isPoint3(point)) continue
          row.push([point[0], point[1], point[2]])
        }
        if (row.length >= 2) pathList.push(row)
      }
    }
    if (pathList.length === 0 && path.length >= 2) pathList.push(path)
    // 空预览的判定要同时看 points 与 paths：只给 paths（修剪保留段）的预览
    // 不能被“points/path 都空”提前清掉（实测会静默无预览）。
    if (points.length === 0 && pathList.length === 0) {
      drawPreviewState = {
        visible: false,
        points: [],
        path: [],
        paths: [],
        closed: false,
        mode: null,
        cursor: null,
      }
      view.requestRender?.()
      return null
    }
    const closed = preview.closed === true && path.length >= 2
    for (const row of pathList) {
      const linePoints = row.map((point) => new THREE.Vector3(point[0], point[1], point[2]))
      const isClosed = closed && row === path
      if (isClosed) linePoints.push(linePoints[0].clone())
      const geometry = new THREE.BufferGeometry().setFromPoints(linePoints)
      const material = new THREE.LineBasicMaterial({
        color: colors.selected,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      })
      const line = new THREE.Line(geometry, material)
      line.renderOrder = 20
      line.userData.bioDrawPreview = true
      drawPreviewGroup.add(line)
    }
    if (points.length > 0) {
      const markerGeometry = new THREE.BufferGeometry().setFromPoints(
        points.map((point) => new THREE.Vector3(point[0], point[1], point[2])),
      )
      const markerMaterial = new THREE.PointsMaterial({
        color: colors.selected,
        size: 6,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        depthTest: false,
      })
      const markers = new THREE.Points(markerGeometry, markerMaterial)
      markers.renderOrder = 21
      markers.userData.bioDrawPreview = true
      drawPreviewGroup.add(markers)
    }
    drawPreviewState = {
      visible: true,
      points,
      path,
      paths: pathList,
      closed,
      mode: typeof preview.mode === 'string' ? preview.mode : null,
      cursor: isPoint3(preview.cursor) ? [...preview.cursor] : null,
    }
    view.requestRender?.()
    return drawPreviewInfo()
  }

  /** 预览状态（验收/调试：证明橡皮筋真的画出来了，而不只是状态机里有点）。 */
  function drawPreviewInfo() {
    return {
      visible: drawPreviewState.visible === true,
      points: drawPreviewState.points.map((point) => [...point]),
      path: Array.isArray(drawPreviewState.path)
        ? drawPreviewState.path.map((point) => [...point])
        : [],
      paths: Array.isArray(drawPreviewState.paths)
        ? drawPreviewState.paths.map((row) => row.map((point) => [...point]))
        : [],
      closed: drawPreviewState.closed === true,
      mode: drawPreviewState.mode,
      cursor:
        drawPreviewState.cursor === null ? null : [...drawPreviewState.cursor],
      objectCount: drawPreviewGroup.children.length,
    }
  }

  /** 绘制态开关：打开后 pointermove/pointerup 走 `onDrawMove` / `onDrawPick`。 */
  function setDrawActive(on) {
    drawActive = on === true
    if (!drawActive) hideSnap()
    view.requestRender?.()
    return drawActive
  }

  /* ── 对象捕捉（M7/P197）：全类型 + 半径/开关/单次 ────────────── */

  function hideSnap() {
    snapMarker.hidden = true
    lastSnap = null
  }

  /** 把捕捉标记画在页面坐标处；`label` 是具体类型（端点/交点/垂足/切点…）。 */
  function showSnap(pageX, pageY, label) {
    const parent = element.parentElement
    if (parent === null) return
    const parentRect = parent.getBoundingClientRect()
    snapLabelEl.textContent = label
    snapMarker.style.setProperty('--bio-snap-x', `${pageX - parentRect.left}px`)
    snapMarker.style.setProperty('--bio-snap-y', `${pageY - parentRect.top}px`)
    snapMarker.hidden = false
  }

  function snapViewProjection() {
    const rect = element.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : element.clientWidth
    const height = rect.height > 0 ? rect.height : element.clientHeight
    if (!(width > 0) || !(height > 0)) return null
    camera.updateMatrixWorld()
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    return { rect, width, height, matrix }
  }

  function isPoint3(value) {
    return (
      Array.isArray(value) &&
      value.length >= 3 &&
      Number.isFinite(value[0]) &&
      Number.isFinite(value[1]) &&
      Number.isFinite(value[2])
    )
  }

  /**
   * 垂足/切点的参考点：显式参数 → 命令层（命令起点/上一拾取）→ 视口最近一次
   * 点击捕捉到的点。没有参考点时只算不需要参考的类型。
   */
  function referencePointOf(explicit) {
    if (isPoint3(explicit)) return [...explicit]
    const fromCommand = options.snapReference?.()
    if (isPoint3(fromCommand)) return [...fromCommand]
    return snapReferencePoint === null ? null : [...snapReferencePoint]
  }

  /**
   * 更新捕捉标记并返回命中（`{type, point, objectId?, screen, distance}`）。
   *
   * 顺序：几何候选（当前类型开关 + 半径内，距离优先、0.5 px 内按类型优先级）→
   * 网格吸附（屏幕射线与**当前工作平面**求交后按 1 m / 0.1 m 取整）→ 无。
   * 捕捉关闭时直接隐藏；`reference` 是垂足/切点的参考点（命令起点/上一拾取）。
   */
  function updateSnapIndicator(clientX, clientY, reference) {
    const settings = options.snap?.get?.() ?? null
    const projection = snapViewProjection()
    if (
      settings === null ||
      settings.enabled !== true ||
      projection === null ||
      snapDocument === null
    ) {
      hideSnap()
      return null
    }
    const local = {
      x: clientX - projection.rect.left,
      y: clientY - projection.rect.top,
    }
    if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) {
      hideSnap()
      return null
    }
    const radius = snapRadius(settings.radiusPx)
    // 候选按当前指针/半径/类型/参考点重算：只对屏幕包围盒在半径内的对象算。
    snapCandidateList = snapCandidates(
      snapDocument,
      projection.matrix.elements,
      projection.width,
      projection.height,
      local,
      {
        radiusPx: radius,
        types: settings.types,
        reference: referencePointOf(reference),
      },
    )
    const hit = pickSnapCandidate(
      snapCandidateList,
      projection.matrix.elements,
      projection.width,
      projection.height,
      local,
      radius,
    )
    if (hit !== null) {
      lastSnap = { ...hit, label: snapLabel(hit.type) }
      showSnap(
        projection.rect.left + hit.screen.x,
        projection.rect.top + hit.screen.y,
        lastSnap.label,
      )
      return lastSnap
    }
    // 网格吸附：光标射线落到**当前工作平面**，按 1 m / 0.1 m 在 (u,v) 上取整
    // 再映射回世界——切到 Front/Right 时吸附点也落在竖起来的平面上，而不是
    // 永远吸世界 Z=0。网格类型被关闭时不再兜底。
    if (settings.types?.grid === false) {
      hideSnap()
      return null
    }
    const ray = pointerRay(clientX, clientY)
    const planeHit = ray === null ? null : pickRayToCPlane(cplane, ray)
    if (planeHit !== null) {
      const snapCoordinate = (value) => {
        const stepped = Math.round(value / settings.gridSize) * settings.gridSize
        return Object.is(stepped, -0) || Math.abs(stepped) < 1e-12
          ? 0
          : Number(stepped.toFixed(9))
      }
      const snapped = cplaneToWorld(
        cplane,
        snapCoordinate(planeHit.u),
        snapCoordinate(planeHit.v),
      )
      const screen =
        snapped === null
          ? null
          : projectPointToScreen(
              snapped,
              projection.matrix.elements,
              projection.width,
              projection.height,
            )
      if (snapped !== null && screen !== null) {
        lastSnap = {
          type: 'grid',
          label: snapLabel('grid'),
          point: snapped,
          screen,
          distance: Math.hypot(local.x - screen.x, local.y - screen.y),
        }
        showSnap(
          projection.rect.left + screen.x,
          projection.rect.top + screen.y,
          lastSnap.label,
        )
        return lastSnap
      }
    }
    hideSnap()
    return null
  }

  /** 捕捉调试：候选在屏幕上的位置与到指针的距离（验收/排查用）。 */
  function snapProbe(clientX, clientY) {
    const projection = snapViewProjection()
    if (projection === null || snapDocument === null) return null
    const local = { x: clientX - projection.rect.left, y: clientY - projection.rect.top }
    const settings = options.snap?.get?.() ?? null
    const radius = snapRadius(settings?.radiusPx)
    const candidates = snapCandidates(
      snapDocument,
      projection.matrix.elements,
      projection.width,
      projection.height,
      local,
      {
        radiusPx: radius,
        types: settings?.types,
        reference: referencePointOf(),
      },
    )
    return {
      local,
      radiusPx: radius,
      candidates: candidates.map((candidate) => {
        const screen = projectPointToScreen(
          candidate.point,
          projection.matrix.elements,
          projection.width,
          projection.height,
        )
        return {
          type: candidate.type,
          point: candidate.point,
          screen,
          page:
            screen === null
              ? null
              : {
                  x: projection.rect.left + screen.x,
                  y: projection.rect.top + screen.y,
                },
          distance:
            screen === null ? null : Math.hypot(local.x - screen.x, local.y - screen.y),
        }
      }),
    }
  }

  /** 捕捉状态（验收脚本断言开关/半径/类型/标记）。 */
  function snapInfo() {
    const settings = options.snap?.get?.() ?? null
    const rect = element.getBoundingClientRect()
    return {
      enabled: settings?.enabled === true,
      gridSize: settings?.gridSize ?? null,
      radiusPx: settings?.radiusPx ?? null,
      oneShot: settings?.oneShot === true,
      types: settings?.types ?? null,
      text: settings?.text ?? '捕捉：关',
      candidateCount: snapCandidateList.length,
      hit:
        lastSnap === null
          ? null
          : {
              type: lastSnap.type,
              label: lastSnap.label ?? snapLabel(lastSnap.type),
              point: [...lastSnap.point],
              objectId: lastSnap.objectId,
              page: {
                x: rect.left + lastSnap.screen.x,
                y: rect.top + lastSnap.screen.y,
              },
            },
    }
  }

  /** 世界坐标 → 页面 CSS 坐标（验收脚本定位候选点用，不依赖对象中心）。 */
  function projectPoint(point) {
    if (!isPoint3(point)) return null
    const projection = snapViewProjection()
    if (projection === null) return null
    const projected = projectPointToScreen(
      point,
      projection.matrix.elements,
      projection.width,
      projection.height,
    )
    if (projected === null) return null
    return { x: projection.rect.left + projected.x, y: projection.rect.top + projected.y }
  }

  /* ── 相机状态（P212 命名视图） ───────────────────────────── */

  function needFinite(value) {
    return typeof value === 'number' && Number.isFinite(value)
  }

  /**
   * 当前相机状态：命名视图只保存这一份快照（position/target/up/fov/zoom +
   * projection）。不做四舍五入——加载后的误差只应来自浮点序列化本身。
   */
  function cameraState() {
    const target = view.controls?.target
    return {
      position: camera.position.toArray(),
      target: target === undefined || target === null ? [0, 0, 0] : target.toArray(),
      up: camera.up.toArray(),
      fov: needFinite(camera.fov) ? camera.fov : 45,
      zoom: needFinite(camera.zoom) ? camera.zoom : 1,
      projection: camera.isOrthographicCamera === true ? 'orthographic' : 'perspective',
    }
  }

  /**
   * 应用一份相机状态（加载命名视图）：位置/目标/up/fov/zoom 全部恢复，
   * 再 `controls.update()` 让 OrbitControls 内部球坐标与相机一致。
   *
   * 对畸形输入返回 `{ok:false,message}` 而不是抛异常：存储层已经校验过一遍，
   * 这里是第二道闸门（调试钩子/旧快照都可能直接调）。
   */
  function setCameraState(state) {
    if (state === null || typeof state !== 'object') {
      return { ok: false, message: '相机状态无效：需要一个对象。' }
    }
    const position = isPoint3(state.position) ? state.position : null
    const target = isPoint3(state.target) ? state.target : null
    const up = isPoint3(state.up) ? state.up : null
    if (position === null || target === null) {
      return { ok: false, message: '相机状态不完整：需要 position / target 各 3 个有限数。' }
    }
    camera.position.set(position[0], position[1], position[2])
    if (up !== null && Math.hypot(up[0], up[1], up[2]) > 1e-9) {
      camera.up.set(up[0], up[1], up[2]).normalize()
    }
    const targetVector = new THREE.Vector3(target[0], target[1], target[2])
    if (view.controls?.target !== undefined && view.controls?.target !== null) {
      view.controls.target.copy(targetVector)
    }
    if (needFinite(state.fov) && state.fov > 1 && state.fov < 179) camera.fov = state.fov
    if (needFinite(state.zoom) && state.zoom > 0) camera.zoom = state.zoom
    camera.updateProjectionMatrix()
    camera.lookAt(targetVector)
    camera.updateMatrixWorld()
    view.controls?.update?.()
    view.requestRender?.()
    return { ok: true, camera: cameraState() }
  }

  /* ── 指针 / 键盘 ─────────────────────────────────────────── */

  /** 左键按下但还没变成拖拽：用来区分“点击选择”和“框选”。 */
  let down = null
  /** 框选拖拽状态（client 坐标；松开时按窗口/交叉模式计算命中的 id）。 */
  let boxDrag = null
  /** 控制点框选后的提示自动消失计时器。 */
  let boxHintTimer = null

  function isPicking() {
    return element.classList.contains('bio-cad3d-picking')
  }

  function updateBox(clientX, clientY) {
    if (boxDrag === null) return
    const parent = element.parentElement
    if (parent === null) return
    const parentRect = parent.getBoundingClientRect()
    const left = Math.min(boxDrag.startClientX, clientX) - parentRect.left
    const top = Math.min(boxDrag.startClientY, clientY) - parentRect.top
    const width = Math.abs(clientX - boxDrag.startClientX)
    const height = Math.abs(clientY - boxDrag.startClientY)
    // 右 → 左 = 交叉选择：实线边框区分方向（与 Rhino 的视觉提示一致）。
    box.classList.toggle('is-crossing', clientX < boxDrag.startClientX)
    box.style.setProperty('--bio-box-left', `${left}px`)
    box.style.setProperty('--bio-box-top', `${top}px`)
    box.style.setProperty('--bio-box-width', `${width}px`)
    box.style.setProperty('--bio-box-height', `${height}px`)
    box.hidden = false
  }

  function hideBox() {
    box.hidden = true
    box.classList.remove('is-crossing')
  }

  function restoreControls(enabled) {
    if (view.controls !== undefined && view.controls !== null && enabled === true) {
      view.controls.enabled = true
    }
  }

  /* ── 控制点拖动（多选）：按下 → 本地预览 → 松手一次 update / Esc 取消 ── */

  /** 从已画出的标记里取集合中每个控制点的最新位置（隐藏/未画出的跳过）。 */
  function controlPointDragEntries(anchor) {
    const state = session.getState()
    const set = Array.isArray(state?.controlPointSelectionSet)
      ? state.controlPointSelectionSet
      : []
    const byKey = new Map()
    for (const markerSet of controlPointMarkerSets) {
      for (const entry of markerSet.entries) {
        const key = controlPointSelectionKey(entry)
        if (key !== '') byKey.set(key, entry)
      }
    }
    const entries = []
    for (const entry of set) {
      const marker = byKey.get(controlPointSelectionKey(entry))
      if (marker === undefined) continue
      entries.push({ ...marker, position: [...marker.position] })
    }
    if (entries.length === 0 && anchor !== null && anchor !== undefined) {
      entries.push({ ...anchor, position: [...anchor.position] })
    }
    return entries
  }

  /**
   * 拖动平面：过控制点、法向为当前工作平面（Rhino PointsOn 沿 CPlane 拖动）；
   * 视线与平面近乎平行时退回相机朝向，避免一次拖拽把点甩到无穷远。
   */
  function beginControlPointDrag(entry, event, ray, entries = null) {
    const cameraDirection = new THREE.Vector3()
    camera.getWorldDirection(cameraDirection)
    const planeNormal = new THREE.Vector3(
      cplane.normal[0],
      cplane.normal[1],
      cplane.normal[2],
    )
    if (Math.abs(ray.direction.dot(planeNormal)) < 0.08) planeNormal.copy(cameraDirection)
    const startPosition = new THREE.Vector3(...entry.position)
    let startPlanePoint = rayPlanePoint(ray, startPosition, planeNormal)
    if (startPlanePoint === null) {
      planeNormal.copy(cameraDirection)
      startPlanePoint = rayPlanePoint(ray, startPosition, planeNormal)
    }
    if (startPlanePoint === null) return false
    const dragEntries =
      Array.isArray(entries) && entries.length > 0
        ? entries.map((candidate) => ({ ...candidate, position: [...candidate.position] }))
        : [{ ...entry, position: [...entry.position] }]
    controlPointDrag = {
      entry: { ...entry, position: [...entry.position] },
      entries: dragEntries,
      pointerId: event.pointerId,
      startPosition: [...entry.position],
      startPlanePoint,
      planeNormal,
      cameraDirection,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      position: [...entry.position],
      delta: [0, 0, 0],
      moved: false,
      controlsEnabled: view.controls?.enabled !== false,
    }
    if (view.controls !== undefined && view.controls !== null) view.controls.enabled = false
    element.setPointerCapture?.(event.pointerId)
    element.focus?.()
    controlPointPreviews = dragEntries.map((candidate) => ({
      key: controlPointSelectionKey(candidate),
      position: [...candidate.position],
    }))
    setHint(
      dragEntries.length > 1
        ? `${dragEntries.length} 个控制点：拖动预览（松开一次提交，一条撤销；Shift 轴锁；Esc 取消）`
        : `控制点 ${entry.pointIndex + 1}：拖动预览（松开提交，一条撤销；Shift 轴锁；Esc 取消）`,
    )
    return true
  }

  /** Shift 约束到世界坐标里位移最大的那根轴（屏幕轴向锁的简单近似）。 */
  function lockControlPointAxis(position, start) {
    const delta = [position[0] - start[0], position[1] - start[1], position[2] - start[2]]
    const axis = delta.reduce(
      (best, value, index) => (Math.abs(value) > Math.abs(delta[best]) ? index : best),
      0,
    )
    return start.map((value, index) => (index === axis ? position[index] : value))
  }

  /**
   * 捕捉目标是否会让同一条曲线出现重复控制点。
   *
   * 我们的折线/样条文档校验拒绝重复点；把 A0 吸到同曲线的 A3 上虽然“吸中了”，
   * 但提交必 422。这里直接拒绝这种捕捉（改按光标原位置移动），把问题挡在写前。
   */
  function controlPointSnapCreatesDuplicate(entries, point) {
    const document = session.getState()?.document ?? null
    if (!isArchDocument(document)) return false
    const dragged = new Set(entries.map((entry) => controlPointSelectionKey(entry)))
    for (const entry of entries) {
      const info = controlPointGroups(document, entry.curveId)
      const group = info.groups[entry.groupIndex]
      if (group === undefined) continue
      const positions = groupPositions(document, group)
      for (let index = 0; index < positions.length; index += 1) {
        const key = controlPointSelectionKey({
          curveId: entry.curveId,
          groupIndex: entry.groupIndex,
          pointIndex: index,
        })
        if (dragged.has(key)) continue
        const candidate = positions[index]
        if (!isVec3Point(candidate) || !isVec3Point(point)) continue
        if (
          Math.abs(candidate[0] - point[0]) <= 1e-9 &&
          Math.abs(candidate[1] - point[1]) <= 1e-9 &&
          Math.abs(candidate[2] - point[2]) <= 1e-9
        ) {
          return true
        }
      }
    }
    return false
  }

  function updateControlPointDrag(event) {
    const drag = controlPointDrag
    if (drag === null || event.pointerId !== drag.pointerId) return false
    drag.lastClientX = event.clientX
    drag.lastClientY = event.clientY
    const ray = pointerRay(event.clientX, event.clientY)
    if (ray === null) return false
    const hit = rayPlanePoint(ray, drag.startPlanePoint, drag.planeNormal)
    if (hit === null) return false
    let position = [hit.x, hit.y, hit.z]
    // Snap/CPlane：捕捉命中时把被拖点吸到捕捉点，整组控制点按同一增量移动。
    // 忽略吸附到自身的情况（否则按下瞬间就锁死）；拖动中不再显示吸附标记。
    const snapHit = updateSnapIndicator(event.clientX, event.clientY, drag.startPosition)
    if (snapHit !== null && isVec3Point(snapHit.point)) {
      const distance = Math.hypot(
        snapHit.point[0] - drag.startPosition[0],
        snapHit.point[1] - drag.startPosition[1],
        snapHit.point[2] - drag.startPosition[2],
      )
      if (distance > 1e-9 && !controlPointSnapCreatesDuplicate(drag.entries, snapHit.point)) {
        position = [...snapHit.point]
      }
    }
    if (event.shiftKey === true) position = lockControlPointAxis(position, drag.startPosition)
    const delta = [
      position[0] - drag.startPosition[0],
      position[1] - drag.startPosition[1],
      position[2] - drag.startPosition[2],
    ]
    drag.position = position
    drag.delta = delta
    drag.moved = Math.hypot(delta[0], delta[1], delta[2]) > 1e-9
    controlPointPreviews = drag.entries.map((candidate) => ({
      key: controlPointSelectionKey(candidate),
      position: [
        candidate.position[0] + delta[0],
        candidate.position[1] + delta[1],
        candidate.position[2] + delta[2],
      ],
    }))
    setHint(
      (drag.entries.length > 1 ? `移动 ${drag.entries.length} 个控制点` : `控制点 ${drag.entry.pointIndex + 1}`) +
        `：Δ(${delta.map((value) => value.toFixed(3)).join(', ')}) m` +
        '（松开提交，一条撤销；Shift 轴锁；Esc 取消）',
    )
    rebuild(session.getState())
    return true
  }

  /**
   * 结束拖动：`commit=true` 才回调命令层写文档；取消/无位移只清预览。
   *
   * 注意：清理预览后一定要 rebuild，否则取消拖动会把临时坐标留在画面上。
   */
  function finishControlPointDrag(commit, modifiers = {}) {
    const drag = controlPointDrag
    if (drag === null) return null
    controlPointDrag = null
    controlPointPreviews = []
    restoreControls(drag.controlsEnabled)
    setHint('')
    rebuild(session.getState())
    const committed = commit === true && drag.moved === true
    if (committed) {
      const moves = drag.entries.map((candidate) => ({
        curveId: candidate.curveId,
        groupIndex: candidate.groupIndex,
        pointIndex: candidate.pointIndex,
        position: [
          candidate.position[0] + drag.delta[0],
          candidate.position[1] + drag.delta[1],
          candidate.position[2] + drag.delta[2],
        ],
      }))
      if (typeof options.onDragControlPoints === 'function') {
        void Promise.resolve(options.onDragControlPoints(moves)).catch(() => {})
      } else {
        void Promise.resolve(
          options.onDragControlPoint?.(drag.entry, [...drag.position]),
        ).catch(() => {})
      }
      return { ...drag, committed: true }
    }
    if (commit === true && drag.moved !== true) {
      options.onPickControlPoint?.(drag.entry, modifiers)
    }
    return { ...drag, committed: false }
  }

  const onPointerDown = (event) => {
    if (event.button !== 0) {
      down = null
      return
    }
    // 拾取命令进行中：点选的是“构造点”，控制点/Gumball/框选都不抢指针。
    if (!isPicking()) {
      // S5：原生控制网极点优先于文档控制点/Gumball——它是当前正在编辑的
      // 一张临时曲面，点它就是想拖它（只在命令层开启 editable 时生效）。
      if (controlNetEditable) {
        const netEntry = pickControlNetPoleAt(event.clientX, event.clientY)
        if (netEntry !== null) {
          const ray = pointerRay(event.clientX, event.clientY)
          if (ray !== null && beginControlNetPoleDrag(netEntry, event, ray)) {
            down = null
            event.preventDefault?.()
            return
          }
        }
      }
      // 控制点标记优先于 Gumball：两者可能重叠（曲线中心/端点），而
      // PointsOn 时用户点的就是控制点。
      const controlEntry = pickControlPointAt(event.clientX, event.clientY)
      if (controlEntry !== null) {
        const ray = pointerRay(event.clientX, event.clientY)
        if (ray !== null) {
          const state = session.getState()
          const set = Array.isArray(state?.controlPointSelectionSet)
            ? state.controlPointSelectionSet
            : []
          const inSet = set.some((entry) => sameControlPointSelection(entry, controlEntry))
          // 拖未选中的控制点：先把选择并进来（Shift 加选 / Ctrl 切换 / 默认
          // 覆盖），再按新集合拖动；拖已选中的点：整组同 delta 移动。
          if (!inSet) {
            options.onPickControlPoint?.(controlEntry, {
              replace: true,
              append: event.shiftKey === true,
              additive: event.ctrlKey === true || event.metaKey === true,
            })
          }
          const entries = controlPointDragEntries(controlEntry)
          if (beginControlPointDrag(controlEntry, event, ray, entries)) {
            down = null
            event.preventDefault?.()
            return
          }
        }
      }
      const handle = pickGumballAt(event.clientX, event.clientY)
      if (handle !== null) {
        const ray = pointerRay(event.clientX, event.clientY)
        const center = gumballGroup === null ? null : gumballGroup.position.clone()
        if (ray !== null && center !== null) {
          const drag = createGumballDrag(handle, event, ray, center)
          gumballDrag = drag
          if (view.controls !== undefined && view.controls !== null) view.controls.enabled = false
          element.setPointerCapture?.(event.pointerId)
          // 拖拽中要接收数字/Tab 键：画布虽然有 tabIndex，但 pointerdown 的
          // preventDefault 会取消默认聚焦，这里显式聚焦（否则键盘事件落到 body）。
          element.focus?.()
          setHint(formatGumballHint(drag))
          down = null
          event.preventDefault?.()
          return
        }
      }
    }
    down = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      modifiers: {
        additive: event.ctrlKey === true || event.metaKey === true,
        append: event.shiftKey === true,
      },
    }
  }

  const onPointerMove = (event) => {
    if (controlNetDrag !== null) {
      if (updateControlNetPoleDrag(event)) event.preventDefault?.()
      return
    }
    if (controlPointDrag !== null) {
      if (updateControlPointDrag(event)) event.preventDefault?.()
      return
    }
    if (gumballDrag !== null) {
      if (event.pointerId !== gumballDrag.pointerId) return
      hideSnap()
      const drag = gumballDrag
      drag.lastClientX = event.clientX
      drag.lastClientY = event.clientY
      // 数值输入态以键盘为准：指针继续移动只更新最近射线（Tab 切换轴要用），
      // 不覆盖用户已经键入的数字。
      let clientX = event.clientX
      let clientY = event.clientY
      if (
        drag.numeric === null &&
        drag.kind === 'translate' &&
        drag.axis === null &&
        event.shiftKey === true
      ) {
        // 中心方块自由平移：Shift 约束屏幕水平/垂直（与旧版一致）。
        const dx = clientX - drag.startClientX
        const dy = clientY - drag.startClientY
        if (Math.abs(dx) >= Math.abs(dy)) clientY = drag.startClientY
        else clientX = drag.startClientX
      }
      const ray = pointerRay(clientX, clientY)
      if (ray === null) return
      drag.lastRay = toPlainRay(ray)
      if (drag.numeric === null) {
        if (!updateGumballDrag(drag, drag.lastRay)) {
          event.preventDefault?.()
          return
        }
        applyGumballDragPreview(drag)
        setHint(formatGumballHint(drag))
      }
      event.preventDefault?.()
      return
    }
    if (boxDrag !== null) {
      if (event.pointerId !== boxDrag.pointerId) return
      hideSnap()
      updateBox(event.clientX, event.clientY)
      return
    }
    if (drawActive) {
      // 绘制态：光标移动只更新橡皮筋与捕捉标记，不碰选择/框选/Gumball。
      // 按下拖拽期间不换点（避免一次误拖把橡皮筋甩到相机另一端）。
      if (down !== null) return
      const snapHit = updateSnapIndicator(event.clientX, event.clientY)
      const planeHit = snapHit === null ? pickCPlanePoint(event.clientX, event.clientY) : null
      options.onDrawMove?.({
        point: snapHit?.point ?? planeHit?.point ?? null,
        snap: snapHit === null ? null : { ...snapHit, point: [...snapHit.point] },
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: event.shiftKey === true,
      })
      return
    }
    if (down === null) {
      // 悬停不捕捉：只有命令正在取点（或绘制）时才显示捕捉标记；普通选择/
      // 浏览时鼠标保持自由，不吸附到端点/格点。
      if (isPicking()) updateSnapIndicator(event.clientX, event.clientY)
      else hideSnap()
      return
    }
    if (event.pointerId !== down.pointerId) return
    // 拾取命令中不框选（拖动留给命令自己处理；左键已不是旋转）。
    if (isPicking()) return
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 4) return
    boxDrag = {
      startClientX: down.x,
      startClientY: down.y,
      pointerId: down.pointerId,
    }
    element.setPointerCapture?.(event.pointerId)
    updateBox(event.clientX, event.clientY)
  }

  const onPointerUp = (event) => {
    if (event.button !== 0) return
    if (controlNetDrag !== null) {
      if (event.pointerId !== controlNetDrag.pointerId) return
      finishControlNetPoleDrag(true)
      event.preventDefault?.()
      return
    }
    if (controlPointDrag !== null) {
      if (event.pointerId !== controlPointDrag.pointerId) return
      finishControlPointDrag(true, {
        additive: event.ctrlKey === true || event.metaKey === true,
        append: event.shiftKey === true,
      })
      event.preventDefault?.()
      return
    }
    if (gumballDrag !== null) {
      if (event.pointerId !== gumballDrag.pointerId) return
      const drag = gumballDrag
      // 数值输入态下松开鼠标：能解析就按键入值提交；不能解析就放弃这段文本、
      // 按当前拖拽值提交（不能让一次无意的字符把拖拽卡住）。
      if (drag.numeric !== null) {
        const parsed = gumballNumericValue(drag)
        if (parsed.ok) applyGumballNumericValue(drag, parsed.value)
        else drag.numeric = null
      }
      // 控制点 Gumball 的“点中但没拖动”是一次普通点击，不能落回对象点选
      // （否则会清掉刚选好的控制点集合）。
      const wasControlPointTarget = gumballTarget === 'control-points'
      const committed = finishGumballDrag(drag, true)
      if (!committed && !wasControlPointTarget) {
        // 点中 Gumball 但没拖动：这是一次普通点击，不能被手柄吞掉。
        // 选中中心与某个点重合时（如圆心/端点），必须能改选到那个点。
        const hit = pickAt(event.clientX, event.clientY)
        options.onPick?.(
          hit,
          {
            additive: event.ctrlKey === true || event.metaKey === true,
            append: event.shiftKey === true,
          },
          { clientX: event.clientX, clientY: event.clientY },
        )
      }
      event.preventDefault?.()
      return
    }
    if (boxDrag !== null) {
      const drag = boxDrag
      boxDrag = null
      hideBox()
      down = null
      const modifiers = {
        additive: event.ctrlKey === true || event.metaKey === true,
        append: event.shiftKey === true,
      }
      const dragRect = {
        start: { x: drag.startClientX, y: drag.startClientY },
        end: { x: event.clientX, y: event.clientY },
      }
      // P240：子对象模式下的框选落在顶点/边/面，不改变对象选择。
      // 控制点模式优先：P292 曲线控制点框选；P293 NURBS 极点由下面的
      // controlNetPoleSelectMode 处理；两者都不命中时才进入对象/子对象框选。
      if (controlPointMode) {
        controlPointBoxSelect(dragRect, modifiers)
      } else if (subObjectState.enabled === true) {
        subObjectBoxSelect(dragRect, subObjectState.subMode, modifiers)
      } else if (
        controlNetPoleSelectMode &&
        controlNetEditable &&
        controlNetMarkerSet !== null
      ) {
        const mode = drag.startClientX <= event.clientX ? 'window' : 'cross'
        const hits = controlNetPolesInRect(dragRect)
        options.onBoxSelectControlNetPoles?.(
          hits.map((hit) => ({ u: hit.u, v: hit.v })),
          modifiers,
          mode,
        )
      } else {
        selectByRect(dragRect, modifiers)
      }
      event.preventDefault?.()
      return
    }
    const start = down
    down = null
    if (start === null || event.pointerId !== start.pointerId) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
    if (drawActive) {
      // 绘制取点：捕捉命中优先，否则用光标射线与当前工作平面求交。
      // 不走 `onPick`——绘制不改变文档选择，也不要求命中已有点对象。
      const snapHit = updateSnapIndicator(event.clientX, event.clientY)
      if (snapHit !== null) snapReferencePoint = [...snapHit.point]
      const planeHit = snapHit === null ? pickCPlanePoint(event.clientX, event.clientY) : null
      const point = snapHit?.point ?? planeHit?.point ?? null
      if (point !== null) hideSnap()
      options.onDrawPick?.(
        {
          point: point === null ? null : [...point],
          snap: snapHit === null ? null : { ...snapHit, point: [...snapHit.point] },
          clientX: event.clientX,
          clientY: event.clientY,
          shiftKey: event.shiftKey === true,
        },
        {
          additive: event.ctrlKey === true || event.metaKey === true,
          append: event.shiftKey === true,
        },
      )
      return
    }
    const hit = pickAt(event.clientX, event.clientY)
    // 只有命令需要取点时才捕捉；普通选择不吸附。捕捉命中带对象 id 时直接
    // 用那个点，否则交给命令层在坐标处建构造点。
    const snapHit = isPicking() ? updateSnapIndicator(event.clientX, event.clientY) : null
    if (snapHit !== null) snapReferencePoint = [...snapHit.point]
    const pickHit =
      !isPicking() || snapHit === null
        ? hit
        : {
            ...(typeof snapHit.objectId === 'string'
              ? { id: snapHit.objectId, kind: 'point' }
              : { id: null, kind: 'snap' }),
            distance: 0,
            snap: { type: snapHit.type, point: [...snapHit.point] },
          }
    if (pickHit !== null) hideSnap()
    options.onPick?.(
      pickHit,
      {
        additive: event.ctrlKey === true || event.metaKey === true,
        append: event.shiftKey === true,
      },
      { clientX: event.clientX, clientY: event.clientY },
    )
  }

  /** 指针离开画布：捕捉标记不能留在原地（它代表“当前指针位置”）。 */
  const onPointerLeave = () => {
    hideSnap()
  }

  /** 指针被系统取消（切窗口/触控中断）：放弃预览与框选，不留半拖拽状态。 */
  const onPointerCancel = () => {
    if (controlNetDrag !== null) finishControlNetPoleDrag(false)
    if (controlPointDrag !== null) finishControlPointDrag(false)
    if (gumballDrag !== null) finishGumballDrag(gumballDrag, false)
    if (boxDrag !== null) {
      boxDrag = null
      hideBox()
    }
    down = null
  }

  const onDoubleClick = (event) => {
    event.preventDefault?.()
    options.onDoubleClick?.()
  }

  /**
   * 拖拽中的键盘：Tab 轴锁定、数字输入、Enter 精确提交、Esc 取消。
   *
   * 返回 true = 已消费，不再交给命令层（Esc 清空选择 / 快捷键）。数字输入态
   * 还额外吞掉所有单字符键，防止 `e`/`r` 这类命令快捷键在键入数字时触发。
   */
  function handleGumballKeyDown(event) {
    const drag = gumballDrag
    if (drag === null) return false
    const consume = () => {
      event.preventDefault?.()
      event.stopPropagation?.()
      return true
    }
    if (event.key === 'Tab') {
      consume()
      if (event.repeat !== true) toggleGumballAxisLock(drag)
      return true
    }
    if (event.key === 'Escape') {
      consume()
      finishGumballDrag(drag, false)
      return true
    }
    if (event.key === 'Enter') {
      consume()
      if (drag.numeric !== null) {
        const parsed = gumballNumericValue(drag)
        if (!parsed.ok) {
          drag.numericError = parsed.message
          setHint(formatGumballHint(drag))
          return true
        }
        applyGumballNumericValue(drag, parsed.value)
      }
      finishGumballDrag(drag, true)
      return true
    }
    if (event.key === 'Backspace') {
      if (drag.numeric === null) return false
      consume()
      backspaceGumballNumeric(drag)
      return true
    }
    if (event.key.length === 1 && /[0-9.-]/.test(event.key)) {
      // 中心方块自由平移没有单一轴，数值无意义；先 Tab 锁轴再输入。
      if (drag.kind === 'translate' && drag.axis === null) return false
      consume()
      appendGumballNumericChar(drag, event.key)
      return true
    }
    if (drag.numeric !== null && event.key.length === 1) {
      consume()
      return true
    }
    return false
  }

  const onKeyDown = (event) => {
    if (controlNetDrag !== null && event.key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      finishControlNetPoleDrag(false)
      return
    }
    if (controlPointDrag !== null && event.key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      finishControlPointDrag(false)
      return
    }
    if (gumballDrag !== null && handleGumballKeyDown(event)) return
    // P292：控制点选中时方向键 nudge（沿当前工作平面）；绘制/拾取阶段不抢。
    if (
      controlPointMode &&
      controlPointDrag === null &&
      gumballDrag === null &&
      !drawActive &&
      !isPicking() &&
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(event.key)
    ) {
      const handled = options.onControlPointNudge?.(event.key, {
        shiftKey: event.shiftKey === true,
        ctrlKey: event.ctrlKey === true || event.metaKey === true,
      })
      if (handled === true) {
        event.preventDefault?.()
        event.stopPropagation?.()
        return
      }
    }
    options.onKeyDown?.(event)
  }

  element.addEventListener('pointerdown', onPointerDown)
  element.addEventListener('pointermove', onPointerMove)
  element.addEventListener('pointerup', onPointerUp)
  element.addEventListener('pointercancel', onPointerCancel)
  element.addEventListener('pointerleave', onPointerLeave)
  element.addEventListener('dblclick', onDoubleClick)
  element.addEventListener('keydown', onKeyDown)

  // 相机拉近/拉远时手柄保持 ~80 px 屏幕尺寸，注释标签按屏幕像素重算。
  const onControlsChange = () => {
    sizeGumball()
    sizeAnnotationLabels()
    scheduleSurfaceLodUpdate()
    // M2-B：相机变化会改变“哪些 brep 可见/近”；由 index 去抖后重新调度。
    // 只在填充状态时回调，避免空文档/无 brep 时每次拖动都跑一遍。
    if (brepMeshSource !== null) options.onCameraChange?.()
    view.requestRender?.()
  }
  view.controls?.addEventListener?.('change', onControlsChange)

  const unsubscribe = session.subscribe(rebuild)
  // 内核网格异步就绪/更新时单独重绘：几何会话不会因为 mesh 变化而 emit。
  const scheduleSurfaceRebuild = () => {
    if (surfaceRebuildTimer !== null || disposed) return
    surfaceRebuildTimer = setTimeout(() => {
      surfaceRebuildTimer = null
      if (!disposed) rebuild(session.getState(), { force: true })
    }, 250)
  }
  /**
   * P4：曲面内核网格到达/更新时优先走合批增量；小文档/合批未生效时保持
   * 原来的 250 ms 合并整层重建。
   */
  const onSurfaceSessionChange = () => {
    if (disposed) return
    // 重建过程中内核又 emit：合并到 250ms 尾沿，避免在 rebuild 里再改分块。
    if (rebuildInProgress) {
      scheduleSurfaceRebuild()
      return
    }
    if (surfaceBatchActive && refreshSurfaceBatchFromSession()) return
    scheduleSurfaceRebuild()
  }
  const unsubscribeSurface =
    typeof surfaceSession?.subscribe === 'function'
      ? surfaceSession.subscribe(onSurfaceSessionChange)
      : () => {}
  // 控制点模式开关变化 → 重画覆盖层（开关状态本身不在文档里）。
  const unsubscribeControlPoints =
    typeof options.controlPoints?.subscribe === 'function'
      ? options.controlPoints.subscribe((next) => {
          controlPointMode = next?.enabled === true
          rebuild(session.getState())
        })
      : () => {}
  rebuild(session.getState())

  const removeBoundsProvider = view.addBoundsProvider?.(() =>
    collectBounds(session.getState().document),
  )
  // P301：SDF 预览也要进“缩放全图”，否则新建的 SDF 在别的视图里像“没显示”。
  const removeSdfBoundsProvider = view.addBoundsProvider?.(() => sdfPreviewBounds)
  view.requestRender?.()

  /**
   * 单条曲面/网格条目的摘要（P4）。
   *
   * 口径是**源几何**（文档/内核数组）而不是分块顶点：LOD 切换只改渲染分块，
   * 不能改摘要；合批与逐对象两条路径用同一份 entry 工厂，摘要因此逐字段可比。
   */
  function surfaceEntryDigestHash(entry) {
    let hash = digestObjectHash(
      entry.id,
      `${entry.kind}|${entry.locked === true}|${entry.selected === true}|${entry.variant}`,
    )
    hash = digestMixNumber(hash, entry.base)
    const positions = entry.positions
    hash = digestMixNumber(hash, positions.length)
    for (let index = 0; index < positions.length; index += 1) {
      hash = digestMixNumber(hash, positions[index])
    }
    const indices = entry.indices
    hash = digestMixNumber(hash, indices.length)
    for (let index = 0; index < indices.length; index += 1) {
      hash = digestMixNumber(hash, indices[index])
    }
    const baseColors = entry.baseColors
    hash = digestMixNumber(hash, baseColors === null || baseColors === undefined ? 0 : baseColors.length)
    if (baseColors !== null && baseColors !== undefined) {
      for (let index = 0; index < baseColors.length; index += 1) {
        hash = digestMixNumber(hash, baseColors[index])
      }
    }
    const edges = entry.edgePositions
    hash = digestMixNumber(hash, edges === null || edges === undefined ? 0 : edges.length)
    if (edges !== null && edges !== undefined) {
      for (let index = 0; index < edges.length; index += 1) {
        hash = digestMixNumber(hash, edges[index])
      }
    }
    return hash
  }

  /** 曲面/网格渲染摘要：合批走记录源数组，未合批走同一份候选条目。 */
  function surfaceDigestBucket() {
    const bucket = { count: 0, hash: 0 }
    if (surfaceBatchActive && surfaceBatch !== null) {
      for (const record of surfaceBatch.records) {
        if (record.removed === true) continue
        const hash = surfaceEntryDigestHash({
          id: record.id,
          kind: record.kind,
          variant: record.variant,
          base: record.base,
          locked: record.locked,
          selected: record.selected,
          positions: record.sourcePositions,
          indices: record.sourceIndices,
          baseColors: record.sourceBaseColors ?? record.baseColors,
          edgePositions: record.sourceEdges,
        })
        bucket.hash = (bucket.hash ^ hash) >>> 0
        bucket.count += 1
      }
      return bucket
    }
    for (const candidate of lastSurfaceCandidates) {
      if (candidate.entry === null) continue
      bucket.hash = (bucket.hash ^ surfaceEntryDigestHash(candidate.entry)) >>> 0
      bucket.count += 1
    }
    return bucket
  }

  /**
   * P2：把真正挂进场景的渲染结果压成按 id 的摘要。
   *
   * 合批对象从分块顶点数组读（而不是从计划条目读），逐对象对象从 three 的
   * position/material 读：摘要证明的是“画出来的东西”，不是缓存结构。
   * P4 新增 `surfaces` 桶：曲面/网格按源几何 + 样式摘要，合批/LOD/逐对象
   * 三种渲染路径可逐字段对比。
   */
  function sceneDigest() {
    const curves = { count: 0, hash: 0 }
    const points = { count: 0, hash: 0 }
    const legacy = { count: 0, hash: 0 }
    const digest = {
      curves,
      points,
      legacy,
      surfaces: surfaceDigestBucket(),
      curveInfo: 0,
      polylineInfo: 0,
      annotationInfo: 0,
      blockInfo: 0,
      controlPointInfo: 0,
    }
    const built = curveBatch?.built ?? null
    if (built !== null) {
      for (const record of built.records) {
        if (record.removed === true) continue
        const chunk = record.chunk
        let entry = digestObjectHash(record.id, `${record.kind}|${record.selected}|${record.locked}`)
        entry = digestMixNumber(entry, record.base)
        for (let index = 0; index < record.color.length; index += 1) {
          entry = digestMixNumber(entry, record.color[index])
        }
        const start = record.vertexStart * 3
        const end = start + record.vertexCount * 3
        for (let index = start; index < end; index += 1) {
          entry = digestMixNumber(entry, chunk.positions[index])
          entry = digestMixNumber(entry, chunk.colors[index])
        }
        curves.hash = (curves.hash ^ entry) >>> 0
        curves.count += 1
      }
      for (const record of built.pointRecords) {
        if (record.removed === true) continue
        const chunk = record.chunk
        let entry = digestObjectHash(record.id, `${record.selected}|${record.locked}`)
        entry = digestMixNumber(entry, record.base)
        for (let index = 0; index < 3; index += 1) {
          entry = digestMixNumber(entry, chunk.positions[record.pointIndex * 3 + index])
          entry = digestMixNumber(entry, chunk.colors[record.pointIndex * 3 + index])
        }
        points.hash = (points.hash ^ entry) >>> 0
        points.count += 1
      }
    }
    // 逐对象路径：点/线/曲面/网格/注释标签（按文档顺序，缺失的不计）。
    for (const object of lastDocument?.objects ?? []) {
      const list = objectsById.get(object?.id)
      if (list === undefined || list.length === 0) continue
      let entry = digestObjectHash(object.id, object.kind)
      for (const threeObject of list) {
        entry = digestMixString(entry, threeObject.type ?? '')
        const geometry = threeObject.geometry
        const positions = geometry?.attributes?.position?.array
        if (positions !== undefined) {
          for (let index = 0; index < positions.length; index += 1) {
            entry = digestMixNumber(entry, positions[index])
          }
        }
        const material = threeObject.material
        const materials = Array.isArray(material) ? material : [material]
        for (const item of materials) {
          if (item === null || item === undefined) continue
          entry = digestMixNumber(entry, item.color?.getHex?.() ?? 0)
          entry = digestMixNumber(entry, item.opacity ?? 1)
          entry = digestMixNumber(entry, item.size ?? 0)
        }
        if (threeObject.position !== undefined) {
          entry = digestMixNumber(entry, threeObject.position.x)
          entry = digestMixNumber(entry, threeObject.position.y)
          entry = digestMixNumber(entry, threeObject.position.z)
        }
      }
      legacy.hash = (legacy.hash ^ entry) >>> 0
      legacy.count += 1
    }
    let info = 2166136261 >>> 0
    for (const id of curveRenderInfo.ids) info = digestMixString(info, id)
    for (const kind of curveRenderInfo.kinds) info = digestMixString(info, kind)
    digest.curveInfo = info >>> 0
    info = 2166136261 >>> 0
    for (const entry of polylineRenderInfo.entries) {
      info = digestMixString(info, `${entry.id}|${entry.vertexCount}|${entry.segmentCount}`)
    }
    digest.polylineInfo = info >>> 0
    info = 2166136261 >>> 0
    for (const label of annotationRenderInfo.labels) {
      info = digestMixString(
        info,
        `${label.id}|${label.kind}|${label.text}|${label.selected}|${label.locked}|` +
          `${label.anchor?.[0]},${label.anchor?.[1]},${label.anchor?.[2]}`,
      )
    }
    digest.annotationInfo = info >>> 0
    info = 2166136261 >>> 0
    for (const id of blockRenderInfo.ids) info = digestMixString(info, `${id}|${blockRenderInfo.primitives}`)
    digest.blockInfo = info >>> 0
    info = 2166136261 >>> 0
    info = digestMixString(
      info,
      `${controlPointRenderInfo.objectCount}|${controlPointRenderInfo.pointCount}|${controlPointRenderInfo.markerCount}`,
    )
    digest.controlPointInfo = info >>> 0
    return digest
  }

  /* ── M2-B：中性 Brep 显示三角化（视锥候选 + 网格到达增量切换） ── */

  /**
   * 视口可见的 Brep 候选（按优先级排序，最多 `limit` 个）。
   *
   * "可见"= 选中（无论是否在视锥内）或包围盒与当前视锥相交；优先级 =
   * 选中优先，其次相机距离近者优先。给调度器的 `maxTriangles` 按屏幕像素做
   * 粗 LOD：远处的 brep 不值得花 12 万三角形，近处才给满预算。
   *
   * 已缓存网格的 brep 不返回（避免每帧重复排队）；文档不是几何文档时返回 []。
   */
  function collectBrepTessellationCandidates(options = {}) {
    const settings = isRecord(options) ? options : {}
    const limit = Number.isInteger(settings.limit) ? Math.max(0, settings.limit) : 24
    if (limit === 0 || !isArchDocument(lastDocument) || camera === undefined) return []
    const selected = new Set(
      Array.isArray(settings.selectedIds) ? settings.selectedIds : selectedIdList,
    )
    const fineMinPixels = Number.isFinite(settings.fineMinPixels)
      ? settings.fineMinPixels
      : BREP_FINE_MIN_PIXELS
    const frustum = new THREE.Frustum()
    const projection = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    )
    frustum.setFromProjectionMatrix(projection)
    const candidates = []
    for (const object of lastDocument.objects) {
      if (!isRecord(object) || object.kind !== 'brep') continue
      const mesh = brepMeshFor(object.id, object.brep)
      const tier = mesh === null ? null : brepMeshTierFor(object.id)
      // 已细档：不再排队；粗档：只有选中/屏幕足够大才补细档（deferred 升级）。
      if (mesh !== null && tier === 'fine') continue
      const bounds = isRecord(object.bounds) ? object.bounds : null
      if (
        bounds === null ||
        !Array.isArray(bounds.min) ||
        !Array.isArray(bounds.max) ||
        bounds.min.length < 3 ||
        bounds.max.length < 3
      ) {
        continue
      }
      const style = effectiveGeoStyle(lastDocument, object)
      if (style.visible !== true) continue
      const isSelected = selected.has(object.id)
      const box = new THREE.Box3(
        new THREE.Vector3(bounds.min[0], bounds.min[1], bounds.min[2]),
        new THREE.Vector3(bounds.max[0], bounds.max[1], bounds.max[2]),
      )
      if (!isSelected && !frustum.intersectsBox(box)) continue
      const center = box.getCenter(new THREE.Vector3())
      const distance = camera.position.distanceTo(center)
      const size = box.getSize(new THREE.Vector3()).length()
      const unit = worldPerPixel(center)
      const pixels = unit > 0 ? size / unit : Infinity
      let candidateTier
      if (mesh === null) {
        // 没网格：一律先粗档出形（选中只影响优先级，不影响第一档精度）。
        candidateTier = 'coarse'
      } else {
        if (!isSelected && pixels < fineMinPixels) continue
        candidateTier = 'fine'
      }
      candidates.push({
        id: object.id,
        brep: object.brep,
        priority: isSelected ? -1e9 + distance : distance,
        distance,
        pixels,
        selected: isSelected,
        tier: candidateTier,
      })
    }
    candidates.sort((left, right) => left.priority - right.priority)
    return candidates.slice(0, limit)
  }

  /**
   * 单个 Brep 的三角化网格到达：**只替换这个对象的视觉**，不重建全场景。
   *
   * 两条路径与全量重建保持一致：
   *  - 合批生效（大文档）：把网格作为新的合批条目加入/原地更新，刷新拾取代理；
   *  - 未合批（小文档）：dispose 该 id 的 bbox 占位/旧网格，再用同一套
   *    `addVisualFromData` 补回真实网格。
   * 返回 false 表示没画（不可见/坏网格/对象已删），调用方保留 bbox 状态。
   */
  function updateBrepMesh(id) {
    const started = performance.now()
    try {
      return updateBrepMeshInner(id)
    } finally {
      const elapsed = performance.now() - started
      brepMeshUpdateMs += elapsed
      brepMeshUpdateCount += 1
      if (elapsed > brepMeshUpdateMaxMs) brepMeshUpdateMaxMs = elapsed
    }
  }

  function updateBrepMeshInner(id) {
    if (disposed || !isArchDocument(lastDocument) || typeof id !== 'string') return false
    const object = findObject(lastDocument, id)
    if (object === undefined || object.kind !== 'brep') return false
    const style = effectiveGeoStyle(lastDocument, object)
    if (style.visible !== true) return false
    const mesh = brepMeshFor(id, object.brep)
    if (!isRecord(mesh)) return false
    const positions = Array.isArray(mesh.positions) ? mesh.positions : null
    const indices = Array.isArray(mesh.indices) ? mesh.indices : null
    if (positions === null || indices === null) return false
    if (positions.length < 9 || positions.length % 3 !== 0) return false
    if (indices.length < 3 || indices.length % 3 !== 0) return false
    const positionArray = Float32Array.from(positions)
    const indexArray = Uint32Array.from(indices)
    const normals =
      Array.isArray(mesh.normals) && mesh.normals.length === positionArray.length
        ? Float32Array.from(mesh.normals)
        : null
    const selectedSet = new Set(selectedIdList)
    const definition = {
      id,
      kind: 'brep',
      locked: style.locked === true,
      ...(typeof style.color === 'string' ? { color: style.color } : {}),
      positions: positionArray,
      indices: indexArray,
      ...(normals === null ? {} : { normals }),
    }
    // 1) 大文档：加入/更新曲面合批（与全量重建的候选/条目工厂同一条路径）。
    if (surfaceBatchActive && surfaceBatch !== null) {
      const built = meshEntryFromDefinition(definition, selectedSet)
      if (built.entry !== null) {
        const status = surfaceBatch.updateEntry(built.entry)
        if (status === 'missing') surfaceBatch.addEntry(built.entry)
        surfaceEntryById.set(id, built.entry)
        // 同一批（50–100 ms）内的多个网格只重建一次脏分块（见 scheduleSurfaceBatchFlush）。
        scheduleSurfaceBatchFlush()
        // 子对象拾取/高亮缓存与逐对象路径同口径（brep 网格同样可读三角形）。
        cacheMeshGeometry(id, positionArray, indexArray, normals, definition)
        lockedIds.delete(id)
        if (style.locked === true) lockedIds.add(id)
        surfaceIncrementalUpdates += 1
        view.requestRender?.()
        return true
      }
    }
    // 2) 小文档/合批失败：逐对象替换（bbox 占位 → 真实网格）。
    // M3：占位走 bbox 合批时，先把该 id 从合批里摘掉（增量重建一个分块）。
    removeBrepBatchEntry(id)
    disposeObjectVisuals(id)
    const data = buildOnlyDrawData(lastDocument, new Set([id]))
    // 与全量重建同一套选中规则：锁定对象不进入选中高亮。
    const added = addVisualFromData(
      data,
      id,
      (definition) => selectedSet.has(definition.id) && definition.locked !== true,
    )
    if (added > 0) {
      dirtyUpdateCount += 1
      view.requestRender?.()
      return true
    }
    return false
  }

  /**
   * 视口里某 Brep 的**实际绘制对象**摘要（验收/调试）：
   * bbox 占位是透明拾取盒（colorWrite=false）+ 线框，真实网格是可见 Mesh；
   * 合批生效时对象不在 `objectsById` 里，由 `batched`/`batchedEntry` 表示。
   */
  function brepVisualInfo(id) {
    const batchRecord = brepBatch?.recordOf?.(id) ?? null
    if (batchRecord !== null && brepBatchActive) {
      return {
        objects: 0,
        meshObjects: 0,
        bboxPicks: 0,
        batched: true,
        batchedEntry: true,
        path: 'batch-brep',
        selected: batchRecord.selected === true,
        groupKey: batchRecord.groupKey,
      }
    }
    const objects = objectsById.get(id) ?? []
    let meshObjects = 0
    let bboxPicks = 0
    for (const object of objects) {
      if (object?.isMesh !== true) continue
      if (object.material?.colorWrite === false) bboxPicks += 1
      else meshObjects += 1
    }
    return {
      objects: objects.length,
      meshObjects,
      bboxPicks,
      batched: surfaceBatchIds.has(id),
      batchedEntry: surfaceEntryById.has(id),
    }
  }

  /** 显示三角化摘要（验收/调试）：是否已缓存、三角数；不触发任何请求。 */
  function brepMeshInfo(id) {
    const mesh = brepMeshFor(id)
    if (!isRecord(mesh)) return { cached: false, triangleCount: 0, vertexCount: 0 }
    const triangleCount =
      Number.isFinite(mesh.triangleCount)
        ? mesh.triangleCount
        : Math.floor((Array.isArray(mesh.indices) ? mesh.indices.length : 0) / 3)
    return {
      cached: true,
      triangleCount,
      vertexCount: Math.floor(
        (Array.isArray(mesh.positions) ? mesh.positions.length : 0) / 3,
      ),
    }
  }

  return {
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribe()
      unsubscribeSurface()
      if (surfaceRebuildTimer !== null) {
        clearTimeout(surfaceRebuildTimer)
        surfaceRebuildTimer = null
      }
      if (surfaceLodTimer !== null) {
        clearTimeout(surfaceLodTimer)
        surfaceLodTimer = null
      }
      unsubscribeControlPoints()
      element.removeEventListener('pointerdown', onPointerDown)
      element.removeEventListener('pointermove', onPointerMove)
      element.removeEventListener('pointerup', onPointerUp)
      element.removeEventListener('pointercancel', onPointerCancel)
      element.removeEventListener('pointerleave', onPointerLeave)
      element.removeEventListener('dblclick', onDoubleClick)
      element.removeEventListener('keydown', onKeyDown)
      view.controls?.removeEventListener?.('change', onControlsChange)
      setPicking(false)
      if (typeof removeBoundsProvider === 'function') removeBoundsProvider()
      if (typeof removeSdfBoundsProvider === 'function') removeSdfBoundsProvider()
      clearOverlay()
      disposeBatches()
      disposeSurfaceBatches()
      disposeBrepBatches()
      if (brepStreamRenderTimer !== null) {
        clearTimeout(brepStreamRenderTimer)
        brepStreamRenderTimer = null
      }
      // 标签纹理跨重建缓存；覆盖层销毁时才释放（仍在用的 Sprite 已随 clearOverlay 移除）。
      for (const entry of labelTextureCache.values()) entry.texture?.dispose?.()
      labelTextureCache.clear()
      disposeCPlaneGrid()
      section.dispose()
      disposeSubHighlight()
      disposeDrawPreviewObjects()
      scene.remove(drawPreviewGroup)
      disposeSdfPreviewObjects()
      scene.remove(sdfPreviewGroup)
      disposeMeshEdgeHighlight()
      scene.remove(root)
      scene.remove(subObjectGroup)
      scene.remove(meshEdgeHighlightGroup)
      disposeMeshEditPreviewObjects()
      scene.remove(meshEditPreviewGroup)
      disposeSurfacePreviewObjects()
      scene.remove(surfacePreviewGroup)
      disposeSurfaceAnalysisObjects()
      scene.remove(surfaceAnalysisGroup)
      disposeControlNetObjects()
      scene.remove(controlNetGroup)
      if (boxHintTimer !== null) {
        clearTimeout(boxHintTimer)
        boxHintTimer = null
      }
      try {
        hint.remove()
        box.remove()
        snapMarker.remove()
      } catch {
        // 宿主已移除画布父节点。
      }
      view.requestRender?.()
    },
    project,
    projectPoint,
    // M2-B：中性 Brep 显示三角化——视锥候选 + 单对象网格到达切换。
    collectBrepTessellationCandidates,
    updateBrepMesh,
    brepMeshInfo,
    brepVisualInfo,
    /**
     * M3：bbox 占位合批摘要（验收断言"30,552 Brep 只画少量 LineSegments"）。
     * 小文档/未合批时 active=false，字段仍齐全。
     */
    brepBatchInfo: () => {
      const info = brepBatch?.info?.() ?? {
        records: 0,
        groups: 0,
        drawObjects: 0,
        pickProxies: 0,
        vertices: 0,
        edgeSegments: 0,
        triangles: 0,
        cellSize: 0,
        recordsPerChunk: BREP_BATCH_RECORDS_PER_CHUNK,
        rebuildCount: 0,
        selectionUpdates: 0,
      }
      return {
        active: brepBatchActive,
        enabled: brepBatchEnabled,
        threshold: brepBatchThreshold,
        ...info,
        batchObjects: brepBatchObjects.length,
        batchPickables: brepBatchPickables.length,
        selectionUpdates: brepBatchSelectionUpdates,
      }
    },
    /** M3 验收：运行时开关 bbox 合批（重建立即生效，不改文档）。 */
    setBrepBatchEnabled,
    /** M3 性能诊断：网格到达后的客户端处理/合批 flush 耗时。 */
    brepMeshUpdateStats: () => ({
      updateMs: brepMeshUpdateMs,
      updateCount: brepMeshUpdateCount,
      updateMaxMs: brepMeshUpdateMaxMs,
      flushMs: brepMeshFlushMs,
      flushCount: brepMeshFlushCount,
    }),
    // P312：实体 Gumball/框选需要世界的包围盒与 three 对象（实现在 viewport.js）。
    bodyInfo: (bodyId) => view?.bodyInfo?.(bodyId) ?? null,
    bodyObjects: (ids) => view?.bodyObjects?.(ids) ?? [],
    // 命名视图（P212）：相机快照的读写；存储/命令层持状态，覆盖层只负责应用。
    cameraState,
    setCameraState,
    setPicking,
    // P236 交互式绘制：绘制态 + 橡皮筋预览（纯客户端临时几何）。
    setDrawActive,
    setDrawPreview,
    drawPreviewInfo,
    // P245：SDF 预览（服务端网格）的显示/清除与状态。
    setSdfPreview,
    sdfPreviewInfo,
    /** SDF 预览的 three 对象（Gumball 外部目标预览用；没有预览时 []）。 */
    sdfPreviewObjects: () =>
      sdfPreviewState.visible === true ? [...sdfPreviewGroup.children] : [],
    pickAt,
    // 三点设置工作平面：屏幕点 → 当前工作平面交点（不经过捕捉）。
    pickCPlanePoint,
    setHint,
    // M7/P195：框选（调试验收可绕过真实鼠标）与 Gumball 状态（页面 CSS 坐标）。
    selectByRect,
    // P270：开关只影响手柄覆盖层；选择高亮/变换命令不受影响。
    setGumballEnabled,
    gumballInfo,
    gumballHitAt: (clientX, clientY) => pickGumballAt(clientX, clientY),
    gumballDragInfo,
    snapInfo,
    snapProbe,
    // M7 工作平面：命令层切换后重建网格，拾取/捕捉都按新平面计算。
    setCPlane,
    getCPlane,
    // P271：网格显隐只改 visible，不重建几何；状态快照供验收/调试读取。
    setGridVisible,
    cplaneGridInfo,
    // M7 显示分析：剖切裁剪 / 斑马线 / 显示模式（状态命令层持有，视口只应用）。
    setSection,
    sectionInfo,
    setDisplayMode,
    displayInfo,
    setZebra,
    zebraInfo,
    // 控制点（v3）：模式开关 + 覆盖层计数 + 虚拟控制点标记/拖动（标记可拾取）。
    setControlPoints,
    controlPointInfo,
    controlPointMarkers,
    controlPointDragInfo,
    pickControlPointAt,
    controlPointBoxSelect,
    /** 实际画出的曲线（count/ids/kinds）；验收用来确认某条曲线进入绘制层。 */
    curveInfo: () => ({
      count: curveRenderInfo.count,
      ids: [...curveRenderInfo.ids],
      kinds: [...curveRenderInfo.kinds],
    }),
    /** 实际画出的多段线（P267）：顶点数与线段数，验证据此断言每一段都画了。 */
    polylineRenderInfo: () => ({
      count: polylineRenderInfo.count,
      entries: polylineRenderInfo.entries.map((entry) => ({ ...entry })),
    }),
    /**
     * 实际画出的注释（P217）：标签文字/锚点/字高与线段数，验收用它确认
     * “标签、尺寸线、数值”真的进了渲染层，而不是只写进文档。
     */
    annotationInfo: () => ({
      count: annotationRenderInfo.count,
      ids: [...annotationRenderInfo.ids],
      labels: annotationRenderInfo.labels.map((label) => ({
        ...label,
        anchor: [...label.anchor],
      })),
      segments: annotationRenderInfo.segments.map((entry) => ({ ...entry })),
    }),
    /** 块实例渲染摘要（P241）：实例 id / 图元数 / 展开 warning。 */
    blockInfo: () => ({
      count: blockRenderInfo.count,
      ids: [...blockRenderInfo.ids],
      primitives: blockRenderInfo.primitives,
      warnings: [...blockRenderInfo.warnings],
    }),
    // P200/P240 子对象（网格顶点/边/面）：拾取、贴高亮、框选与状态（选择状态在命令层）。
    pickMeshFaceAt,
    pickMeshSubObjectAt,
    // P261：多重曲面面/边子对象拾取（面号来自文档逐面 triangleCount，边用内核折线）。
    pickPolySurfaceSubObjectAt,
    pickMeshVertexAt,
    pickMeshEdgeAt,
    subObjectBoxSelect,
    setSubSelection,
    subSelectionInfo,
    // P240 面板“边界边/非流形边”点击：高亮对应边，不改几何/选择。
    setMeshEdgeHighlight,
    meshEdgeHighlightInfo,
    // P246/M1 网格编辑预览（Weld/Unweld/清理/法向/补洞的“确认后长什么样”）。
    setMeshEditPreview,
    meshEditPreviewInfo,
    // P289 曲面命令行实时预览（内核临时面网格；只画不拾取）。
    setSurfacePreview,
    surfacePreviewInfo,
    // S5/P258 曲面只读分析覆盖层（曲率/拔模/断面）与原生控制网（极点可拖）。
    setSurfaceAnalysis,
    surfaceAnalysisInfo,
    setControlNet,
    controlNetInfo,
    setControlNetEditable,
    controlNetMarkers,
    // P293：文档级 NURBS 曲面的极点选择/框选/多极点拖动。
    setControlNetPoleSelection,
    setControlNetPoleSelectMode,
    controlNetPoleSelection,
    controlNetDragInfo,
    pickControlNetPoleAt,
    // P253/M5 网格只读分析覆盖层（曲率/拔模/边/法向）与显示开关（背面/线框/平滑）。
    setMeshAnalysis,
    meshAnalysisInfo,
    setMeshDisplayOptions,
    meshDisplayInfo,
    /**
     * 单个对象的**显示态**（P301 验收/调试）：走合批还是逐对象、是否选中、
     * 实际材质颜色/透明度。高亮不能只看“状态里有 selectedIds”，要证明渲染层
     * 真的换了颜色；这是同一帧里材质/顶点色的真实值。
     */
    objectVisual: (id) => {
      if (typeof id !== 'string' || id === '') return null
      const segmentRange = curveBatch?.built?.ranges.get(id)
      if (segmentRange !== undefined) {
        return {
          path: 'batch-curve',
          selected: segmentRange.record.selected === true,
          removed: segmentRange.record.removed === true,
          base: segmentRange.record.base,
          color: [...segmentRange.record.color],
        }
      }
      const pointRange = curveBatch?.built?.pointRanges.get(id)
      if (pointRange !== undefined) {
        return {
          path: 'batch-point',
          selected: pointRange.record.selected === true,
          removed: pointRange.record.removed === true,
          base: pointRange.record.base,
          color: [...pointRange.record.color],
        }
      }
      const brepRecord = brepBatch?.recordOf?.(id) ?? null
      if (brepRecord !== null) {
        return {
          path: 'batch-brep',
          kind: 'brep',
          selected: brepRecord.selected === true,
          locked: brepRecord.locked === true,
          removed: brepRecord.removed === true,
          color: brepRecord.selected === true
            ? colors.selected
            : brepRecord.locked === true
              ? colors.locked
              : brepRecord.color,
          groupKey: brepRecord.groupKey,
        }
      }
      const surfaceRecord = surfaceBatch?.recordOf?.(id) ?? null
      if (surfaceRecord !== null) {
        return {
          path: 'batch-surface',
          kind: surfaceRecord.kind,
          selected: surfaceRecord.selected === true,
          locked: surfaceRecord.locked === true,
          removed: surfaceRecord.removed === true,
          lod: surfaceRecord.lod,
          base: surfaceRecord.base,
          color: surfaceRecord.color === null ? null : [...surfaceRecord.color],
          vertexColors: surfaceRecord.sourceBaseColors !== null,
          groupKey: surfaceRecord.groupKey,
        }
      }
      const legacy = legacyStyleById.get(id)
      if (legacy !== undefined) {
        return {
          path: 'legacy',
          locked: legacy.locked === true,
          selected: legacy.entries.some((entry) => {
            const selectedHex = colors.selected
            return entry.material?.color?.getHex?.() === selectedHex
          }),
          colors: legacy.entries.map((entry) => entry.material?.color?.getHex?.() ?? null),
          opacities: legacy.entries.map((entry) => entry.material?.opacity ?? null),
        }
      }
      return null
    },
    // P2：最近一次场景增量结果（增量/回退原因；验收断言用）。
    sceneDeltaInfo: () => ({ ...lastSceneDeltaInfo }),
    /**
     * P2：渲染结果摘要（验收断言“增量与全量重建逐字段一致”）。
     *
     * 按 **id 逐项**混合后异或，与分块/记录顺序无关（增量更新不重排分块，
     * 全量重建可能因包围盒排序改变记录顺序，但同一个 id 的顶点/颜色/材质
     * 必须一致）。返回各桶的 `{count, hash}`，逐项相等才算渲染一致。
     */
    sceneDigest: () => sceneDigest(),
    // P295：大文档合批快照（验收断言"10 万曲线只画少量 LineSegments"）。
    batchInfo: () => {
      const info = curveBatch?.info?.() ?? {
        chunks: 0,
        segmentCount: 0,
        pointCount: 0,
        pickProxies: 0,
        segmentObjects: 0,
        pointObjects: 0,
      }
      return {
        batched: curveBatch !== null,
        ...info,
        curveCount: lastBatchPlanCounts.curves,
        pointCount: lastBatchPlanCounts.points,
        curveObjects: lastBatchPlanCounts.curveObjects,
        planReused: lastBatchPlanReused,
        fullRebuildCount,
        selectionRefreshCount,
        lastSelectionUpdates,
        dirtyUpdateCount,
        boxIndexSize: boxIndex?.length ?? 0,
        lastBoxSelect: { ...lastBoxSelectInfo },
      }
    },
    /**
     * P4：曲面/网格合批快照（验收断言“900 曲面只画少量 Mesh”）。
     * `fallbacks` 是显式回退的单对象（块图元/缺网格/坏网格），不静默画错。
     */
    surfaceBatchInfo: () => {
      const info = surfaceBatch?.info?.() ?? {
        groups: 0,
        chunks: 0,
        meshObjects: 0,
        edgeObjects: 0,
        drawObjects: 0,
        pickProxies: 0,
        records: 0,
        triangles: 0,
        vertices: 0,
        edgeVertices: 0,
        lodFull: 0,
        lodProxy: 0,
        materials: 0,
        edgeMaterials: 0,
      }
      return {
        active: surfaceBatchActive,
        enabled: surfaceBatchEnabled,
        threshold: surfaceBatchThreshold,
        ...info,
        candidates: lastSurfaceCandidates.length,
        batchedIds: surfaceBatchIds.size,
        entryCount: surfaceEntryById.size,
        fallbacks: surfaceFallbacks.map((fallback) => ({ ...fallback })),
        lodUpdates: surfaceLodUpdateCount,
        incrementalUpdates: surfaceIncrementalUpdates,
        selectionUpdates: surfaceSelectionUpdates,
      }
    },
    /** P4：按当前相机立即重算曲面 LOD（验收脚本/调试用；交互走 180ms 去抖）。 */
    refreshSurfaceLod: () => updateSurfaceBatchLod(),
    /** P4：锁定 LOD 档（像素对比/截图用；null 恢复自动）。 */
    setSurfaceLodLock: (lock) => setSurfaceLodLock(lock),
    // 供测试/调试读当前优先级表，不参与绘制。
    priority: GEO_PICK_PRIORITY,
  }
}
