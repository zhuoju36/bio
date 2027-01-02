/**
 * 日照**场景 provider**（M1，ADR-0064 §3）：把太阳光、太阳轨迹与太阳位置
 * 小球建进 cad3d 的主三维视口。
 *
 * ## 为什么是 provider，不是第二个视口
 *
 * 方案推敲时体块与光影必须在同一画面里（ADR-0064 §3）。本 provider 只通过
 * `SceneProviderContext` 拿 `scene` / `requestRender`，不 import
 * `bio-plugin-cad3d`，也不碰 renderer/camera/controls——视口宿主是唯一所有者。
 *
 * ## three 从哪来（与 cad3d 同一方式）
 *
 * `import * as THREE from 'three'`，由页面 import map 映射到
 * `/vendor/three.module.js`（见 `examples/bio-demo-web/public/index.html`）。
 * `bio-plugin-cad3d/client/viewport.js` 与 `bio-plugin-bim/client/scene-provider.js`
 * 都是这个写法：客户端插件是浏览器 ESM，import map 里只有相对路径、`three`、
 * `@building-in-one/bio-i18n` 与 `@building-in-one/bio-viewport`。这里不 import
 * 任何工作区包（连 `bio-viewport` 都不 import：provider 契约由宿主在运行时给）。
 *
 * ## 阴影相机怎么定（M0 快照，ADR-0064 M0 契约）
 *
 * 方向光的阴影是**正交相机**，必须把"可能投影/接收阴影的几何"框进去，否则
 * 阴影会被裁掉或糊成一片。M0 的 `api.viewport.sceneMesh()` 给出当前可见实体
 * 的世界坐标三角网格，所以：
 *
 * ```text
 * snapshot ──► 包围盒 center / radius ──► shadow.camera(±1.15r, near=distance−1.6r, far=distance+1.6r)
 *                                         light.position = center + dir · distance（distance ≈ 2.2r）
 * ```
 *
 * - 没有快照（视口刚建、CAD 还没网格）：退到**保守默认值**——按快照自述的
 *   `lengthUnit` 取 50 m 等效半径（`mm` → 50000，`m` → 50，其它 → 50），
 *   保证"视口里先有个能用的太阳"而不是一片没有阴影的模型；
 * - `onSceneMeshChange` 到达时重读快照并重定阴影相机——模型长大/换单位后
 *   不会留下"阴影只覆盖旧范围"的陈旧相机。
 *
 * 坐标单位不做换算：快照与 three 世界坐标同单位（cad3d 是 `mm`），阴影相机
 * 与光源距离都用世界单位。
 *
 * ## 生命周期
 *
 * `build()` 建组并登记资源进 `context.ownership`；`dispose()` 摘组、退订、
 * 逐个 `ownership.release()`（release 会 dispose 并从宿主兜底表里摘掉，
 * 避免宿主再释放一次），因此重复调用安全。
 *
 * ## 与状态的关系
 *
 * 状态（`viewer-state.js`）是唯一输入；provider 只**订阅**它。日期/经纬度/
 * 真北变化 → 重建轨迹几何；时刻变化 → 只更新光的方向与太阳球位置；
 * 阴影/轨迹开关 → 改 `castShadow` / `visible`。每次更新都 `requestRender()`，
 * 视口是**按需渲染**的，不主动画帧。
 */

import * as THREE from 'three'

import { solarPosition } from '@building-in-one/bio-solar'
import { directionFromAltAz, sunPathSamples } from '@building-in-one/bio-solar'
import {
  stateDateInput,
  stateInstantUtcMs,
  stateSunlightInput,
} from './viewer-state.js'

/** provider id（视口诊断/验收按它确认日照内容已注册）。 */
export const SUNLIGHT_SCENE_PROVIDER_ID = 'bio-plugin-sunlight.scene'

/** 根组名：测试与真机验收按 `scene.getObjectByName()` 找它。 */
export const SUNLIGHT_GROUP_NAME = 'bio-plugin-sunlight'

/** 太阳轨迹子组名（含 LineSegments 与太阳小球）。 */
export const SUN_PATH_GROUP_NAME = 'bio-plugin-sunlight.sun-path'

/** 方向光 / 目标 / 太阳小球的对象名（稳定钩子，供验收脚本读取）。 */
export const SUNLIGHT_LIGHT_NAME = 'bio-plugin-sunlight.sun-light'
export const SUNLIGHT_TARGET_NAME = 'bio-plugin-sunlight.sun-target'
export const SUNLIGHT_PATH_LINE_NAME = 'bio-plugin-sunlight.sun-path-line'
export const SUNLIGHT_SUN_MESH_NAME = 'bio-plugin-sunlight.sun-marker'

/** 轨迹采样步长（分钟）：10 min × 145 点，画一条 24 h 的闭合弧。 */
export const SUN_PATH_STEP_MINUTES = 10

/**
 * 无快照时的保守半径（世界单位）。按 `SceneMeshSnapshot.lengthUnit` 选择：
 * 常见 CAD 视口是 `mm`，50 m 对单体/小群体块都够用；不认识单位时按米处理。
 */
const FALLBACK_RADIUS_BY_UNIT = Object.freeze({ mm: 50000, cm: 5000, m: 50, km: 0.05 })

/** 太阳小球在"单位方向球"里的半径比例（世界半径 = 比例 × 轨迹球半径）。 */
const SUN_MARKER_RADIUS_RATIO = 0.02

/** 轨迹球半径 = 模型包围球半径 × 该系数（让弧线绕在模型外侧）。 */
const PATH_SPHERE_RADIUS_RATIO = 1.35

/** 方向光到模型中心的距离系数：足够远以保证近平面在场景之外。 */
const LIGHT_DISTANCE_RATIO = 2.2

/**
 * 从只读三角网格快照求世界包围盒（不依赖 three 的 Box3，纯数据）。
 *
 * 返回 `null` 表示"没有可用几何"：空快照、没有 mesh、或所有坐标都不是有限数。
 * `note` 原样带出，供诊断面板说明"遮挡体集合不完整"。
 *
 * @param {{ lengthUnit?: string, meshes?: readonly {positions?: Float32Array}[], note?: string } | null} snapshot
 * @returns {{ center:[number,number,number], radius:number, size:[number,number,number], vertexCount:number, lengthUnit:string, note:string|undefined } | null}
 */
export function sceneMeshBounds(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object') return null
  const meshes = Array.isArray(snapshot.meshes) ? snapshot.meshes : []
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let vertexCount = 0
  for (const mesh of meshes) {
    const positions = mesh?.positions
    if (positions === undefined || positions === null || positions.length < 3) continue
    for (let index = 0; index + 2 < positions.length; index += 3) {
      const x = positions[index]
      const y = positions[index + 1]
      const z = positions[index + 2]
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
      vertexCount += 1
    }
  }
  if (vertexCount === 0) return null
  const size = [maxX - minX, maxY - minY, maxZ - minZ]
  const radius = Math.max(Math.hypot(size[0], size[1], size[2]) / 2, 1e-6)
  return {
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    radius,
    size,
    vertexCount,
    lengthUnit: typeof snapshot.lengthUnit === 'string' ? snapshot.lengthUnit : 'unknown',
    note: typeof snapshot.note === 'string' ? snapshot.note : undefined,
  }
}

/** 无快照时的保守半径（见文件头）。 */
export function fallbackRadiusForUnit(lengthUnit) {
  if (typeof lengthUnit === 'string' && lengthUnit in FALLBACK_RADIUS_BY_UNIT) {
    return FALLBACK_RADIUS_BY_UNIT[lengthUnit]
  }
  return FALLBACK_RADIUS_BY_UNIT.m
}

function assertFiniteVector(value, name) {
  if (!Array.isArray(value) || value.length !== 3 || value.some((item) => !Number.isFinite(item))) {
    throw new TypeError(`${name} 必须是三个有限数。`)
  }
  return value
}

/**
 * 创建日照场景 provider。
 *
 * @param {{
 *   state: ReturnType<typeof import('./viewer-state.js').createViewerState>,
 *   viewport?: {
 *     sceneMesh?: () => object|null,
 *     onSceneMeshChange?: (listener: (change: object) => void) => () => void,
 *   } | null,
 *   id?: string,
 *   stepMinutes?: number,
 *   defaultLengthUnit?: string,
 * }} options
 */
export function createSunlightSceneProvider(options) {
  const state = options?.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError('createSunlightSceneProvider 需要 viewer-state 实例。')
  }
  const id = options.id ?? SUNLIGHT_SCENE_PROVIDER_ID
  const stepMinutes = options.stepMinutes ?? SUN_PATH_STEP_MINUTES
  const viewport = options.viewport ?? null
  const defaultLengthUnit = options.defaultLengthUnit ?? 'mm'

  let scene = null
  let ownership = null
  let requestRender = () => {}
  let built = false
  let disposed = false

  let group = null
  let pathGroup = null
  let light = null
  let lightTarget = null
  let pathLine = null
  let pathGeometry = null
  let pathMaterial = null
  let sunMesh = null
  let sunGeometry = null
  let sunMaterial = null
  let offState = null
  let offSceneMesh = null

  /** 当前布局（世界单位）。`bounds` 为 `null` 表示用的是保守默认值。 */
  let bounds = null
  let layout = { center: [0, 0, 0], radius: fallbackRadiusForUnit(defaultLengthUnit) }

  /** 最近一次太阳位置（供更新光方向；避免两次重复计算）。 */
  let lastSun = null
  /** 轨迹几何的"重建键"：日期/经纬度/真北/步长任一变化才重建。 */
  let pathKey = null

  function currentPosition(stateSnapshot) {
    return solarPosition({
      ...stateSunlightInput(stateSnapshot),
      date: stateInstantUtcMs(stateSnapshot),
      timeZoneOffsetMinutes: stateSnapshot.timeZoneOffsetMinutes,
    })
  }

  function currentPathKey(stateSnapshot) {
    return [
      stateSnapshot.year,
      stateSnapshot.month,
      stateSnapshot.day,
      stateSnapshot.latitude,
      stateSnapshot.longitude,
      stateSnapshot.trueNorthDeg,
      stepMinutes,
    ].join('|')
  }

  function retuneLayout() {
    const radius = bounds === null ? layout.radius : bounds.radius
    const center = bounds === null ? [0, 0, 0] : bounds.center
    layout = { center, radius }
    if (pathGroup !== null) {
      pathGroup.position.set(center[0], center[1], center[2])
      pathGroup.scale.setScalar(Math.max(radius * PATH_SPHERE_RADIUS_RATIO, 1e-3))
    }
    applyShadowCamera()
  }

  function applyShadowCamera() {
    if (light === null) return
    const radius = layout.radius
    const distance = radius * LIGHT_DISTANCE_RATIO + 1
    const extent = Math.max(radius * 1.15, 1e-3)
    const camera = light.shadow.camera
    camera.left = -extent
    camera.right = extent
    camera.top = extent
    camera.bottom = -extent
    // 近/远平面沿光方向把包围球包住；`distance` 把光放在球外，所以近平面
    // 一定 > 0（three 对 near ≤ 0 的正交阴影会静默失效）。
    camera.near = Math.max(distance - radius * 1.6, radius * 0.01, 1e-3)
    camera.far = distance + radius * 1.6
    camera.updateProjectionMatrix()
    light.userData.shadowDistance = distance
  }

  function updateLight(sun) {
    if (light === null || sun === null) return
    const distance = layout.radius * LIGHT_DISTANCE_RATIO + 1
    const direction = directionFromAltAz(sun.altitude, sun.modelAzimuth)
    const [cx, cy, cz] = layout.center
    light.position.set(
      cx + direction[0] * distance,
      cy + direction[1] * distance,
      cz + direction[2] * distance,
    )
    if (lightTarget !== null) lightTarget.position.set(cx, cy, cz)
    // 太阳在地平线以下时不投影/不发光：否则夜里会从地下"打光"。
    light.visible = sun.altitude > 0
    light.userData.altitude = sun.altitude
    light.userData.azimuth = sun.azimuth
    if (sunMesh !== null) {
      sunMesh.position.set(direction[0], direction[1], direction[2])
      sunMesh.visible = sun.altitude > 0
    }
  }

  function buildPathLine(stateSnapshot) {
    if (pathGroup === null) return
    const samples = sunPathSamples({
      ...stateSunlightInput(stateSnapshot),
      date: stateDateInput(stateSnapshot),
      stepMinutes,
    })
    const segmentCount = samples.length - 1
    const positions = new Float32Array(segmentCount * 2 * 3)
    const colors = new Float32Array(segmentCount * 2 * 3)
    // 地平线以上暖色、以下冷色：夜间那半圈仍画出来（用户要看得到"太阳在哪
    // 地平线下"），但明显更暗，不与白天的弧线混淆。
    const above = [1, 0.76, 0.28]
    const below = [0.29, 0.36, 0.43]
    for (let index = 0; index < segmentCount; index += 1) {
      const from = samples[index]
      const to = samples[index + 1]
      const fromAbove = from.altitude > 0
      const toAbove = to.altitude > 0
      const fromColor = fromAbove ? above : below
      const toColor = toAbove ? above : below
      const offset = index * 6
      positions[offset] = from.direction[0]
      positions[offset + 1] = from.direction[1]
      positions[offset + 2] = from.direction[2]
      positions[offset + 3] = to.direction[0]
      positions[offset + 4] = to.direction[1]
      positions[offset + 5] = to.direction[2]
      colors[offset] = fromColor[0]
      colors[offset + 1] = fromColor[1]
      colors[offset + 2] = fromColor[2]
      colors[offset + 3] = toColor[0]
      colors[offset + 4] = toColor[1]
      colors[offset + 5] = toColor[2]
    }
    if (pathLine !== null && pathGeometry !== null) {
      pathGroup.remove(pathLine)
      if (ownership !== null) ownership.release(pathGeometry)
      pathGeometry = null
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    if (pathMaterial === null) {
      pathMaterial = new THREE.LineBasicMaterial({ vertexColors: true })
      if (ownership !== null) ownership.add(pathMaterial, 'sunlight-path-material')
    }
    pathGeometry = geometry
    if (ownership !== null) ownership.add(geometry, 'sunlight-path-geometry')
    pathLine = new THREE.LineSegments(geometry, pathMaterial)
    pathLine.name = SUNLIGHT_PATH_LINE_NAME
    pathLine.userData.sampleCount = samples.length
    pathLine.userData.stepMinutes = stepMinutes
    pathGroup.add(pathLine)
    pathKey = currentPathKey(stateSnapshot)
  }

  /** 时刻/日期/开关变化后的统一刷新：轨迹按需重建，光与小球每次更新。 */
  function refresh() {
    if (!built || disposed) return
    const stateSnapshot = state.get()
    if (pathGroup !== null) {
      // 无模型时场景里只有默认网格：按 fallback 半径画的轨迹落在默认相机视野外，
      // 画出来也看不见，还会让用户以为"轨迹坏了"。有模型后按模型包围盒定尺度。
      pathGroup.visible = stateSnapshot.pathVisible && bounds !== null
    }
    if (light !== null) light.castShadow = stateSnapshot.shadowEnabled
    const key = currentPathKey(stateSnapshot)
    if (pathKey !== key) buildPathLine(stateSnapshot)
    lastSun = currentPosition(stateSnapshot)
    updateLight(lastSun)
    requestRender()
  }

  function handleStateChange() {
    refresh()
  }

  function handleSceneMeshChange() {
    if (!built || disposed) return
    bounds = readBounds()
    retuneLayout()
    refresh()
  }

  function readBounds() {
    if (viewport === null || typeof viewport.sceneMesh !== 'function') return null
    try {
      return sceneMeshBounds(viewport.sceneMesh())
    } catch (error) {
      console.error('[bio-plugin-sunlight] 读取场景网格快照失败', error)
      return null
    }
  }

  const provider = {
    id,
    build(context) {
      if (built) throw new Error('日照场景 provider 已经 build 过；请先 dispose 再重建。')
      if (context === null || typeof context !== 'object') {
        throw new TypeError('SceneProviderContext 缺失。')
      }
      const targetScene = context.scene
      if (targetScene === null || typeof targetScene !== 'object' || typeof targetScene.add !== 'function') {
        throw new TypeError('日照场景 provider 需要 three 场景（context.scene.add 不存在）。')
      }
      scene = targetScene
      ownership = context.ownership ?? null
      requestRender = typeof context.requestRender === 'function' ? context.requestRender : () => {}

      const initialBounds = readBounds()
      bounds = initialBounds
      layout = {
        center: initialBounds === null ? [0, 0, 0] : initialBounds.center,
        radius:
          initialBounds === null
            ? fallbackRadiusForUnit(context.units?.length ?? defaultLengthUnit)
            : initialBounds.radius,
      }

      group = new THREE.Group()
      group.name = SUNLIGHT_GROUP_NAME

      // DirectionalLight 的 target 必须在场景图里，否则 matrixWorld 不会更新，
      // 方向光就会永远照向世界原点。
      lightTarget = new THREE.Object3D()
      lightTarget.name = SUNLIGHT_TARGET_NAME
      light = new THREE.DirectionalLight(0xfff1dc, 2.2)
      light.name = SUNLIGHT_LIGHT_NAME
      light.castShadow = true
      light.shadow.mapSize.set(2048, 2048)
      light.shadow.bias = -0.0005
      light.shadow.normalBias = 0.02
      light.userData = { providerId: id }
      light.target = lightTarget
      if (ownership !== null) ownership.add(light, 'sunlight-light')
      group.add(light)
      group.add(lightTarget)

      pathGroup = new THREE.Group()
      pathGroup.name = SUN_PATH_GROUP_NAME
      pathGroup.position.set(layout.center[0], layout.center[1], layout.center[2])
      pathGroup.scale.setScalar(Math.max(layout.radius * PATH_SPHERE_RADIUS_RATIO, 1e-3))
      group.add(pathGroup)

      // 单位球 + 缩放：模型包围盒变化时只改 scale，不必重建几何/材质。
      sunGeometry = new THREE.SphereGeometry(1, 20, 14)
      sunMaterial = new THREE.MeshBasicMaterial({ color: 0xffd75e })
      sunMesh = new THREE.Mesh(sunGeometry, sunMaterial)
      sunMesh.name = SUNLIGHT_SUN_MESH_NAME
      sunMesh.scale.setScalar(SUN_MARKER_RADIUS_RATIO)
      if (ownership !== null) {
        ownership.add(sunGeometry, 'sunlight-sun-geometry')
        ownership.add(sunMaterial, 'sunlight-sun-material')
      }
      pathGroup.add(sunMesh)

      scene.add(group)
      built = true
      applyShadowCamera()

      const stateSnapshot = state.get()
      pathGroup.visible = stateSnapshot.pathVisible
      light.castShadow = stateSnapshot.shadowEnabled
      buildPathLine(stateSnapshot)
      lastSun = currentPosition(stateSnapshot)
      updateLight(lastSun)
      requestRender()

      offState = state.subscribe(handleStateChange)
      if (viewport !== null && typeof viewport.onSceneMeshChange === 'function') {
        offSceneMesh = viewport.onSceneMeshChange(handleSceneMeshChange)
      }
    },
    /** 场景变更（宿主广播）不改变太阳几何；保留方法以符合契约的可选形态。 */
    update() {
      // 模型变更由 `viewport.onSceneMeshChange` 通知（M0 快照），这里不做重复重建。
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (typeof offState === 'function') offState()
      if (typeof offSceneMesh === 'function') offSceneMesh()
      offState = null
      offSceneMesh = null
      if (scene !== null && group !== null) scene.remove(group)
      const release = (resource) => {
        if (resource === null || resource === undefined || ownership === null) return
        ownership.release(resource)
      }
      release(pathMaterial)
      release(pathGeometry)
      release(sunMaterial)
      release(sunGeometry)
      release(light)
      pathMaterial = null
      pathGeometry = null
      sunMaterial = null
      sunGeometry = null
      pathLine = null
      sunMesh = null
      lightTarget = null
      light = null
      pathGroup = null
      group = null
      scene = null
      ownership = null
      built = false
      pathKey = null
      lastSun = null
    },
    /** 诊断：当前布局与快照来源（验收脚本/测试读它，不猜内部字段）。 */
    stats() {
      return {
        id,
        built,
        bounds:
          bounds === null
            ? null
            : {
                center: [...bounds.center],
                radius: bounds.radius,
                vertexCount: bounds.vertexCount,
                lengthUnit: bounds.lengthUnit,
                note: bounds.note,
              },
        radius: layout.radius,
        pathSampleCount: pathLine?.userData?.sampleCount ?? 0,
        lastSun,
        // 光线/阴影/轨迹的运行态：真机验收（Playwright）靠这几个字段断言
        // "拖滑块后光真的动了、castShadow 真的开"，而不是靠截图肉眼看。
        light:
          light === null
            ? null
            : {
                visible: light.visible === true,
                castShadow: light.castShadow === true,
                intensity: light.intensity,
                position: [light.position.x, light.position.y, light.position.z],
              },
        shadowCamera:
          light?.shadow?.camera === undefined || light?.shadow?.camera === null
            ? null
            : {
                left: light.shadow.camera.left,
                right: light.shadow.camera.right,
                top: light.shadow.camera.top,
                bottom: light.shadow.camera.bottom,
                near: light.shadow.camera.near,
                far: light.shadow.camera.far,
              },
        sunMesh:
          sunMesh === null
            ? null
            : {
                visible: sunMesh.visible === true,
                position: [sunMesh.position.x, sunMesh.position.y, sunMesh.position.z],
              },
        pathVisible: pathGroup === null ? null : pathGroup.visible !== false,
        pathHiddenReason:
          bounds !== null
            ? null
            : '场景里还没有模型：太阳轨迹按 fallback 尺度会落在默认相机视野外，加载模型后恢复显示',
      }
    },
  }
  return provider
}

/** 把世界方向向量转成 three 的 `Vector3`（调试/测试用，避免测试自己复制换算）。 */
export function directionToVector3(direction) {
  const [x, y, z] = assertFiniteVector(direction, 'direction')
  return new THREE.Vector3(x, y, z)
}
