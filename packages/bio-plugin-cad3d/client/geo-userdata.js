/**
 * 用户数据（R5 `userStrings` / `userData`）的**只读展示模型**（R6）。
 *
 * 为什么单独一层：属性面板（对象）、左栏图层页签（图层/文档）都要把同一份
 * 加法字段排成行；Node 单测直接断言“键值对/字节大小/类信息/坏输入不抛异常”，
 * 不需要 DOM。
 *
 * 只读是**数据能力边界**，不是 UI 偷懒：
 *  - `userStrings` 是 3dm `ON_UserStringList` 的扁平字符串表，R5 只保证
 *    “导入能读、写出按原样”；BiO 文档 API 还没有通用的用户字符串写入口，
 *    这里伪造可编辑会让用户以为改动会保存；
 *  - `userData` 是插件私有二进制，只有未知类能带可往返的 `dataBase64`；已知类
 *    缺字节的条目只能展示“类信息，无字节”，不能补假内容。
 */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 用户字符串 → 稳定行（保持对象键插入顺序；非字符串值跳过）。 */
export function userStringRows(source) {
  if (!isRecord(source) || !isRecord(source.userStrings)) return []
  const rows = []
  for (const [key, value] of Object.entries(source.userStrings)) {
    if (typeof value !== 'string') continue
    rows.push({ key, value })
  }
  return rows
}

/**
 * base64（可带 padding）→ 原始字节数。
 *
 * 只用于“用户数据大小”展示，不做解码；非法 base64 返回 null（不假装 0 字节）。
 */
export function base64ByteLength(dataBase64) {
  if (typeof dataBase64 !== 'string' || dataBase64 === '') return null
  const compact = dataBase64.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) return null
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0
  return (compact.length / 4) * 3 - padding
}

/** 字节数 → 可读大小（B / KiB / MiB）。 */
export function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

/**
 * 不透明用户数据 → 只读行。
 *
 * 字段口径与 R5 `GeoUserDataEntry` 一致：`pluginId` 必有；`classId`/`className`
 * 可能缺；`dataBase64` 缺 = “只有类信息、没有可安全保留的字节”，展示时明确
 * 写出来，而不是显示 0 B。
 */
export function userDataRows(entries) {
  if (!Array.isArray(entries)) return []
  const rows = []
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.pluginId !== 'string' || entry.pluginId === '') continue
    const bytes = base64ByteLength(entry.dataBase64)
    const row = {
      pluginId: entry.pluginId,
      classId: typeof entry.classId === 'string' ? entry.classId : '',
      className: typeof entry.className === 'string' ? entry.className : '',
      archiveVersion: Number.isInteger(entry.archiveVersion) ? entry.archiveVersion : null,
      byteLength: bytes,
      hasData: bytes !== null,
    }
    rows.push(row)
  }
  return rows
}

/** 一行用户数据的“大小”文案；无字节时明确说明原因，不伪造。 */
export function userDataSizeText(row) {
  if (row === null || typeof row !== 'object') return '—'
  if (row.hasData !== true) return '仅类信息（无安全保留字节）'
  return formatByteSize(row.byteLength)
}

/**
 * 文档级用户数据模型：`userStrings` 行 + `userData` 行 + 计数。
 *
 * 图层页签用它渲染“文档属性”；没有键时返回空数组，调用方据此隐藏小节。
 */
export function documentUserDataModel(document) {
  return {
    userStrings: userStringRows(document),
    userData: userDataRows(document?.userData),
  }
}

/** 图层级用户数据模型（R5 `LayerDef.userStrings`）。 */
export function layerUserDataModel(layer) {
  return {
    userStrings: userStringRows(layer),
    userData: userDataRows(layer?.userData),
  }
}

/**
 * 对象级用户数据模型（属性面板）。
 *
 * 空表返回空数组而不是 `undefined`：面板只判断长度即可。
 */
export function objectUserDataModel(object) {
  return {
    userStrings: userStringRows(object),
    userData: userDataRows(object?.userData),
  }
}
