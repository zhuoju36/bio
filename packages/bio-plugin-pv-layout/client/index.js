/**
 * 光伏布置插件的客户端入口（ADR-0108 M0）。
 *
 * 贡献：
 * - 「光伏」Ribbon 页签与项目命令（新建 / 打开 / 保存 / 面板）；
 * - 右栏「光伏项目」面板与主视口场景 provider；
 * - `pv.project.v1` 只读服务（方案摘要插件消费）；
 * - `pv.*` 客户端 AI 工具，与面板共用同一个项目会话。
 *
 * 项目文件的保存 / 打开在 M0 走浏览器文件流程（下载 / 选择 JSON）；项目输入
 * 的唯一事实源是会话中最近一次通过 `bio-pv-core` 校验的项目。
 */
import { t } from './i18n.js'
import { createPvLayoutPanel, PV_LAYOUT_PANEL_ID } from './panel.js'
import { createPvProjectSession, projectFileName, PV_PROJECT_SERVICE_ID } from './project-state.js'
import { createPvSceneProvider } from './scene-provider.js'
import { createPvClientTools } from './tools.js'

export const PV_LAYOUT_PLUGIN_ID = 'bio-plugin-pv-layout'
export { PV_LAYOUT_PANEL_ID, PV_PROJECT_SERVICE_ID }

export const PV_TAB = Object.freeze({
  id: 'pv',
  title: () => t('pv.tab.title'),
  order: 96,
  empty: {
    title: () => t('pv.tab.empty-title'),
    hint: () => t('pv.tab.empty-hint'),
  },
})

const PV_PROJECT_GROUP = Object.freeze({
  id: 'pv-project',
  label: () => t('pv.group.project'),
})

function safeNotify(api, message, kind) {
  if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
}

function openPanel(api) {
  if (
    api.shell !== null &&
    typeof api.shell === 'object' &&
    typeof api.shell.openPanel === 'function'
  ) {
    api.shell.openPanel(PV_LAYOUT_PANEL_ID)
  } else {
    safeNotify(api, t('pv.layout.panel-unavailable'), 'warn')
  }
}

function pickTextFile(doc) {
  return new Promise((resolve, reject) => {
    const input = doc.createElement('input')
    input.type = 'file'
    input.accept = '.json,.pv.json,application/json'
    input.hidden = true
    const finish = () => input.remove()
    input.addEventListener(
      'change',
      () => {
        const file = input.files?.[0] ?? null
        if (file === null) {
          finish()
          resolve(null)
          return
        }
        file.text().then(
          (text) => {
            finish()
            resolve(text)
          },
          (error) => {
            finish()
            reject(error)
          },
        )
      },
      { once: true },
    )
    input.addEventListener(
      'cancel',
      () => {
        finish()
        resolve(null)
      },
      { once: true },
    )
    doc.body.append(input)
    input.click()
  })
}

function downloadText(doc, name, text) {
  if (
    typeof Blob !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('当前环境不支持浏览器下载。')
  }
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = doc.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  doc.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function createProjectFileActions(api, session) {
  const doc = globalThis.document ?? null

  const newProject = async () => {
    openPanel(api)
    await session.newProject()
  }

  const saveProject = async () => {
    const text = session.serializeProject()
    if (text === null) {
      safeNotify(api, t('pv.layout.save-empty'), 'warn')
      return
    }
    if (doc === null) {
      safeNotify(api, t('pv.layout.save-failed') + 'document 不可用。', 'error')
      return
    }
    const name = projectFileName(session.getProject())
    try {
      downloadText(doc, name, text)
      safeNotify(api, t('pv.layout.saved', { 0: name }), 'info')
    } catch (error) {
      safeNotify(
        api,
        t('pv.layout.save-failed') + (error instanceof Error ? error.message : String(error)),
        'error',
      )
    }
  }

  const openProject = async () => {
    openPanel(api)
    if (doc === null) {
      safeNotify(api, t('pv.layout.read-failed') + 'document 不可用。', 'error')
      return
    }
    try {
      const text = await pickTextFile(doc)
      if (text === null) return
      await session.openText(text)
    } catch (error) {
      safeNotify(
        api,
        t('pv.layout.read-failed') + (error instanceof Error ? error.message : String(error)),
        'error',
      )
    }
  }

  return { newProject, openProject, saveProject }
}

const plugin = {
  id: PV_LAYOUT_PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.registerPanel !== 'function') {
      throw new Error('bio-plugin-pv-layout: host facade must provide api.registerPanel(panel)')
    }

    const session = createPvProjectSession()
    const disposers = []
    const actions = createProjectFileActions(api, session)

    // 场景 provider：缺视口时面板与项目文件仍可用，明确提示而不是静默失败。
    const viewport =
      api.viewport !== null && typeof api.viewport === 'object' ? api.viewport : null
    if (viewport !== null && typeof viewport.registerSceneProvider === 'function') {
      disposers.push(
        viewport.registerSceneProvider(createPvSceneProvider({ session })),
      )
    } else {
      safeNotify(api, t('pv.layout.viewport-missing'), 'warn')
    }

    // 只读服务：摘要插件通过它消费当前有效项目与派生摘要，不直接 import 本包。
    if (
      api.services !== null &&
      typeof api.services === 'object' &&
      typeof api.services.provide === 'function'
    ) {
      const service = Object.freeze({
        get() {
          const project = session.getProject()
          const derived = session.getDerived()
          return project === null || derived === null ? null : { project, derived }
        },
        subscribe(listener) {
          if (typeof listener !== 'function') {
            throw new TypeError('pv.project.v1 subscribe(listener) 需要函数。')
          }
          const emit = () => {
            const project = session.getProject()
            const derived = session.getDerived()
            listener(project === null || derived === null ? null : { project, derived })
          }
          emit()
          return session.subscribe(emit)
        },
      })
      try {
        disposers.push(api.services.provide(PV_PROJECT_SERVICE_ID, service))
      } catch (error) {
        safeNotify(
          api,
          `${PV_PROJECT_SERVICE_ID} 发布失败：${error instanceof Error ? error.message : String(error)}`,
          'error',
        )
      }
    } else {
      safeNotify(api, t('pv.layout.service-missing'), 'warn')
    }

    // 面板：M0 只编辑第一块平屋面与第一组阵列。
    disposers.push(
      api.registerPanel(
        createPvLayoutPanel({
          session,
          onNew: actions.newProject,
          onOpen: actions.openProject,
          onSave: actions.saveProject,
          ...(typeof api.injectStylesOnce === 'function'
            ? { injectStylesOnce: api.injectStylesOnce }
            : {}),
        }),
      ),
    )

    // Ribbon：一个「光伏」页签；扩展包后续向同一个 tab 追加自己的组。
    if (
      typeof api.registerRibbonTab === 'function' &&
      typeof api.registerRibbonCommand === 'function'
    ) {
      disposers.push(api.registerRibbonTab(PV_TAB))
      const commands = [
        {
          id: 'pv.project.show',
          title: () => t('pv.command.show-panel'),
          tab: PV_TAB.id,
          group: PV_PROJECT_GROUP.id,
          groupLabel: PV_PROJECT_GROUP.label,
          order: 10,
          run: () => openPanel(api),
        },
        {
          id: 'pv.project.new',
          title: () => t('pv.command.new'),
          tab: PV_TAB.id,
          group: PV_PROJECT_GROUP.id,
          groupLabel: PV_PROJECT_GROUP.label,
          order: 20,
          run: () => {
            void actions.newProject()
          },
        },
        {
          id: 'pv.project.open',
          title: () => t('pv.command.open'),
          tab: PV_TAB.id,
          group: PV_PROJECT_GROUP.id,
          groupLabel: PV_PROJECT_GROUP.label,
          order: 30,
          run: () => {
            void actions.openProject()
          },
        },
        {
          id: 'pv.project.save',
          title: () => t('pv.command.save'),
          tab: PV_TAB.id,
          group: PV_PROJECT_GROUP.id,
          groupLabel: PV_PROJECT_GROUP.label,
          order: 40,
          run: () => {
            void actions.saveProject()
          },
        },
      ]
      for (const command of commands) disposers.push(api.registerRibbonCommand(command))
    }

    // AI 工具：注册失败必须在装配期可见（不能留下“能点不能问”的功能）。
    if (api.tools !== null && typeof api.tools === 'object' && typeof api.tools.register === 'function') {
      for (const tool of createPvClientTools({ session })) {
        disposers.push(api.tools.register(tool))
      }
    }

    void session.newProject()

    return () => {
      for (const dispose of [...disposers].reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-pv-layout] 注销贡献失败', error)
        }
      }
    }
  },
}

export default plugin
