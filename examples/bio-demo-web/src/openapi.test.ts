import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ParamShape } from '@building-in-one/bio-core'

import { publicHeadlessPolicySummary, resolveHeadlessPolicy } from './headless.ts'
import {
  buildOpenApiDocument,
  paramShapeToJsonSchema,
  toolSchemaComponentName,
  valueSpecToJsonSchema,
} from './openapi.ts'
import type { ProfileCapabilities } from './profile-switch.ts'
import type { ServerToolInfo } from './tool-gateway.ts'

const STRUCT_CAPS: ProfileCapabilities = {
  cad: false,
  cad3d: false,
  struct: true,
  structAnalysis: true,
  ai: false,
  viewport3d: false,
  normCn: true,
}

const MODELING_CAPS: ProfileCapabilities = {
  cad: false,
  cad3d: true,
  struct: false,
  structAnalysis: false,
  ai: false,
  viewport3d: false,
  normCn: false,
}

test('valueSpecToJsonSchema & paramShapeToJsonSchema：覆盖全部 ValueSpec 类型与嵌套 required', () => {
  const shape: ParamShape = {
    name: { type: 'string', required: true, enum: ['beam', 'column'], description: '类型' },
    count: { type: 'number', integer: true, minimum: 1, maximum: 10 },
    active: { type: 'boolean' },
    coords: { type: 'array', items: { type: 'number' } },
    section: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        id: { type: 'string', required: true },
        width: { type: 'number', minimum: 0 },
      },
    },
  }
  const schema = paramShapeToJsonSchema(shape)
  assert.equal(schema['type'], 'object')
  assert.deepEqual(schema['required'], ['name', 'section'])
  assert.equal(schema['additionalProperties'], false)

  const props = schema['properties'] as Record<string, Record<string, unknown>>
  assert.deepEqual(props['name'], { type: 'string', enum: ['beam', 'column'], description: '类型' })
  assert.deepEqual(props['count'], { type: 'integer', minimum: 1, maximum: 10 })
  assert.deepEqual(props['active'], { type: 'boolean' })
  assert.deepEqual(props['coords'], { type: 'array', items: { type: 'number' } })
  assert.deepEqual(props['section'], {
    type: 'object',
    properties: {
      id: { type: 'string' },
      width: { type: 'number', minimum: 0 },
    },
    required: ['id'],
    additionalProperties: false,
  })
  assert.equal(valueSpecToJsonSchema({ type: 'number', enum: [1, 2] })['type'], 'number')
})

test('buildOpenApiDocument：编译工具 schema、随 profile 与策略变化、含 Bearer 鉴权声明', () => {
  const tools: ServerToolInfo[] = [
    {
      name: 'struct.query_result',
      title: 'struct.query_result',
      description: '查询结构求解结果',
      impact: 'read',
      owner: 'struct',
      source: 'server',
      parameters: {
        caseName: { type: 'string', description: '工况名' },
      },
    },
    {
      name: 'struct.add_beam',
      title: 'struct.add_beam',
      description: '添加梁构件',
      impact: 'reversible',
      owner: 'struct',
      source: 'server',
      parameters: {
        start: { type: 'array', items: { type: 'number' }, required: true },
        end: { type: 'array', items: { type: 'number' }, required: true },
      },
    },
  ]

  const policy = publicHeadlessPolicySummary(
    resolveHeadlessPolicy({
      BIO_HEADLESS: '1',
      BIO_HEADLESS_HOST: '0.0.0.0',
      BIO_HEADLESS_TOKEN: 'secret-key',
    }),
  )

  const doc = buildOpenApiDocument({
    version: '0.1.11',
    serverUrl: 'http://127.0.0.1:5199',
    profile: { id: 'struct', name: '结构设计' },
    capabilities: STRUCT_CAPS,
    tools,
    headlessPolicy: policy,
  })

  assert.equal(doc.openapi, '3.1.0')
  assert.equal(doc.info.title, 'BiO Headless HTTP API')
  assert.equal(doc['x-bio-profile'].id, 'struct')
  assert.equal(doc['x-bio-profile'].toolCount, 2)
  assert.ok(doc.components.securitySchemes?.['bearerAuth'])
  assert.ok(doc.components.schemas[toolSchemaComponentName('struct.query_result')])
  assert.ok(doc.components.schemas[toolSchemaComponentName('struct.add_beam')])

  const toolCallReq = doc.components.schemas['ToolCallRequest'] as { oneOf?: unknown[] }
  assert.equal(toolCallReq.oneOf?.length, 2)
  assert.ok('/api/solve' in doc.paths)
  assert.ok('/api/struct/state' in doc.paths)
  assert.ok('/api/sessions' in doc.paths)
  assert.ok('/api/sessions/{id}' in doc.paths)
  assert.ok('/api/jobs' in doc.paths)
  assert.ok('/api/jobs/{id}' in doc.paths)
  assert.ok('/api/jobs/{id}/cancel' in doc.paths)
  assert.equal('/api/bundles/install' in doc.paths, false, '未开启 allowBundleManage 时不暴露 bundle install 路径')

  // 切换到非结构 profile 后，struct 专用端点消失，toolCount 实时归零。
  const modelingDoc = buildOpenApiDocument({
    version: '0.1.11',
    serverUrl: 'http://127.0.0.1:5199',
    profile: { id: 'modeling', name: '三维建模' },
    capabilities: MODELING_CAPS,
    tools: [],
    headlessPolicy: publicHeadlessPolicySummary(
      resolveHeadlessPolicy({ BIO_HEADLESS: '1', BIO_HEADLESS_ALLOW_BUNDLE_MANAGE: '1' }),
    ),
  })
  assert.equal(modelingDoc['x-bio-profile'].toolCount, 0)
  assert.equal('/api/solve' in modelingDoc.paths, false)
  assert.equal('/api/bundles/install' in modelingDoc.paths, true)
  assert.equal(modelingDoc.components.securitySchemes, undefined)
})
