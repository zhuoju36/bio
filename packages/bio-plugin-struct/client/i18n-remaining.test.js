/**
 * 命令面板 / 只读参数表 / 导入类型表的英文渲染冒烟。
 *
 * 关键词（`轴线`、`三点弧` 等）是命令输入语法的一部分，必须保持中文匹配，
 * 不随界面语言改变；这里同时钉住"显示标签是英文、匹配关键字仍可用"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AXES_IMPORT_KIND_LABELS } from './axes-import-dialog.js'
import { AXES_CURVE_VIEW_LABELS } from './axes-curve-view.js'
import { parseAxisKeyword } from './axis-draw.js'
import { balanceCheck } from './balance.js'
import { buildEndDisplacementIndex } from './deformation.js'
import { modeAvailability } from './mode.js'
import { buildSectionProfile } from './section-profile.js'
import { createStructCommandProvider } from './command-provider.js'
import { setLocale, translate } from './i18n.js'

const CJK = /[\u4e00-\u9fff]/

test('英文 UI：命令标题/说明/步骤/选项、只读参数表与导入类型表不再出现中文', () => {
  setLocale('en-US')
  try {
    const provider = createStructCommandProvider({ viewportOf: () => null })
    for (const command of provider.commands()) {
      const texts = [
        command.title,
        command.description,
        ...(Array.isArray(command.meta?.steps) ? command.meta.steps : []),
        ...(Array.isArray(command.meta?.options) ? command.meta.options : []),
        ...(Array.isArray(command.meta?.variants)
          ? command.meta.variants.flatMap((variant) => [
              variant.label,
              ...(Array.isArray(variant.steps) ? variant.steps : []),
            ])
          : []),
      ]
      for (const text of texts) {
        assert.equal(typeof text, 'string')
        assert.doesNotMatch(text, CJK, `命令 ${command.id} 的显示文案仍含中文：${text}`)
      }
    }
    assert.doesNotMatch(provider.dock.tab.title, CJK)
    assert.doesNotMatch(provider.dock.placeholder, CJK)
    assert.equal(provider.dock.tab.title, translate('en-US', 'struct.auto.eb0cb942f4'))

    for (const [name, value] of Object.entries(AXES_CURVE_VIEW_LABELS)) {
      if (typeof value === 'string' && CJK.test(value)) {
        assert.fail(`AXES_CURVE_VIEW_LABELS.${name} 仍含中文：${value}`)
      }
    }
    for (const [kind, label] of Object.entries(AXES_IMPORT_KIND_LABELS)) {
      assert.doesNotMatch(label, CJK, `AXES_IMPORT_KIND_LABELS.${kind} 仍含中文`)
    }
    // 输入关键字不是界面文案：中文关键字必须继续可解析。
    assert.equal(parseAxisKeyword('三点弧'), 'three-point')
    assert.equal(parseAxisKeyword('全部'), 'all')
  } finally {
    setLocale('zh-CN')
  }
})


test('英文 UI：结果/截面/平衡校核/变形诊断的错误原因不再出现中文', () => {
  setLocale('en-US')
  try {
    const messages = [
      balanceCheck().problem,
      modeAvailability(undefined),
      buildSectionProfile(undefined).issue.detail,
      buildEndDisplacementIndex('bad').error,
    ]
    for (const message of messages) {
      assert.equal(typeof message, 'string')
      assert.doesNotMatch(message, CJK, `错误原因仍含中文：${message}`)
    }
  } finally {
    setLocale('zh-CN')
  }
})
