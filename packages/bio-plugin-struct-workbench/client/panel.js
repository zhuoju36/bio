/**
 * 面板挂载的共用机制。
 *
 * 面板描述符必须实现 `mount(container) => 卸载函数`（`bio-ui/src/types.ts`）。
 * 这里只做三件事：建一个 `bio-panel-pad` 容器、订阅 store、每次通知重新渲染。
 *
 * 渲染函数仍然是纯函数（状态 → vnode）；`panel.js` 是唯一碰真实 DOM 的地方。
 * 这样 Node 测试可以用 DOM 替身覆盖挂载与事件，而不需要浏览器。
 *
 * ## 渲染失败也要显示出来
 *
 * 只读打开坏文档时，面板最不该做的事是静默空屏。渲染抛错时把错误显示在面板里：
 * "哪块界面没画出来"是用户能报告的信息，"空白"不是。
 */

import { renderDom } from './vdom.js'

/**
 * @param {{
 *   id: string,
 *   title: string,
 *   slot: 'main' | 'right',
 *   order: number,
 *   icon: string,
 *   store: ReturnType<typeof import('./store.js').createWorkbenchStore>,
 *   render: (view: object) => object,
 * }} options
 */
export function createPanel(options) {
  const { id, title, slot, order, icon, store, render } = options

  return {
    id,
    title,
    slot,
    order,
    icon,
    mount(container, context) {
      const ownerDocument = container.ownerDocument ?? globalThis.document
      const pad = ownerDocument.createElement('div')
      pad.className = 'bio-panel-pad'
      container.append(pad)

      const viewOf = () => ({
        ...store.state,
        // 特化插件的 resolve() 由宿主桥接；没有时模型树自己按标高回退。
        resolveGroup: store.groupMembersResolver,
        // 选中是界面状态，不进文档；点击构件只通知 store。
        onSelect: (selection) => store.select(selection),
      })

      const paint = () => {
        try {
          pad.replaceChildren(renderDom(render(viewOf()), ownerDocument))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          pad.replaceChildren(ownerDocument.createTextNode(`面板渲染失败：${message}`))
        }
      }

      const unsubscribe = store.subscribe(paint)
      paint()
      // 面板第一次画出来时闪一下标签页：用户在别的面板上也能看到数据到了。
      context?.flash?.()

      return () => {
        unsubscribe()
        pad.remove()
      }
    },
  }
}
