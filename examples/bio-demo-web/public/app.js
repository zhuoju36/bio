/**
 * 最小可交互 UI（P3.5）。
 *
 * 只负责**画**和**点**：
 *  - 几何来自 `/api/state`；
 *  - 数值来自 `/api/solve`（真实 femrs WASM 求解）。
 *
 * 前端不做任何结构计算，也没有硬编码的假数据。
 */
import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'

// ── 场景 ────────────────────────────────────────────────────────

const viewport = document.getElementById('viewport')
const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
viewport.appendChild(renderer.domElement)

const scene = new THREE.Scene()
scene.background = new THREE.Color(0x10151c)

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500)
camera.position.set(11, 7.5, 12)

const controls = new OrbitControls(camera, renderer.domElement)
controls.target.set(3, 2, 0)
controls.enableDamping = true
controls.dampingFactor = 0.08

scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x20262e, 1.1))
const key = new THREE.DirectionalLight(0xffffff, 1.6)
key.position.set(8, 14, 10)
scene.add(key)

const grid = new THREE.GridHelper(30, 30, 0x26313d, 0x1a222c)
grid.position.y = 0
scene.add(grid)

// ── 材质 ────────────────────────────────────────────────────────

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
  // 变形线必须盖在构件盒体之上：2.5 mm 的位移即使放大 150× 也仍在
  // 0.4 m 厚的柱截面内部，关掉深度测试才看得见
  deformed: new THREE.LineBasicMaterial({
    color: 0xffb454,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  }),
  restraint: new THREE.MeshStandardMaterial({ color: 0x5f6b78, metalness: 0.1, roughness: 0.9 }),
}

// ── 状态 ────────────────────────────────────────────────────────

const params = new URLSearchParams(location.search)

const state = {
  geometry: null,
  solution: null,
  caseName: null,
  scale: Number(params.get('scale') ?? 150),
  selectedId: null,
  showUndeformed: true,
}

const groups = {
  members: new THREE.Group(),
  ghost: new THREE.Group(),
  deformed: new THREE.Group(),
  restraints: new THREE.Group(),
}
for (const group of Object.values(groups)) scene.add(group)

const pickables = []

// ── 工具 ────────────────────────────────────────────────────────

function vec(values) {
  return new THREE.Vector3(values[0], values[1], values[2])
}

function clearGroup(group) {
  for (const child of [...group.children]) {
    group.remove(child)
    child.geometry?.dispose()
  }
}

/** 由构件轴向与宽度方向构造一个正交基，用于摆放有截面尺寸的盒体。 */
function memberBasis(from, to, widthDir) {
  const axis = new THREE.Vector3().subVectors(to, from).normalize()
  let width = vec(widthDir).normalize()
  // 宽度方向必须垂直于轴线，否则基不正交
  width.addScaledVector(axis, -width.dot(axis))
  if (width.lengthSq() < 1e-9) width.set(0, 1, 0)
  width.normalize()
  const height = new THREE.Vector3().crossVectors(axis, width).normalize()
  return { axis, width, height }
}

/** 把构件画成有截面尺寸的盒体——这样"改截面"在视口里是看得见的。 */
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

/** 用三次 Hermite 插值画出构件在两端位移与转角下的变形曲线。 */
function deformedMemberCurve(from, to, m0, m1, samples = 20) {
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

/** 结点位移 → 变形后坐标。 */
function deformedPoint(node, displacements, dofs, factor) {
  const base = vec(node.coords)
  if (!displacements || displacements.length === 0) return base
  const offset = (node.id - 1) * dofs
  return base.set(
    base.x + (displacements[offset] ?? 0) * factor,
    base.y + (displacements[offset + 1] ?? 0) * factor,
    base.z + (displacements[offset + 2] ?? 0) * factor,
  )
}

// ── 场景构建 ────────────────────────────────────────────────────

function buildScene(geometry) {
  state.geometry = geometry
  clearGroup(groups.members)
  clearGroup(groups.ghost)
  clearGroup(groups.deformed)
  clearGroup(groups.restraints)
  pickables.length = 0

  for (const member of geometry.members) {
    const mesh = buildMemberMesh(member, MATERIAL[member.type] ?? MATERIAL.column)
    groups.members.add(mesh)
    pickables.push(mesh)

    const ghost = buildMemberMesh(member, MATERIAL.ghost)
    groups.ghost.add(ghost)
  }

  for (const restraint of geometry.restraints ?? []) {
    const node = geometry.nodes.find((n) => n.id === restraint.node)
    if (!node) continue
    const marker = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.6, 4), MATERIAL.restraint)
    marker.position.set(node.coords[0], node.coords[1] - 0.3, node.coords[2])
    marker.rotation.x = Math.PI
    groups.restraints.add(marker)
  }

  renderMemberList()
  updateGhostVisibility()
  updateDeformation()
}

/** 重画变形后的构架。 */
function updateDeformation() {
  clearGroup(groups.deformed)
  const solution = state.solution
  const geometry = state.geometry
  if (!solution || !geometry) return

  const caseResult = solution.cases.find((c) => c.name === state.caseName)
  if (!caseResult) return

  const displacementAt = (node) => {
    const offset = (node.id - 1) * solution.dofs
    return new THREE.Vector3(
      caseResult.displacements[offset] ?? 0,
      caseResult.displacements[offset + 1] ?? 0,
      caseResult.displacements[offset + 2] ?? 0,
    )
  }
  const rotationAt = (node) => {
    const offset = (node.id - 1) * solution.dofs
    return new THREE.Vector3(
      caseResult.displacements[offset + 3] ?? 0,
      caseResult.displacements[offset + 4] ?? 0,
      caseResult.displacements[offset + 5] ?? 0,
    )
  }

  for (const member of geometry.members) {
    const nodes = memberNodes(member)
    if (nodes.length < 2) continue
    const [n0, n1] = nodes
    const p0 = deformedPoint(n0, caseResult.displacements, solution.dofs, state.scale)
    const p1 = deformedPoint(n1, caseResult.displacements, solution.dofs, state.scale)
    // 端部转角 → 切线方向（乘构件长度，量纲与坐标一致）
    const length = new THREE.Vector3(...n0.coords).distanceTo(new THREE.Vector3(...n1.coords))
    const m0 = rotationAt(n0).multiplyScalar(length * state.scale)
    const m1 = rotationAt(n1).multiplyScalar(length * state.scale)

    const curve = deformedMemberCurve(p0, p1, m0, m1)
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve), MATERIAL.deformed)
    line.renderOrder = 999
    groups.deformed.add(line)
  }

  updateResultPanel()
}

/** 构件的两个端点结点对象。 */
function memberNodes(member) {
  const geometry = state.geometry
  return member.nodeIds
    .map((id) => geometry.nodes.find((n) => n.id === id))
    .filter(Boolean)
}

function updateGhostVisibility() {
  groups.ghost.visible = state.showUndeformed
}

function updateSelection() {
  for (const mesh of pickables) {
    const selected = mesh.userData.memberId === state.selectedId
    mesh.material = selected ? MATERIAL.selected : MATERIAL[mesh.userData.kind] ?? MATERIAL.column
  }
  // 统一按类型重设非选中项
  for (const mesh of pickables) {
    if (mesh.userData.memberId === state.selectedId) continue
    const member = state.geometry.members.find((m) => m.id === mesh.userData.memberId)
    mesh.material = MATERIAL[member?.type] ?? MATERIAL.column
  }

  const panel = document.getElementById('selection')
  const member = state.geometry.members.find((m) => m.id === state.selectedId)
  if (!member) {
    panel.className = 'panel muted'
    panel.textContent = '点击左侧列表或视口中的构件'
    return
  }
  panel.className = 'panel'
  panel.innerHTML = `
    <dl>
      <dt>构件</dt><dd>${member.id}</dd>
      <dt>类型</dt><dd>${member.type}</dd>
      <dt>截面</dt><dd>${member.section || '—'}</dd>
      <dt>材料</dt><dd>${member.material || '—'}</dd>
      <dt>单元</dt><dd>#${member.elementId}</dd>
    </dl>`

  document.getElementById('section-input').value = member.section || ''
}

function renderMemberList() {
  const list = document.getElementById('members')
  list.innerHTML = ''
  for (const member of state.geometry.members) {
    const item = document.createElement('li')
    if (member.id === state.selectedId) item.classList.add('selected')
    item.innerHTML = `<span>构件 ${member.id}</span><span class="kind">${member.type} · ${member.section}</span>`
    item.addEventListener('click', () => {
      state.selectedId = member.id
      renderMemberList()
      updateSelection()
    })
    list.appendChild(item)
  }
}

function renderCaseOptions() {
  const select = document.getElementById('case')
  select.innerHTML = ''
  for (const item of state.solution?.cases ?? []) {
    const option = document.createElement('option')
    option.value = item.name
    option.textContent = item.name
    select.appendChild(option)
  }
  if (state.solution?.cases.length) {
    const wanted = params.get('case')
    const available = state.solution.cases.map((c) => c.name)
    state.caseName = wanted && available.includes(wanted) ? wanted : available[0]
    select.value = state.caseName
  }
}

function updateResultPanel() {
  const panel = document.getElementById('result')
  const solution = state.solution
  if (!solution) {
    panel.textContent = '正在求解…'
    return
  }
  const caseResult = solution.cases.find((c) => c.name === state.caseName)
  if (!caseResult) {
    panel.textContent = '该工况无结果'
    return
  }

  let max = 0
  let maxNode = 0
  for (const value of caseResult.displacements) {
    if (Math.abs(value) > max) {
      max = Math.abs(value)
    }
  }
  const geometry = state.geometry
  for (const node of geometry.nodes) {
    const offset = (node.id - 1) * solution.dofs
    const magnitude = Math.hypot(
      caseResult.displacements[offset] ?? 0,
      caseResult.displacements[offset + 1] ?? 0,
      caseResult.displacements[offset + 2] ?? 0,
    )
    if (magnitude > max) {
      max = magnitude
      maxNode = node.id
    }
  }

  panel.innerHTML = `
    <dl>
      <dt>工况</dt><dd>${state.caseName}</dd>
      <dt>最大位移</dt><dd>${(max * 1000).toFixed(3)} mm${maxNode ? ` @结点${maxNode}` : ''}</dd>
      <dt>结点数</dt><dd>${geometry.nodes.length}</dd>
      <dt>自由度</dt><dd>${geometry.nodes.length * solution.dofs}</dd>
      <dt>耗时</dt><dd>${solution.elapsedMs} ms</dd>
    </dl>`

  const provenance = document.getElementById('provenance')
  const p = solution.provenance
  provenance.className = 'panel'
  provenance.innerHTML = `
    <dl>
      <dt>求解器</dt><dd>${p.solverId} ${p.solverVersion}</dd>
      <dt>输入哈希</dt><dd><code>${p.inputHash}</code></dd>
      <dt>派生规则</dt><dd>${p.derivationFingerprint ?? '—'}</dd>
      <dt>单元类型</dt><dd>${p.elementTypes.join(', ')}</dd>
      <dt>规范</dt><dd>${(p.standards ?? []).join(', ') || '—'}</dd>
    </dl>`
}

// ── 数据流 ──────────────────────────────────────────────────────

async function fetchState() {
  const response = await fetch('/api/state')
  if (!response.ok) throw new Error('读取模型失败')
  const geometry = await response.json()
  // 把构件端点的结点编号也带上，用于变形显示
  geometry.members = geometry.members.map((member, index) => {
    const elementNodes = geometry.nodes.slice(index, index + 2).map((n) => n.id)
    return member
  })
  return geometry
}

async function solve(sections) {
  const response = await fetch('/api/solve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sections }),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    throw new Error(payload.error ?? '求解失败')
  }
  return response.json()
}

async function reload(sections) {
  const geometry = await fetchState()
  state.solution = await solve(sections)
  state.selectedId = null
  buildScene(geometry)
  renderCaseOptions()
  updateDeformation()
  updateSelection()
}

// ── 交互 ────────────────────────────────────────────────────────

document.getElementById('case').addEventListener('change', (event) => {
  state.caseName = event.target.value
  updateDeformation()
})

document.getElementById('scale').addEventListener('input', (event) => {
  state.scale = Number(event.target.value)
  document.getElementById('scale-value').textContent = `${state.scale}×`
  document.getElementById('legend-scale').textContent = `${state.scale}×`
  updateDeformation()
})

document.getElementById('show-undeformed').addEventListener('change', (event) => {
  state.showUndeformed = event.target.checked
  updateGhostVisibility()
})

document.getElementById('apply').addEventListener('click', async () => {
  const input = document.getElementById('section-input')
  const status = document.getElementById('apply-status')
  const button = document.getElementById('apply')
  if (!state.selectedId) {
    status.textContent = '请先选中一个构件'
    return
  }
  const section = input.value.trim()
  if (!/^\d+([x×X]\d+)?$/.test(section)) {
    status.textContent = '截面格式应为「宽x高」，单位毫米，例如 400x600'
    return
  }
  button.disabled = true
  status.textContent = '正在重新派生并求解…'
  try {
    const sections = { [String(state.selectedId)]: section }
    await reload(sections)
    status.textContent = `已按构件 ${state.selectedId} 截面 ${section} 重算`
  } catch (error) {
    status.textContent = `失败：${error.message}`
  } finally {
    button.disabled = false
  }
})

// ── 视口交互：拾取 ──────────────────────────────────────────────

const raycaster = new THREE.Raycaster()
const pointer = new THREE.Vector2()
let pointerDown = null

renderer.domElement.addEventListener('pointerdown', (event) => {
  pointerDown = { x: event.clientX, y: event.clientY }
})

renderer.domElement.addEventListener('pointerup', (event) => {
  if (!pointerDown) return
  const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y)
  pointerDown = null
  if (moved > 4) return // 拖拽视角，不算点击

  const rect = renderer.domElement.getBoundingClientRect()
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(pointer, camera)
  const hits = raycaster.intersectObjects(pickables, false)
  if (hits.length > 0) {
    state.selectedId = hits[0].object.userData.memberId
    renderMemberList()
    updateSelection()
  }
})

// ── 尺寸与渲染循环 ──────────────────────────────────────────────

function resize() {
  const width = viewport.clientWidth
  const height = viewport.clientHeight
  renderer.setSize(width, height, false)
  camera.aspect = width / Math.max(height, 1)
  camera.updateProjectionMatrix()
}

window.addEventListener('resize', resize)

function animate() {
  requestAnimationFrame(animate)
  controls.update()
  renderer.render(scene, camera)
}

resize()
animate()

// 用 URL 参数初始化滑块与图例
document.getElementById('scale').value = String(state.scale)
document.getElementById('scale-value').textContent = `${state.scale}×`
document.getElementById('legend-scale').textContent = `${state.scale}×`

// 首次加载
reload({}).catch((error) => {
  const panel = document.getElementById('result')
  panel.textContent = `加载失败：${error.message}`
  console.error(error)
})
