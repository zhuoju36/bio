/**
 * 跨四个结构插件的词条自检：中英成对、非空、占位符一致、英文里不残留中文。
 *
 * 为什么放在工作台：它已经是现有 i18n 自检的落点，且不导入任何 UI 代码，
 * 只读取各插件导出的 catalog。任何一边漏词条/漏英文都会在这里变红。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { structMessages } from '../../../bio-plugin-struct/client/messages.js'
import { workbenchMessages } from '../messages.js'
import { drawingsMessages } from '../../../bio-plugin-struct-drawings/client/messages.js'
import { multistoryMessages } from '../../../bio-plugin-struct-multistory/client/i18n.js'

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g
const CJK = /[\u4e00-\u9fff]/

function keysOf(messages) {
  return Object.keys(messages['zh-CN']).sort()
}

function placeholdersOf(text) {
  return new Set([...String(text).matchAll(PLACEHOLDER)].map((match) => match[1]))
}

for (const [name, messages] of [
  ['struct', structMessages],
  ['workbench', workbenchMessages],
  ['struct-drawings', drawingsMessages],
  ['struct-multistory', multistoryMessages],
]) {
  test(`词条表 ${name}：中英 key 集合一致且值非空`, () => {
    assert.deepEqual(keysOf(messages), Object.keys(messages['en-US']).sort(), `${name} 缺少成对词条`)
    for (const key of keysOf(messages)) {
      assert.equal(typeof messages['zh-CN'][key], 'string', `${name}/${key} 缺中文`)
      assert.equal(typeof messages['en-US'][key], 'string', `${name}/${key} 缺英文`)
      assert.notEqual(messages['zh-CN'][key].trim(), '', `${name}/${key} 中文为空`)
      assert.notEqual(messages['en-US'][key].trim(), '', `${name}/${key} 英文为空`)
      assert.doesNotMatch(messages['en-US'][key], CJK, `${name}/${key} 的英文仍含中文`)
    }
  })

  test(`词条表 ${name}：同一 key 的中英占位符集合一致`, () => {
    for (const key of keysOf(messages)) {
      assert.deepEqual(
        [...placeholdersOf(messages['en-US'][key])].sort(),
        [...placeholdersOf(messages['zh-CN'][key])].sort(),
        `${name}/${key} 的中英占位符不一致`,
      )
    }
  })
}
