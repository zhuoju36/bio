/**
 * 浏览器侧的**截面形状公式注册表**（v8 截面 parts 的几何来源）。
 *
 * v8 删掉了 v7 的 `SectionDef.shape + params`，界面要显示 / 预览一个 part 的
 * A / Iu / Iv / J，只能把 part 的固定字段映射回形状公式。公式的**唯一实现**
 * 在 `@building-in-one/bio-struct-analysis` 的 `section-shapes.ts`；浏览器不能
 * 直接 import 服务端 TS 包，所以由宿主把该包 dist 里的注册表注入这里
 * （演示页从 `/vendor/bio-struct-analysis/` 动态 import）。
 *
 * ## 为什么单独一个模块
 *
 * 定义对话框（异步加载）与属性面板 / 模型树（同步渲染）都要用同一份注册表。
 * 各自建一个 promise 会加载两遍、失败两次；放在这里只有一份缓存 + 失败重试。
 *
 * ## 读不到时的行为
 *
 * `specs === null` 表示"还没加载 / 加载失败"：调用方**省略派生量**、显示 `—`，
 * 不按矩形等效或手写公式猜一个数。属性面板会在注册表就绪后重画（订阅
 * {@link onSectionShapeRegistry}）。
 */

/** @type {readonly object[] | null} */
let specs = null
/** @type {Promise<readonly object[]> | null} */
let pending = null
/** @type {Set<() => void>} */
const listeners = new Set()

/** 当前注册表；`null` = 尚未就绪（不要在这里抛错）。 */
export function sectionShapeSpecs() {
  return specs
}

/**
 * 注入形状清单（测试 / 宿主直接给数组）。返回是否接受。
 *
 * 只接受数组：注册表对象（有 `list()`）由 {@link ensureSectionShapeRegistry}
 * 负责摊平，避免调用方各自判断两种形状。
 */
export function setSectionShapeSpecs(value) {
  if (!Array.isArray(value)) return false
  specs = value
  pending = null
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.warn('[bio-workbench-client] 截面形状注册表订阅者执行失败', error)
    }
  }
  return true
}

/** 订阅"注册表就绪"（属性面板 / 树在首次渲染时可能还没加载）。 */
export function onSectionShapeRegistry(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 按 kind 取一条形状 spec；未就绪 / 未知 kind 返回 `undefined`。 */
export function findSectionShapeSpec(kind) {
  if (specs === null || typeof kind !== 'string') return undefined
  return specs.find((spec) => spec !== null && typeof spec === 'object' && spec.kind === kind)
}

/**
 * 确保注册表已加载。
 *
 * `loader` 返回形状数组或注册表对象（有 `list()`），可以是同步或异步。
 * 成功返回 specs；失败返回 `null` 并**不缓存失败**——下次调用重试。
 */
export function ensureSectionShapeRegistry(loader) {
  if (specs !== null) return Promise.resolve(specs)
  if (pending !== null) return pending
  if (typeof loader !== 'function') return Promise.resolve(null)
  pending = Promise.resolve()
    .then(() => loader())
    .then((value) => {
      let list = value
      if (list !== null && typeof list === 'object' && typeof list.list === 'function') {
        list = list.list()
      }
      if (!Array.isArray(list)) throw new Error('截面形状注册表不是数组（loader 应返回 list() 的结果）')
      setSectionShapeSpecs(list)
      return specs
    })
    .catch((error) => {
      pending = null
      console.warn('[bio-workbench-client] 截面形状注册表加载失败', error)
      return null
    })
  return pending
}

/** 测试 / 宿主重置（不通知订阅者：下一次渲染自然重建）。 */
export function resetSectionShapeRegistry() {
  specs = null
  pending = null
}
