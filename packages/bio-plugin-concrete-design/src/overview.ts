/**
 * 验算结果的**摘要视图**与明细入口。
 *
 * 背景（issue #1 第 5 项）：`POST /api/concrete/run` 曾一次返回完整
 * `{result, state}`；大模型（例如 957 构件 × 20 组合 × 7 站）下结果可达
 * 几十 MB，客户端 `JSON.stringify` 直接报 `Invalid string length`，
 * 接口 500。这里只把结果里"展示/云图/摘要"需要的字段留下，逐站/逐组合/
 * 逐判据明细按构件走 `/api/concrete/detail`，结果行/统计走
 * `/api/concrete/query`。
 *
 * 注意：这是**有损视图**（明确标记 `compact: true`），不是把站结果清空。
 * 旧的全量结构仍可从 `GET /api/concrete/result` 或 run `{full:true}` 获取。
 */

import {
  CONCRETE_QUERY_DEFAULT_LIMIT,
  CONCRETE_QUERY_MAX_LIMIT,
  CONCRETE_QUERY_VIEWS,
} from './query.ts'
import type {
  ConcreteDesignResult,
  ConcreteDesignResultOverview,
  ConcreteMemberOverview,
  ConcreteMemberResult,
  ConcreteResultDetailReference,
} from './types.ts'

/** 摘要里一根构件：丢掉 `stations`（以及只随站/组合变化的 warnings）。 */
export function memberOverviewOf(member: ConcreteMemberResult): ConcreteMemberOverview {
  return {
    memberId: member.memberId,
    name: member.name,
    ...(member.groupName === undefined ? {} : { groupName: member.groupName }),
    role: member.role,
    points: member.points,
    sectionLabel: member.sectionLabel,
    concreteGrade: member.concreteGrade,
    longitudinalGrade: member.longitudinalGrade,
    stirrupGrade: member.stirrupGrade,
    seismicGrade: member.seismicGrade,
    rhoMin: member.rhoMin,
    rhoMax: member.rhoMax,
    longitudinalBars: member.longitudinalBars,
    stirrups: member.stirrups,
    governing: member.governing,
  }
}

/** 完整结果 → 摘要视图（保留身份、汇总、组合、体系项、限制与跳过清单）。 */
export function resultOverviewOf(result: ConcreteDesignResult): ConcreteDesignResultOverview {
  return {
    compact: true,
    documentGuid: result.documentGuid,
    inputHash: result.inputHash,
    generatedAt: result.generatedAt,
    preferences: result.preferences,
    members: result.members.map(memberOverviewOf),
    skippedMembers: result.skippedMembers,
    summary: result.summary,
    combinations: result.combinations,
    systemChecks: result.systemChecks,
    notes: result.notes,
  }
}

/** 摘要响应的明细/分页入口（从同一处给客户端，避免各端猜路由/上限）。 */
export function concreteDetailReference(): ConcreteResultDetailReference {
  return {
    member: '/api/concrete/detail?memberId={memberId}',
    query: '/api/concrete/query?view={view}&offset={offset}&limit={limit}',
    views: [...CONCRETE_QUERY_VIEWS],
    defaultLimit: CONCRETE_QUERY_DEFAULT_LIMIT,
    maxLimit: CONCRETE_QUERY_MAX_LIMIT,
    // 全量结果（含 stations）保持旧接口；默认响应已不再内嵌它。
    fullResult: '/api/concrete/result',
  }
}
