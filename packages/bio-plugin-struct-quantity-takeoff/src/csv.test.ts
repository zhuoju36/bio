import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  QUANTITY_TAKEOFF_DETAIL_HEADER,
  QUANTITY_TAKEOFF_SUMMARY_HEADER,
  formatQuantityTakeoffNumber,
  quantityCsvCell,
  quantityTakeoffCsv,
  quantityTakeoffCsvFileName,
} from './csv.ts'
import { computeQuantityTakeoff } from './quantity.ts'
import { NOW, fixtureDoc } from './test-support.ts'

function resultOf(groupId?: number) {
  const outcome = computeQuantityTakeoff(fixtureDoc(), {
    ...(groupId === undefined ? {} : { filters: { groupId } }),
    revision: 3,
    generatedAt: NOW,
  })
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.issues))
  return outcome.result
}

test('CSV 基础：BOM、CRLF、RFC 4180 转义、12 位有效数字与文件名', () => {
  assert.equal(formatQuantityTakeoffNumber(1 / 3), '0.333333333333')
  assert.equal(formatQuantityTakeoffNumber(-0), '0')
  assert.equal(formatQuantityTakeoffNumber(Number.NaN), '')
  assert.equal(quantityCsvCell('a,b"c\nd'), '"a,b""c\nd"')
  assert.equal(quantityCsvCell(true), 'true')
  assert.equal(quantityCsvCell(null), '')
  assert.equal(quantityTakeoffCsvFileName('summary'), 'quantity-takeoff-summary.csv')
  assert.equal(quantityTakeoffCsvFileName('details'), 'quantity-takeoff-details.csv')
})

test('按组汇总 CSV：元数据含过滤与口径，表头与数据稳定', () => {
  const result = resultOf(1)
  const csv = quantityTakeoffCsv(result, 'summary')
  assert.equal(csv.charCodeAt(0), 0xfeff, 'UTF-8 BOM')
  assert.ok(csv.endsWith('\r\n'))
  assert.equal(csv.includes('\n') && csv.replaceAll('\r\n', '').includes('\n'), false, '只使用 CRLF')
  assert.match(csv, /# 元数据/)
  assert.match(csv, /过滤条件,组=1/)
  assert.match(
    csv,
    /# 当前范围合计\r\n构件数,外表面积\(m²\),内表面积\(m²\),表面积是否完整,体积\(m³\),重量\(kN\),质量\(t\),重量\/质量是否可用\r\n2,/,
  )
  assert.match(csv, /外表面积\(m²\),内表面积\(m²\),表面积是否完整,体积\(m³\),重量\(kN\),质量\(t\)/)
  assert.ok(csv.includes(`# 按组汇总\r\n${QUANTITY_TAKEOFF_SUMMARY_HEADER.join(',')}\r\n`))
  assert.match(csv, /1,首层,2,/)
})

test('按构件明细 CSV：含截面/材料/表面积/重量/组列与组合截面不可用标记', () => {
  const detail = quantityTakeoffCsv(resultOf(2), 'details')
  assert.ok(
    detail.includes(`# 按构件明细\r\n${QUANTITY_TAKEOFF_DETAIL_HEADER.join(',')}\r\n`),
  )
  assert.match(detail, /构件ID,构件名称,构件种类,截面ID,截面IDs,截面名称,材料IDs,材料名称,长度\(m\),外表面积\(m²\),内表面积\(m²\),表面积是否可用,体积\(m³\),重量\(kN\),质量\(t\),质量是否可用,组ID,组名称/)
  assert.match(
    detail,
    /\r\n3,,frame,sec-composite,sec-composite,组合截面,"mat-c,mat-s",C30 混凝土 \/ Q355 钢材,2,,,false,0\.34,9\.57,0\.97586841582,true,2,二层\r\n$/,
  )
  const all = quantityTakeoffCsv(resultOf(), 'details')
  assert.ok(all.includes('sec-missing') === false, '缺截面的构件不进入明细')
  assert.match(all, /quantity-surface-unavailable|未统计/)
})

test('B3-M6：quantityCsvCell 对字符串公式前缀做单引号中和，不改数值单元格', () => {
  assert.equal(quantityCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)")
  assert.equal(quantityCsvCell('+cmd|"/C calc"!A0'), '"\'+cmd|""/C calc""!A0"')
  assert.equal(quantityCsvCell('-1+1'), "'-1+1")
  assert.equal(quantityCsvCell('@SUM(1,2)'), '"\'@SUM(1,2)"')
  assert.equal(quantityCsvCell('\t=1+1'), "'\t=1+1")
  assert.equal(quantityCsvCell('\r\n=1+1'), '"\'\r\n=1+1"')
  assert.equal(quantityCsvCell('=1,"2"'), '"\'=1,""2"""')

  // 数值类型（含负数）保持原样，不加单引号前缀。
  assert.equal(quantityCsvCell(-12.5), '-12.5')
  assert.equal(quantityCsvCell(42), '42')
  assert.equal(quantityCsvCell(-0), '0')

  // 端到端：文档名 / 构件名里的公式前缀在 CSV 导出中被中和。
  const doc = fixtureDoc()
  const injectedDoc = {
    ...doc,
    name: '=HYPERLINK("http://evil")',
    members: doc.members.map((item) =>
      item.id === 1 ? { ...item, name: '+1+1' } : item,
    ),
  }
  const outcome = computeQuantityTakeoff(injectedDoc, {
    filters: { groupId: 1 },
    revision: 3,
    generatedAt: NOW,
  })
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const csv = quantityTakeoffCsv(outcome.result, 'details')
  assert.ok(csv.includes('文档名称,"\'=HYPERLINK(""http://evil"")"'))
  assert.ok(csv.includes("\r\n1,'+1+1,frame,"))
})
