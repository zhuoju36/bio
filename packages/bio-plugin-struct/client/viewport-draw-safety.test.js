/**
 * 视口点画 / 结果叠加的提前返回安全断言（ADR-0076 F-13 / F-21）。
 *
 * `viewport.js` 依赖 three 与 DOM，Node 里不能 import；按仓库既有做法用源码
 * 块断言钉住"提前返回必须复位 drawState"等接线。算法本身在 draw.js /
 * auto-surface.js 里另有单元测试。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const CLIENTS = dirname(fileURLToPath(import.meta.url))

function sourceBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `viewport.js 里找不到：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.notEqual(end, -1, `viewport.js 里找不到块结束标记：${endMarker}`)
  return source.slice(start, end)
}

function source() {
  return readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
}

test('viewport.js：submitMember / submitSurface 锁定或无法解析端点时复位 drawState', () => {
  const text = source()
  const member = sourceBlock(text, 'const submitMember = async () => {', 'const submitLinkCreate = async () => {')
  assert.match(
    member,
    /if \(reportLocked\('draw'\)\) \{[\s\S]{0,200}?applyDrawState\(continueDrawMode\(drawState\)\)/,
  )
  assert.match(
    member,
    /if \(resolved === undefined\) \{[\s\S]{0,200}?applyDrawState\(continueDrawMode\(drawState\)\)/,
  )
  const surface = sourceBlock(text, 'const submitSurface = async () => {', 'const openAutoSurfacePanel = (found) => {')
  assert.match(
    surface,
    /if \(reportLocked\('draw'\)\) \{[\s\S]{0,200}?applyDrawState\(continueDrawMode\(drawState\)\)/,
  )
})

test('viewport.js：submitLinkCreate 锁定拦截也复位 drawState', () => {
  const text = source()
  const link = sourceBlock(text, 'const submitLinkCreate = async () => {', 'const submitLink = async () => {')
  assert.match(
    link,
    /if \(reportLocked\('link'\)\) \{[\s\S]{0,200}?applyDrawState\(continueDrawMode\(drawState\)\)/,
  )
})

test('viewport.js：模态叠加检查 modesOmitted；surfaceSections 有数组守卫', () => {
  const text = source()
  const modeOverlay = sourceBlock(
    text,
    'const hasModeOverlay = () => {',
    '/** 实体构件/板是否可见',
  )
  assert.match(modeOverlay, /modeSourceAvailability\(source\.data, source\.kind\) === null/)

  const fillSelect = sourceBlock(text, 'const fillSelect = (select, items, labelOf) => {', 'const syncMemberKindFields = () => {')
  assert.match(fillSelect, /const choices = Array\.isArray\(items\) \? items : \[\]/)

  const surfacePanel = sourceBlock(text, 'const openSurfacePanel = (mode) => {', 'const submitSurface = async () => {')
  assert.match(surfacePanel, /const surfaceSections = Array\.isArray\(project\.surfaceSections\)/)
  const autoPanel = sourceBlock(text, 'const openAutoSurfacePanel = (found) => {', 'const runAutoSurface = () => {')
  assert.match(autoPanel, /const surfaceSections = Array\.isArray\(project\.surfaceSections\)/)
})

test('viewport.js：连接编辑对话框有 β / linkAxes / linkGround / linkPropertyId / 端点 joint 输入，并随 payload 发送', () => {
  const text = source()
  const dialog = sourceBlock(text, 'const buildLinkDialog = () => {', 'const openLinkDialog = (draft) => {')
  for (const marker of [
    'bio-link-beta',
    'bio-link-property',
    'bio-link-ground',
    'bio-link-axes-',
    'bio-link-joint-1',
    'bio-link-joint-2',
  ]) {
    assert.ok(dialog.includes(marker), `连接编辑对话框缺少 ${marker}`)
  }
  const open = sourceBlock(text, 'const openLinkEditDialog = (link) => {', 'const submitLink = async () => {')
  assert.match(open, /linkPropertyId: member\.linkPropertyId/)
  assert.doesNotMatch(open, /stiffness:/, '连接编辑不再读取 / 传递成员级六刚度')
  assert.match(open, /linkAxes: member\.linkAxes/)
  assert.match(open, /linkGround: ground/)
  assert.match(open, /joints,/)
  const submit = sourceBlock(text, 'const submitLink = async () => {', 'const onLinkEditRequest =')
  assert.match(submit, /linkBetaFromInput\(/)
  assert.match(submit, /linkAxesFromInputs\(/)
  assert.match(submit, /linkPropertySelection\(/)
  assert.match(submit, /linkPropertyId: propertyId/)
  assert.match(submit, /options\.joints = joints/)
  assert.match(submit, /options\.linkGround = ground/)
  assert.doesNotMatch(submit, /stiffness/, '提交体不再携带六刚度简写')
})

test('viewport.js：连接 UI 无内联六刚度入口，新建 / 编辑提交只走 linkPropertyId', () => {
  const text = source()
  for (const removed of [
    'bio-link-k-',
    'bio-link-group-translation',
    'bio-link-group-rotation',
    'bio-link-note-zero',
    'LINK_AXIS_INPUT_CLASS',
    'stiffnessFromInputs',
    'stiffnessFromLink',
    'LINK_AXES',
    'property-none',
  ]) {
    assert.equal(text.includes(removed), false, `viewport.js 仍残留连接六刚度入口：${removed}`)
  }

  const dialog = sourceBlock(text, 'const buildLinkDialog = () => {', 'const openLinkDialog = (draft) => {')
  assert.match(dialog, /bio-link-property/)
  assert.match(dialog, /bio-link-beta/)
  const createPanel = sourceBlock(
    text,
    'const buildLinkCreatePanel = () => {',
    'const openLinkCreatePanel = () => {',
  )
  assert.match(createPanel, /bio-link-property/)
  assert.match(createPanel, /width:232px/, '绘制连接浮窗必须保持紧凑宽度')
  assert.match(createPanel, /bio-link-header/, '标题与关闭按钮同一行，避免额外占高')
  assert.doesNotMatch(createPanel, /min-width:360px|max-width:min\(440px/)
  assert.doesNotMatch(
    createPanel,
    /bio-link-property-note|struct\.link\.note\.property|连接必须引用连接属性库/,
    '绘制连接浮窗不再显示多余的连接属性说明文字',
  )
  assert.doesNotMatch(createPanel, /stiffness|刚度/, '新建浮窗不得有六刚度输入 / 校验')

  const opened = sourceBlock(
    text,
    'const openLinkCreatePanel = () => {',
    'const submitLinkCreate = async () => {',
  )
  assert.match(opened, /linkPropertySelection\(properties, ''\)/, '进入绘制时校验无属性 / 未选择')
  assert.match(opened, /applyLinkPropertyOptions\(propertySelect, properties, ''\)/, '进入绘制时回到占位项，不自动选第一条')

  const create = sourceBlock(
    text,
    'const submitLinkCreate = async () => {',
    'const openLinkEditDialog = (link) => {',
  )
  assert.match(create, /linkPropertySelection\(/, '新建提交前必须校验已选连接属性')
  assert.match(create, /linkPropertyId: propertyId/)
  assert.doesNotMatch(create, /stiffness|刚度/, '新建提交体不得携带六刚度简写')
  assert.ok(
    create.indexOf('linkPropertySelection(') < create.indexOf("postDraw('/api/struct/joints'"),
    '校验未通过时不得先写端点 joint',
  )
})
