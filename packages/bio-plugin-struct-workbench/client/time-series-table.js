/**
 * **表格波形**的纯数据层（ADR-0026 §①）：CSV 解析、编辑行 ↔ 采样点互转、校验。
 *
 * 为什么单独一个文件而不是塞进 `case-dialog.js`：
 *  - 这些函数是**无 DOM 的纯函数**，单测直接测"输入文本 → 采样点 / 问题"，
 *    不需要构造对话框；
 *  - 时间序列荷载与地面运动**共用同一套表格规则**（点数上限、严格递增、
 *    有限值）。两边各写一份，迟早一份允许 `t` 相等、另一份不允许。
 *
 * ## 两条输入路径（都先落到「编辑行」，再统一校验）
 *
 * | 输入 | 规则 |
 * |---|---|
 * | 粘贴 / 导入 CSV | 每行 1 列（幅值 a）或 2 列（t,a）；1 列时按工况 `dt` 均匀生成 `t` |
 * | 表格里逐格编辑 | 每行 `{ t, a }`，都是用户键入的**字符串**（不折算、不补 0） |
 *
 * 两条路径最后都经过 {@link tablePointsFromRows}：同一套"≥ 2 点、严格递增、
 * 全部有限、≤ 上限"判定。CSV 解析只额外处理"列数 / 一列补 t"。
 *
 * ## 错误必须可操作
 *
 * 每个失败都带**行号**（1 起）与**具体值**，并说明下一步怎么做（"请先重采样"、
 * "时间必须严格递增"）。静默失败是这里最不可接受的：用户会以为表格已经导入。
 */

import { t } from './i18n.js'

/**
 * 表格波形的点数上限。
 *
 * 与 schema 的 `MAX_TIME_SERIES_POINTS`（`packages/bio-struct-analysis/src/document.ts`）
 * **同值**。浏览器端拿不到那份 TS 常量（客户端以纯 ESM 下发），所以这里复制一份；
 * 服务端校验器仍是权威：界面先拦是为了让用户当场看到"超限"，而不是保存后才报。
 */
export const MAX_TIME_SERIES_TABLE_POINTS = 10_000

/** 解析一个可选的有限数（空串 / 非数 → `undefined`，不折成 0）。 */
function finiteNumber(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 数字 → 编辑框文本；非有限值留空（不编造 0）。 */
function textOfNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

/** 文档里的 `points` → 编辑行（畸形条目保留空串，`timeLoadRowsOf` 同一约定）。 */
export function tableRowsFromPoints(points) {
  const list = Array.isArray(points) ? points : []
  const rows = []
  for (const point of list) {
    if (point === null || typeof point !== 'object') {
      rows.push({ t: '', a: '' })
      continue
    }
    rows.push({
      t: textOfNumber(point.t),
      a: textOfNumber(point.a),
    })
  }
  return rows
}

/** 编辑行 → 文本（用于把当前表格回显成可编辑 CSV；导入失败后用户能改）。 */
export function formatTableRowsAsCsv(rows) {
  const list = Array.isArray(rows) ? rows : []
  const lines = []
  for (const row of list) {
    if (row === null || typeof row !== 'object') continue
    const tText = String(row.t ?? '').trim()
    const aText = String(row.a ?? '').trim()
    if (tText === '' && aText === '') continue
    lines.push(`${tText},${aText}`)
  }
  return lines.join('\n')
}

/**
 * 编辑行 → `{ points }` 或 `{ error }`。
 *
 * 稳定的判定顺序：形状 → 空值 → 有限性 → 严格递增 → 点数。
 * 顺序有讲究：先报"这一行没填"比先报"点数不足"更接近用户当前的操作。
 *
 * - `points`：`{ t, a }` 数字数组，可直接写进文档；
 * - `error`：`{ message, row }`，`row` 是 0 起的**行下标**（界面据此标红那格）。
 */
export function tablePointsFromRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (list.length === 0) {
    return { error: { message: t('workbench.case.table.too-few', { count: 0 }), row: 0 } }
  }
  if (list.length > MAX_TIME_SERIES_TABLE_POINTS) {
    return {
      error: {
        message: t('workbench.case.table.too-many', {
          count: list.length,
          max: MAX_TIME_SERIES_TABLE_POINTS,
        }),
        row: MAX_TIME_SERIES_TABLE_POINTS,
      },
    }
  }
  const points = []
  let previous
  for (let index = 0; index < list.length; index += 1) {
    const line = index + 1
    const row = list[index]
    if (row === null || typeof row !== 'object') {
      return { error: { message: t('workbench.case.table.row-shape', { line }), row: index } }
    }
    const tText = String(row.t ?? '').trim()
    const aText = String(row.a ?? '').trim()
    if (tText === '' || aText === '') {
      return { error: { message: t('workbench.case.table.blank', { line }), row: index } }
    }
    const time = finiteNumber(tText)
    if (time === undefined) {
      return {
        error: { message: t('workbench.case.table.invalid-t', { line, text: tText }), row: index },
      }
    }
    const value = finiteNumber(aText)
    if (value === undefined) {
      return {
        error: { message: t('workbench.case.table.invalid-a', { line, text: aText }), row: index },
      }
    }
    if (previous !== undefined && !(time > previous)) {
      return {
        error: {
          message: t('workbench.case.table.order', { line, t: time, previous }),
          row: index,
        },
      }
    }
    previous = time
    points.push({ t: time, a: value })
  }
  if (points.length < 2) {
    return {
      error: { message: t('workbench.case.table.too-few', { count: points.length }), row: 0 },
    }
  }
  return { points }
}

/**
 * 粘贴 / 导入的文本 → `{ points }` 或 `{ error }`。
 *
 * 规则（与任务书一致）：
 *  - 每行 1 列 = 幅值 `a`；`t` 按工况 `dt` 生成 `0, dt, 2dt, …`；
 *  - 每行 2 列 = `t, a`（空格 / 逗号 / 分号分隔）；
 *  - 空行与 `#` 开头的行跳过；**列数必须整份一致**（忽多忽少通常是粘贴串行，
 *    混着解释会造出一份用户没输入过的波形）。
 *
 * 失败时 `error.row` 尽量指向第一处问题行（0 起），供界面标红。
 */
export function parseTableCsv(text, dtText) {
  const lines = String(text ?? '').split(/\r?\n/)
  const entries = []
  for (let index = 0; index < lines.length; index += 1) {
    const raw = String(lines[index] ?? '')
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    entries.push({ line: index + 1, raw })
  }
  if (entries.length === 0) {
    return { error: { message: t('workbench.case.table.csv-empty'), row: 0 } }
  }
  if (entries.length > MAX_TIME_SERIES_TABLE_POINTS) {
    return {
      error: {
        message: t('workbench.case.table.too-many', {
          count: entries.length,
          max: MAX_TIME_SERIES_TABLE_POINTS,
        }),
        row: MAX_TIME_SERIES_TABLE_POINTS,
      },
    }
  }
  const partsOf = (raw) => raw.trim().split(/[\s,;]+/).filter(Boolean)
  const first = partsOf(entries[0].raw)
  const columns = first.length
  if (columns !== 1 && columns !== 2) {
    return {
      error: {
        message: t('workbench.case.table.csv-columns', {
          line: entries[0].line,
          count: columns,
          text: JSON.stringify(entries[0].raw),
        }),
        row: 0,
      },
    }
  }
  const dt = finiteNumber(dtText)
  if (columns === 1 && (dt === undefined || !(dt > 0))) {
    return {
      error: {
        message: t('workbench.case.table.csv-dt', {
          dt: JSON.stringify(String(dtText ?? '')),
        }),
        row: 0,
      },
    }
  }
  const points = []
  let previous
  for (const entry of entries) {
    const parts = partsOf(entry.raw)
    if (parts.length !== columns) {
      return {
        error: {
          message: t('workbench.case.table.csv-columns-mismatch', {
            line: entry.line,
            count: parts.length,
            expected: columns,
            text: JSON.stringify(entry.raw),
          }),
          row: points.length,
        },
      }
    }
    const aText = columns === 2 ? parts[1] : parts[0]
    const value = finiteNumber(aText)
    if (value === undefined) {
      return {
        error: {
          message: t('workbench.case.table.csv-invalid-a', {
            line: entry.line,
            text: JSON.stringify(aText),
          }),
          row: points.length,
        },
      }
    }
    let time
    if (columns === 2) {
      const tText = parts[0]
      time = finiteNumber(tText)
      if (time === undefined) {
        return {
          error: {
            message: t('workbench.case.table.csv-invalid-t', {
              line: entry.line,
              text: JSON.stringify(tText),
            }),
            row: points.length,
          },
        }
      }
      if (previous !== undefined && !(time > previous)) {
        return {
          error: {
            message: t('workbench.case.table.csv-order', {
              line: entry.line,
              t: time,
              previous,
            }),
            row: points.length,
          },
        }
      }
    } else {
      time = points.length * dt
    }
    previous = time
    points.push({ t: time, a: value })
  }
  if (points.length < 2) {
    return {
      error: { message: t('workbench.case.table.too-few', { count: points.length }), row: 0 },
    }
  }
  return { points }
}
