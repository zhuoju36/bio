/**
 * demo 装配层：BIM 视图纯逻辑包（ADR-0058 §2）的浏览器接线。
 *
 * `bio-plugin-bim` 的客户端模块按裸模块名 `@building-in-one/bio-bim-view`
 * import；importmap 少一条或服务端没下发 `/vendor/bio-bim-view/`，浏览器会在
 * 模块加载阶段直接失败。这里与 `viewport-facade-wiring.test.ts` 同口径，用
 * 源码断言钉住这两处接线（不要在 Node 测试里 import 浏览器模块）。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const INDEX_HTML = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
const SERVER = readFileSync(new URL('../server.ts', import.meta.url), 'utf8')
const PLUGIN_TOOLS = readFileSync(
  new URL('../../../packages/bio-plugin-bim/client/tools.js', import.meta.url),
  'utf8',
)

test('demo：importmap 映射 @building-in-one/bio-bim-view 到构建产物', () => {
  assert.match(
    INDEX_HTML,
    /"@building-in-one\/bio-bim-view":\s*"\/vendor\/bio-bim-view\/index\.js"/,
    'index.html 的 importmap 必须映射 BIM 视图纯逻辑包，否则插件客户端的裸模块名解析失败',
  )
})

test('demo：服务端下发 bio-bim-view 构建产物并在启动时校验存在', () => {
  assert.match(SERVER, /resolvePackageDistDir\(\s*'@building-in-one\/bio-bim-view'/)
  assert.match(SERVER, /pathname\.startsWith\('\/vendor\/bio-bim-view\/'\)/)
  assert.match(SERVER, /join\(BIO_BIM_VIEW_DIST, name\)/)
  assert.match(
    SERVER,
    /\['BIM 视图纯逻辑构建产物', join\(BIO_BIM_VIEW_DIST, 'index\.js'\)\]/,
    '启动校验必须覆盖新包，缺构建产物时像其它 vendor 包一样明确失败',
  )
})

test('demo：BIM 插件客户端消费新包而不是本地 logic.js', () => {
  assert.match(
    PLUGIN_TOOLS,
    /from\s+'@building-in-one\/bio-bim-view'/,
    '插件客户端必须从独立的纯逻辑包 import，避免本地再保留一份实现',
  )
})
