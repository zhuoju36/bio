/**
 * 设置页里的「AI 项目权限」分区（ADR-0084）。
 *
 * 只显示**当前项目**的 L0 / L1 / L2；夹具与无项目时禁用并说明原因。L3
 * 不进入普通设置页。控件复用宿主注入的 UI 原语（Card / Field / Select /
 * StatusChip），客户端插件不直接 import bio-ui，也不写内联样式。
 */

import { AI_PERMISSION_LEVELS } from '@building-in-one/bio-core'

import { t } from './i18n.js'

export const AI_PERMISSION_SECTION_ID = 'plugin.bio-plugin-ai.permission'

const LEVEL_TONES = { read: 'muted', edit: 'ok', project: 'warn' }

function readWorkspace(getWorkspace) {
  try {
    const workspace = getWorkspace()
    return workspace !== null && typeof workspace === 'object' ? workspace : null
  } catch {
    return null
  }
}

/**
 * @param {object} options
 * @param {ReturnType<import('./permission-client.js').createPermissionManager>} options.permission
 * @param {() => object|null} options.getWorkspace 当前工作区
 */
export function createAiPermissionSection({ permission, getWorkspace }) {
  return {
    id: AI_PERMISSION_SECTION_ID,
    get title() {
      return t('ai.permission.settings.title')
    },
    get description() {
      return t('ai.permission.settings.description')
    },
    order: 21,
    group: 'plugins',
    icon: '🔐',
    render(container, context) {
      const doc = container.ownerDocument ?? globalThis.document
      const { Card, Field, Select, StatusChip } = context.ui
      const root = doc.createElement('div')
      root.dataset['role'] = 'ai-permission-settings'
      container.append(root)

      let handles = []
      const track = (handle) => {
        handles.push(handle)
        return handle
      }
      const clear = () => {
        for (const handle of handles) {
          try {
            handle?.destroy?.()
          } catch {
            // 单个原语销毁失败不阻断整块重建
          }
        }
        handles = []
        root.replaceChildren()
      }

      const scopeText = () =>
        [t('ai.permission.scope-note'), t('ai.permission.l3-note')].join(' ')

      const render = () => {
        clear()
        const state = permission.snapshot()
        const workspace = readWorkspace(getWorkspace)
        const projectName =
          state.projectId !== null &&
          workspace !== null &&
          workspace['id'] === state.projectId &&
          typeof workspace['name'] === 'string' &&
          workspace['name'].trim() !== ''
            ? workspace['name']
            : state.projectId
        const chip = track(
          StatusChip({
            text: t(`ai.permission.level-${state.level}`),
            tone: LEVEL_TONES[state.level] ?? 'muted',
          }),
        )
        chip.element.dataset['role'] = 'ai-permission-status'

        if (!state.loaded) {
          const loading = track(
            Card({
              padding: 'md',
              title: t('ai.permission.loading'),
              ...(state.error === undefined ? {} : { description: state.error }),
            }),
          )
          root.append(loading.element)
          return
        }

        if (state.kind === 'project' && state.projectId !== null) {
          const select = track(
            Select({
              options: AI_PERMISSION_LEVELS.map((level) => ({
                value: level,
                label: t(`ai.permission.level-${level}`),
              })),
              value: state.level,
              disabled: state.saving || !state.canSetLevel,
              ariaLabel: t('ai.permission.level-label'),
              onChange: (value) => {
                if (value === state.level) return
                void permission.setLevel(value).catch(() => {
                  // 失败原因已经写进 manager 的 state.error，订阅回调会重绘。
                })
              },
            }),
          )
          select.element.dataset['role'] = 'ai-permission-level'
          const field = track(
            Field({
              label: t('ai.permission.level-label'),
              labelExtra: chip.element,
              control: select.element,
              hint: state.saving
                ? t('ai.permission.saving')
                : t(`ai.permission.level-${state.level}-hint`),
              ...(state.error === undefined ? {} : { error: state.error }),
            }),
          )
          const card = track(
            Card({
              padding: 'md',
              title: t('ai.permission.project-current', {
                project: projectName ?? state.projectId,
              }),
              description: scopeText(),
            }),
          )
          card.body.append(field.element)
          root.append(card.element)
          return
        }

        const note =
          state.kind === 'fixture'
            ? [state.reason, scopeText()].filter(Boolean).join(' ')
            : [state.error, t('ai.permission.no-project'), scopeText()].filter(Boolean).join(' ')
        const card = track(
          Card({
            padding: 'md',
            title:
              state.kind === 'fixture'
                ? t('ai.permission.fixture')
                : t('ai.permission.no-project'),
            description: note,
            actions: chip.element,
          }),
        )
        root.append(card.element)
      }

      const unsubscribe = permission.subscribe(render)
      render()
      // 打开分区时重新读一次，避免停留在旧的缓存级别。
      void permission.refresh()

      return () => {
        try {
          unsubscribe()
        } catch {
          // 订阅注销失败不影响卸载
        }
        clear()
        root.remove()
      }
    },
  }
}
