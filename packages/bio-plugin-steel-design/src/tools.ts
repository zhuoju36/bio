/**
 * 钢结构设计的 **AI 工具表**（ADR-0016）。
 *
 * ## 只读 + 参数编辑，**不含运行验算**
 *
 * 任务硬约束：运行验算只能用户点击；AI 不得求解/验算。因此本文件**没有**
 * `struct.run_steel_design` / `steel.run` 之类的工具：AI 能查结果、改设计组/
 * 首选项/覆盖项，但不能触发一轮新的验算。
 *
 * 参数写入是 sidecar 持久化（写盘），按工具契约标 `irreversible`，走确认闸门。
 * 读工具标 `read`，不需要确认。
 *
 * ## 为什么不把首选项拆成十几个工具
 *
 * `steel.update_preferences` 一次收多个可选字段，语义与 UI 表单一致：
 * 改一项不影响其它项；服务面负责合并 + 校验。拆成十几个工具只会让模型
 * 在多轮里反复调用、更容易漏字段。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ValueSpec } from '@building-in-one/bio-sdk'

import type { SteelDesignService } from './service.ts'
import {
  MEMBER_ROLES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  SECTION_CLASSES,
  STABILITY_CURVES,
  STEEL_GRADES,
  STRUCTURAL_SYSTEMS,
} from './types.ts'

/** 工具表依赖（服务面 + 只读结果的窄接口）。 */
export interface SteelToolsDeps {
  readonly service: SteelDesignService
}

/** 设计字段的对象参数（覆盖项 / 组覆盖共用）。 */
const DESIGN_FIELDS = {
  Kx: { type: 'number', minimum: 0.1, maximum: 10, description: '强轴计算长度系数 Kx（缺省 1.0）' },
  Ky: { type: 'number', minimum: 0.1, maximum: 10, description: '弱轴计算长度系数 Ky（缺省 1.0）' },
  Kz: { type: 'number', minimum: 0.1, maximum: 10, description: '扭转计算长度系数 Kz（首版仅记录）' },
  Lx: { type: 'number', minimum: 0, description: '强轴计算长度 Lx（m）；0 = 取构件几何长度' },
  Ly: { type: 'number', minimum: 0, description: '弱轴计算长度 Ly（m）；0 = 取构件几何长度' },
  Lz: { type: 'number', minimum: 0, description: '扭转计算长度 Lz（m）；0 = 取构件几何长度' },
  Cb: { type: 'number', minimum: 0.1, maximum: 10, description: 'φb 的等效弯矩系数 Cb（缺省 1.0）' },
  Cm: { type: 'number', minimum: 0.1, maximum: 10, description: 'βm 备用值 Cm（βmx/βmy 未给时使用）' },
  betaMx: { type: 'number', description: '平面内等效弯矩系数 βmx（缺省按端弯矩自动）' },
  betaMy: { type: 'number', description: '平面内等效弯矩系数 βmy（缺省按端弯矩自动）' },
  betaT: { type: 'number', description: '平面外等效弯矩系数 βt（缺省按端弯矩自动）' },
  sectionClass: {
    type: 'string',
    enum: [...SECTION_CLASSES, 'auto'],
    description:
      '截面板件宽厚比等级；auto = 按表 3.5.1 自动判定；压弯/受弯 S5 首版拒绝（轴心角色 auto S5 仅展示分类、仍按 7.x 验算）',
  },
  stabilityCurveX: {
    type: 'string',
    enum: [...STABILITY_CURVES, 'auto'],
    description: '强轴稳定曲线；auto = 按截面形式给保守默认',
  },
  stabilityCurveY: {
    type: 'string',
    enum: [...STABILITY_CURVES, 'auto'],
    description: '弱轴稳定曲线；auto = 按截面形式给保守默认',
  },
  seismicGrade: { type: 'string', enum: [...SEISMIC_GRADES], description: '抗震等级（构造限值）' },
  memberRole: {
    type: 'string',
    enum: ['auto', ...MEMBER_ROLES],
    description:
      '受力角色：column/beam 按压弯/拉弯（第 8 章）；chord/brace 按轴心受力构件（7.1.1/7.2.1/7.3.1/7.4.6）；auto = 按几何与逐站/组合轴力弯矩占比判定',
  },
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

/** 设计字段的 TypeScript 形状（工具入参是 `unknown`，交给服务面校验）。 */
function asDesignFields(value: unknown): unknown {
  return value
}

/** 构造工具表。 */
export function steelTools(deps: SteelToolsDeps): readonly ToolDescriptor[] {
  const { service } = deps
  return [
    defineTool({
      name: 'steel.get_state',
      description:
        '读取钢结构设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题。' +
        '只读；不会运行验算。',
      parameters: {},
      impact: 'read',
      execute: () => service.snapshot(),
    }),
    defineTool({
      name: 'steel.query_results',
      description:
        '查询最近一次**用户已运行**的钢结构验算结果摘要：构件控制 D/C、控制组合/判据/条文、失败与跳过项。' +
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
                ? '上一次验算结果已过期（文档/求解结果变了）；请让用户在 Ribbon「构件设计 → 钢结构 → 运行验算」重新运行。'
                : '还没有运行过钢结构验算；请让用户点「运行验算」（AI 不得自行求解/验算）。',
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
            sectionClass: member.sectionClass,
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
                    seismic: member.governing.seismic,
                    gammaRE: member.governing.gammaRE,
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
      name: 'steel.get_report',
      description:
        '读取最近一次用户已运行验算的 Markdown 报告全文（含依据、限制、逐站结果）。只读；不运行验算。',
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
      name: 'steel.update_preferences',
      description:
        '更新钢结构设计首选项（规范版本固定 GB 50017-2017；可改结构体系/抗震设防类别/抗震等级/默认 K、L、Cb、β、截面分类、稳定曲线、D/C 限值、是否抗震调整、高层开关）。' +
        '只改给出字段，其余保持不变；写插件 sidecar（不影响基础文档）。写盘操作，需要用户确认。',
      parameters: {
        structuralSystem: { type: 'string', enum: [...STRUCTURAL_SYSTEMS], description: '结构体系' },
        seismicCategory: { type: 'string', enum: [...SEISMIC_CATEGORIES], description: '抗震设防类别' },
        seismicGrade: { type: 'string', enum: [...SEISMIC_GRADES], description: '默认抗震等级' },
        defaultKx: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Kx' },
        defaultKy: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Ky' },
        defaultKz: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Kz' },
        defaultLx: { type: 'number', minimum: 0, description: '默认 Lx（m，0 = 几何长度）' },
        defaultLy: { type: 'number', minimum: 0, description: '默认 Ly（m，0 = 几何长度）' },
        defaultLz: { type: 'number', minimum: 0, description: '默认 Lz（m，0 = 几何长度）' },
        defaultCb: { type: 'number', minimum: 0.1, maximum: 10, description: '默认 Cb' },
        defaultBetaMx: { type: 'number', description: '默认 βmx（缺省自动）' },
        defaultBetaMy: { type: 'number', description: '默认 βmy（缺省自动）' },
        defaultBetaT: { type: 'number', description: '默认 βt（缺省自动）' },
        sectionClass: { type: 'string', enum: [...SECTION_CLASSES, 'auto'], description: '默认截面分类' },
        stabilityCurveX: { type: 'string', enum: [...STABILITY_CURVES, 'auto'], description: '默认强轴稳定曲线' },
        stabilityCurveY: { type: 'string', enum: [...STABILITY_CURVES, 'auto'], description: '默认弱轴稳定曲线' },
        dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: '默认 D/C 限值' },
        considerSeismic: { type: 'boolean', description: '是否考虑抗震调整 γRE' },
        highRise: { type: 'boolean', description: '是否高层（追加 JGJ 99 限值/层间位移提示）' },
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
      name: 'steel.list_design_groups',
      description: '列出钢结构设计组（组名、构件集合、组覆盖项）与每个构件所属的组。只读。',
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
      name: 'steel.save_design_group',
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
            '组级覆盖项：键是构件 id 字符串，值是该构件的覆盖字段（Kx/Ky/Lx/Cb/betaMx/sectionClass/designSection/dcLimit 等）',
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
      name: 'steel.delete_design_group',
      description: '删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响）。写插件 sidecar，需要用户确认。',
      parameters: {
        id: { type: 'string', required: true, description: '设计组 id' },
      },
      impact: 'irreversible',
      execute: (args) => service.deleteGroup(args.id),
    }),
    defineTool({
      name: 'steel.get_member_design',
      description:
        '查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 Kx 是从哪来的”。只读。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
      },
      impact: 'read',
      execute: (args) => service.resolveMember(Number(args.memberId)),
    }),
    defineTool({
      name: 'steel.set_member_override',
      description:
        '设置一个构件的设计覆盖项（K/L、Cb/Cm、β、截面分类、设计截面、抗震等级、D/C 限值）。' +
        '字段包含受力角色 memberRole（auto/column/beam/chord/brace；弦杆/支撑按第 7 章轴心构件）；' +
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
      name: 'steel.clear_member_override',
      description:
        '清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部。写插件 sidecar，需要用户确认。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
        field: {
          type: 'string',
          enum: [
            'Kx',
            'Ky',
            'Kz',
            'Lx',
            'Ly',
            'Lz',
            'Cb',
            'Cm',
            'betaMx',
            'betaMy',
            'betaT',
            'sectionClass',
            'stabilityCurveX',
            'stabilityCurveY',
            'designSection',
            'seismicGrade',
            'memberRole',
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
      name: 'steel.list_supported',
      description:
        '列出首版支持的钢材牌号、截面形状、截面分类与不适用项（节点/连接、抗剪/抗扭/疲劳/冷弯/二阶/性能化、圆管双向压弯、单轴对称、变截面、S5）。只读。',
      parameters: {},
      impact: 'read',
      execute: () => ({
        code: 'GB 50017-2017（含 2019-07 勘误）',
        grades: STEEL_GRADES,
        shapes: ['h', 'box', 'ring'],
        sectionClasses: SECTION_CLASSES,
        seismicGrades: SEISMIC_GRADES,
        notSupported: [
          '节点/连接（焊缝、螺栓、节点板、节点域）',
          '抗剪/抗扭/疲劳/冷弯',
          '直接分析法二阶效应（首版只用一阶结果）',
          '性能化设计',
          '圆管双向压弯 GB 50017-2017 8.2.4',
          '单轴对称截面 8.2.1-4',
          '变截面（taper）与 beta≠0',
          '压弯/受弯 S5 薄壁截面（8.4.2 有效截面法）；轴心角色 auto S5 仍按 7.x 验算',
          '层间位移等体系级验算（单列为 skipped）',
        ],
        runIsUserOnly: true,
      }),
    }),
  ]
}
