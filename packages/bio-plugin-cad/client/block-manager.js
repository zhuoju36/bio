/**
 * 块管理器的纯逻辑（列表 / 统计 / 过滤 / 排序）。
 *
 * 与 `blocks.js` 的分工：那边回答"一个 INSERT 的显示几何长什么样"，
 * 这里回答"这张图里有哪些块、各自被引用了多少次"。两者都是纯函数，
 * 因此管理器对话框、视口 API 与单元测试共用同一份口径，不各算一套。
 *
 * ## 引用的两种来源
 *
 *  - **顶层插入**：`editor.entities` 里的 INSERT（图纸上能直接看到的实例）；
 *  - **嵌套插入**：其它块定义里的 INSERT（例如 `BEAM` 定义里插了一个 `COLUMN`）。
 *
 * 删除块时两种引用都必须为零：只数顶层会让"删掉 BEAM 里引用的 COLUMN"
 * 留下悬空引用，打开时那一段几何直接消失。管理器分别显示 `insertCount`
 * 与 `nestedCount`，拒绝删除时也能说清是哪一种。
 */

/** 匿名块：DXF 里以 `*` 开头（标注箭头/填充边界等）或后端标了 anonymous。 */
export function isAnonymousBlock(block) {
  if (block === null || typeof block !== 'object') return false
  if (block.anonymous === true) return true
  return typeof block.name === 'string' && block.name.startsWith('*')
}

/** 一条 INSERT 引用的块名（畸形数据返回 null）。 */
function referencedName(entity) {
  if (entity === null || typeof entity !== 'object') return null
  if (entity.kind !== 'insert') return null
  return typeof entity.blockName === 'string' && entity.blockName !== ''
    ? entity.blockName
    : null
}

/** 统计名字出现次数（顶层与嵌套共用）。 */
function countNames(entities) {
  const counts = new Map()
  for (const entity of Array.isArray(entities) ? entities : []) {
    const name = referencedName(entity)
    if (name === null) continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}

/**
 * 块清单（**含匿名块**；是否显示由调用方过滤）。
 *
 * @param {object[]} blocks 块定义表
 * @param {object[]} entities 顶层图元（模型空间）
 * @returns {{name:string, description:string, entityCount:number, insertCount:number,
 *   nestedCount:number, referenced:boolean, anonymous:boolean}[]}
 */
export function blockRows(blocks, entities) {
  const list = Array.isArray(blocks) ? blocks : []
  const topCounts = countNames(entities)
  const nestedCounts = new Map()
  for (const block of list) {
    for (const [name, count] of countNames(block?.entities)) {
      nestedCounts.set(name, (nestedCounts.get(name) ?? 0) + count)
    }
  }
  return list.map((block) => {
    const name = typeof block?.name === 'string' ? block.name : ''
    const insertCount = topCounts.get(name) ?? 0
    // 自引用（块定义里插自己）也算嵌套引用，但不影响"能不能删"之外的显示。
    const nestedCount = nestedCounts.get(name) ?? 0
    return {
      name,
      description: typeof block?.description === 'string' ? block.description : '',
      entityCount: Array.isArray(block?.entities) ? block.entities.length : 0,
      insertCount,
      nestedCount,
      referenced: insertCount + nestedCount > 0,
      anonymous: isAnonymousBlock(block),
    }
  })
}

/** 排序字段白名单（未知字段回退 name，避免老 UI 传入导致空列表）。 */
const SORT_KEYS = new Set(['name', 'entityCount', 'insertCount', 'referenced'])

/** 名字比较：ASCII 不区分大小写，其它按本地排序；相等时再比原名保证稳定。 */
function compareName(left, right) {
  const a = String(left).toLowerCase()
  const b = String(right).toLowerCase()
  const ordered = a.localeCompare(b, 'zh-Hans-CN')
  return ordered !== 0 ? ordered : String(left).localeCompare(String(right))
}

/**
 * 管理器列表过滤 + 排序。
 *
 * @param {object[]} rows `blockRows` 的产物
 * @param {object} [options]
 * @param {string} [options.query] 名称/说明子串（不区分大小写）
 * @param {boolean} [options.includeAnonymous=false] 是否显示匿名块（默认隐藏）
 * @param {'name'|'entityCount'|'insertCount'|'referenced'} [options.sortKey='name']
 * @param {'asc'|'desc'} [options.sortDir='asc']
 */
export function filterBlockRows(rows, options = {}) {
  const includeAnonymous = options.includeAnonymous === true
  const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''
  const sortKey = SORT_KEYS.has(options.sortKey) ? options.sortKey : 'name'
  const direction = options.sortDir === 'desc' ? -1 : 1

  const filtered = (Array.isArray(rows) ? rows : []).filter((row) => {
    if (row === null || typeof row !== 'object') return false
    if (!includeAnonymous && row.anonymous === true) return false
    if (query === '') return true
    const haystack = `${row.name ?? ''}\n${row.description ?? ''}`.toLowerCase()
    return haystack.includes(query)
  })

  filtered.sort((left, right) => {
    let ordered = 0
    if (sortKey === 'name') ordered = compareName(left.name, right.name)
    else if (sortKey === 'referenced') ordered = Number(left.referenced) - Number(right.referenced)
    else ordered = (left[sortKey] ?? 0) - (right[sortKey] ?? 0)
    if (ordered === 0) ordered = compareName(left.name, right.name)
    return ordered * direction
  })
  return filtered
}
