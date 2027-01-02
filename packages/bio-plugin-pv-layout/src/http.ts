import {
  createDefaultPvProject,
  derivePvProject,
  parsePvProject,
  type PvIssue,
} from '@building-in-one/bio-pv-core'
import type {
  HttpRouteDescriptor,
  HttpRouteRequest,
  HttpRouteResponse,
} from '@building-in-one/bio-sdk'

export const PV_PROJECT_ENDPOINT = '/api/pv/project'
export const PV_PROJECT_SERVICE_ID = 'pv.project.v1'

type PvJsonResponse = Extract<HttpRouteResponse, { readonly json: unknown }>

interface UnknownRecord {
  readonly [key: string]: unknown
}

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failure(status: number, issues: readonly PvIssue[]): PvJsonResponse {
  return {
    status,
    json: {
      ok: false,
      issues,
      error: {
        code: issues[0]?.code ?? 'pv-project-invalid',
        message: issues[0]?.message ?? '光伏项目无效。',
      },
    },
  }
}

function methodNotAllowed(): PvJsonResponse {
  return failure(405, [
    {
      code: 'method-not-allowed',
      path: 'method',
      message: `光伏项目接口只接受 POST ${PV_PROJECT_ENDPOINT}。`,
    },
  ])
}

function invalidAction(action: unknown): PvJsonResponse {
  return failure(400, [
    {
      code: 'pv-action-invalid',
      path: 'action',
      message: `action 只能是 inspect / default（实际 ${JSON.stringify(action)}）。`,
    },
  ])
}

function inspectProject(project: unknown): PvJsonResponse {
  const parsed = parsePvProject(project)
  if (!parsed.ok) return failure(422, parsed.issues)
  const derived = derivePvProject(parsed.value)
  return {
    status: 200,
    json: {
      ok: true,
      project: parsed.value,
      derived,
    },
  }
}

/**
 * 光伏项目校验 / 派生接口。
 *
 * M0 只做两件无状态的事：
 * - `default`：由核心生成最小示例项目（新建项目）；
 * - `inspect`：校验输入并返回归一化项目与派生布置（打开 / 编辑后刷新）。
 *
 * 项目文件的保存 / 打开由客户端文件流程完成；核心不在这里写盘，也不接入
 * 工作区项目存储（ADR-0108 M0 边界）。
 */
export function handlePvProjectHttp(req: HttpRouteRequest): PvJsonResponse {
  if (req.pathname !== PV_PROJECT_ENDPOINT) {
    return {
      status: 404,
      json: {
        ok: false,
        error: {
          code: 'route-not-found',
          message: `接口不存在：${req.pathname}。`,
        },
      },
    }
  }
  if (req.method !== 'POST') return methodNotAllowed()
  if (!isRecord(req.body)) {
    return failure(400, [
      {
        code: 'pv-body-required',
        path: 'body',
        message: '请求体必须是 JSON 对象。',
      },
    ])
  }

  const action = req.body['action'] ?? 'inspect'
  if (action === 'inspect') return inspectProject(req.body['project'])
  if (action === 'default') {
    const id = req.body['id']
    const name = req.body['name']
    return inspectProject(
      createDefaultPvProject({
        ...(typeof id === 'string' && id.trim() !== '' ? { id } : {}),
        ...(typeof name === 'string' && name.trim() !== '' ? { name } : {}),
      }),
    )
  }
  return invalidAction(action)
}

export function createPvProjectHttpRoute(): HttpRouteDescriptor {
  return {
    prefixes: [PV_PROJECT_ENDPOINT],
    maxBodyBytes: 2 * 1024 * 1024,
    invalidJsonError: {
      code: 'pv-invalid-json',
      message: '请求体不是合法 JSON；光伏项目接口只接受 JSON。',
      field: 'body',
    },
    handle: (req) => handlePvProjectHttp(req),
  }
}
