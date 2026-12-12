/**
 * 「日照参数」面板（`panel.js`）的 DOM 语义测试。
 *
 * 用最小 DOM 替身（`./dom-stub.js`）跑生产面板代码，钉住用户操作链路：
 *
 *  - 拖时刻滑块 → 状态更新 → **场景 provider 收到新时刻**（光的方向变了、
 *    `requestRender` 被调用）——不是"面板改了就算数"；
 *  - 改城市/计算日/阴影开关 → 状态与 provider 同步；
 *  - `api.viewport` 缺席 → 面板顶部有可读的「三维视口未就绪」提示，控件仍可用
 *    （太阳位置读数不依赖视口）；
 *  - 卸载后退订干净，不留下回调。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import { SUNLIGHT_PANEL_ID, createSunlightSettingsPanel, formatClock } from '../panel.js'
import { createSunlightSceneProvider, SUNLIGHT_LIGHT_NAME } from '../scene-provider.js'
import { SUNLIGHT_STYLES } from '../styles.js'
import { createViewerState } from '../viewer-state.js'
import { createStubDocument, findByData } from './dom-stub.js'

const PANEL_CONTEXT = {
  workspaceId: null,
  flash() {},
  region() {
    throw new Error('日照面板没有声明区域')
  },
  setData() {},
}

function createFakeOwnership() {
  const owned = new Set()
  return {
    get size() {
      return owned.size
    },
    get disposed() {
      return false
    },
    add(resource) {
      owned.add(resource)
      return resource
    },
    release(resource) {
      if (!owned.has(resource)) return false
      owned.delete(resource)
      resource?.dispose?.()
      return true
    },
    has(resource) {
      return owned.has(resource)
    },
    dispose() {
      for (const resource of owned) resource?.dispose?.()
      owned.clear()
    },
  }
}

function mountPanel({ viewport = null, state = createViewerState(), siteLink = null } = {}) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const styleCalls = []
  const panel = createSunlightSettingsPanel({
    state,
    viewport,
    siteLink,
    injectStylesOnce: (id, css) => {
      styleCalls.push({ id, css })
      return () => {}
    },
    styles: SUNLIGHT_STYLES,
  })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  const byRole = (role) => findByData(container, 'role', role)[0]
  return { document, container, panel, unmount, state, styleCalls, byRole }
}

test('面板描述符：命名空间 id、右栏 analysis 分组、标题走 i18n', () => {
  const { panel } = mountPanel()
  assert.equal(panel.id, 'bio-plugin-sunlight.settings')
  assert.equal(panel.id, SUNLIGHT_PANEL_ID)
  assert.equal(panel.slot, 'right')
  assert.equal(panel.group, 'analysis')
  assert.equal(panel.title, '日照参数')
  assert.equal(typeof panel.mount, 'function')
})

test('api.viewport 缺失：面板显示「三维视口未就绪」，参数与读数仍然可用', () => {
  const { byRole, state, unmount } = mountPanel({ viewport: null })
  const warning = byRole('viewport-warning')
  assert.match(warning.textContent, /三维视口未就绪/)
  assert.doesNotMatch(warning.textContent, /undefined/)

  // 控件都在：拖滑块仍然更新状态与读数（不依赖视口）。
  const slider = byRole('sunlight-time')
  slider.value = String(8 * 60)
  slider.dispatch('input')
  assert.equal(state.get().minutesOfDay, 8 * 60)
  assert.equal(byRole('sunlight-time-value').textContent, '08:00')
  assert.match(byRole('sunlight-readout-altitude').textContent, /^-?\d+\.\d{2}°$/)
  unmount()
})

test('viewport 存在但宿主未附着：给较轻的"等待宿主"提示', () => {
  const { byRole, unmount } = mountPanel({ viewport: { attached: false } })
  assert.match(byRole('viewport-warning').textContent, /三维视口还没有宿主/)
  unmount()
})

test('城市/经纬度/真北：改控件写回状态，改纬度自动切到自定义城市', () => {
  const { byRole, state, unmount } = mountPanel({ viewport: { attached: true } })

  const city = byRole('sunlight-city')
  city.value = 'shanghai'
  city.dispatch('change')
  assert.equal(state.get().cityId, 'shanghai')
  assert.equal(state.get().latitude, 31.23)
  assert.equal(state.get().longitude, 121.47)

  const latitude = byRole('sunlight-latitude')
  latitude.value = '40.5'
  latitude.dispatch('input')
  assert.equal(state.get().latitude, 40.5)
  assert.equal(state.get().cityId, 'custom')

  const trueNorth = byRole('sunlight-true-north')
  trueNorth.value = '15'
  trueNorth.dispatch('input')
  assert.equal(state.get().trueNorthDeg, 15)
  unmount()
})

test('计算日：下拉切换大寒/冬至/夏至/春秋分，写入月/日（保留年份）', () => {
  const { byRole, state, unmount } = mountPanel({ viewport: { attached: true } })
  const dateSelect = byRole('sunlight-date')
  assert.equal(dateSelect.value, 'winter', '默认是冬至日 2024-12-21')

  dateSelect.value = 'dahan'
  dateSelect.dispatch('change')
  assert.deepEqual({ year: state.get().year, month: state.get().month, day: state.get().day }, {
    year: 2024,
    month: 1,
    day: 20,
  })

  dateSelect.value = 'summer'
  dateSelect.dispatch('change')
  assert.equal(state.get().month, 6)
  assert.equal(state.get().day, 21)
  unmount()
})

test('拖时刻滑块 → 状态更新 → provider 收到新时刻（光方向变、requestRender 被调用）', () => {
  const state = createViewerState()
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  let renders = 0
  const provider = createSunlightSceneProvider({ state, viewport: null })
  provider.build({
    scene,
    units: { length: 'mm' },
    ownership,
    requestRender: () => (renders += 1),
  })
  const light = scene.getObjectByName(SUNLIGHT_LIGHT_NAME)
  const noonPosition = light.position.toArray()
  const rendersAfterBuild = renders

  const { byRole, unmount } = mountPanel({ viewport: { attached: true }, state })
  const slider = byRole('sunlight-time')
  slider.value = String(9 * 60 + 30) // 09:30
  slider.dispatch('input')

  assert.equal(state.get().minutesOfDay, 9 * 60 + 30)
  assert.equal(byRole('sunlight-time-value').textContent, '09:30')
  assert.notDeepEqual(light.position.toArray(), noonPosition, 'provider 的光方向必须跟着变')
  assert.ok(renders > rendersAfterBuild, 'provider 必须请求重绘')

  // 读数与 provider 用的是同一个时刻：高度角应一致。
  const altitudeText = byRole('sunlight-readout-altitude').textContent
  const altitude = Number.parseFloat(altitudeText)
  assert.ok(Math.abs(altitude - provider.stats().lastSun.altitude) <= 0.01)

  unmount()
  provider.dispose()
  assert.equal(state.listenerCount, 0, '面板与 provider 都卸载后不能留下订阅')
})

test('阴影/轨迹开关：勾选框写回状态，provider 的 castShadow / 可见性跟着变', () => {
  const state = createViewerState()
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  const provider = createSunlightSceneProvider({ state, viewport: null })
  provider.build({ scene, units: { length: 'mm' }, ownership, requestRender() {} })
  const light = scene.getObjectByName(SUNLIGHT_LIGHT_NAME)

  const { byRole, unmount } = mountPanel({ viewport: { attached: true }, state })

  const shadow = byRole('sunlight-shadow')
  assert.equal(shadow.checked, true)
  shadow.checked = false
  shadow.dispatch('change')
  assert.equal(state.get().shadowEnabled, false)
  assert.equal(light.castShadow, false)

  const path = byRole('sunlight-path')
  path.checked = false
  path.dispatch('change')
  assert.equal(state.get().pathVisible, false)
  assert.equal(scene.getObjectByName('bio-plugin-sunlight.sun-path').visible, false)

  unmount()
  provider.dispose()
})

test('读数：冬至正午高度/方位与算法一致，日出日落是当地时刻', () => {
  const { byRole, unmount } = mountPanel({ viewport: { attached: true } })
  const altitude = Number.parseFloat(byRole('sunlight-readout-altitude').textContent)
  const azimuth = Number.parseFloat(byRole('sunlight-readout-azimuth').textContent)
  assert.ok(Math.abs(altitude - 26.594) <= 0.05, `高度 ${altitude}`)
  assert.ok(Math.abs(azimuth - 176.782) <= 0.05, `方位 ${azimuth}`)
  assert.equal(byRole('sunlight-readout-sunrise').textContent, '07:32')
  assert.equal(byRole('sunlight-readout-sunset').textContent, '16:52')
  unmount()
})

test('卸载：DOM 摘掉、状态订阅归零、样式只注入一次', () => {
  const { container, unmount, state, styleCalls } = mountPanel({ viewport: { attached: true } })
  assert.equal(container.childNodes.length, 1)
  assert.equal(styleCalls.length, 1)
  assert.equal(styleCalls[0].id, SUNLIGHT_PANEL_ID)
  assert.equal(state.listenerCount, 1)

  unmount()
  assert.equal(container.childNodes.length, 0)
  assert.equal(state.listenerCount, 0)
  assert.doesNotThrow(() => unmount(), '卸载函数应幂等（外壳可能调多次）')
})

test('formatClock：0/720/1440 → 00:00 / 12:00 / 24:00', () => {
  assert.equal(formatClock(0), '00:00')
  assert.equal(formatClock(720), '12:00')
  assert.equal(formatClock(1440), '24:00')
  assert.equal(formatClock(-5), '00:00')
  assert.equal(formatClock(1500), '24:00')
})

test('空场景提示：有 viewport 但没有模型时说明轨迹为何不显示', () => {
  const empty = mountPanel({
    viewport: { attached: true, sceneMesh: () => ({ meshes: [] }) },
  })
  assert.equal(empty.byRole('sunlight-empty-scene').hidden, false, '空场景要给出原因')
  assert.match(empty.byRole('sunlight-empty-scene').textContent, /还没有模型/)
  empty.unmount()

  const withModel = mountPanel({
    viewport: {
      attached: true,
      sceneMesh: () => ({ meshes: [{ bodyId: 'body-1', positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }] }),
    },
  })
  assert.equal(withModel.byRole('sunlight-empty-scene').hidden, true, '有模型时不提示')
  withModel.unmount()
})

test('M2 场地联动：没有 site 时来源显示「本地」、地形占位；有 site 时显示「场地」与地形文字', () => {
  const noSite = mountPanel()
  try {
    assert.equal(noSite.byRole('sunlight-readout-location-source').textContent, '本地')
    assert.equal(noSite.byRole('sunlight-readout-true-north-source').textContent, '本地')
    assert.equal(noSite.byRole('sunlight-readout-site-terrain').textContent, '—')
  } finally {
    noSite.unmount()
  }

  const withSite = mountPanel({
    state: createViewerState({ locationSource: 'site', trueNorthSource: 'site' }),
    siteLink: {
      getContext: () => ({ location: { lat: 39.9, lng: 116.4, trueNorthDeg: 30 } }),
      terrainText: () => '基准高程 12000.0 mm（12.00 m）',
    },
  })
  try {
    assert.equal(withSite.byRole('sunlight-readout-location-source').textContent, '场地')
    assert.equal(withSite.byRole('sunlight-readout-true-north-source').textContent, '场地')
    assert.match(withSite.byRole('sunlight-readout-site-terrain').textContent, /12000\.0 mm/)
  } finally {
    withSite.unmount()
  }
})
