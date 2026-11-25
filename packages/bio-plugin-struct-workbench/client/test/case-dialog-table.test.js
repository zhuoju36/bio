/**
 * 工况对话框的**表格波形 / 地面运动**行为测试（ADR-0026）。
 *
 * 钉住的决策点：
 *  1. 波形下拉出现「表格」；切到表格只显示表格编辑器（a/b/c 隐藏），切回闭式恢复；
 *  2. 表格增删行、单格编辑即时反馈（≥ 2 点 / 严格递增 / 有限值 / 上限）；
 *  3. 粘贴 CSV 两条路径（t,a / 只有 a 按 dt 补 t）与失败时的可操作报错；
 *  4. 地面运动：启用开关、方向只给 UX/UY/UZ、单位 m/s² 可见、表格复用同一编辑器；
 *  5. 保存形状：表格荷载不写 a/b/c；地面运动不启用时不写 `spec.groundMotion`；
 *  6. **只有地面运动**是合法时程工况（不误报"没有外载"）；
 *  7. 切换工况时表格与地面运动状态正确回填 / 重置，不串数据。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildCaseDefinition,
  caseDraftErrors,
  draftFromCase,
  groundMotionErrors,
  groundMotionFromDraft,
  missingDensityMaterials,
  openCaseDialog,
} from '../case-dialog.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { v4Document } from './fixtures.js'

/* ─────────────────────────── 替身（与 case-dialog.test.js 同构） ─────────────────────────── */

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    let closed = false
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      close() {
        if (closed) return
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function makeApi(doc, source) {
  const host = createDialogHost(doc)
  return {
    host,
    api: {
      openDialog: host.openDialog,
      notify() {},
      setStatus() {},
      structWorkbench: source,
    },
  }
}

function createSource(document, overrides = {}) {
  const calls = { saveCase: [] }
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    async reload() {},
    async saveCase(payload) {
      calls.saveCase.push(payload)
      if (typeof overrides.saveCase === 'function') return overrides.saveCase(payload)
      return { ok: true, action: payload.action, caseName: payload.loadCase?.name ?? payload.caseName }
    },
  }
  return source
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function maybeClass(root, className) {
  return findByClass(root, className)[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 新建一条时程工况并切到「表格」波形。 */
function openTableCase(document = v4Document()) {
  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '时程表格'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-th-add').dispatch('click')
  const kindSelect = byClass(record.root, 'case-th-kind-0')
  kindSelect.value = 'table'
  kindSelect.dispatch('change')
  return { record, source }
}

/* ─────────────────────────── 波形切换 ─────────────────────────── */

test('波形下拉：出现「表格（时间-幅值点）」；切到表格隐藏 a/b/c、显示表格编辑器', () => {
  const { record } = openTableCase()
  const kinds = byClass(record.root, 'case-th-kind-0')
    .childNodes.filter((node) => node.nodeType === 1)
    .map((node) => node.value)
  assert.deepEqual(kinds, ['const', 'linear', 'trig', 'table'])

  assert.equal(kinds.includes('table'), true)
  assert.equal(byClass(record.root, 'case-th-kind-0').value, 'table')
  assert.equal(maybeClass(record.root, 'case-th-a-0'), undefined, '表格不显示 a')
  assert.equal(maybeClass(record.root, 'case-th-b-0'), undefined)
  assert.equal(maybeClass(record.root, 'case-th-c-0'), undefined)
  assert.ok(maybeClass(record.root, 'case-th-table-0-editor'), '表格编辑器必须出现')
  assert.match(
    byClass(record.root, 'case-th-table-0-status').textContent,
    /0 点 \/ 上限 10000/,
  )

  // 切回常数：a 回来，表格编辑器消失（内容不删，只是不参与保存）。
  const kindSelect = byClass(record.root, 'case-th-kind-0')
  kindSelect.value = 'const'
  kindSelect.dispatch('change')
  assert.ok(maybeClass(record.root, 'case-th-a-0'))
  assert.equal(maybeClass(record.root, 'case-th-table-0-editor'), undefined)
})

test('表格增删行：点「添加行」逐行出现，删除后索引重排、内容不串', () => {
  const { record } = openTableCase()
  const add = () => byClass(record.root, 'case-th-table-0-add')
  add().dispatch('click')
  add().dispatch('click')
  assert.equal(findByClass(record.root, 'case-th-table-0-rows')[0].childNodes.length, 2)

  const t0 = byClass(record.root, 'case-th-table-0-t-0')
  t0.value = '0'
  t0.dispatch('input')
  const a0 = byClass(record.root, 'case-th-table-0-a-0')
  a0.value = '0'
  a0.dispatch('input')
  const t1 = byClass(record.root, 'case-th-table-0-t-1')
  t1.value = '0.5'
  t1.dispatch('input')
  const a1 = byClass(record.root, 'case-th-table-0-a-1')
  a1.value = '2'
  a1.dispatch('input')
  assert.match(byClass(record.root, 'case-th-table-0-status').textContent, /2 点/)

  // 删除第一行：剩下的 0.5 / 2 前移成 #1（不是把第二行清空）。
  byClass(record.root, 'case-th-table-0-remove-0').dispatch('click')
  assert.equal(byClass(record.root, 'case-th-table-0-t-0').value, '0.5')
  assert.equal(byClass(record.root, 'case-th-table-0-a-0').value, '2')
  assert.equal(maybeClass(record.root, 'case-th-table-0-t-1'), undefined)
})

/* ─────────────────────────── 粘贴 / 导入 ─────────────────────────── */

test('粘贴 CSV（两列 t,a）→ 填满表格行并可保存；表格波形不写 a/b/c', async () => {
  const { record, source } = openTableCase()
  byClass(record.root, 'case-th-table-0-paste').value = '0,0\n0.1,1\n0.2,0\n'
  byClass(record.root, 'case-th-table-0-parse').dispatch('click')

  assert.equal(byClass(record.root, 'case-th-table-0-t-0').value, '0')
  assert.equal(byClass(record.root, 'case-th-table-0-a-1').value, '1')
  assert.equal(byClass(record.root, 'case-th-table-0-t-2').value, '0.2')
  assert.match(byClass(record.root, 'case-th-table-0-status').textContent, /3 点 \/ 上限 10000/)
  assert.equal(maybeClass(record.root, 'case-th-a-0'), undefined, '表格波形不显示 a')

  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  const spec = source.calls.saveCase[0].loadCase.spec
  assert.deepEqual(spec.loads, [
    {
      target: { member: 1, end: 'j' },
      dof: 2,
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 0.1, a: 1 },
        { t: 0.2, a: 0 },
      ],
    },
  ])
  assert.equal('a' in spec.loads[0], false, '表格不写 a')
  assert.equal('b' in spec.loads[0], false, '表格不写 b')
  assert.equal('c' in spec.loads[0], false, '表格不写 c')
  assert.equal('groundMotion' in spec, false, '没启用地面运动时不写字段')
})

test('粘贴 CSV（只有一列 a）→ 按工况 dt 均匀生成 t', () => {
  const { record } = openTableCase()
  const dtInput = byClass(record.root, 'case-param-spec-dt')
  dtInput.value = '0.25'
  dtInput.dispatch('input')

  byClass(record.root, 'case-th-table-0-paste').value = '0\n1\n0\n'
  byClass(record.root, 'case-th-table-0-parse').dispatch('click')
  assert.equal(byClass(record.root, 'case-th-table-0-t-0').value, '0')
  assert.equal(byClass(record.root, 'case-th-table-0-t-1').value, '0.25')
  assert.equal(byClass(record.root, 'case-th-table-0-t-2').value, '0.5')
  assert.equal(byClass(record.root, 'case-th-table-0-a-2').value, '0')
})

test('非法 CSV：报错说明行号 / 原因，表格保持原样（不静默导入半张表）', () => {
  const { record } = openTableCase()
  // 先导入一张合法表，再试坏数据：坏数据不能覆盖已经填好的表。
  byClass(record.root, 'case-th-table-0-paste').value = '0,0\n0.1,1\n'
  byClass(record.root, 'case-th-table-0-parse').dispatch('click')
  assert.equal(byClass(record.root, 'case-th-table-0-t-1').value, '0.1')

  byClass(record.root, 'case-th-table-0-paste').value = '0,0\n0.2,1\n0.1,2\n'
  byClass(record.root, 'case-th-table-0-parse').dispatch('click')
  const message = byClass(record.root, 'case-th-table-0-message').textContent
  assert.match(message, /第 3 行/)
  assert.match(message, /严格递增|不大于上一行/)
  assert.match(message, /检查/)
  assert.equal(byClass(record.root, 'case-th-table-0-t-1').value, '0.1', '原表格保留')

  byClass(record.root, 'case-th-table-0-paste').value = '0,0\n0.1,1,9\n'
  byClass(record.root, 'case-th-table-0-parse').dispatch('click')
  assert.match(byClass(record.root, 'case-th-table-0-message').textContent, /2 列|1 列/)
})

test('点数上限：粘贴 10001 点 → 拒绝并提示重采样，保存被拦', () => {
  const { record } = openTableCase()
  const lines = Array.from({ length: 10_001 }, (_item, index) => `${index * 0.01},0`).join('\n')
  byClass(record.root, 'case-th-table-0-paste').value = lines
  byClass(record.root, 'case-th-table-0-parse').dispatch('click')
  const message = byClass(record.root, 'case-th-table-0-message').textContent
  assert.match(message, /10001 点/)
  assert.match(message, /上限 10000 点/)
  assert.match(message, /重采样/)
  assert.equal(byClass(record.root, 'case-th-table-0-status').textContent, '0 点 / 上限 10000')
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
})

/* ─────────────────────────── 逐格校验 ─────────────────────────── */

test('表格校验即时反馈：t 非递增 → 第一处逆序格子标红 + 行内说明 + 禁止保存', () => {
  const { record } = openTableCase()
  byClass(record.root, 'case-th-table-0-add').dispatch('click')
  byClass(record.root, 'case-th-table-0-add').dispatch('click')

  const fill = (key, index, value) => {
    const input = byClass(record.root, `case-th-table-0-${key}-${index}`)
    input.value = value
    input.dispatch('input')
  }
  fill('t', 0, '0')
  fill('a', 0, '0')
  fill('t', 1, '0')
  fill('a', 1, '1')

  assert.equal(byClass(record.root, 'case-th-table-0-t-1').style.borderColor, '#e05c5c')
  assert.match(byClass(record.root, 'case-th-table-0-message').textContent, /第 2 行.*不大于上一行 0/)
  assert.match(byClass(record.root, 'case-th-error-0').textContent, /严格递增|不大于上一行/)
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)

  // 改成严格递增后恢复可保存。
  fill('t', 1, '0.1')
  assert.equal(byClass(record.root, 'case-th-table-0-message').textContent, '')
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
})

test('表格校验：只填 1 点 → 报「至少需要 2 个数据点」，不把单点表存盘', () => {
  const { record } = openTableCase()
  byClass(record.root, 'case-th-table-0-add').dispatch('click')
  const fill = (key, index, value) => {
    const input = byClass(record.root, `case-th-table-0-${key}-${index}`)
    input.value = value
    input.dispatch('input')
  }
  fill('t', 0, '0')
  fill('a', 0, '1')
  assert.match(byClass(record.root, 'case-th-table-0-message').textContent, /至少需要 2 个数据点/)
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
})

/* ─────────────────────────── 地面运动 ─────────────────────────── */

test('地面运动：默认不启用、不写 spec；启用后方向只有 UX/UY/UZ，m/s² 单位可见', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '地震'
  byClass(record.root, 'case-name').dispatch('input')

  assert.equal(byClass(record.root, 'case-gm-enabled').checked, false)
  assert.equal(maybeClass(record.root, 'case-gm-dof'), undefined, '未启用时不显示方向')

  byClass(record.root, 'case-gm-enabled').checked = true
  byClass(record.root, 'case-gm-enabled').dispatch('change')
  const dofs = byClass(record.root, 'case-gm-dof')
    .childNodes.filter((node) => node.nodeType === 1)
    .map((node) => node.value)
  assert.deepEqual(dofs, ['UX', 'UY', 'UZ'], '只有平动（不提供转动）')
  assert.match(byClass(record.root, 'case-gm-translational').textContent, /没有工程含义/)
  const units = findByClass(record.root, 'load-unit').map((node) => node.textContent)
  assert.ok(units.includes('m/s²'), `单位 m/s² 必须显眼，实际单位：${units.join(' / ')}`)
  assert.match(byClass(record.root, 'case-gm-superpose').textContent, /叠加/)

  // 只有地面运动、没有时程荷载 → 合法，不报"没有外载"。
  assert.equal(byClass(record.footer, 'case-ok').disabled, false)
  assert.doesNotMatch(byClass(record.root, 'case-error').textContent, /没有激励|外载/)
})

test('地面运动：启用 UZ + 表格 → spec.groundMotion 形状正确（只写 dof/kind/points）', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '地震'
  byClass(record.root, 'case-name').dispatch('input')

  byClass(record.root, 'case-gm-enabled').checked = true
  byClass(record.root, 'case-gm-enabled').dispatch('change')
  byClass(record.root, 'case-gm-dof').value = 'UZ'
  byClass(record.root, 'case-gm-dof').dispatch('change')
  const kind = byClass(record.root, 'case-gm-kind')
  kind.value = 'table'
  kind.dispatch('change')
  byClass(record.root, 'case-gm-table-paste').value = '0,0\n0.005,1\n0.01,0\n'
  byClass(record.root, 'case-gm-table-parse').dispatch('click')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()

  const spec = source.calls.saveCase[0].loadCase.spec
  assert.deepEqual(spec.groundMotion, {
    dof: 'UZ',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 0.005, a: 1 },
      { t: 0.01, a: 0 },
    ],
  })
  assert.equal('loads' in spec, false, '只有地面运动时 spec.loads 整个消失')
  assert.deepEqual(Object.keys(spec).sort(), [
    'dt',
    'groundMotion',
    'linearity',
    'method',
    'steps',
    'type',
  ])
})

test('地面运动：闭式波形只写用到的参数；不启用时整个字段不写（既有文档逐位不变）', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source, defaultType: 'time-history' })
  const record = host.last()
  byClass(record.root, 'case-name').value = '地震闭式'
  byClass(record.root, 'case-name').dispatch('input')
  byClass(record.root, 'case-gm-enabled').checked = true
  byClass(record.root, 'case-gm-enabled').dispatch('change')

  // const：只写 a。
  const a = byClass(record.root, 'case-gm-a')
  a.value = '2.5'
  a.dispatch('input')
  byClass(record.footer, 'case-ok').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCase[0].loadCase.spec.groundMotion, {
    dof: 'UX',
    kind: 'const',
    a: 2.5,
  })

  // 关掉开关 → 再保存时不写 groundMotion。
  byClass(record.root, 'case-gm-enabled').checked = false
  byClass(record.root, 'case-gm-enabled').dispatch('change')
  // 没启用又没有时程荷载 → 回到"没有激励"的拦截（这正是否定路径的证据）。
  assert.equal(byClass(record.footer, 'case-ok').disabled, true)
  assert.match(byClass(record.root, 'case-error').textContent, /没有激励|没有外载/)
})

test('地面运动：trig 周期 / linear 斜率 / 表格点数不足都在字段级报错', () => {
  const params = { groundMotion: { enabled: true, dof: 'UY', kind: 'trig', a: '1', b: '0', c: '' } }
  const fields = groundMotionErrors(params).map((error) => error.field)
  assert.ok(fields.includes('spec.groundMotion.b'))

  // 校验通过后 build 才写 b；合法 trig 的形状必须带 b（c 缺省不写）。
  const validTrig = {
    groundMotion: { enabled: true, dof: 'UY', kind: 'trig', a: '1', b: '0.5', c: '' },
  }
  assert.deepEqual(groundMotionFromDraft(validTrig), {
    dof: 'UY',
    kind: 'trig',
    a: 1,
    b: 0.5,
  })

  const linear = {
    groundMotion: { enabled: true, dof: 'UY', kind: 'linear', a: '1', b: 'abc', c: '' },
  }
  assert.ok(
    groundMotionErrors(linear).some((error) => error.field === 'spec.groundMotion.b'),
  )

  const table = {
    groundMotion: { enabled: true, dof: 'UZ', kind: 'table', a: '', b: '', c: '', points: [] },
  }
  assert.match(
    groundMotionErrors(table).find((error) => error.field === 'spec.groundMotion.points').message,
    /至少需要 2 个数据点/,
  )
})

test('地面运动：方向非法（含转动）在字段级报错，不静默换成 UX', () => {
  const params = { groundMotion: { enabled: true, dof: 'RX', kind: 'const', a: '1' } }
  const error = groundMotionErrors(params).find((item) => item.field === 'spec.groundMotion.dof')
  assert.ok(error)
  assert.match(error.message, /只支持平动/)
  assert.match(error.message, /RX/)
})

/* ─────────────────────────── 纯函数：草稿 / spec ─────────────────────────── */

test('只有地面运动：caseDraftErrors 不报"没外载"，也不把地面运动误当成样式引用', () => {
  const document = v4Document()
  const draft = draftFromCase({
    name: '地震',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 200 },
  })
  draft.params.groundMotion = {
    enabled: true,
    dof: 'UZ',
    kind: 'table',
    a: '',
    b: '',
    c: '',
    points: [
      { t: '0', a: '0' },
      { t: '0.01', a: '1' },
    ],
  }
  const errors = caseDraftErrors(draft, document)
  assert.deepEqual(errors, [], '只有地面运动是合法激励（ADR-0026 §②）')

  // 关闭开关且没有时程荷载 / 样式引用 → 才报"没有激励"。
  draft.params.groundMotion = { ...draft.params.groundMotion, enabled: false }
  assert.ok(
    caseDraftErrors(draft, document).some(
      (error) => error.field === 'spec.timeLoads' && /没有激励/.test(error.message),
    ),
  )
})

test('编辑既有工况：表格 points 与地面运动正确回填（不把数字折成 0 / 不丢方向）', () => {
  const draft = draftFromCase({
    name: '地震',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 200,
      loads: [
        {
          target: { member: 1, end: 'i' },
          dof: 2,
          kind: 'table',
          points: [
            { t: 0, a: 0 },
            { t: 0.5, a: -2 },
          ],
        },
      ],
      groundMotion: { dof: 'UZ', kind: 'table', points: [{ t: 0, a: 0 }, { t: 0.01, a: 3 }] },
    },
  })
  assert.equal(draft.params.timeLoads[0].kind, 'table')
  assert.deepEqual(draft.params.timeLoads[0].points, [
    { t: '0', a: '0' },
    { t: '0.5', a: '-2' },
  ])
  assert.equal(draft.params.groundMotion.enabled, true)
  assert.equal(draft.params.groundMotion.dof, 'UZ')
  assert.equal(draft.params.groundMotion.kind, 'table')
  assert.deepEqual(draft.params.groundMotion.points, [
    { t: '0', a: '0' },
    { t: '0.01', a: '3' },
  ])

  const spec = buildCaseDefinition(draft).spec
  assert.deepEqual(spec.loads[0].points, [
    { t: 0, a: 0 },
    { t: 0.5, a: -2 },
  ])
  assert.deepEqual(spec.groundMotion.points, [
    { t: 0, a: 0 },
    { t: 0.01, a: 3 },
  ])
})

test('编辑既有工况：畸形 groundMotion（非对象）按未启用处理；缺密度只给 warning 材料名', () => {
  const draft = draftFromCase({
    name: '坏工况',
    type: 'time-history',
    spec: {
      type: 'time-history',
      dt: 0.01,
      steps: 10,
      groundMotion: '不是对象',
    },
  })
  assert.equal(draft.params.groundMotion.enabled, false)

  const document = v4Document({
    materials: [{ id: 20, name: 'C30', kind: 'concrete', E: 3e10 }],
  })
  assert.deepEqual(missingDensityMaterials(document), ['C30'])
  assert.deepEqual(missingDensityMaterials(v4Document()), [])
  assert.deepEqual(missingDensityMaterials(undefined), [])
})

/* ─────────────────────────── 切换工况：不串数据 ─────────────────────────── */

test('切换工况：表格与地面运动随工况回填 / 重置，A→B→A 不串数据', () => {
  const document = v4Document()
  document.loadCases.push(
    {
      name: '时程 A',
      type: 'time-history',
      spec: {
        type: 'time-history',
        linearity: 'linear',
        method: 'direct',
        dt: 0.01,
        steps: 100,
        loads: [
          {
            target: { member: 1, end: 'j' },
            dof: 2,
            kind: 'table',
            points: [
              { t: 0, a: 0 },
              { t: 0.1, a: 7 },
            ],
          },
        ],
        groundMotion: {
          dof: 'UZ',
          kind: 'table',
          points: [
            { t: 0, a: 0 },
            { t: 0.01, a: 1 },
          ],
        },
      },
    },
    {
      name: '时程 B',
      type: 'time-history',
      spec: {
        type: 'time-history',
        linearity: 'linear',
        method: 'direct',
        dt: 0.02,
        steps: 50,
        loads: [
          {
            target: { member: 1, end: 'i' },
            dof: 0,
            kind: 'const',
            a: 1234,
          },
        ],
      },
    },
  )

  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  findByClass(record.root, 'case-list-item')
    .find((item) => item.dataset.caseName === '时程 A')
    .dispatch('click')
  assert.equal(byClass(record.root, 'case-th-kind-0').value, 'table')
  assert.equal(byClass(record.root, 'case-th-table-0-t-1').value, '0.1')
  assert.equal(byClass(record.root, 'case-th-table-0-a-1').value, '7')
  assert.equal(byClass(record.root, 'case-gm-enabled').checked, true)
  assert.equal(byClass(record.root, 'case-gm-kind').value, 'table')
  assert.equal(byClass(record.root, 'case-gm-table-t-1').value, '0.01')

  findByClass(record.root, 'case-list-item')
    .find((item) => item.dataset.caseName === '时程 B')
    .dispatch('click')
  assert.equal(byClass(record.root, 'case-th-kind-0').value, 'const')
  assert.equal(maybeClass(record.root, 'case-th-table-0-editor'), undefined, 'B 没有表格编辑器')
  assert.equal(byClass(record.root, 'case-th-a-0').value, '1234')
  assert.equal(byClass(record.root, 'case-gm-enabled').checked, false, 'B 没有地面运动')
  assert.equal(maybeClass(record.root, 'case-gm-table-editor'), undefined)

  findByClass(record.root, 'case-list-item')
    .find((item) => item.dataset.caseName === '时程 A')
    .dispatch('click')
  assert.equal(byClass(record.root, 'case-th-table-0-a-1').value, '7')
  assert.equal(byClass(record.root, 'case-gm-table-a-1').value, '1')
})
