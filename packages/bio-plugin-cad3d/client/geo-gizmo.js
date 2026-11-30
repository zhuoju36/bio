/**
 * 三维建模视图左上角的**真三维坐标轴 gizmo**（独立小场景 + 正交相机）。
 *
 * 与结构设计视图（`bio-plugin-struct/client/scene.js` 的 `createGizmo`）同一套
 * 做法与配色：每帧把主相机的朝向复制过来，相机一转坐标轴跟着转，不是一张固定
 * 方向的小图，也不是 CSS 假轴。它画在**同一个 WebGL 画布**的另一个小视口里
 * （`renderer.setViewport/setScissor`），因此不会像 HTML/canvas 覆盖层那样
 * 挡住主视口的鼠标事件。
 *
 * 为什么不直接 import 结构包的实现：cad3d 是基础 CAD 插件，反向依赖结构专业
 * 插件会把两个专业耦死（并且结构包客户端没有对外导出这份实现）。尺寸/边距
 * 复用 `gizmo-layout.js`，颜色在这里与结构视图保持同值。
 */

import * as THREE from 'three'

/** 三个轴与结构视图同色：X 红 / Y 绿 / Z 蓝。 */
const AXIS_COLORS = Object.freeze({
  x: 0xff5d5d,
  y: 0x6ee7a0,
  z: 0x5aa9ff,
})

/**
 * 读一个 CSS token（设计令牌）的当前值；拿不到时返回空串。
 *
 * 坐标轴字母是 **canvas 贴图**，不能套 CSS 类；颜色必须从主题令牌读，
 * 否则会把裸色值写进渲染层（`check:styles` 也不允许新增裸颜色）。
 */
function cssToken(name) {
  const doc = globalThis.document
  if (doc === null || doc === undefined || doc.documentElement === null) return ''
  try {
    const styles = globalThis.getComputedStyle?.(doc.documentElement)
    const value = styles?.getPropertyValue(name)?.trim()
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

/**
 * 用 canvas 贴图造一个文字精灵（坐标轴字母）。
 *
 * 与结构视图的 `buildLabel` 同口径：贴图不是叠在画布上的 HTML，不参与命中测试。
 * 测不到 2D context 时返回 null（宁可没有字母，也不让视口崩掉）。背景/边框
 * 取主题令牌；令牌不可用时只画文字（不硬编码颜色）。
 */
function buildLabel(text, worldHeight, options = {}) {
  const doc = globalThis.document
  if (typeof text !== 'string' || text.length === 0 || doc === null || doc === undefined) {
    return null
  }
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2)
  const fontSize = 40
  const padding = 14
  const measure = doc.createElement('canvas')
  const measureContext = measure.getContext('2d')
  if (measureContext === null) return null
  measureContext.font = `600 ${fontSize}px ui-sans-serif, system-ui, sans-serif`
  const width = Math.ceil(measureContext.measureText(text).width) + padding * 2
  const height = fontSize + padding * 2

  const canvas = doc.createElement('canvas')
  canvas.width = Math.ceil(width * dpr)
  canvas.height = Math.ceil(height * dpr)
  const context = canvas.getContext('2d')
  if (context === null) return null
  context.scale(dpr, dpr)
  const background = options.background ?? cssToken('--bio-panel')
  const border = options.border ?? cssToken('--bio-line')
  const radius = 8
  if (background !== '') {
    context.fillStyle = background
    context.beginPath()
    context.moveTo(radius, 0)
    context.arcTo(width, 0, width, height, radius)
    context.arcTo(width, height, 0, height, radius)
    context.arcTo(0, height, 0, 0, radius)
    context.arcTo(0, 0, width, 0, radius)
    context.closePath()
    context.fill()
  }
  if (border !== '') {
    context.strokeStyle = border
    context.lineWidth = 1.5
    context.stroke()
  }
  context.fillStyle = options.color
  context.font = `600 ${fontSize}px ui-sans-serif, system-ui, sans-serif`
  context.textBaseline = 'middle'
  context.fillText(text, padding, height / 2 + 1)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  })
  const sprite = new THREE.Sprite(material)
  const h = Number.isFinite(worldHeight) && worldHeight > 0 ? worldHeight : 0.3
  sprite.scale.set(h * (width / height), h, 1)
  sprite.renderOrder = 900
  sprite.userData.label = text
  return sprite
}

/**
 * 造坐标轴 gizmo 的独立场景。
 *
 * @returns {{
 *   scene: THREE.Scene, camera: THREE.OrthographicCamera,
 *   follow: (mainCamera: THREE.Camera, target: THREE.Vector3) => void,
 *   dispose: () => void
 * }}
 */
export function createGizmo() {
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1.7, 1.7, 1.7, -1.7, 0.01, 50)
  const axes = [
    { direction: [1, 0, 0], color: AXIS_COLORS.x, label: 'X' },
    { direction: [0, 1, 0], color: AXIS_COLORS.y, label: 'Y' },
    { direction: [0, 0, 1], color: AXIS_COLORS.z, label: 'Z' },
  ]
  const origin = new THREE.Vector3(0, 0, 0)
  for (const axis of axes) {
    const direction = new THREE.Vector3(...axis.direction)
    const arrow = new THREE.ArrowHelper(direction, origin, 1, axis.color, 0.26, 0.16)
    scene.add(arrow)
    const label = buildLabel(axis.label, 0.42, {
      color: `#${axis.color.toString(16).padStart(6, '0')}`,
      background: cssToken('--bio-panel'),
      border: cssToken('--bio-line'),
    })
    if (label !== null) {
      label.position.copy(direction.clone().multiplyScalar(1.2))
      scene.add(label)
    }
  }
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0x9fb3c4 }),
  )
  scene.add(dot)

  const worldUp = new THREE.Vector3(0, 0, 1)
  const upFallback = new THREE.Vector3(0, 1, 0)

  const follow = (mainCamera, target) => {
    const direction = mainCamera.position.clone().sub(target)
    if (direction.lengthSq() < 1e-12) direction.set(1, -1, 0.8)
    const unit = direction.normalize()
    camera.position.copy(unit.clone().multiplyScalar(6))
    // 正对 Z 轴（平面视图）时 up 与视线平行，lookAt 会退化；换一个 up。
    // 判据用**单位向量**：乘了距离之后再点乘会让判据失效。
    camera.up.copy(Math.abs(unit.dot(worldUp)) > 0.995 ? upFallback : worldUp)
    camera.lookAt(0, 0, 0)
  }

  const dispose = () => {
    scene.traverse((object) => {
      if (object.geometry !== undefined && object.geometry !== null) object.geometry.dispose()
      const material = object.material
      if (material === undefined || material === null) return
      for (const item of Array.isArray(material) ? material : [material]) {
        // `map` 属性存在但值是 null（LineBasicMaterial 等）——不能按"有 map"就 dispose。
        if (item?.map !== undefined && item.map !== null) item.map.dispose()
        item?.dispose?.()
      }
    })
    scene.clear()
  }

  return { scene, camera, follow, dispose }
}
