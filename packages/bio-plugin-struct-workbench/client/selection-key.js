/**
 * 选择集合 id 列表的签名键（`a.join(',')`）。
 *
 * 功能区订阅者（指定 / 变换 / 编组 / 施加荷载命令）在每次 store emit 时
 * 比较选择签名，决定是否 `ribbon.refresh()`；全选时两份 id 列表各 7~8 万个
 * 数字，每次都重新 `join` 会白做一遍大字符串。这里按**数组对象身份**缓存：
 * 真实 store 每次选择 / 裁剪都换掉数组对象（`setViewportSelection`、
 * `applyViewportVisibility`、`select` 都是整数组替换），同一份数组只需 join
 * 一次。长度也参与核对（同对象变了长度会重算），调用方仍应把数组当只读快照。
 *
 * 语义与 `Array.isArray(value) ? value.join(',') : ''` 一致；非数组返回空串。
 * 用 WeakMap，旧的选择数组不再被引用时可被回收。
 *
 * @param {unknown} value
 * @returns {string}
 */
const idListKeyCache = new WeakMap()

export function idListKey(value) {
  if (!Array.isArray(value)) return ''
  const cached = idListKeyCache.get(value)
  if (cached !== undefined && cached.length === value.length) return cached.key
  const key = value.join(',')
  idListKeyCache.set(value, { length: value.length, key })
  return key
}
