/**
 * 面板挂载的共用机制。
 *
 * 面板描述符必须实现 `mount(container, context) => 卸载函数`（`bio-ui/src/types.ts`）。
 * 这里做四件事：建一个挂载容器、订阅 store、每次通知重新渲染、
 * 把面板**声明**的区域容器挂到自己的 DOM 里。
 *
 * 渲染函数仍然是纯函数（状态 → vnode）；`panel.js` 是唯一碰真实 DOM 的地方。
 * 这样 Node 测试可以用 DOM 替身覆盖挂载与事件，而不需要浏览器。
 *
 * ## 槽位与分组
 *
 * 外壳只按 `slot` 放面板、按 `group` 把标签聚簇；面板内部长什么样外壳不管。
 * 本文件把 `slot` / `group` / `order` / `icon` / `regions` 原样带进描述符，
 * 不在面板里另写一份布局约定。
 *
 * ## 区域（组合点）的时序
 *
 * 宿主面板在 `mount` 期间调 `context.region(name)` 拿到容器，把它 append 到
 * 自己的 DOM；外壳负责把已注册的贡献挂进那个容器。**区域容器不参与重绘**：
 * 每次状态变化只替换 `body` 的内容，区域容器留在原位——否则一次重绘就会把
 * 别的插件挂进来的界面删掉。
 *
 * 数据变化时调 `context.setData()`：外壳会**卸载并重挂**该面板所有区域里的
 * 贡献，把新的 `data` 送进 `RegionContribution.render`。因此写贡献的人
 * **不要依赖跨 setData 存在的 DOM 状态**（输入框焦点、展开状态、滚动位置都会丢；
 * 需要保活的状态放到插件自己的 store 里）。这条契约在 `bio-ui/src/types.ts`，
 * 这里重复一遍是因为它最容易在"我加个输入框"时被忘掉。
 *
 * ## 渲染失败也要显示出来
 *
 * 只读打开坏文档时，面板最不该做的事是静默空屏。渲染抛错时把错误显示在面板里：
 * "哪块界面没画出来"是用户能报告的信息，"空白"不是。
 */

import { t } from './i18n.js'
import { renderDom } from './vdom.js'
import { subscribeUnitSystem } from './units.js'

/** 把任意异常折成可显示的一行文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {{
 *   id: string,
 *   title: string | (() => string),
 *   slot: 'left' | 'main' | 'right' | 'bottom' | 'ai',
 *   order?: number,
 *   icon?: string,
 *   group?: string,
 *   regions?: readonly string[],
 *   padClass?: string,
 *   padStyle?: string,
 *   bodyStyle?: string,
 *   store: ReturnType<typeof import('./store.js').createWorkbenchStore>,
 *   render: (view: object) => object,
 *   createUi?: (repaint: () => void) => object,
 *   keepUi?: boolean,
 * }} options
 */
export function createPanel(options) {
  const {
    id,
    title,
    slot,
    group,
    order,
    icon,
    regions,
    padClass,
    padStyle,
    bodyStyle,
    store,
    render,
    createUi,
    keepUi,
  } = options

  if (typeof render !== 'function') {
    throw new Error(t('workbench.auto.7cb7061768', { p0: String(id) }))
  }
  const declaredRegions = Array.isArray(regions) ? [...regions] : undefined

  /**
   * `ui` 是**面板自己的界面状态**（展开/折叠、当前标签页），不是文档数据。
   *
   * 它由 `createUi(repaint)` 建一次，跨重绘保留；面板的渲染函数通过
   * `view.ui` 读它、改它（改完调 `repaint`）。放在这里而不是 store 里，
   * 是因为"用户切到了消息标签"不该让别的面板重画，也不该进任何持久化。
   */
  /**
   * 面板界面状态的**跨挂载**实例（`createUi` 只建一次）。
   *
   * 右栏改成标签页后，切换标签会卸载/重挂面板（生命周期契约不变）；如果
   * `createUi` 每次挂载都重建，属性面板当前标签、模型树展开组/滚动位置、
   * 工况树展开状态、表格当前页都会在切走再切回时丢失。这里保留实例，并把
   * `repaint` 指向**当前这次挂载**的 paint，避免它继续画已移除的旧 DOM。
   *
   * 不在卸载时 `dispose`：卸载只是"标签被切走"，不是面板被注销；重建实例
   * 正是要消灭的状态丢失。面板随应用一起消失，窗口监听由页面卸载回收。
   */
  let panelUi
  let currentPaint = () => {}

  return {
    id,
    // 标题在**渲染时**求值：`title` 允许传函数（插件用 `() => t(key)`），
    // 外壳切语言后重渲染槽位头时会拿到新文案。字符串仍原样返回。
    get title() {
      return typeof title === 'function' ? title() : title
    },
    slot,
    ...(order === undefined ? {} : { order }),
    ...(icon === undefined ? {} : { icon }),
    ...(group === undefined ? {} : { group }),
    ...(declaredRegions === undefined ? {} : { regions: declaredRegions }),
    mount(container, context) {
      const ownerDocument = container.ownerDocument ?? globalThis.document
      const pad = ownerDocument.createElement('div')
      pad.className = padClass ?? 'bio-panel-pad'
      // 需要内部滚动的面板（模型树/表格）要一条确定高度的 flex 链：
      // 外壳的 .bio-slot-body 高度是 flex 定出来的，但 .bio-panel-pad 默认
      // 是内容高度；不改成 100% 的话，面板里的滚动容器没有上界，
      // 虚拟列表的占位高度会把容器撑到 count×rowHeight（虚拟化失效）。
      if (typeof padStyle === 'string') pad.style.cssText = padStyle
      container.append(pad)

      // 重绘只替换 body；区域容器是它的兄弟节点，不参与替换。
      const body = ownerDocument.createElement('div')
      body.className = 'bio-panel-body'
      if (typeof bodyStyle === 'string') body.style.cssText = bodyStyle
      pad.append(body)

      let regionHost = null
      if (declaredRegions !== undefined && declaredRegions.length > 0) {
        regionHost = ownerDocument.createElement('div')
        regionHost.className = 'bio-panel-regions'
        pad.append(regionHost)
        for (const name of declaredRegions) {
          if (typeof context?.region !== 'function') {
            // 旧外壳没有区域能力：显式说明组合点不可用，而不是静默少一块界面。
            const note = ownerDocument.createElement('div')
            note.className = 'bio-panel-region-error'
            note.textContent =
              t('workbench.auto.12370f2198', { p0: name })
            regionHost.append(note)
            console.warn(`[bio-workbench-client] 面板 ${id} 需要 region(${name})，但外壳没有提供`)
            break
          }
          try {
            regionHost.append(context.region(name))
          } catch (error) {
            const note = ownerDocument.createElement('div')
            note.className = 'bio-panel-region-error'
            note.textContent = t('workbench.auto.f3cbd6bc0d', { p0: name, p1: messageOf(error) })
            regionHost.append(note)
            console.error(`[bio-workbench-client] 面板 ${id} 的区域 ${name} 挂载失败`, error)
          }
        }
      }

      const viewOf = () => ({
        ...store.state,
        // 树 / 属性面板里的编辑入口把 store 交给对话框，让对话框订阅锁状态：
        // 锁定后仍可打开查看，但保存类按钮必须随时跟着锁变化禁用 / 恢复。
        store,
        // 编辑类面板（荷载 / 表格）要发 HTTP 并让面板重画：数据源与 facade 由
        // 客户端插件在 `apply(api)` 时注入 store，这里只透传，不另造一份引用。
        source: store.source,
        api: store.api,
        refresh: () => store.refresh(),
        // 特化插件的 resolve() 由宿主桥接；没有时模型树不再依赖分组解析。
        resolveGroup: store.groupMembersResolver,
        // 选中与当前施工阶段是界面状态，不进文档。
        onSelect: (selection, options) => store.select(selection, options),
        // 点截面/材料定义行：选中引用它的构件并让构件表过滤（见 store.selectDefinition）。
        onDefinitionSelect: (selection, options) =>
          store.selectDefinition?.(selection?.kind, selection?.id, options),
        // 底栏「过滤中… 清除」：只撤过滤，不动当前选择（画布仍高亮那 N 根）。
        onClearDefinitionFilter: () => store.clearDefinitionFilter?.(),
        // 点模型树的通用编组行：选中编组 + 选中成员 + 构件表过滤（见 store.selectGroup）。
        onGroupSelect: (id, options) => store.selectGroup?.(id, options),
        onClearGroupFilter: () => store.clearGroupFilter?.(),
        // 工况树选中：功能区「运行选中工况」读同一个 store 字段。
        onSelectCase: (name) => store.selectCase(name),
        // 荷载条目单独记：点荷载行时构件选中保持不变（属性仍显示它作用的构件）。
        onSelectLoad: (selection) => store.selectLoad(selection),
        onStageChange: (stageId) => store.setCurrentStage(stageId),
        ui,
      })

      let painting = false
      let notifying = false

      const paint = () => {
        // 防止 store 订阅者（或区域贡献）在渲染期间再触发一次渲染。
        // 外层这一次会用最新状态重画，内层直接跳过是安全的。
        if (painting) return
        painting = true

        let view
        try {
          view = viewOf()
          body.replaceChildren(renderDom(render(view), ownerDocument))
        } catch (error) {
          const message = messageOf(error)
          body.replaceChildren(ownerDocument.createTextNode(t('workbench.auto.4c524fe511', { p0: message })))
        } finally {
          painting = false
        }

        if (view !== undefined && regionHost !== null && typeof context?.setData === 'function') {
          // 区域贡献只拿到一份快照，没有"更新"回调；重挂是唯一把新数据送进去的方式。
          // 同步重挂期间贡献若改了 store，会再触发一次 paint；这里避免重入。
          if (notifying) return
          notifying = true
          try {
            context.setData(view)
          } catch (error) {
            console.error(`[bio-workbench-client] 面板 ${id} 的区域数据更新失败`, error)
          } finally {
            notifying = false
          }
        }
      }

      // 面板的界面状态可能需要看当前文档（例如模型树的折叠状态要在换工作区时
      // 重置），所以把 store 一起传进去；不传也不会影响其它面板。
      // `keepUi` 的面板跨挂载复用界面状态；其余面板保持"卸载即销毁"的旧契约
      // （底栏表格的待切标签请求依赖每次挂载重新消费，不能跨挂载保留）。
      currentPaint = paint
      let ui
      if (typeof createUi === 'function') {
        if (keepUi === true) {
          if (panelUi === undefined) {
            panelUi = createUi(() => currentPaint(), store)
          } else {
            // 切标签后重新挂回：界面状态是同一个实例，通知它重新接上外部监听。
            panelUi.attach?.()
          }
          ui = panelUi
        } else {
          ui = createUi(paint, store)
        }
      }
      const unsubscribe = store.subscribe(paint)
      // 单位系统是**显示层**状态（存 localStorage，不是文档/结果）：切换后按
      // 新单位重绘表格与数值，不重新求解、不重新拉 state。
      const unsubscribeUnits = subscribeUnitSystem(() => currentPaint())
      paint()
      // 面板第一次画出来时闪一下标签页：用户在别的面板上也能看到数据到了。
      context?.flash?.()

      return () => {
        unsubscribe()
        unsubscribeUnits()
        if (keepUi === true) {
          // 只切走后重挂，不销毁：重建界面状态等于把用户的滚动/展开/当前页
          // 全部丢掉。`detach` 只解外部监听（下次挂载 `attach` 接回），
          // 不重置展开集合/当前标签。虚拟列表下次 mount 时自会 destroy 旧实例。
          panelUi?.detach?.()
          currentPaint = () => {}
        } else if (ui !== undefined && typeof ui.dispose === 'function') {
          try {
            ui.dispose()
          } catch (error) {
            console.error(`[bio-workbench-client] 面板 ${id} 卸载界面状态失败`, error)
          }
        }
        pad.remove()
      }
    },
  }
}
