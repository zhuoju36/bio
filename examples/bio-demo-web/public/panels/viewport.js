/**
 * 结构视口面板（主屏槽位）。
 *
 * 这是**插件贡献的面板**：它只知道"我有 three.js 场景、我要画构件与变形"，
 * 对外壳一无所知；外壳也只知道它是个面板。
 */
import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'

import { store } from '../store.js'

const MATERIAL = {
  column: new THREE.MeshStandardMaterial({ color: 0x7aa2c8, metalness: 0.15, roughness: 0.65 }),
  beam: new THREE.MeshStandardMaterial({ color: 0x8fb8d8, metalness: 0.15, roughness: 0.6 }),
  selected: new THREE.MeshStandardMaterial({ color: 0x4cc2ff, metalness: 0.2, roughness: 0.4 }),
  ghost: new THREE.MeshStandardMaterial({
    color: 0x2c3947,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
  }),
  deformed: new THREE.LineBasicMaterial({
    color: 0xffb454,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  }),
  restraint: new THREE.MeshStandardMaterial({ color: 0x5f6b78, metalness: 0.1, roughness: 0.9 }),
}

function vec(values) {
  return new THREE.Vector3(values[0], values[1], values[2])
}

/** 由构件轴向与宽度方向构造正交基。 */
function memberBasis(from, to, widthDir) {
  const axis = new THREE.Vector3().subVectors(to, from).normalize()
  const width = vec(widthDir).normalize()
  width.addScaledVector(axis, -width.dot(axis))
  if (width.lengthSq() < 1e-9) width.set(0, 1, 0)
  width.normalize()
  const height = new THREE.Vector3().crossVectors(axis, width).normalize()
  return { axis, width, height }
}

function buildMemberMesh(member, material) {
  const from = vec(member.from)
  const to = vec(member.to)
  const length = from.distanceTo(to)
  const { axis, width, height } = memberBasis(from, to, member.bDir)
  const geometry = new THREE.BoxGeometry(length, member.b || 0.3, member.h || 0.5)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.copy(from).addScaledVector(axis, length / 2)
  mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(axis, width, height))
  mesh.userData.memberId = member.id
  return mesh
}

/** 三次 Hermite：用端部转角画出真实弯曲形状。 */
function hermiteCurve(from, to, m0, m1, samples = 20) {
  const points = []
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    const t2 = t * t
    const t3 = t2 * t
    const h00 = 2 * t3 - 3 * t2 + 1
    const h10 = t3 - 2 * t2 + t
    const h01 = -2 * t3 + 3 * t2
    const h11 = t3 - t2
    points.push(
      new THREE.Vector3(
        h00 * from.x + h10 * m0.x + h01 * to.x + h11 * m1.x,
        h00 * from.y + h10 * m0.y + h01 * to.y + h11 * m1.y,
        h00 * from.z + h10 * m0.z + h01 * to.z + h11 * m1.z,
      ),
    )
  }
  return points
}

export const viewportPanel = {
  id: 'struct-viewport',
  title: '结构视口',
  slot: 'main',
  order: 10,
  icon: '◫',
  mount(container, context) {
    const wrapper = document.createElement('div')
    wrapper.className = 'bio-viewport'
    wrapper.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;'
    container.append(wrapper)

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    wrapper.append(renderer.domElement)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x10151c)
    // 平台约定 Z 轴向上，而 three.js / OrbitControls 默认 Y 轴向上——
    // 必须显式指定 up，否则模型看起来是"躺着"的
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500)
    camera.up.set(0, 0, 1)
    camera.position.set(13, -10, 9)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(3, 0, 2)
    controls.enableDamping = true
    controls.dampingFactor = 0.08

    // 半球光默认沿 Y 轴取"天空/地面"方向，Z-up 下会把顶面照成黑的；
    // 改用环境光 + 两盏方向光，方向显式按 Z-up 摆放
    scene.add(new THREE.AmbientLight(0xbfd8ff, 1.35))
    const key = new THREE.DirectionalLight(0xffffff, 1.5)
    key.position.set(9, -8, 16)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0x9ec4e8, 0.55)
    fill.position.set(-12, 10, 6)
    scene.add(fill)

    // GridHelper 默认在 XZ 平面（Y-up）；转到 XY 平面以配合 Z-up
    const grid = new THREE.GridHelper(30, 30, 0x26313d, 0x1a222c)
    grid.rotation.x = Math.PI / 2
    scene.add(grid)

    const groups = {
      members: new THREE.Group(),
      ghost: new THREE.Group(),
      deformed: new THREE.Group(),
      restraints: new THREE.Group(),
    }
    for (const group of Object.values(groups)) scene.add(group)

    const legend = document.createElement('div')
    legend.style.cssText =
      'position:absolute;left:12px;top:12px;display:flex;gap:6px;align-items:center;' +
      'padding:5px 9px;border-radius:4px;background:rgba(13,18,24,.82);' +
      'border:1px solid #26313d;color:#7d8b9a;font-size:11px;'
    wrapper.append(legend)

    let pickables = []
    let frameId = 0
    let disposed = false

    const clearGroup = (group) => {
      for (const child of [...group.children]) {
        group.remove(child)
        child.geometry?.dispose()
      }
    }

    const nodeOf = (id) => store.geometry?.nodes.find((n) => n.id === id)

    const deformedPoint = (node, displacements, dofs, factor) => {
      const base = vec(node.coords)
      if (!displacements || displacements.length === 0) return base
      const offset = (node.id - 1) * dofs
      return new THREE.Vector3(
        base.x + (displacements[offset] ?? 0) * factor,
        base.y + (displacements[offset + 1] ?? 0) * factor,
        base.z + (displacements[offset + 2] ?? 0) * factor,
      )
    }

    const rebuildGeometry = () => {
      clearGroup(groups.members)
      clearGroup(groups.ghost)
      clearGroup(groups.restraints)
      pickables = []
      const geometry = store.geometry
      if (!geometry) return

      for (const member of geometry.members) {
        groups.members.add(buildMemberMesh(member, MATERIAL[member.type] ?? MATERIAL.column))
        groups.ghost.add(buildMemberMesh(member, MATERIAL.ghost))
      }
      pickables = [...groups.members.children]

      for (const restraint of geometry.restraints ?? []) {
        const node = nodeOf(restraint.node)
        if (!node) continue
        const marker = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.6, 4), MATERIAL.restraint)
        marker.position.set(node.coords[0], node.coords[1] - 0.3, node.coords[2])
        marker.rotation.x = Math.PI
        groups.restraints.add(marker)
      }
      // 视角对准模型中心，并按模型尺寸拉开距离
      const xs = geometry.nodes.map((n) => n.coords[0])
      const ys = geometry.nodes.map((n) => n.coords[1])
      const zs = geometry.nodes.map((n) => n.coords[2])
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2
      const cz = (Math.min(...zs) + Math.max(...zs)) / 2
      const extent = Math.max(
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
        Math.max(...zs) - Math.min(...zs),
        3,
      )
      controls.target.set(cx, cy, cz)
      const distance = extent * 2.1
      camera.position.set(cx + distance * 0.75, cy - distance * 0.85, cz + distance * 0.6)
      camera.updateProjectionMatrix()
      controls.update()
    }

    const rebuildDeformation = () => {
      clearGroup(groups.deformed)
      const caseResult = store.activeCase()
      const geometry = store.geometry
      if (!caseResult || !geometry) return
      const dofs = store.solution.dofs
      const scale = store.scale

      const rotationAt = (node) => {
        const offset = (node.id - 1) * dofs
        return new THREE.Vector3(
          caseResult.displacements[offset + 3] ?? 0,
          caseResult.displacements[offset + 4] ?? 0,
          caseResult.displacements[offset + 5] ?? 0,
        )
      }

      for (const member of geometry.members) {
        const n0 = nodeOf(member.nodeIds[0])
        const n1 = nodeOf(member.nodeIds[1])
        if (!n0 || !n1) continue
        const p0 = deformedPoint(n0, caseResult.displacements, dofs, scale)
        const p1 = deformedPoint(n1, caseResult.displacements, dofs, scale)
        const length = new THREE.Vector3(...n0.coords).distanceTo(new THREE.Vector3(...n1.coords))
        const m0 = rotationAt(n0).multiplyScalar(length * scale)
        const m1 = rotationAt(n1).multiplyScalar(length * scale)
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(hermiteCurve(p0, p1, m0, m1)),
          MATERIAL.deformed,
        )
        line.renderOrder = 999
        groups.deformed.add(line)
      }
    }

    const renderSelection = () => {
      for (const mesh of pickables) {
        const member = store.geometry?.members.find((m) => m.id === mesh.userData.memberId)
        mesh.material =
          mesh.userData.memberId === store.selection
            ? MATERIAL.selected
            : (MATERIAL[member?.type] ?? MATERIAL.column)
      }
    }

    const renderLegend = () => {
      legend.innerHTML =
        '<span style="width:10px;height:10px;border-radius:2px;background:#7aa2c8;display:inline-block"></span>'
        + '原始构架 '
        + '<span style="width:10px;height:10px;border-radius:2px;background:#ffb454;display:inline-block;margin-left:6px"></span>'
        + `变形后（放大 <b style="color:#d8e2ec">${store.scale}×</b>）`
    }

    const sync = () => {
      rebuildGeometry()
      rebuildDeformation()
      renderSelection()
      renderLegend()
      groups.ghost.visible = store.showUndeformed
    }

    const resize = () => {
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }

    const observer = new ResizeObserver(resize)
    observer.observe(wrapper)

    const animate = () => {
      if (disposed) return
      frameId = requestAnimationFrame(animate)
      controls.update()
      renderer.render(scene, camera)
    }

    // 拾取
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    let pointerDown = null
    const onPointerDown = (event) => {
      pointerDown = { x: event.clientX, y: event.clientY }
    }
    const onPointerUp = (event) => {
      if (!pointerDown) return
      const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y)
      pointerDown = null
      if (moved > 4) return
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(pickables, false)
      if (hits.length > 0) store.select(hits[0].object.userData.memberId)
    }
    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    renderer.domElement.addEventListener('pointerup', onPointerUp)

    let lastGeometry = null
    let lastSolution = null
    const unsubscribe = store.subscribe((state) => {
      // 几何或结果换了 → 整体重建；否则只是选择/倍数变化 → 轻量重绘
      if (state.geometry !== lastGeometry || state.solution !== lastSolution) {
        lastGeometry = state.geometry
        lastSolution = state.solution
        sync()
      } else {
        renderSelection()
        renderLegend()
        rebuildDeformation()
      }
    })

    resize()
    animate()
    sync()

    // 首次进入时同步一次数据（外壳可能在数据到达前就挂载了面板）
    void context

    return () => {
      disposed = true
      cancelAnimationFrame(frameId)
      observer.disconnect()
      unsubscribe()
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      controls.dispose()
      clearGroup(groups.members)
      clearGroup(groups.ghost)
      clearGroup(groups.deformed)
      clearGroup(groups.restraints)
      renderer.dispose()
      wrapper.remove()
    }
  },
}
