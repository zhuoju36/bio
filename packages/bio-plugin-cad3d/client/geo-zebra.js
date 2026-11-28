/**
 * 斑马线分析（M7）**纯函数层**：斑马条纹强度 + 材质注入片段。
 *
 * 分工与边界：
 *  - `zebraStripeFactor` 是与渲染无关的纯数学：给世界法向与频率，返回 [0,1]
 *    的黑白强度。测试用它钉住“条纹随法向变化、频率越高越密”的口径。
 *  - 其余函数只产出 **GLSL 片段字符串**并把它挂到材质 `onBeforeCompile` 上；
 *    不 import three、不碰 DOM，所以单元测试可以直接用一个假材质验证注入/还原。
 *  - 片段依赖 three 内置材质片元里的 `#include <dithering_fragment>` 与顶点里的
 *    `#include <begin_vertex>`（MeshStandard/MeshBasic 都有）。渲染由
 *    `geo-viewport.js` 触发，斑马线只挂在面/曲面/网格材质上，点/线不挂。
 *
 * 口径：条纹是一组垂直于 {@link ZEBRA_STRIPE_AXIS} 的平行黑白带，
 * `intensity = 0.5 + 0.5·sin(dot(normal, axis)·π·frequency)`。方向向量刻意
 * 不平行于任何坐标轴，这样平面面（法向固定）也能读出与相邻面不同的灰度，
 * 曲面上则得到连续的明暗带。
 */

const EPS = 1e-9

/** 默认条纹频率（一个法向周期内的黑白带数）；值越大越密。 */
export const ZEBRA_STRIPE_FREQUENCY = 8

/** 条纹方向（已单位化）；黑白带垂直于它排列。 */
export const ZEBRA_STRIPE_AXIS = Object.freeze((() => {
  const raw = [0.42, 0.66, 0.62]
  const length = Math.hypot(raw[0], raw[1], raw[2])
  return raw.map((value) => value / length)
})())

function readVec(value) {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    const [x, y, z] = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  if (value !== null && typeof value === 'object') {
    const { x, y, z } = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  return null
}

/** 单位法向；缺失/非有限/零长返回 null（调用方据此不画条纹）。 */
function readUnitNormal(value) {
  const normal = readVec(value)
  if (normal === null) return null
  const length = Math.hypot(normal[0], normal[1], normal[2])
  if (!Number.isFinite(length) || length <= EPS) return null
  return [normal[0] / length, normal[1] / length, normal[2] / length]
}

/** 频率是否可用：有限且 > 0。 */
function isFrequency(value) {
  return Number.isFinite(value) && value > 0
}

/**
 * 斑马条纹强度：世界法向 → [0,1]（0 纯黑、1 纯白、0.5 中灰）。
 *
 * @param {unknown} normal 世界法向（`[x,y,z]` 或 `{x,y,z}`，长度任意）
 * @param {unknown} [frequency] 条纹频率；缺省用 {@link ZEBRA_STRIPE_FREQUENCY}
 * @returns {number|null} 畸形输入（缺轴/NaN/零长/频率非正）返回 null
 */
export function zebraStripeFactor(normal, frequency = ZEBRA_STRIPE_FREQUENCY) {
  const unit = readUnitNormal(normal)
  if (unit === null) return null
  if (!isFrequency(frequency)) return null
  const phase =
    (unit[0] * ZEBRA_STRIPE_AXIS[0] +
      unit[1] * ZEBRA_STRIPE_AXIS[1] +
      unit[2] * ZEBRA_STRIPE_AXIS[2]) *
    Math.PI *
    frequency
  const value = 0.5 + 0.5 * Math.sin(phase)
  // 浮点误差可能给出 1+1e-16；夹回 [0,1] 让状态/断言稳定。
  return Math.min(1, Math.max(0, value))
}

/**
 * 供 `onBeforeCompile` 使用的 GLSL 片段与 uniform。
 *
 * `frequency` 非法时回落到默认值——注入一个 `sin(NaN)` 会让整块材质变黑，
 * 而斑马线只是分析显示，不能把模型画没。
 *
 * @param {unknown} [frequency]
 * @returns {{
 *   frequency:number,
 *   cacheKey:string,
 *   uniforms:{uBioZebraFrequency:{value:number}},
 *   vertexDeclaration:string,
 *   vertexBody:string,
 *   fragmentDeclaration:string,
 *   fragmentBody:string,
 * }}
 */
export function zebraShaderChunks(frequency = ZEBRA_STRIPE_FREQUENCY) {
  const value = isFrequency(frequency) ? frequency : ZEBRA_STRIPE_FREQUENCY
  const axis = ZEBRA_STRIPE_AXIS.map((component) => component.toFixed(6)).join(', ')
  return {
    frequency: value,
    cacheKey: `bio-zebra-${value}`,
    uniforms: { uBioZebraFrequency: { value } },
    vertexDeclaration: 'varying vec3 vBioZebraWorldNormal;',
    // 世界法向：模型矩阵作用于法向属性。覆盖层对象不缩放（Gumball 只缩放
    // 手柄组），所以不需要逆转置矩阵；非均匀缩放会歪，但这里没有这种对象。
    vertexBody: 'vBioZebraWorldNormal = normalize( mat3( modelMatrix ) * normal );',
    fragmentDeclaration:
      'varying vec3 vBioZebraWorldNormal;\nuniform float uBioZebraFrequency;',
    fragmentBody: [
      'float bioZebraStripe = 0.5 + 0.5 * sin( dot( normalize( vBioZebraWorldNormal ), vec3( ' +
        axis +
        ' ) ) * uBioZebraFrequency * 3.141592653589793 );',
      'vec3 bioZebraInk = mix( vec3( 0.05, 0.05, 0.06 ), vec3( 0.95, 0.96, 1.0 ), bioZebraStripe );',
      'gl_FragColor.rgb = bioZebraInk;',
    ].join('\n'),
  }
}

/**
 * 给材质挂斑马线注入；返回是否成功挂上。
 *
 * 只改 `onBeforeCompile` / `customProgramCacheKey` 与 `needsUpdate`：材质颜色、
 * 透明度和线框状态都不动，关闭时删除这三个属性即可还原（见 detach）。
 *
 * @param {unknown} material three 材质（也接受测试用的假对象）
 * @param {unknown} [frequency]
 * @returns {boolean}
 */
export function attachZebraShader(material, frequency = ZEBRA_STRIPE_FREQUENCY) {
  if (material === null || typeof material !== 'object') return false
  const chunks = zebraShaderChunks(frequency)
  material.onBeforeCompile = (shader) => {
    if (shader === null || typeof shader !== 'object') return
    const uniforms = shader.uniforms ?? {}
    uniforms.uBioZebraFrequency = chunks.uniforms.uBioZebraFrequency
    shader.uniforms = uniforms
    if (typeof shader.vertexShader === 'string') {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${chunks.vertexDeclaration}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${chunks.vertexBody}`)
    }
    if (typeof shader.fragmentShader === 'string') {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${chunks.fragmentDeclaration}`)
        .replace(
          '#include <dithering_fragment>',
          `${chunks.fragmentBody}\n#include <dithering_fragment>`,
        )
    }
  }
  material.customProgramCacheKey = () => chunks.cacheKey
  material.needsUpdate = true
  return true
}

/**
 * 卸掉斑马线注入（还原原材质）：删除自定义注入与缓存键，让 three 重新编译
 * 成内置程序。对已经卸掉的材质重复调用是安全的。
 *
 * @param {unknown} material
 * @returns {boolean}
 */
export function detachZebraShader(material) {
  if (material === null || typeof material !== 'object') return false
  delete material.onBeforeCompile
  delete material.customProgramCacheKey
  material.needsUpdate = true
  return true
}

/** 状态栏文案：「斑马线：开 / 关」。 */
export function formatZebraState(enabled) {
  return enabled === true ? '斑马线：开' : '斑马线：关'
}
