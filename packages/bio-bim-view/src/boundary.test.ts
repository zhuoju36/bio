/**
 * 包边界与导出面回归（ADR-0058 §2）。
 *
 * `bio-bim-view` 是**纯逻辑**包：不依赖 three / DOM / Node，只导出 BIM 视图
 * 的纯函数与常量。这里读源码与 package.json 钉住三件事：
 *  1. 运行时导出面不漂移（调用方按这些名字组合视图状态）；
 *  2. 源码没有 import/require，不把 three/DOM/Node 拖进浏览器包；
 *  3. package.json 不声明任何运行时依赖。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import * as view from './index.ts'

const SOURCE = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
const PACKAGE_JSON = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as Record<string, unknown>

const EXPECTED_EXPORTS = [
  'DISCIPLINE_LABELS',
  'KIND_LABELS',
  'PROPERTY_COLOR_STATUS_LABELS',
  'PROPERTY_CONFLICT_COLOR',
  'PROPERTY_UNSET_COLOR',
  'buildSpatialIndex',
  'classifyPropertyValues',
  'colorForPropertyValue',
  'colorForType',
  'defaultCollapsedIds',
  'disciplineIcon',
  'disciplineLabel',
  'elementIsVisible',
  'elementLabel',
  'flattenLinkTrees',
  'flattenTree',
  'formatBytes',
  'formatElapsed',
  'hslToRgb',
  'linkRowId',
  'nodeLabel',
  'nodeMatches',
  'normalizePropertyColorRule',
  'propertyColorForValues',
  'projectFilterText',
  'projectSummaryText',
  'selectionKey',
  'splitSelectionKey',
  'typeLabel',
  'visibleElementCount',
  'visibleElementIds',
].sort()

test('导出面：与 ADR-0058 约定的纯逻辑 API 完全一致', () => {
  assert.deepEqual(Object.keys(view).sort(), EXPECTED_EXPORTS)
})

test('包边界：源码没有任何 import / require（three/DOM/Node 都不会被拖进来）', () => {
  const importLines = SOURCE.split('\n').filter((line) =>
    /^\s*(?:import\b|export\b[\s\S]*\bfrom\s+['"])/.test(line),
  )
  assert.deepEqual(importLines, [], '纯逻辑源码不应出现 import/export ... from')
  assert.doesNotMatch(SOURCE, /\brequire\s*\(/, '纯逻辑源码不应出现 require()')
  assert.doesNotMatch(SOURCE, /^\s*import\s*\(/m, '纯逻辑源码不应动态 import()')
})

test('包边界：package.json 不声明任何运行时依赖', () => {
  assert.equal(PACKAGE_JSON['name'], '@building-in-one/bio-bim-view')
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const value = PACKAGE_JSON[field]
    const empty =
      value === undefined ||
      (typeof value === 'object' && value !== null && Object.keys(value).length === 0)
    assert.equal(empty, true, `${field} 必须缺失或为空；纯逻辑包不能依赖 three/DOM/Node 包`)
  }
  const exportsField = PACKAGE_JSON['exports']
  assert.deepEqual(exportsField, {
    '.': {
      types: './dist/index.d.ts',
      default: './dist/index.js',
    },
  })
})
