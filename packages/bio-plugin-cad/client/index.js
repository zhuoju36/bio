/**
 * CAD 基础插件的客户端模块。
 *
 * 提供图纸视口与图层面板。它是**基线 bundle 的一部分**，
 * 因此每个专业 profile 都会加载它（ADR-0012）。
 *
 * 这个模块由应用动态 import 后调用 `apply(api)`——插件自己决定挂什么面板，
 * 应用不需要知道"图纸视口"这个名字。
 */
import { draftLayersPanel } from './layers.js'
import { createToolBridge } from './tool-bridge.js'
import { draftViewportPanel } from './viewport.js'

export default {
  id: 'bio-plugin-cad',
  apply(api) {
    const disposers = [
      api.registerPanel(draftViewportPanel),
      api.registerPanel(draftLayersPanel),
    ]

    // 工具桥：模型 / 脚本改"用户眼前这张图"的入口（ADR-0016）。
    //
    // 按**当前视口实例**惰性重建，而不是在 apply 时固定一个：
    // 换工作区会重挂面板、换掉 editor，固定住的那个会指向已丢弃的实例
    // （与下面 demo 逻辑里"不能只做一次"是同一个坑）。
    let bridge = null
    let bridgeFor = null
    Object.defineProperty(window, '__draftTools', {
      configurable: true,
      get() {
        const viewport = window.__draftViewportApi
        if (!viewport) return null
        if (bridgeFor !== viewport) {
          bridge?.dispose()
          bridge = createToolBridge(viewport)
          bridgeFor = viewport
        }
        return bridge
      },
    })

    // 演示：?demo=draw 依次用每种工具画一个图形（截图与回归用）
    //
    // 注意不能用 `{ once: true }`：**换工作区会重挂面板**，
    // 第一次的监听器会在已被丢弃的实例上触发（画到报废的 editor 里）。
    // 这里按「当前 api 实例」去重，并等图纸真正装载后再画。
    // ?demo=window / ?demo=crossing：演示 AutoCAD 两种框选语义
    const boxDemo = api.params.get('demo')
    if (boxDemo === 'window' || boxDemo === 'crossing') {
      let doneFor = null
      window.addEventListener('bio:draft-loaded', () => {
        const viewport = window.__draftViewportApi
        if (!viewport || viewport === doneFor) return
        if (viewport.editor.entities.length === 0) return
        doneFor = viewport

        // 同一块区域：
        //  - 窗口（左→右）只选完全落在框内的
        //  - 交叉（右→左）还会选到穿过的
        // 框住的区域横跨 B 轴与 C 轴之间的梁与柱
        const left = 1000
        const right = 5200
        const bottom = 3000
        const top = 6200
        const result =
          boxDemo === 'window'
            ? viewport.selectByWorldRect(left, bottom, right, top)
            : viewport.selectByWorldRect(right, bottom, left, top)
        viewport.setStatus?.(
          `${result.mode === 'window' ? '窗口选择' : '交叉选择'} · 选中 ${result.count} 个图元`,
        )
      })
    }

    if (api.params.get('demo') === 'explode') {
      // 按「当前 api 实例」去重，而不是布尔标志：
      // 换工作区会重挂面板，布尔标志会被已丢弃的实例消费掉。
      let doneFor = null
      window.addEventListener('bio:draft-loaded', () => {
        const viewport = window.__draftViewportApi
        if (!viewport || viewport === doneFor) return
        if (viewport.editor.entities.length === 0) return
        doneFor = viewport
        // 画一条 4 点多段线，选中并炸开
        viewport.setTool('polyline')
        viewport.clickWorld([
          [1500, 1500],
          [4000, 2200],
          [6500, 1500],
          [9000, 2600],
        ])
        viewport.finishDrawing()
        const polyline = viewport.editor.entities.findLast(
          (entity) => entity.kind === 'polyline',
        )
        viewport.editor.select(polyline.id)
        const segments = viewport.explodeSelected()
        window.__explodeCount = segments
        viewport.setTool('select')
      })
    }

    if (api.params.get('demo') === 'draw') {
      let doneFor = null
      window.addEventListener('bio:draft-loaded', () => {
        const viewport = window.__draftViewportApi
        if (!viewport || viewport === doneFor) return
        if (viewport.editor.entities.length === 0) return
        doneFor = viewport

        const draw = (tool, points) => {
          viewport.setTool(tool)
          viewport.clickWorld(points)
          if (tool === 'polyline') viewport.finishDrawing()
        }
        draw('point', [[-800, 9600]])
        draw('line', [[-1200, 9000], [4000, 9000]])
        draw('circle', [[11000, 9200], [11000, 9800]])
        draw('arc', [[6000, 8600], [7500, 9400], [9000, 8600]])
        draw('rectangle', [[-1200, 5000], [3000, 7000]])
        draw('polyline', [[6000, 5000], [7500, 6000], [9000, 5000], [10500, 6000]])
        viewport.setTool('select')
      })
    }
    return () => {
      for (const dispose of disposers) dispose()
      bridge?.dispose()
      bridge = null
      bridgeFor = null
    }
  },
}
