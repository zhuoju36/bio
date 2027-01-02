/**
 * 拖放打开（M3）的纯逻辑：把 DataTransfer 里的 File 变成统一 `FileSource`。
 *
 * 两条来源：
 *
 * 1. **路径**：只有 `localFiles === true` 且桌面壳提供
 *    `window.__BIO_HOST__.fileDialog.pathForFile` 时才接受。Electron 32+ 的
 *    `File` 不再带 `.path`，必须经预加载的 `webUtils.getPathForFile` 取回；
 * 2. **上传**：浏览器 / 没有本机能力 / 取不到路径时，读 `arrayBuffer()` 得到
 *    字节，交给与 `<input type=file>` 完全相同的上传来源。
 *
 * 路径来源仍由服务端 `readFileSource` 做 `..` / realpath / roots 校验——
 * 客户端这里只决定“用哪种来源”，不做任何放行决定。
 */

import { registerCatalog, t } from '@building-in-one/bio-i18n'

/** 拖放来源的错误文案（纯逻辑层也必须能按当前 locale 渲染）。 */
export const FILE_DROP_MESSAGES = {
  'zh-CN': {
    'drop.invalid-file': '拖放的不是文件。',
    'drop.unreadable': '当前环境无法读取拖放文件的内容。',
  },
  'en-US': {
    'drop.invalid-file': 'The dropped item is not a file.',
    'drop.unreadable': 'This environment cannot read the contents of the dropped file.',
  },
}

registerCatalog('demo-file-drop', FILE_DROP_MESSAGES)

/** 宿主与插件之间的窗口事件名。 */
export const FILE_DROPPED_EVENT = 'bio:file-dropped'

/** DataTransfer / DragEvent 是否携带文件。 */
export function hasFileDrag(event) {
  const types = event?.dataTransfer?.types
  if (types === undefined || types === null) return false
  if (typeof types.includes === 'function') return types.includes('Files')
  return false
}

/**
 * 从拖放事件里取第一个文件；没有文件 / 空对象返回 `null`。
 */
export function firstDroppedFile(event) {
  const files = event?.dataTransfer?.files
  if (files === undefined || files === null) return null
  let length = 0
  try {
    length = Number(files.length) || 0
  } catch {
    return null
  }
  if (length <= 0) return null
  const file = files[0]
  return file !== null && typeof file === 'object' ? file : null
}

/**
 * 拖放文件 → `FileSource`。
 *
 * @param {any} file 拖放的 File
 * @param {{ localFiles?: boolean, pathForFile?: (file:any) => string }} [options]
 * @returns {Promise<{kind:'path',path:string,name:string} | {kind:'upload',name:string,bytes:Uint8Array}>}
 */
export async function dropSourceForFile(file, options = {}) {
  if (file === null || typeof file !== 'object') {
    throw new Error(t('drop.invalid-file'))
  }
  const name =
    typeof file.name === 'string' && file.name.trim() !== '' ? file.name.trim() : 'drop.bin'
  if (options.localFiles === true && typeof options.pathForFile === 'function') {
    try {
      const path = options.pathForFile(file)
      if (typeof path === 'string' && path.trim() !== '') {
        return { kind: 'path', name, path: path.trim() }
      }
    } catch {
      // 取不到路径（浏览器 / 旧版壳 / 非本机文件）→ 退回上传。
    }
  }
  if (typeof file.arrayBuffer !== 'function') {
    throw new Error(t('drop.unreadable'))
  }
  const buffer = await file.arrayBuffer()
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  return { kind: 'upload', name, bytes }
}

/**
 * 拖放来源转成文件命令使用的“已选来源”。
 *
 * - 路径 → `{kind:'path', path, name}`；
 * - 上传字节 → 文本（项目 JSON 打开端点接受 `{document}` 旧形态；新上传
 *   来源也只需 UTF-8 文本，不在这里做 JSON 解析）。
 */
export function droppedSourceForOpen(source) {
  if (source === null || typeof source !== 'object') return null
  if (source.kind === 'path' && typeof source.path === 'string' && source.path.trim() !== '') {
    const name = typeof source.name === 'string' ? source.name : ''
    return { kind: 'path', path: source.path.trim(), name }
  }
  if (source.kind === 'upload' && source.bytes instanceof Uint8Array) {
    return {
      kind: 'upload',
      name: typeof source.name === 'string' ? source.name : 'drop.bin',
      text: new TextDecoder('utf-8').decode(source.bytes),
    }
  }
  return null
}
