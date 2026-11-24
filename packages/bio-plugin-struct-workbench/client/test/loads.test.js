import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import { buildLoads, describeLoad, renderLoads } from '../loads.js'
import { createStubDocument, findByClass, findByTag, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

function patternNamed(loads, name) {
  return loads.patterns.find((entry) => entry.pattern.name === name)
}

function caseNamed(loads, name) {
  return loads.cases.find((entry) => entry.loadCase.name === name)
}

test('荷载：三级结构都在——样式 2、工况 3、组合 2', () => {
  const loads = buildLoads({ document: sampleDocument() })
  assert.equal(loads.patterns.length, 2)
  assert.equal(loads.cases.length, 3)
  assert.equal(loads.combinations.length, 2)
  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /① 荷载样式（2）/)
  assert.match(text, /② 荷载工况（3）/)
  assert.match(text, /③ 荷载组合（2）/)
})

test('荷载：内容区不重复段标题——没有 h3「荷载」（审计条目 ③）', () => {
  const document = createStubDocument()
  const root = renderDom(renderLoads({ document: sampleDocument() }), document)
  assert.deepEqual(findByTag(root, 'h3'), [], '面板标题已在右栏段头/选择器表达，内容区不再写 h3')
  // 只去掉与面板标题重复的那一行；①/②/③ 的层级仍在。
  assert.ok(findByTag(root, 'h4').length >= 3, '①/②/③ 三级标题不能一起删掉')
})

test('荷载：同一批样式被多个工况复用——反向索引必须看得出来', () => {
  const loads = buildLoads({ document: sampleDocument() })
  const dead = patternNamed(loads, '恒载样式')
  assert.equal(dead.reusedBy.length, 2, '恒载样式被恒载工况与恒载+风载工况复用')
  assert.deepEqual(
    dead.reusedBy.map((item) => [item.caseName, item.factor]),
    [
      [t('workbench.dead'), 1],
      ['恒载+风载', 1],
    ],
  )

  const wind = patternNamed(loads, '风载样式')
  assert.deepEqual(
    wind.reusedBy.map((item) => [item.caseName, item.factor]),
    [
      [t('workbench.wind'), 1],
      ['恒载+风载', 0.6],
    ],
  )

  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /被 2 个工况引用：恒载 ×1、恒载\+风载 ×1/)
  assert.match(text, /风载 ×1、恒载\+风载 ×0\.6/)
})

test('荷载：引用数为 2 以上时样式带 is-reused 标记', () => {
  const document = createStubDocument()
  const root = renderDom(renderLoads({ document: sampleDocument() }), document)
  const reused = findByClass(root, 'is-reused')
  assert.equal(reused.length, 2, '恒载样式与风载样式都被 2 个工况引用')

  const once = sampleDocument({
    loadCases: [{ id: 50, name: '只有一个工况', patterns: [{ patternId: 40, factor: 1 }] }],
  })
  const single = renderDom(renderLoads({ document: once }), document)
  assert.equal(findByClass(single, 'is-reused').length, 0)
  assert.equal(findByClass(single, 'bio-load-pattern').length, 2)
})

test('荷载：工况行显示引用的样式名与系数（不是 id 堆）', () => {
  const loads = buildLoads({ document: sampleDocument() })
  const mixed = caseNamed(loads, '恒载+风载')
  assert.deepEqual(
    mixed.references.map((item) => [item.pattern?.name, item.factor]),
    [
      ['恒载样式', 1],
      ['风载样式', 0.6],
    ],
  )
  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /恒载\+风载 #52/)
  assert.match(text, /恒载样式 #40 ×1/)
  assert.match(text, /风载样式 #41 ×0\.6/)
})

test('荷载：组合行显示引用的工况与分项系数', () => {
  const loads = buildLoads({ document: sampleDocument() })
  const fundamental = loads.combinations.find((entry) => entry.combination.name === t('workbench.fundamental'))
  assert.deepEqual(
    fundamental.factors.map((item) => [item.loadCase?.name, item.value]),
    [
      [t('workbench.dead'), 1.2],
      [t('workbench.wind'), 1.4],
    ],
  )
  const text = vnodeText(renderLoads({ document: sampleDocument() }))
  assert.match(text, /基本组合 · 基本组合 #60/)
  assert.match(text, /恒载 #50 ×1\.2/)
  assert.match(text, /风载 #51 ×1\.4/)
})

test('荷载：工况引用不存在的样式时显式标"不在文档中"，不静默丢', () => {
  const document = sampleDocument({
    loadCases: [{ id: 50, name: '悬空工况', patterns: [{ patternId: 99, factor: 1 }] }],
    loadCombinations: [],
  })
  const loads = buildLoads({ document })
  assert.equal(loads.cases[0].references[0].pattern, undefined)
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /样式 #99（不在文档中） ×1/)
})

test('荷载：组合引用不存在的工况时显式标"不在文档中"', () => {
  const document = sampleDocument({
    loadCombinations: [
      { id: 60, name: '坏组合', kind: 'fundamental', factors: [{ caseId: 88, factor: 1.2 }] },
    ],
  })
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /工况 #88（不在文档中） ×1\.2/)
})

test('荷载：引用缺省系数按契约视为 1，不显示 undefined', () => {
  const document = sampleDocument({
    loadCases: [{ id: 50, name: '默认系数', patterns: [{ patternId: 40 }] }],
    loadCombinations: [],
  })
  const loads = buildLoads({ document })
  assert.equal(loads.cases[0].references[0].factor, 1)
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /恒载样式 #40 ×1/)
  assert.doesNotMatch(text, /undefined|NaN/)
})

test('荷载：三级全空时收成一句提示 + 一个「+ 新建样式」（审计条目 ⑤）', () => {
  const document = sampleDocument({ patterns: [], loadCases: [], loadCombinations: [] })
  assert.doesNotThrow(() => renderLoads({ document }))
  const loads = buildLoads({ document })
  assert.equal(loads.allEmpty, true)

  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /还没有荷载数据：先建一个荷载样式，再建工况和组合。/)
  // 三段计数与三份"没有…"的空态都不再出现——它们说的是同一件事。
  assert.doesNotMatch(text, /①|②|③/)
  assert.doesNotMatch(text, /没有荷载样式|没有荷载工况|没有荷载组合/)

  // 只留一个入口按钮：三级全空时，"先建样式"是唯一有意义的下一步。
  const root = renderDom(renderLoads({ document }), createStubDocument())
  assert.equal(findByClass(root, 'bio-load-new-pattern').length, 1)
})

test('荷载：只要有一层非空，仍按 ①/②/③ 三段显示', () => {
  // 非空的是工况：三段都回来，①/③ 各自说明"还缺什么"。
  const document = sampleDocument({
    patterns: [],
    loadCases: [{ id: 50, name: t('workbench.wind'), patterns: [] }],
    loadCombinations: [],
  })
  const loads = buildLoads({ document })
  assert.equal(loads.allEmpty, false)
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /① 荷载样式（0）/)
  assert.match(text, /② 荷载工况（1）/)
  assert.match(text, /③ 荷载组合（0）/)
  assert.match(text, /没有荷载样式/)
})

test('荷载：未打开文档时显示等待提示', () => {
  const text = vnodeText(renderLoads({ document: null }))
  assert.match(text, /尚未打开项目文档/)
})

test('荷载：结点/线/面荷载按界面单位显示，换算只在 units.js', () => {
  assert.equal(
    describeLoad({ kind: 'nodal', member: 2, end: 'j', components: { fz: -60000 } }),
    '构件 #2 j 端 · fz=-60 kN',
  )
  assert.equal(
    describeLoad({ kind: 'line', member: 1, direction: 'global-Z', q: 5000 }),
    '构件 #1 · 整体 Z · 5 kN/m',
  )
  assert.equal(
    describeLoad({ kind: 'surface', member: 3, direction: 'global-Z', q: 2000 }),
    '构件 #3 · 整体 Z · 2 kN/m²',
  )
  assert.match(describeLoad({ kind: 'nodal', member: 1, end: 'i', components: { mx: 12000 } }), /mx=12 kN·m/)
  assert.match(describeLoad({ kind: '外星荷载' }), /未知荷载类型/)
})

test('荷载：每个样式是独立 section，带 dataset 便于定位', () => {
  const document = createStubDocument()
  const root = renderDom(renderLoads({ document: sampleDocument() }), document)
  const patterns = findByClass(root, 'bio-load-pattern')
  assert.equal(patterns.length, 2)
  assert.deepEqual(
    patterns.map((element) => element.dataset.patternId),
    ['40', '41'],
  )
  assert.match(root.textContent, /自重系数 1/)
})

test('荷载：非法系数显示破折号，不被洗成"合法的 1 倍"', () => {
  const document = sampleDocument({
    loadCases: [
      { id: 50, name: '坏工况', patterns: [{ patternId: 40, factor: Number.NaN }] },
    ],
    loadCombinations: [
      { id: 60, name: '坏组合', kind: 'fundamental', factors: [{ caseId: 50 }] },
    ],
  })
  const text = vnodeText(renderLoads({ document }))
  assert.match(text, /恒载样式 #40 ×—/, '工况引用里的 NaN 系数不能显示成 ×1')
  assert.match(text, /坏工况 #50 ×—/, '组合分项系数缺失不能显示成 ×1')
  assert.doesNotMatch(text, /NaN|undefined/)
})

/* ─────────────────── 可编辑：入口按钮真的发请求 ─────────────────── */

/** 最小对话框宿主：只验证"编辑按钮确实开口请求给对话框"。 */
function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      close() {},
    }
    opened.push({ options, handle, root })
    return handle
  }
  return { openDialog, opened }
}

function editSource(overrides = {}) {
  const calls = { saveLoad: [], savePattern: [], reload: 0 }
  const source = {
    calls,
    document: () => sampleDocument(),
    async reload() {
      calls.reload += 1
    },
    async saveLoad(payload) {
      calls.saveLoad.push(payload)
      return overrides.saveLoad?.(payload) ?? { ok: true }
    },
    async savePattern(payload) {
      calls.savePattern.push(payload)
      return overrides.savePattern?.(payload) ?? { ok: true }
    },
  }
  return source
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('荷载面板可编辑：样式层与每条荷载都有编辑/删除按钮', () => {
  const doc = createStubDocument()
  const view = { document: sampleDocument(), api: {}, source: editSource() }
  const root = renderDom(renderLoads(view), doc)

  assert.equal(findByClass(root, 'bio-load-pattern-new').length, 2, '每个样式行都能新建样式')
  assert.equal(findByClass(root, 'bio-load-pattern-copy').length, 2)
  assert.equal(findByClass(root, 'bio-load-pattern-delete').length, 2)
  // 样例文档每条样式各 1 条荷载。
  assert.equal(findByClass(root, 'bio-load-edit').length, 2)
  assert.equal(findByClass(root, 'bio-load-remove').length, 2)
  assert.equal(findByClass(root, 'bio-load-case-new').length, 3)
  assert.equal(findByClass(root, 'bio-load-combination-new').length, 2)
})

test('荷载面板可编辑：删除一条荷载 → POST remove（带下标）→ 重读快照并重画', async () => {
  const doc = createStubDocument()
  const source = editSource()
  let refreshed = 0
  const view = {
    document: sampleDocument(),
    api: {},
    source,
    confirm: () => true,
    refresh: () => {
      refreshed += 1
    },
  }
  const root = renderDom(renderLoads(view), doc)

  findByClass(root, 'bio-load-remove')[0].dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveLoad, [
    { action: 'remove', patternId: 40, loadIndex: 0 },
  ])
  assert.equal(source.calls.reload, 1, '写成功后重读快照')
  assert.equal(refreshed, 1, '面板据此重画')
})

test('荷载面板可编辑：删除被工况引用的样式 → 原样显示服务端中文原因', async () => {
  const doc = createStubDocument()
  const notifications = []
  const source = editSource({
    savePattern: () => ({
      ok: false,
      error: {
        code: 'pattern-in-use',
        message: '荷载样式 恒载样式（id 40）仍被 2 个荷载工况引用：恒载（id 50）、恒载+风载（id 52）。',
      },
    }),
  })
  const view = {
    document: sampleDocument(),
    api: { notify: (message, kind) => notifications.push({ message, kind }) },
    source,
    confirm: () => true,
    refresh: () => {},
  }
  const root = renderDom(renderLoads(view), doc)

  findByClass(root, 'bio-load-pattern-delete')[0].dispatch('click')
  await flush()

  assert.deepEqual(source.calls.savePattern, [{ action: 'remove', patternId: 40 }])
  assert.match(notifications[0]?.message ?? '', /仍被 2 个荷载工况引用/)
  assert.equal(notifications[0]?.kind, 'error')
})

test('荷载面板可编辑：确认框拒绝时什么都不发', async () => {
  const doc = createStubDocument()
  const source = editSource()
  const view = {
    document: sampleDocument(),
    api: {},
    source,
    confirm: () => false,
    refresh: () => {},
  }
  const root = renderDom(renderLoads(view), doc)
  findByClass(root, 'bio-load-remove')[0].dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveLoad, [])
})

test('荷载面板可编辑：点「编辑」打开对话框并带既有荷载与下标', () => {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const view = {
    document: sampleDocument(),
    api: { openDialog: host.openDialog },
    source: editSource(),
  }
  const root = renderDom(renderLoads(view), doc)

  findByClass(root, 'bio-load-edit')[0].dispatch('click')
  assert.equal(host.opened.length, 1, '右栏的编辑入口走与功能区同一个对话框')
  assert.equal(host.opened[0].options.title, '编辑荷载')
})

test('荷载面板：点条目选中该条荷载，并在选中态给底色', () => {
  const doc = createStubDocument()
  const selected = []
  const view = {
    document: sampleDocument(),
    api: {},
    loadSelection: null,
    onSelectLoad(selection) {
      selected.push(selection)
    },
  }
  const root = renderDom(renderLoads(view), doc)
  const items = findByClass(root, 'bio-load-item')
  assert.equal(items.length, 2)
  items[0].dispatch('click', { target: items[0] })
  assert.deepEqual(selected, [{ kind: 'load', patternId: 40, loadIndex: 0 }])

  // 选中态：底色 + is-selected（删除命令删的就是这一条，必须有可见反馈）。
  const highlighted = renderDom(
    renderLoads({
      ...view,
      loadSelection: { kind: 'load', patternId: 41, loadIndex: 0 },
    }),
    doc,
  )
  const marked = findByClass(highlighted, 'is-selected')
  assert.equal(marked.length, 1)
  assert.match(marked[0].style.cssText, /background:#17384a/)
  assert.equal(marked[0].dataset.patternId, '41')
})
