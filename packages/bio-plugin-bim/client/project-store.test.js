/**
 * 项目 store（`bim-project` 文档 + 多链接编排）的单测。
 *
 * 用 `test-support.js` 的内存假宿主：链接注册表语义（同路径幂等、DELETE
 * 移除）、项目 save/open（含缺失/变化的 probe）都在假宿主里，不在测试里
 * 重实现客户端逻辑。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_PROJECT_NAME,
  createProjectStore,
  createSerialGate,
  normalizeProjectDoc,
  newProject,
} from './project-store.js'
import {
  PROPERTY_UNSET_COLOR,
  colorForPropertyValue,
} from '@building-in-one/bio-bim-view'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_ID,
  createFakeBimHostWithTwoLinks,
  waitFor,
} from './test-support.js'

const ARCH_PATH = '/tmp/建筑.ifc'
const STRUCT_PATH = '/tmp/结构.ifc'
const PROJECT_PATH = '/tmp/示例.biobim.json'

function createStore(options = {}) {
  const host = options.host ?? createFakeBimHostWithTwoLinks()
  const notifications = []
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
    notify: (message, kind) => notifications.push({ message, kind }),
    ...(options.createLinkClient === undefined
      ? {}
      : { createLinkClient: options.createLinkClient }),
    ...(options.maxConcurrentGeometry === undefined
      ? {}
      : { maxConcurrentGeometry: options.maxConcurrentGeometry }),
  })
  return { host, store, notifications }
}

async function importTwo(store) {
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  await store.importLink(STRUCT_PATH, { displayName: '结构', discipline: 'struct' })
  assert.ok(
    await waitFor(() => store.getState().links.length === 2 && store.getState().status === 'open'),
    '两个链接应挂进项目',
  )
  assert.ok(
    await waitFor(() =>
      store.getState().links.every(
        (link) => link.index !== null && link.geometry.loading === false,
      ),
    ),
    '两个链接的几何都应加载完成',
  )
}

test('newProject / toDoc：只存链接与视图状态，不存 IFC 字节', () => {
  const empty = newProject()
  assert.equal(empty.kind, 'bim-project')
  assert.equal(empty.version, 1)
  assert.equal(empty.name, DEFAULT_PROJECT_NAME)
  assert.deepEqual(empty.links, [])
  assert.deepEqual(empty.view, {
    hiddenElements: [],
    hiddenLinks: [],
    isolatedElement: null,
    storeyFilters: {},
    colorByProperty: {},
    camera: null,
    linkTransforms: {},
    clashes: [],
    section: { enabled: false, axis: 'y', offset: 0, flipped: false },
  })
  assert.equal(JSON.stringify(empty).includes('positions'), false)
})

test('normalizeProjectDoc：畸形文档给字段路径问题；合法文档逐字段规范化', () => {
  const bad = normalizeProjectDoc({
    kind: 'not-bim',
    version: 2,
    links: [{ id: '', path: '', displayName: '' }],
    view: { hiddenElements: [{ linkId: 'x' }], isolatedElement: { linkId: '' } },
  })
  assert.equal(bad.ok, false)
  assert.ok(bad.problems.some((item) => item.path === 'kind'))
  assert.ok(bad.problems.some((item) => item.path === 'version'))
  assert.ok(bad.problems.some((item) => item.path === 'links[0].id'))
  assert.ok(bad.problems.some((item) => item.path === 'view.hiddenElements[0]'))

  const good = normalizeProjectDoc({
    kind: 'bim-project',
    version: 1,
    name: '  测试项目  ',
    links: [
      {
        id: 'lnk-1',
        path: ARCH_PATH,
        displayName: '建筑',
        discipline: 'arch',
        size: 2048,
        mtimeMs: 1_700_000_000_000,
        sha256: 'A'.repeat(64),
        unknown: 'ignored',
      },
    ],
    view: {
      hiddenElements: [{ linkId: 'lnk-1', elementId: WALL_ID }],
      isolatedElement: null,
      storeyFilters: { 'lnk-1': { hiddenStoreys: [LEVEL1_ID], soloStoreyId: null } },
      colorByProperty: {
        'lnk-1': { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
      },
      camera: { position: [1, 2, 3], target: [0, 0, 0] },
    },
  })
  assert.equal(good.ok, true)
  assert.equal(good.doc.name, '测试项目')
  assert.equal(good.doc.links[0].sha256, 'a'.repeat(64))
  assert.deepEqual(good.doc.view.hiddenElements, [{ linkId: 'lnk-1', elementId: WALL_ID }])
  assert.deepEqual(good.doc.view.storeyFilters['lnk-1'].hiddenStoreys, [LEVEL1_ID])
  assert.deepEqual(good.doc.view.colorByProperty, {
    'lnk-1': { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
  })
})

test('normalizeProjectDoc：view.colorByProperty 只保留规则；缺失/畸形条目不阻塞打开', () => {
  const base = { kind: 'bim-project', version: 1, links: [] }
  const good = normalizeProjectDoc({
    ...base,
    view: {
      colorByProperty: {
        'lnk-1': {
          propertySet: 'Pset_WallCommon',
          propertyName: 'IsExternal',
          // 运行时的颜色映射不是文档真相：即使旧/手改文档带上也丢弃。
          colors: { [WALL_ID]: [1, 0, 0] },
          counts: { total: 2 },
        },
        'lnk-2': { propertySet: 'Pset_Structure', propertyName: 'Mark' },
      },
    },
  })
  assert.equal(good.ok, true)
  assert.deepEqual(good.doc.view.colorByProperty, {
    'lnk-1': { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
    'lnk-2': { propertySet: 'Pset_Structure', propertyName: 'Mark' },
  })

  const malformed = normalizeProjectDoc({
    ...base,
    view: {
      colorByProperty: {
        'lnk-1': { propertySet: '   ', propertyName: 'IsExternal' },
        'lnk-2': { propertySet: 'Pset_Structure' },
        'lnk-3': null,
        '': { propertySet: 'P', propertyName: 'N' },
        'lnk-4': { propertySet: 'P', propertyName: 'N' },
      },
    },
  })
  assert.equal(malformed.ok, true, '损坏的着色显示状态不该让整份项目打不开')
  assert.deepEqual(malformed.doc.view.colorByProperty, {
    'lnk-4': { propertySet: 'P', propertyName: 'N' },
  })

  const notObject = normalizeProjectDoc({
    ...base,
    view: { colorByProperty: 'oops' },
  })
  assert.equal(notObject.ok, true)
  assert.deepEqual(notObject.doc.view.colorByProperty, {})

  // 老文档没有 view.colorByProperty：视为没有规则。
  for (const view of [undefined, null, {}]) {
    const legacy = normalizeProjectDoc({ ...base, ...(view === undefined ? {} : { view }) })
    assert.equal(legacy.ok, true)
    assert.deepEqual(legacy.doc.view.colorByProperty, {})
  }
})

test('坐标对齐：v1 可选字段解析/缺省/校验；老文档无字段按单位变换', () => {
  const base = {
    kind: 'bim-project',
    version: 1,
    name: '对齐项目',
  }
  // 老文档（M1 写的）没有对齐字段：照常打开，链接不带 transform。
  const old = normalizeProjectDoc({
    ...base,
    links: [{ id: 'lnk-1', path: ARCH_PATH, displayName: '建筑', discipline: 'arch' }],
    view: {},
  })
  assert.equal(old.ok, true)
  assert.equal(old.doc.links[0].transform, undefined)
  assert.deepEqual(old.doc.view.linkTransforms, {})

  const good = normalizeProjectDoc({
    ...base,
    links: [{
      id: 'lnk-2',
      path: STRUCT_PATH,
      displayName: '结构',
      discipline: 'struct',
      transform: { translate: [6, 0, 0], rotateZ: 30, scale: 2 },
      unitScale: 0.001,
    }],
    view: {},
  })
  assert.equal(good.ok, true)
  assert.deepEqual(good.doc.links[0].transform, {
    translate: [6, 0, 0],
    rotateZ: 30,
    scale: 2,
    unitScale: 0.001,
  })

  const bad = normalizeProjectDoc({
    ...base,
    links: [{
      id: 'lnk-3',
      path: '/tmp/坏.ifc',
      displayName: '坏',
      discipline: 'other',
      transform: { translate: [0, 0], rotateZ: '30', scale: 0 },
      unitScale: 0,
    }],
    view: {},
  })
  assert.equal(bad.ok, false)
  for (const path of [
    'links[0].transform.translate',
    'links[0].transform.rotateZ',
    'links[0].transform.scale',
    'links[0].unitScale',
  ]) {
    assert.ok(bad.problems.some((item) => item.path === path), `应报告 ${path}`)
  }

  // 宿主 v1 保存后会丢 link 字段：view 镜像能回填；link 字段优先。
  const mirrored = normalizeProjectDoc({
    ...base,
    links: [{ id: 'lnk-1', path: ARCH_PATH, displayName: '建筑', discipline: 'arch' }],
    view: {
      linkTransforms: {
        'lnk-1': { translate: [-4, 0, 0], rotateZ: 15, scale: 1, unitScale: 1 },
      },
    },
  })
  assert.equal(mirrored.ok, true)
  assert.deepEqual(mirrored.doc.links[0].transform, {
    translate: [-4, 0, 0],
    rotateZ: 15,
    scale: 1,
    unitScale: 1,
  })

  const linkWins = normalizeProjectDoc({
    ...base,
    links: [{
      id: 'lnk-1',
      path: ARCH_PATH,
      displayName: '建筑',
      discipline: 'arch',
      transform: { translate: [1, 2, 3], rotateZ: 0, scale: 1 },
    }],
    view: {
      linkTransforms: {
        'lnk-1': { translate: [-4, 0, 0], rotateZ: 15, scale: 1, unitScale: 1 },
      },
    },
  })
  assert.equal(linkWins.ok, true)
  assert.deepEqual(linkWins.doc.links[0].transform.translate, [1, 2, 3])

  const badMirror = normalizeProjectDoc({
    ...base,
    links: [],
    view: { linkTransforms: { 'lnk-9': { scale: -1 } } },
  })
  assert.equal(badMirror.ok, false)
  assert.ok(
    badMirror.problems.some((item) => item.path === 'view.linkTransforms.lnk-9.transform.scale'),
  )
})

test('导入去重：同路径第二次导入返回 added=false，链接不重复', async () => {
  const { host, store, notifications } = createStore()
  const first = await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  assert.equal(first.added, true)
  const second = await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  assert.equal(second.added, false)
  assert.equal(store.getState().links.length, 1)
  assert.ok(notifications.some((item) => /已经在项目里/.test(item.message)))
  // 宿主只真正导入了一次（第二次按路径复用已有记录）。
  assert.equal(host.calls.addLink.length, 0, '预置记录应直接复用，不再 POST')
  store.dispose()
})

test('导入：成功后 dirty=true，链接摘要/专业/路径进入项目状态', async () => {
  const { store } = createStore()
  assert.equal(store.getState().dirty, false)
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  assert.equal(store.getState().dirty, true)
  const link = store.getState().links[0]
  assert.equal(link.displayName, '建筑')
  assert.equal(link.discipline, 'arch')
  assert.equal(link.path, ARCH_PATH)
  assert.equal(link.summary.elementCount, 2)
  assert.equal(link.index.storeys.length, 2)
  store.dispose()
})

test('卸载：DELETE 后移除链接/树/选择；失败时链接与视口保留并报错', async () => {
  const { host, store, notifications } = createStore()
  await importTwo(store)
  await store.selectElement('lnk-1', WALL_ID)
  assert.equal(store.getState().selection.entries.length, 1)

  assert.equal(await store.unloadLink('lnk-1'), true)
  assert.deepEqual(host.calls.removeLink, ['lnk-1'])
  assert.equal(store.getState().links.length, 1)
  assert.equal(store.getState().links[0].id, 'lnk-2')
  assert.equal(store.getState().selection.entries.length, 0, '被卸载链接的选择要清掉')
  assert.equal(store.getState().dirty, true)

  // 失败路径：宿主 removeLink 抛错 → 列表/树/选择原样保留。
  const original = host.ifcClient.removeLink
  host.ifcClient.removeLink = async () => {
    const error = new Error('链接正被占用')
    error.code = 'ifc-link-busy'
    throw error
  }
  const before = store.getState().links.length
  assert.equal(await store.unloadLink('lnk-2'), false)
  assert.equal(store.getState().links.length, before)
  assert.ok(notifications.some((item) => /卸载「结构」失败/.test(item.message)))
  host.ifcClient.removeLink = original
  store.dispose()
})

test('保存/新建/打开：链接恢复 + 视图（楼层过滤/隐藏/隔离）恢复', async () => {
  const { host, store } = createStore()
  await importTwo(store)
  store.setStoreyHidden('lnk-1', LEVEL1_ID, true)
  store.setLinkVisible('lnk-2', false)
  await store.selectElement('lnk-1', WALL_ID)
  store.isolateSelected()

  const doc = store.toDoc()
  assert.equal(store.getState().dirty, true)
  assert.deepEqual(doc.links.map((link) => link.path), [ARCH_PATH, STRUCT_PATH])
  assert.deepEqual(doc.view.storeyFilters['lnk-1'].hiddenStoreys, [LEVEL1_ID])
  assert.deepEqual(doc.view.hiddenElements, [])
  assert.deepEqual(doc.view.isolatedElement, { linkId: 'lnk-1', elementId: WALL_ID })
  assert.equal(JSON.stringify(doc).includes('selectedIds'), false, '当前选择是会话状态，不进文档')

  assert.equal(await store.saveProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)
  assert.equal(store.getState().projectPath, PROJECT_PATH)
  assert.ok(host.projectFiles.has(PROJECT_PATH))

  store.newProject()
  assert.equal(store.getState().links.length, 0)
  assert.equal(store.getState().dirty, false)
  assert.equal(store.getState().projectPath, null)
  assert.equal(store.getState().selection.entries.length, 0)

  assert.equal(await store.openProject(PROJECT_PATH), true)
  assert.equal(store.getState().links.length, 2)
  assert.equal(store.getState().dirty, false)
  assert.equal(store.getState().status, 'open')
  const arch = store.getState().links.find((link) => link.id === 'lnk-1')
  assert.equal(arch.hiddenStoreys.has(LEVEL1_ID), true, '楼层过滤恢复')
  assert.equal(arch.isolatedId, WALL_ID, '隔离恢复')
  const struct = store.getState().links.find((link) => link.id === 'lnk-2')
  assert.equal(struct.visible, false, '链接显隐恢复')
  assert.equal(store.getState().selection.entries.length, 0, '当前选择仍是会话状态，不随项目恢复')
  store.dispose()
})

test('坐标对齐：设置/重置置 dirty；保存→新建→打开经宿主丢掉 link 字段仍恢复', async () => {
  const host = createFakeBimHostWithTwoLinks()
  // 模拟宿主 v1 `readLinks()`：只保留已知字段，links[i].transform / unitScale
  // 在保存时被丢掉（真实行为见 bio-plugin-ifc/src/project.ts）。view 原样透传。
  const projectClient = {
    async saveProject(path, doc) {
      const stripped = {
        ...doc,
        links: doc.links.map(({ id, path: linkPath, displayName, discipline, size, mtimeMs, sha256 }) => ({
          id,
          path: linkPath,
          displayName,
          discipline,
          ...(size === undefined ? {} : { size }),
          ...(mtimeMs === undefined ? {} : { mtimeMs }),
          ...(sha256 === undefined ? {} : { sha256 }),
        })),
      }
      return host.projectClient.saveProject(path, stripped)
    },
    openProject: (path) => host.projectClient.openProject(path),
    probeLinks: (links) => host.projectClient.probeLinks(links),
  }
  const notifications = []
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  await importTwo(store)

  assert.deepEqual(store.getLinkTransform('lnk-2'), {
    translate: [0, 0, 0],
    rotateZ: 0,
    scale: 1,
    unitScale: 1,
  })
  assert.equal(
    store.setLinkTransform('lnk-2', { translate: [6, 0, 0], rotateZ: 30, scale: 1 }),
    true,
  )
  assert.equal(store.getState().dirty, true)
  const snapshot = store.getState().links.find((link) => link.id === 'lnk-2')
  assert.deepEqual(snapshot.transform, {
    translate: [6, 0, 0],
    rotateZ: 30,
    scale: 1,
    unitScale: 1,
  })

  const doc = store.toDoc()
  assert.equal(doc.version, 1, '不升 version 2（宿主只接受 1）')
  assert.deepEqual(doc.links[1].transform, { translate: [6, 0, 0], rotateZ: 30, scale: 1 })
  assert.equal(doc.links[1].unitScale, undefined, '单位缩放为 1 时不写字段')
  assert.deepEqual(doc.view.linkTransforms['lnk-2'], {
    translate: [6, 0, 0],
    rotateZ: 30,
    scale: 1,
    unitScale: 1,
  })

  assert.equal(await store.saveProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)
  const stored = JSON.parse(host.projectFiles.get(PROJECT_PATH))
  assert.equal(stored.links[1].transform, undefined, '宿主规范化后 link 字段确实丢了')
  assert.deepEqual(stored.view.linkTransforms['lnk-2'], {
    translate: [6, 0, 0],
    rotateZ: 30,
    scale: 1,
    unitScale: 1,
  }, 'view 镜像保住了对齐')

  store.newProject()
  assert.equal(await store.openProject(PROJECT_PATH), true)
  assert.deepEqual(store.getLinkTransform('lnk-2'), {
    translate: [6, 0, 0],
    rotateZ: 30,
    scale: 1,
    unitScale: 1,
  })
  assert.equal(store.getLinkTransform('lnk-1').rotateZ, 0, '其它链接保持单位变换')

  // 非法参数不落状态；重置回到单位变换并置脏。
  assert.equal(
    store.setLinkTransform('lnk-2', { translate: [0, 0, 0], rotateZ: 0, scale: 0 }),
    false,
  )
  assert.equal(store.getLinkTransform('lnk-2').scale, 1, '非法 scale 保留原变换')
  assert.equal(store.resetLinkTransform('lnk-2'), true)
  assert.equal(store.getState().dirty, true)
  assert.deepEqual(store.toDoc().links[1].transform, undefined, '重置后不再写对齐字段')
  store.dispose()
})

test('打开项目：缺失链接走重链回调；跳过时只提示不阻塞', async () => {
  const { host, store, notifications } = createStore()
  await importTwo(store)
  await store.saveProject(PROJECT_PATH)
  store.newProject()

  host.setFile(ARCH_PATH, { exists: false })
  const asked = []
  const ok = await store.openProject(PROJECT_PATH, {
    reconnect: async ({ link, probe }) => {
      asked.push({ id: link.id, status: probe.status })
      return null
    },
  })
  assert.equal(ok, true)
  assert.deepEqual(asked, [{ id: 'lnk-1', status: 'missing' }])
  assert.equal(store.getState().links.length, 1, '跳过的链接不进入项目')
  assert.ok(notifications.some((item) => /已跳过缺失的链接/.test(item.message)))
  store.dispose()
})

test('打开项目：重链到新路径后按文档显示名挂链接', async () => {
  const { host, store } = createStore()
  await importTwo(store)
  await store.saveProject(PROJECT_PATH)
  store.newProject()

  host.setFile(ARCH_PATH, { exists: false })
  const NEW_PATH = '/tmp/建筑-v2.ifc'
  assert.equal(
    await store.openProject(PROJECT_PATH, {
      reconnect: async () => NEW_PATH,
    }),
    true,
  )
  const arch = store.getState().links.find((link) => link.displayName === '建筑')
  assert.ok(arch !== undefined)
  assert.equal(arch.path, NEW_PATH, '项目文档里的链接路径要更新为重链后的路径')
  assert.equal(store.getState().links.length, 2)
  store.dispose()
})

test('打开项目：文件内容变化时提示重新读取', async () => {
  const { host, store, notifications } = createStore()
  await importTwo(store)
  await store.saveProject(PROJECT_PATH)
  store.newProject()

  const record = host.records.get(ARCH_PATH)
  host.setFile(ARCH_PATH, { exists: true, size: record.size + 1, mtimeMs: record.mtimeMs + 1 })
  await store.openProject(PROJECT_PATH)
  assert.ok(notifications.some((item) => /内容已变化，正在重新读取/.test(item.message)))
  store.dispose()
})

test('loadDoc：直接载入文档（替换当前链接）、名字与脏标记按文档来', async () => {
  const { store } = createStore()
  await importTwo(store)
  const doc = {
    kind: 'bim-project',
    version: 1,
    name: '外部项目',
    links: [
      {
        id: 'doc-1',
        path: ARCH_PATH,
        displayName: '建筑',
        discipline: 'arch',
        size: 2048,
        mtimeMs: 1_700_000_000_000,
      },
    ],
    view: {
      hiddenElements: [{ linkId: 'doc-1', elementId: WALL_ID }],
      isolatedElement: null,
      storeyFilters: {},
      camera: null,
    },
  }
  assert.equal(await store.loadDoc(doc), true)
  assert.equal(store.getState().links.length, 1, '载入文档替换当前链接')
  assert.equal(store.getState().name, '外部项目')
  assert.equal(store.getState().dirty, false)
  assert.equal(store.getState().links[0].hiddenElements.has(WALL_ID), true)
  store.dispose()
})

test('选择按链接隔离：同一个 expressID 在两个链接里读到各自属性/互不串台', async () => {
  const { store } = createStore()
  await importTwo(store)

  await store.selectElement('lnk-1', WALL_ID)
  assert.ok(await waitFor(() => store.getState().selection.primaryElementId === WALL_ID))
  let state = store.getState()
  assert.equal(state.selection.primaryLinkId, 'lnk-1')
  assert.equal(state.selection.primaryElement.name, 'Wall 01')
  let link = state.links.find((item) => item.id === 'lnk-1')
  assert.ok(await waitFor(() => link.propertySets.length > 0))
  link = store.getState().links.find((item) => item.id === 'lnk-1')
  assert.equal(link.propertySets[0].name, 'Pset_WallCommon')

  // 同一个 elementId（40）在结构链接里是另一堵墙：选中它要替换（单选语义）
  // 且属性来自结构链接。
  await store.selectElement('lnk-2', WALL_ID)
  assert.ok(await waitFor(() => {
    const current = store.getState()
    const struct = current.links.find((item) => item.id === 'lnk-2')
    return current.selection.primaryLinkId === 'lnk-2' && struct.propertySets.length > 0
  }))
  state = store.getState()
  assert.equal(state.selection.entries.length, 1)
  assert.equal(state.selection.primaryElement.name, 'Wall B')
  link = state.links.find((item) => item.id === 'lnk-2')
  assert.equal(link.propertySets[0].name, 'Pset_Structure')
  const arch = state.links.find((item) => item.id === 'lnk-1')
  assert.deepEqual(arch.selectedIds, [], '单选另一链接后旧链接选择清空')

  // 跨链接多选（Shift 加选）：两个链接各一个，同一个 elementId 不合并。
  store.selectElements(
    [
      { linkId: 'lnk-1', elementId: WALL_ID },
      { linkId: 'lnk-2', elementId: WALL_ID },
    ],
    { mode: 'add' },
  )
  assert.equal(store.getState().selection.entries.length, 2)
  store.clearSelection()
  assert.equal(store.getState().selection.entries.length, 0)
  store.dispose()
})

test('隐藏/隔离按链接独立；显示全部清所有链接', async () => {
  const { store } = createStore()
  await importTwo(store)

  await store.selectElement('lnk-1', WALL_ID)
  store.hideSelected()
  let state = store.getState()
  const arch = () => state.links.find((item) => item.id === 'lnk-1')
  const struct = () => state.links.find((item) => item.id === 'lnk-2')
  assert.equal(arch().hiddenElements.has(WALL_ID), true)
  assert.equal(struct().hiddenElements.has(WALL_ID), false, '隐藏只影响所属链接')
  assert.equal(store.getLinkView('lnk-2').hiddenElements.size, 0)

  store.isolateSelected()
  state = store.getState()
  assert.equal(arch().isolatedId, WALL_ID)
  assert.equal(struct().isolatedId, null, '隔离只影响所属链接')

  store.setSoloStorey('lnk-2', LEVEL2_ID)
  state = store.getState()
  assert.equal(struct().soloStoreyId, LEVEL2_ID)
  assert.equal(arch().soloStoreyId, null)

  store.showAll()
  state = store.getState()
  for (const link of state.links) {
    assert.equal(link.hiddenElements.size, 0)
    assert.equal(link.hiddenStoreys.size, 0)
    assert.equal(link.soloStoreyId, null)
    assert.equal(link.isolatedId, null)
    assert.equal(link.visible, true)
  }
  store.dispose()
})

test('按属性着色：按链接隔离，规则随项目文档持久化并置脏；清除只影响对应链接', async () => {
  const { store } = createStore()
  await importTwo(store)
  assert.equal(await store.saveProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)

  const archCatalog = await store.loadPropertyCatalog('lnk-1')
  assert.ok(
    archCatalog.entries.some(
      (entry) => entry.propertySet === 'Pset_WallCommon' && entry.propertyName === 'IsExternal',
    ),
  )
  const structCatalog = await store.loadPropertyCatalog('lnk-2')
  assert.ok(
    structCatalog.entries.some(
      (entry) => entry.propertySet === 'Pset_Structure' && entry.propertyName === 'Mark',
    ),
    '不同链接的属性目录互不串台',
  )

  const archResult = await store.applyPropertyColor('lnk-1', {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  const structResult = await store.applyPropertyColor('lnk-2', {
    propertySet: 'Pset_Structure',
    propertyName: 'Mark',
  })
  assert.equal(archResult.ok, true)
  assert.equal(structResult.ok, true)
  let state = store.getState()
  const arch = () => state.links.find((item) => item.id === 'lnk-1')
  const struct = () => state.links.find((item) => item.id === 'lnk-2')
  assert.equal(arch().colorByProperty.propertyName, 'IsExternal')
  assert.equal(struct().colorByProperty.propertyName, 'Mark')
  assert.deepEqual(
    store.getPropertyColorRule('lnk-1'),
    { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
  )
  assert.deepEqual(
    store.getPropertyColorRule('lnk-2'),
    { propertySet: 'Pset_Structure', propertyName: 'Mark' },
  )

  // 视图配置（ADR-0058 §4）：规则置脏并进入项目文档；运行时的颜色映射不落盘。
  assert.equal(store.getState().dirty, true)
  const doc = store.toDoc()
  assert.deepEqual(doc.view.colorByProperty, {
    'lnk-1': { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
    'lnk-2': { propertySet: 'Pset_Structure', propertyName: 'Mark' },
  })
  assert.equal(JSON.stringify(doc.view.colorByProperty).includes('colors'), false)
  assert.ok(arch().colorByProperty.colors.size > 0, '颜色映射只在运行时派生')

  // 重复应用同一规则不改变文档内容，不重复置脏。
  assert.equal(await store.saveProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)
  const repeated = await store.applyPropertyColor('lnk-1', {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.equal(repeated.ok, true)
  assert.equal(store.getState().dirty, false)

  assert.equal(store.clearPropertyColor('lnk-1'), true)
  assert.equal(store.getState().dirty, true, '清除规则也是视图配置变化')
  state = store.getState()
  assert.equal(arch().colorByProperty, null)
  assert.equal(struct().colorByProperty.propertyName, 'Mark', '清除只影响对应链接')
  assert.deepEqual(store.toDoc().view.colorByProperty, {
    'lnk-2': { propertySet: 'Pset_Structure', propertyName: 'Mark' },
  })
  assert.equal(await store.saveProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)
  assert.equal(store.clearPropertyColor('lnk-1'), false)
  assert.equal(store.getState().dirty, false, '没有规则时清除不置脏')
  assert.equal(store.getPropertyColor('不存在'), null)
  store.dispose()
})

test('按属性着色：保存→新建→打开按规则重新计算颜色；旧文档无字段正常打开不着色', async () => {
  const { host, store } = createStore()
  await importTwo(store)

  const applied = await store.applyPropertyColor('lnk-1', {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.equal(applied.ok, true)
  assert.deepEqual(store.getPropertyColor('lnk-1').colors.get(WALL_ID), colorForPropertyValue('true'))
  assert.deepEqual(
    store.getPropertyColor('lnk-1').colors.get(COLUMN_ID),
    PROPERTY_UNSET_COLOR,
  )
  assert.equal(await store.saveProject(PROJECT_PATH), true)

  const stored = JSON.parse(host.projectFiles.get(PROJECT_PATH))
  assert.deepEqual(stored.view.colorByProperty, {
    'lnk-1': { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
  })
  assert.equal(
    JSON.stringify(stored.view.colorByProperty).includes('colors'),
    false,
    '文档只存规则，不存颜色映射',
  )

  store.newProject()
  assert.equal(await store.openProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)
  assert.deepEqual(store.getPropertyColorRule('lnk-1'), {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  const restored = store.getPropertyColor('lnk-1')
  assert.ok(restored !== null, '打开项目后应恢复按属性着色')
  assert.deepEqual(restored.colors.get(WALL_ID), colorForPropertyValue('true'))
  assert.deepEqual(restored.colors.get(COLUMN_ID), PROPERTY_UNSET_COLOR)
  assert.equal(store.getPropertyColorRule('lnk-2'), null, '另一条链接不着色')
  assert.equal(
    JSON.stringify(store.toDoc().view.colorByProperty).includes('colors'),
    false,
  )

  // 规则是真相：同一 IFC 的属性值变化后重新打开，颜色跟着重新计算。
  const sample = host.samples.get(ARCH_PATH)
  const originalProperties = sample.properties
  sample.properties = (id) =>
    id === WALL_ID
      ? [{ name: 'Pset_WallCommon', properties: [{ name: 'IsExternal', value: 'false' }] }]
      : []
  store.newProject()
  assert.equal(await store.openProject(PROJECT_PATH), true)
  assert.deepEqual(
    store.getPropertyColor('lnk-1').colors.get(WALL_ID),
    colorForPropertyValue('false'),
    '颜色不是持久化数据，按规则重新计算',
  )
  assert.deepEqual(store.getPropertyColorRule('lnk-1'), {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  sample.properties = originalProperties

  // 旧项目文档没有 view.colorByProperty：正常打开，保持按 IFC 类型着色。
  const legacy = JSON.parse(host.projectFiles.get(PROJECT_PATH))
  delete legacy.view.colorByProperty
  host.projectFiles.set(PROJECT_PATH, JSON.stringify(legacy))
  store.newProject()
  assert.equal(await store.openProject(PROJECT_PATH), true)
  assert.equal(store.getState().links.length, 2)
  assert.equal(store.getPropertyColorRule('lnk-1'), null)
  assert.equal(store.getPropertyColor('lnk-1'), null)
  assert.equal(store.getPropertyColorRule('lnk-2'), null)
  assert.equal(store.getState().dirty, false)
  store.dispose()
})

test('链接显隐：隐藏的链接不计入可见数/全选候选', async () => {
  const { store } = createStore()
  await importTwo(store)
  const total = store.getVisibleElements().length
  assert.equal(total, 4, '两个链接各 2 个构件')
  store.setLinkVisible('lnk-2', false)
  assert.deepEqual(
    [...new Set(store.getVisibleElements().map((item) => item.linkId))],
    ['lnk-1'],
  )
  assert.equal(store.getState().visibleCount, 2)
  assert.equal(store.selectAllVisible(), 2)
  assert.deepEqual(
    [...new Set(store.getState().selection.entries.map((item) => item.linkId))],
    ['lnk-1'],
  )
  store.setLinkVisible('lnk-2', true)
  assert.equal(store.getState().visibleCount, 4)
  store.dispose()
})

test('几何闸门：多链接几何串行拉取（同一时刻只有 1 个链接在拉）', async () => {
  const host = createFakeBimHostWithTwoLinks()
  let active = 0
  let maxActive = 0
  const createLinkClient = (linkId) => {
    const base = host.ifcClient.withLink(linkId)
    return {
      ...base,
      async geometry(...args) {
        active += 1
        maxActive = Math.max(maxActive, active)
        try {
          await new Promise((resolve) => setTimeout(resolve, 5))
          return await base.geometry(...args)
        } finally {
          active -= 1
        }
      },
    }
  }
  const { store } = createStore({ host, createLinkClient })
  await importTwo(store)
  assert.equal(maxActive, 1, `几何应串行（实测最大并发 ${maxActive}）`)
  store.dispose()
})

test('视口动作：fitAll/fitSelected 交给注册的视口，未挂载时提示', async () => {
  const { store, notifications } = createStore()
  await importTwo(store)
  assert.equal(store.fitAll(), false)
  assert.match(notifications.at(-1).message, /视口还没有挂载/)
  await store.selectElement('lnk-1', WALL_ID)
  assert.equal(store.fitSelected(), false, '没有视口时不能缩放到选择')

  let fitAllCalls = 0
  let fitTarget = null
  store.registerViewport({
    fitAll: () => {
      fitAllCalls += 1
      return true
    },
    fitElement: (linkId, elementId) => {
      fitTarget = { linkId, elementId }
      return true
    },
    getCamera: () => ({ position: [1, 2, 3], target: [0, 0, 0] }),
    applyCamera: () => true,
  })
  assert.equal(store.fitAll(), true)
  assert.equal(fitAllCalls, 1)
  assert.equal(store.fitSelected(), true)
  assert.deepEqual(fitTarget, { linkId: 'lnk-1', elementId: WALL_ID })
  // 相机快照进入项目文档（保存时读当前视口姿态）。
  assert.deepEqual(store.toDoc().view.camera, { position: [1, 2, 3], target: [0, 0, 0] })
  store.dispose()
})

test('剖切状态：参数校验/置脏，随项目文档 view.section 保存与恢复', async () => {
  const { store, notifications } = createStore()
  await importTwo(store)
  assert.deepEqual(store.getSection(), { enabled: false, axis: 'y', offset: 0, flipped: false })

  // 先保存清掉导入产生的脏标记，再验证剖切修改会置脏。
  assert.equal(await store.saveProject(PROJECT_PATH), true)
  assert.equal(store.getState().dirty, false)
  assert.equal(store.setSection({ enabled: true, axis: 'y', offset: 3.25, flipped: true }), true)
  assert.equal(store.getState().dirty, true)
  assert.deepEqual(store.getSection(), { enabled: true, axis: 'y', offset: 3.25, flipped: true })

  // 非法参数整体拒绝，不改当前状态，并给出可读原因。
  assert.equal(store.setSection({ offset: Number.NaN, axis: 'z' }), false)
  assert.match(notifications.at(-1).message, /剖切参数不合法/)
  assert.deepEqual(store.getSection(), { enabled: true, axis: 'y', offset: 3.25, flipped: true })
  assert.equal(store.setSection({ axis: 'q' }), false)
  assert.equal(store.getSection().axis, 'y')

  // 关闭保留方向/偏移/翻转；文档 view.section 写的是当前完整状态。
  assert.equal(store.setSection({ enabled: false }), true)
  assert.deepEqual(store.getSection(), { enabled: false, axis: 'y', offset: 3.25, flipped: true })
  assert.deepEqual(store.toDoc().view.section, {
    enabled: false,
    axis: 'y',
    offset: 3.25,
    flipped: true,
  })

  // 保存 → 新建（重置为默认）→ 打开，剖切状态随项目恢复。
  assert.equal(await store.saveProject(PROJECT_PATH), true)
  store.newProject()
  assert.deepEqual(store.getSection(), { enabled: false, axis: 'y', offset: 0, flipped: false })
  assert.equal(await store.openProject(PROJECT_PATH), true)
  assert.deepEqual(store.getSection(), { enabled: false, axis: 'y', offset: 3.25, flipped: true })
  assert.equal(store.getState().dirty, false)
  store.dispose()
})

test('normalizeProjectDoc：view.section 规范化；损坏字段回退默认、不阻塞打开', () => {
  const good = normalizeProjectDoc({
    kind: 'bim-project',
    version: 1,
    links: [],
    view: { section: { enabled: true, axis: 'Z', offset: 5, flipped: true, extra: 'ignored' } },
  })
  assert.equal(good.ok, true)
  assert.deepEqual(good.doc.view.section, {
    enabled: true,
    axis: 'z',
    offset: 5,
    flipped: true,
  })

  const bad = normalizeProjectDoc({
    kind: 'bim-project',
    version: 1,
    links: [],
    view: { section: { enabled: 'yes', axis: 'q', offset: 'not-a-number', flipped: 1 } },
  })
  assert.equal(bad.ok, true, '损坏的剖切显示状态不该让整份项目打不开')
  assert.deepEqual(bad.doc.view.section, {
    enabled: false,
    axis: 'y',
    offset: 0,
    flipped: false,
  })
  // 老文档没有 view.section：按默认（关闭、水平 Y）。
  const legacy = normalizeProjectDoc({
    kind: 'bim-project',
    version: 1,
    links: [],
    view: {},
  })
  assert.equal(legacy.ok, true)
  assert.deepEqual(legacy.doc.view.section, {
    enabled: false,
    axis: 'y',
    offset: 0,
    flipped: false,
  })
})

test('createSerialGate：limit 内并发，释放后先进先出', async () => {
  const gate = createSerialGate(1)
  const order = []
  const first = await gate.acquire()
  const pending = gate.acquire().then((release) => {
    order.push('second')
    return release
  })
  order.push('first')
  first()
  const releaseSecond = await pending
  assert.deepEqual(order, ['first', 'second'])
  releaseSecond()
  const releaseThird = await gate.acquire()
  releaseThird()
})
