/**
 * 钢结构 AI 工具 schema 回归（B-14 审计修订）：
 *  - `memberRole` 必须进入 DESIGN_FIELDS（set_member_override 的 fields）；
 *  - `clear_member_override.field` 枚举必须能清除 memberRole；
 *  - 工具描述同步提到受力角色。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SteelDesignService } from './service.ts'
import { fakeAnalysis } from './test-support.ts'
import { steelTools } from './tools.ts'

function withService(run: (service: SteelDesignService) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'bio-steel-tools-'))
  try {
    run(new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function toolNamed(service: SteelDesignService, name: string) {
  const tools = steelTools({ service })
  const tool = tools.find((candidate) => candidate.name === name)
  assert.ok(tool !== undefined, `缺少工具 ${name}`)
  return tool
}

test('B-14 audit: set_member_override.fields 包含 memberRole 枚举', () => {
  withService((service) => {
  const tool = toolNamed(service, 'steel.set_member_override')
  const fields = tool.parameters['fields']
  assert.ok(fields !== undefined && fields.type === 'object', 'fields 必须是 object')
  const memberRole = fields.properties['memberRole']
  assert.ok(memberRole !== undefined && memberRole.type === 'string', 'memberRole 必须进入 fields')
  assert.deepEqual([...(memberRole.enum ?? [])], ['auto', 'column', 'beam', 'chord', 'brace'])
  assert.match(tool.description, /受力角色|memberRole/)
  })
})

test('B-14 audit: clear_member_override.field 枚举包含 memberRole', () => {
  withService((service) => {
    const tool = toolNamed(service, 'steel.clear_member_override')
    const field = tool.parameters['field']
    assert.ok(field !== undefined && field.type === 'string', 'field 必须是 string')
    assert.ok((field.enum ?? []).includes('memberRole'), '清除枚举必须包含 memberRole')
  })
})

test('B-14 audit: memberRole 可通过服务面写入并清除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-steel-tools-role-'))
  try {
    const service = new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir })
    service.setMemberOverride(1, { memberRole: 'brace' })
    assert.equal(service.resolveMember(1).memberRole, 'brace')
    service.clearMemberOverrideField(1, 'memberRole')
    assert.equal(service.resolveMember(1).memberRole, 'auto')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
