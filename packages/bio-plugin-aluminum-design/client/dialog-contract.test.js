/**
 * 对话框尺寸 / 表单结构契约（源码级断言）。
 *
 * 规范 §4.4 的宽度四档与 auto 高度是**风格约定**，没有运行时断言就会在
 * 下一次改动里悄悄退回 1280 写死宽度。这里把关键口径钉在源码上：
 *  - 自建壳宽度 400/520/720/900，body 12px（与宿主壳同一对齐线）；
 *  - 结果对话框只用 xwide(900) + **auto 高度**（理由写在 panel.js）；
 *  - 计算过程不写死高度；导出已并入结果对话框的「导出报告」页签；
 *  - 表单对话框统一用本地 form-kit 的行内结构，不再出现纵向字段类。
 *  - 对话框默认非模态（只有运行进度显式 modal）；稳定 id + 重复打开预检；
 *    footer 按钮 md；整体错误进平台错误条；已选成员表虚拟化。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const ui = readFileSync(new URL('./ui.js', import.meta.url), 'utf8')
const panel = readFileSync(new URL('./panel.js', import.meta.url), 'utf8')
const dialogs = readFileSync(new URL('./dialogs.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
const progress = readFileSync(new URL('./progress-dialog.js', import.meta.url), 'utf8')
const dataTable = readFileSync(new URL('./data-table.js', import.meta.url), 'utf8')

test('自建对话框壳：宽度四档 + body 12px 对齐', () => {
  assert.match(ui, /\.bio-aluminum-dialog\{[^}]*width:520px/)
  assert.match(ui, /\.bio-aluminum-dialog\.is-compact\{width:400px\}/)
  assert.match(ui, /\.bio-aluminum-dialog\.is-wide\{width:720px\}/)
  assert.match(ui, /\.bio-aluminum-dialog\.is-xwide\{width:900px\}/)
  assert.match(ui, /\.bio-aluminum-body\{[^}]*padding:var\(--bio-dialog-padding\)/)
  assert.doesNotMatch(ui, /width:760px|width:1080px|width:1320px/, '不再写 760/1080/1320 散点宽度')
  assert.doesNotMatch(ui, /\.bio-aluminum-body\{[^}]*padding:var\(--bio-space-4\)/, 'body 不再叠加 16px')
})

test('结果对话框：xwide(900) + auto 高度，不写死宽度/高度', () => {
  const start = panel.indexOf("title: t('aluminum.ui.aluminum-design-results')")
  assert.ok(start > 0, '结果对话框入口存在')
  const block = panel.slice(start - 160, start + 900)
  assert.match(block, /size: 'xwide'/)
  assert.doesNotMatch(block, /(?:^|\n)\s*height:\s*\d+/, '结果对话框使用 auto 高度')
  assert.doesNotMatch(block, /width:\s*1280/, '不得写死 width:1280')
  assert.match(block, /高度按规范默认 \*\*auto\*\*|max-height:88vh/)
})

test('计算过程：宽度用 wide；导出报告已并入结果对话框页签', () => {
  const detail = panel.indexOf("title: t('aluminum.ui.member-memberid-calculation-steps', { memberId: memberId })")
  assert.ok(detail > 0, '计算过程入口存在')
  assert.match(panel.slice(detail, detail + 140), /size: 'wide'/)
  assert.doesNotMatch(dialogs, /openExportDialog|export-aluminum-design-report/, '独立导出对话框已移除')
  assert.match(panel, /ALUMINUM_RESULT_TABS = Object\.freeze\(\[[^\]]*'export'[^\]]*\]\)/)
  assert.match(panel, /const renderExport = \(\) =>/)
  assert.match(panel, /aluminumApi\.report\(format/)
  assert.doesNotMatch(index, /id: 'aluminum\.export'/, 'Ribbon 不再注册导出报告命令')
})

test('表单对话框：统一本地 form-kit 行内结构，没有纵向字段残留', () => {
  assert.match(dialogs, /class: 'bio-form-grid'/)
  assert.match(dialogs, /formRow\(api,/)
  assert.doesNotMatch(dialogs, /\bfield\(/, '旧 field() 已删除')
  assert.doesNotMatch(dialogs, /bio-aluminum-grid|bio-aluminum-field|bio-aluminum-label-row/, '旧纵向字段类已删除')
  assert.doesNotMatch(ui, /bio-aluminum-hint|bio-aluminum-label-row/, '旧自绘 hint popover 已删除')
  assert.doesNotMatch(dialogs, /paramHint|bio-aluminum-hint/, '旧 ? 实现已删除')
})

test('构件选型对话框支持关键词实时筛选并显示匹配计数', () => {
  assert.match(dialogs, /type: 'search'/)
  assert.ok(dialogs.includes("t('aluminum.ui.matched-total-members-matched', { matched: filtered.length, total: members.length })"), '匹配计数走词条（占位符带实际计数）')
})

test('默认非模态：只有运行进度显式 modal，平台/回退壳都只在 modal:true 时遮挡', () => {
  assert.match(ui, /modal: options\.modal === true,/, '平台壳不再无条件 modal:true')
  assert.match(ui, /const modal = options\.modal === true/, '回退壳按显式 modal 判定')
  assert.match(ui, /class: modal \? 'bio-aluminum-mask' : 'bio-aluminum-dialog-layer'/, '非模态不铺遮罩')
  assert.match(ui, /if \(modal\) dialogProps\['aria-modal'\] = 'true'/, 'aria-modal 只在模态时声明')
  assert.match(ui, /if \(!modal \|\| event\.key !== 'Tab'\) return/, '焦点陷阱只在模态启用')
  assert.match(ui, /\.bio-aluminum-dialog-layer\{[^}]*pointer-events:none/, '非模态承载层不拦背景指针')
  assert.doesNotMatch(ui, /'aria-modal':\s*'true'/, '回退壳不再静态写死 aria-modal')
  assert.doesNotMatch(dialogs, /modal:\s*true/, '首选项/设计组/覆盖项/构件选择默认非模态')
  assert.doesNotMatch(panel, /modal:\s*true/, '结果/计算过程默认非模态')
  assert.match(progress, /modal: true/, '只有运行进度显式模态')
})

test('稳定 id：按功能/构件区分，打开前预检重复窗口', () => {
  assert.match(dialogs, /PREFERENCES_DIALOG_ID = 'bio-aluminum\.preferences'/)
  assert.match(dialogs, /DESIGN_GROUPS_DIALOG_ID = 'bio-aluminum\.design-groups'/)
  assert.match(dialogs, /MEMBER_PICKER_DIALOG_ID = 'bio-aluminum\.member-picker'/)
  assert.match(dialogs, /bio-aluminum\.member-overrides\.member\.\$\{options\.memberId\}/)
  assert.match(dialogs, /bio-aluminum\.member-overrides\.group\.\$\{options\.groupId\}\.member\.\$\{options\.memberId\}/)
  for (const id of ['PREFERENCES_DIALOG_ID', 'DESIGN_GROUPS_DIALOG_ID', 'MEMBER_PICKER_DIALOG_ID']) {
    assert.match(dialogs, new RegExp(`focusOpenDialog\\(${id}\\)`), `${id} 重复打开要预检`)
    assert.match(dialogs, new RegExp(`id: ${id}`), `${id} 要传给 openDialog`)
  }
  assert.match(dialogs, /focusOpenDialog\(dialogId\)/, '覆盖项按 memberId 预检')
  assert.match(dialogs, /id: dialogId/, '覆盖项传稳定 id')
  assert.match(panel, /RESULTS_DIALOG_ID = 'bio-aluminum\.results'/)
  assert.match(panel, /bio-aluminum\.member-detail\.\$\{memberId\}/)
  assert.match(panel, /focusOpenDialog\(RESULTS_DIALOG_ID\)/)
  assert.match(panel, /id: RESULTS_DIALOG_ID/)
  assert.match(panel, /focusOpenDialog\(dialogId\)/)
  assert.match(panel, /id: dialogId/)
  assert.match(progress, /RUN_PROGRESS_ID = 'bio-aluminum\.run-progress'/)
  assert.match(progress, /focusOpenDialog\(RUN_PROGRESS_ID\)/)
  assert.doesNotMatch(progress, /run-progress\.\$\{started\}/, '进度窗口不再用时间戳 id')
  assert.match(ui, /export function focusOpenDialog\(id\)/, '重复打开只聚焦已有窗口的入口存在')
})

test('footer 按钮统一用 md（平台/旧宿主一致）', () => {
  assert.match(ui, /size: 'md'/)
  assert.doesNotMatch(ui, /size: 'sm'/, '对话框文字按钮不再用 sm')
})

test('构件覆盖项按钮顺序：取消关闭在左、危险操作在中、主操作保存最右', () => {
  const start = dialogs.indexOf('export async function openMemberDesignDialog')
  const end = dialogs.indexOf('\nexport async function openMemberPickerDialog', start)
  assert.ok(start > 0 && end > start, '覆盖项对话框入口存在')
  const source = dialogs.slice(start, end)
  const closeIndex = Math.max(source.indexOf("t('aluminum.ui.cancel')"), source.indexOf("t('aluminum.ui.close')"))
  const dangerIndex = source.indexOf('clear-this-member-s-group-override')
  const saveIndex = source.indexOf("t('aluminum.ui.save')")
  assert.ok(closeIndex > 0, '存在取消/关闭按钮')
  assert.ok(dangerIndex > closeIndex, '危险操作在取消/关闭右侧')
  assert.ok(saveIndex > dangerIndex, '主操作（保存）在最右')
})

test('结果/计算过程的整体失败错误走平台错误条，不重复写正文', () => {
  assert.match(panel, /setErrorReporter\(reporter\)/)
  assert.match(panel, /if \(reportError !== null\) reportError\(error === '' \? null : error\)/)
  assert.match(panel, /view\.setErrorReporter\(\(message\) => dialog\.setError\(message\)\)/)
  assert.ok(panel.includes("if (typeof dialog.setError === 'function') dialog.setError(message)"), '计算过程加载失败优先走 setError')
  assert.ok(panel.includes("else content.append(el('div', { class: 'bio-aluminum-error', text: message }))"), '旧宿主才回退正文')
})

test('已选成员（不在当前页）走共享 Table 并开启虚拟化；旧宿主保留原生表', () => {
  assert.match(dialogs, /import \{ canUseSharedTable, createDataTable \} from '\.\/data-table\.js'/)
  const start = dialogs.indexOf('const renderSelected = () => {')
  const end = dialogs.indexOf('\n  const optionsOf', start)
  assert.ok(start > 0 && end > start, 'renderSelected 存在')
  const source = dialogs.slice(start, end)
  assert.match(source, /if \(canUseSharedTable\(api\)\) \{/)
  assert.match(source, /const table = createDataTable\(api, \{/)
  assert.match(source, /virtualize: true/)
  assert.match(source, /selectionMode: 'multiple'/)
  assert.match(source, /\/\/ 旧宿主没有共享 Table：保留原来的原生表/)
  assert.match(dataTable, /export function canUseSharedTable\(api\)/)
  assert.match(dataTable, /\.\.\.\(options\.selectionMode === undefined \? \{\} : \{ selectionMode: options\.selectionMode \}\)/)
})

test('旧宿主回退壳：默认不遮挡背景，模态才有初始焦点/焦点陷阱，Esc 只关最上层且 onClose 幂等', () => {
  assert.match(ui, /const modal = options\.modal === true/)
  assert.match(ui, /const layer = el\('div', \{ class: modal \? 'bio-aluminum-mask' : 'bio-aluminum-dialog-layer' \}/)
  assert.match(ui, /if \(options\.initialFocus !== 'none'\)/)
  assert.match(ui, /if \(fallbackDialogs\[fallbackDialogs\.length - 1\] !== entry\) return/)
  assert.match(ui, /let closed = false[\s\S]*?if \(closed\) return/)
  assert.match(ui, /if \(previousActive instanceof HTMLElement\) previousActive\.focus\(\)/)
  assert.match(ui, /openDialogHandles\.delete\(id\)/)
})
