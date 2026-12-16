import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ALUMINUM_GRADES } from './messages.js'
import { flattenRows, memberGoverningRows } from './logic.js'

const RESULT = {
  members: [
    {
      memberId: 1,
      name: '柱-1',
      sectionLabel: 'H200×150×10×12',
      grade: '6061-T6',
      hardening: 'weak',
      lambdaX: 48.5,
      lambdaY: 112.6,
      governing: {
        station: 0,
        combination: 'C2',
        checkId: 'gb50429-2007.8.2.1-1',
        checkLabel: '压弯平面内稳定（弱轴）',
        provision: 'GB 50429-2007 8.2.1-1',
        dc: 1.2,
      },
      stations: [
        {
          station: 0,
          ratio: 0,
          combinations: [
            {
              combination: 'C1',
              N: -200e3,
              Mx: 20e3,
              My: 0,
              checks: [
                { id: 'gb50429-2007.8.2.1-3', label: '压弯平面外稳定', provision: 'GB 50429-2007 8.2.1-3', status: 'fail', dc: 1.4 },
              ],
            },
          ],
        },
      ],
    },
  ],
  combinations: ['C1'],
}

test('客户端牌号枚举与 GB 50429 首版一致', () => {
  assert.deepEqual(ALUMINUM_GRADES, ['6061-T4', '6061-T6', '6063-T5', '6063-T6', '6082-T4', '6082-T6'])
})

test('客户端结果展平不再携带 steel 的抗震/γRE 字段，控制行使用硬化类别', () => {
  const rows = flattenRows(RESULT)
  assert.equal(rows.length, 1)
  assert.equal('seismic' in rows[0], false)
  assert.equal('gammaRE' in rows[0], false)
  assert.equal(rows[0].checkId, 'gb50429-2007.8.2.1-3')
  assert.equal(rows[0].status, 'fail')
  const governing = memberGoverningRows(RESULT)
  assert.equal(governing[0].hardening, '弱硬化')
  assert.equal(governing[0].checkId, 'gb50429-2007.8.2.1-1')
})
