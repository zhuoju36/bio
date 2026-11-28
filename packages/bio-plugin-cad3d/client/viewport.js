/**
 * 三维 CAD 的**主屏视口**（three.js）。
 *
 * - Z 向上（平台坐标约定，与结构视口一致）；透视相机 + OrbitControls；
 * - 深色背景 + XY 平面网格 + 环境光/方向光；
 * - 只画会话里**内核返回的网格**：没有网格就空网格背景，不在客户端造几何；
 * - 内核未就绪时左上角说明原因（服务端原文），命令由功能区禁用；
 * - 按需渲染：OrbitControls `change`、尺寸变化、会话更新才画一帧。
 *
 * 面板与命令/状态项分开：这里不 fetch、不 import 会话实现，只订阅快照。
 */

import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'

/** 多个实体的区分色（线性 RGB；与深色背景对比足够，不依赖设计 token）。 */
const BODY_COLORS = [0x4cc2ff, 0xffb454, 0x7ee787, 0xff7b72, 0xb392f0, 0x58d6c3]

/** 空场景的默认相机（与 fit 的复位口径一致）。 */
const DEFAULT_CAMERA = Object.freeze({ position: [5.5, -5.5, 4.5], target: [0, 0, 0.5] })

/**
 * 造主屏面板。
 *
 * @param {object} session `createSolidSession` 的返回值（subscribe/getState）
 * @param {{ onViewChange?: (view: object|null) => void }} [options]
 * @returns {{id:string,title:string,slot:string,order:number,icon:string,mount:(container:HTMLElement)=>()=>void}}
 */
export function createSolidViewportPanel(session, options = {}) {
  return {
    id: 'bio-plugin-cad3d.viewport',
    title: '三维视图',
    slot: 'main',
    order: 20,
    icon: '◈',
    mount(container) {
      const doc = container.ownerDocument ?? globalThis.document

      const root = doc.createElement('div')
      root.className = 'bio-cad3d-viewport'
      root.setAttribute('data-role', 'cad3d-viewport')
      container.append(root)

      const notice = doc.createElement('div')
      notice.className = 'bio-cad3d-notice'
      notice.setAttribute('data-role', 'cad3d-notice')
      notice.setAttribute('role', 'status')
      root.append(notice)

      const hud = doc.createElement('div')
      hud.className = 'bio-cad3d-hud'
      hud.textContent = 'Z 向上 · 左键旋转 / 右键平移 / 滚轮缩放'
      root.append(hud)

      let renderer
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true })
      } catch (error) {
        notice.hidden = false
        notice.textContent = `无法创建三维画布：${
          error instanceof Error ? error.message : String(error)
        }`
        const disposeNoop = session.subscribe(() => {})
        options.onViewChange?.(null)
        return () => {
          disposeNoop()
          root.remove()
          options.onViewChange?.(null)
        }
      }

      renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2))
      renderer.domElement.className = 'bio-cad3d-canvas'
      renderer.domElement.tabIndex = 0
      root.append(renderer.domElement)

      const scene = new THREE.Scene()
      scene.background = new THREE.Color(0x0b1015)
      renderer.setClearColor(0x0b1015, 1)

      // 平台坐标约定 Z 向上；three.js/OrbitControls 默认 Y 向上，必须显式指定。
      const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500)
      camera.up.set(0, 0, 1)
      camera.position.set(...DEFAULT_CAMERA.position)

      const controls = new OrbitControls(camera, renderer.domElement)
      controls.enableDamping = false
      controls.screenSpacePanning = true
      controls.zoomSpeed = 0.9
      controls.target.set(...DEFAULT_CAMERA.target)

      scene.add(new THREE.AmbientLight(0xbfd8ff, 0.95))
      const keyLight = new THREE.DirectionalLight(0xffffff, 2)
      keyLight.position.set(6, -8, 12)
      const fillLight = new THREE.DirectionalLight(0x9ec4e8, 0.7)
      fillLight.position.set(-8, 6, 4)
      scene.add(keyLight, keyLight.target, fillLight, fillLight.target)

      // GridHelper 默认在 XZ 平面；绕 X 轴转 90° 后落在 XY 平面（Z 向上）。
      const grid = new THREE.GridHelper(20, 20, 0x35506a, 0x22303c)
      grid.rotation.x = Math.PI / 2
      scene.add(grid)

      /** bodyKey → { object, geometry, material, edgeGeometry, edgeMaterial }。 */
      const entries = new Map()
      const bodiesGroup = new THREE.Group()
      scene.add(bodiesGroup)

      /**
       * 额外包围盒来源（几何对象覆盖层）。
       *
       * 覆盖层自己知道文档在哪、是否为空；视口只把它们返回的 `{min,max}`
       * 并进「适应窗口」，不让 viewport.js 反向依赖 geo 模块。
       */
      const boundsProviders = new Set()

      let disposed = false
      let frame = 0
      const scheduleRender = () => {
        if (disposed || frame !== 0) return
        frame = requestAnimationFrame(() => {
          frame = 0
          if (disposed) return
          renderer.render(scene, camera)
        })
      }
      controls.addEventListener('change', scheduleRender)

      function disposeEntry(entry) {
        bodiesGroup.remove(entry.object)
        entry.geometry.dispose()
        entry.material.dispose()
        entry.edgeGeometry?.dispose()
        entry.edgeMaterial?.dispose()
      }

      function createEntry(body, index) {
        const mesh = body.mesh
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
        if (mesh.normals !== null && mesh.normals !== undefined) {
          geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
        } else {
          geometry.computeVertexNormals()
        }
        if (mesh.indices !== null && mesh.indices !== undefined) {
          geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
        }
        geometry.computeBoundingBox()
        const material = new THREE.MeshStandardMaterial({
          color: BODY_COLORS[index % BODY_COLORS.length],
          metalness: 0.08,
          roughness: 0.55,
          side: THREE.DoubleSide,
        })
        const object = new THREE.Group()
        object.userData.bodyId = body.bodyId
        const meshObject = new THREE.Mesh(geometry, material)
        object.add(meshObject)

        let edgeGeometry = null
        let edgeMaterial = null
        if (mesh.edges !== null && mesh.edges !== undefined && mesh.edges.length >= 6) {
          edgeGeometry = new THREE.BufferGeometry()
          edgeGeometry.setAttribute('position', new THREE.BufferAttribute(mesh.edges, 3))
          edgeMaterial = new THREE.LineBasicMaterial({
            color: 0xcfe9ff,
            transparent: true,
            opacity: 0.45,
          })
          object.add(new THREE.LineSegments(edgeGeometry, edgeMaterial))
        }
        return { object, geometry, material, edgeGeometry, edgeMaterial }
      }

      /** 把会话快照同步成场景对象；只增删差异，不整场重建。 */
      function applySnapshot(snapshot) {
        const ready = snapshot?.kernel?.ready === true
        if (ready) {
          notice.hidden = true
          notice.textContent = ''
        } else {
          notice.hidden = false
          notice.textContent =
            typeof snapshot?.kernel?.message === 'string' && snapshot.kernel.message !== ''
              ? snapshot.kernel.message
              : '三维内核未就绪：视口等待 /api/solid/status。'
        }

        const seen = new Set()
        const bodies = Array.isArray(snapshot?.bodies) ? snapshot.bodies : []
        for (const [index, body] of bodies.entries()) {
          const key = String(body.bodyId)
          seen.add(key)
          if (!entries.has(key)) {
            const entry = createEntry(body, index)
            entries.set(key, entry)
            bodiesGroup.add(entry.object)
          }
        }
        for (const [key, entry] of entries) {
          if (seen.has(key)) continue
          disposeEntry(entry)
          entries.delete(key)
        }
        scheduleRender()
      }

      function fit() {
        const box = new THREE.Box3()
        let hasBounds = false
        for (const entry of entries.values()) {
          const bounds = entry.geometry.boundingBox
          if (bounds === null) continue
          box.union(bounds)
          hasBounds = true
        }
        // 几何对象（点/线/面）的包围盒也参与 fit；覆盖层卸载后 provider 被移除。
        for (const provider of boundsProviders) {
          let bounds = null
          try {
            bounds = provider()
          } catch (error) {
            console.warn('[bio-plugin-cad3d] 包围盒来源失败', error)
          }
          if (bounds === null || bounds === undefined) continue
          if (!Array.isArray(bounds.min) || !Array.isArray(bounds.max)) continue
          const providerBox = new THREE.Box3(
            new THREE.Vector3(...bounds.min),
            new THREE.Vector3(...bounds.max),
          )
          box.union(providerBox)
          hasBounds = true
        }
        if (!hasBounds) {
          camera.position.set(...DEFAULT_CAMERA.position)
          controls.target.set(...DEFAULT_CAMERA.target)
          camera.lookAt(controls.target)
          controls.update()
          scheduleRender()
          return
        }
        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const radius = Math.max(size.length() / 2, 0.5)
        const fov = (camera.fov * Math.PI) / 180
        const distance = (radius / Math.sin(fov / 2)) * 1.35
        // 方向与默认相机一致（右前上方），保证 fit 后仍是熟悉的视角。
        const direction = new THREE.Vector3(0.8, -0.8, 0.65).normalize()
        camera.position.copy(center.clone().add(direction.multiplyScalar(distance)))
        controls.target.copy(center)
        camera.near = Math.max(distance / 1000, 0.01)
        camera.far = Math.max(distance * 100, 10)
        camera.updateProjectionMatrix()
        camera.lookAt(center)
        controls.update()
        scheduleRender()
      }

      function resize() {
        const width = container.clientWidth || root.clientWidth || 800
        const height = container.clientHeight || root.clientHeight || 600
        renderer.setSize(width, height, false)
        camera.aspect = width / Math.max(height, 1)
        camera.updateProjectionMatrix()
        scheduleRender()
      }

      let observer = null
      if (typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(resize)
        observer.observe(container)
      } else {
        globalThis.addEventListener?.('resize', resize)
      }

      const unsubscribe = session.subscribe(applySnapshot)
      applySnapshot(session.getState())
      resize()
      // 首帧之后再量一次：面板刚挂载时容器可能还在做布局。
      requestAnimationFrame(resize)

      const view = {
        fit,
        isMounted: () => true,
        // 几何覆盖层需要的句柄（scene/camera/renderer/DOM/按需渲染）。
        // 只暴露已有对象，不改变视口的渲染/控制逻辑。
        scene,
        camera,
        renderer,
        domElement: renderer.domElement,
        controls,
        requestRender: scheduleRender,
        /**
         * 注册一个额外包围盒来源：`() => ({min:[x,y,z], max:[x,y,z]}) | null`。
         * 返回注销函数。`fit()` 会把所有来源与 body 包围盒合并。
         */
        addBoundsProvider(provider) {
          if (typeof provider !== 'function') return () => {}
          boundsProviders.add(provider)
          return () => {
            boundsProviders.delete(provider)
          }
        },
      }
      options.onViewChange?.(view)

      return () => {
        disposed = true
        if (frame !== 0) cancelAnimationFrame(frame)
        frame = 0
        controls.removeEventListener('change', scheduleRender)
        controls.dispose()
        unsubscribe()
        observer?.disconnect()
        if (observer === null) globalThis.removeEventListener?.('resize', resize)
        for (const entry of entries.values()) disposeEntry(entry)
        entries.clear()
        boundsProviders.clear()
        grid.geometry.dispose()
        grid.material.dispose()
        renderer.dispose()
        root.remove()
        options.onViewChange?.(null)
      }
    },
  }
}
