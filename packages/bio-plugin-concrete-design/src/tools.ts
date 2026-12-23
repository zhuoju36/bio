/**
 * 混凝土设计的 **AI 工具表**（ADR-0016）。
 *
 * ## 只读 + 参数编辑，**不含运行验算**
 *
 * 任务硬约束：运行验算只能用户点击；AI 不得求解/验算。因此本文件**没有**
 * `concrete.run` / `struct.run_concrete_design` 之类的工具：AI 能查结果、改
 * 设计组/首选项/覆盖项，但不能触发一轮新的验算。
 *
 * 参数写入是 sidecar 持久化（写盘），按工具契约标 `irreversible`，走确认闸门。
 * 读工具标 `read`，不需要确认。
 *
 * ## 为什么不把首选项拆成十几个工具
 *
 * `concrete.update_preferences` 一次收多个可选字段，语义与 UI 表单一致：
 * 改一项不影响其它项；服务面负责合并 + 校验。拆成十几个工具只会让模型
 * 在多轮里反复调用、更容易漏字段。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor, ValueSpec } from '@building-in-one/bio-sdk'

import type { ConcreteDesignService } from './service.ts'
import {
  CONCRETE_GRADES,
  REBAR_GRADES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  STRUCTURAL_SYSTEMS,
} from './types.ts'

/** 工具表依赖（服务面 + 只读结果的窄接口）。 */
export interface ConcreteToolsDeps {
  readonly service: ConcreteDesignService
}

/** 设计字段的对象参数（覆盖项 / 组覆盖共用）。 */
const DESIGN_FIELDS = {
  b: { type: 'number', minimum: 0.05, maximum: 5, description: '截面宽度 b（m）；null = 用文档矩形截面' },
  h: { type: 'number', minimum: 0.05, maximum: 5, description: '截面高度 h（m）；null = 用文档矩形截面' },
  as: { type: 'number', minimum: 10, maximum: 300, description: '受拉钢筋合力点至受拉边缘距离 as（mm）' },
  coverMm: { type: 'number', minimum: 10, maximum: 100, description: '混凝土保护层厚度（mm）' },
  concreteGrade: { type: 'string', enum: [...CONCRETE_GRADES], description: '混凝土强度等级' },
  longitudinalGrade: { type: 'string', enum: [...REBAR_GRADES], description: '纵筋牌号' },
  stirrupGrade: { type: 'string', enum: [...REBAR_GRADES], description: '箍筋牌号' },
  seismicGrade: { type: 'string', enum: [...SEISMIC_GRADES], description: '抗震等级（构造限值）' },
  dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: 'D/C 限值（0.5–1.0，不得比规范更松）' },
} as const satisfies Record<string, ValueSpec>

/** 设计字段的 TypeScript 形状（工具入参是 `unknown`，交给服务面校验）。 */
function asDesignFields(value: unknown): unknown {
  return value
}

/** 构造工具表。 */
export function concreteTools(deps: ConcreteToolsDeps): readonly ToolDescriptor[] {
  const { service } = deps
  return [
    defineTool({
      name: 'concrete.get_state',
      description:
        '读取混凝土设计的当前状态：首选项、设计组、构件覆盖项、构件清单、最近一次验算结果（若有）与 sidecar 校验问题。' +
        '只读；不会运行验算。',
      parameters: {},
      impact: 'read',
      execute: () => service.snapshot(),
    }),
    defineTool({
      name: 'concrete.query_results',
      description:
        '查询最近一次**用户已运行**的混凝土验算结果摘要：构件控制 D/C、控制组合/判据/条文、所需 As/Asv-s、失败与跳过项。' +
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
              ? '上一次验算结果已过期（文档/求解结果变了）；请让用户在 Ribbon「构件设计 → 混凝土 → 运行验算」重新运行。'
              : '还没有运行过混凝土验算；请让用户点「运行验算」（AI 不得自行求解/验算）。',
          }
        }
        const members = state.result.members
          .filter((member) => args.memberId === undefined || member.memberId === args.memberId)
          .slice(0, args.limit ?? 50)
          .map((member) => ({
            memberId: member.memberId,
            name: member.name,
            role: member.role,
            section: member.sectionLabel,
            concreteGrade: member.concreteGrade,
            longitudinalGrade: member.longitudinalGrade,
            stirrupGrade: member.stirrupGrade,
            seismicGrade: member.seismicGrade,
            rhoMin: member.rhoMin,
            rhoMax: member.rhoMax,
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
            longitudinalBars: member.longitudinalBars,
            stirrups: member.stirrups,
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
      name: 'concrete.get_report',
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
      name: 'concrete.update_preferences',
      description:
        '更新混凝土设计首选项（规范版本固定 GB 50010-2010（2015年版）；可改结构体系/抗震设防类别/抗震等级/' +
        '混凝土等级/纵筋牌号/箍筋牌号/保护层/as/默认纵筋配筋率/默认箍筋配筋率/D/C 限值/是否抗震调整/高层开关）。' +
        '只改给出字段，其余保持不变；写插件 sidecar（不影响基础文档）。写盘操作，需要用户确认。',
      parameters: {
        structuralSystem: { type: 'string', enum: [...STRUCTURAL_SYSTEMS], description: '结构体系' },
        seismicCategory: { type: 'string', enum: [...SEISMIC_CATEGORIES], description: '抗震设防类别' },
        seismicGrade: { type: 'string', enum: [...SEISMIC_GRADES], description: '默认抗震等级' },
        concreteGrade: { type: 'string', enum: [...CONCRETE_GRADES], description: '默认混凝土等级' },
        longitudinalGrade: { type: 'string', enum: [...REBAR_GRADES], description: '默认纵筋牌号' },
        stirrupGrade: { type: 'string', enum: [...REBAR_GRADES], description: '默认箍筋牌号' },
        coverMm: { type: 'number', minimum: 10, maximum: 100, description: '默认保护层（mm）' },
        defaultAsMm: { type: 'number', minimum: 10, maximum: 300, description: '默认 as（mm）' },
        defaultLongitudinalRatio: {
          type: 'number',
          minimum: 0.2,
          maximum: 5,
          description: '默认纵筋配筋率（%；受弯按 b·h0、受压按 b·h 计）',
        },
        defaultStirrupRatio: {
          type: 'number',
          minimum: 0.02,
          maximum: 1.5,
          description: '默认箍筋面积配筋率（%；ρsv=Asv/(b·s)）',
        },
        dcLimit: { type: 'number', minimum: 0.5, maximum: 1, description: '默认 D/C 限值' },
        considerSeismic: { type: 'boolean', description: '是否考虑抗震调整 γRE' },
        highRise: { type: 'boolean', description: '是否高层（追加 JGJ 3-2010 构造限值）' },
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
      name: 'concrete.list_design_groups',
      description: '列出混凝土设计组（组名、构件集合、组覆盖项）与每个构件所属的组。只读。',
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
      name: 'concrete.save_design_group',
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
            '组级覆盖项：键是构件 id 字符串，值是该构件的覆盖字段（b/h/as/coverMm/concreteGrade/longitudinalGrade/stirrupGrade/seismicGrade/dcLimit）',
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
      name: 'concrete.delete_design_group',
      description: '删除一个设计组（组内覆盖项一并消失；构件级覆盖项不受影响）。写插件 sidecar，需要用户确认。',
      parameters: {
        id: { type: 'string', required: true, description: '设计组 id' },
      },
      impact: 'irreversible',
      execute: (args) => service.deleteGroup(args.id),
    }),
    defineTool({
      name: 'concrete.get_member_design',
      description:
        '查看一个构件的设计参数三层继承（默认/设计组/构件覆盖 + 生效值 + 来源），用于解释“这个 b/h 或抗震等级是从哪来的”。只读。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
      },
      impact: 'read',
      execute: (args) => service.resolveMember(Number(args.memberId)),
    }),
    defineTool({
      name: 'concrete.set_member_override',
      description:
        '设置一个构件的设计覆盖项（b/h、as、保护层、混凝土/纵筋/箍筋等级、抗震等级、D/C 限值）。' +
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
      name: 'concrete.clear_member_override',
      description:
        '清除一个构件的覆盖项：给 `field` 只清除该字段（恢复继承），不给则清除全部。写插件 sidecar，需要用户确认。',
      parameters: {
        memberId: { type: 'number', integer: true, minimum: 1, required: true, description: '构件 id' },
        field: {
          type: 'string',
          enum: [
            'b',
            'h',
            'as',
            'coverMm',
            'concreteGrade',
            'longitudinalGrade',
            'stirrupGrade',
            'seismicGrade',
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
      name: 'concrete.list_supported',
      description:
        '列出首版支持的矩形梁/柱、混凝土等级、钢筋牌号、抗震等级与不适用项（圆形/型钢混凝土/预应力/节点/抗扭/疲劳/非线性/梁双向/体系 P-Δ 等）。只读。',
      parameters: {},
      impact: 'read',
      execute: () => ({
        code: 'GB 50010-2010（2015年版）/ GB 55008-2021 / GB/T 50011-2010（2024年版）/ JGJ 3-2010',
        concreteGrades: CONCRETE_GRADES,
        rebarGrades: REBAR_GRADES,
        seismicGrades: SEISMIC_GRADES,
        shapes: ['rect'],
        members: ['矩形梁（单筋抗弯）', '矩形柱（对称配筋偏心受压 / 双向偏压承载力复核 / 双向受剪）'],
        checks: [
          '梁正截面受弯 GB 50010-2010 6.2.10',
          '柱对称配筋偏心受压 GB 50010-2010 6.2.17',
          '柱双向偏压承载力复核 GB 50010-2010 6.2.21（Nikitin 近似；D/C=NDesign/Nu）',
          '柱构件级 P-δ 二阶效应 GB 50010-2010 6.2.3 / 6.2.4（Cm-ηns）',
          '斜截面受剪 GB 50010-2010 6.3.4（梁）/ 6.3.12（柱，强轴/弱轴）',
          '柱双向受剪 GB 50010-2010 6.3.12 / 6.3.1（强轴/弱轴分别验算）',
          '受剪截面限制 GB 50010-2010 6.3.1',
          '最小/最大配筋率 GB 50010-2010 8.5.1 / GB/T 50011-2010 6.3.7-1 / 6.3.8-3',
          '抗震受压区高度比 / 轴压比 / 箍筋构造',
        ],
        notSupported: [
          '圆形、环形、T/I 形、箱形、型钢混凝土、组合截面',
          '预应力混凝土',
          '节点/连接（锚固、搭接、牛腿、节点核芯区）',
          '抗扭、抗冲切、局部受压、疲劳',
          '梁双向受弯 / 梁双向受剪',
          '柱双向偏拉（偏心受拉）',
          '体系侧移二阶效应（P-Δ，附录 B；构件级 P-δ 已按 6.2.3/6.2.4 考虑）',
          '裂缝宽度、挠度（正常使用极限状态）',
          '非线性分析、性能化设计',
          '板、墙、基础',
        ],
        runIsUserOnly: true,
      }),
    }),
  ]
}
