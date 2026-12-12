/**
 * 输入采集：`api.viewport.sceneMesh()` → 引擎可吃的建筑输入（ADR-0067 **M1**）。
 *
 * M0 的引擎（`./metrics/*.js`）只认"建筑 + 基底轮廓 + 高度 + 可选场地"，
 * 不认识视口。M1 必须在两者之间放一层**明确标注降级口径**的采集器：
 *
 * | 几何事实 | M1 采集口径 | 诚实性 |
 * |---|---|---|
 * | 建筑基底 | 每个 body 全部顶点在 XY 平面的**轴对齐包围盒（AABB）**，再转 4 点矩形 | **估算**：旋转/异形体块会被 AABB 放大 |
 * | 建筑高度 | `maxZ - minZ`（mm） | 精确（世界坐标顶点） |
 * | 业态 | 一律 `'未分类'` | **不猜**：sceneMesh 没有业态语义，M1 不推断 |
 * | 层数 / 逐层面积 | 没有 | 交给引擎的 `estimated` 口径（`height / 参考层高`） |
 *
 * 为什么用 AABB 而不是真实投影并集：`sceneMesh` 的契约是**三角网格**
 * （`positions` / `indices`），从三角网格还原精确轮廓需要轮廓提取；M1 的
 * 验收目标是"拖体块 1 秒内看到 FAR"，不是替 `bio-plugin-arch-mass`（ADR-0066）
 * 做精确切片。所以 M1 明确写"包围盒估算"，并把真实轮廓留给 arch-mass 接线
 * （见 README「已知限制」）。
 *
 * ## 跳过规则（跳过必记 warning，不静默丢）
 *
 * - `positions` 缺失 / 长度不是 3 的倍数 / 少于 3 个顶点；
 * - 顶点含非有限坐标（NaN / Infinity）；
 * - XY 包围盒**面积为 0**（退化 body：竖直面、零厚板、单点……）；
 * - `maxZ - minZ ≤ 0`（高度非正，无法判断"几层"）。
 *
 * 跳过的 body **不计入**指标，但每一条都进 `warnings`，面板原样展示；引擎
 * 因此不会拿到"0 面积建筑"也不会被 NaN 污染。
 *
 * ## 单位
 *
 * 引擎内部一律 **mm**。视口快照的 `lengthUnit` 允许 `'mm'` 与 `'m'`（见
 * `@building-in-one/bio-viewport` 的 `SceneMeshSnapshot`），这里统一换算成 mm；
 * 其它单位**拒绝**（不猜比例尺）。
 *
 * 纯函数、零 DOM、零 three：Node 单测与浏览器面板跑同一份实现。
 */

import { UNSPECIFIED_USE_TYPE } from './metrics/floor-area.js'

/** 支持的快照长度单位 → 换算到 mm 的倍数。 */
export const LENGTH_UNIT_SCALE = Object.freeze({ mm: 1, m: 1000 })

/** 缺省单位：CAD 图纸单位（与 `bio-plugin-cad3d` 的 `units.length` 一致）。 */
export const DEFAULT_LENGTH_UNIT = 'mm'

/** M1 的基底口径名（进面板脚注 / 结果自述，不冒充精确并集）。 */
export const FOOTPRINT_METHOD_AABB = 'aabb-bbox'

/** 业态分组名：M1 一律不分类（不猜）。 */
export const METRICS_USE_TYPE_FALLBACK = UNSPECIFIED_USE_TYPE

/** 场地净用地/限值的来源标签（面板脚注用）。 */
export const SITE_SOURCE_SERVICE = 'site'
export const SITE_SOURCE_NONE = 'none'

/**
 * 视口网格快照 → 引擎建筑输入。
 *
 * @param {unknown} snapshot `api.viewport.sceneMesh()` 的返回值（或 null）
 * @returns
 *   | { ok: true, buildings: object[], warnings: string[], meshCount: number,
 *       skippedCount: number, lengthUnit: string, method: string, exact: false }
 *   | { ok: false, reason: string }
 *
 * `exact: false` 是**常量**：M1 的基底永远来自包围盒。消费方不得把它当精确值。
 */
export function buildingsFromSceneMesh(snapshot) {
  if (snapshot === null || snapshot === undefined) {
    return { ok: false, reason: '视口网格快照不可用（sceneMesh 返回 null）：没有可核算的几何' }
  }
  if (typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return { ok: false, reason: '视口网格快照必须是对象（SceneMeshSnapshot）' }
  }
  const meshes = snapshot.meshes
  if (!Array.isArray(meshes)) {
    return { ok: false, reason: '视口网格快照缺少 meshes 数组（SceneMeshSnapshot 契约）' }
  }

  const lengthUnit =
    snapshot.lengthUnit === undefined || snapshot.lengthUnit === null
      ? DEFAULT_LENGTH_UNIT
      : snapshot.lengthUnit
  // `Object.hasOwn` 而不是 `LENGTH_UNIT_SCALE[unit] !== undefined`：后者会把
  // `toString` / `constructor` 这类原型链上的名字当成合法单位。
  if (typeof lengthUnit !== 'string' || !Object.hasOwn(LENGTH_UNIT_SCALE, lengthUnit)) {
    return {
      ok: false,
      reason:
        `不支持的视口长度单位 ${JSON.stringify(lengthUnit)}：` +
        `M1 只接受 ${Object.keys(LENGTH_UNIT_SCALE).join(' / ')}（不猜比例尺）`,
    }
  }
  const scale = LENGTH_UNIT_SCALE[lengthUnit]

  const warnings = []
  const buildings = []
  for (let index = 0; index < meshes.length; index += 1) {
    const mesh = meshes[index]
    const id = bodyIdOf(mesh, index)
    const label = `建筑 "${id}"`
    if (mesh === null || typeof mesh !== 'object' || Array.isArray(mesh)) {
      warnings.push(`${label}：网格条目不是对象，已跳过（不计入指标）。`)
      continue
    }
    const positions = mesh.positions
    if (positions === null || positions === undefined || typeof positions.length !== 'number') {
      warnings.push(`${label}：缺少 positions 顶点数组，已跳过（不计入指标）。`)
      continue
    }
    if (positions.length < 9 || positions.length % 3 !== 0) {
      warnings.push(
        `${label}：positions 长度 ${positions.length} 不是 3 的正整数倍（至少 3 个顶点），` +
          '已跳过（不计入指标）。',
      )
      continue
    }

    const box = boundsOfPositions(positions)
    if (box === null) {
      warnings.push(`${label}：顶点含非有限坐标（NaN / Infinity），已跳过（不计入指标）。`)
      continue
    }

    const width = (box.maxX - box.minX) * scale
    const depth = (box.maxY - box.minY) * scale
    if (!(width > 0) || !(depth > 0)) {
      warnings.push(
        `${label}：XY 包围盒退化（${formatMm(width)} × ${formatMm(depth)} mm，面积 0），` +
          '已跳过（不计入指标）。',
      )
      continue
    }

    const height = (box.maxZ - box.minZ) * scale
    if (!(height > 0)) {
      warnings.push(
        `${label}：高度 maxZ - minZ = ${formatMm(height)} mm ≤ 0，` +
          '已跳过（不计入指标）。',
      )
      continue
    }

    const minX = box.minX * scale
    const minY = box.minY * scale
    const maxX = box.maxX * scale
    const maxY = box.maxY * scale
    buildings.push({
      id,
      // AABB → 4 点矩形（逆时针），引擎的 shoelace 面积 = width × depth。
      footprint: [
        [minX, minY],
        [maxX, minY],
        [maxX, maxY],
        [minX, maxY],
      ],
      height,
      // 不猜业态：sceneMesh 没有语义字段，M1 一律归入「未分类」。
      useType: METRICS_USE_TYPE_FALLBACK,
    })
  }

  return {
    ok: true,
    buildings,
    warnings,
    meshCount: meshes.length,
    skippedCount: meshes.length - buildings.length,
    lengthUnit,
    method: FOOTPRINT_METHOD_AABB,
    exact: false,
  }
}

/**
 * `SiteContext` → 引擎 `site` 输入（净用地 mm² + 规划限值）。
 *
 * 只读口径（ADR-0065 冻结的契约）：
 *
 * ```text
 * netArea      = context.siteBoundary.netArea   （mm²，有限正数）
 * maxFar       = context.constraints.maxFar
 * maxDensity   = context.constraints.maxDensity
 * maxHeight    = context.constraints.maxHeight   （mm）
 * ```
 *
 * 缺字段 → `undefined`（引擎给 `unbound` / 该项不适用）；**不补默认值**。
 * 非有限 / 非正数按缺失处理并记一条 warning（坏值不能变成"限值 0"）。
 *
 * @param {unknown} context
 * @returns {{ site: { netArea?: number, constraints: object }, bound: boolean,
 *   source: string, warnings: string[] }}
 */
export function siteInputFromContext(context) {
  const warnings = []
  const constraints = {}
  let netArea
  if (context !== null && typeof context === 'object' && !Array.isArray(context)) {
    const boundary = context.siteBoundary
    if (boundary !== null && typeof boundary === 'object' && boundary.netArea !== undefined) {
      if (Number.isFinite(boundary.netArea) && boundary.netArea > 0) {
        netArea = boundary.netArea
      } else {
        warnings.push(
          `场地面积 netArea 不是有限正数（${String(boundary.netArea)} mm²），按未绑定处理。`,
        )
      }
    }
    const raw = context.constraints
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const key of ['maxFar', 'maxDensity', 'maxHeight']) {
        const value = raw[key]
        if (value === undefined || value === null) continue
        if (Number.isFinite(value) && value > 0) constraints[key] = value
        else warnings.push(`场地限值 ${key} 不是有限正数（${String(value)}），已忽略。`)
      }
    }
  }
  return {
    site: { ...(netArea === undefined ? {} : { netArea }), constraints },
    bound: netArea !== undefined,
    source: netArea === undefined ? SITE_SOURCE_NONE : SITE_SOURCE_SERVICE,
    warnings,
  }
}

/* ── 内部实现 ─────────────────────────────────────────────────────── */

/** 网格体的稳定 id：优先 `bodyId`，缺失时退到序号（不静默丢弃）。 */
function bodyIdOf(mesh, index) {
  const direct = mesh?.bodyId
  if (typeof direct === 'string' && direct !== '') return direct
  if (typeof direct === 'number' && Number.isFinite(direct)) return String(direct)
  return `#${index + 1}`
}

/** 顶点 AABB；含非有限坐标返回 `null`（整条跳过，不把 NaN 传进引擎）。 */
function boundsOfPositions(positions) {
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
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (minX === Infinity) return null
  return { minX, minY, minZ, maxX, maxY, maxZ }
}

/** warning 文案里的毫米数（最多 1 位小数，去掉多余的 .0）。 */
function formatMm(value) {
  const fixed = value.toFixed(1)
  return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed
}
