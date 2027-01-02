/**
 * 「整体平衡校核」的界面落点：工作台「结果」面板的 `results.sections` 组合点。
 *
 * ## 为什么不是状态栏 / 底栏「校验问题」
 *
 * 用户裁决移除的是右栏多出来的**第四个面板**（「平衡与溯源」），不是校核数据
 * 本身。原本设想的落点是状态栏可点项或底栏「校验问题」追加一行，但这两块分别
 * 属于 `bio-ui`（外壳状态栏，`shell.ts`）与 `bio-plugin-struct-workbench`
 * （底栏表格，`tables.js`），都不在本次任务的文件所有权内（AGENTS.md §2）。
 * 跨范围改文件必须停下报告，不能自行扩大范围。
 *
 * 工作台的「结果」面板已经声明了 `results.sections` 组合点——它的注释写明是给
 * “验算 / 配筋 / 对比”这类分区预留的。把平衡校核作为区域贡献挂进去：
 *
 * - 不新增面板、不新增标签页：右栏仍是设计稿的「属性 / 分析 / 结果」三段；
 * - 不修改任何别的包（只在本插件里注册贡献，走平台既有的组合点契约）；
 * - ΣFx/ΣFy/ΣFz/ΣMz 与容差判定**直接可见**，不需要再点一次才看得到，
 *   比“状态栏里一个需要点击的缩写”信息更完整。
 *
 * 代价（必须说清楚）：没有装配工作台时该区域不存在，校核就看不到；这是
 * 结构 profile 里工作台恒在的前提下的取舍。若以后要进状态栏，需要
 * `bio-ui` 提供状态栏区域/命令 API，那是另一个任务。
 */
import { t } from './i18n.js'
import { balanceCheck } from './balance.js'
import { isNegligible, zeroText } from './display-number.js'
import { store } from './store.js'
import {
  forceUnit,
  forceValue,
  momentUnit,
  momentValue,
  subscribeUnitSystem,
} from './units.js'

const HEADING_STYLE =
  'margin:14px 0 6px;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#7d8b9a'
const NOTE_STYLE = 'margin:4px 0 0;font-size:11px;line-height:1.5;color:#7d8b9a'
const BAD_STYLE = 'margin:4px 0 0;font-size:11px;line-height:1.5;color:#e0a35a'
const VERDICT_STYLE = 'margin:8px 0 0;font-size:12px;line-height:1.5'

/** 键值表；与旧面板同一套 `bio-kv` 样式。 */
function kv(doc, pairs) {
  const dl = doc.createElement('dl')
  dl.className = 'bio-kv'
  for (const [key, value] of pairs) {
    const dt = doc.createElement('dt')
    dt.textContent = key
    const dd = doc.createElement('dd')
    dd.textContent = value
    dl.append(dt, dd)
  }
  return dl
}

function note(doc, text, style = NOTE_STYLE) {
  const p = doc.createElement('p')
  p.style.cssText = style
  p.textContent = text
  return p
}

function heading(doc) {
  const h3 = doc.createElement('h3')
  h3.style.cssText = HEADING_STYLE
  h3.textContent = t('struct.auto.a39a8b4008')
  return h3
}

// 平衡校核的数字是**反力求和**，同样受"小数量级归零"约束：2.9e-11 N 的
// 残差显示成 0.000 N，而不是让用户以为结构有水平反力。阈值以 SI（N/N·m）计。
function formatForce(value) {
  if (!Number.isFinite(value)) return '—'
  const converted = forceValue(value)
  return `${isNegligible(value) ? zeroText() : (converted ?? value).toFixed(3)} ${forceUnit()}`
}

function formatMoment(value) {
  if (!Number.isFinite(value)) return '—'
  const converted = momentValue(value)
  return `${isNegligible(value) ? zeroText() : (converted ?? value).toFixed(3)} ${momentUnit()}`
}

/** 渲染一次判定；`container` 里只留本次内容（重挂/重画都是整体替换）。 */
export function renderBalance(container) {
  const doc = container.ownerDocument ?? globalThis.document
  container.replaceChildren()

  const solution = store.solution
  if (!solution) {
    container.append(note(doc, t('struct.auto.89ffd950c2')))
    return
  }

  const check = balanceCheck({
    solution,
    geometry: store.geometry,
    // 工作台快照里的文档才是“当前打开的那份”；读不到时退回 /api/state 下发的
    // projectDocument（同一份文档的完整正文），两者都没有才判为不可用。
    document: store.document ?? store.geometry?.projectDocument,
    caseName: store.caseName,
  })

  container.append(heading(doc))
  if (check.problem !== undefined) {
    container.append(note(doc, t('struct.auto.0d059b0097', { p0: check.problem }), BAD_STYLE))
    return
  }

  container.append(
    kv(doc, [
      ['ΣFx', formatForce(check.fx)],
      ['ΣFy', formatForce(check.fy)],
      ['ΣFz', formatForce(check.fz)],
      ['ΣMz', formatMoment(check.mz)],
      [t('struct.auto.8c20494b8a'), check.tolerance.toExponential(2)],
    ]),
  )

  const verdict = doc.createElement('p')
  verdict.style.cssText = VERDICT_STYLE
  verdict.textContent = check.ok
    ? t('struct.auto.4013038019')
    : t('struct.auto.b6f3dc5a20', { p0: check.residual.toExponential(2) })
  container.append(verdict)
}

/**
 * 注册到「分析」面板 `analysis.sections` 的区域贡献。
 *
 * `order: 20`：排在工作台自己的内容之后；同一区域目前没有其它贡献者，
 * 这个值只是给未来“验算/配筋”分区留出稳定顺序。
 */
export const balanceContribution = {
  to: 'analysis.sections',
  id: 'bio-plugin-struct.balance',
  order: 20,
  render(container, context) {
    const doc = container.ownerDocument ?? globalThis.document
    const pad = doc.createElement('div')
    pad.className = 'bio-balance-section'
    container.append(pad)

    const paint = () => {
      // 工作台对过期结果一个数字都不显示（ADR-0017 §一）；这边同样不能
      // 拿旧反力算出一个“平衡 ✅”。`stale` 由工作台快照提供，读不到就按
      // 本插件自己的 solution 处理（旧面板同口径）。
      if (context?.data?.stale === true) {
        pad.replaceChildren(note(doc, t('struct.auto.13905bb785'), BAD_STYLE))
        return
      }
      renderBalance(pad)
    }

    const unsubscribe = store.subscribe(paint)
    const unsubscribeUnits = subscribeUnitSystem(paint)
    paint()
    return () => {
      unsubscribe()
      unsubscribeUnits()
      pad.remove()
    }
  },
}
