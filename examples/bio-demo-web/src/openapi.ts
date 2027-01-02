/**
 * 从 BiO 工具契约（`ParamShape` / `ValueSpec`）与当前激活 Profile 实时编译 OpenAPI 3.1.0 文档（ADR-0078 M2）。
 *
 * 单一真相源：不手工维护第二份工具参数 schema；动态切换 Bundle 后下一次请求
 * `GET /api/openapi.json` 立即反映新工作台的工具清单与参数定义。
 */

import type { ParamShape, ValueSpec } from '@building-in-one/bio-core'

import type { PublicHeadlessPolicy } from './headless.ts'
import type { ProfileCapabilities } from './profile-switch.ts'
import type { ServerToolInfo } from './tool-gateway.ts'

export type JsonSchema = Record<string, unknown>

/** 将单个 `ValueSpec` 编译为标准 JSON Schema（OpenAPI 3.1 / Draft 2020-12 兼容）。 */
export function valueSpecToJsonSchema(spec: ValueSpec): JsonSchema {
  const base: JsonSchema = {}
  if (spec.description !== undefined && spec.description !== '') {
    base['description'] = spec.description
  }

  switch (spec.type) {
    case 'string': {
      base['type'] = 'string'
      if (spec.enum !== undefined && spec.enum.length > 0) {
        base['enum'] = [...spec.enum]
      }
      return base
    }
    case 'number': {
      base['type'] = spec.integer === true ? 'integer' : 'number'
      if (spec.minimum !== undefined) base['minimum'] = spec.minimum
      if (spec.maximum !== undefined) base['maximum'] = spec.maximum
      if (spec.enum !== undefined && spec.enum.length > 0) {
        base['enum'] = [...spec.enum]
      }
      return base
    }
    case 'boolean': {
      base['type'] = 'boolean'
      return base
    }
    case 'array': {
      base['type'] = 'array'
      base['items'] = valueSpecToJsonSchema(spec.items)
      return base
    }
    case 'object': {
      const properties: Record<string, JsonSchema> = {}
      const required: string[] = []
      for (const [key, child] of Object.entries(spec.properties)) {
        properties[key] = valueSpecToJsonSchema(child)
        if (child.required === true) required.push(key)
      }
      base['type'] = 'object'
      base['properties'] = properties
      if (required.length > 0) base['required'] = required
      if (spec.additionalProperties !== undefined) {
        base['additionalProperties'] = spec.additionalProperties
      }
      return base
    }
  }
}

/** 将工具参数表 `ParamShape` 编译为对象 JSON Schema。 */
export function paramShapeToJsonSchema(shape: ParamShape): JsonSchema {
  const properties: Record<string, JsonSchema> = {}
  const required: string[] = []
  for (const [key, spec] of Object.entries(shape)) {
    properties[key] = valueSpecToJsonSchema(spec)
    if (spec.required === true) required.push(key)
  }
  const schema: JsonSchema = {
    type: 'object',
    properties,
    additionalProperties: false,
  }
  if (required.length > 0) {
    schema['required'] = required
  }
  return schema
}

/** 将工具名转为合法的 OpenAPI component schema key（`struct.add_beam` → `ToolArgs_struct_add_beam`）。 */
export function toolSchemaComponentName(toolName: string): string {
  const sanitized = toolName.replace(/[^A-Za-z0-9_]/g, '_')
  return `ToolArgs_${sanitized}`
}

export interface BuildOpenApiInput {
  readonly version: string
  readonly serverUrl: string
  readonly profile: {
    readonly id: string
    readonly name: string
    readonly description?: string
  }
  readonly capabilities: ProfileCapabilities
  readonly tools: readonly ServerToolInfo[]
  readonly headlessPolicy?: PublicHeadlessPolicy | undefined
}

export interface OpenApiDocument {
  readonly openapi: '3.1.0'
  readonly info: {
    readonly title: string
    readonly version: string
    readonly description: string
  }
  readonly servers: readonly { readonly url: string }[]
  readonly components: {
    readonly securitySchemes?: Readonly<Record<string, unknown>>
    readonly schemas: Readonly<Record<string, JsonSchema>>
  }
  readonly paths: Readonly<Record<string, unknown>>
  readonly 'x-bio-profile': {
    readonly id: string
    readonly name: string
    readonly headless: boolean
    readonly toolCount: number
  }
}

/**
 * 构造当前运行态的 OpenAPI 3.1.0 规范文档。
 */
export function buildOpenApiDocument(input: BuildOpenApiInput): OpenApiDocument {
  const headless = input.headlessPolicy?.enabled === true
  const authRequired = input.headlessPolicy?.authRequired === true
  const security = authRequired ? [{ bearerAuth: [] }] : undefined

  const schemas: Record<string, JsonSchema> = {
    ErrorResponse: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            field: { type: 'string' },
          },
        },
      },
    },
    HealthResponse: {
      type: 'object',
      required: ['ok', 'version', 'profile', 'caches'],
      properties: {
        ok: { type: 'boolean', const: true },
        version: { type: 'string' },
        profile: { type: ['string', 'null'] },
        caches: { type: 'object' },
        ...(headless
          ? {
              headless: { type: 'boolean', const: true },
              headlessPolicy: { type: 'object' },
            }
          : {}),
      },
    },
    ProfileSwitchRequest: {
      type: 'object',
      required: ['profileId'],
      properties: {
        profileId: {
          type: 'string',
          description: '目标 Bundle / Profile ID（见 GET /api/bundles 与 GET /api/profile）',
        },
        confirm: {
          type: 'boolean',
          description: '当前有已打开文档时需传 true 以确认重置文档会话',
        },
      },
    },
    ToolListResponse: {
      type: 'object',
      required: ['ok', 'profile', 'tools'],
      properties: {
        ok: { type: 'boolean', const: true },
        profile: { type: 'string' },
        tools: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'title', 'description', 'parameters', 'impact', 'owner', 'source'],
            properties: {
              name: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
              parameters: { type: 'object' },
              impact: { type: 'string', enum: ['read', 'reversible', 'irreversible'] },
              owner: { type: 'string' },
              source: { type: 'string', const: 'server' },
            },
          },
        },
      },
    },
    ToolCallResponse: {
      type: 'object',
      required: ['ok', 'name'],
      properties: {
        ok: { type: 'boolean' },
        name: { type: 'string' },
        result: { description: '工具执行成功返回值（ok=true 时出现）' },
        content: {
          type: 'array',
          items: {
            type: 'object',
            required: ['type', 'text'],
            properties: {
              type: { type: 'string', const: 'text' },
              text: { type: 'string' },
            },
          },
        },
        error: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            issues: { type: 'array', items: { type: 'string' } },
            requiresConfirmation: { type: 'boolean' },
          },
        },
      },
    },
    SessionSummary: {
      type: 'object',
      required: ['id', 'active', 'createdAt', 'lastAccessedAt', 'hasDocument'],
      properties: {
        id: { type: 'string' },
        label: { type: 'string' },
        active: { type: 'boolean' },
        createdAt: { type: 'string' },
        lastAccessedAt: { type: 'string' },
        hasDocument: { type: 'boolean' },
        documentGuid: { type: 'string' },
      },
    },
    JobSnapshot: {
      type: 'object',
      required: ['id', 'kind', 'status', 'sessionId', 'label', 'createdAt'],
      properties: {
        id: { type: 'string' },
        kind: { type: 'string', enum: ['solve', 'tool'] },
        status: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] },
        sessionId: { type: 'string' },
        label: { type: 'string' },
        createdAt: { type: 'string' },
        startedAt: { type: 'string' },
        finishedAt: { type: 'string' },
        elapsedMs: { type: 'number' },
        result: {},
        error: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            issues: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  }

  const toolCallVariants: JsonSchema[] = []
  for (const tool of input.tools) {
    const compName = toolSchemaComponentName(tool.name)
    schemas[compName] = paramShapeToJsonSchema(tool.parameters)
    toolCallVariants.push({
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', const: tool.name },
        arguments: { $ref: `#/components/schemas/${compName}` },
        confirmed: {
          type: 'boolean',
          description:
            tool.impact === 'read'
              ? '只读工具无需确认'
              : `影响面 ${tool.impact}；当 confirmPolicy 要求确认时需在请求体顶层传 true`,
        },
      },
    })
  }

  schemas['ToolCallRequest'] =
    toolCallVariants.length > 0
      ? {
          oneOf: toolCallVariants,
          description: `当前激活 Profile（${input.profile.id}）下的全部可用服务端工具调用请求。`,
        }
      : {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string' },
            arguments: { type: 'object' },
            confirmed: { type: 'boolean' },
          },
        }

  const protectedMeta = security !== undefined ? { security } : {}
  const allowProfileSwitch = input.headlessPolicy?.allowProfileSwitch ?? true
  const allowBundleManage = input.headlessPolicy?.allowBundleManage ?? !headless

  const paths: Record<string, unknown> = {
    '/api/health': {
      get: {
        operationId: 'getHealth',
        summary: '服务端健康检查与策略自省（无需 Token）',
        responses: {
          '200': {
            description: '服务健康',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HealthResponse' },
              },
            },
          },
        },
      },
    },
    '/api/openapi.json': {
      get: {
        operationId: 'getOpenApi',
        summary: '获取当前激活 Profile 的 OpenAPI 3.1 规范（切换 Bundle 后实时更新）',
        ...protectedMeta,
        responses: {
          '200': {
            description: 'OpenAPI 3.1.0 JSON',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        },
      },
    },
    '/api/profile': {
      get: {
        operationId: 'getProfile',
        summary: '查询当前激活的工作台 profile、已装配插件与能力表',
        ...protectedMeta,
        responses: {
          '200': {
            description: '当前激活 Profile',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        },
      },
    },
    '/api/profile/switch': {
      post: {
        operationId: 'switchProfile',
        summary: '动态切换到另一个已安装的 Bundle / Profile（切换后会重置文档会话）',
        'x-bio-enabled': allowProfileSwitch,
        ...protectedMeta,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ProfileSwitchRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: '切换成功；返回新 profile 能力表与工具数量',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          '403': {
            description: 'headless 实例禁用了运行时切换',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          '409': {
            description: '有在途请求/求解或需要 confirm: true',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/bundles': {
      get: {
        operationId: 'listBundles',
        summary: '列出内置与已安装的外部 Bundle',
        ...protectedMeta,
        responses: {
          '200': {
            description: 'Bundle 清单',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        },
      },
    },
    '/api/tools': {
      get: {
        operationId: 'listTools',
        summary: '列出当前激活 Profile 下所有可经网关调用的服务端工具',
        ...protectedMeta,
        responses: {
          '200': {
            description: '当前可用工具清单',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ToolListResponse' },
              },
            },
          },
        },
      },
    },
    '/api/tools/call': {
      post: {
        operationId: 'callTool',
        summary: '执行一条服务端工具（领域失败返回 200 { ok: false, error }，越权/未确认返回 4xx）',
        'x-bio-tools': input.tools.map((t) => ({
          name: t.name,
          impact: t.impact,
          owner: t.owner,
        })),
        ...protectedMeta,
        parameters: [
          {
            name: 'X-Bio-Session-Id',
            in: 'header',
            required: false,
            description: '可选多会话隔离 ID（默认 default；先通过 POST /api/sessions 创建）',
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ToolCallRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: '工具执行完成（ok=true 成功，ok=false 为可自愈的领域失败）',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ToolCallResponse' },
              },
            },
          },
          '400': {
            description: '请求体格式不合法',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          '403': {
            description: '未确认变更、未开启求解开关或工具依赖浏览器视口',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          '404': {
            description: '未知工具名或会话不存在',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          '409': {
            description: '求解进行中或无法跨会话切换',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/sessions': {
      get: {
        operationId: 'listSessions',
        summary: '列出所有多会话隔离槽位与当前激活会话',
        ...protectedMeta,
        responses: {
          '200': {
            description: '会话清单',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ok', 'activeSessionId', 'sessions'],
                  properties: {
                    ok: { type: 'boolean', const: true },
                    activeSessionId: { type: 'string' },
                    sessions: { type: 'array', items: { $ref: '#/components/schemas/SessionSummary' } },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        operationId: 'createSession',
        summary: '创建一个新的隔离文档会话（后续请求头携带 X-Bio-Session-Id 使用）',
        ...protectedMeta,
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: '可选自定义 ID（1–64 位字母数字_-）' },
                  label: { type: 'string', description: '可选会话备注名' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: '会话创建成功', content: { 'application/json': { schema: { type: 'object' } } } },
          '409': { description: '会话已存在或数量达上限', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/sessions/{id}': {
      get: {
        operationId: 'getSession',
        summary: '查询单个隔离会话摘要',
        ...protectedMeta,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: '会话详情', content: { 'application/json': { schema: { type: 'object' } } } },
          '404': { description: '会话不存在', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
      delete: {
        operationId: 'deleteSession',
        summary: '删除一个隔离会话（默认会话 default 不可删除）',
        ...protectedMeta,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: '删除成功', content: { 'application/json': { schema: { type: 'object' } } } },
          '400': { description: '试图删除 default 会话', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '404': { description: '会话不存在', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '409': { description: '会话求解进行中', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/jobs': {
      get: {
        operationId: 'listJobs',
        summary: '列出异步任务（支持按 status / sessionId 过滤）',
        ...protectedMeta,
        parameters: [
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] } },
          { name: 'sessionId', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: '任务列表',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ok', 'jobs'],
                  properties: {
                    ok: { type: 'boolean', const: true },
                    jobs: { type: 'array', items: { $ref: '#/components/schemas/JobSnapshot' } },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        operationId: 'submitJob',
        summary: '提交异步长任务（kind: "solve" | "tool"），立刻返回 202 Accepted 与 job.id',
        ...protectedMeta,
        parameters: [
          {
            name: 'X-Bio-Session-Id',
            in: 'header',
            required: false,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['kind'],
                properties: {
                  kind: { type: 'string', enum: ['solve', 'tool'] },
                  name: { type: 'string', description: 'kind=tool 时的工具名' },
                  arguments: { type: 'object', description: 'kind=tool 时的工具参数' },
                  confirmed: { type: 'boolean', description: 'kind=tool 时的顶层确认标记' },
                  workspace: { type: 'string', description: 'kind=solve 时的可选工作区名' },
                  caseName: { type: 'string', description: 'kind=solve 时的可选单工况名' },
                },
              },
            },
          },
        },
        responses: {
          '202': {
            description: '任务已入队/启动；轮询 GET /api/jobs/{id} 获取最终结果',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ok', 'job'],
                  properties: {
                    ok: { type: 'boolean', const: true },
                    job: { $ref: '#/components/schemas/JobSnapshot' },
                  },
                },
              },
            },
          },
          '409': { description: '已有求解在途', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/jobs/{id}': {
      get: {
        operationId: 'getJob',
        summary: '查询异步任务状态与执行结果',
        ...protectedMeta,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: '任务快照', content: { 'application/json': { schema: { type: 'object' } } } },
          '404': { description: '任务不存在', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/jobs/{id}/cancel': {
      post: {
        operationId: 'cancelJob',
        summary: '取消运行中的异步任务（同步终止底层 worker / native sidecar 子进程）',
        ...protectedMeta,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: '已取消', content: { 'application/json': { schema: { type: 'object' } } } },
          '404': { description: '任务不存在', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '409': { description: '任务已处于终态', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
  }

  if (allowBundleManage) {
    for (const action of ['install', 'update', 'remove'] as const) {
      paths[`/api/bundles/${action}`] = {
        post: {
          operationId: `${action}Bundle`,
          summary: `通过 npm ${action} Bundle（需 --allow-bundle-manage）`,
          ...protectedMeta,
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          responses: {
            '200': { description: '操作完成或 SSE 进度流' },
          },
        },
      }
    }
  }

  if (input.capabilities.structAnalysis) {
    paths['/api/struct/state'] = {
      get: {
        operationId: 'getStructState',
        summary: '读取当前结构文档快照、求解状态与摘要',
        ...protectedMeta,
        responses: {
          '200': { description: '结构工作台状态', content: { 'application/json': { schema: { type: 'object' } } } },
        },
      },
    }
    paths['/api/solve'] = {
      post: {
        operationId: 'solveStruct',
        summary: '执行当前结构模型的有限元求解（经 worker / 原生 sidecar 后端）',
        ...protectedMeta,
        requestBody: {
          required: false,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: {
          '200': { description: '求解完成', content: { 'application/json': { schema: { type: 'object' } } } },
          '409': { description: '已有求解在途', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    }
    paths['/api/solver/sidecar'] = {
      get: {
        operationId: 'getSolverSidecarStatus',
        summary: '查询原生 femrs sidecar 与 WASM 回退内核状态',
        ...protectedMeta,
        responses: {
          '200': { description: '求解器内核状态', content: { 'application/json': { schema: { type: 'object' } } } },
        },
      },
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: headless ? 'BiO Headless HTTP API' : 'BiO HTTP API',
      version: input.version,
      description:
        `当前激活工作台：${input.profile.name}（${input.profile.id}），共暴露 ${input.tools.length} 个服务端工具。` +
        (headless
          ? '运行于无头模式（不含前端静态页面与内置 AI 助手）；动态切换 Bundle 后本规范实时更新。'
          : '动态切换 Bundle 后本规范实时更新。'),
    },
    servers: [{ url: input.serverUrl }],
    components: {
      ...(authRequired
        ? {
            securitySchemes: {
              bearerAuth: {
                type: 'http',
                scheme: 'bearer',
                description: 'Headless 模式启用 BIO_HEADLESS_TOKEN 时的 Bearer 鉴权密钥',
              },
            },
          }
        : {}),
      schemas,
    },
    paths,
    'x-bio-profile': {
      id: input.profile.id,
      name: input.profile.name,
      headless,
      toolCount: input.tools.length,
    },
  }
}
