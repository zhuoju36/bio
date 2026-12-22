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
