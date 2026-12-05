/**
 * 图纸文件的**展示口径**（纯函数；对话框 / 参照管理器 / 状态栏共用）。
 *
 * 为什么单独一层：打开对话框、外部参照管理器、状态栏三处都要回答
 * "这是 DXF 还是 DWG / 多大 / 只读吗 / 截断了吗"。散在三个文件里必然漂移
 * （例如对话框说"只读"、管理器却只显示实体数）。这里只做字符串，不碰 DOM、
 * 不发请求，Node 测试可直接断言。
 */

/** 文件大小上限：与 bio-draft 的 `DRAFT_LARGE_FILE_BYTES` 同口径（100 MiB）。 */
export const DRAFT_LARGE_FILE_BYTES = 100 * 1024 * 1024

/** 从文件名取格式（只看扩展名，大小写不敏感）；不认识返回 `null`。 */
export function draftFileFormat(name) {
  if (typeof name !== 'string') return null
  const match = /\.([a-z0-9]+)$/i.exec(name.trim())
  if (match === null) return null
  const extension = match[1].toLowerCase()
  return extension === 'dxf' || extension === 'dwg' ? extension : null
}

/** 是不是图纸白名单里的文件名（.dxf / .dwg）。 */
export function isDraftFileName(name) {
  return draftFileFormat(name) !== null
}

/** 人类可读的文件大小（1024 进制，保留 0 位小数）。 */
export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/** 千分位（不依赖运行环境的 locale，测试可断言）。 */
export function formatCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '?'
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 文件列表行元信息：`DWG 只读 · 208 MB · 大图纸`。
 *
 * `file` 是 `/api/draft/files` 的条目（`name` / `format` / `bytes` / `readOnly`）。
 */
export function describeDraftFile(file) {
  if (file === null || typeof file !== 'object') return ''
  const format = file.format ?? draftFileFormat(file.name)
  if (format === null) return ''
  const parts = [format === 'dwg' ? 'DWG 只读' : 'DXF']
  const size = formatBytes(file.bytes)
  if (size !== '') parts.push(size)
  if (format === 'dwg' && typeof file.bytes === 'number' && file.bytes > DRAFT_LARGE_FILE_BYTES) {
    parts.push('大图纸')
  }
  return parts.join(' · ')
}

/**
 * 打开对话框里的加载策略提示（按候选文件大小给"会不会截断 / 展开块"）。
 *
 * 没选文件/是 DXF 时返回通用说明；DWG 大文件额外说明 2D-B 的默认策略
 * （只加载顶层 + 块按需加载）以及怎么关闭它。
 */
export function openDialogHint(file) {
  const format = file?.format ?? draftFileFormat(file?.name)
  if (format !== 'dwg') {
    return (
      '支持 DXF 与 DWG。DWG 为只读，默认最多加载 20 万个实体；' +
      'DXF 可编辑并保存回图纸目录。'
    )
  }
  if (typeof file.bytes === 'number' && file.bytes > DRAFT_LARGE_FILE_BYTES) {
    return (
      `该文件 ${formatBytes(file.bytes)}（大图纸）：默认只加载顶层图元与块名清单，` +
      '块内图元不展开（块可在「块管理器 → 未加载的块」按需加载）；' +
      '可在下方「块加载」选「全部块」或传 blocksMode:"all" 整份打开。' +
      '解析仍需约 20 秒（acadrust 先读整份文件），但首屏不再组装 350 万块内图元。'
    )
  }
  const base =
    'DWG 为只读（不写回）。小图纸默认加载全部块定义与块内图元；' +
    '如被截断，可指定图层重开，或在后台补全全量索引。'
  return base
}

/**
 * 解析"只加载这些图层"的输入：逗号 / 中文逗号 / 分号分隔，去空白去重。
 *
 * 图层名允许包含空格（`Part 1`），所以只按显式分隔符切，不按空白切。
 */
export function parseLayerList(text) {
  if (typeof text !== 'string' || text.trim() === '') return []
  const result = []
  for (const part of text.split(/[,，;；]/)) {
    const name = part.trim()
    if (name !== '' && !result.includes(name)) result.push(name)
  }
  return result
}

/** 打开/参照成功后的状态摘要（命令栏、对话框 notify、测试共用）。 */
export function draftLoadNotice(loadState) {
  if (loadState === null || typeof loadState !== 'object') return null
  if (loadState.truncated !== true) return null
  const emitted = formatCount(loadState.emittedEntities)
  const total = formatCount(loadState.totalEntities)
  const limit =
    typeof loadState.maxEntities === 'number'
      ? `，上限 ${formatCount(loadState.maxEntities)}`
      : ''
  return (
    `已截断显示 ${emitted} / ${total} 个实体${limit}。` +
    '可按图层重新打开，或在后台补全全量索引。'
  )
}

/**
 * 外部参照管理器里的一行元信息：`DWG 只读 · 197,212 个图元（共 3,559,845，已截断）`。
 */
export function describeXrefMeta(ref) {
  if (ref === null || typeof ref !== 'object') return ''
  if (ref.missing === true) return '文件缺失'
  const format = (ref.format ?? draftFileFormat(ref.name) ?? 'dxf').toUpperCase()
  const parts = [`${format}${ref.readOnly === true || format === 'DWG' ? ' 只读' : ''}`]
  // 顶层图元 + 块内图元 = 用户实际看到的实体数；只有旧数据没有 emitted 时才退回 entityCount。
  const count = Number.isFinite(ref.emittedEntities) ? ref.emittedEntities : (ref.entityCount ?? 0)
  parts.push(`${formatCount(count)} 个图元`)
  if (ref.truncated === true) {
    parts.push(`共 ${formatCount(ref.totalEntities)}（已截断）`)
  }
  return parts.join(' · ')
}
