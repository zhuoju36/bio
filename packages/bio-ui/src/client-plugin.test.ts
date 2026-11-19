import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadClientPlugins } from './client-plugin.ts'
import type { ClientPluginApi } from './client-plugin.ts'

/** 极简的 api 替身：只记录插件注册了什么。 */
function makeApi() {
  const panels: string[] = []
  const sections: string[] = []
  const workspaces: string[][] = []
  const api = {
    shell: {} as never,
    registerPanel: (panel: { id: string }) => {
      panels.push(panel.id)
      return () => {}
    },
    registerSettingsSection: (section: { id: string }) => {
      sections.push(section.id)
      return () => {}
    },
    setWorkspaces: (list: readonly { id: string }[]) => {
      workspaces.push(list.map((item) => item.id))
    },
    onWorkspaceChange: () => () => {},
    notify: () => {},
    setStatus: () => {},
    params: new URLSearchParams(),
  } as unknown as ClientPluginApi
  return { api, panels, sections, workspaces }
}

/** 用 data: URL 造一个客户端模块（Node 与浏览器都支持）。 */
function moduleUrl(source: string): string {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`
}

test('客户端插件：模块被 import 后调用 apply，注册的东西生效', async () => {
  const { api, panels } = makeApi()
  const url = moduleUrl(`
    export default {
      id: 'p',
      apply(api) {
        api.registerPanel({ id: 'panel-from-plugin' })
      },
    }
  `)

  const result = await loadClientPlugins(api, [{ id: 'p', client: url }])

  assert.deepEqual(result.loaded, ['p'])
  assert.deepEqual(result.failed, [])
  assert.deepEqual(panels, ['panel-from-plugin'])
})

test('客户端插件：没有 client 的插件被跳过，不算失败', async () => {
  const { api } = makeApi()
  const result = await loadClientPlugins(api, [{ id: 'no-ui' }])
  assert.deepEqual(result.loaded, [])
  assert.deepEqual(result.failed, [])
})

test('客户端插件：单个模块失败不影响其余（故障隔离）', async () => {
  const { api, panels } = makeApi()
  const good = moduleUrl(`export default { id: 'good', apply(api) { api.registerPanel({ id: 'ok' }) } }`)

  const result = await loadClientPlugins(api, [
    { id: 'bad', client: 'http://127.0.0.1:1/不存在.js' },
    { id: 'good', client: good },
  ])

  assert.deepEqual(result.loaded, ['good'], '好的插件仍应装载')
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0]!.id, 'bad')
  assert.ok(result.failed[0]!.reason.length > 0, '失败必须带原因')
  assert.deepEqual(panels, ['ok'])
})

test('客户端插件：没有默认导出时报错而不是静默跳过', async () => {
  const { api } = makeApi()
  const url = moduleUrl(`export const nope = 1`)
  const result = await loadClientPlugins(api, [{ id: 'x', client: url }])

  assert.equal(result.loaded.length, 0)
  assert.match(result.failed[0]!.reason, /没有默认导出/)
})

test('客户端插件：apply 抛错被当作失败，不炸整个应用', async () => {
  const { api } = makeApi()
  const url = moduleUrl(`
    export default { id: 'boom', apply() { throw new Error('插件内部错误') } }
  `)
  const result = await loadClientPlugins(api, [{ id: 'boom', client: url }])

  assert.equal(result.loaded.length, 0)
  assert.match(result.failed[0]!.reason, /插件内部错误/)
})
