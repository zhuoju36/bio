/**
 * 结构化阶段编辑器的**对话框接线**冒烟测试（P7.3）。
 *
 * 纯模型在 `stage-editor.test.js`；这里证明界面真的把行、按钮、错误与预览
 * 接上了（Node DOM 替身）：增删阶段 / 改名 / 上移下移 / 编组多选 / 从当前
 * 选择加入 / 模式切换 / 非法 JSON 不覆盖结构 / 红框定位。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openCaseDialog } from '../case-dialog.js'
import { setLocale } from '../i18n.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'

setLocale('zh-CN')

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
      close() {
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function document() {
  return {
    name: '结构化阶段',
    members: [
      { id: 1, kind: 'frame', groupIds: [12] },
      { id: 2, kind: 'frame', groupIds: [12] },
      { id: 3, kind: 'frame', groupIds: [] },
    ],
    groups: [{ id: 12, kind: 'group', name: '首段组', membership: 'explicit', attributes: {} }],
    patterns: [{ id: 1, name: '恒载样式', kind: 'dead', loads: [] }],
    loadCases: [],
    frameSections: [],
    materials: [],
    supports: [],
    loadCombinations: [],
    analysisConfig: { discretization: {}, assumptions: {} },
  }
}

function openStaged(options = {}) {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const source = {
    document: () => document(),
    async saveCase() {
      return { ok: true }
    },
  }
  const api = {
    openDialog: host.openDialog,
    ui: createTestDialogUi(doc),
    notify() {},
    setStatus() {},
  }
  openCaseDialog(api, { source, defaultType: 'staged-construction', ...options })
  const record = host.last()
  byClass(record.root, 'case-name').value = '施工'
  byClass(record.root, 'case-name').dispatch('input')
  return { record, doc }
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.ok(found.length > 0, `找不到 .${className}`)
  return found[0]
}

function maybe(root, className) {
  return findByClass(root, className)[0]
}

test('UI：新建 staged 工况默认结构化；加阶段 / 改名 / 上移 / 删除都作用到行', () => {
  const { record } = openStaged()
  const cards = () => findByClass(record.root, 'case-stage-card')
  assert.equal(cards().length, 1, '默认一个阶段')
  assert.ok(maybe(record.root, 'case-stage-mode-structured'), '默认结构化模式')
  assert.equal(maybe(record.root, 'case-param-spec-stagesText'), undefined, '默认不渲染 JSON 文本域')

  byClass(record.root, 'case-stage-add').dispatch('click')
  assert.equal(cards().length, 2)
  const secondName = byClass(record.root, 'case-stage-name-1')
  secondName.value = '第 2 段'
  secondName.dispatch('input')

  // 上移：第 2 个阶段变成第 1 个（数组顺序 = 施工顺序）。
  byClass(record.root, 'case-stage-up-1').dispatch('click')
  assert.equal(byClass(record.root, 'case-stage-name-0').value, '第 2 段')

  byClass(record.root, 'case-stage-delete-0').dispatch('click')
  assert.equal(cards().length, 1)
})

test('UI：从当前选择加入激活 / 编组多选 / 荷载行', () => {
  const { record } = openStaged({ selectedMemberIds: [3] })
  byClass(record.root, 'case-stage-add-current-0').dispatch('click')
  assert.ok(maybe(record.root, 'case-stage-chip-3'), '选中构件以 chip 显示')

  const select = byClass(record.root, 'case-stage-groups-0-activateGroups')
  const option = select.children.find((entry) => entry.value === '12')
  assert.ok(option !== undefined, '显式编组进下拉')
  assert.ok(option.textContent.includes('首段组') && option.textContent.includes('2 根'), option.textContent)
  option.selected = true
  select.dispatch('change')

  byClass(record.root, 'case-stage-load-add-0').dispatch('click')
  assert.ok(maybe(record.root, 'case-stage-load-0-0'), '荷载行已添加')
  const preview = byClass(record.root, 'case-stage-preview-0')
  assert.ok(preview.textContent.includes('3 个构件'), `预览应有并集计数：${preview.textContent}`)
  assert.ok(preview.textContent.includes('首段组') || preview.textContent.includes('#12'), preview.textContent)
})

test('UI：模式切换双向同步；非法 JSON 报错且不覆盖结构化行', () => {
  const { record } = openStaged()
  byClass(record.root, 'case-stage-name-0').value = '结构里改名'
  byClass(record.root, 'case-stage-name-0').dispatch('input')

  byClass(record.root, 'case-stage-mode-json').dispatch('click')
  const area = byClass(record.root, 'case-param-spec-stagesText')
  assert.ok(area.value.includes('结构里改名'), '切到 JSON 看到当前结构的序列化')

  area.value = '[{'
  area.dispatch('input')
  byClass(record.root, 'case-stage-mode-structured').dispatch('click')
  const status = byClass(record.root, 'case-stage-mode-status')
  assert.equal(status.hidden, false, '非法 JSON 切回结构要显示可读错误')
  assert.ok(status.textContent.length > 0)
  // 仍在 JSON 模式，结构编辑的内容没有被覆盖。
  assert.ok(maybe(record.root, 'case-param-spec-stagesText') !== undefined, '留在 JSON 模式')

  // 修好 JSON 再切回：结构与 JSON 一致（重新取节点：上一次切回失败时整个
  // 参数区已被重画，旧引用不再挂在新 DOM 上）。
  const fixed = byClass(record.root, 'case-param-spec-stagesText')
  fixed.value = JSON.stringify([{ name: 'JSON 名', activates: [1] }])
  fixed.dispatch('input')
  byClass(record.root, 'case-stage-mode-structured').dispatch('click')
  assert.equal(byClass(record.root, 'case-stage-name-0').value, 'JSON 名')
})

test('UI：结构化校验把红框与阶段级问题画出来（未知组 999）', () => {
  const { record } = openStaged()
  const select = byClass(record.root, 'case-stage-groups-0-activateGroups')
  // 模拟悬空引用（文档里被删掉的组）
  const option = record.root.ownerDocument.createElement('option')
  option.value = '999'
  option.textContent = '#999'
  option.selected = true
  select.append(option)
  select.dispatch('change')

  const issues = byClass(record.root, 'case-stage-issues-0')
  assert.equal(issues.hidden, false)
  assert.ok(issues.textContent.includes('999'), issues.textContent)
  const ok = byClass(record.root, 'case-ok')
  assert.equal(ok.disabled, true, '有校验错误时「确定」禁用')
  assert.equal(select.getAttribute('aria-invalid'), 'true', '红框打在具体字段上')
})
