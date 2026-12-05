/**
 * `/api/draft/blocks` 的请求解析与块筛选（纯函数，可单测）。
 *
 * 2D-B 的按需加载：首屏用 `blocksMode: 'top-level'` 只拿顶层图元与块名清单，
 * 用户点「加载」时再按名字拉块定义。这里只做**请求形状**与**按名筛选**，
 * 真正的读取由服务端路由选择 wasm（DXF）或 sidecar（DWG）。
 *
 * 为什么单独一层：服务端路由只该做"取哪个文件、走哪条通道"，请求校验与
 * 名字匹配（DXF 块名不区分大小写）必须有唯一实现，否则三条入口（打开 /
 * 外部参照 / 按需加载）会各自漂移。
 */

import type { DraftBlock, DraftEntity } from '@building-in-one/bio-draft'

/** 一次按需加载最多接受的块名数（防止误把整张图的块名一次性拉爆）。 */
export const DRAFT_BLOCKS_MAX_NAMES = 64

/** 解析结果：成功时是去重后的原始写法（顺序保留）。 */
export type DraftBlocksRequestResult =
  | { readonly ok: true; readonly names: readonly string[] }
  | { readonly ok: false; readonly message: string }

/**
 * 解析 `{"blocks":["B1","B2"]}`（也接受 `names` 别名）。
 *
 * 规则：
 *  - 必须是字符串数组，至少一个非空名字；
 *  - 去空白、去重（大小写不敏感，保留第一次出现的写法）；
 *  - 最多 {@link DRAFT_BLOCKS_MAX_NAMES} 个，超出给可读原因。
 */
export function draftBlocksRequest(payload: unknown): DraftBlocksRequestResult {
  if (payload === null || typeof payload !== 'object') {
    return { ok: false, message: '请求体应是对象：{"name":"图纸文件名","blocks":["块名"]}' }
  }
  const record = payload as { blocks?: unknown; names?: unknown }
  const raw = record.blocks ?? record.names
  if (raw === undefined || raw === null) {
    return { ok: false, message: '缺少 blocks（要加载的块名数组）' }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, message: 'blocks 需要字符串数组（块名列表）' }
  }
  const names: string[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      return { ok: false, message: 'blocks 里每一项都应是块名字符串' }
    }
    const name = entry.trim()
    if (name === '') continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  if (names.length === 0) {
    return { ok: false, message: 'blocks 需要至少一个非空块名' }
  }
  if (names.length > DRAFT_BLOCKS_MAX_NAMES) {
    return {
      ok: false,
      message:
        `一次最多加载 ${DRAFT_BLOCKS_MAX_NAMES} 个块定义（收到 ${names.length} 个）；` +
        '请分批加载或改用 blocksMode:"all" 整份打开。',
    }
  }
  return { ok: true, names }
}

/** 块名清单的一条（与 sidecar `done.blockNames` 同形）。 */
export interface DraftBlockCatalogEntry {
  readonly name: string
  readonly entityCount: number
  readonly referenced: boolean
  readonly emitted: boolean
}

/**
 * DXF（wasm）路径的块名清单：从完整文档现算"是否被引用"。
 *
 * `referenced` 同时扫描顶层图元与其它块定义里的嵌套 INSERT——与客户端
 * `blockRows` 的口径一致，不能因为没引用就报 `true`（那会让"删除块"的
 * 判断两边不一致）。
 */
export function draftBlockCatalog(
  blocks: readonly DraftBlock[],
  entities: readonly DraftEntity[],
): readonly DraftBlockCatalogEntry[] {
  const used = new Set<string>()
  const note = (entity: DraftEntity): void => {
    if (entity.kind !== 'insert') return
    const name = typeof entity.blockName === 'string' ? entity.blockName.trim() : ''
    if (name !== '') used.add(name.toLowerCase())
  }
  for (const entity of entities) note(entity)
  for (const block of blocks) for (const entity of block.entities) note(entity)
  return blocks.map((block) => ({
    name: block.name,
    entityCount: block.entities.length,
    referenced: used.has(block.name.toLowerCase()),
    emitted: true,
  }))
}

/** 按名筛选块定义；`missing` 保留用户写法的请求名。 */
export function selectDraftBlocks(
  blocks: readonly DraftBlock[],
  names: readonly string[],
): { readonly blocks: readonly DraftBlock[]; readonly missing: readonly string[] } {
  const byName = new Map<string, DraftBlock>()
  for (const block of blocks) byName.set(block.name.toLowerCase(), block)
  const selected: DraftBlock[] = []
  const picked = new Set<string>()
  const missing: string[] = []
  for (const name of names) {
    const key = name.toLowerCase()
    const block = byName.get(key)
    if (block === undefined) {
      missing.push(name)
      continue
    }
    if (picked.has(key)) continue
    picked.add(key)
    selected.push(block)
  }
  return { blocks: selected, missing }
}

/**
 * 一个块都没找到时的可读错误（列出请求名 + 清单里的候选）。
 *
 * 部分找到时**不**用这段：那种情况返回 200 + `missing`，让用户看到
 * "加载了 2 个、1 个没找到"，而不是整次失败。
 */
export function draftBlocksNotFoundMessage(
  name: string,
  missing: readonly string[],
  catalog: readonly { readonly name: string }[],
): string {
  const available = catalog
    .slice(0, 10)
    .map((entry) => entry.name)
    .join('、')
  return (
    `图纸「${name}」里没有这些块定义：${missing.join('、')}。` +
    (available === ''
      ? '该文件没有块定义（也可能是 blocksMode:"none" 打开后的按需加载请求）。'
      : `清单里的前 10 个块：${available}${catalog.length > 10 ? '…' : ''}。`)
  )
}
