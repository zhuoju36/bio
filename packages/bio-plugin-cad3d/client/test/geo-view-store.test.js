/**
 * 命名视图（P212）存储层 + 命令表测试：CRUD / 损坏 JSON / 重名 / 上限 / 相机校验。
 *
 * storage 用内存 Map 注入（不依赖浏览器）；损坏数据用直接写字符串模拟手改。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  NAMED_VIEW_COMMAND_IDS,
  createGeoNamedViewCommands,
} from '../geo-view-commands.js'
import {
  VIEW_MAX_COUNT,
  VIEW_NAME_MAX_LENGTH,
  VIEW_STORAGE_KEY,
  camerasMatch,
  deleteView,
  findView,
  isValidViewName,
  listViews,
  loadView,
  normalizeCameraState,
  normalizeViewName,
  renameView,
  resolveViewStorage,
  saveView,
} from '../geo-view-store.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value))
    },
    removeItem: (key) => {
      map.delete(key)
    },
    raw: (key) => (map.has(key) ? map.get(key) : null),
  }
}

const CAMERA = {
  position: [1.5, -2.5, 3.5],
  target: [0, 0, 0],
  up: [0, 0, 1],
  fov: 45,
  zoom: 1,
  projection: 'perspective',
}

function cameraAt(x) {
  return { ...CAMERA, position: [x, -2.5, 3.5] }
}

test('视图名校验：1–64 字符、trim、控制字符与空值都拒绝', () => {
  assert.equal(isValidViewName('视角1'), true)
  assert.equal(isValidViewName(' 视角1 '), true)
  assert.equal(isValidViewName(''), false)
  assert.equal(isValidViewName('   '), false)
  assert.equal(isValidViewName(null), false)
  assert.equal(isValidViewName('a\u0007b'), false)
  assert.equal(isValidViewName('x'.repeat(VIEW_NAME_MAX_LENGTH)), true)
  assert.equal(isValidViewName('x'.repeat(VIEW_NAME_MAX_LENGTH + 1)), false)
  assert.equal(normalizeViewName(' 视角1 '), '视角1')
  assert.equal(normalizeViewName(''), null)
})

test('归一化相机：有效状态保留全部字段，坏向量/坏 up/未知投影返回 null', () => {
  assert.deepEqual(normalizeCameraState(CAMERA), CAMERA)
  assert.equal(normalizeCameraState(null), null)
  assert.equal(normalizeCameraState({}), null)
  assert.equal(
    normalizeCameraState({ ...CAMERA, position: [0, 0, Number.NaN] }),
    null,
  )
  assert.equal(normalizeCameraState({ ...CAMERA, up: [0, 0, 0] }), null)
  assert.equal(normalizeCameraState({ ...CAMERA, projection: 'isometric' }), null)
  assert.equal(
    normalizeCameraState({ ...CAMERA, projection: 'orthographic' }).projection,
    'orthographic',
  )
  // fov 缺失/越界回落到 45（旧快照没有该字段）；zoom 只在有限正数时保留。
  const fallback = normalizeCameraState({
    position: [0, 0, 5],
    target: [0, 0, 0],
    up: [0, 0, 1],
    fov: 400,
    zoom: 0,
  })
  assert.equal(fallback.fov, 45)
  assert.equal('zoom' in fallback, false)
  // 返回值是拷贝：调用方改它不能污染输入。
  const copy = normalizeCameraState(CAMERA)
  copy.position[0] = 99
  assert.equal(CAMERA.position[0], 1.5)
})

test('camerasMatch：容差内一致、位移/up/fov/投影不同即 false', () => {
  assert.equal(camerasMatch(CAMERA, { ...CAMERA }), true)
  assert.equal(camerasMatch(CAMERA, cameraAt(1.5 + 5e-7)), true)
  assert.equal(camerasMatch(CAMERA, cameraAt(1.5 + 1e-4)), false)
  assert.equal(camerasMatch(CAMERA, { ...CAMERA, fov: 50 }), false)
  assert.equal(camerasMatch(CAMERA, { ...CAMERA, up: [0, 1, 0] }), false)
  assert.equal(camerasMatch(CAMERA, { ...CAMERA, projection: 'orthographic' }), false)
  assert.equal(camerasMatch(CAMERA, null), false)
})

test('保存 / 列表 / 加载：往返保留相机与显示模式，createdAt 单调', () => {
  const storage = memoryStorage()
  const saved = saveView(storage, '视角1', CAMERA, 'wireframe')
  assert.equal(saved.ok, true)
  assert.equal(saved.overwritten, false)
  assert.equal(saved.recovered, false)
  assert.equal(saved.entry.name, '视角1')
  assert.equal(saved.entry.displayMode, 'wireframe')
  assert.ok(saved.entry.createdAt > 0)

  const listed = listViews(storage)
  assert.equal(listed.ok, true)
  assert.equal(listed.views.length, 1)
  assert.deepEqual(listed.views[0].camera, CAMERA)
  assert.equal(listed.views[0].displayMode, 'wireframe')

  const loaded = loadView(storage, ' 视角1 ')
  assert.equal(loaded.ok, true)
  assert.equal(loaded.name, '视角1')
  assert.deepEqual(loaded.camera, CAMERA)
  assert.equal(loaded.displayMode, 'wireframe')
  // JSON 往返后数值完全相等（验收要求误差 < 1e-6）。
  assert.deepEqual(loaded.camera.position, CAMERA.position)
})

test('重名覆盖（不区分大小写）保留首次 createdAt，非法名称/相机零写入', () => {
  const storage = memoryStorage()
  const first = saveView(storage, 'Perspective', cameraAt(1))
  assert.equal(first.ok, true)
  const overwritten = saveView(storage, 'perspective', cameraAt(2), 'ghost')
  assert.equal(overwritten.ok, true)
  assert.equal(overwritten.overwritten, true)
  assert.equal(overwritten.entry.name, 'perspective')
  assert.equal(overwritten.entry.createdAt, first.entry.createdAt)
  assert.deepEqual(overwritten.entry.camera.position, [2, -2.5, 3.5])
  assert.equal(listViews(storage).views.length, 1)

  const badName = saveView(storage, '', CAMERA)
  assert.equal(badName.ok, false)
  assert.match(badName.message, /1–64/)
  const badCamera = saveView(storage, '坏相机', { position: [0, 0, 0] })
  assert.equal(badCamera.ok, false)
  assert.match(badCamera.message, /相机状态不完整/)
  assert.equal(listViews(storage).views.length, 1)
  // 未知显示模式不落盘，加载时保持当前模式。
  const noMode = saveView(storage, '无模式', CAMERA, 'unknown-mode')
  assert.equal(noMode.ok, true)
  assert.equal('displayMode' in noMode.entry, false)
})

test('损坏 JSON：读取报可读原因，保存一次即重建（recovered）', () => {
  const storage = memoryStorage({ [VIEW_STORAGE_KEY]: '{不是 JSON' })
  const listed = listViews(storage)
  assert.equal(listed.ok, false)
  assert.deepEqual(listed.views, [])
  assert.match(listed.message, /已损坏（不是合法 JSON）/)
  assert.equal(findView(storage, '视角1').ok, false)
  assert.equal(loadView(storage, '视角1').ok, false)
  assert.equal(deleteView(storage, '视角1').ok, false)

  const saved = saveView(storage, '视角1', CAMERA)
  assert.equal(saved.ok, true)
  assert.equal(saved.recovered, true)
  assert.equal(listViews(storage).views.length, 1)
})

test('结构损坏：缺 views 数组、坏条目跳过、同名只留第一条、旧数组格式可读', () => {
  const missing = memoryStorage({ [VIEW_STORAGE_KEY]: '{"version":1}' })
  assert.equal(listViews(missing).ok, false)
  assert.match(listViews(missing).message, /缺少 views 数组/)

  const partially = memoryStorage({
    [VIEW_STORAGE_KEY]: JSON.stringify({
      version: 1,
      views: [
        { name: '视角1', camera: CAMERA, createdAt: 1 },
        { name: '', camera: CAMERA, createdAt: 2 },
        { name: '坏相机', camera: { position: [0, 0, 0] }, createdAt: 3 },
        { name: '视角1', camera: cameraAt(4), createdAt: 4 },
        { name: '视角2', camera: { ...CAMERA, up: [0, 0, 0] }, createdAt: 5 },
      ],
    }),
  })
  const listed = listViews(partially)
  assert.equal(listed.ok, true)
  assert.deepEqual(
    listed.views.map((entry) => entry.name),
    ['视角1'],
  )
  assert.equal(listed.skipped, 4)

  const legacy = memoryStorage({
    [VIEW_STORAGE_KEY]: JSON.stringify([{ name: '旧格式', camera: CAMERA, createdAt: 9 }]),
  })
  const old = listViews(legacy)
  assert.equal(old.ok, true)
  assert.equal(old.views[0].name, '旧格式')
})

test(`上限 ${VIEW_MAX_COUNT} 条：新增被拒、覆盖仍允许、读取侧截断`, () => {
  const storage = memoryStorage()
  for (let index = 0; index < VIEW_MAX_COUNT; index += 1) {
    assert.equal(saveView(storage, `视角${index}`, cameraAt(index)).ok, true)
  }
  assert.equal(listViews(storage).views.length, VIEW_MAX_COUNT)
  const overflow = saveView(storage, '多出来的', CAMERA)
  assert.equal(overflow.ok, false)
  assert.match(overflow.message, new RegExp(`最多保存 ${VIEW_MAX_COUNT}`))
  // 满额时覆盖已有条目不受限。
  const overwrite = saveView(storage, '视角0', cameraAt(99))
  assert.equal(overwrite.ok, true)
  assert.equal(overwrite.overwritten, true)

  // 手改数据塞 60 条：读取侧只取前 50 条，并给出 skipped。
  const tooMany = memoryStorage({
    [VIEW_STORAGE_KEY]: JSON.stringify({
      version: 1,
      views: Array.from({ length: VIEW_MAX_COUNT + 10 }, (_, index) => ({
        name: `手改${index}`,
        camera: CAMERA,
        createdAt: index,
      })),
    }),
  })
  const listed = listViews(tooMany)
  assert.equal(listed.ok, true)
  assert.equal(listed.views.length, VIEW_MAX_COUNT)
  assert.equal(listed.skipped, 10)
})

test('删除 / 重命名：未知名称给可操作提示、重名冲突拒绝、createdAt 保持', () => {
  const storage = memoryStorage()
  saveView(storage, '视角1', CAMERA)
  saveView(storage, '视角2', cameraAt(2))
  const before = loadView(storage, '视角2').createdAt

  const missing = deleteView(storage, '不存在')
  assert.equal(missing.ok, false)
  assert.match(missing.message, /没有名为「不存在」的命名视图/)
  assert.match(missing.message, /管理视图/)

  const renamed = renameView(storage, '视角2', '视角二')
  assert.equal(renamed.ok, true)
  assert.equal(renamed.from, '视角2')
  assert.equal(renamed.entry.name, '视角二')
  assert.equal(renamed.entry.createdAt, before)
  assert.equal(loadView(storage, '视角2').ok, false)
  assert.equal(loadView(storage, '视角二').ok, true)

  const conflict = renameView(storage, '视角二', '视角1')
  assert.equal(conflict.ok, false)
  assert.match(conflict.message, /冲突/)
  const self = renameView(storage, '视角二', '视角二')
  assert.equal(self.ok, true)

  const removed = deleteView(storage, '视角1')
  assert.equal(removed.ok, true)
  assert.equal(removed.name, '视角1')
  assert.deepEqual(
    listViews(storage).views.map((entry) => entry.name),
    ['视角二'],
  )
})

test('storage 不可用 / 解析：显式注入优先，坏对象回退 localStorage', () => {
  const injected = memoryStorage()
  assert.equal(resolveViewStorage(injected), injected)
  assert.equal(resolveViewStorage({}), null)
  assert.equal(resolveViewStorage(null) === null || typeof resolveViewStorage(null) === 'object', true)
  const unavailable = saveView(null, '视角1', CAMERA)
  assert.equal(unavailable.ok, false)
  assert.match(unavailable.message, /localStorage/)
  assert.equal(listViews(null).ok, false)
  assert.match(listViews(null).message, /localStorage/)
})

test('命名视图命令表：三条命令的 id/分组/存储门槛', () => {
  let storageOk = false
  let saveOk = false
  const commands = createGeoNamedViewCommands({
    canSave: () => saveOk,
    storageAvailable: () => storageOk,
    actions: { save: () => ({ ok: true }), manage: () => ({ ok: true }), list: () => ({ ok: true }) },
  })
  assert.deepEqual(
    commands.map((command) => command.id),
    [NAMED_VIEW_COMMAND_IDS.save, NAMED_VIEW_COMMAND_IDS.manage, NAMED_VIEW_COMMAND_IDS.list],
  )
  assert.deepEqual(
    commands.map((command) => command.title),
    ['保存视图…', '管理视图…', '列出视图'],
  )
  assert.equal(commands.every((command) => command.group === 'cad3d-view-named'), true)
  assert.equal(commands.every((command) => command.tab === 'view'), true)
  assert.equal(commands[0].enabled(), false)
  assert.match(commands[0].disabledReason(), /浏览器存储/)
  storageOk = true
  assert.equal(commands[1].enabled(), true)
  assert.equal(commands[2].enabled(), true)
  assert.equal(commands[0].enabled(), false)
  assert.match(commands[0].disabledReason(), /视口尚未就绪/)
  saveOk = true
  assert.equal(commands[0].enabled(), true)
})
