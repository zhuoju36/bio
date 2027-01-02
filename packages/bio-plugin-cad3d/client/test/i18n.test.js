/**
 * 三维 CAD 词条自检 + 英文渲染冒烟。
 *
 * 两道关：
 *  1. catalog 的中英 key 集合、占位符集合必须成对——translate 缺英文会**回退
 *     中文**，界面上只是"没翻"，测试不会失败；这里直接比对词条表。
 *  2. 几个主 UI（功能区页签/分组、右栏属性面板、命令行、点对话框、内核状态）
 *     在 en-US 下必须真的输出英文，不能是回退中文。
 *
 * 英文原文不写死在断言里（除少量稳定术语），而是与 translate('en-US', key) 比对，
 * 这样改机翻措辞不会误红；真正钉住的是"这块文案来自 catalog"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CAD_RIBBON_TABS, RIBBON_LAYOUT } from '../ribbon-layout.js'
import { createGeoObjectsPanel } from '../geo-panel.js'
import { commandDockDefaultOptions } from '../geo-commandline-dock.js'
import { COMMAND_OPTION_FAMILIES, formatOptionFamilyHelp } from '../geo-commandoptions.js'
import { GEO_KIND_LABELS } from '../geo-model.js'
import { SNAP_TYPE_LABELS } from '../geo-snap.js'
import { GEO_FILTER_TYPES } from '../geo-filter.js'
import { formatSubSelectionState } from '../geo-subobject.js'
import { createGeoBrowserPanel } from '../geo-browser.js'
import { openCircleDialog, openPointDialog } from '../geo-dialogs.js'
import { formatCommandHelp, commandLineRepeatEmptyHint } from '../geo-commandline.js'
import { formatKernelStatusText } from '../solid-api.js'
import { cad3dMessages } from '../messages.js'
import { localizeCommandTitle, setLocale, t, translate } from '../i18n.js'
import { createStubDocument } from './geo-browser-dom-stub.js'

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g

function keysOf(messages) {
  return Object.keys(messages).sort()
}

function placeholdersOf(text) {
  return new Set([...String(text).matchAll(PLACEHOLDER)].map((match) => match[1]))
}

/** 在英文下跑一段断言，结束后恢复中文（不污染同进程的其它用例）。 */
function inEnglish(run) {
  setLocale('en-US')
  try {
    run()
  } finally {
    setLocale('zh-CN')
  }
}

test('词条表 cad3d：中英 key 集合一致', () => {
  assert.deepEqual(
    keysOf(cad3dMessages['zh-CN']),
    keysOf(cad3dMessages['en-US']),
    'cad3d 缺少成对词条',
  )
  assert.ok(Object.keys(cad3dMessages['zh-CN']).length > 0)
})

test('词条表 cad3d：同一 key 的中英占位符集合一致', () => {
  for (const key of keysOf(cad3dMessages['zh-CN'])) {
    assert.deepEqual(
      [...placeholdersOf(cad3dMessages['en-US'][key])].sort(),
      [...placeholdersOf(cad3dMessages['zh-CN'][key])].sort(),
      `cad3d/${key} 的中英占位符不一致`,
    )
    assert.notEqual(cad3dMessages['en-US'][key].trim(), '', `cad3d/${key} 英文为空`)
  }
})

test('词条表 cad3d：命令 id 作为数据保留，不被翻译', () => {
  const commandIds = (text) =>
    [...String(text).matchAll(/cad3d\.[a-z0-9-]+(?:\.[a-z0-9-]+)*/g)].map((match) => match[0]).sort()
  for (const key of keysOf(cad3dMessages['zh-CN'])) {
    assert.deepEqual(
      commandIds(cad3dMessages['en-US'][key]),
      commandIds(cad3dMessages['zh-CN'][key]),
      `cad3d/${key} 的中英命令 id 不一致`,
    )
  }
  assert.match(
    cad3dMessages['en-US']['cad3d.commandoptions.could-not-parse-alias-definition-p0-expected'],
    /cad3d\.geo\.line/,
    '别名示例里的命令 id 必须保留',
  )
})

test('英文渲染：功能区页签与分组标签随 locale 变化（函数形式，不冻结启动语言）', () => {
  const annotate = CAD_RIBBON_TABS.find((tab) => tab.id === 'annotate')
  assert.equal(typeof annotate?.title, 'function')
  assert.equal(annotate.title(), '注释', '中文是源')
  inEnglish(() => {
    assert.equal(annotate.title(), 'Annotate')
    const fileGroup = [...RIBBON_LAYOUT.values()].find((entry) => entry.group === 'file' && entry.host !== true)
    assert.equal(typeof fileGroup?.groupLabel, 'function')
    assert.equal(fileGroup.groupLabel(), 'File')
  })
  assert.equal(annotate.title(), '注释', '切回中文后现算')
})

test('英文渲染：右栏属性面板标题与空态', () => {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const session = {
    getState: () => ({
      loaded: false,
      status: 'loading',
      lastError: null,
      document: null,
      selectedIds: [],
      selectedId: null,
    }),
    subscribe: () => () => {},
  }
  const panel = createGeoObjectsPanel(session)
  assert.equal(panel.title, '属性')
  let unmount
  try {
    inEnglish(() => {
      assert.equal(panel.title, translate('en-US', 'cad3d.panel.properties'))
      unmount = panel.mount(container)
      const text = container.textContent
      assert.match(text, /Properties/, '面板标题应为英文')
      assert.match(text, /No selection/, '选择摘要应为英文')
      assert.match(text, /Not loaded/, '对象计数应为英文')
      assert.match(text, /Loading geometry document/, '空态/加载态应为英文')
      assert.doesNotMatch(text, /属性|未加载|加载中/, `英文面板不应回退中文：${text}`)
    })
  } finally {
    unmount?.()
  }
  assert.equal(panel.title, '属性', '语言恢复后 getter 现算中文')
})

test('英文渲染：命令行帮助与空重复提示', () => {
  inEnglish(() => {
    assert.equal(
      formatCommandHelp([{ id: 'cad3d.create.box', title: 'Box', aliases: ['b'] }]),
      `Commands (1 total; type an alias and press Enter):\nb  Box`,
    )
    assert.equal(formatCommandHelp([]), 'No matching commands.')
    assert.equal(
      commandLineRepeatEmptyHint(),
      translate('en-US', 'cad3d.commandline.nothing-to-repeat-run-a-command-first-for'),
    )
    assert.doesNotMatch(commandLineRepeatEmptyHint(), /没有可重复/)
  })
})

test('英文渲染：功能区命令标题按当前语言现算（含省略号处理）', () => {
  const command = { id: 'cad3d.create.box', title: '立方体 1m' }
  assert.equal(localizeCommandTitle(command), '立方体 1m')
  inEnglish(() => {
    assert.equal(localizeCommandTitle(command), 'Box 1m')
    assert.equal(localizeCommandTitle({ id: 'cad3d.view.zoom-extents', title: '缩放全图' }), 'Zoom extents')
    // 没收录的旧命令原样返回，不把 key 冒到界面上。
    assert.equal(localizeCommandTitle({ id: 'cad3d.unknown.command', title: '未知命令' }), '未知命令')
  })
  assert.equal(localizeCommandTitle(command), '立方体 1m', '切回中文后现算')
})

test('英文渲染：命令坞默认选项（帮助/撤销/重做等）', () => {
  inEnglish(() => {
    const options = commandDockDefaultOptions()
    assert.equal(options[0]?.label, '? Help')
    assert.equal(options[0]?.title, 'List commands and options')
    assert.equal(options.find((option) => option.value === 'u')?.title, 'Undo (u / undo)')
    assert.equal(options.find((option) => option.value === 'ze')?.title, 'Zoom extents (ze / zoom)')
    assert.equal(options.find((option) => option.value === '?')?.value, '?', '命令值不能翻译')
  })
})

test('英文渲染：创建点对话框（标题、字段标签、按钮、说明）', () => {
  const doc = createStubDocument()
  const api = {
    openDialogShell(config) {
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      root.append(body, footer)
      api.opened = config
      api.handle = {
        root,
        body,
        footer,
        close() {},
        setError() {},
        setBusy() {},
        setOnSubmit() {},
        focusInitial() {},
      }
      return api.handle
    },
    notify() {},
  }
  const session = { create: async () => ({ ok: true, id: 'p1' }) }
  inEnglish(() => {
    const result = openPointDialog(api, { session })
    assert.deepEqual(result, { ok: true, opened: true })
    assert.equal(api.opened.title, 'Create point')
    assert.match(api.opened.description, /X \/ Y \/ Z/)
    const bodyText = api.handle.body.textContent
    const footerText = api.handle.footer.textContent
    assert.match(bodyText, /Decimals are allowed/, '对话框说明应为英文')
    assert.match(bodyText, /X/, 'X 轴字段标签保留')
    assert.match(footerText, /Cancel/, '取消按钮应为英文')
    assert.match(footerText, /Create/, '提交按钮应为英文')
    assert.doesNotMatch(api.opened.title + api.opened.description + bodyText + footerText, /创建点|取消|创建中/, '点对话框不应回退中文')
    assert.equal(t('cad3d.dialog.cancel'), 'Cancel')
    assert.equal(t('cad3d.dialog.create'), 'Create')
  })
})

test('英文渲染：前置条件不满足时的错误提示', () => {
  const messages = []
  const api = {
    notify(message, kind) {
      messages.push({ message, kind })
    },
  }
  inEnglish(() => {
    const result = openCircleDialog(api, { session: {}, centerId: '' })
    assert.equal(result.ok, false)
    assert.match(result.message, /Picking a point as the circle center is required/)
    assert.doesNotMatch(result.message, /创建圆需要/)
    assert.equal(messages[0]?.message, result.message)
    assert.equal(messages[0]?.kind, 'error')
  })
})

test('英文渲染：命令选项帮助（getter 现算，标题/描述/逐项 hint）', () => {
  assert.equal(COMMAND_OPTION_FAMILIES.cplane.title, '工作平面')
  inEnglish(() => {
    assert.equal(COMMAND_OPTION_FAMILIES.cplane.title, 'CPlane')
    assert.equal(COMMAND_OPTION_FAMILIES.cplane.description, 'Switch/set/save named CPlanes.')
    assert.equal(COMMAND_OPTION_FAMILIES.cplane.options[0].hint, 'Return to the world XY plane')
    const help = formatOptionFamilyHelp('cplane')
    assert.match(help, /^CPlane/)
    assert.match(help, /Return to the world XY plane/)
    assert.doesNotMatch(help, /回到世界|查看单个/, '英文帮助不应回退中文')
  })
  assert.equal(COMMAND_OPTION_FAMILIES.cplane.title, '工作平面', '切回中文后 getter 现算')
})

test('英文渲染：面板依赖的类型标签与子对象状态（getter 现算）', () => {
  assert.equal(GEO_KIND_LABELS['nurbs-curve'], 'NURBS 曲线')
  assert.equal(SNAP_TYPE_LABELS.endpoint, '端点')
  assert.equal(GEO_FILTER_TYPES[0].label, '点')
  assert.equal(formatSubSelectionState({ mode: false }), '子对象：关')
  inEnglish(() => {
    assert.equal(GEO_KIND_LABELS['nurbs-curve'], 'NURBS curve')
    assert.equal(GEO_KIND_LABELS.polysurface, 'Polysurface')
    assert.equal(SNAP_TYPE_LABELS.endpoint, 'Endpoint')
    assert.equal(SNAP_TYPE_LABELS.midpoint, 'Midpoint')
    assert.equal(GEO_FILTER_TYPES[0].label, 'Point')
    assert.equal(GEO_FILTER_TYPES[1].label, 'Line')
    assert.equal(formatSubSelectionState({ mode: false }), 'Sub-object: off')
  })
  assert.equal(GEO_KIND_LABELS['nurbs-curve'], 'NURBS 曲线', '标签表切回中文后现算')
  assert.equal(SNAP_TYPE_LABELS.endpoint, '端点')
})

test('英文渲染：左栏项目浏览器标题随 locale 变化', () => {
  const panel = createGeoBrowserPanel({}, {})
  assert.equal(panel.title, '项目浏览器')
  inEnglish(() => {
    assert.equal(panel.title, 'Project browser')
  })
  assert.equal(panel.title, '项目浏览器')
})

test('英文渲染：内核状态栏文案', () => {
  inEnglish(() => {
    assert.equal(formatKernelStatusText({ ready: false }), '3D kernel not ready')
    assert.match(formatKernelStatusText({ ready: true, bodyCount: 2, heapBytes: 1024 * 1024 }), /^3D kernel · 2 bodies · 1\.0 MB$/)
  })
})
