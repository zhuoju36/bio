/**
 * **可复用的结果批次**：切换结果视图时只改 `BufferAttribute`，不 dispose / 重建。
 *
 * ## 为什么需要
 *
 * 旧实现每次切换视图都 `clearGroup(groups.deformed)` + `clearGroup(groups.internalForces)`，
 * 把变形曲线、云图结点、内力旗面几何全部 dispose 再重建。4 构件模型一次切换
 * 9–214 ms、831 构件 55–70 ms，且**不随规模下降**——因为成本在下标反复重建，
 * 而不是顶点数。
 *
 * 现在线框模式所有结果图元共用三个对象：
 *
 *  - 一个 `LineSegments`（变形曲线 / 内力曲线都是线段，顶点色区分）；
 *  - 一个 `Points`（变形后的结点云图）；
 *  - 一个 `Mesh`（内力旗的三角带填充，顶点色 + 半透明，见 `viewport.js`）。
 *
 * 切换视图只是把新算出的 `Float32Array` 写回**同一份** `BufferGeometry`：
 * 容量够就 `array.set(...)` + `needsUpdate = true`，容量不够才换一个
 * `BufferAttribute`（几何对象与 three 对象仍然不变）。这样 three 的 GPU 缓冲
 * 不再每次重建，材质也始终是同一份。
 *
 * 填充带（`createMesh`）走的是**非索引**几何：`geometry.forceFlagQuads()` 已把
 * 每个四边形摊成 6 个顶点，批次因此不需要 index attribute，也就没有"切视图时
 * 索引缓冲反复重建"这条老路。顶点量：2250 构件 × 60 = 13.5 万顶点（每个属性
 * 约 1.6 MB）；10 万构件 = 600 万顶点、每属性约 72 MB——一次上传可接受，但
 * 每次切换都全量重传并不便宜，所以只在结果视图/工况变化时 `apply`。
 *
 * ## 本模块不 import three
 *
 * 单测用假 `geometry` / `attribute` 就能断言"连续 5 次写入后对象引用仍然 ===、
 * 且 version 递增"。真实对象由视口注入的三个工厂提供。
 */

/** 归一化输入：只接受 Float32Array 或普通数组，其余视为空。 */
function toFloat32(value) {
  if (value instanceof Float32Array) return value
  if (Array.isArray(value)) return new Float32Array(value)
  return null
}

/**
 * 写一个 `BufferAttribute`：容量够就复用数组，不够才换新 attribute。
 *
 * @param {object} geometry 假/真 `BufferGeometry`（需要 `getAttribute` / `setAttribute`）
 * @param {string} name `position` / `color`
 * @param {Float32Array} data
 * @param {number} itemSize
 * @param {(array: Float32Array, itemSize: number) => object} attributeFactory
 * @returns {{attribute: object, reused: boolean}|null}
 */
export function writeBufferAttribute(geometry, name, data, itemSize, attributeFactory) {
  if (geometry === null || typeof geometry !== 'object') return null
  if (typeof geometry.getAttribute !== 'function' || typeof geometry.setAttribute !== 'function') {
    return null
  }
  if (!(data instanceof Float32Array) || !Number.isInteger(itemSize) || itemSize <= 0) return null
  const existing = geometry.getAttribute(name)
  if (
    existing !== null &&
    existing !== undefined &&
    existing.array instanceof Float32Array &&
    existing.itemSize === itemSize &&
    existing.array.length >= data.length
  ) {
    // 容量够：写回同一份数组。`set` 不会重新分配，GPU 缓冲复用。
    existing.array.set(data)
    existing.needsUpdate = true
    return { attribute: existing, reused: true }
  }
  if (typeof attributeFactory !== 'function') return null
  const created = attributeFactory(new Float32Array(data), itemSize)
  if (created === null || created === undefined) return null
  geometry.setAttribute(name, created)
  return { attribute: created, reused: false }
}

/**
 * 建一个可复用结果批次。
 *
 * @param {{
 *   createLine?: () => object,   // 返回带 `.geometry` 的 LineSegments
 *   createPoints?: () => object, // 返回带 `.geometry` 的 Points
 *   createMesh?: () => object,   // 返回带 `.geometry` 的 Mesh（非索引填充带）
 *   attributeFactory?: (array: Float32Array, itemSize: number) => object,
 * }} [options]
 * @returns {{
 *   line: object|null, points: object|null, mesh: object|null,
 *   apply: (frame?: object) => {
 *     lineCount:number, pointCount:number, fillCount:number,
 *     lineReused:boolean, pointReused:boolean, fillReused:boolean,
 *   },
 *   hide: () => void,
 *   readonly updates: number,
 * }}
 */
export function createReusableResultBatch(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const createLine = typeof source.createLine === 'function' ? source.createLine : null
  const createPoints = typeof source.createPoints === 'function' ? source.createPoints : null
  const createMesh = typeof source.createMesh === 'function' ? source.createMesh : null
  const attributeFactory =
    typeof source.attributeFactory === 'function' ? source.attributeFactory : null

  let line = null
  let points = null
  let mesh = null
  let lineGeometry = null
  let pointGeometry = null
  let meshGeometry = null
  let updates = 0

  const ensureLine = () => {
    if (line !== null) return line
    if (createLine === null) return null
    line = createLine()
    lineGeometry = line?.geometry ?? null
    return line
  }
  const ensurePoints = () => {
    if (points !== null) return points
    if (createPoints === null) return null
    points = createPoints()
    pointGeometry = points?.geometry ?? null
    return points
  }
  const ensureMesh = () => {
    if (mesh !== null) return mesh
    if (createMesh === null) return null
    mesh = createMesh()
    meshGeometry = mesh?.geometry ?? null
    return mesh
  }

  const apply = (frame = {}) => {
    const payload = frame !== null && typeof frame === 'object' ? frame : {}
    const positions = toFloat32(payload.positions)
    const colors = toFloat32(payload.colors)
    const nodePositions = toFloat32(payload.nodePositions)
    const nodeColors = toFloat32(payload.nodeColors)
    const fillPositions = toFloat32(payload.fillPositions)
    const fillColors = toFloat32(payload.fillColors)
    const lineCount = positions !== null && colors !== null && positions.length === colors.length
      ? Math.floor(positions.length / 3)
      : 0
    const pointCount =
      nodePositions !== null && nodeColors !== null && nodePositions.length === nodeColors.length
        ? Math.floor(nodePositions.length / 3)
        : 0
    // 填充带是**三角形**，每个 3 顶点一组；position/color 必须等长。
    const fillCount =
      fillPositions !== null && fillColors !== null && fillPositions.length === fillColors.length
        ? Math.floor(fillPositions.length / 3)
        : 0

    let lineReused = false
    let pointReused = false
    let fillReused = false
    const lineObject = ensureLine()
    if (lineObject !== null) {
      if (lineCount > 0) {
        const positionWrite = writeBufferAttribute(
          lineGeometry,
          'position',
          positions,
          3,
          attributeFactory,
        )
        const colorWrite = writeBufferAttribute(
          lineGeometry,
          'color',
          colors,
          3,
          attributeFactory,
        )
        if (positionWrite === null || colorWrite === null) {
          lineObject.visible = false
        } else {
          lineReused = positionWrite.reused && colorWrite.reused
          lineGeometry.setDrawRange?.(0, lineCount)
          lineObject.visible = true
        }
      } else {
        lineObject.visible = false
      }
    }

    const pointObject = ensurePoints()
    if (pointObject !== null) {
      if (pointCount > 0) {
        const positionWrite = writeBufferAttribute(
          pointGeometry,
          'position',
          nodePositions,
          3,
          attributeFactory,
        )
        const colorWrite = writeBufferAttribute(
          pointGeometry,
          'color',
          nodeColors,
          3,
          attributeFactory,
        )
        if (positionWrite === null || colorWrite === null) {
          pointObject.visible = false
        } else {
          pointReused = positionWrite.reused && colorWrite.reused
          pointGeometry.setDrawRange?.(0, pointCount)
          pointObject.visible = true
        }
      } else {
        pointObject.visible = false
      }
    }

    const meshObject = ensureMesh()
    if (meshObject !== null) {
      if (fillCount > 0) {
        // 非索引几何：只写 position/color，没有 index 要维护。
        const positionWrite = writeBufferAttribute(
          meshGeometry,
          'position',
          fillPositions,
          3,
          attributeFactory,
        )
        const colorWrite = writeBufferAttribute(
          meshGeometry,
          'color',
          fillColors,
          3,
          attributeFactory,
        )
        if (positionWrite === null || colorWrite === null) {
          meshObject.visible = false
        } else {
          fillReused = positionWrite.reused && colorWrite.reused
          meshGeometry.setDrawRange?.(0, fillCount)
          meshObject.visible = true
        }
      } else {
        // 没有填充数据（变形/振型/原始模型视图）就隐藏，不能留上一视图的旗面。
        meshObject.visible = false
      }
    }

    updates += 1
    return { lineCount, pointCount, fillCount, lineReused, pointReused, fillReused }
  }

  const hide = () => {
    if (line !== null) line.visible = false
    if (points !== null) points.visible = false
    if (mesh !== null) mesh.visible = false
  }

  return {
    get line() {
      return line
    },
    get points() {
      return points
    },
    get mesh() {
      return mesh
    },
    apply,
    hide,
    get updates() {
      return updates
    },
  }
}
