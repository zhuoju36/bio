/**
 * 体块的**客户端 AI 工具表**（ADR-0066 **M2** §3）。
 *
 * 注册方式与 `bio-plugin-site/client/tools.js` / `metrics` / `sunlight` 一致：
 * 插件在 `apply()` 时把这份描述符数组逐条交给 `api.tools.register(tool)`，
 * `bio-plugin-ai` 的合并层再把客户端表与服务端 `/api/tools` 合成一张 function
 * 表。**不需要改 AI 插件**。
 *
 * ## 六条工具
 *
 * | 工具 | impact | 干什么 |
 * |---|---|---|
 * | `arch_mass.get_context` | `read` | 读标高表 / 已标注单体 / 轴网摘要与已标注体块数 |
 * | `arch_mass.set_levels` | `reversible` | 写项目标高表（一条 undo） |
 * | `arch_mass.assign_building` | `reversible` | 给体块分配业态/计容/窗墙比/切片开关（一条 undo） |
 * | `arch_mass.compute_floor_areas` | `read` | 用 M0 切片算逐层面积（不改文档） |
 * | `arch_mass.shape_coefficient` | `read` | 外表面积 / 体积 / 体形系数（1/m；非闭合失败） |
 * | `arch_mass.set_wwr` | `reversible` | 写整栋/按朝向/立面分段的窗墙比（一条 undo） |
 *
 * 写工具都复用 `createDocumentStore`（读-改-写 = 一条 undo）；只读工具不改文档。
 *
 * ## 口径必须写给模型看
 *
 * 1. **单位 mm**：坐标、标高、层高、`from`/`to` 都是文档单位 **mm**；面积换算成
 *    m²（1 m² = 1e6 mm²）、体积 m³（1 m³ = 1e9 mm³）只是读数，不改变存储口径；
 * 2. **Z 向上**：三维场景与切片都是 Z-up 世界坐标（与 cad3d 一致）；
 * 3. **逐层面积是三角网格切片**：层中（层底 + 层高 × 0.5）水平剖切、闭合成环后
 *    求面积；开链不猜（该层返回 `ok:false`）；
 * 4. **立面面积按法向分类**：法向与朝向夹角 < 45° 的三角形面积之和，按立面高度
 *    区间 `[from, to]`（mm）裁剪；
 * 5. **体形系数 = 外表面积 / 体积（1/m）**，只对**闭合、外向绕序**的体块有意义；
 *    未闭合 / 体积 ≤ 0 明确失败，不返回负数。
 *
 * ## 纯逻辑、可直接单测
 *
 * 本文件不 import three / DOM / fetch；所有副作用都经注入的 `store`
 * （`createDocumentStore()`）与 `viewport.sceneMesh()` 发生。Node 测试用假实现
 * 断言"算了什么、返回什么"。
 */

import {
  FACADE_ORIENTATIONS,
  WWR_ORIENTATIONS,
  normalizeBuildingSpec,
  normalizeLevelTable,
  shapeCoefficient,
  sliceMeshLevels,
} from './semantics/index.js'

/** 六条工具的真实注册名（手册、验收与测试都按它取）。 */
export const ARCH_MASS_TOOL_NAMES = Object.freeze({
  getContext: 'arch_mass.get_context',
  setLevels: 'arch_mass.set_levels',
  assignBuilding: 'arch_mass.assign_building',
  computeFloorAreas: 'arch_mass.compute_floor_areas',
  shapeCoefficient: 'arch_mass.shape_coefficient',
  setWwr: 'arch_mass.set_wwr',
})

/** 工具命名空间（与 `ClientToolDescriptor.namespace` 一致）。 */
export const ARCH_MASS_TOOL_NAMESPACE = 'arch_mass'

/** 1 m² = 1e6 mm²。 */
const MM2_PER_M2 = 1e6

/** 切片采样位置：层中（层底 + 层高 × 0.5）。 */
export const FLOOR_AREA_SAMPLE_RATIO = 0.5

function ok(value) {
  return { ok: true, value }
}

function fail(error, issues) {
  return issues === undefined ? { ok: false, error } : { ok: false, error, issues }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 参数表 DSL 的最小校验器（语义与 `bio-core` 的 `runTool` 一致：只报问题，不抛）。 */
function validateArgsShape(parameters, args) {
  const issues = []
  const input = isRecord(args) ? args : {}
  for (const [key, shape] of Object.entries(parameters)) {
    const value = input[key]
    if (value === undefined || value === null) {
      if (shape.required === true) issues.push(`${key}：必填`)
      continue
    }
    switch (shape.type) {
      case 'string':
        if (typeof value !== 'string') issues.push(`${key}：应为字符串`)
        else if (Array.isArray(shape.enum) && !shape.enum.includes(value)) {
          issues.push(`${key}：应为 ${shape.enum.join(' / ')} 之一`)
        }
        break
      case 'number':
        if (!isFiniteNumber(value)) issues.push(`${key}：应为有限数字`)
        break
      case 'boolean':
        if (typeof value !== 'boolean') issues.push(`${key}：应为布尔值`)
        break
      case 'array':
        if (!Array.isArray(value)) issues.push(`${key}：应为数组`)
        break
      case 'object':
        if (!isRecord(value)) issues.push(`${key}：应为对象`)
        break
      default:
        break
    }
  }
  return issues
}

/** 毫米数给模型读数（保留 3 位，避免 float32 噪声）。 */
function round(value, digits = 3) {
  return isFiniteNumber(value) ? Number(value.toFixed(digits)) : null
}

/* ───────────────────────── 文档 / 场景读取 ───────────────────────── */

/** 读文档语义：会话快照优先，没有就 GET 一次（不写）。 */
async function readDocument(store) {
  const cached = typeof store.get === 'function' ? store.get() : null
  if (isRecord(cached)) return { ok: true, value: cached }
  if (typeof store.readDocStore !== 'function') {
    return { ok: false, error: '体块存储不可用：documentStore.readDocStore 缺失。' }
  }
  let read
  try {
    read = await store.readDocStore()
  } catch (error) {
    return {
      ok: false,
      error: `读取体块语义失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (read?.ok !== true) {
    return {
      ok: false,
      error: read?.message ?? read?.reason ?? '读取体块语义失败（文档不可用）',
    }
  }
  return { ok: true, value: read.value }
}

/** 读视口网格快照与长度单位换算（只接受 mm / m，不猜比例尺）。 */
function readScene(viewport) {
  if (
    viewport === null ||
    typeof viewport !== 'object' ||
    typeof viewport.sceneMesh !== 'function'
  ) {
    return {
      ok: false,
      error: '当前宿主没有三维视口（api.viewport.sceneMesh），无法读取体块网格。',
    }
  }
  let snapshot
  try {
    snapshot = viewport.sceneMesh()
  } catch (error) {
    return {
      ok: false,
      error: `读取场景网格失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (snapshot === null || snapshot === undefined) {
    return {
      ok: false,
      error: '视口还没有网格快照（sceneMesh() 返回 null）：无法读取体块网格。',
    }
  }
  const unit = snapshot.lengthUnit
  let scale
  if (unit === undefined || unit === null || unit === 'mm') scale = 1
  else if (unit === 'm') scale = 1000
  else {
    return {
      ok: false,
      error: `不支持的视口长度单位 ${JSON.stringify(unit)}：只接受 mm / m（不猜比例尺）。`,
    }
  }
  const meshes = Array.isArray(snapshot.meshes) ? snapshot.meshes : []
  return { ok: true, snapshot, meshes, scale, lengthUnit: unit ?? 'mm' }
}

/** 场景 bodyId（优先字符串 bodyId，缺失退到序号，与指标插件同口径）。 */
function bodyIdOf(mesh, index) {
  const direct = mesh?.bodyId
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim()
  if (typeof direct === 'number' && Number.isFinite(direct)) return String(direct)
  return `#${index + 1}`
}

/** 场景网格 → mm 坐标的三角网格；缺 positions/indices 返回可读失败。 */
function meshInMillimeters(mesh, scale) {
  if (mesh === null || typeof mesh !== 'object') {
    return { ok: false, error: '网格条目不是对象。' }
  }
  const positions = mesh.positions
  if (positions === null || positions === undefined || typeof positions.length !== 'number') {
    return { ok: false, error: '网格缺少 positions 顶点数组。' }
  }
  if (positions.length % 3 !== 0 || positions.length < 9) {
    return {
      ok: false,
      error: `positions 长度 ${positions.length} 不是 3 的正整数倍（至少 3 个顶点）。`,
    }
  }
  const indices = mesh.indices
  if (indices === null || indices === undefined || typeof indices.length !== 'number') {
    return { ok: false, error: '网格缺少 indices 索引数组。' }
  }
  if (scale === 1) return { ok: true, mesh: { positions, indices } }
  const scaled = new Float64Array(positions.length)
  for (let index = 0; index < positions.length; index += 1) {
    const value = Number(positions[index])
    scaled[index] = Number.isFinite(value) ? value * scale : Number.NaN
  }
  return { ok: true, mesh: { positions: scaled, indices } }
}

/** 在场景快照里按 bodyId 找网格（找不到返回 null）。 */
function findMeshEntry(scene, bodyId) {
  for (let index = 0; index < scene.meshes.length; index += 1) {
    if (bodyIdOf(scene.meshes[index], index) === bodyId) {
      return { mesh: scene.meshes[index], index }
    }
  }
  return null
}

/** 场景体的高度（mm，maxZ − minZ）；取不到返回 null。 */
function sceneBodyHeight(scene, bodyId) {
  const found = findMeshEntry(scene, bodyId)
  if (found === null) return null
  const positions = found.mesh?.positions
  if (positions === null || positions === undefined || typeof positions.length !== 'number') {
    return null
  }
  let minZ = Infinity
  let maxZ = -Infinity
  for (let index = 2; index < positions.length; index += 3) {
    const z = Number(positions[index]) * scene.scale
    if (!Number.isFinite(z)) return null
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null
  return maxZ - minZ
}

/* ───────────────────────── 读数整形 ───────────────────────── */

/** 单体语义 → 模型可读摘要（窗墙比三个字段都在，单位口径明确）。 */
function buildingPayload(bodyId, spec) {
  return {
    bodyId,
    name: typeof spec?.name === 'string' ? spec.name : null,
    useType: typeof spec?.useType === 'string' ? spec.useType : null,
    counted: spec?.counted !== false,
    grossFactor: isFiniteNumber(spec?.grossFactor) ? spec.grossFactor : null,
    wwr: isFiniteNumber(spec?.wwr) ? spec.wwr : null,
    wwrByOrientation: isRecord(spec?.wwrByOrientation) ? { ...spec.wwrByOrientation } : null,
    facades: Array.isArray(spec?.facades)
      ? spec.facades.map((facade) => ({
          orientation: facade.orientation,
          from: facade.from,
          to: facade.to,
          wwr: facade.wwr,
          areaM2: isFiniteNumber(facade.area) ? facade.area : null,
        }))
      : [],
    enableLevels: spec?.enableLevels !== false,
    sliceStep: isFiniteNumber(spec?.sliceStep) ? spec.sliceStep : null,
  }
}

/** 层表 → 模型可读摘要（含层顶标高，方便核对区间）。 */
function levelsPayload(levelsTable) {
  const levels = Array.isArray(levelsTable?.levels) ? levelsTable.levels : []
  return {
    count: levels.length,
    levels: levels.map((level) => ({
      id: level.id,
      name: level.name,
      elevation: level.elevation,
      height: level.height,
      top: level.elevation + level.height,
    })),
  }
}

/* ───────────────────────── 工具表 ───────────────────────── */

/**
 * 创建客户端工具描述符数组。
 *
 * @param {{
 *   store: object,
 *   viewport?: object | null,
 *   state?: object | null,
 * }} options
 */
export function createArchMassClientTools(options = {}) {
  const store = options.store
  if (store === null || typeof store !== 'object' || typeof store.get !== 'function') {
    throw new TypeError('createArchMassClientTools 需要 document store 实例。')
  }
  const viewport = options.viewport ?? null
  const state = options.state ?? null

  /** 写成功后同步面板共享状态（工具与面板看同一份文档快照）。 */
  function syncState(value) {
    if (state === null || typeof state.set !== 'function' || !isRecord(value)) return
    state.set({ status: { kind: 'info', message: 'AI 工具已写入体块语义（一条 undo）' } })
  }

  /** 一条工具：统一参数校验 + 执行体（与场地 / 指标工具同形）。 */
  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: ARCH_MASS_TOOL_NAMESPACE,
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateArgsShape(parameters, args)
      if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
      return execute(args ?? {})
    },
  })

  /** 读场景并在需要时取某个 body 的 mm 网格；返回 `{ok:false,error}` 或场景。 */
  function requireScene() {
    const scene = readScene(viewport)
    if (!scene.ok) return scene
    if (scene.meshes.length === 0) {
      return { ok: false, error: '场景没有体块（sceneMesh().meshes 为空）：没有可计算的网格。' }
    }
    return scene
  }

  return [
    define({
      name: ARCH_MASS_TOOL_NAMES.getContext,
      title: '读取体块上下文',
      description:
        '读取文档里的建筑体块语义（`bio.arch-mass.doc.v1`）：项目标高表（层 id/名称/底标高/层高/层顶，**mm**）、' +
        '已标注单体的业态/计容系数/窗墙比（整栋 `wwr`、按朝向 `wwrByOrientation`、立面分段 `facades`）、正交轴网（X/Y 轴线 mm）' +
        '与**已标注体块数**，并给当前场景的体块数量。口径：**Z 向上**、长度 **mm**、面积换算 m²（1 m² = 1e6 mm²）。' +
        '只读，不改文档；文档还没有体块语义时 `present:false`，不报错。',
      parameters: {},
      impact: 'read',
      execute: async () => {
        const read = await readDocument(store)
        if (!read.ok) return fail(read.error)
        const document = read.value
        const scene = readScene(viewport)
        const levels = document?.levels ? levelsPayload(document.levels) : { count: 0, levels: [] }
        const buildings = isRecord(document?.buildings) ? document.buildings : {}
        const bodyIds = Object.keys(buildings)
        const grids = isRecord(document?.grids) ? document.grids : {}
        const xValues = Array.isArray(grids?.x?.values) ? grids.x.values : []
        const yValues = Array.isArray(grids?.y?.values) ? grids.y.values : []
        return ok({
          present: document !== null,
          levels,
          buildings: bodyIds.map((bodyId) => buildingPayload(bodyId, buildings[bodyId])),
          annotatedBodyCount: bodyIds.length,
          grids: {
            x: { count: xValues.length, values: xValues },
            y: { count: yValues.length, values: yValues },
            labels: isRecord(grids?.labels) ? { ...grids.labels } : {},
          },
          scene: scene.ok
            ? {
                bodyCount: scene.meshes.length,
                lengthUnit: scene.lengthUnit,
              }
            : { bodyCount: null, reason: scene.error },
          units: { length: 'mm', area: 'm2（读数）', note: '文档存储口径是 mm / mm²' },
          note: '只读工具，不改文档；窗墙比/立面分段的下游面积用 compute_floor_areas 或 metrics 插件核对。',
        })
      },
    }),
    define({
      name: ARCH_MASS_TOOL_NAMES.setLevels,
      title: '设置项目标高表',
      description:
        '写项目标高表（文档级 `bio.arch-mass.doc.v1`，一条 undo）。`levels` 按底标高严格递增、层与层不重叠；' +
        '每层 `elevation`（底标高，mm，可为负）与 `height`（层高，mm，> 0）必填；`id` / `name` 可省略，' +
        '省略时自动补 `L1…` / `1F…`（**不推断楼层数**，只补标识）。返回值里是保存后的完整层表。' +
        '非法层表（重叠、逆序、层高 ≤ 0）整条拒绝并给可读原因，不钳制。',
      parameters: {
        levels: {
          type: 'array',
          required: true,
          description: '标高数组：`[{ id?, name?, elevation, height }]`（mm，按 elevation 递增）',
        },
      },
      impact: 'reversible',
      execute: async (args) => {
        if (!Array.isArray(args.levels) || args.levels.length === 0) {
          return fail('levels 必须是非空数组：每层给 elevation（mm）与 height（mm）。')
        }
        /** @type {Array<object>} */
        const levels = []
        for (let index = 0; index < args.levels.length; index += 1) {
          const raw = args.levels[index]
          if (!isRecord(raw)) return fail(`levels[${index}] 必须是对象。`)
          const id =
            typeof raw.id === 'string' && raw.id.trim() !== ''
              ? raw.id.trim()
              : `L${index + 1}`
          const name =
            typeof raw.name === 'string' && raw.name.trim() !== ''
              ? raw.name.trim()
              : `${index + 1}F`
          levels.push({ id, name, elevation: raw.elevation, height: raw.height })
        }
        const normalized = normalizeLevelTable({ version: 1, levels })
        if (!normalized.ok) {
          return fail(`层表不合法：${normalized.errors.join('；')}`)
        }
        let written
        try {
          written = await store.setLevels(normalized.value)
        } catch (error) {
          return fail(
            `写入标高表失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        if (written?.ok !== true) {
          return fail(written?.message ?? written?.reason ?? '写入标高表失败。')
        }
        syncState(written.value)
        return ok({
          levels: levelsPayload(normalized.value),
          undoCount: 1,
          note: '已写入文档（一条 undo）；底标高/层高单位 mm，层与层不重叠。',
        })
      },
    }),
    define({
      name: ARCH_MASS_TOOL_NAMES.assignBuilding,
      title: '标注建筑体块',
      description:
        '把一个场景体块标注为建筑单体并写回文档（一条 undo）。可给 `useType`（固定词表：住宅/办公/商业/酒店/配套/架空/地下/未分类）、' +
        '`counted`（是否计容）、`grossFactor`（计容系数 > 0）、`wwr`（整栋窗墙比 0–1）、`enableLevels`（是否参与逐层切片）、' +
        '`wwrByOrientation`（按朝向窗墙比）。只覆盖传入的字段，其它字段保留。返回**保存后的完整 spec**。' +
        '坏值（窗墙比越界、计容系数 ≤ 0、坏朝向）整条拒绝，不钳制。口径：长度 mm、Z 向上。',
      parameters: {
        bodyId: { type: 'string', required: true, description: '场景体块 id（sceneMesh().bodyId）' },
        useType: {
          type: 'string',
          description: '业态：住宅 / 办公 / 商业 / 酒店 / 配套 / 架空 / 地下 / 未分类',
        },
        counted: { type: 'boolean', description: '是否计容（缺省 true；架空/避难可设 false）' },
        grossFactor: { type: 'number', description: '计容系数（> 0，缺省 1）' },
        wwr: { type: 'number', description: '整栋窗墙比（0–1）' },
        enableLevels: { type: 'boolean', description: '是否参与逐层切片（缺省 true）' },
        wwrByOrientation: {
          type: 'object',
          description: '按朝向窗墙比：{north?, east?, south?, west?}，每个 0–1',
        },
      },
      impact: 'reversible',
      execute: async (args) => {
        const bodyId = args.bodyId.trim()
        if (bodyId === '') return fail('bodyId 必须是非空字符串。')
        const read = await readDocument(store)
        if (!read.ok) return fail(read.error)
        const document = read.value
        const existing = isRecord(document?.buildings?.[bodyId])
          ? { ...document.buildings[bodyId] }
          : { version: 1 }
        const patch = {}
        for (const key of [
          'useType',
          'counted',
          'grossFactor',
          'wwr',
          'enableLevels',
          'wwrByOrientation',
        ]) {
          if (args[key] !== undefined) patch[key] = args[key]
        }
        if (Object.keys(patch).length === 0) {
          return fail(
            '至少给一个要标注的字段：useType / counted / grossFactor / wwr / enableLevels / wwrByOrientation。',
          )
        }
        const spec = { ...existing, ...patch, version: 1 }
        const normalized = normalizeBuildingSpec(spec)
        if (!normalized.ok) {
          return fail(`单体语义不合法：${normalized.errors.join('；')}`)
        }
        let written
        try {
          written = await store.setBuilding(bodyId, normalized.value)
        } catch (error) {
          return fail(
            `写入单体语义失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        if (written?.ok !== true) {
          return fail(written?.message ?? written?.reason ?? '写入单体语义失败。')
        }
        syncState(written.value)
        const scene = readScene(viewport)
        const inScene = scene.ok
          ? scene.meshes.some((mesh, index) => bodyIdOf(mesh, index) === bodyId)
          : false
        const payload = buildingPayload(bodyId, written.value?.buildings?.[bodyId] ?? normalized.value)
        if (!inScene) {
          payload.warning =
            scene.ok
              ? `场景网格里没有 bodyId「${bodyId}」：标注已写入文档，但当前场景找不到对应体块。`
              : `读不到场景网格（${scene.error}）：无法确认 bodyId「${bodyId}」是否存在。`
        }
        payload.undoCount = 1
        payload.note = '已写入文档（一条 undo）；只覆盖传入字段，其它字段保留。'
        return ok(payload)
      },
    }),
    define({
      name: ARCH_MASS_TOOL_NAMES.computeFloorAreas,
      title: '计算逐层面积',
      description:
        '用 M0 水平剖切内核计算逐层面积（只读，不改文档）：对每层在**层中**（层底 + 层高 × 0.5）水平剖切三角网格，' +
        '闭合成环后求精确平面面积。给 `bodyId` 算一个体块；不给就算全部**已标注且 enableLevels !== false** 的体块。' +
        '返回每层 `areaM2` 与 `totalAreaM2`（m²），失败层带可读 `reason`（开链不猜）。' +
        '无层表 / 无网格 / 该体块 enableLevels:false / 场景里找不到体块 → `{ok:false,error}`，**不抛异常**。' +
        '口径：层表单位 mm、Z 向上；面积由三角网格切片得到（不是 AABB 估算）。',
      parameters: {
        bodyId: { type: 'string', description: '可选：只算这个场景体块（缺省算全部已标注体块）' },
      },
      impact: 'read',
      execute: async (args) => {
        const read = await readDocument(store)
        if (!read.ok) return fail(read.error)
        const document = read.value
        const levelsTable = document?.levels
        const levels = Array.isArray(levelsTable?.levels) ? levelsTable.levels : []
        if (levels.length === 0) {
          return fail(
            '文档还没有标高表（bio.arch-mass.doc.v1 → levels）：先用 arch_mass.set_levels 写层表。',
          )
        }
        const scene = requireScene()
        if (!scene.ok) return fail(scene.error)
        const specs = isRecord(document?.buildings) ? document.buildings : {}

        /** @type {string[]} */
        let targets
        if (args.bodyId !== undefined) {
          const bodyId = args.bodyId.trim()
          if (bodyId === '') return fail('bodyId 必须是非空字符串。')
          if (findMeshEntry(scene, bodyId) === null) {
            return fail(`场景网格里没有 bodyId「${bodyId}」：无法计算逐层面积。`)
          }
          if (specs[bodyId]?.enableLevels === false) {
            return fail(
              `体块「${bodyId}」标注为不参与逐层切片（enableLevels:false）：` +
                '先用 arch_mass.assign_building 打开 enableLevels。',
            )
          }
          targets = [bodyId]
        } else {
          targets = Object.keys(specs).filter((bodyId) => specs[bodyId]?.enableLevels !== false)
          if (targets.length === 0) {
            return fail(
              '还没有可计算的已标注体块：先用 arch_mass.assign_building 标注体块（或直接给 bodyId）。',
            )
          }
        }

        const bodies = []
        for (const bodyId of targets) {
          const found = findMeshEntry(scene, bodyId)
          if (found === null) {
            bodies.push({ bodyId, ok: false, error: `场景网格里没有 bodyId「${bodyId}」。` })
            continue
          }
          const mesh = meshInMillimeters(found.mesh, scene.scale)
          if (!mesh.ok) {
            bodies.push({ bodyId, ok: false, error: mesh.error })
            continue
          }
          const levelResults = sliceMeshLevels(mesh.mesh, levelsTable, {
            building: specs[bodyId] ?? {},
            sampleRatio: FLOOR_AREA_SAMPLE_RATIO,
          })
          let totalAreaM2 = 0
          let failedLevelCount = 0
          const levelPayloads = []
          for (const result of levelResults) {
            if (result.ok) totalAreaM2 += result.areaM2
            else failedLevelCount += 1
            const item = {
              levelId: result.levelId,
              name: result.name,
              elevation: result.elevation,
              height: result.height,
              sampleZ: result.sampleZ,
              areaM2: result.ok ? round(result.areaM2) : 0,
              ok: result.ok,
            }
            if (!result.ok && typeof result.reason === 'string') item.reason = result.reason
            if (Array.isArray(result.warnings) && result.warnings.length > 0) {
              item.warnings = result.warnings
            }
            levelPayloads.push(item)
          }
          const body = {
            bodyId,
            ok: failedLevelCount === 0,
            levelCount: levelPayloads.length,
            floorCount: levelPayloads.filter((level) => level.areaM2 > 0).length,
            failedLevelCount,
            totalAreaM2: round(totalAreaM2),
            levels: levelPayloads,
          }
          if (failedLevelCount > 0) {
            body.warning = `${failedLevelCount} 层切片未形成闭合环（M0 明确不猜），这些层面积记 0。`
          }
          bodies.push(body)
        }

        if (args.bodyId !== undefined) {
          const body = bodies[0]
          if (body?.ok !== true && body?.levels === undefined) return fail(body?.error ?? '计算逐层面积失败。')
          return ok({
            ...body,
            method: 'sliced',
            sampleRatio: FLOOR_AREA_SAMPLE_RATIO,
            units: { length: 'mm', area: 'm2' },
            note:
              '面积由三角网格在层中水平剖切、闭合成环后求得（不是 AABB 估算）；' +
              '失败层面积记 0 并给 reason。',
          })
        }
        return ok({
          bodyCount: bodies.length,
          bodies,
          method: 'sliced',
          sampleRatio: FLOOR_AREA_SAMPLE_RATIO,
          units: { length: 'mm', area: 'm2' },
          note:
            '只读计算；每个体块按文档层表逐层切片，面积单位 m²。失败层面积记 0 并给 reason。',
        })
      },
    }),
    define({
      name: ARCH_MASS_TOOL_NAMES.shapeCoefficient,
      title: '计算体形系数',
      description:
        '计算体块的**体形系数 = 外表面积 / 体积**（单位 **1/m**），只读。给 `bodyId` 算一个体块；' +
        '不给就算场景里的全部体块。外表面积 = 全部三角形面积之和（m²）；体积用散度定理（m³）；' +
        '**只对闭合、外向绕序的体块有意义**：先做半边拓扑检查（每条边恰好 2 个三角形），' +
        '未闭合 / 非流形 / 体积 ≤ 0 → 明确失败并给可读 reason，**不返回负数、不猜**。' +
        '口径：Z 向上、长度 mm；不做任何经验折算（不是"外表面积/建筑体积×系数"）。',
      parameters: {
        bodyId: { type: 'string', description: '可选：只算这个场景体块（缺省算全部场景体块）' },
      },
      impact: 'read',
      execute: async (args) => {
        const scene = requireScene()
        if (!scene.ok) return fail(scene.error)
        const read = await readDocument(store)
        if (!read.ok) return fail(read.error)
        const specs = isRecord(read.value?.buildings) ? read.value.buildings : {}

        /** @type {string[]} */
        let targets
        if (args.bodyId !== undefined) {
          const bodyId = args.bodyId.trim()
          if (bodyId === '') return fail('bodyId 必须是非空字符串。')
          if (findMeshEntry(scene, bodyId) === null) {
            return fail(`场景网格里没有 bodyId「${bodyId}」：无法计算体形系数。`)
          }
          targets = [bodyId]
        } else {
          targets = scene.meshes.map((mesh, index) => bodyIdOf(mesh, index))
        }

        const bodies = []
        for (const bodyId of targets) {
          const found = findMeshEntry(scene, bodyId)
          if (found === null) {
            bodies.push({ bodyId, ok: false, error: `场景网格里没有 bodyId「${bodyId}」。` })
            continue
          }
          const mesh = meshInMillimeters(found.mesh, scene.scale)
          if (!mesh.ok) {
            bodies.push({ bodyId, ok: false, error: mesh.error })
            continue
          }
          const result = shapeCoefficient(mesh.mesh)
          if (result.ok !== true) {
            bodies.push({ bodyId, ok: false, error: result.reason })
            continue
          }
          bodies.push({
            bodyId,
            useType: typeof specs[bodyId]?.useType === 'string' ? specs[bodyId].useType : null,
            ok: true,
            surfaceAreaM2: round(result.surfaceAreaM2),
            volumeM3: round(result.volumeM3),
            coefficient: round(result.coefficient, 6),
            units: result.units,
          })
        }

        if (args.bodyId !== undefined) {
          const body = bodies[0]
          if (body?.ok !== true) return fail(body?.error ?? '计算体形系数失败。')
          return ok({
            ...body,
            note: '体形系数 = 外表面积 / 体积（1/m），只对闭合、外向绕序体块有效。',
          })
        }
        const failedCount = bodies.filter((body) => body.ok !== true).length
        return ok({
          bodyCount: bodies.length,
          failedCount,
          bodies,
          units: { surfaceArea: 'm2', volume: 'm3', coefficient: '1/m' },
          note:
            failedCount > 0
              ? `${failedCount} 个体块未闭合 / 体积 ≤ 0，体形系数不可用（见各条 error）。`
              : '体形系数 = 外表面积 / 体积（1/m），只对闭合、外向绕序体块有效。',
        })
      },
    }),
    define({
      name: ARCH_MASS_TOOL_NAMES.setWwr,
      title: '设置窗墙比',
      description:
        '设置体块窗墙比并写回文档（一条 undo）。三种写法：① 给 `orientation`（north/east/south/west）→ 写**按朝向**窗墙比 ' +
        '`wwrByOrientation`；② 再给 `from`/`to`（立面高度区间，mm，0 ≤ from < to）→ 写/替换**立面分段** `facades`，' +
        '同朝向区间不得重叠（与原分段重叠会拒绝并列出原区间，不静默合并）；③ 都不给 → 写整栋 `wwr`。' +
        '`wwr` 必须在 0–1（越界拒绝，不钳制）。返回保存后的完整 spec。' +
        '口径：Z 向上、`from`/`to` 单位 mm；立面面积按法向分类计算（法向与朝向夹角 < 45°）。',
      parameters: {
        bodyId: { type: 'string', required: true, description: '场景体块 id' },
        orientation: {
          type: 'string',
          enum: [...WWR_ORIENTATIONS],
          description: '朝向 north / east / south / west（给 from/to 时是立面分段朝向）',
        },
        wwr: { type: 'number', required: true, description: '窗墙比（0–1）' },
        from: { type: 'number', description: '立面分段底标高（mm，≥ 0；与 to 同时给）' },
        to: { type: 'number', description: '立面分段顶标高（mm，> from；与 from 同时给）' },
      },
      impact: 'reversible',
      execute: async (args) => {
        const bodyId = args.bodyId.trim()
        if (bodyId === '') return fail('bodyId 必须是非空字符串。')
        if (!isFiniteNumber(args.wwr) || args.wwr < 0 || args.wwr > 1) {
          return fail(`wwr 必须是 0–1 的有限数（收到 ${String(args.wwr)}）；已拒绝，不钳制。`)
        }
        const hasRange = args.from !== undefined || args.to !== undefined
        if (hasRange) {
          if (args.orientation === undefined) {
            return fail('给 from/to 时必须同时给 orientation（立面分段属于某个朝向）。')
          }
          if (!isFiniteNumber(args.from) || args.from < 0) {
            return fail(`from 必须是 ≥ 0 的有限数（mm，收到 ${String(args.from)}）。`)
          }
          if (!isFiniteNumber(args.to) || !(args.to > args.from)) {
            return fail(`to 必须大于 from（收到 from=${args.from}，to=${String(args.to)}）。`)
          }
        }
        if (args.orientation !== undefined && !WWR_ORIENTATIONS.includes(args.orientation)) {
          return fail(`orientation 必须是 ${WWR_ORIENTATIONS.join(' / ')} 之一。`)
        }

        const read = await readDocument(store)
        if (!read.ok) return fail(read.error)
        const document = read.value
        const existing = isRecord(document?.buildings?.[bodyId])
          ? { ...document.buildings[bodyId] }
          : { version: 1 }

        if (hasRange) {
          const facadeOrientation = orientationLetterOf(args.orientation)
          if (!FACADE_ORIENTATIONS.includes(facadeOrientation)) {
            return fail(`朝向「${args.orientation}」没有对应的立面字母。`)
          }
          const facades = Array.isArray(existing.facades)
            ? existing.facades.map((facade) => ({ ...facade }))
            : []
          const overlapping = facades.find(
            (facade) =>
              facade.orientation === facadeOrientation &&
              facade.from < args.to &&
              facade.to > args.from,
          )
          if (overlapping !== undefined) {
            const identical =
              overlapping.from === args.from && overlapping.to === args.to
            if (!identical) {
              return fail(
                `立面分段与已有区间重叠：朝向 ${facadeOrientation} ` +
                  `[${overlapping.from}, ${overlapping.to}] mm 与 [${args.from}, ${args.to}] mm。` +
                  '请先调整已有分段（不静默合并）。',
              )
            }
            overlapping.wwr = args.wwr
          } else {
            facades.push({
              orientation: facadeOrientation,
              from: args.from,
              to: args.to,
              wwr: args.wwr,
            })
          }
          existing.facades = facades
        } else if (args.orientation !== undefined) {
          existing.wwrByOrientation = {
            ...(isRecord(existing.wwrByOrientation) ? existing.wwrByOrientation : {}),
            [args.orientation]: args.wwr,
          }
        } else {
          existing.wwr = args.wwr
        }

        const normalized = normalizeBuildingSpec({ ...existing, version: 1 })
        if (!normalized.ok) {
          return fail(`单体语义不合法：${normalized.errors.join('；')}`)
        }
        let written
        try {
          written = await store.setBuilding(bodyId, normalized.value)
        } catch (error) {
          return fail(
            `写入窗墙比失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        if (written?.ok !== true) {
          return fail(written?.message ?? written?.reason ?? '写入窗墙比失败。')
        }
        syncState(written.value)
        const payload = buildingPayload(
          bodyId,
          written.value?.buildings?.[bodyId] ?? normalized.value,
        )
        payload.undoCount = 1
        payload.note =
          '已写入文档（一条 undo）；整栋 wwr、按朝向 wwrByOrientation 与立面分段 facades 三者共存。'
        return ok(payload)
      },
    }),
  ]
}

/** 朝向上/下文的映射：小写方向 → 立面单字母（N/E/S/W）。 */
function orientationLetterOf(orientation) {
  return (
    { north: 'N', east: 'E', south: 'S', west: 'W' }[orientation] ?? ''
  )
}

/** 场景体块高度（mm），供面板新增立面分段时给默认区间。 */
export { sceneBodyHeight }

/** 读场景快照的帮助函数（面板/测试可复用；不执行任何 handler）。 */
export { readScene as readArchMassScene }
