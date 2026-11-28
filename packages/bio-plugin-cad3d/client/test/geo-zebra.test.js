/**
 * 斑马线分析纯函数测试（M7）。
 *
 * 钉住的契约：
 *  - `zebraStripeFactor` 对任意单位/非单位法向返回 [0,1]，方向决定黑白；
 *  - 条纹方向轴上的法向给出两极（0/1），垂直方向给出中灰（0.5）；
 *  - 频率越高，法向扫过时明暗切换越密；
 *  - 畸形输入（缺轴/NaN/零长/非正频率）返回 null，不抛异常；
 *  - 材质注入只在 `onBeforeCompile` 上打补丁，卸载后能还原；
 *  - 点/线材质不会被注入（由 `geo-viewport.js` 只在面材质上调用，这里以
 *    “只注入收到的材质”为契约）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ZEBRA_STRIPE_AXIS,
  ZEBRA_STRIPE_FREQUENCY,
  attachZebraShader,
  detachZebraShader,
  formatZebraState,
  zebraShaderChunks,
  zebraStripeFactor,
} from '../geo-zebra.js'

const EPS = 1e-9

function near(actual, expected, tolerance = EPS) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${actual} ≈ ${expected}（容差 ${tolerance}）`,
  )
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

test('条纹方向轴：单位向量、不平行于坐标轴', () => {
  near(Math.hypot(...ZEBRA_STRIPE_AXIS), 1)
  assert.equal(ZEBRA_STRIPE_FREQUENCY, 8)
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    assert.ok(Math.abs(dot(ZEBRA_STRIPE_AXIS, axis)) < 0.99)
  }
})

test('zebraStripeFactor：范围 [0,1] 与法向相关', () => {
  const normals = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 1, 1],
    [-0.3, 0.4, -0.5],
  ]
  for (const normal of normals) {
    const factor = zebraStripeFactor(normal, 8)
    assert.ok(factor !== null && factor >= 0 && factor <= 1, `法向 ${normal} 的条纹在 [0,1]`)
  }
  const x = zebraStripeFactor([1, 0, 0], 8)
  const y = zebraStripeFactor([0, 1, 0], 8)
  assert.notEqual(x, y)
  // 长度不影响方向：2 倍长度的法向给出同一强度（内部先单位化）。
  near(zebraStripeFactor([2, 0, 0], 8), x)
  near(zebraStripeFactor([0, 0, -2], 8), zebraStripeFactor([0, 0, -1], 8))
  // 同一法向可重复。
  near(zebraStripeFactor([0.2, -0.5, 0.84], 8), zebraStripeFactor([0.2, -0.5, 0.84], 8))
})

test('zebraStripeFactor：沿条纹轴两极、垂直方向中灰', () => {
  // axis 方向：dot = 1，frequency=0.5 时相位 π/2 → 纯白。
  near(zebraStripeFactor(ZEBRA_STRIPE_AXIS, 0.5), 1)
  // 反方向：相位 -π/2 → 纯黑。
  const opposite = ZEBRA_STRIPE_AXIS.map((value) => -value)
  near(zebraStripeFactor(opposite, 0.5), 0)
  // 频率 1：整周回到中灰。
  near(zebraStripeFactor(ZEBRA_STRIPE_AXIS, 1), 0.5)
  // 与轴垂直的方向：dot=0 → 相位 0 → 中灰。
  const perpendicular = [-ZEBRA_STRIPE_AXIS[1], ZEBRA_STRIPE_AXIS[0], 0]
  near(Math.hypot(...perpendicular) === 0 ? 0 : dot(perpendicular, ZEBRA_STRIPE_AXIS), 0)
  near(zebraStripeFactor(perpendicular, 17), 0.5)
})

test('zebraStripeFactor：频率越高条纹越密', () => {
  // 沿圆周扫法向，统计 sign(sin) 的切换次数；频率翻倍切换次数应近似翻倍。
  const flipsAt = (frequency) => {
    let flips = 0
    let previous = null
    for (let index = 0; index < 180; index += 1) {
      const angle = (index / 180) * Math.PI * 2
      const factor = zebraStripeFactor([Math.cos(angle), Math.sin(angle), 0], frequency)
      const sign = factor >= 0.5 ? 1 : -1
      if (previous !== null && sign !== previous) flips += 1
      previous = sign
    }
    return flips
  }
  const low = flipsAt(2)
  const high = flipsAt(8)
  assert.ok(high > low * 2, `频率 8 的切换次数 ${high} 应明显多于频率 2 的 ${low}`)
  assert.ok(high >= 10)
})

test('zebraStripeFactor：畸形输入返回 null，不抛异常', () => {
  assert.equal(zebraStripeFactor(null), null)
  assert.equal(zebraStripeFactor(undefined), null)
  assert.equal(zebraStripeFactor([0, 0, 0]), null)
  assert.equal(zebraStripeFactor([Number.NaN, 0, 0]), null)
  assert.equal(zebraStripeFactor([1, 0]), null)
  assert.equal(zebraStripeFactor({ x: 1, y: 2 }), null)
  assert.equal(zebraStripeFactor([1, 0, 0], 0), null)
  assert.equal(zebraStripeFactor([1, 0, 0], -2), null)
  assert.equal(zebraStripeFactor([1, 0, 0], Number.NaN), null)
  // 缺省频率等价于显式默认值。
  near(zebraStripeFactor([1, 0, 0]), zebraStripeFactor([1, 0, 0], ZEBRA_STRIPE_FREQUENCY))
})

test('着色片段：顶点世界法向 + 片元黑白混合', () => {
  const chunks = zebraShaderChunks(8)
  assert.equal(chunks.frequency, 8)
  assert.match(chunks.vertexDeclaration, /varying vec3 vBioZebraWorldNormal/)
  assert.match(chunks.vertexBody, /mat3\( modelMatrix \).*normal/)
  assert.match(chunks.fragmentDeclaration, /uniform float uBioZebraFrequency/)
  assert.match(chunks.fragmentBody, /gl_FragColor\.rgb/)
  assert.match(chunks.fragmentBody, /mix\( vec3/)
  // 非法频率回落默认值，不把 NaN 写进 GLSL。
  assert.equal(zebraShaderChunks(Number.NaN).frequency, ZEBRA_STRIPE_FREQUENCY)
  assert.equal(zebraShaderChunks(0).frequency, ZEBRA_STRIPE_FREQUENCY)
})

test('材质注入：onBeforeCompile 打补丁、卸载还原', () => {
  const material = {
    needsUpdate: false,
    onBeforeCompile: undefined,
    customProgramCacheKey: undefined,
  }
  assert.equal(attachZebraShader(material, 12), true)
  assert.equal(typeof material.onBeforeCompile, 'function')
  assert.equal(material.needsUpdate, true)
  assert.equal(material.customProgramCacheKey(), 'bio-zebra-12')

  // 触发一次编译，验证注入内容真的进了 shader 源。
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader: '#include <common>\n#include <dithering_fragment>',
  }
  material.onBeforeCompile(shader)
  assert.equal(shader.uniforms.uBioZebraFrequency.value, 12)
  assert.match(shader.vertexShader, /vBioZebraWorldNormal/)
  assert.match(shader.vertexShader, /modelMatrix/)
  assert.match(shader.fragmentShader, /bioZebraInk/)
  assert.match(shader.fragmentShader, /#include <dithering_fragment>/)

  // 卸载：属性删除、需要重编译；重复卸载安全。
  assert.equal(detachZebraShader(material), true)
  assert.equal(material.onBeforeCompile, undefined)
  assert.equal(material.customProgramCacheKey, undefined)
  assert.equal(material.needsUpdate, true)
  assert.equal(detachZebraShader(material), true)
  // 假对象上没有原实现，delete 之后不能残留自有属性。
  assert.equal(Object.hasOwn(material, 'onBeforeCompile'), false)
  assert.equal(Object.hasOwn(material, 'customProgramCacheKey'), false)

  // 非对象输入不抛异常。
  assert.equal(attachZebraShader(null), false)
  assert.equal(detachZebraShader(undefined), false)
})

test('状态栏文案：斑马线：开 / 关', () => {
  assert.equal(formatZebraState(true), '斑马线：开')
  assert.equal(formatZebraState(false), '斑马线：关')
  assert.equal(formatZebraState(undefined), '斑马线：关')
})
