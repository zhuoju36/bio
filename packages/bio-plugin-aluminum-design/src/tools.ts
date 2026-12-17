/**
 * 铝合金设计的 **AI 工具表**（只读 + 参数编辑，**不含运行验算**）。
 *
 * 运行验算只能由用户点击 Ribbon 触发；AI 可以查结果、改首选项/设计组/覆盖项，
 * 但不能触发新一轮验算。参数写入是 sidecar 持久化，标 `irreversible` 走确认闸门。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ValueSpec } from '@building-in-one/bio-sdk'

import type { AluminumDesignService } from './service.ts'
import { ALUMINUM_GRADES } from './types.ts'

export interface AluminumToolsDeps {
  readonly service: AluminumDesignService
}

const DESIGN_FIELDS = {
  Kx: { type: 'number', minimum: 0.1, maximum: 10, description: '强轴计算长度系数 Kx（缺省 1.0）' },
  Ky: { type: 'number', minimum: 0.1, maximum: 10, description: '弱轴计算长度系数 Ky（缺省 1.0）' },
  Lx: { type: 'number', minimum: 0, description: '强轴计算长度 Lx（m）；0 = 取构件几何长度' },
  Ly: { type: 'number', minimum: 0, description: '弱轴计算长度 Ly（m）；0 = 取构件几何长度' },
  beta1: { type: 'number', minimum: 0.1, maximum: 10, description: '梁整体稳定临界弯矩修正系数 β1（附录 C 表 C-2，缺省 1.0）' },
  betaMx: { type: 'number', description: '平面内等效弯矩系数 βmx（缺省按端弯矩自动）' },
  betaMy: { type: 'number', description: '平面内等效弯矩系数 βmy（缺省按端弯矩自动）' },
  dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: 'D/C 限值（0.5–1.0，不得比规范更松）' },
  designSection: {
    type: 'object',
    description: '设计截面覆盖（与建模截面不同时使用）',
    properties: {
      shape: { type: 'string', enum: ['h', 'box', 'ring'], required: true, description: 'h / box / ring' },
      params: { type: 'object', properties: {}, required: true, description: '参数（米）：h={h,b,tw,tf}；box={b,h,t}；ring={d,t}' },
    },
  },
} as const satisfies Record<string, ValueSpec>

/** 构造工具表。 */
export function aluminumTools(deps: AluminumToolsDeps): readonly ToolDescriptor[] {
  const { service } = deps
  return [
    defineTool({
      name: 'aluminum.get_state',
      description:
        '读取铝合金设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题。' +
        '只读；不会运行验算。',
      parameters: {},
      impact: 'read',
      execute: () => service.snapshot(),
    }),
    defineTool({
      name: 'aluminum.query_results',
      description:
        '查询最近一次**用户已运行**的铝合金验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项。' +
        '只读；没有结果时返回明确原因，不会自动运行验算。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, description: '只看某个构件（缺省全部）' },
        limit: { type: 'number', integer: true, minimum: 1, maximum: 200, description: '最多返回多少根构件（缺省 50）' },
      },
      impact: 'read',
      execute: (args) => {
        const state = service.snapshot()
        if (state.result === null) {
          return {
            available: false,
            stale: state.resultStale,
            reason: state.resultStale
              ? '上一次验算结果已过期（文档/求解结果变了）；请让用户在 Ribbon「构件设计 → 铝合金 → 运行验算」重新运行。'
              : '还没有运行过铝合金验算；请让用户点「运行验算」（AI 不得自行求解/验算）。',
          }
        }
        const members = state.result.members
          .filter((member) => args.memberId === undefined || member.memberId === args.memberId)
          .slice(0, args.limit ?? 50)
          .map((member) => ({
            memberId: member.memberId,
            name: member.name,
            section: member.sectionLabel,
            grade: member.grade,
            hardening: member.hardening,
            f02: member.f02,
            f: member.f,
            lambdaX: member.lambdaX,
            lambdaY: member.lambdaY,
            governing:
              member.governing === null
                ? null
                : {
                    station: member.governing.station,
                    combination: member.governing.combination,
                    checkId: member.governing.checkId,
                    provision: member.governing.provision,
                    dc: member.governing.dc,
                  },
            skippedComboWarnings: member.warnings,
          }))
        return {
          available: true,
          inputHash: state.result.inputHash,
          generatedAt: state.result.generatedAt,
          summary: state.result.summary,
          skippedMembers: state.result.skippedMembers,
          systemChecks: state.result.systemChecks,
          members,
        }
      },
    }),
    defineTool({
      name: 'aluminum.get_report',
      description:
        '读取最近一次用户已运行验算的 Markdown/CSV/HTML 报告全文（含依据、限制、逐站结果）。只读；不运行验算。',
      parameters: {
        format: { type: 'string', enum: ['markdown', 'csv', 'html'], description: '报告格式（缺省 markdown）' },
      },
      impact: 'read',
      execute: (args) => {
        const format = args.format ?? 'markdown'
        const report = service.report(format)
        return { format: report.format, filename: report.filename, content: report.content }
      },
    }),
    defineTool({
      name: 'aluminum.update_preferences',
      description:
        '更新铝合金设计首选项（规范版本固定 GB 50429-2007；可改默认 K、L、β1、βmx/βmy、D/C 限值）。' +
        '只改给出字段，其余保持不变；写插件 sidecar（不影响基础文档）。写盘操作，需要用户确认。',
      parameters: {
        defaultKx: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Kx' },
        defaultKy: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Ky' },
        defaultLx: { type: 'number', minimum: 0, description: '默认 Lx（m，0 = 几何长度）' },
        defaultLy: { type: 'number', minimum: 0, description: '默认 Ly（m，0 = 几何长度）' },
        defaultBeta1: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 β1' },
        defaultBetaMx: { type: 'number', description: '默认 βmx（缺省自动）' },
        defaultBetaMy: { type: 'number', description: '默认 βmy（缺省自动）' },
        dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: '默认 D/C 限值' },
      },
      impact: 'irreversible',
      execute: (args) => {
        const patch: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(args)) {
          if (value !== undefined) patch[key] = value
        }
        const mutation = service.updatePreferences(patch)
        return { ok: true, path: mutation.path, preferences: mutation.state.preferences, issues: mutation.state.issues }
      },
    }),
    defineTool({
      name: 'aluminum.list_design_groups',
      description: '列出铝合金设计组（组名、构件集合、组覆盖项）与每个构件所属的组。只读。',
      parameters: {},
      impact: 'read',
      execute: () => {
        const state = service.snapshot()
        return {
          groups: state.groups,
          members: state.members.map((member) => ({
            id: member.id,
            name: member.name,
            groupId: member.groupId ?? null,
            groupName: member.groupName ?? null,
          })),
        }
      },
    }),
    defineTool({
      name: 'aluminum.save_design_group',
      description:
        '新建或更新一个设计组（按 id）。一个构件只允许属于一个设计组：保存时会从其它组移除重复构件。写插件 sidecar，需要用户确认。',
      parameters: {
        id: { type: 'string', required: true, description: '设计组 id（非空、稳定）' },
        name: { type: 'string', required: true, description: '设计组名' },
        memberIds: {
          type: 'array',
          required: true,
          items: { type: 'number', integer: true, minimum: 1 },
          description: '构件 id 列表',
        },
        overrides: {
          type: 'object',
          properties: {},
          description: '组级覆盖项：键是构件 id 字符串，值是该构件的覆盖字段（Kx/Ky/Lx/Ly/beta1/betaMx/betaMy/designSection/dcLimit）',
        },
      },
      impact: 'irreversible',
      execute: (args) =>
        service.saveGroup({ id: args.id, name: args.name, memberIds: args.memberIds, overrides: args.overrides ?? {} }),
    }),
    defineTool({
      name: 'aluminum.delete_design_group',
      description: '删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响）。写插件 sidecar，需要用户确认。',
      parameters: { id: { type: 'string', required: true, description: '设计组 id' } },
      impact: 'irreversible',
      execute: (args) => service.deleteGroup(args.id),
    }),
    defineTool({
      name: 'aluminum.get_member_design',
      description:
        '查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的”。只读。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
      },
      impact: 'read',
      execute: (args) => service.resolveMember(Number(args.memberId)),
    }),
    defineTool({
      name: 'aluminum.set_member_override',
      description:
        '设置一个构件的设计覆盖项（K/L、β1、β、设计截面、D/C 限值）。只合并给出的字段；`null` 表示显式恢复自动。' +
        '写插件 sidecar，需要用户确认。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
        fields: {
          type: 'object',
          required: true,
          properties: DESIGN_FIELDS,
          description: '要设置的覆盖字段（只写要改的）',
        },
      },
      impact: 'irreversible',
      execute: (args) => service.setMemberOverride(Number(args.memberId), args.fields),
    }),
    defineTool({
      name: 'aluminum.clear_member_override',
      description:
        '清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部。写插件 sidecar，需要用户确认。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
        field: {
          type: 'string',
          enum: ['Kx', 'Ky', 'Lx', 'Ly', 'beta1', 'betaMx', 'betaMy', 'designSection', 'dcLimit'],
          description: '只清除这个字段（缺省 = 清除全部）',
        },
      },
      impact: 'irreversible',
      execute: (args) =>
        args.field === undefined
          ? service.clearMemberOverride(Number(args.memberId))
          : service.clearMemberOverrideField(Number(args.memberId), args.field),
    }),
    defineTool({
      name: 'aluminum.list_supported',
      description:
        '列出首版支持的铝合金牌号/状态、截面形状、硬化类别与不适用项。只读。',
      parameters: {},
      impact: 'read',
      execute: () => ({
        code: 'GB 50429-2007《铝合金结构设计规范》',
        grades: ALUMINUM_GRADES,
        shapes: ['h', 'box', 'ring'],
        notSupported: [
          '节点/连接（焊缝、螺栓、节点板、节点域）与焊接热影响区',
          '抗剪/抗扭/疲劳/冷弯',
          '直接分析法二阶效应（首版只用一阶结果）',
          '性能化设计',
          '单轴对称/斜主轴/变截面/组合截面',
          '板件超过表 5.2.1 全截面有效限值的 5.2.3 有效厚度法',
          'H 形双向压弯 8.2.2（缺 φby）',
          '抗震承载力调整 γRE 与抗震构造宽厚比（需另行按 GB 50011 / GB 55002 复核）',
          '层间位移/挠度等正常使用极限状态（systemChecks 中 skipped）',
        ],
        runIsUserOnly: true,
      }),
    }),
  ]
}
