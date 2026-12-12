/**
 * 累计日照热力云图 provider（`client/analysis/heatmap-provider.js`）的测试（M2）。
 *
 * 用**真实 three**（不需要 WebGL：只建 BufferGeometry/Points，不渲染）+ 假
 * ownership，钉住：
 *
 *  - 空数据**不建对象**：场景里没有 Group/Points，ownership.size 保持 0；
 *  - 有数据时才建自有 `THREE.Points`（`sizeAttenuation=false`、`vertexColors`），
 *    顶点色 = 原始三角形网格**之外**的独立几何（不碰原网格）；
 *  - 非有限分钟数 / 非有限坐标的点被跳过（"无数据点不画"）；
 *  - `clear()` / `dispose()` 后 ownership.size 归零、场景里不残留对象。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  SUNLIGHT_HEATMAP_GROUP_NAME,
  SUNLIGHT_HEATMAP_POINTS_NAME,
  SUNLIGHT_HEATMAP_PROVIDER_ID,
  createSunlightHeatmapProvider,
  normalizeHeatmapResult,
} from '../analysis/heatmap-provider.js'

/** 与宿主 `createProviderOwnership()` 同语义的最小替身。 */
function createFakeOwnership() {
  const owned = new Set()
  return {
    get size() {
      return owned.size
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

function buildProvider({ withScene = true } = {}) {
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  let renders = 0
  const provider = createSunlightHeatmapProvider()
  if (withScene) {
    provider.build({
      scene,
      units: { length: 'm' },
      ownership,
      requestRender: () => (renders += 1),
    })
  }
  return {
    scene,
    ownership,
    provider,
    renderCount: () => renders,
    points: () => scene.getObjectByName(SUNLIGHT_HEATMAP_POINTS_NAME),
    group: () => scene.getObjectByName(SUNLIGHT_HEATMAP_GROUP_NAME),
  }
}

const SAMPLE_RESULT = {
  positions: new Float32Array([
    0, 0, 0,
    1, 0, 0,
    2, 0, 0,
    3, 0, 0,
  ]),
  minutes: new Float32Array([0, 180, 360, 120]),
  windowMinutes: 360,
}

test('空数据不建对象：build 后场景里没有本 provider 的对象，ownership 为 0', () => {
  const fixture = buildProvider()
  const stats = fixture.provider.stats()
  assert.equal(stats.id, SUNLIGHT_HEATMAP_PROVIDER_ID)
  assert.equal(stats.built, true)
  assert.equal(stats.pointCount, 0)
  assert.equal(stats.objectCount, 0)
  assert.equal(stats.groupInScene, false)
  assert.equal(fixture.scene.children.length, 0)
  assert.equal(fixture.ownership.size, 0)
  assert.equal(fixture.points(), undefined)
  assert.equal(fixture.group(), undefined)
})

test('有数据才建自有 THREE.Points：顶点色、sizeAttenuation=false、颜色端点正确', () => {
  const fixture = buildProvider()
  fixture.provider.setResult(SAMPLE_RESULT)

  const points = fixture.points()
  assert.ok(points !== undefined && points.isPoints, '必须建 THREE.Points')
  assert.equal(points.frustumCulled, false)
  assert.equal(points.material.sizeAttenuation, false, '点大小必须是屏幕像素')
  assert.equal(points.material.vertexColors, true)
  assert.equal(points.material.size, 4)
  assert.equal(points.geometry.getAttribute('position').count, 4)
  const colors = points.geometry.getAttribute('color').array
  // 0 分钟 → 蓝；满窗 360 → 红。
  assert.deepEqual(Array.from(colors.slice(0, 3)), [0, 0, 1])
  assert.deepEqual(Array.from(colors.slice(6, 9)), [1, 0, 0])
  assert.equal(fixture.ownership.size, 2, 'geometry + material 都要登记 ownership')
  assert.ok(fixture.ownership.has(points.geometry))
  assert.ok(fixture.ownership.has(points.material))
  assert.equal(fixture.provider.stats().pointCount, 4)
  assert.equal(fixture.provider.stats().groupInScene, true)
  assert.equal(fixture.renderCount(), 1)
})

test('颜色映射（经云图顶点色验证）：0 → 蓝、满窗 → 红、中间单调', () => {
  const fixture = buildProvider()
  fixture.provider.setResult({
    positions: new Float32Array([
      0, 0, 0,
      1, 0, 0,
      2, 0, 0,
      3, 0, 0,
      4, 0, 0,
    ]),
    // 0 / 90 / 180 / 270 / 360 分钟，窗口 360。
    minutes: new Float32Array([0, 90, 180, 270, 360]),
    windowMinutes: 360,
  })
  const colors = fixture.points().geometry.getAttribute('color').array
  const at = (index) => [colors[index * 3], colors[index * 3 + 1], colors[index * 3 + 2]]
  assert.deepEqual(at(0), [0, 0, 1], '0 分钟必须是蓝')
  assert.deepEqual(at(4), [1, 0, 0], '满窗必须是红')
  const middle = at(2)
  assert.ok(middle[0] < 0.1, `中点红分量 ${middle[0]} 应很小`)
  assert.ok(middle[1] > 0.8, `中点绿分量 ${middle[1]} 应很高`)
  assert.ok(middle[2] < 0.3, `中点蓝分量 ${middle[2]} 应很低`)
  for (let index = 1; index < 5; index += 1) {
    assert.ok(at(index)[0] >= at(index - 1)[0] - 1e-12, '红分量必须单调不减')
    assert.ok(at(index)[2] <= at(index - 1)[2] + 1e-12, '蓝分量必须单调不增')
  }
})

test('无数据点不画：NaN 分钟 / NaN 坐标被跳过，其余点仍保留', () => {
  const fixture = buildProvider()
  fixture.provider.setResult({
    positions: new Float32Array([
      0, 0, 0,
      Number.NaN, 0, 0,
      2, 0, 0,
      3, 0, 0,
    ]),
    minutes: new Float32Array([0, 180, 360, Number.NaN]),
    windowMinutes: 360,
  })
  const points = fixture.points()
  assert.equal(points.geometry.getAttribute('position').count, 2)
  assert.equal(fixture.provider.stats().pointCount, 2)
  assert.deepEqual(
    Array.from(points.geometry.getAttribute('position').array),
    [0, 0, 0, 2, 0, 0],
  )
})

test('全部点无数据 → 不建对象；先有数据再清空 → 对象与 ownership 一起归零', () => {
  const fixture = buildProvider()
  fixture.provider.setResult({ ...SAMPLE_RESULT, minutes: new Float32Array([Number.NaN, Number.NaN, Number.NaN, Number.NaN]) })
  assert.equal(fixture.scene.children.length, 0)
  assert.equal(fixture.ownership.size, 0)

  fixture.provider.setResult(SAMPLE_RESULT)
  assert.equal(fixture.scene.children.length, 1)
  assert.equal(fixture.ownership.size, 2)

  fixture.provider.clear()
  assert.equal(fixture.scene.children.length, 0)
  assert.equal(fixture.ownership.size, 0)
  assert.equal(fixture.provider.stats().pointCount, 0)
  assert.equal(fixture.points(), undefined)
})

test('dispose 摘干净：场景对象与 ownership 都释放，且重复 dispose 安全', () => {
  const fixture = buildProvider()
  fixture.provider.setResult(SAMPLE_RESULT)
  assert.equal(fixture.scene.children.length, 1)
  fixture.provider.dispose()
  assert.equal(fixture.scene.children.length, 0)
  assert.equal(fixture.ownership.size, 0)
  assert.equal(fixture.provider.stats().disposed, true)
  assert.equal(fixture.provider.stats().built, false)
  fixture.provider.dispose()
  assert.equal(fixture.ownership.size, 0)
})

test('setVisible：Group 可见性随开关；没有对象时也不崩', () => {
  const fixture = buildProvider()
  fixture.provider.setVisible(false)
  assert.equal(fixture.provider.stats().visible, false)
  fixture.provider.setResult(SAMPLE_RESULT)
  assert.equal(fixture.group().visible, false)
  fixture.provider.setVisible(true)
  assert.equal(fixture.group().visible, true)
})

test('结果比 build 早到：build 后补建对象（注册/附着解耦）', () => {
  const fixture = buildProvider({ withScene: false })
  fixture.provider.setResult(SAMPLE_RESULT)
  assert.equal(fixture.provider.stats().built, false)
  assert.equal(fixture.provider.stats().pointCount, 0)
  fixture.provider.build({
    scene: fixture.scene,
    units: { length: 'm' },
    ownership: fixture.ownership,
    requestRender: () => {},
  })
  assert.equal(fixture.provider.stats().pointCount, 4)
  assert.equal(fixture.scene.children.length, 1)
})

test('normalizeHeatmapResult：字段别名、长度校验、windowMinutes 校验', () => {
  const normalized = normalizeHeatmapResult({
    positions: new Float32Array([0, 0, 0]),
    minutesPerSample: new Float32Array([10]),
    windowMinutes: 20,
  })
  assert.equal(normalized.minutes.length, 1)
  assert.equal(normalized.windowMinutes, 20)
  assert.throws(
    () => normalizeHeatmapResult({ positions: new Float32Array([0, 0, 0]), minutes: new Float32Array([1, 2]), windowMinutes: 10 }),
    /不匹配/,
  )
  assert.throws(
    () => normalizeHeatmapResult({ positions: new Float32Array([0, 0, 0]), minutes: new Float32Array([1]), windowMinutes: Number.NaN }),
    /windowMinutes/,
  )
  assert.throws(
    () => normalizeHeatmapResult({ positions: new Float32Array([0, 0, 0]), minutes: new Float32Array([1]) }),
    /windowMinutes/,
  )
  assert.equal(normalizeHeatmapResult(null), null)
  assert.throws(() => createSunlightHeatmapProvider({ pointSize: 0 }), /pointSize/)
  assert.throws(() => createSunlightHeatmapProvider({ pointSize: Number.NaN }), /pointSize/)
})
