/**
 * 状态栏「模型单位」项（P161）的契约。
 *
 * 两个决策点：
 *  - 文案/标题必须是**函数**，切语言后由外壳重新求值（不能注册时冻结中文）；
 *  - 装配层用稳定 id 注册恰好一条，并在卸载时 dispose；宿主没有
 *    `registerStatusItem` 时不能因为这条可选能力把整个工作台装崩。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale, translate } from '../i18n.js'
import { workbenchClient } from '../index.js'
import { UNITS_STATUS_ITEM_ID, createUnitsStatusItem } from '../units-status.js'
import { sampleDocument } from './fixtures.js'

test('单位状态项：id 稳定、中英文案是函数（切语言即变）、tooltip 说明 SI 口径', () => {
  const item = createUnitsStatusItem()
  assert.equal(item.id, UNITS_STATUS_ITEM_ID)
  assert.equal(item.id, 'struct-workbench.units')
  assert.equal(item.commandId, 'struct-workbench.units', 'data-command 与稳定 id 同值')
  // 排在求解状态（order 0）之后；模型锁是 leading 区，不在此区比较。
  assert.equal(item.order, 20)
  assert.equal(item.tone(), 'muted')

  assert.equal(item.text(), '单位：m · kN')
  // 缺省单位系统 kN-m：力 kN、长度 m（旧文案相同，但现在是**派生**的）
  assert.equal(
    item.title(),
    translate('zh-CN', 'workbench.units.status-title', {
      length: 'm',
      force: 'kN',
      moment: 'kN·m',
      stress: 'kPa',
    }),
  )
  assert.match(item.title(), /SI/)
  assert.match(item.title(), /kN·m/)

  setLocale('en-US')
  try {
    assert.equal(item.text(), 'Units: m · kN', '英文文案由函数现算，不是注册时冻结的中文')
    assert.match(item.title(), /SI/)
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(item.text(), '单位：m · kN')
})

/**
 * 整份工作台的注册替身：记录状态项，重复 id 直接抛错（与真实外壳同口径）。
 * 其余能力给最小实现，让 `apply()` 能装配完而不发通知。
 */
function createStatusApi({ withStatus = true } = {}) {
  const statusItems = new Map()
  const notifications = []
  const api = {
    registerPanel: () => () => {},
    registerRibbonCommand: () => () => {},
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus() {},
    structWorkbench: { document: () => sampleDocument() },
  }
  if (withStatus) {
    api.registerStatusItem = (item) => {
      if (statusItems.has(item.id)) throw new Error(`状态项 id ${item.id} 重复注册`)
      statusItems.set(item.id, item)
      return {
        update() {},
        dispose() {
          statusItems.delete(item.id)
        },
      }
    }
  }
  return { api, statusItems, notifications }
}

test('装配：注册恰好一条 struct-workbench.units；卸载时注销', () => {
  const { api, statusItems, notifications } = createStatusApi()
  const dispose = workbenchClient.apply(api)
  try {
    assert.deepEqual(notifications, [], '装配期间不应有注册失败/连接失败提示')
    const units = statusItems.get('struct-workbench.units')
    assert.ok(units, '状态栏必须出现单位项')
    assert.equal(units.text(), '单位：m · kN')
    assert.equal(
      [...statusItems.keys()].filter((id) => id === 'struct-workbench.units').length,
      1,
      '单位项只能注册一次',
    )
    // 求解状态/模型锁仍在：单位项是**新增**，不是替换掉既有状态项。
    assert.ok(statusItems.has('struct.analysis.status'))
    assert.ok(statusItems.has('struct.model.toggle-lock'))
  } finally {
    dispose()
  }
  assert.equal(statusItems.has('struct-workbench.units'), false, '面板卸载必须 dispose 状态项')
})

test('装配：宿主没有 registerStatusItem 时照常装配（可选能力，不阻断其余入口）', () => {
  const { api, notifications } = createStatusApi({ withStatus: false })
  let dispose = () => {}
  assert.doesNotThrow(() => {
    dispose = workbenchClient.apply(api)
  })
  assert.deepEqual(notifications, [], '缺少状态栏能力不是错误，不应弹提示')
  assert.doesNotThrow(() => dispose())
})
