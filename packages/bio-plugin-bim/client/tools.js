/**
 * BIM 查看器的**只读客户端 AI 工具表**（ADR-0058 M3 §4）。
 *
 * 注册方式与其他客户端插件一致：插件在 `apply()` 时把这份描述符数组逐条交给
 * `api.tools.register(tool)`，`bio-plugin-ai` 的合并层再把客户端表与服务端
 * `/api/tools` 合成一张 function 表。**不需要改 AI 插件**。
 *
 * ## 五条工具（全部 impact = read）
 *
 * | 工具 | 干什么 |
 * |---|---|
 * | `bim.list_elements` | 按链接/楼层/类型/名称/GUID 查询构件，分页 + 上限 |
 * | `bim.get_element` | 按链接 + elementId/GUID 读取一个构件的属性集/属性 |
 * | `bim.isolate_storey` | 按链接 + 楼层隔离显示（或清除隔离） |
 * | `bim.color_by_property` | 读属性目录 / 按 (属性集, 属性名) 着色 / 清除 |
 * | `bim.measure` | 两点 / 两条链接或构件的包围盒最近距离（米） |
 *
 * ### 为什么 `isolate_storey` / `color_by_property` 也标 `read`
 *
 * ADR-0058 §4（2026-12-15 用户裁决）：视图配置（可见性、按属性着色、剖切、
 * 楼层过滤等）**随项目持久化**，但不是模型真相；当前选择仍为会话状态。
 * 这两个工具只改视图配置，不写 IFC、不修改项目链接、不调用保存、不产生
 * undo，因此不会出现在"写模型/写文档"的工具清单里；`impact` 是否继续为
 * `read` 是 ADR 中的待确认项，当前维持 `read`。
 *
 * 注意：项目保存时会把视图配置（含楼层隔离、按属性着色规则等）快照进
 * `bim-project.view`（`colorByProperty` 只存规则，颜色打开时重算）；本工具
 * 本身不触发保存，也不修改链接记录。
 *
 * ## 口径必须写给模型看
 *
 * 1. **BIM/IFC 是 Y-up**，坐标与几何单位是**米**：`measure` 的输入点与输出
 *    距离都是当前项目坐标系（几何 + 链接对齐变换后的世界坐标）；
 * 2. **几何按楼层惰性加载**：`measure` 只读取当前已加载的几何；隐藏/被 LRU
 *    释放的楼层不在链接包围盒里，构件几何未加载时明确失败；
 * 3. **测量语义 = 两个轴对齐包围盒（AABB）的最近距离**：点在数学上视为退化
 *    的 AABB；两个盒子重叠时最近距离为 0；同时返回中心距与各自包围盒；
 * 4. **属性值一律是 IFC 字符串**：`get_element` 不推断单位/类型，原样保留
 *    `value` 与可选 `unit`；
 * 5. **隔离只改楼层过滤**：不改变逐构件隐藏/隔离选中/选择集；`clear` 只清
 *    `soloStoreyId`；
 * 6. **按属性着色复用 M2**：颜色规则、缺失/冲突计数由 store 的现有实现给出，
 *    本文件不重复实现颜色逻辑。
 *
 * ## 纯逻辑、可直接单测
 *
 * 本文件不 import three / DOM / fetch；所有副作用都经注入的 `store`
 * （`createProjectStore()`）发生。Node 测试用真实 store + 假 `/api/ifc`
 * 夹具断言"调了什么、返回什么"。
 */

import { visibleElementCount } from '@building-in-one/bio-bim-view'

/** 五条工具的真实注册名（手册、验收与测试都按它取）。 */
export const BIM_TOOL_NAMES = Object.freeze({
  listElements: 'bim.list_elements',
  getElement: 'bim.get_element',
  isolateStorey: 'bim.isolate_storey',
  colorByProperty: 'bim.color_by_property',
  measure: 'bim.measure',
})

/** 工具命名空间（与 `ClientToolDescriptor.namespace` 一致）。 */
export const BIM_TOOL_NAMESPACE = 'bim'

/** 列表工具的分页缺省值与硬上限（超过上限按参数错误拒绝，不静默截断）。 */
export const BIM_LIST_DEFAULT_LIMIT = 50
export const BIM_LIST_MAX_LIMIT = 500

/** 测量结果的保留位数：米保留 6 位（微米），毫米保留 3 位。 */
export const BIM_MEASURE_M_DIGITS = 6
export const BIM_MEASURE_MM_DIGITS = 3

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

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function round(value, digits) {
  return isFiniteNumber(value) ? Number(value.toFixed(digits)) : null
}

/* ───────────────────────── 参数校验（与 bio-core 同口径） ───────────────────────── */

function validateValue(spec, value, path, issues) {
  switch (spec.type) {
    case 'string': {
      if (typeof value !== 'string') {
        issues.push(`${path}：应为字符串`)
        return
      }
      if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
        issues.push(`${path}：只接受 ${spec.enum.join(' | ')} 之一，实际是 "${value}"`)
      }
      return
    }
    case 'number': {
      if (!isFiniteNumber(value)) {
        issues.push(`${path}：应为有限数字`)
        return
      }
      if (spec.integer === true && !Number.isInteger(value)) {
        issues.push(`${path}：应为整数，实际是 ${value}`)
      }
      if (spec.minimum !== undefined && value < spec.minimum) {
        issues.push(`${path}：不得小于 ${spec.minimum}，实际是 ${value}`)
      }
      if (spec.maximum !== undefined && value > spec.maximum) {
        issues.push(`${path}：不得大于 ${spec.maximum}，实际是 ${value}`)
      }
      return
    }
    case 'boolean': {
      if (typeof value !== 'boolean') issues.push(`${path}：应为布尔值`)
      return
    }
    case 'array': {
      if (!Array.isArray(value)) {
        issues.push(`${path}：应为数组`)
        return
      }
      for (const [index, item] of value.entries()) {
        validateValue(spec.items, item, `${path}[${index}]`, issues)
      }
      return
    }
    case 'object': {
      if (!isRecord(value)) {
        issues.push(`${path}：应为对象`)
        return
      }
      for (const [key, child] of Object.entries(spec.properties)) {
        const childValue = value[key]
        if (childValue === undefined || childValue === null) {
          if (child.required === true) issues.push(`${path}.${key}：必填`)
          continue
        }
        validateValue(child, childValue, `${path}.${key}`, issues)
      }
      if (spec.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(spec.properties, key)) {
            issues.push(`${path}.${key}：未声明的字段`)
          }
        }
      }
      return
    }
    default:
      return
  }
}

/** 参数表 DSL 的最小校验器（只报问题，不抛异常）。 */
function validateArgs(parameters, args) {
  if (!isRecord(args)) return ['参数：应为对象']
  const issues = []
  for (const [key, spec] of Object.entries(parameters)) {
    const value = args[key]
    if (value === undefined || value === null) {
      if (spec.required === true) issues.push(`${key}：必填`)
      continue
    }
    validateValue(spec, value, key, issues)
  }
  return issues
}

/* ───────────────────────── project store 读取助手 ───────────────────────── */

function linksOf(store) {
  const state = store.getState()
  return Array.isArray(state?.links) ? state.links : []
}

function linkById(store, linkId) {
  const links = linksOf(store)
  return links.find((link) => link.id === linkId) ?? null
}

function describeAvailableLinks(links) {
  return links.map((link) => `「${link.id}」(${link.displayName ?? link.id})`).join('、')
}

function requireProjectLinks(store, action) {
  const links = linksOf(store)
  if (links.length === 0) {
    return {
      ok: false,
      error:
        `项目里还没有 IFC 链接，无法${action}：` +
        '请先在「BIM 查看」里导入 IFC 或打开一个项目（只读工具不会替你导入或新建）。',
    }
  }
  return { ok: true, links }
}

function requireLink(store, linkId, action) {
  const project = requireProjectLinks(store, action)
  if (!project.ok) return project
  const link = project.links.find((item) => item.id === linkId) ?? null
  if (link === null) {
    return {
      ok: false,
      error:
        `找不到 IFC 链接「${linkId}」，无法${action}；` +
        `当前项目的链接有 ${describeAvailableLinks(project.links)}。`,
    }
  }
  return { ok: true, links: project.links, link }
}

/** 链接的模型树/索引是否已经可用；不可用时返回可读原因。 */
function requireLinkIndex(link, action) {
  if (link.index === null || link.index === undefined) {
    const detail =
      link.status === 'opening'
        ? '链接还在打开/读取模型树'
        : link.error?.message !== undefined
          ? `读取失败：${link.error.message}`
          : `状态=${String(link.status ?? 'unknown')}`
    return {
      ok: false,
      error: `链接「${link.displayName ?? link.id}」(${link.id}) 的模型树尚未加载完成，无法${action}（${detail}）。`,
    }
  }
  return { ok: true }
}

function elementSummary(element) {
  return {
    id: element.id,
    guid: typeof element.guid === 'string' && element.guid !== '' ? element.guid : null,
    type: typeof element.type === 'string' ? element.type : 'UNKNOWN',
    name:
      typeof element.name === 'string' && element.name !== '' ? element.name : null,
    storeyId:
      typeof element.storeyId === 'string' && element.storeyId !== ''
        ? element.storeyId
        : null,
    storeyName:
      typeof element.storeyName === 'string' && element.storeyName !== ''
        ? element.storeyName
        : null,
  }
}

function storeySummary(storey) {
  if (storey === null || storey === undefined) return null
  return {
    id: storey.id,
    name: typeof storey.name === 'string' ? storey.name : null,
    ...(typeof storey.guid === 'string' && storey.guid !== ''
      ? { guid: storey.guid }
      : {}),
  }
}

/** 构件/楼层等可选字符串过滤条件：给了空字符串视为参数错误，不静默变成"不过滤"。 */
function trimmedOptionalText(args, key, issues) {
  const raw = args[key]
  if (raw === undefined || raw === null) return null
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') {
    issues.push(`${key}：不能是空字符串（省略该参数表示不按它过滤）`)
    return null
  }
  return text
}

/** 在一条链接的索引里按 id 或 GUID 解析构件，返回去重后的匹配列表。 */
function matchElementsInLink(link, { elementId, guid }) {
  const index = link.index
  const found = new Map()
  if (elementId !== null) {
    const byId = index?.elements?.get(elementId)
    if (byId !== undefined && byId !== null) found.set(byId.id, byId)
    return [...found.values()].map((element) => ({ link, element }))
  }
  const exact = index?.elementsByGuid?.get(guid)
  if (exact !== undefined && exact !== null) found.set(exact.id, exact)
  // IFC GUID 大小写不敏感地再扫一遍（精确表按原样存）；重复命中的同一构件只算一次。
  const needle = guid.toLowerCase()
  for (const element of index?.elementList ?? []) {
    if (typeof element.guid !== 'string') continue
    if (element.guid.toLowerCase() !== needle) continue
    found.set(element.id, element)
  }
  return [...found.values()].map((element) => ({ link, element }))
}

function normalizePropertySets(raw) {
  const propertySets = []
  let propertyCount = 0
  for (const set of Array.isArray(raw) ? raw : []) {
    if (!isRecord(set)) continue
    const name = typeof set.name === 'string' ? set.name : ''
    if (name === '') continue
    const properties = []
    for (const property of Array.isArray(set.properties) ? set.properties : []) {
      if (!isRecord(property)) continue
      const propertyName = typeof property.name === 'string' ? property.name : ''
      if (propertyName === '') continue
      const value =
        property.value === undefined || property.value === null
          ? ''
          : String(property.value)
      const item = { name: propertyName, value }
      if (typeof property.unit === 'string' && property.unit !== '') item.unit = property.unit
      properties.push(item)
    }
    propertyCount += properties.length
    propertySets.push({ name, properties })
  }
  return { propertySets, propertyCount }
}

function errorMessageOf(result, fallback) {
  if (result !== null && typeof result === 'object') {
    if (typeof result.error === 'string' && result.error !== '') return result.error
    if (typeof result.error?.message === 'string' && result.error.message !== '') {
      const code =
        typeof result.error.code === 'string' && result.error.code !== ''
          ? `${result.error.code}: `
          : ''
      return `${code}${result.error.message}`
    }
    if (typeof result.message === 'string' && result.message !== '') return result.message
  }
  return fallback
}

/* ───────────────────────── 测量：AABB 数学 ───────────────────────── */

function centerOf(box) {
  return [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ]
}

function pointBox(point) {
  return { min: [...point], max: [...point] }
}

/** 两个 AABB 的最近距离：逐轴间隔（重叠为 0）的欧氏长度。 */
function aabbDistance(a, b) {
  let sumSquares = 0
  for (let axis = 0; axis < 3; axis += 1) {
    const gap = Math.max(
      a.min[axis] - b.max[axis],
      b.min[axis] - a.max[axis],
      0,
    )
    sumSquares += gap * gap
  }
  return Math.sqrt(sumSquares)
}

function pointDistance(a, b) {
  const dx = a[0] - b[0]
  const dy = a[1] - b[1]
  const dz = a[2] - b[2]
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function roundedBox(box) {
  return {
    min: box.min.map((value) => round(value, BIM_MEASURE_M_DIGITS)),
    max: box.max.map((value) => round(value, BIM_MEASURE_M_DIGITS)),
    center: centerOf(box).map((value) => round(value, BIM_MEASURE_M_DIGITS)),
  }
}

/** 解析 measure 的端点：点（x/y/z，米）或链接/构件引用（linkId + 可选 elementId）。 */
function parseMeasureEndpoint(raw, label) {
  if (!isRecord(raw)) {
    return { ok: false, error: `${label} 必须是对象：给 x/y/z（点，米）或 linkId（链接/构件包围盒）。` }
  }
  const hasX = raw.x !== undefined && raw.x !== null
  const hasY = raw.y !== undefined && raw.y !== null
  const hasZ = raw.z !== undefined && raw.z !== null
  const hasLink = raw.linkId !== undefined && raw.linkId !== null
  const hasElement = raw.elementId !== undefined && raw.elementId !== null
  const pointParts = [hasX, hasY, hasZ].filter(Boolean).length

  if (pointParts > 0) {
    if (pointParts !== 3) {
      return {
        ok: false,
        error: `${label} 的 x/y/z 必须同时给出（项目坐标，单位米）；不能只给其中一部分。`,
      }
    }
    if (hasLink || hasElement) {
      return {
        ok: false,
        error: `${label} 不能同时给点坐标（x/y/z）和 linkId/elementId：请在"点"与"包围盒"里二选一。`,
      }
    }
    if (![raw.x, raw.y, raw.z].every(isFiniteNumber)) {
      return { ok: false, error: `${label} 的 x/y/z 必须是有限数字（单位米）。` }
    }
    return {
      ok: true,
      endpoint: {
        kind: 'point',
        point: [raw.x, raw.y, raw.z],
        // 点端点在结果里保留用户给的坐标。
        source: { kind: 'point', point: [raw.x, raw.y, raw.z] },
      },
    }
  }

  if (hasLink) {
    if (typeof raw.linkId !== 'string' || raw.linkId.trim() === '') {
      return { ok: false, error: `${label} 的 linkId 必须是非空字符串。` }
    }
    let elementId = null
    if (hasElement) {
      if (typeof raw.elementId !== 'string' || raw.elementId.trim() === '') {
        return { ok: false, error: `${label} 的 elementId 必须是非空字符串（省略表示整条链接）。` }
      }
      elementId = raw.elementId.trim()
    }
    return {
      ok: true,
      endpoint: {
        kind: 'bbox',
        linkId: raw.linkId.trim(),
        elementId,
        source: {
          kind: elementId === null ? 'link' : 'element',
          linkId: raw.linkId.trim(),
          ...(elementId === null ? {} : { elementId }),
        },
      },
    }
  }

  if (hasElement) {
    return {
      ok: false,
      error: `${label} 给了 elementId 但缺少 linkId：包围盒端点需要同时指明链接（或改用 x/y/z 点）。`,
    }
  }
  return {
    ok: false,
    error: `${label} 没有有效内容：给 x/y/z（点，米）或 linkId（可选 elementId）。`,
  }
}

/* ───────────────────────── 工具表 ───────────────────────── */

/**
 * 创建 BIM 只读客户端工具描述符数组。
 *
 * @param {{ store: ReturnType<import('./project-store.js').createProjectStore> }} options
 */
export function createBimClientTools(options = {}) {
  const store = options.store
  if (store === null || typeof store !== 'object' || typeof store.getState !== 'function') {
    throw new TypeError('createBimClientTools 需要 project store 实例（提供 getState()）。')
  }

  /** 一条工具：统一参数校验 + 执行体（与场地/体块/指标工具同形）。 */
  const define = ({ name, title, description, parameters, impact = 'read', execute }) => ({
    name,
    namespace: BIM_TOOL_NAMESPACE,
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateArgs(parameters, args)
      if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
      try {
        return await execute(args ?? {})
      } catch (error) {
        return fail(`${name} 执行失败：${messageOf(error)}`)
      }
    },
  })

  return [
    define({
      name: BIM_TOOL_NAMES.listElements,
      title: '查询 BIM 构件',
      description:
        '只读查询项目里的 IFC 构件（跨链接）：可按 linkId / storeyId / storeyName / type / name / guid 过滤，' +
        '按树顺序分页。返回每个构件的 linkId、链接名、构件 id、GUID、IFC 类型、名称、所在楼层 id/名称。' +
        `分页参数 offset（默认 0）与 limit（默认 ${BIM_LIST_DEFAULT_LIMIT}，上限 ${BIM_LIST_MAX_LIMIT}）；` +
        'name 是名称包含（大小写不敏感），guid 是精确匹配（大小写不敏感），type 是 IFC 类型精确匹配（大小写不敏感）。' +
        '不写 IFC、不改项目文档、不改选择。无项目/无 IFC 链接/链接模型树未加载/无匹配 → 可读失败，不抛异常。' +
        '先用本工具拿 linkId 与 elementId，再调用 bim.get_element / bim.isolate_storey / bim.color_by_property / bim.measure。',
      parameters: {
        linkId: {
          type: 'string',
          description: '只查这条链接（链接 id，如 lnk-1）；省略 = 查项目里全部链接',
        },
        storeyId: {
          type: 'string',
          description: '只查这个楼层（树里的 storey 节点 id）；省略 = 不限楼层',
        },
        storeyName: {
          type: 'string',
          description: '楼层名称包含文本（大小写不敏感）；省略 = 不限楼层名',
        },
        type: {
          type: 'string',
          description: 'IFC 类型精确匹配（大小写不敏感，如 IFCWALL / IFCCOLUMN）',
        },
        name: {
          type: 'string',
          description: '构件名称包含文本（大小写不敏感）',
        },
        guid: {
          type: 'string',
          description: 'IFC GUID 精确匹配（大小写不敏感）',
        },
        offset: {
          type: 'number',
          integer: true,
          minimum: 0,
          description: '分页起点（默认 0；匹配结果不足 offset 时返回可读失败）',
        },
        limit: {
          type: 'number',
          integer: true,
          minimum: 1,
          maximum: BIM_LIST_MAX_LIMIT,
          description: `每页数量（默认 ${BIM_LIST_DEFAULT_LIMIT}，上限 ${BIM_LIST_MAX_LIMIT}；超过上限拒绝，不静默截断）`,
        },
      },
      execute: async (args) => {
        const issues = []
        const linkId = trimmedOptionalText(args, 'linkId', issues)
        const storeyId = trimmedOptionalText(args, 'storeyId', issues)
        const storeyName = trimmedOptionalText(args, 'storeyName', issues)
        const type = trimmedOptionalText(args, 'type', issues)
        const name = trimmedOptionalText(args, 'name', issues)
        const guid = trimmedOptionalText(args, 'guid', issues)
        if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)

        const project = requireProjectLinks(store, '查询构件')
        if (!project.ok) return fail(project.error)
        const links = project.links

        let scoped = []
        if (linkId !== null) {
          const link = linkById(store, linkId)
          if (link === null) {
            return fail(
              `找不到 IFC 链接「${linkId}」，无法查询构件；当前项目的链接有 ${describeAvailableLinks(links)}。`,
            )
          }
          scoped = [link]
        } else {
          scoped = links
        }

        const warnings = []
        const matched = []
        let searchedLinks = 0
        for (const link of scoped) {
          if (link.index === null || link.index === undefined) {
            if (linkId !== null) {
              const ready = requireLinkIndex(link, '查询构件')
              if (!ready.ok) return fail(ready.error)
            }
            warnings.push(
              `链接「${link.displayName ?? link.id}」(${link.id}) 的模型树尚未加载完成，未参与本次查询。`,
            )
            continue
          }
          searchedLinks += 1
          const typeNeedle = type === null ? null : type.toLowerCase()
          const nameNeedle = name === null ? null : name.toLowerCase()
          const guidNeedle = guid === null ? null : guid.toLowerCase()
          const storeyNameNeedle = storeyName === null ? null : storeyName.toLowerCase()
          for (const element of link.index.elementList) {
            if (storeyId !== null && element.storeyId !== storeyId) continue
            if (typeNeedle !== null && String(element.type ?? '').toLowerCase() !== typeNeedle) {
              continue
            }
            if (nameNeedle !== null) {
              const elementName = typeof element.name === 'string' ? element.name : ''
              if (!elementName.toLowerCase().includes(nameNeedle)) continue
            }
            if (guidNeedle !== null) {
              const elementGuid = typeof element.guid === 'string' ? element.guid : ''
              if (elementGuid.toLowerCase() !== guidNeedle) continue
            }
            if (storeyNameNeedle !== null) {
              const elementStoreyName =
                typeof element.storeyName === 'string' ? element.storeyName : ''
              if (!elementStoreyName.toLowerCase().includes(storeyNameNeedle)) continue
            }
            matched.push({ link, element })
          }
        }

        if (searchedLinks === 0) {
          return fail('没有可查询的 IFC 链接：所有链接的模型树都尚未加载完成，请稍后重试。')
        }
        if (matched.length === 0) {
          const conditions = []
          if (linkId !== null) conditions.push(`linkId=${linkId}`)
          if (storeyId !== null) conditions.push(`storeyId=${storeyId}`)
          if (storeyName !== null) conditions.push(`storeyName 包含「${storeyName}」`)
          if (type !== null) conditions.push(`type=${type}`)
          if (name !== null) conditions.push(`name 包含「${name}」`)
          if (guid !== null) conditions.push(`guid=${guid}`)
          return fail(
            `没有匹配的构件（条件：${conditions.length === 0 ? '无' : conditions.join('、')}）；` +
              `已查询 ${searchedLinks} 条链接。请用 bim.list_elements 放宽条件，或先用 bim.list_elements 带 linkId 查看可用构件。`,
          )
        }

        const offset =
          args.offset === undefined || args.offset === null ? 0 : args.offset
        const limit =
          args.limit === undefined || args.limit === null
            ? BIM_LIST_DEFAULT_LIMIT
            : args.limit
        if (offset >= matched.length) {
          return fail(
            `offset=${offset} 超出匹配总数 ${matched.length}：请把 offset 放在 0 到 ${Math.max(0, matched.length - 1)} 之间。`,
          )
        }
        const page = matched.slice(offset, offset + limit)
        const elements = page.map(({ link, element }) => ({
          linkId: link.id,
          linkName: link.displayName ?? link.id,
          ...elementSummary(element),
        }))
        const nextOffset = offset + page.length < matched.length ? offset + page.length : null
        return ok({
          totalMatched: matched.length,
          offset,
          limit,
          returned: elements.length,
          hasMore: nextOffset !== null,
          nextOffset,
          elements,
          warnings,
          note:
            '只读查询：按项目链接顺序 + 树顺序返回；不写 IFC/项目文档，也不改变选择。' +
            '分页用 offset + limit 继续取下一页。',
        })
      },
    }),

    define({
      name: BIM_TOOL_NAMES.getElement,
      title: '读取 BIM 构件属性',
      description:
        '只读读取一个 IFC 构件的属性集/属性（Pset → 属性名/值/可选单位）。' +
        '按 linkId + elementId（树节点 id / expressID）或 linkId + guid 定位；linkId 省略时在全部已加载链接里按标识查，' +
        '跨链接重复或标识不唯一会明确报错并列出匹配项，请带 linkId 重试。' +
        '缺失构件、未知链接、链接模型树未加载、属性接口失败 → 可读失败，不抛异常。' +
        '只读且不改变当前选择、不写 IFC/项目文档；GUID 精确匹配（大小写不敏感），属性值保持 IFC 的字符串口径（不猜单位）。',
      parameters: {
        linkId: {
          type: 'string',
          description: '构件所在链接 id；省略 = 在全部已加载链接里查（重名会被报不唯一）',
        },
        elementId: {
          type: 'string',
          description: '构件 id（树节点 id / expressID）；与 guid 二选一',
        },
        guid: {
          type: 'string',
          description: 'IFC GUID；与 elementId 二选一（大小写不敏感）',
        },
      },
      execute: async (args) => {
        const issues = []
        const linkId = trimmedOptionalText(args, 'linkId', issues)
        const elementId = trimmedOptionalText(args, 'elementId', issues)
        const guid = trimmedOptionalText(args, 'guid', issues)
        if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
        if (elementId === null && guid === null) {
          return fail('需要给 elementId 或 guid 之一来定位构件（不要两个都不给）。')
        }
        if (elementId !== null && guid !== null) {
          return fail('elementId 与 guid 只能给一个，请不要同时给（避免两个标识指向不同构件）。')
        }
        const identifier = elementId !== null ? `构件 id「${elementId}」` : `GUID「${guid}」`

        const project = requireProjectLinks(store, '读取构件属性')
        if (!project.ok) return fail(project.error)
        const links = project.links

        let candidates = links
        const warnings = []
        if (linkId !== null) {
          const link = linkById(store, linkId)
          if (link === null) {
            return fail(
              `找不到 IFC 链接「${linkId}」，无法读取构件属性；当前项目的链接有 ${describeAvailableLinks(links)}。`,
            )
          }
          const ready = requireLinkIndex(link, '读取构件属性')
          if (!ready.ok) return fail(ready.error)
          candidates = [link]
        } else {
          for (const link of links) {
            if (link.index === null || link.index === undefined) {
              warnings.push(
                `链接「${link.displayName ?? link.id}」(${link.id}) 的模型树尚未加载完成，未参与查找。`,
              )
            }
          }
          candidates = links.filter((link) => link.index !== null && link.index !== undefined)
          if (candidates.length === 0) {
            return fail('没有可查询的 IFC 链接：所有链接的模型树都尚未加载完成，请稍后重试。')
          }
        }

        const matches = []
        for (const link of candidates) {
          for (const match of matchElementsInLink(link, { elementId, guid })) {
            matches.push(match)
          }
        }
        if (matches.length === 0) {
          const scope =
            linkId !== null
              ? `链接「${linkId}」里`
              : `已加载的 ${candidates.length} 条链接里`
          return fail(
            `找不到构件：在${scope}没有${identifier}对应的构件。` +
              '请先用 bim.list_elements 确认链接/构件 id 或 GUID。',
          )
        }
        if (matches.length > 1) {
          const list = matches
            .slice(0, 10)
            .map(({ link, element }) => `${link.id}/${element.id}（${element.name ?? '未命名'}）`)
            .join('、')
          return fail(
            `构件标识不唯一：${identifier}在已加载链接里匹配到 ${matches.length} 个构件` +
              `${matches.length > 10 ? '（只列前 10 个）' : ''}：${list}。请同时给 linkId 以限定链接。`,
          )
        }

        const match = matches[0]
        if (typeof store.readElementProperties !== 'function') {
          return fail('当前 project store 不支持只读构件属性查询（缺少 readElementProperties）。')
        }
        const result = await store.readElementProperties(match.link.id, match.element.id)
        if (result?.ok !== true) {
          return fail(
            errorMessageOf(result, `读取链接「${match.link.id}」构件「${match.element.id}」的属性失败。`),
          )
        }
        const { propertySets, propertyCount } = normalizePropertySets(result.propertySets)
        return ok({
          linkId: match.link.id,
          linkName: match.link.displayName ?? match.link.id,
          element: elementSummary(match.element),
          propertySets,
          propertySetCount: propertySets.length,
          propertyCount,
          warnings,
          note:
            '只读查询：不改当前选择、不写 IFC/项目文档；属性值一律按 IFC 字符串保留，' +
            'unit 只在 IFC 显式给单位时出现。没有属性集的构件返回空数组。',
        })
      },
    }),

    define({
      name: BIM_TOOL_NAMES.isolateStorey,
      title: '隔离 BIM 楼层',
      description:
        '按链接 + 楼层 id 隔离显示（楼层单选，复用 store 现有视图状态）：只显示该楼层的构件；' +
        '或 clear=true 明确清除该链接的楼层隔离（恢复该链接原本的楼层可见性）。' +
        '只改视图配置（楼层隔离/soloStoreyId 随项目文档保存），不改变逐构件隐藏、逐构件隔离或选择集，' +
        '不写 IFC、不修改项目链接、不调用保存、不产生 undo。' +
        '链接不存在、楼层 id 不存在、模型树未加载 → 可读失败，不抛异常；成功返回动作、隔离的楼层与可见构件数。',
      parameters: {
        linkId: {
          type: 'string',
          required: true,
          description: '链接 id（用 bim.list_elements 可查）',
        },
        storeyId: {
          type: 'string',
          description: '要隔离的楼层 id（树里的 storey 节点 id）；与 clear=true 二选一',
        },
        clear: {
          type: 'boolean',
          description: 'true = 清除该链接的楼层隔离（恢复未隔离状态）；缺省 false',
        },
      },
      execute: async (args) => {
        const issues = []
        const linkId = trimmedOptionalText(args, 'linkId', issues)
        const storeyId = trimmedOptionalText(args, 'storeyId', issues)
        if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
        if (linkId === null) return fail('linkId 必填。')
        const clear = args.clear === true
        if (clear) {
          if (storeyId !== null) {
            return fail('clear=true 时不要同时给 storeyId：清除隔离与指定楼层只能二选一。')
          }
        } else if (storeyId === null) {
          return fail('需要给 storeyId 来隔离该楼层，或 clear=true 清除该链接的楼层隔离。')
        }

        const found = requireLink(store, linkId, '设置楼层隔离')
        if (!found.ok) return fail(found.error)
        const link = found.link
        const ready = requireLinkIndex(link, '设置楼层隔离')
        if (!ready.ok) return fail(ready.error)
        if (typeof store.setSoloStorey !== 'function') {
          return fail('当前 project store 不支持楼层隔离（缺少 setSoloStorey）。')
        }
        if (typeof store.getLinkView !== 'function') {
          return fail('当前 project store 不支持读取链接视图状态（缺少 getLinkView）。')
        }

        const beforeView = store.getLinkView(linkId)
        const beforeSolo =
          typeof beforeView?.soloStoreyId === 'string' && beforeView.soloStoreyId !== ''
            ? beforeView.soloStoreyId
            : null

        let targetStorey = null
        if (clear) {
          store.setSoloStorey(linkId, null)
        } else {
          const storeys = Array.isArray(link.index.storeys) ? link.index.storeys : []
          targetStorey = storeys.find((storey) => storey.id === storeyId) ?? null
          if (targetStorey === null) {
            const available = storeys
              .slice(0, 12)
              .map((storey) => `「${storey.id}」(${storey.name ?? '未命名'})`)
              .join('、')
            return fail(
              `链接「${link.displayName ?? link.id}」(${link.id}) 里没有楼层 id「${storeyId}」；` +
                `可用楼层：${available === '' ? '无（模型树里没有楼层节点）' : available}` +
                `${storeys.length > 12 ? ` 等共 ${storeys.length} 个` : ''}。`,
            )
          }
          store.setSoloStorey(linkId, storeyId)
        }

        const afterView = store.getLinkView(linkId)
        const afterSolo =
          typeof afterView?.soloStoreyId === 'string' && afterView.soloStoreyId !== ''
            ? afterView.soloStoreyId
            : null
        const expected = clear ? null : storeyId
        if (afterSolo !== expected) {
          return fail(
            `楼层隔离没有生效：期望 soloStoreyId=${String(expected)}，实际是 ${String(afterSolo)}。`,
          )
        }
        const isolatedStorey =
          afterSolo === null
            ? null
            : targetStorey ??
              (link.index.storeys ?? []).find((storey) => storey.id === afterSolo) ??
              null
        const visible =
          afterView !== null && afterView !== undefined
            ? visibleElementCount(link.index, afterView)
            : null
        return ok({
          action: clear ? 'clear' : 'isolate',
          changed: beforeSolo !== afterSolo,
          linkId: link.id,
          linkName: link.displayName ?? link.id,
          soloStoreyId: afterSolo,
          storey: storeySummary(isolatedStorey),
          visibleElementCount: visible,
          elementCount: Array.isArray(link.index.elementList)
            ? link.index.elementList.length
            : null,
          note:
            '只改变视图配置（楼层隔离/楼层单选随项目文档保存）：不写 IFC、不修改项目链接、不调用保存、不产生 undo。' +
            '逐构件隐藏/隔离与选择集不受影响；用 clear=true 恢复。',
        })
      },
    }),

    define({
      name: BIM_TOOL_NAMES.colorByProperty,
      title: 'BIM 按属性着色',
      description:
        '复用 M2 的按属性着色规则（颜色逻辑在 store/logic 里，本工具不重复实现）。三种 mode：' +
        'catalog = 读取（必要时向宿主获取并缓存）某链接的属性目录（distinct 属性集/属性名 + 覆盖构件数）；' +
        'apply = 按 propertySet + propertyName 应用着色（先校验该对在属性目录里存在，再调用 store）；' +
        'clear = 恢复按 IFC 类型着色。' +
        '只改视图配置（按属性着色规则随项目文档保存，颜色映射打开时按规则重算），' +
        '不写 IFC、不修改项目链接、不调用保存、不产生 undo。' +
        '未知链接、模型树未加载、目录/属性值接口失败、属性对不存在 → 可读失败，不抛异常；' +
        'apply 失败时保留该链接上一次成功的着色。',
      parameters: {
        linkId: {
          type: 'string',
          required: true,
          description: '链接 id（用 bim.list_elements 可查）',
        },
        mode: {
          type: 'string',
          required: true,
          enum: ['catalog', 'apply', 'clear'],
          description: 'catalog = 读/取属性目录；apply = 应用按属性着色；clear = 清除并恢复按类型着色',
        },
        propertySet: {
          type: 'string',
          description: '属性集名（mode=apply 必填；可用 mode=catalog 查）',
        },
        propertyName: {
          type: 'string',
          description: '属性名（mode=apply 必填；可用 mode=catalog 查）',
        },
      },
      execute: async (args) => {
        const issues = []
        const linkId = trimmedOptionalText(args, 'linkId', issues)
        const propertySet = trimmedOptionalText(args, 'propertySet', issues)
        const propertyName = trimmedOptionalText(args, 'propertyName', issues)
        if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
        if (linkId === null) return fail('linkId 必填。')
        const mode = args.mode

        const found = requireLink(store, linkId, '按属性着色')
        if (!found.ok) return fail(found.error)
        const link = found.link
        const ready = requireLinkIndex(link, '按属性着色')
        if (!ready.ok) return fail(ready.error)

        if (mode === 'catalog') {
          if (typeof store.loadPropertyCatalog !== 'function') {
            return fail('当前 project store 不支持读取属性目录（缺少 loadPropertyCatalog）。')
          }
          let cached = null
          if (typeof store.getPropertyCatalog === 'function') {
            cached = store.getPropertyCatalog(linkId)
          }
          let catalog = cached
          if (catalog === null || catalog === undefined) {
            try {
              catalog = await store.loadPropertyCatalog(linkId)
            } catch (error) {
              return fail(
                `读取链接「${link.displayName ?? link.id}」的属性目录失败：${messageOf(error)}。`,
              )
            }
          }
          if (catalog === null || catalog === undefined || !Array.isArray(catalog.entries)) {
            return fail(`读取链接「${link.displayName ?? link.id}」的属性目录失败：宿主没有返回属性目录。`)
          }
          const entries = catalog.entries
            .filter((entry) => isRecord(entry))
            .map((entry) => ({
              propertySet: entry.propertySet,
              propertyName: entry.propertyName,
              elementCount: isFiniteNumber(entry.elementCount) ? entry.elementCount : 0,
            }))
          return ok({
            mode: 'catalog',
            linkId: link.id,
            linkName: link.displayName ?? link.id,
            source: cached !== null && cached !== undefined ? 'cache' : 'loaded',
            totalElements: isFiniteNumber(catalog.totalElements) ? catalog.totalElements : null,
            entryCount: entries.length,
            entries,
            note:
              '属性目录只含 distinct 的（属性集, 属性名）与覆盖构件数，不含逐构件属性；' +
              '用 apply 传入目录里存在的 propertySet + propertyName。',
          })
        }

        if (mode === 'apply') {
          if (propertySet === null || propertyName === null) {
            return fail('mode=apply 需要同时给 propertySet 与 propertyName（可先用 mode=catalog 查目录）。')
          }
          if (typeof store.applyPropertyColor !== 'function') {
            return fail('当前 project store 不支持按属性着色（缺少 applyPropertyColor）。')
          }
          // 目录校验：避免拼错属性集/属性名后"全部缺失"却被当成成功着色。
          if (typeof store.loadPropertyCatalog !== 'function') {
            return fail('当前 project store 不支持读取属性目录（缺少 loadPropertyCatalog），无法校验属性对。')
          }
          let catalog =
            typeof store.getPropertyCatalog === 'function'
              ? store.getPropertyCatalog(linkId)
              : null
          if (catalog === null || catalog === undefined) {
            try {
              catalog = await store.loadPropertyCatalog(linkId)
            } catch (error) {
              return fail(
                `读取链接「${link.displayName ?? link.id}」的属性目录失败：${messageOf(error)}。`,
              )
            }
          }
          const entries = Array.isArray(catalog?.entries) ? catalog.entries : []
          const present = entries.some(
            (entry) => entry?.propertySet === propertySet && entry?.propertyName === propertyName,
          )
          if (!present) {
            const sameSet = entries
              .filter((entry) => entry?.propertySet === propertySet)
              .slice(0, 8)
              .map((entry) => entry.propertyName)
            const hint =
              sameSet.length > 0
                ? `属性集「${propertySet}」下可用属性：${sameSet.join('、')}`
                : entries.length === 0
                  ? '该链接的属性目录为空（模型可能没有可读属性集）'
                  : `可用示例：${entries
                      .slice(0, 6)
                      .map((entry) => `${entry.propertySet}.${entry.propertyName}`)
                      .join('、')}`
            return fail(
              `属性目录里没有（属性集=${propertySet}，属性名=${propertyName}）；${hint}。` +
                '请用 mode=catalog 查看完整目录后再试。',
            )
          }
          let result
          try {
            result = await store.applyPropertyColor(linkId, { propertySet, propertyName })
          } catch (error) {
            return fail(`按属性着色失败：${messageOf(error)}。`)
          }
          if (result?.ok !== true) {
            return fail(
              `按属性着色失败：${errorMessageOf(result, 'store 没有返回成功结果')}。` +
                '上一次成功的着色保持不变。',
            )
          }
          return ok({
            mode: 'apply',
            linkId: link.id,
            linkName: link.displayName ?? link.id,
            colorMode: 'property',
            rule: result.rule ?? { propertySet, propertyName },
            counts: result.counts ?? null,
            note:
              '按属性着色规则已写入当前视图配置（随项目文档保存；颜色映射是运行时派生）。' +
              '不写 IFC、不调用保存、不产生 undo。' +
              '缺失/空值/冲突的颜色与计数由 M2 规则给出；用 mode=clear 恢复按 IFC 类型着色。',
          })
        }

        // mode === 'clear'
        if (typeof store.clearPropertyColor !== 'function') {
          return fail('当前 project store 不支持清除按属性着色（缺少 clearPropertyColor）。')
        }
        const previous =
          typeof store.getPropertyColorRule === 'function'
            ? store.getPropertyColorRule(linkId)
            : null
        let cleared = false
        try {
          cleared = store.clearPropertyColor(linkId) === true
        } catch (error) {
          return fail(`清除按属性着色失败：${messageOf(error)}。`)
        }
        return ok({
          mode: 'clear',
          linkId: link.id,
          linkName: link.displayName ?? link.id,
          colorMode: 'type',
          cleared,
          previousRule: previous,
          note:
            '已恢复按 IFC 类型着色（清除视图配置里的着色规则；不写 IFC、不调用保存、不产生 undo）。' +
            (cleared ? '' : '此前没有按属性着色规则，当前已经是按类型着色。'),
        })
      },
    }),

    define({
      name: BIM_TOOL_NAMES.measure,
      title: '测量 BIM 距离',
      description:
        '只读测量两个端点之间的最近距离（当前项目坐标系，**米**；BIM/IFC 为 Y-up）。' +
        '端点 a / b 各是一个对象：给 x/y/z 表示点坐标（米）；或给 linkId（可选 elementId=构件 id/GUID）' +
        '表示该构件（省略 elementId 时是整条链接）的轴对齐包围盒（AABB，含链接对齐变换）。' +
        '语义：点视为退化的 AABB，返回两个 AABB 的最近距离 distanceM（重叠为 0）、中心距 centerDistanceM、' +
        'distanceMm 与两端点包围盒（min/max/center）；点与包围盒混用也按最近距离计算。' +
        '只读取当前已加载几何（按楼层惰性加载时隐藏/未加载楼层不参与链接包围盒），不修改模型。' +
        '无项目/无 IFC、未知链接、找不到构件、构件几何未加载、端点参数非法 → 可读失败，不抛异常。',
      parameters: {
        a: {
          type: 'object',
          required: true,
          additionalProperties: false,
          description:
            '端点：给 x/y/z（点，项目坐标/米）或 linkId（+ 可选 elementId，取链接/构件包围盒）；点与包围盒二选一',
          properties: {
            x: { type: 'number', description: '点的 X（项目坐标，米）' },
            y: { type: 'number', description: '点的 Y（项目坐标，米）' },
            z: { type: 'number', description: '点的 Z（项目坐标，米）' },
            linkId: { type: 'string', description: '链接 id（包围盒端点必填）' },
            elementId: {
              type: 'string',
              description: '构件 id 或 GUID（省略 = 整条链接的已加载几何包围盒）',
            },
          },
        },
        b: {
          type: 'object',
          required: true,
          additionalProperties: false,
          description:
            '端点：给 x/y/z（点，项目坐标/米）或 linkId（+ 可选 elementId，取链接/构件包围盒）；点与包围盒二选一',
          properties: {
            x: { type: 'number', description: '点的 X（项目坐标，米）' },
            y: { type: 'number', description: '点的 Y（项目坐标，米）' },
            z: { type: 'number', description: '点的 Z（项目坐标，米）' },
            linkId: { type: 'string', description: '链接 id（包围盒端点必填）' },
            elementId: {
              type: 'string',
              description: '构件 id 或 GUID（省略 = 整条链接的已加载几何包围盒）',
            },
          },
        },
      },
      execute: async (args) => {
        const parsedA = parseMeasureEndpoint(args.a, 'a')
        if (!parsedA.ok) return fail(parsedA.error)
        const parsedB = parseMeasureEndpoint(args.b, 'b')
        if (!parsedB.ok) return fail(parsedB.error)

        const project = requireProjectLinks(store, '测量距离')
        if (!project.ok) return fail(project.error)
        const links = project.links
        const warnings = []

        /** 把一个已解析端点解析成项目坐标 AABB（米）。 */
        const resolveBox = (endpoint, label) => {
          if (endpoint.kind === 'point') {
            const box = pointBox(endpoint.point)
            return {
              ok: true,
              box,
              payload: {
                kind: 'point',
                point: endpoint.point.map((value) => round(value, BIM_MEASURE_M_DIGITS)),
                ...roundedBox(box),
              },
            }
          }
          const link = links.find((item) => item.id === endpoint.linkId) ?? null
          if (link === null) {
            return {
              ok: false,
              error: `${label} 的 linkId「${endpoint.linkId}」不存在；当前项目的链接有 ${describeAvailableLinks(links)}。`,
            }
          }
          if (link.index === null || link.index === undefined) {
            return {
              ok: false,
              error: `${label} 的链接「${link.displayName ?? link.id}」(${link.id}) 模型树尚未加载完成，无法测量。`,
            }
          }
          if (endpoint.elementId !== null) {
            if (typeof store.getElementBounds !== 'function') {
              return {
                ok: false,
                error: `${label} 需要构件包围盒，但当前 project store 不支持（缺少 getElementBounds）。`,
              }
            }
            const result = store.getElementBounds(link.id, endpoint.elementId)
            if (result?.ok !== true) {
              return {
                ok: false,
                error: `${label} 读取构件「${endpoint.elementId}」包围盒失败：${errorMessageOf(
                  result,
                  '未知原因',
                )}`,
              }
            }
            const box = { min: result.min, max: result.max }
            return {
              ok: true,
              box,
              payload: {
                kind: 'element',
                linkId: link.id,
                linkName: link.displayName ?? link.id,
                elementId: result.element?.id ?? endpoint.elementId,
                element: result.element === undefined ? null : elementSummary(result.element),
                chunkCount: result.chunkCount ?? null,
                ...roundedBox(box),
              },
            }
          }
          if (typeof store.getLinkBounds !== 'function') {
            return {
              ok: false,
              error: `${label} 需要链接包围盒，但当前 project store 不支持（缺少 getLinkBounds）。`,
            }
          }
          const result = store.getLinkBounds(link.id)
          if (result?.ok !== true) {
            return {
              ok: false,
              error: `${label} 读取链接「${link.displayName ?? link.id}」包围盒失败：${errorMessageOf(
                result,
                '未知原因',
              )}`,
            }
          }
          const geometry = result.geometry ?? null
          if (
            geometry !== null &&
            (geometry.mode === 'lazy' ||
              geometry.loading === true ||
              geometry.pending === true ||
              (Array.isArray(geometry.evictedStoreys) && geometry.evictedStoreys.length > 0))
          ) {
            warnings.push(
              `${label} 的链接「${link.displayName ?? link.id}」按楼层惰性加载几何：` +
                '包围盒只包含当前已加载的楼层/构件，隐藏或已释放的楼层不参与。',
            )
          }
          const box = { min: result.min, max: result.max }
          return {
            ok: true,
            box,
            payload: {
              kind: 'link',
              linkId: link.id,
              linkName: link.displayName ?? link.id,
              chunkCount: result.chunkCount ?? null,
              ...roundedBox(box),
            },
          }
        }

        const resolvedA = resolveBox(parsedA.endpoint, 'a')
        if (!resolvedA.ok) return fail(resolvedA.error)
        const resolvedB = resolveBox(parsedB.endpoint, 'b')
        if (!resolvedB.ok) return fail(resolvedB.error)

        const minDistance = aabbDistance(resolvedA.box, resolvedB.box)
        const centerDistance = pointDistance(
          centerOf(resolvedA.box),
          centerOf(resolvedB.box),
        )
        return ok({
          method: 'aabb-min-distance',
          distanceM: round(minDistance, BIM_MEASURE_M_DIGITS),
          centerDistanceM: round(centerDistance, BIM_MEASURE_M_DIGITS),
          distanceMm: round(minDistance * 1000, BIM_MEASURE_MM_DIGITS),
          a: resolvedA.payload,
          b: resolvedB.payload,
          units: {
            length: 'm',
            distance: 'm',
            distanceMm: 'mm',
            note: '项目坐标（几何 + 链接对齐变换后的世界坐标），单位米；BIM/IFC 为 Y-up',
          },
          precision: {
            distanceM: BIM_MEASURE_M_DIGITS,
            distanceMm: BIM_MEASURE_MM_DIGITS,
            note: '米保留 6 位小数（微米），毫米保留 3 位小数',
          },
          warnings,
          note:
            '只读测量：距离 = 两个轴对齐包围盒（AABB）的最近距离（点视为退化 AABB；重叠为 0），' +
            '只基于当前已加载几何，不修改模型、不写 IFC。',
        })
      },
    }),
  ]
}
