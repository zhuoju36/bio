/**
 * CAD 插件的客户端模块。
 *
 * 提供图纸视口与图层面板。它是**基线 bundle 的一部分**，
 * 因此每个专业 profile 都会加载它（ADR-0012）。
 *
 * ## 工具注册（P1）
 *
 * 15 个客户端工具统一经 `api.tools.register` 声明，`__draftTools` 只是从注册表
 * **派生**的兼容视图（旧 AI 面板 / 脚本仍能读）。注册与视口实例解耦：
 *
 *  - 工具清单在 `apply()` 时就完整（AI 面板不必等图纸装载完才看得见工具）；
 *  - 执行时才解析"当前视口"，换工作区重挂面板后自动指向新 editor——
 *    这正是旧实现用 getter 惰性重建桥的原因，现在把"惰性"收在 api 代理里。
 *
 * 视口不存在时调用工具会得到一条**可操作**的错误（"图纸视口尚未就绪"），
 * 而不是 `Cannot read properties of undefined`。
 */
import { draftLayersPanel } from './layers.js'
import { createToolBridge } from './tool-bridge.js'
import { draftViewportPanel } from './viewport.js'

/** 取当前视口；没有就返回 undefined（工具调用时再报明确错误）。 */
function currentViewport() {
  return window.__draftViewportApi ?? null
}

/**
 * 惰性视口 api：工具执行体只碰 `editor` / `state()` / `refresh()` / `fit()`，
 * 每次通过代理解析到**当前**视口，所以桥只需建一次。
 */
function lazyViewportApi() {
  return new Proxy(
    {},
    {
      get(_target, property) {
        const viewport = currentViewport()
        if (viewport === null) {
          throw new Error('图纸视口尚未就绪：请先打开一张图纸再调用 CAD 工具')
        }
        const value = viewport[property]
        return typeof value === 'function' ? value.bind(viewport) : value
      },
    },
  )
}

export default {
  id: 'bio-plugin-cad',
  apply(api) {
    const disposers = [
      api.registerPanel(draftViewportPanel),
      api.registerPanel(draftLayersPanel),
    ]

    // 工具桥：模型 / 脚本改"用户眼前这张图"的入口（ADR-0016）。
    // 桥内部仍是 `bio-core` 的 `runTool`（参数校验、输出校验、确认闸门），
    // 这里只把它登记进应用级注册表。
    const bridge = createToolBridge(lazyViewportApi())
    const toolDisposers = bridge.list().map((tool) =>
      api.tools.register({
        name: tool.name,
        namespace: 'cad',
        title: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        impact: tool.impact,
        // handler 直接返回 `runTool` 的完整结果：参数问题（issues）、
        // requiresConfirmation 都原样交给 AI 循环，不在注册层重写。
        handler: (args) => bridge.call(tool.name, args),
      }),
    )

    // 兼容层：旧消费者（AI 面板 / 脚本）读 `window.__draftTools`。
    // 内容从注册表派生，不再维护第二份；`call()` 同样走注册表，
    // 因此确认闸门与重名保护对两条入口一致。
    const compat = {
      list: () => api.tools.list().filter((tool) => tool.namespace === 'cad'),
      functions: () =>
        api.tools
          .functions()
          .filter((fn) => fn.name.startsWith('cad.')),
      call: (name, args, options) => api.tools.call(name, args, options),
    }
    Object.defineProperty(window, '__draftTools', {
      configurable: true,
      get: () => compat,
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
      for (const dispose of toolDisposers) dispose()
      bridge.dispose()
      // 兼容层不能留着指向已注销工具的投影
      try {
        delete window.__draftTools
      } catch {
        // 某些环境 delete 失败（不可配置属性）：注册表已空，读取方会看到空表
      }
    }
  },
}
