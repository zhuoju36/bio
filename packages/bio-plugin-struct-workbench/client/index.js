/**
 * 结构工作台的客户端模块。
 *
 * 五个**只读**面板（槽位/分组见 `bio-ui/src/types.ts`）：
 *
 * | 面板 id | 槽位 | 分组 | 内容 |
 * |---|---|---|---|
 * | `struct-workbench.model-tree` | left | — | 结点/构件/板墙/支座/约束/预应力/荷载/施工阶段 |
 * | `struct-workbench.properties` | right | properties | 选中实体的字段（5 高频项 + 更多） |
 * | `struct-workbench.loads` | right | analysis | 样式 → 工况 → 组合，含复用关系 |
 * | `struct-workbench.results` | right | results | 每工况极值 + 验算三态；含两个区域 |
 * | `struct-workbench.tables` | bottom | tables | 构件表/结果表/校验问题/消息 |
 *
 * 按 ADR-0017 §十，编排服务不含 UI；本模块也不含编排——
 * 它只订阅编排发出的两条事件（`struct/document-changed` / `struct/result-changed`），
 * 重新读源并重画。
 *
 * ## 宿主怎么接
 *
 * `apply(api)` 会依次尝试：
 *
 *  1. `api.structWorkbench`（宿主对 ClientPluginApi 的扩展）；
 *  2. `api.structAnalysis`（服务面的只读方法同名，但没有事件订阅）；
 *  3. `globalThis.__BIO_STRUCT_WORKBENCH__`（无法扩展 facade 时的全局桥）。
 *
 * 数据源形状见 `store.js` 文件头。**没有数据源时面板显示等待提示**，
 * 不编造数据、不假装"已加载"。
 *
 * 事件订阅是可选的第二条通道：宿主也可以自己解析 SSE/WebSocket 后调用
 * `store.applyEvent(event, payload)`；两条路径进同一套处理。
 */

import { openGenerateDialog } from './generate-dialog.js'
import { loadsPanel } from './loads.js'
import { modelTreePanel } from './model-tree.js'
import { propertiesPanel } from './properties.js'
import { resultsPanel } from './results.js'
import { store } from './store.js'
import { tablesPanel } from './tables.js'

/** 从宿主 facade / 全局桥里找一个可用的数据源。 */
export function resolveSource(api) {
  const candidates = [
    api?.structWorkbench,
    api?.structAnalysis,
    /** 没有 facade 扩展能力时的兜底；宿主在启动时挂上去。 */
    typeof globalThis === 'object' ? globalThis.__BIO_STRUCT_WORKBENCH__ : undefined,
  ]
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    if (
      (typeof candidate === 'object' || typeof candidate === 'function') &&
      typeof candidate.document === 'function'
    ) {
      return candidate
    }
  }
  return undefined
}

/**
 * 注册「轴网生成」真实命令（与骨架占位同 id：`struct.model.grid`）。
 *
 * ## 为什么用 try/catch
 *
 * `examples/bio-demo-web/public/ribbon-skeleton.js` 里仍有一条同 id 的占位。
 * 功能区对重复 id **直接抛错**（这是占位机制的提醒），而那个文件不归本插件
 * 所有、也不该由插件去改。合并时主分支删掉骨架占位即可；在它删除之前：
 *
 *  - 这里捕获重复 id，**显式提示**而不是静默跳过；
 *  - 插件继续装配（五个面板不能因为一条命令注册失败就整体消失）。
 *
 * 命令注册失败时用户会在通知里看到原因，而不是"按钮点了没反应"。
 */
function registerGenerateCommand(api, source, disposers) {
  const register = api.registerRibbonCommand
  if (typeof register !== 'function') {
    // 功能区是可选平台能力：没有它的宿主（测试替身 / 嵌入式装配）照常跑面板。
    return
  }
  const icon =
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 4h16v16H4zM4 9h16M4 14h16M9 4v16M14 4v16"/></svg>'
  try {
    disposers.push(
      register({
        id: 'struct.model.grid',
        title: '轴网生成',
        tab: 'model',
        group: '生成',
        order: 30,
        size: 'large',
        icon,
        run: () => {
          try {
            openGenerateDialog(api, { source })
          } catch (error) {
            api.notify?.(
              `轴网生成窗口打不开：${error instanceof Error ? error.message : String(error)}`,
              'error',
            )
          }
        },
      }),
    )
  } catch (error) {
    api.notify?.(
      `轴网生成命令注册失败：${error instanceof Error ? error.message : String(error)}。` +
        '骨架占位（ribbon-skeleton.js 的 struct.model.grid）仍在时，合并时删除该占位即可。',
      'error',
    )
  }
}

export const workbenchClient = {
  id: 'bio-plugin-struct-workbench',
  apply(api) {
    const disposers = [
      api.registerPanel(modelTreePanel),
      api.registerPanel(propertiesPanel),
      api.registerPanel(loadsPanel),
      api.registerPanel(resultsPanel),
      api.registerPanel(tablesPanel),
    ]

    const source = resolveSource(api)
    if (source === undefined) {
      // "没连上"必须说出来：空白面板会被误读成"模型里没有东西"。
      api.notify?.(
        '结构工作台：未连接数据源，面板只显示等待提示。请宿主桥接 ctx.structAnalysis 与 struct/* 事件。',
        'info',
      )
      api.setStatus?.('结构工作台：未连接数据源')
      return () => {
        for (const dispose of disposers) dispose()
      }
    }

    try {
      disposers.push(store.connect(source))
    } catch (error) {
      api.notify?.(
        `结构工作台数据源不可用：${error instanceof Error ? error.message : String(error)}`,
        'error',
      )
    }

    registerGenerateCommand(api, source, disposers)
    return () => {
      for (const dispose of disposers) dispose()
    }
  },
}

export default workbenchClient
