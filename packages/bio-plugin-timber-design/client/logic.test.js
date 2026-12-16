import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatDc, memberGoverningRows, summaryText } from './logic.js'

const result = {
  summary: {
    memberCount: 2,
    stationCount: 14,
    combinationCount: 2,
    passCount: 3,
    failCount: 1,
    skipCount: 0,
    maxDc: 0.9,
  },
  members: [
    {
      memberId: 1,
      name: '柱-1',
      sectionLabel: '矩形 200×400',
      grade: 'TC17',
      gradeGroup: 'A',
      lambdaX: 34.6,
      lambdaY: 69.3,
      lambdaB: 10,
      phiL: 1,
      strengthBasis: 'GB 50005-2017 表 4.3.1-3：TC17 A 组',
      governing: {
        station: 0,
        combination: 'C1',
        checkId: 'gb50005-2017.5.3.2-1',
        checkLabel: '压弯强度',
        provision: 'GB 50005-2017 5.3.2-1',
        dc: 0.9,
      },
    },
  ],
}

test('控制项行保留木材字段（等级组别、λ、λB、φl、强度来源）', () => {
  const rows = memberGoverningRows(result)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].gradeGroup, 'A')
  assert.equal(rows[0].lambdaB, 10)
  assert.equal(rows[0].phiL, 1)
  assert.match(rows[0].strengthBasis, /表 4\.3\.1-3/)
  assert.equal(rows[0].status, 'pass')
})

test('摘要与 D/C 格式化（非有限数写 —）', () => {
  assert.match(summaryText(result), /最大 D\/C 0\.9000/)
  assert.equal(formatDc(0.12345), '0.1235')
  assert.equal(formatDc(null), '—')
})
