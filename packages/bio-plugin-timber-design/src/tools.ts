/**
 * 木结构设计的 **AI 工具表**（ADR-0016）。
 *
 * ## 只读 + 参数编辑，**不含运行验算**
 *
 * 运行验算只能用户点击；AI 不得求解/验算。因此本文件**没有**
 * `timber.run` 之类的工具：AI 能查结果、改设计组/首选项/覆盖项，但不能触发
 * 一轮新的验算。参数写入是 sidecar 持久化（写盘），标 `irreversible`，走确认
 * 闸门；读工具标 `read`。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ValueSpec } from '@building-in-one/bio-sdk'

import type { TimberDesignService } from './service.ts'
import {
  DEFLECTION_CATEGORIES,
  LATERAL_BRACING,
  MEMBER_CATEGORIES,
  MOISTURE_CONDITIONS,
  SERVICE_CONDITIONS,
  TIMBER_GRADES,
  TIMBER_GROUPS,
  WORKING_LIVES,
} from './types.ts'

/** 工具表依赖。 */
export interface TimberToolsDeps {
  readonly service: TimberDesignService
}

/** 设计字段的对象参数（覆盖项 / 组覆盖共用）。 */
const DESIGN_FIELDS = {
  Kx: { type: 'number', minimum: 0.1, maximum: 10, description: '强轴（绕宽轴 w）计算长度系数 Kx（缺省 1.0）' },
  Ky: { type: 'number', minimum: 0.1, maximum: 10, description: '弱轴（绕高轴 v）计算长度系数 Ky（缺省 1.0）' },
  Lx: { type: 'number', minimum: 0, description: '强轴计算长度 Lx（m）；0 = 取构件几何长度' },
  Ly: { type: 'number', minimum: 0, description: '弱轴计算长度 Ly（m）；0 = 取构件几何长度' },
  leFactor: { type: 'number', minimum: 0.1, maximum: 10, description: '受弯侧向计算长度系数 le/lu（表 5.2.2-2）' },
  lateralBracing: {
    type: 'string',
    enum: [...LATERAL_BRACING],
    description: '受弯侧向支承条件（5.2.3）：none / purlins / sheathing / sheathing-diaphragm / edges-fixed',
  },
  gradeGroup: { type: 'string', enum: [...TIMBER_GROUPS], description: '强度等级组别 A/B（表 4.3.1-3）' },
  memberCategory: {
    type: 'string',
    enum: [...MEMBER_CATEGORIES],
    description: '受压构件类别（表 4.3.17）：main / general / bracing',
  },
  deflectionCategory: {
    type: 'string',
    enum: [...DEFLECTION_CATEGORIES],
    description: '挠度限值类别（表 4.3.15），例如 floor-joist、purlin、roof-girder-civil-plaster',
  },
  initialEccentricityRatio: {
    type: 'number',
    minimum: 0,
    maximum: 1,
    description: '压弯初始偏心距 e0/h（5.3.2；缺省 0.05）',
  },
  dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: 'D/C 限值（0.5–1.0，不得比规范更松）' },
  designSection: {
    type: 'object',
    description: '设计截面覆盖（施工图改截面而不改模型时使用）；首版只支持矩形 {shape:"rect",params:{b,h}}，单位米',
    properties: {
      shape: { type: 'string', enum: ['rect'], required: true, description: 'rect' },
      params: { type: 'object', properties: {}, required: true, description: '参数（米）：b、h' },
    },
  },
} as const satisfies Record<string, ValueSpec>

function asDesignFields(value: unknown): unknown {
  return value
}

/** 构造工具表。 */
export function timberTools(deps: TimberToolsDeps): readonly ToolDescriptor[] {
  const { service } = deps
  return [
    defineTool({
      name: 'timber.get_state',
      description:
        '读取木结构设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题。' +
        '只读；不会运行验算。',
      parameters: {},
      impact: 'read',
      execute: () => service.snapshot(),
    }),
    defineTool({
      name: 'timber.query_results',
      description:
        '查询最近一次**用户已运行**的木结构验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项。' +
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
            reason:
              state.resultStale
                ? '上一次验算结果已过期（文档/求解结果/设计参数变了）；请让用户在 Ribbon「构件设计 → 木结构 → 运行验算」重新运行。'
                : '还没有运行过木结构验算；请让用户点「运行验算」（AI 不得自行求解/验算）。',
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
            gradeGroup: member.gradeGroup,
            lambdaX: member.lambdaX,
            lambdaY: member.lambdaY,
            lambdaB: member.lambdaB,
            phiL: member.phiL,
            strengthBasis: member.strengthBasis,
            governing:
              member.governing === null
                ? null
                : {
                    station: member.governing.station,
                    combination: member.governing.combination,
                    checkId: member.governing.checkId,
                    provision: member.governing.provision,
                    dc: member.governing.dc,
                    seismic: member.governing.seismic,
                    gammaRE: member.governing.gammaRE,
                  },
            stationCount: member.stations.length,
            memberChecks: member.memberChecks.map((check) => ({
              combination: check.combination,
              dc: check.dc,
              checks: check.checks.map((entry) => ({
                id: entry.id,
                label: entry.label,
                status: entry.status,
                dc: entry.dc,
                reason: entry.reason ?? null,
              })),
            })),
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
      name: 'timber.get_report',
      description:
        '读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果、构件级判据）。只读；不运行验算。',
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
      name: 'timber.update_preferences',
      description:
        '更新木结构设计首选项（规范固定 GB 50005-2017；可改组别 A/B、使用条件、设计使用年限、含水率、尺寸调整、受压构件类别、挠度类别、默认 K/L/le/侧向支承/e0、D/C 限值、抗震调整）。' +
        '只改给出字段，其余保持不变；写插件 sidecar（不影响基础文档）。写盘操作，需要用户确认。',
      parameters: {
        gradeGroup: { type: 'string', enum: [...TIMBER_GROUPS], description: '默认组别 A/B' },
        serviceCondition: { type: 'string', enum: [...SERVICE_CONDITIONS], description: '使用条件（表 4.3.9-1）' },
        workingLife: { type: 'string', enum: [...WORKING_LIVES], description: '设计使用年限（表 4.3.9-2）' },
        moisture: { type: 'string', enum: [...MOISTURE_CONDITIONS], description: '含水率条件（4.3.2-3）' },
        applySizeAdjustment: { type: 'boolean', description: '是否采用 4.3.2-2 短边 ≥150mm 的 10% 强度提高' },
        memberCategory: { type: 'string', enum: [...MEMBER_CATEGORIES], description: '默认受压构件类别' },
        deflectionCategory: { type: 'string', enum: [...DEFLECTION_CATEGORIES], description: '默认挠度限值类别' },
        defaultKx: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Kx' },
        defaultKy: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Ky' },
        defaultLx: { type: 'number', minimum: 0, description: '默认 Lx（m，0 = 几何长度）' },
        defaultLy: { type: 'number', minimum: 0, description: '默认 Ly（m，0 = 几何长度）' },
        defaultLeFactor: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 le/lu' },
        defaultLateralBracing: { type: 'string', enum: [...LATERAL_BRACING], description: '默认侧向支承条件' },
        defaultInitialEccentricityRatio: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: '默认 e0/h（5.3.2）',
        },
        dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: '默认 D/C 限值' },
        considerSeismic: { type: 'boolean', description: '是否对地震组合按表 4.2.10 乘 γRE' },
      },
      impact: 'irreversible',
      execute: (args) => {
        const patch: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(args)) {
          if (value !== undefined) patch[key] = value
        }
        const mutation = service.updatePreferences(patch)
        return {
          ok: true,
          path: mutation.path,
          preferences: mutation.state.preferences,
          issues: mutation.state.issues,
        }
      },
    }),
    defineTool({
      name: 'timber.list_design_groups',
      description: '列出木结构设计组（组名、构件集合、组覆盖项）与每个构件所属的组。只读。',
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
      name: 'timber.save_design_group',
      description:
        '新建或更新一个设计组（按 id）。一个构件只允许属于一个设计组：保存时会从其它组移除重复构件。' +
        '写插件 sidecar，需要用户确认。',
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
          description:
            '组级覆盖项：键是构件 id 字符串，值是该构件的覆盖字段（Kx/Ky/Lx/Ly/leFactor/lateralBracing/gradeGroup/memberCategory/deflectionCategory/initialEccentricityRatio/designSection/dcLimit）',
        },
      },
      impact: 'irreversible',
      execute: (args) =>
        service.saveGroup({
          id: args.id,
          name: args.name,
          memberIds: args.memberIds,
          overrides: args.overrides ?? {},
        }),
    }),
    defineTool({
      name: 'timber.delete_design_group',
      description: '删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响）。写插件 sidecar，需要用户确认。',
      parameters: {
        id: { type: 'string', required: true, description: '设计组 id' },
      },
      impact: 'irreversible',
      execute: (args) => service.deleteGroup(args.id),
    }),
    defineTool({
      name: 'timber.get_member_design',
      description:
        '查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的”。只读。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
      },
      impact: 'read',
      execute: (args) => service.resolveMember(Number(args.memberId)),
    }),
    defineTool({
      name: 'timber.set_member_override',
      description:
        '设置一个构件的设计覆盖项（K/L/le/侧向支承/组别/受压类别/挠度类别/e0/设计截面/D-C 限值）。' +
        '只合并给出的字段；`null` 表示显式恢复自动。写插件 sidecar，需要用户确认。',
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
      execute: (args) => service.setMemberOverride(Number(args.memberId), asDesignFields(args.fields)),
    }),
    defineTool({
      name: 'timber.clear_member_override',
      description:
        '清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部。写插件 sidecar，需要用户确认。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
        field: {
          type: 'string',
          enum: [
            'Kx',
            'Ky',
            'Lx',
            'Ly',
            'leFactor',
            'lateralBracing',
            'gradeGroup',
            'memberCategory',
            'deflectionCategory',
            'initialEccentricityRatio',
            'designSection',
            'dcLimit',
          ],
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
      name: 'timber.list_supported',
      description:
        '列出首版支持的木材等级/组别、截面形状、已实现与不适用条文。只读。',
      parameters: {},
      impact: 'read',
      execute: () => ({
        code: 'GB 50005-2017',
        grades: TIMBER_GRADES,
        groups: TIMBER_GROUPS,
        shapes: ['rect'],
        implemented: [
          'GB 50005-2017 5.1.1 轴心受拉',
          '5.1.2-1 轴心受压强度',
          '5.1.2-2/5.1.4 轴心受压稳定（两主轴）',
          '4.3.17 受压构件长细比',
          '5.2.1-1 受弯强度',
          '5.2.1-2/5.2.2/5.2.3 受弯侧向稳定',
          '5.2.4 受剪',
          '5.2.10 双向受弯',
          '5.3.1 拉弯',
          '5.3.2 压弯强度与平面内稳定',
          '5.3.3 压弯平面外稳定',
          '5.2.9/表 4.3.15 挠度（仅标准组合）',
        ],
        notSupported: [
          '连接与紧固件（第 6 章）',
          '防火（第 10 章）',
          '楼盖振动（附录 Q）',
          '长期变形/蠕变',
          '胶合木/CLT/规格材/进口结构材专项',
          '非矩形截面（圆/工/箱/T/槽/角/Z）',
          '组合截面与变截面（taper）',
          '二阶效应',
          '双向压弯（5.3）',
          '切口/局部承压（5.2.6–5.2.8）',
          '扭转',
        ],
        runIsUserOnly: true,
      }),
    }),
  ]
}
