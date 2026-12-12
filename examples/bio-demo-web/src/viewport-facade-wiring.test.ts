/**
 * demo 装配层：**`api.viewport` 真的挂上了 facade**（M0，ADR-0064 §3）。
 *
 * `public/app.js` 是浏览器模块（顶层副作用 + DOM），Node 里不能直接 import；
 * 这里读源码钉住"宿主把视口服务放进 facade"这条接线，并用**真的**
 * `createViewportService()`（同一个包构建产物）钉住 facade 消费者依赖的方法面。
 *
 * 为什么值得单独锁：
 *  - 少了 `api.viewport`，日照插件（M1）只会静默降级成"没有主视口"，真机验收
 *    才发现页面少一个页签；
 *  - importmap 少了 `@building-in-one/bio-viewport`，`app.js` 会在模块加载阶段
 *    直接抛错（浏览器里白屏），这是比功能缺失更贵的回归。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { createViewportService } from '@building-in-one/bio-viewport'

const APP_JS = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
const INDEX_HTML = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')

test('demo：app.js 经 importmap 的包路径创建视口服务并放进 api', () => {
  assert.match(
    APP_JS,
    /from\s+'@building-in-one\/bio-viewport'/,
    'app.js 必须从 @building-in-one/bio-viewport 取 createViewportService（走 importmap，不写死 /vendor 路径）',
  )
  assert.match(APP_JS, /createViewportService\s*\(\s*\)/, 'app.js 必须真的创建视口服务实例')
  assert.match(
    APP_JS,
    /const api = \{[\s\S]*?\bviewport:\s*viewportService,/,
    'api 对象必须把视口服务挂到 viewport 字段（插件只能通过 facade 拿它）',
  )
  assert.match(
    APP_JS,
    /window\.__bioViewport\s*=\s*viewportService/,
    '验收钩子：M1 真机验收要能直接读同一份视口服务',
  )
})

test('demo：页面 importmap 映射 @building-in-one/bio-viewport（与 CAD3D 同一份内核）', () => {
  assert.match(
    INDEX_HTML,
    /"@building-in-one\/bio-viewport":\s*"\/vendor\/bio-viewport\/index\.js"/,
    'index.html 的 importmap 必须映射视口内核，否则 app.js 的裸模块名解析失败',
  )
})

test('demo：facade 上的视口服务方法面（消费者按这个形状降级）', () => {
  const service = createViewportService()
  assert.equal(typeof service.attachHost, 'function')
  assert.equal(typeof service.registerSceneProvider, 'function')
  assert.equal(typeof service.registerPickProvider, 'function')
  assert.equal(typeof service.registerOverlayProvider, 'function')
  assert.equal(typeof service.registerSceneMeshSource, 'function')
  assert.equal(typeof service.sceneMesh, 'function')
  assert.equal(typeof service.onSceneMeshChange, 'function')
  assert.equal(service.attached, false, '宿主还没建，服务未附着')
  assert.equal(service.sceneMesh(), null, '没有 CAD3D 来源时没有快照')
})
