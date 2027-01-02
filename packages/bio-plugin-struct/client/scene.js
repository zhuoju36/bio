/**
 * 视口的 **three.js 构建层**：把 `geometry.js` 算出来的点变成真三维图元。
 *
 * 与 `viewport.js` 的分工：
 *  - 这里只回答"一个构件/支座/箭头/标签长什么样"，不订阅 store、不管相机、
 *    不碰 DOM（除了 label 用的 canvas——那是贴图，不是叠在画布上的 HTML）；
 *  - 共享材质与单位箭头几何在 {@link createPalette} 里创建一次，重建模型时
 *    只换几何、不换材质，卸载时统一 `dispose()`。
 *
 * 所有"每帧/每次重建新建"的对象都挂 `userData.shared = false`（缺省），
 * {@link disposeObject} 会释放它们；共享对象标 `userData.shared = true`，
 * 由 palette 自己释放。漏掉这一步，切换工作区就会泄漏显存。
 */
import * as THREE from 'three'
import { LineMaterial } from '/vendor/jsm/lines/LineMaterial.js'
import { LineSegments2 } from '/vendor/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from '/vendor/jsm/lines/LineSegmentsGeometry.js'

import { FAT_LINE } from './fat-line.js'
import { releaseConeSpec } from './releases.js'
import { solidDisplayGeometry } from './solid-geometry.js'
import { perpendicularUnit, supportDofSymbols } from './support-symbols.js'
import {
  arrowLineSegments,
  arrowsOnQuad,
  forceArrow,
  helixPoints,
  normalize,
  plateFlat,
  plateSolid,
  plateSolidFlat,
  supportAxesTriad,
} from './geometry.js'
import {
  WIRE_NODE_PIXELS,
  WIRE_NODE_SELECTED_PIXELS,
  WIRE_STYLE,
  curveSegments,
  polylineSegments,
  wireMemberGeometry,
  wireNodeGeometry,
  wirePlateOutlineGeometry,
  wireSupportGeometry,
  writeWireMemberColors,
  writeWirePlateColors,
} from './wire.js'
import { TRANSLUCENT_SURFACE_MATERIAL, backFaceDimChunk } from './surface-display.js'

/**
 * 给面材质注入"背面压暗"：`DoubleSide` 下 `gl_FrontFacing` 为 false 时把颜色
 * 压一档（系数见 `SURFACE_BACK_FACE_DIM`），用来区分板 / 墙的正反方向。
 *
 * 只用于面材质（plate / translucentPlate）：框架杆件是闭合体，背面本来就看不见，
 * 不需要多一层 shader 判断。
 */
function withBackFaceDim(material) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>\n${backFaceDimChunk()}`,
    )
  }
  // 三个面材质注入的是同一段 GLSL，共用一个缓存键即可；不写这个键时 three
  // 也能按 onBeforeCompile 源码区分，但显式声明更稳。
  material.customProgramCacheKey = () => 'bio-surface-back-face-dim'
  return material
}

/** 统一材质。`shared` 标记让 `disposeObject` 在清空组时跳过它们。 */
export function createPalette() {
  const make = (material) => {
    material.userData.shared = true
    return material
  }
  const palette = {
    column: make(new THREE.MeshStandardMaterial({ color: 0x7aa2c8, metalness: 0.18, roughness: 0.62 })),
    beam: make(new THREE.MeshStandardMaterial({ color: 0x8fb8d8, metalness: 0.16, roughness: 0.58 })),
    // 板/墙：双面渲染，否则从下方看会"消失"（真软件里板永远可见）。
    plate: make(
      withBackFaceDim(
        new THREE.MeshStandardMaterial({
          color: 0x6f93b5,
          metalness: 0.1,
          roughness: 0.82,
          side: THREE.DoubleSide,
        }),
      ),
    ),
    /**
     * P14「半透」面：与 `plate` 同色同光照，但半透明且不写深度。
     *
     * 参数来自 `surface-display.js` 的 `TRANSLUCENT_SURFACE_MATERIAL`（纯数据，
     * Node 单测能钉住 opacity / depthWrite）；`depthWrite:false` 让同一块板
     * 的背面三角形与背后的框架线仍按深度正确显示，而不是被先画的半透面挡住。
     */
    translucentPlate: make(
      withBackFaceDim(
        new THREE.MeshStandardMaterial({
          color: 0x6f93b5,
          metalness: 0.1,
          roughness: 0.82,
          side:
            TRANSLUCENT_SURFACE_MATERIAL.side === 'double' ? THREE.DoubleSide : THREE.FrontSide,
          transparent: TRANSLUCENT_SURFACE_MATERIAL.transparent,
          opacity: TRANSLUCENT_SURFACE_MATERIAL.opacity,
          depthWrite: TRANSLUCENT_SURFACE_MATERIAL.depthWrite,
        }),
      ),
    ),
    /**
     * 只导荷面（`surface.behavior = 'none'`）的灰色填充。
     *
     * 这类面不参与刚度推导，只把荷载导到周边框架；画成和普通板/墙同色会让
     * 用户误以为它也是壳单元。灰色与壳/板的蓝色明显区分，但仍是中性面，
     * 不借用"未激活幽灵"的低透明度——用户要的是可读的灰面，不是隐藏。
     */
    loadOnlyPlate: make(
      withBackFaceDim(
        new THREE.MeshStandardMaterial({
          color: 0x8a9096,
          metalness: 0.05,
          roughness: 0.9,
          side: THREE.DoubleSide,
        }),
      ),
    ),
    /** 半透模式下的只导荷面：保持灰色，同时保留半透的透明与不写深度。 */
    translucentLoadOnlyPlate: make(
      withBackFaceDim(
        new THREE.MeshStandardMaterial({
          color: 0x8a9096,
          metalness: 0.05,
          roughness: 0.9,
          side:
            TRANSLUCENT_SURFACE_MATERIAL.side === 'double' ? THREE.DoubleSide : THREE.FrontSide,
          transparent: TRANSLUCENT_SURFACE_MATERIAL.transparent,
          opacity: TRANSLUCENT_SURFACE_MATERIAL.opacity,
          depthWrite: TRANSLUCENT_SURFACE_MATERIAL.depthWrite,
        }),
      ),
    ),
    selected: make(
      new THREE.MeshStandardMaterial({
        color: 0x4cc2ff,
        metalness: 0.25,
        roughness: 0.35,
        emissive: 0x123c52,
      }),
    ),
    /** 选中的面：填充 / 半透明面从背面看也不能消失，必须双面。 */
    selectedPlate: make(
      new THREE.MeshStandardMaterial({
        color: 0x4cc2ff,
        metalness: 0.25,
        roughness: 0.35,
        emissive: 0x123c52,
        side: THREE.DoubleSide,
      }),
    ),
    ghost: make(
      new THREE.MeshStandardMaterial({
        color: 0x2c3947,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    ),
    /** 未激活面的半透明幽灵：同样双面，别把板/墙从下方看没了。 */
    ghostPlate: make(
      new THREE.MeshStandardMaterial({
        color: 0x2c3947,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    ),
    ghostEdge: make(
      new THREE.LineDashedMaterial({
        color: 0x5d7f9a,
        transparent: true,
        opacity: 0.55,
        dashSize: 0.16,
        gapSize: 0.1,
      }),
    ),
    edge: make(new THREE.LineBasicMaterial({ color: 0x9fe8ff })),
    // 连接（Link）线（P7.4）：基础批次用顶点色（按组着色 / 默认色都写在
    // attribute 里，材质只建一次）；选中 / 编组高亮用另一根共享材质。
    linkBase: make(new THREE.LineBasicMaterial({ vertexColors: true })),
    handle: make(
      new THREE.MeshStandardMaterial({
        color: 0x86e9ff,
        emissive: 0x1d7f9e,
        metalness: 0.2,
        roughness: 0.4,
      }),
    ),
    support: make(new THREE.MeshStandardMaterial({ color: 0x5f6b78, metalness: 0.1, roughness: 0.9 })),
    supportPlate: make(
      new THREE.MeshStandardMaterial({ color: 0x46515c, metalness: 0.12, roughness: 0.85 }),
    ),
    spring: make(new THREE.MeshStandardMaterial({ color: 0x7c8d9e, metalness: 0.35, roughness: 0.5 })),
    // 局部三轴：纯色基本材质（不受光照影响），x 红 / y 绿 / z 蓝是工程约定。
    axisX: make(new THREE.MeshBasicMaterial({ color: 0xff5a5a })),
    axisY: make(new THREE.MeshBasicMaterial({ color: 0x4dd25a })),
    axisZ: make(new THREE.MeshBasicMaterial({ color: 0x5a9bff })),
    /**
     * 端部释放标记（用户裁决：绿色圆锥，不区分释放了哪个自由度）。
     *
     * 用 `MeshBasicMaterial` 而不是受光材质：绿色是"释放"的语义色，不能被
     * 光照的明暗改变色相；开启深度测试（默认 true）与支座 / 荷载箭头一致，
     * 被构件挡住时该看不见就看不见。
     */
    release: make(new THREE.MeshBasicMaterial({ color: 0x35d17c })),
    // P313：荷载箭头改线段后用**顶点色**（按量值着色），整批共享一个材质。
    // 旧的实体箭头材质已移除：荷载层不再建 Mesh，避免大规模模型的 draw call。
    loadArrows: make(new THREE.LineBasicMaterial({ vertexColors: true })),
    /**
     * ADR-0070 M1：轴线叠加层（一个批次画全部轴线，顶点色区分选中）。
     *
     * 低饱和灰绿基础色 / 琥珀选中色，与构件蓝、结点白、局部轴红绿蓝都不同；
     * `depthTest` 保持默认 true（轴线是三维参照，按真实遮挡关系显示），
     * `transparent` 让它与构件交叉处仍能看清。线宽是 WebGL 的 1px（足够"细线"，
     * 且不引入 Line2 的第二套材质/几何）。
     */
    axisBase: make(
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
      }),
    ),
    /**
     * DXF / DWG 参照叠加层（只读显示层）：顶点色按每条参照的配置写，
     * 比轴线更淡（opacity 0.72），让结构模型仍是视觉主体；不参与拾取。
     */
    referenceBase: make(
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
      }),
    ),
    // P361：局部坐标轴短线（一个类别一个批次，顶点色 u 红 / v 绿 / w 蓝）。
    // 不写深（深度测试关闭）是为了让短轴不被截面挡住；不参与拾取。
    localAxes: make(
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      }),
    ),
    deformed: make(
      new THREE.LineBasicMaterial({
        color: 0xffb454,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      }),
    ),
    flag: make(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    ),
    flagCurve: make(new THREE.LineBasicMaterial({ color: 0xcfe9ff, transparent: true, opacity: 0.9 })),
    /**
     * 点线模式的**内力填充带**材质（整场一个 Mesh，见 `result-reuse.js`）。
     *
     * 与实体模式的 `flag` 分开是有意的：实体模式没有"线框骨架"可挡，0.72
     * 的填充更易读；点线模式里构件轴线和选中高亮才是骨架，填充必须让位：
     *  - opacity 0.45（更低）：半透明到能看见线，又不至于淡成没有；
     *  - depthWrite:false + polygonOffset：把填充往深度后方推一点，同一位置的
     *    构件轴线/选中线因此赢得深度测试，压在填充带之上；
     *  - DoubleSide：旗面绕向随构件的基线方向（from→to）变化，单面会让一半
     *    构件从正面看直接消失；
     *  - forceSinglePass：three 对「透明 + DoubleSide」默认拆成背面/正面两次
     *    draw call 来改善排序；填充带是一个批次、构件之间本就不保证严格排序，
     *    这里要的是 1 个 draw call，所以强制单次提交（否则 2250 构件会多 1 次
     *    draw call，违背"填充带只许 +1"）；
     *  - renderOrder 在视口里设为 5（低于曲线批次的 999/1000）。
     */
    wireFlag: make(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        forceSinglePass: true,
      }),
    ),
    /**
     * 变形图里的**填充面**材质（P157）。
     *
     * 无光照（MeshBasicMaterial）：顶点色直接就是云图色，不受灯光改变色相——
     * 否则同一份 |u| 在亮/暗面上会读成两个值，与框架的线色对不上。
     * 半透明 + `depthWrite:false` + 双面：面后面的框架盒/线仍然可见，
     * 变形图是"叠加在构架上的云图"，不是把构架盖掉。
     * `forceSinglePass` 的理由同 `wireFlag`：透明 + DoubleSide 默认拆两次
     * draw call，这里只要一层。
     */
    deformedSurface: make(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        forceSinglePass: true,
      }),
    ),
    cloud: make(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.1, roughness: 0.7 })),
    /** 应力 / 结果云图下的填充 / 实体面：双面可见（框架实体继续用 `cloud`）。 */
    cloudPlate: make(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.1,
        roughness: 0.7,
        side: THREE.DoubleSide,
      }),
    ),
    /**
     * P14：半透面在应力 / 结果色视图下的云图材质。
     *
     * 与 `cloud` 的区别只有一个：保持半透明。不能复用不透明 `cloud`——那会
     * 把"半透"悄悄变回"填充"，用户切到半透却看到一块实心板。
     * `forceSinglePass` 理由同 `wireFlag`（透明 + DoubleSide 默认拆两次 draw）。
     */
    translucentCloud: make(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: TRANSLUCENT_SURFACE_MATERIAL.opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        forceSinglePass: true,
      }),
    ),
    // ── 点线（wire）模式 ──────────────────────────────────
    // 顶点色写在线框几何里，材质只要一份；整批构件 / 板 / 支座各一次 draw call。
    wireMember: make(new THREE.LineBasicMaterial({ vertexColors: true })),
    wirePlate: make(new THREE.LineBasicMaterial({ vertexColors: true })),
    wireSupport: make(new THREE.LineBasicMaterial({ vertexColors: true })),
    // 节点半径恒定（`sizeAttenuation: false`）：缩放相机时点不会忽大忽小。
    wireNode: make(
      new THREE.PointsMaterial({
        size: WIRE_NODE_PIXELS,
        sizeAttenuation: false,
        vertexColors: true,
      }),
    ),
    // 选中节点单独一批：同一个材质的 size 是全局的，想"更大"只能换对象。
    wireNodeSelected: make(
      new THREE.PointsMaterial({
        size: WIRE_NODE_SELECTED_PIXELS,
        sizeAttenuation: false,
        vertexColors: true,
      }),
    ),
    /**
     * 选中构件的**单层 3px 粗线**（线框模式；几何每次选择变化重建）。
     *
     * WebGL 普通 `LineBasicMaterial` 的线宽只可靠支持 1px，所以选中集合使用
     * `LineSegments2` + `LineMaterial`。`linewidth` 的单位是 **CSS px**，必须
     * 配合 `resolution`（见 {@link palette.setLineResolution}）才能保持粗细。
     *
     * 不加光晕/透明混合：只画一层实色 3px 线。普通构件仍走 1px 批次，粗线
     * 只覆盖选中集合；`depthTest: true` 保留遮挡，`depthWrite: false` 不和
     * 普通线抢深度，`polygonOffset` 压住与原线共面时的闪烁。
     */
    selectionLine: make(
      new LineMaterial({
        color: new THREE.Color().setRGB(...WIRE_STYLE.selected),
        linewidth: FAT_LINE.selectedLineWidthPx,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    ),
    // 结果叠加：变形线（橙）与内力曲线（浅蓝）在线框模式下各合成一个批次。
    wireDeformed: make(
      new THREE.LineBasicMaterial({
        color: 0xffb454,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      }),
    ),
    wireCurve: make(
      new THREE.LineBasicMaterial({ color: 0xcfe9ff, transparent: true, opacity: 0.9 }),
    ),
    /**
     * 变形云图（按位移值着色）的线与点。
     *
     * 顶点色写在几何里，材质只需**一份**：实体模式逐构件建 `Line`、点线模式
     * 压成一个 `LineSegments`，两者共用同一份 `LineBasicMaterial`。`depthTest:
     * false` 与原来的橙色变形线一致——变形图叠在原构形上，必须始终可见。
     */
    deformedContour: make(
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      }),
    ),
    // 结点必须是恒定像素尺寸（sizeAttenuation:false）且同色阶渲染；大小与
    // 原构形结点一致（WIRE_NODE_PIXELS），不因"变形图"而变大。
    nodeContour: make(
      new THREE.PointsMaterial({
        size: WIRE_NODE_PIXELS,
        sizeAttenuation: false,
        vertexColors: true,
        depthTest: false,
      }),
    ),
    // 单位箭头：所有箭头共用两件几何，靠 mesh.scale 变粗细长短。
    unitShaft: make(new THREE.CylinderGeometry(1, 1, 1, 10)),
    unitHead: make(new THREE.ConeGeometry(1, 1, 14)),
    // 工作平面网格：颜色写在顶点色里（次格 / 主格 / u、v 轴各一色），
    // 所以整张网格只要一次 draw call，也就只该有一份材质。
    workplaneGrid: make(
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    ),
  }
  palette.unitShaft.userData.shared = true
  palette.unitHead.userData.shared = true

  /**
   * 同步选中粗线材质的视口分辨率（CSS px）。
   *
   * 窗口/面板尺寸变了必须调用：`LineMaterial` 用 `resolution` 把 linewidth
   * 换算到裁剪空间，不更新的话缩放后粗细会按旧分辨率错乱。
   * 像素比不参与：`linewidth` 的口径就是 CSS px（与 `setSize(width, height)`
   * 的 CSS 尺寸一致）。
   */
  palette.setLineResolution = (width, height) => {
    const w = Number.isFinite(width) && width > 0 ? width : 1
    const h = Number.isFinite(height) && height > 0 ? height : 1
    palette.selectionLine.resolution.set(w, h)
  }
  palette.setLineResolution(1, 1)

  palette.dispose = () => {
    for (const value of Object.values(palette)) {
      if (value !== null && typeof value === 'object' && typeof value.dispose === 'function') {
        value.dispose()
      }
    }
  }
  return palette
}

/**
 * 释放一棵对象树里**非共享**的几何、材质与贴图。
 *
 * 共享材质（palette）不在这里释放：重建模型时它们还要继续用；
 * 卸载面板时 palette 自己 `dispose()`。
 */
export function disposeObject(root) {
  if (root === null || root === undefined) return
  root.traverse?.((object) => {
    const geometry = object.geometry
    if (geometry !== undefined && geometry !== null && geometry.userData?.shared !== true) {
      geometry.dispose()
    }
    const material = object.material
    if (material === undefined || material === null) return
    for (const item of Array.isArray(material) ? material : [material]) {
      if (item === null || item === undefined || item.userData?.shared === true) continue
      if (item.map !== undefined && item.map !== null) item.map.dispose()
      if (typeof item.dispose === 'function') item.dispose()
    }
  })
}

/** 深色渐变背景（真实软件里没有纯色天空，渐变让画面有纵深）。 */
export function gradientTexture(top = '#0d1218', bottom = '#0b1015') {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 256
  const context = canvas.getContext('2d')
  if (context === null) return null
  const gradient = context.createLinearGradient(0, 0, 0, canvas.height)
  gradient.addColorStop(0, top)
  gradient.addColorStop(1, bottom)
  context.fillStyle = gradient
  context.fillRect(0, 0, canvas.width, canvas.height)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

/**
 * 由二维截面轮廓构造**单位长度**棱柱的几何缓存。
 *
 * 为什么是单位长度而不是“按每根构件长度建几何”：
 *  - 同一份截面的几何可以给成千上万根构件复用（100k 构件只多几千个
 *    `Mesh`，几何只有“不同截面”那么多份）；
 *  - 长度用 `mesh.scale.z` 表达，three 的法线矩阵会自动按非均匀缩放修正，
 *    侧面/端面法线仍然正确；
 *  - 缓存键是 `profile.key`（形状 + 参数 + outline），参数顺序不同不会重复建。
 *
 * 圆环 / 箱形用 `Shape + holes`（孔洞朝向在 `section-profile.js` 里已统一成
 * 顺时针），三角化交给 three 的 Earcut；H / 槽钢 / 角钢 / Z 是凹多边形，
 * 沿轮廓挤出，不再用外接矩形近似。
 *
 * 缓存上限之外**不驱逐**：正在被 `Mesh` 引用的几何被 dispose 会让画面突然
 * 缺构件。超过上限时新轮廓不缓存（`shared=false`，随 Mesh 一起释放），
 * 保证“缓存满”只损失复用、不破坏正在显示的模型。
 *
 * @param {{maxEntries?: number}} [options]
 * @returns {{geometry: (profile: object) => THREE.BufferGeometry,
 *            size: () => number, dispose: () => void}}
 */
export function createSectionGeometryCache(options = {}) {
  const maxEntries =
    Number.isFinite(options.maxEntries) && options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : 512
  const entries = new Map()

  const build = (profile) => {
    if (
      profile === null ||
      typeof profile !== 'object' ||
      !Array.isArray(profile.outline) ||
      profile.outline.length < 3
    ) {
      return null
    }
    // 轮廓点约定为 `(w, v)`（`w` 沿截面宽 `bDir`，`v` 沿截面高 `hDir`，满足 `u × v = w`）。
    // `buildMemberMesh` 使用右手正交旋转矩阵 `[-width, height, axis]`（`(-w) × v = +u`，det = +1），
    // 因此挤出草图把 `x` 取反为 `(-w, v)` 并反序保持外环逆时针 / 孔洞顺时针：
    // 世界落点 = `(-point[0]) * (-width) + point[1] * height + z * axis`，与 `(w, v)` 完全重合。
    const shape = new THREE.Shape(
      [...profile.outline].reverse().map((point) => new THREE.Vector2(-point[0], point[1])),
    )
    if (Array.isArray(profile.holes) && profile.holes.length > 0) {
      shape.holes = profile.holes.map(
        (ring) => new THREE.Path([...ring].reverse().map((point) => new THREE.Vector2(-point[0], point[1]))),
      )
    }
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: 1,
      bevelEnabled: false,
      steps: 1,
      curveSegments: 1,
    })
    // 单位棱柱沿 +z 从 0 挤到 1；平移半格让中点在原点，`mesh.scale.z = 杆长`
    // 之后两端正好落在 frame.from / frame.to。
    geometry.translate(0, 0, -0.5)
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    geometry.userData.shared = true
    return geometry
  }

  return {
    geometry(profile) {
      const key = profile !== null && typeof profile === 'object' ? profile.key : undefined
      if (typeof key !== 'string' || key === '') {
        // 没有稳定键的轮廓不进缓存；几何随 Mesh 一起释放。
        const geometry = build(profile)
        if (geometry !== null) geometry.userData.shared = false
        return geometry
      }
      const cached = entries.get(key)
      if (cached !== undefined) return cached
      const geometry = build(profile)
      if (geometry === null) return null
      if (entries.size < maxEntries) {
        entries.set(key, geometry)
      } else {
        // 缓存满：这次不缓存，交给 Mesh 自己释放（不驱逐正在使用的几何）。
        geometry.userData.shared = false
      }
      return geometry
    },
    size: () => entries.size,
    /**
     * 清空缓存并释放几何（P339：文档/截面变化后实体轮廓必须重建）。
     *
     * 与 `dispose()` 的区别只在语义：调用方仍会继续用这个缓存实例重建，
     * 不是卸载视口。调用时机必须在旧 Mesh 已经移出场景之后（否则会先释放
     * 仍在渲染的几何）。
     */
    clear() {
      for (const geometry of entries.values()) geometry.dispose()
      entries.clear()
    },
    dispose() {
      for (const geometry of entries.values()) geometry.dispose()
      entries.clear()
    },
  }
}

/**
 * 实体构件：按**真实截面轮廓**沿杆轴挤出的棱柱。
 *
 * 局部坐标映射与旧盒子一致：`x` 沿截面宽（`bDir`）、`y` 沿截面高（`hDir`）、
 * `z` 沿杆轴；剖面已在 `section-profile.js` 平移成形心，因此形心落在杆轴上。
 * `frame` 由 `geometry.js` 的 `memberSolidFrame` 给出，已经吃了 i/j 端部
 * 全局偏移并按 beta 定了截面朝向；这里只负责“轮廓 → 几何 → 摆放”。
 *
 * @param {object|null} frame {@link memberFrame} 的实体版（含偏移后的端点）
 * @param {object|null} profile `section-profile.js` 的二维轮廓
 * @param {THREE.Material} material
 * @param {ReturnType<typeof createSectionGeometryCache>} geometries 几何缓存
 * @returns {{mesh: THREE.Mesh, frame: object}|null} 零长 / 无轮廓时 `null`
 */
export function buildMemberMesh(frame, profile, material, geometries) {
  if (frame === null || typeof frame !== 'object') return null
  if (!(frame.length > 1e-6)) return null
  const geometry = geometries.geometry(profile)
  if (geometry === null) return null
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.set(frame.center[0], frame.center[1], frame.center[2])
  // `frame.basis` 满足 SAP2000 右手系 `axis(u) × height(v) = width(w)`，
  // 所以 `[-width, height, axis]` 是 det = +1 的纯旋转矩阵；配合 `createSectionGeometryCache`
  // 中草图 `x = -w` 取反，把截面 `(w, v)` 无镜像地映射到世界 `(width, height)`。
  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(-frame.basis.width[0], -frame.basis.width[1], -frame.basis.width[2]),
    new THREE.Vector3(...frame.basis.height),
    new THREE.Vector3(...frame.basis.axis),
  )
  mesh.quaternion.setFromRotationMatrix(basis)
  mesh.scale.set(1, 1, frame.length)
  if (profile !== null && typeof profile === 'object') {
    if (typeof profile.shape === 'string') mesh.userData.sectionShape = profile.shape
    if (typeof profile.key === 'string') mesh.userData.sectionKey = profile.key
  }
  return { mesh, frame }
}

/**
 * 板 / 墙：有厚度的薄片（棱柱），双面材质。
 *
 * 展示几何按三角形展开、每个三角形使用独立平面法向（见 {@link plateSolidFlat}），
 * 避免共享顶点把侧面法向平均进顶面角点，实体模式出现三角形暗角。
 *
 * @param {number[][]} corners
 * @param {number} thickness
 * @param {THREE.Material} material
 * @param {number} memberId
 * @returns {THREE.Mesh|null}
 */
export function buildPlateMesh(corners, thickness, material, memberId) {
  const solid = plateSolid(corners, thickness)
  if (solid === null) return null
  // 逐三角形平面法向：plateSolid 的共享顶点在 computeVertexNormals 后会把侧面
  // 法向平均进顶面角点，实体模式下每块板会出现三角形暗角。展示几何改用
  // non-indexed 的 flat 版本，`plateSolid` 索引几何仍供纯几何测试使用。
  const flat = plateSolidFlat(solid)
  if (flat === null) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(flat.positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(flat.normals, 3))
  const mesh = new THREE.Mesh(geometry, material)
  mesh.userData.memberId = memberId
  mesh.userData.plate = true
  return mesh
}

/**
 * 体块（solid）：直接由 4 / 8 个单元顶点构造的封闭表面网格。
 *
 * 体块没有"轴线 + 截面"，不能走 {@link buildMemberMesh} 的挤出路径。
 * 几何按三角面展开、每个面独立平面法向（{@link solidDisplayGeometry}），
 * 法向已朝外，因此与框架共用 FrontSide 材质也不会出现外表面被剔除。
 *
 * @param {number[][]} vertices 4（tet4）或 8（hex8）个三维点（米）
 * @param {THREE.Material} material
 * @param {number} memberId 文档构件 id
 * @returns {THREE.Mesh|null} 顶点非有限 / 数量不对 / 体积为零时返回 `null`
 */
export function buildSolidBodyMesh(vertices, material, memberId) {
  const geometry = solidDisplayGeometry(vertices)
  if (geometry === null) return null
  const buffer = new THREE.BufferGeometry()
  buffer.setAttribute('position', new THREE.BufferAttribute(geometry.positions, 3))
  buffer.setAttribute('normal', new THREE.BufferAttribute(geometry.normals, 3))
  buffer.computeBoundingBox()
  buffer.computeBoundingSphere()
  const mesh = new THREE.Mesh(buffer, material)
  mesh.userData.memberId = memberId
  mesh.userData.solidBody = true
  mesh.userData.solidKind = geometry.kind
  return mesh
}

/**
 * 板 / 墙的**零厚度**平面（P339「填充」显示模式）。
 *
 * 和 {@link buildPlateMesh} 的区别只有一个：不挤出板厚。用户裁决
 * "填充不显示厚度、实体才按厚度挤出"，所以填充模式不能再复用棱柱几何。
 *
 * @param {number[][]} corners 3 或 4 个角点
 * @param {THREE.Material} material 双面材质
 * @param {number} memberId 文档构件 id
 * @returns {THREE.Mesh|null}
 */
export function buildFlatPlateMesh(corners, material, memberId) {
  const flat = plateFlat(corners)
  if (flat === null) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(flat.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(flat.indices, 1))
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const mesh = new THREE.Mesh(geometry, material)
  mesh.userData.memberId = memberId
  mesh.userData.plate = true
  return mesh
}

/** 由结点的支座属性判断该画哪种三维符号。 */
export function supportKindOf(record) {
  const support = record?.support
  const springs = Array.isArray(support?.springs) ? support.springs : []
  if (springs.some((value) => typeof value === 'number' && Number.isFinite(value) && value > 0)) {
    return 'spring'
  }
  const fixed = Number.isFinite(support?.fixed) ? support.fixed : 0
  if ((fixed & 0b111111) === 0b111111) return 'fixed'
  if ((fixed & 0b111) === 0b111) return 'pinned'
  if ((fixed & 0b100) === 0b100) return 'roller'
  return 'generic'
}

/**
 * 支座的三维表示：**逐自由度符号**。
 *
 * 旧实现只按 `supportKindOf` 画一个墩 / 锥 / 滚轴 / 弹簧，看不出"到底约束了
 * 哪几个方向"；现在由 {@link supportDofSymbols} 按 `fixed` 掩码与 `springs`
 * 生成：
 *  - 平动固定 → 沿轴直箭头（轴色）+ 根部挡板；
 *  - 转动固定 → 绕轴圆弧（约 270°）+ 箭头（轴色）；
 *  - 弹簧自由度 → 沿轴短螺旋（`palette.spring`）；
 *  - 无约束自由度不画；全 6 固定 = 三直箭头 + 三环（不是只画一个墩）。
 *
 * 保留一个**小基座**（掩码非空时）：它只表示"这里是个支座"，不表达约束种类，
 * 避免每个自由度符号各自画一块板。弹簧支座（掩码 0）不画基座，只画弹簧。
 *
 * 尺寸全部随 `unit`（米）缩放；符号从节点向外 / 向下画，不深入模型内部。
 * `userData.supportKind` 仍保留（旧选择/诊断代码读它），并新增
 * `userData.supportSymbols` 记录逐自由度符号，供调试与单测断言。
 *
 * @param {object} record 结点支座记录（`{ joint, support, csys }`，ADR-0057）
 * @param {number[]} node 节点坐标（米）
 * @param {number} unit 符号尺度（随模型尺寸变化）
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.Group}
 */
export function buildSupportGroup(record, node, unit, palette) {
  const group = new THREE.Group()
  const built = supportDofSymbols(record, node, unit)
  const u = built.unit
  const [x, y, z] = node
  const kind = supportKindOf(record)
  group.userData.supportKind = kind
  group.userData.supportMask = built.mask
  group.userData.supportSprings = [...built.springs]
  group.userData.supportSymbols = built.symbols.map((symbol) => ({
    kind: symbol.kind,
    dof: symbol.dof,
    axis: symbol.axis,
  }))
  group.userData.station = [x, y, z]

  const addMesh = (geometry, material, position, quaternion) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(position[0], position[1], position[2])
    if (quaternion !== undefined) mesh.quaternion.copy(quaternion)
    group.add(mesh)
    return mesh
  }

  // 掩码非空时保留一个小基座：支座轮廓仍然存在，但**只用符号表达约束种类**。
  if (built.mask !== 0) {
    const pedestalHeight = 0.42 * u
    addMesh(
      new THREE.BoxGeometry(0.92 * u, 0.92 * u, pedestalHeight),
      palette.support,
      [x, y, z - pedestalHeight / 2],
    )
    addMesh(
      new THREE.BoxGeometry(1.3 * u, 1.3 * u, 0.14 * u),
      palette.supportPlate,
      [x, y, z - pedestalHeight - 0.07 * u],
    )
  }

  const axisMaterials = { axisX: palette.axisX, axisY: palette.axisY, axisZ: palette.axisZ }
  const materialOf = (colorKey) =>
    colorKey === 'spring' ? palette.spring : (axisMaterials[colorKey] ?? palette.support)

  for (const symbol of built.symbols) {
    if (symbol.kind === 'translation') {
      // 直箭头：从节点外侧出发，指向"顶住约束面"的方向。
      const arrow = buildArrow(
        {
          tip: [
            symbol.origin[0] + symbol.direction[0] * symbol.length,
            symbol.origin[1] + symbol.direction[1] * symbol.length,
            symbol.origin[2] + symbol.direction[2] * symbol.length,
          ],
          origin: symbol.origin,
          direction: symbol.direction,
          length: symbol.length,
        },
        materialOf(symbol.colorKey),
        palette,
      )
      if (arrow !== null) group.add(arrow)
      // 端部挡板：与箭头同向的小方块，读作"锚板 / 挡块"。
      const stop = new THREE.Mesh(
        new THREE.BoxGeometry(symbol.stopSize, symbol.stopSize, symbol.stopSize * 0.34),
        palette.supportPlate,
      )
      stop.position.set(
        symbol.origin[0],
        symbol.origin[1],
        symbol.origin[2],
      )
      stop.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        new THREE.Vector3(...symbol.direction),
      )
      group.add(stop)
      continue
    }

    if (symbol.kind === 'rotation') {
      // 环：TorusGeometry 默认在局部 XY 平面、绕 +Z；把局部 x→basisU、y→basisV、
      // z→normal 后，圆弧起点与 `rotationArcPoint` 的 θ=startAngle 对齐。
      const torus = new THREE.TorusGeometry(
        symbol.radius,
        symbol.tube,
        8,
        48,
        symbol.arc,
      )
      const mesh = new THREE.Mesh(torus, materialOf(symbol.colorKey))
      mesh.position.set(...symbol.center)
      mesh.quaternion.setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(
          new THREE.Vector3(...symbol.basisU),
          new THREE.Vector3(...symbol.basisV),
          new THREE.Vector3(...symbol.normal),
        ),
      )
      mesh.rotateZ(symbol.startAngle)
      group.add(mesh)
      const head = new THREE.Mesh(
        new THREE.ConeGeometry(0.09 * u, 0.22 * u, 12),
        materialOf(symbol.colorKey),
      )
      head.position.set(...symbol.head.position)
      head.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(...symbol.head.direction),
      )
      group.add(head)
      continue
    }

    if (symbol.kind === 'spring') {
      // 短螺旋：先在局部 +Z 上生成，再按 (e1, e2, direction) 旋转到目标轴。
      const direction = symbol.direction
      const e1 = perpendicularUnit(direction)
      const e2 = [
        direction[1] * e1[2] - direction[2] * e1[1],
        direction[2] * e1[0] - direction[0] * e1[2],
        direction[0] * e1[1] - direction[1] * e1[0],
      ]
      const local = helixPoints({
        center: [0, 0, 0],
        height: symbol.length,
        radius: symbol.radius,
        coils: symbol.coils,
        segments: 110,
      })
      const points = local.map((point) => [
        symbol.origin[0] + e1[0] * point[0] + e2[0] * point[1] + direction[0] * point[2],
        symbol.origin[1] + e1[1] * point[0] + e2[1] * point[1] + direction[1] * point[2],
        symbol.origin[2] + e1[2] * point[0] + e2[2] * point[1] + direction[2] * point[2],
      ])
      if (points.length >= 4) {
        const curve = new THREE.CatmullRomCurve3(
          points.map((point) => new THREE.Vector3(...point)),
        )
        addMesh(new THREE.TubeGeometry(curve, 140, 0.055 * u, 6, false), palette.spring, [0, 0, 0])
      }
    }
  }
  return group
}

/**
 * 一根三维箭头：圆柱杆 + 圆锥头，沿 `direction` 指向 `tip` 一侧。
 *
 * `ArrowHelper` 的杆是 `Line`（线宽恒为 1px，缩放后看不见），所以自建
 * 圆柱+圆锥——这才是"真三维箭头"，旋转、遮挡、光照都正常。
 *
 * @param {{tip:number[], origin:number[], direction:number[], length:number}} arrow
 * @param {THREE.Material} material
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.Group|null}
 */
export function buildArrow(arrow, material, palette) {
  if (arrow === null || arrow === undefined) return null
  const direction = normalize(arrow.direction, [0, 0, 1])
  const length = arrow.length
  if (!Number.isFinite(length) || length <= 1e-6) return null
  const headLength = Math.min(length * 0.42, length)
  const shaftLength = Math.max(length - headLength, 1e-6)
  const radius = Math.max(length * 0.045, 0.012)
  const headRadius = radius * 2.3

  const group = new THREE.Group()
  group.position.set(arrow.origin[0], arrow.origin[1], arrow.origin[2])
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...direction))

  const shaft = new THREE.Mesh(palette.unitShaft, material)
  shaft.scale.set(radius, shaftLength, radius)
  shaft.position.set(0, shaftLength / 2, 0)
  group.add(shaft)

  const head = new THREE.Mesh(palette.unitHead, material)
  head.scale.set(headRadius, headLength, headRadius)
  head.position.set(0, shaftLength + headLength / 2, 0)
  group.add(head)
  return group
}

/**
 * 一个**端部释放标记**：绿色圆锥，圆锥尖端与框架杆端重合、锥体朝杆内展开。
 *
 * 数据来自 `releases.js` 的纯函数 `releaseMarkerRecords`（只回答"哪些端部、
 * 点在哪儿、朝哪"）；这里只负责把它变成 three 对象。`unit` 由视口按模型
 * 包围盒算（与支座 / 局部轴同一口径），因此缩放模型时标记随模型一起缩放，
 * 不依赖固定像素。
 *
 * @param {{memberId:number, end:'i'|'j', point:number[], direction:number[]}} record
 * @param {number} unit 箭头长度（米，随模型尺度）
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.Group|null} 坏记录返回 null（视口不因一个标记白屏）
 */
export function buildReleaseMarker(record, unit, palette) {
  const cone = releaseConeSpec(record, unit)
  if (cone === null) return null
  const group = new THREE.Group()
  // 尖端在杆端；local +Y 指向杆内（releaseConeSpec 已把端的朝外方向翻转），
  // 锥体再翻 180° 让底部落在 +Y 上、锥尖落在组原点。用户裁决：只保留圆锥，
  // 不再有圆柱杆；随后又要求圆锥底在框架线内。
  group.position.set(cone.tip[0], cone.tip[1], cone.tip[2])
  group.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(cone.direction[0], cone.direction[1], cone.direction[2]),
  )
  const head = new THREE.Mesh(palette.unitHead, palette.release)
  head.scale.set(cone.radius, cone.height, cone.radius)
  head.rotation.x = Math.PI
  head.position.set(0, cone.height / 2, 0)
  group.add(head)
  // 标记身份留在 userData 里：诊断 / 将来做悬停时不必再从几何反推。
  group.userData.release = { memberId: record.memberId, end: record.end }
  return group
}

/**
 * 批量把箭头变成**一个**带顶点色的 `LineSegments`（P313 荷载箭头）。
 *
 * 与 {@link buildArrowRow} 的区别只在渲染成本：这里一条荷载（一排箭头 /
 * 一片面荷载）只产生 1 个 draw call，不再是一支箭头 2 个 Mesh。颜色由调用方
 * 按荷载量值算好（同一条荷载内的箭头同色），写进顶点色 attribute。
 *
 * @param {{tip?:number[], origin?:number[], direction:number[], length:number}[]} arrows
 * @param {[number, number, number]} color 线性 0..1 的 RGB
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.LineSegments|null} 没有有效线段时返回 null（不建空对象）
 */
export function buildArrowLineRow(arrows, color, palette) {
  if (!Array.isArray(arrows) || arrows.length === 0) return null
  const rgb = Array.isArray(color) && color.length === 3 ? color : [0.96, 0.84, 0.2]
  const points = []
  const colors = []
  for (const arrow of arrows) {
    for (const [from, to] of arrowLineSegments(arrow)) {
      points.push(from[0], from[1], from[2], to[0], to[1], to[2])
      colors.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2])
    }
  }
  if (points.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3))
  const object = new THREE.LineSegments(geometry, palette.loadArrows)
  object.userData.loadArrow = true
  return object
}

/**
 * 单支荷载箭头（线框）：结点荷载 / 自重共用。
 *
 * @param {number[]} point 尖端（荷载作用点）
 * @param {number[]} dir 力的单位方向
 * @param {number} length
 * @param {[number, number, number]} color 线性 0..1
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.LineSegments|null}
 */
export function buildNodalArrowLine(point, dir, length, color, palette) {
  const arrow = forceArrow({ point, dir, length })
  return arrow === null ? null : buildArrowLineRow([arrow], color, palette)
}

/**
 * 把 {@link arrowsAlong}/{@link arrowsOnQuad}/{@link forceArrow} 的结果批量变成箭头。
 *
 * @param {{tip:number[], origin:number[], direction:number[], length:number}[]} arrows
 * @param {THREE.Material} material
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.Group}
 */
export function buildArrowRow(arrows, material, palette) {
  const group = new THREE.Group()
  for (const arrow of arrows) {
    const built = buildArrow(arrow, material, palette)
    if (built !== null) group.add(built)
  }
  return group
}

/**
 * 支座局部三轴：三支箭头（x 红 / y 绿 / z 蓝），从节点出发。
 *
 * 复用荷载箭头的 `unitShaft` / `unitHead` 共享几何——三轴长度固定 0.25 m，
 * 不需要再为它建一套几何；每支一个 `Group`，便于将来做选中高亮。
 *
 * @param {{x:number[],y:number[],z:number[]}} axes 单位正交右手基
 * @param {number[]} node 节点坐标（米）
 * @param {number} length 箭头长度（米；约 0.25）
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.Group|null} 坏轴 / 坏节点返回 null（视口不因一条坏支座白屏）
 */
export function buildSupportAxesTriad(axes, node, length, palette) {
  const triad = supportAxesTriad(axes, node, length)
  if (triad === null) return null
  const materials = { x: palette.axisX, y: palette.axisY, z: palette.axisZ }
  const group = new THREE.Group()
  group.userData.supportAxes = true
  for (const arrow of triad.arrows) {
    const built = buildArrow(
      {
        tip: arrow.to,
        origin: arrow.from,
        direction: arrow.dir,
        length: triad.length,
      },
      materials[arrow.axis],
      palette,
    )
    if (built === null) continue
    built.userData.axis = arrow.axis
    group.add(built)
  }
  return group.children.length === 0 ? null : group
}

/** 面荷载箭头阵列（便捷包装；`rows/cols` 由调用方按板尺寸定）。 */
export function buildSurfaceArrows(corners, dir, options, material, palette) {
  return buildArrowRow(
    arrowsOnQuad({ corners, dir, ...options }),
    material,
    palette,
  )
}

/** 结点荷载箭头（便捷包装）。 */
export function buildNodalArrow(point, dir, length, material, palette) {
  const arrow = forceArrow({ point, dir, length })
  return arrow === null ? null : buildArrow(arrow, material, palette)
}

/**
 * 场景内的数值标签：`CanvasTexture` + `Sprite`。
 *
 * **不是** HTML 绝对定位：sprite 参与三维投影，会被构件正确遮挡（或不遮挡，
 * 由 depthTest 控制），旋转相机时跟着动。任务明确禁止 HTML 叠加在画布上，
 * 因为那在三维场景里没有位置。
 *
 * @param {string} text
 * @param {number} worldHeight 世界坐标里字的高度（米）
 * @param {{color?:string, background?:string, border?:string}} [options]
 * @returns {THREE.Sprite|null}
 */
export function buildLabel(text, worldHeight, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return null
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const fontSize = 40
  const padding = 14
  const measure = document.createElement('canvas')
  const measureContext = measure.getContext('2d')
  if (measureContext === null) return null
  measureContext.font = `600 ${fontSize}px ui-sans-serif, system-ui, sans-serif`
  const width = Math.ceil(measureContext.measureText(text).width) + padding * 2
  const height = fontSize + padding * 2

  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * dpr)
  canvas.height = Math.ceil(height * dpr)
  const context = canvas.getContext('2d')
  if (context === null) return null
  context.scale(dpr, dpr)
  context.fillStyle = options.background ?? 'rgba(10, 15, 20, 0.82)'
  const radius = 8
  context.beginPath()
  context.moveTo(radius, 0)
  context.arcTo(width, 0, width, height, radius)
  context.arcTo(width, height, 0, height, radius)
  context.arcTo(0, height, 0, 0, radius)
  context.arcTo(0, 0, width, 0, radius)
  context.closePath()
  context.fill()
  context.strokeStyle = options.border ?? 'rgba(70, 92, 112, 0.9)'
  context.lineWidth = 1.5
  context.stroke()
  context.fillStyle = options.color ?? '#e8f2fb'
  context.font = `600 ${fontSize}px ui-sans-serif, system-ui, sans-serif`
  context.textBaseline = 'middle'
  context.fillText(text, padding, height / 2 + 1)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  })
  const sprite = new THREE.Sprite(material)
  const h = Number.isFinite(worldHeight) && worldHeight > 0 ? worldHeight : 0.3
  sprite.scale.set(h * (width / height), h, 1)
  sprite.renderOrder = 900
  sprite.userData.label = text
  return sprite
}

/** 参照文字缺省色的 sRGB 分量（无配置时用；不写裸色值）。 */
const REFERENCE_TEXT_FALLBACK_SRGB = Object.freeze([0xe8, 0xf2, 0xfb])
function referenceTextFallbackColor() {
  return `#${REFERENCE_TEXT_FALLBACK_SRGB.map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

/**
 * DXF / DWG 参照的文字（text / mtext / 块属性 / 标注文字）。
 *
 * 与结构数值标签的 billboard Sprite 不同，参照文字是**贴在 XY 平面里的面片**
 * （`PlaneGeometry` + `CanvasTexture`）：它与图纸线框一起旋转、一起平移，
 * 俯视时就是 CAD 的平面文字；同样不参与拾取。
 *
 * @param {string} text
 * @param {number} worldHeight 世界坐标字高（米）
 * @param {{ color?: string, baseline?: 'alphabetic'|'top', widthFactor?: number }} [options]
 * @returns {THREE.Mesh|null}
 */
export function buildReferenceText(text, worldHeight, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return null
  if (!(Number.isFinite(worldHeight) && worldHeight > 0)) return null
  const doc = globalThis.document
  if (doc === undefined || doc === null || typeof doc.createElement !== 'function') return null
  const dpr = Math.min(globalThis.window?.devicePixelRatio || 1, 2)
  const fontSize = 64
  const padding = 8
  const widthFactor =
    Number.isFinite(options.widthFactor) && options.widthFactor > 0 ? options.widthFactor : 1
  const font = `500 ${fontSize}px ui-sans-serif, system-ui, sans-serif`
  const measureCanvas = doc.createElement('canvas')
  const measureContext = measureCanvas.getContext?.('2d')
  if (measureContext === null || measureContext === undefined) return null
  measureContext.font = font
  const metrics = measureContext.measureText(text)
  const measuredWidth = Number.isFinite(metrics?.width)
    ? metrics.width
    : fontSize * Math.max(1, text.length) * 0.6
  const ascent = Number.isFinite(metrics?.actualBoundingBoxAscent)
    ? metrics.actualBoundingBoxAscent
    : fontSize * 0.8
  const descent = Number.isFinite(metrics?.actualBoundingBoxDescent)
    ? metrics.actualBoundingBoxDescent
    : fontSize * 0.2
  const baseline = options.baseline === 'top' ? 'top' : 'alphabetic'
  const contentHeight = baseline === 'top' ? fontSize * 1.2 : ascent + descent
  const contentWidth = Math.max(1, measuredWidth * widthFactor)
  const canvasWidth = Math.max(1, Math.ceil(contentWidth + padding * 2))
  const canvasHeight = Math.max(1, Math.ceil(contentHeight + padding * 2))
  const canvas = doc.createElement('canvas')
  canvas.width = Math.ceil(canvasWidth * dpr)
  canvas.height = Math.ceil(canvasHeight * dpr)
  const context = canvas.getContext?.('2d')
  if (context === null || context === undefined) return null
  context.scale(dpr, dpr)
  context.clearRect(0, 0, canvasWidth, canvasHeight)
  context.font = font
  context.fillStyle =
    typeof options.color === 'string' ? options.color : referenceTextFallbackColor()
  context.textAlign = 'left'
  context.textBaseline = baseline === 'top' ? 'top' : 'alphabetic'
  const drawY = baseline === 'top' ? padding : padding + ascent
  context.save()
  context.translate(padding, 0)
  if (widthFactor !== 1) context.scale(widthFactor, 1)
  context.fillText(text, 0, drawY)
  context.restore()

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  })
  const unitPerPixel = worldHeight / fontSize
  const widthWorld = canvasWidth * unitPerPixel
  const heightWorld = canvasHeight * unitPerPixel
  const anchorX = padding * unitPerPixel
  const anchorCanvasY = baseline === 'top' ? padding : padding + ascent
  const anchorY = (canvasHeight - anchorCanvasY) * unitPerPixel
  const geometry = new THREE.PlaneGeometry(widthWorld, heightWorld)
  geometry.translate(widthWorld / 2, heightWorld / 2, 0)
  geometry.translate(-anchorX, -anchorY, 0)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.renderOrder = 6
  mesh.userData.referenceText = true
  return mesh
}

/**
 * 内力旗（三角带）+ 曲线。
 *
 * 位置/颜色/索引全部来自纯函数 {@link internalForceFlag}；这里只负责装进
 * `BufferGeometry`。曲线单独用一条 `Line` 画，旗帜半透明，避免挡住构件。
 *
 * @param {{positions:Float32Array, colors:Float32Array, indices:Uint32Array, curve:Float32Array}} flag
 * @param {ReturnType<typeof createPalette>} palette
 * @returns {THREE.Group}
 */
export function buildForceFlag(flag, palette) {
  const group = new THREE.Group()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(flag.positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(flag.colors, 3))
  geometry.setIndex(new THREE.BufferAttribute(flag.indices, 1))
  const mesh = new THREE.Mesh(geometry, palette.flag)
  mesh.renderOrder = 5
  group.add(mesh)

  const curveGeometry = new THREE.BufferGeometry()
  curveGeometry.setAttribute('position', new THREE.BufferAttribute(flag.curve, 3))
  const line = new THREE.Line(curveGeometry, palette.flagCurve)
  line.renderOrder = 6
  group.add(line)
  return group
}

/**
 * 云图：把颜色写进几何的 `vertexColors`（构件表面顶点着色）。
 *
 * 每个顶点同色（构件级标量），但走的是真正的顶点色通道——不是给材质换
 * 一个纯色，也不是叠一层半透明平面。切换回非云图时整组重建（几何属性
 * 与材质绑定在一起，就地摘除容易留下"半云图"状态）。
 *
 * @param {THREE.Mesh} mesh
 * @param {[number, number, number]} color
 * @param {THREE.Material} cloudMaterial
 */
export function paintUtilization(mesh, color, cloudMaterial) {
  // 截面几何是**按截面缓存共享**的：云图把构件颜色烘焙进 position 同长的
  // color attribute，如果直接写共享几何，会给所有同截面构件一起染色。
  // 云图路径先克隆一份“这一根自己的”几何（不共享、随 Mesh 释放）；普通
  // 材质路径仍共用缓存，不受影响。
  if (mesh.geometry.userData?.shared === true) {
    const cloned = mesh.geometry.clone()
    cloned.userData.shared = false
    mesh.geometry = cloned
  }
  const position = mesh.geometry.getAttribute('position')
  if (position === undefined) return
  const colors = new Float32Array(position.count * 3)
  for (let index = 0; index < position.count; index += 1) {
    colors[index * 3] = color[0]
    colors[index * 3 + 1] = color[1]
    colors[index * 3 + 2] = color[2]
  }
  mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  mesh.material = cloudMaterial
}

/** 网格三档颜色：次格 / 主格（每 5 格）/ u、v 轴。 */
const GRID_MINOR = 0x1a232c
const GRID_MAJOR = 0x26313d
const GRID_AXIS_U = 0x7a4040
const GRID_AXIS_V = 0x3f6b4a

/**
 * 工作平面网格：**局部 XY 平面**上的一张格网，平面原点落在格点上（局部 0,0）。
 *
 * 调用方负责用 `group.position` / `planeQuaternion()` 把它摆到工作平面上；
 * 这样切平面时只要改变换，几何仍是一张平面的（也便于做 200 ms 过渡）。
 *
 * 轴色沿用 Rhino 的约定：u 偏红、v 偏绿——用户一眼能看出"这张平面的
 * 横竖是哪两个世界轴"，尤其是 XZ / YZ 这类看起来"竖着"的平面。
 *
 * @param {{half:number, cell:number}} layout `workplaneGridLayout` 的结果
 * @param {THREE.Material} material 共享的顶点色线材质（palette.workplaneGrid）
 * @returns {THREE.LineSegments|null}
 */
export function buildWorkplaneGrid(layout, material) {
  const half = Number.isFinite(layout?.half) && layout.half > 0 ? layout.half : 0
  const cell = Number.isFinite(layout?.cell) && layout.cell > 0 ? layout.cell : 0
  if (!(half > 0) || !(cell > 0)) return null
  const divisions = Math.max(1, Math.round(half / cell))
  const colors = new Map()
  const colorOf = (hex) => {
    let color = colors.get(hex)
    if (color === undefined) {
      const parsed = new THREE.Color(hex)
      // BufferAttribute 的顶点色按**工作色彩空间**（线性）解释；`THREE.Color`
      // 已经把 sRGB 十六进制转好，直接 toArray 才是对的。
      color = [parsed.r, parsed.g, parsed.b]
      colors.set(hex, color)
    }
    return color
  }

  const positions = []
  const vertexColors = []
  const pushLine = (a0, b0, a1, b1, hex) => {
    const color = colorOf(hex)
    positions.push(a0, b0, 0, a1, b1, 0)
    vertexColors.push(color[0], color[1], color[2], color[0], color[1], color[2])
  }

  for (let index = -divisions; index <= divisions; index += 1) {
    const offset = index * cell
    const major = index % 5 === 0
    // 平行于 u 的线（b = offset）：b = 0 那条就是 u 轴。
    const colorU = index === 0 ? GRID_AXIS_U : major ? GRID_MAJOR : GRID_MINOR
    pushLine(-half, offset, half, offset, colorU)
    // 平行于 v 的线（a = offset）：a = 0 那条就是 v 轴。
    const colorV = index === 0 ? GRID_AXIS_V : major ? GRID_MAJOR : GRID_MINOR
    pushLine(offset, -half, offset, half, colorV)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertexColors), 3))
  geometry.computeBoundingSphere()
  const grid = new THREE.LineSegments(geometry, material)
  grid.userData.workplaneGrid = true
  return grid
}

/**
 * 工作平面 → 四元数：局部 +X 对齐 `u`、+Y 对齐 `v`、+Z 对齐法向。
 *
 * `u × v = normal` 保证这个基是右手系、行列式为 +1，`setFromRotationMatrix`
 * 不会把它当镜像。平面来自本仓库的 `createWorkplane`，字段可信。
 *
 * @param {{u:number[], v:number[], normal:number[]}} plane
 * @returns {THREE.Quaternion}
 */
export function planeQuaternion(plane) {
  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(plane.u[0], plane.u[1], plane.u[2]),
    new THREE.Vector3(plane.v[0], plane.v[1], plane.v[2]),
    new THREE.Vector3(plane.normal[0], plane.normal[1], plane.normal[2]),
  )
  return new THREE.Quaternion().setFromRotationMatrix(basis)
}

/**
 * 线框构件批次：**一个 `LineSegments`** 装下全部构件（每根 2 个顶点）。
 *
 * 10 万构件 = 20 万顶点、一份 `Float32Array`、一次 draw call——这是"点线
 * 模式能打开大模型"的全部秘密。绝不在这里按构件建实体几何。
 *
 * @param {readonly object[]} members `wire.js` 的构件描述符（端点 + 柱/梁类型）
 * @param {{selectedId?:number|null, inactiveIds?:Iterable<number>, kindOf?:Function,
 *          cloud?:object|null}} options
 * @param {THREE.Material} material 共享的顶点色线材质（palette.wireMember）
 * @returns {{
 *   object: THREE.LineSegments, ids: Float64Array,
 *   descriptors: readonly object[], options: object, count: number, skipped: number
 * }|null} 没有可画构件时返回 `null`（不建空几何）
 */
export function buildWireMembers(members, options, material) {
  const built = wireMemberGeometry(members, options)
  if (!(built.count > 0)) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const object = new THREE.LineSegments(geometry, material)
  object.userData.wire = 'members'
  // 拾取时命中的是顶点下标，`ids[floor(index/2)]` 才是构件 id。
  return {
    object,
    ids: built.ids,
    descriptors: members,
    options: options ?? {},
    count: built.count,
    skipped: built.skipped,
  }
}

/**
 * 就地改写构件批次里被选中构件的顶点色（**不重建几何**）。
 *
 * 选中变化只改颜色数组并置 `needsUpdate`：10 万构件也不会重新分配 GPU 缓冲。
 *
 * `selection` 既接受单个 id（旧调用），也接受 `Set/数组`（框选多选）。给集合时
 * 同时把旧 options 里的 `selectedId` 清成 null，否则"上一次单选的那根"会在
 * 多选集合之外继续亮着——这是"恢复时不串色"的关键。
 *
 * @param {ReturnType<typeof buildWireMembers>} batch
 * @param {number|Iterable<number>|null} selection
 * @returns {boolean} 是否真的改了颜色
 */
export function updateWireMemberSelection(batch, selection) {
  if (batch === null || batch === undefined) return false
  const attribute = batch.object?.geometry?.getAttribute?.('color')
  if (attribute === undefined || attribute === null) return false
  const options = { ...batch.options }
  const isCollection =
    selection !== null &&
    selection !== undefined &&
    typeof selection === 'object' &&
    Symbol.iterator in selection
  if (isCollection) {
    options.selectedIds = selection
    options.selectedId = null
  } else {
    options.selectedIds = null
    options.selectedId = selection
  }
  const written = writeWireMemberColors(attribute.array, batch.descriptors, options)
  if (written > 0) attribute.needsUpdate = true
  return written > 0
}

/**
 * 节点批次：**一个 `Points`**，每个节点一个顶点。
 *
 * @param {readonly {id:number, coords:number[]}[]} nodes
 * @param {{selectedIds?:Iterable<number>}} options
 * @param {THREE.Material} material 恒定像素尺寸的点材质（palette.wireNode）
 * @returns {{object: THREE.Points, ids: Float64Array, count: number}|null}
 */
export function buildWireNodes(nodes, options, material) {
  const built = wireNodeGeometry(nodes, options)
  if (!(built.count > 0)) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const object = new THREE.Points(geometry, material)
  object.userData.wire = 'nodes'
  return { object, ids: built.ids, count: built.count }
}

/**
 * 板/墙外轮廓批次：**一个带索引的 `LineSegments`**，每块板 4 个顶点、闭合靠索引。
 *
 * @param {readonly {id?:number, corners:number[][], inactive?:boolean}[]} plates
 * @param {{selectedId?:number|null, selectedIds?:Iterable<number>,
 *          inactiveIds?:Iterable<number>, groupColors?:Map<number, number[]>|null}} options
 * @param {THREE.Material} material
 * @returns {{
 *   object: THREE.LineSegments, segmentIds: Float64Array,
 *   count: number, descriptors: readonly object[], options: object
 * }|null}
 */
export function buildWirePlates(plates, options, material) {
  const built = wirePlateOutlineGeometry(plates, options)
  if (!(built.plateCount > 0)) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
  geometry.setIndex(new THREE.BufferAttribute(built.indices, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const object = new THREE.LineSegments(geometry, material)
  object.userData.wire = 'plates'
  return {
    object,
    segmentIds: built.segmentIds,
    count: built.plateCount,
    descriptors: plates,
    options: options ?? {},
  }
}

/**
 * 就地改写板轮廓批次里选中板的顶点色（**不重建几何**）。
 *
 * 与 `updateWireMemberSelection` 同一形态：只改 `color` attribute 并置
 * `needsUpdate`，position/index/BufferGeometry 与场景对象全部沿用。7 万块板
 * 的模型每次选择变化不再重建板轮廓批次（旧实现 ~108–152ms）。
 *
 * `selection` 同样接受单个 id 或 `Set/数组`（多选）；给集合时清掉旧的
 * `selectedId`，避免上一次单选高亮残留。
 *
 * @param {ReturnType<typeof buildWirePlates>} batch
 * @param {number|Iterable<number>|null} selection
 * @returns {boolean} 是否真的改了颜色
 */
export function updateWirePlateSelection(batch, selection) {
  if (batch === null || batch === undefined) return false
  const attribute = batch.object?.geometry?.getAttribute?.('color')
  if (attribute === undefined || attribute === null) return false
  const options = { ...batch.options }
  const isCollection =
    selection !== null &&
    selection !== undefined &&
    typeof selection === 'object' &&
    Symbol.iterator in selection
  if (isCollection) {
    options.selectedIds = selection
    options.selectedId = null
  } else {
    options.selectedIds = null
    options.selectedId = selection
  }
  const written = writeWirePlateColors(attribute.array, batch.descriptors, options)
  if (written > 0) attribute.needsUpdate = true
  return written > 0
}

/**
 * 支座极简线标记：一个 `LineSegments` 装下所有支座的小方块 + 斜腿。
 *
 * @param {readonly {joint:number}[]} restraints
 * @param {Map<number, number[]>} coordsByNodeId
 * @param {number} unit 符号尺度（米）
 * @param {THREE.Material} material
 * @returns {THREE.LineSegments|null}
 */
export function buildWireSupports(restraints, coordsByNodeId, unit, material) {
  const built = wireSupportGeometry(restraints, coordsByNodeId, unit)
  if (!(built.count > 0)) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const object = new THREE.LineSegments(geometry, material)
  object.userData.wire = 'supports'
  return object
}

/** 选中构件的端节点（更亮更大的小 `Points`；几何只有几个顶点）。 */
export function buildWireSelectionNodes(nodes, material) {
  const selectedIds = nodes.map((node) => node.id)
  const built = wireNodeGeometry(nodes, { selectedIds })
  if (!(built.count > 0)) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
  const object = new THREE.Points(geometry, material)
  object.userData.wire = 'selection-nodes'
  return object
}

/**
 * 选中构件的**胖线**（fat line）：一层端点数组 → 一个 `LineSegments2`。
 *
 * 普通构件仍是一个 `LineSegments`（1px）批次；这里只为**选中集合**建对象：
 * 端点数组来自 `fat-line.js` 的纯函数（选择变化时重建一次，不是每帧）。
 * 线宽/混合模式在 palette 的 `selectionLine` 材质里，本函数只负责把端点
 * 交给 `LineSegmentsGeometry`。
 *
 * @param {Float32Array} positions 每段 2 个顶点、长度必须是 6 的倍数
 * @param {THREE.Material} material palette.selectionLine
 * @returns {LineSegments2|null} 非法/空端点返回 `null`（不建空几何）
 */
export function buildFatLineSelection(positions, material) {
  if (!(positions instanceof Float32Array)) return null
  if (positions.length < 6 || positions.length % 6 !== 0) return null
  const geometry = new LineSegmentsGeometry()
  geometry.setPositions(positions)
  const object = new LineSegments2(geometry, material)
  object.userData.wire = 'selection-fat-line'
  return object
}

/**
 * 内力曲线批次：把每根构件的采样曲线压进一个 `LineSegments`。
 *
 * 线框模式只画曲线、不画三角带填充——旗帜是"面"，点线视图里会盖住线框。
 *
 * @param {readonly (Float32Array|number[])[]} curves `internalForceFlag().curve`
 * @param {THREE.Material} material
 * @returns {THREE.LineSegments|null}
 */
export function buildWireCurves(curves, material) {
  const positions = curveSegments(curves)
  if (positions.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const object = new THREE.LineSegments(geometry, material)
  object.renderOrder = 6
  object.userData.wire = 'force-curves'
  return object
}

/**
 * 变形线批次（线框模式）：把每根构件的 Hermite 曲线压进一个 `LineSegments`。
 *
 * @param {readonly (readonly number[])[][]} polylines
 * @param {THREE.Material} material
 * @returns {THREE.LineSegments|null}
 */
export function buildWireDeformed(polylines, material) {
  const positions = polylineSegments(polylines)
  if (positions.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const object = new THREE.LineSegments(geometry, material)
  object.renderOrder = 999
  object.userData.wire = 'deformed'
  return object
}

/**
 * 变形云图**线**批次（点线模式）：顶点色已经算好，压成一个 `LineSegments`。
 *
 * 与 {@link buildWireDeformed} 分开而不是加参数：那个函数给的是"整批一个
 * 颜色"的旧路径（数据缺失时的回退），它不应该被顶点色材质误用——几何没有
 * `color` 属性时 `vertexColors: true` 的材质会把线画黑。
 *
 * @param {Float32Array} positions 每段 2 个顶点
 * @param {Float32Array} colors 与 `positions` 等长，每顶点 RGB
 * @param {THREE.Material} material 顶点色线材质（palette.deformedContour）
 * @returns {THREE.LineSegments|null} 位置/颜色对不上时返回 `null`（不画半张图）
 */
export function buildDeformedLineSegments(positions, colors, material) {
  if (!(positions instanceof Float32Array) || !(colors instanceof Float32Array)) return null
  if (positions.length === 0 || positions.length !== colors.length) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const object = new THREE.LineSegments(geometry, material)
  object.renderOrder = 999
  object.userData.wire = 'deformed'
  return object
}

/**
 * 变形云图**单根曲线**（实体模式）：一根构件一个 `THREE.Line`，顶点色渐变。
 *
 * 实体模式本来就是"每根构件一个对象"（盒子），这里保持一致；线框模式才
 * 需要把曲线压进一个批次。
 *
 * @param {readonly (readonly number[])[]} points 曲线采样点（米）
 * @param {Float32Array} colors 与 `points` 等长，每顶点 RGB
 * @param {THREE.Material} material 顶点色线材质（palette.deformedContour）
 * @returns {THREE.Line|null}
 */
export function buildDeformedLine(points, colors, material) {
  const list = Array.isArray(points) ? points : []
  if (list.length < 2) return null
  const position = new Float32Array(list.length * 3)
  for (let index = 0; index < list.length; index += 1) {
    const point = list[index]
    if (!Array.isArray(point) || point.length < 3) return null
    position[index * 3] = point[0]
    position[index * 3 + 1] = point[1]
    position[index * 3 + 2] = point[2]
  }
  if (!(colors instanceof Float32Array) || colors.length !== position.length) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const line = new THREE.Line(geometry, material)
  line.renderOrder = 999
  line.userData.wire = 'deformed'
  return line
}

/**
 * 变形云图**结点**批次：变形后的位置 + 按位移值着色的一个 `Points`。
 *
 * 原构形的结点批次保持中性色（见 `rebuildDeformation` 的说明）：这里另起
 * 一批而不是就地改色，是为了"原始构形保持中性色"——未变形的模型不能被
 * 染色，否则看不出变形前后的对比。
 *
 * @param {readonly (readonly number[])[]} points 变形后的结点坐标（米）
 * @param {Float32Array} colors 与 `points` 等长，每顶点 RGB
 * @param {THREE.Material} material 顶点色点材质（palette.nodeContour）
 * @returns {THREE.Points|null}
 */
export function buildContourPoints(points, colors, material) {
  const list = Array.isArray(points) ? points : []
  if (list.length === 0) return null
  const position = new Float32Array(list.length * 3)
  for (let index = 0; index < list.length; index += 1) {
    const point = list[index]
    if (!Array.isArray(point) || point.length < 3) return null
    position[index * 3] = point[0]
    position[index * 3 + 1] = point[1]
    position[index * 3 + 2] = point[2]
  }
  if (!(colors instanceof Float32Array) || colors.length !== position.length) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const object = new THREE.Points(geometry, material)
  object.renderOrder = 1000
  object.userData.wire = 'deformed-nodes'
  return object
}

/**
 * 右下角三维坐标轴 gizmo 的**第二个小场景**。
 *
 * 用独立场景 + 正交相机，每帧把主相机的朝向复制过来：它是真三维的，
 * 相机一转，坐标轴跟着转，而不是一张固定方向的小图。
 *
 * @returns {{
 *   scene: THREE.Scene, camera: THREE.OrthographicCamera,
 *   follow: (mainCamera: THREE.Camera, target: THREE.Vector3) => void,
 *   dispose: () => void
 * }}
 */
export function createGizmo() {
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1.7, 1.7, 1.7, -1.7, 0.01, 50)
  const axes = [
    { direction: [1, 0, 0], color: 0xff5d5d, label: 'X' },
    { direction: [0, 1, 0], color: 0x6ee7a0, label: 'Y' },
    { direction: [0, 0, 1], color: 0x5aa9ff, label: 'Z' },
  ]
  const owned = []
  const origin = new THREE.Vector3(0, 0, 0)
  for (const axis of axes) {
    const direction = new THREE.Vector3(...axis.direction)
    const arrow = new THREE.ArrowHelper(direction, origin, 1, axis.color, 0.26, 0.16)
    scene.add(arrow)
    const label = buildLabel(axis.label, 0.42, {
      color: `#${axis.color.toString(16).padStart(6, '0')}`,
      background: 'rgba(10, 15, 20, 0.55)',
      border: 'rgba(70, 92, 112, 0.35)',
    })
    if (label !== null) {
      label.position.copy(direction.clone().multiplyScalar(1.2))
      scene.add(label)
      owned.push(label)
    }
  }
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0x9fb3c4 }),
  )
  scene.add(dot)

  const worldUp = new THREE.Vector3(0, 0, 1)
  const upFallback = new THREE.Vector3(0, 1, 0)

  const follow = (mainCamera, target) => {
    const direction = mainCamera.position.clone().sub(target)
    if (direction.lengthSq() < 1e-12) direction.set(1, -1, 0.8)
    const unit = direction.normalize()
    camera.position.copy(unit.clone().multiplyScalar(6))
    // 正对 Z 轴（平面视图）时 up 与视线平行，lookAt 会退化；换一个 up。
    // 判据用**单位向量**：乘了距离之后再点乘会让判据失效。
    camera.up.copy(Math.abs(unit.dot(worldUp)) > 0.995 ? upFallback : worldUp)
    camera.lookAt(0, 0, 0)
  }

  const dispose = () => {
    scene.traverse((object) => {
      if (object.geometry !== undefined && object.geometry !== null) object.geometry.dispose()
      const material = object.material
      if (material === undefined || material === null) return
      for (const item of Array.isArray(material) ? material : [material]) {
        // `map` 属性存在但值是 null（LineBasicMaterial 等）——不能按"有 map"就 dispose。
        if (item?.map !== undefined && item.map !== null) item.map.dispose()
        item?.dispose?.()
      }
    })
    scene.clear()
  }

  return { scene, camera, follow, dispose }
}
