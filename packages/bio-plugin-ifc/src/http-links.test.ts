/**
 * `/api/ifc/links` 与 `?link=` 的单测（M1 宿主侧）。
 *
 * 用真实 fixture 的**两份拷贝**（其中一份改了项目名）验证"多链接各读各的"；
 * 同时钉住旧调用兼容：不传 `?link=` 且只有一条链接时照常工作，零链接时回到
 * 默认单会话（旧 `/api/ifc/open`）。
 */

import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  IfcLinkRegistry,
  IfcViewerService,
  handleBimApi,
  handleIfcApi,
} from './index.ts'
import type { IfcApiHost, IfcApiResponse } from './index.ts'

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)

/** 静默会话 + 真实解析；单测不读全局缓存，避免互相命中。 */
function createHost(workspaceRoot: string): IfcApiHost {
  const serviceOptions = { log: () => {}, workerLog: false, cacheDir: false as const }
  return {
    service: new IfcViewerService(serviceOptions),
    links: new IfcLinkRegistry({ serviceOptions }),
    workspaceRoot,
  }
}

async function request(
  host: IfcApiHost,
  method: string,
  pathname: string,
  options: { readonly search?: string; readonly body?: unknown } = {},
): Promise<IfcApiResponse> {
  return handleBimApi(host, {
    method,
    pathname,
    search: new URLSearchParams(options.search ?? ''),
    body: options.body,
  })
}

async function json(
  host: IfcApiHost,
  method: string,
  pathname: string,
  options: { readonly search?: string; readonly body?: unknown } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const response = await request(host, method, pathname, options)
  assert.ok('json' in response, `期望 JSON 响应（${method} ${pathname}）`)
  return { status: response.status, body: response.json as Record<string, any> }
}

/** 两份 fixture 拷贝：建筑（原名）与结构（改项目名，便于区分读的是哪条）。 */
function prepareFixtures(dir: string): { readonly arch: string; readonly struct: string } {
  const arch = join(dir, '建筑.ifc')
  const struct = join(dir, '结构.ifc')
  copyFileSync(FIXTURE_PATH, arch)
  const text = readFileSync(FIXTURE_PATH, 'utf8').replace(
    "'Minimal IFC4'",
    "'Structure IFC4'",
  )
  assert.notEqual(text, readFileSync(FIXTURE_PATH, 'utf8'))
  writeFileSync(struct, text, 'utf8')
  return { arch, struct }
}

test('links：GET 空列表 → POST 导入两条 → GET 两条（不含会话对象）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-http-links-'))
  const host = createHost(dir)
  try {
    assert.deepEqual((await json(host, 'GET', '/api/ifc/links')).body, {
      ok: true,
      links: [],
    })

    const { arch, struct } = prepareFixtures(dir)
    const first = await json(host, 'POST', '/api/ifc/links', {
      body: { path: arch, discipline: 'arch', displayName: '建筑' },
    })
    assert.equal(first.status, 200)
    assert.equal(first.body['link'].id, 'lnk-1')
    assert.equal(first.body['link'].displayName, '建筑')
    assert.equal(first.body['link'].discipline, 'arch')
    assert.equal(first.body['link'].summary.schema, 'IFC4')
    assert.equal(first.body['link'].summary.projectName, 'Minimal IFC4')
    // 会话对象/Worker 不能出现在响应里。
    assert.equal('sessionId' in first.body['link'], false)
    assert.equal('service' in first.body['link'], false)

    const second = await json(host, 'POST', '/api/ifc/links', {
      body: { path: struct, discipline: 'struct' },
    })
    assert.equal(second.status, 200)
    assert.equal(second.body['link'].id, 'lnk-2')
    // 省略 displayName 时取文件名。
    assert.equal(second.body['link'].displayName, '结构.ifc')

    const list = await json(host, 'GET', '/api/ifc/links')
    assert.equal(list.status, 200)
    assert.deepEqual(
      list.body['links'].map((link: Record<string, any>) => link.id),
      ['lnk-1', 'lnk-2'],
    )
    assert.equal(list.body['links'][1].summary.projectName, 'Structure IFC4')

    // 同路径重复导入是幂等的；冲突的专业回 ifc-link-duplicate。
    const again = await json(host, 'POST', '/api/ifc/links', {
      body: { path: arch, discipline: 'arch', displayName: '建筑' },
    })
    assert.equal(again.body['link'].id, 'lnk-1')
    assert.equal((await json(host, 'GET', '/api/ifc/links')).body['links'].length, 2)
    const conflict = await json(host, 'POST', '/api/ifc/links', {
      body: { path: arch, discipline: 'mep' },
    })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body['error'].code, 'ifc-link-duplicate')

    // 上传来源：同路径已存在时复用已有记录，默认显示名/专业不同也不回 409。
    const reused = await json(host, 'POST', '/api/ifc/links', {
      body: {
        path: arch,
        discipline: 'mep',
        displayName: '建筑.ifc',
        reuseExisting: true,
      },
    })
    assert.equal(reused.status, 200)
    assert.equal(reused.body['link'].id, 'lnk-1')
    assert.equal(reused.body['link'].displayName, '建筑', '复用返回已有记录，不覆盖显示名')
    assert.equal(reused.body['link'].discipline, 'arch', '复用返回已有记录，不覆盖专业')
  } finally {
    host.links.closeAll()
    host.service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('?link= 路由到各自会话；多链接缺省 409 ifc-link-ambiguous', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-http-link-select-'))
  const host = createHost(dir)
  try {
    const { arch, struct } = prepareFixtures(dir)
    await json(host, 'POST', '/api/ifc/links', {
      body: { path: arch, discipline: 'arch', displayName: '建筑' },
    })
    await json(host, 'POST', '/api/ifc/links', {
      body: { path: struct, discipline: 'struct', displayName: '结构' },
    })

    const archTree = await json(host, 'GET', '/api/ifc/tree', { search: 'link=lnk-1' })
    assert.equal(archTree.status, 200)
    // 树根没有项目名，用 summary 区分两份模型更直接。
    const archSummary = await json(host, 'GET', '/api/ifc/summary', { search: 'link=lnk-1' })
    assert.equal(archSummary.body['summary'].projectName, 'Minimal IFC4')
    const structSummary = await json(host, 'GET', '/api/ifc/summary', { search: 'link=lnk-2' })
    assert.equal(structSummary.body['summary'].projectName, 'Structure IFC4')

    const elements = await json(host, 'GET', '/api/ifc/elements', {
      search: 'link=lnk-2&offset=0&limit=10',
    })
    assert.equal(elements.body['total'], 1)
    assert.equal(elements.body['elements'][0].name, 'Wall 01')

    // 不指定 link 且有多条：409，消息里列出可选 id 与名称。
    const ambiguous = await json(host, 'GET', '/api/ifc/summary')
    assert.equal(ambiguous.status, 409)
    assert.equal(ambiguous.body['error'].code, 'ifc-link-ambiguous')
    assert.match(String(ambiguous.body['error'].message), /lnk-1/)
    assert.match(String(ambiguous.body['error'].message), /lnk-2/)
    assert.match(String(ambiguous.body['error'].message), /建筑/)
    assert.match(String(ambiguous.body['error'].message), /结构/)

    // 不存在的 link：404。
    const missing = await json(host, 'GET', '/api/ifc/summary', { search: 'link=lnk-9' })
    assert.equal(missing.status, 404)
    assert.equal(missing.body['error'].code, 'ifc-link-not-found')

    // 空 link 参数：400。
    const empty = await json(host, 'GET', '/api/ifc/summary', { search: 'link=' })
    assert.equal(empty.status, 400)
    assert.equal(empty.body['error'].code, 'ifc-query-invalid')
  } finally {
    host.links.closeAll()
    host.service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DELETE 链接：删除后 ?link= 404；只剩一条时缺省读回落到它', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-http-link-delete-'))
  const host = createHost(dir)
  try {
    const { arch, struct } = prepareFixtures(dir)
    await json(host, 'POST', '/api/ifc/links', { body: { path: arch, displayName: '建筑' } })
    await json(host, 'POST', '/api/ifc/links', { body: { path: struct, displayName: '结构' } })

    const removed = await json(host, 'DELETE', '/api/ifc/links/lnk-1')
    assert.equal(removed.status, 200)
    assert.equal(removed.body['removed'], true)
    assert.equal((await json(host, 'GET', '/api/ifc/links')).body['links'].length, 1)

    const gone = await json(host, 'GET', '/api/ifc/summary', { search: 'link=lnk-1' })
    assert.equal(gone.status, 404)
    assert.equal(gone.body['error'].code, 'ifc-link-not-found')

    // 只剩一条：不传 link 也用它（单链接项目的旧调用不变）。
    const only = await json(host, 'GET', '/api/ifc/summary')
    assert.equal(only.status, 200)
    assert.equal(only.body['summary'].projectName, 'Structure IFC4')

    // 再删掉最后一条：0 链接且默认会话没打开 → 原来的 no-session 409。
    assert.equal((await json(host, 'DELETE', '/api/ifc/links/lnk-2')).status, 200)
    const none = await json(host, 'GET', '/api/ifc/summary')
    assert.equal(none.status, 409)
    assert.equal(none.body['error'].code, 'no-session')

    const unknown = await json(host, 'DELETE', '/api/ifc/links/lnk-2')
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body['error'].code, 'ifc-link-not-found')
  } finally {
    host.links.closeAll()
    host.service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('旧宿主（裸 IfcViewerService）：/open、读接口完全不变；links 路由 503', async () => {
  const service = new IfcViewerService({ log: () => {}, workerLog: false, cacheDir: false })
  try {
    const legacyRequest = async (
      method: string,
      pathname: string,
      body?: unknown,
    ): Promise<IfcApiResponse> =>
      handleIfcApi(service, {
        method,
        pathname,
        search: new URLSearchParams(''),
        body,
      })

    const opened = await legacyRequest('POST', '/api/ifc/open', { path: FIXTURE_PATH })
    assert.ok('json' in opened)
    assert.equal(opened.status, 200)
    const summary = await legacyRequest('GET', '/api/ifc/summary')
    assert.ok('json' in summary)
    assert.equal((summary.json as Record<string, any>)['summary'].projectName, 'Minimal IFC4')
    const tree = await legacyRequest('GET', '/api/ifc/tree')
    assert.ok('json' in tree)
    assert.equal((tree.json as Record<string, any>)['tree'].kind, 'project')

    const links = await legacyRequest('GET', '/api/ifc/links')
    assert.ok('json' in links)
    assert.equal(links.status, 503)
    assert.equal((links.json as Record<string, any>)['error'].code, 'ifc-links-unavailable')

    const byLink = await handleIfcApi(service, {
      method: 'GET',
      pathname: '/api/ifc/summary',
      search: new URLSearchParams('link=lnk-1'),
      body: undefined,
    })
    assert.ok('json' in byLink)
    assert.equal(byLink.status, 503)
  } finally {
    service.dispose()
  }
})

test('导入失败与参数错误：422 ifc-link-open-failed / 400 / 405', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-http-link-bad-'))
  const host = createHost(dir)
  try {
    const missing = await json(host, 'POST', '/api/ifc/links', {
      body: { path: join(dir, 'missing.ifc') },
    })
    assert.equal(missing.status, 422)
    assert.equal(missing.body['error'].code, 'ifc-link-open-failed')
    assert.match(String(missing.body['error'].message), /missing\.ifc/)

    writeFileSync(join(dir, 'bad.ifc'), 'not ifc', 'utf8')
    const notIfc = await json(host, 'POST', '/api/ifc/links', {
      body: { path: join(dir, 'bad.ifc') },
    })
    assert.equal(notIfc.status, 422)
    assert.equal(notIfc.body['error'].code, 'ifc-link-open-failed')

    const noBody = await json(host, 'POST', '/api/ifc/links')
    assert.equal(noBody.status, 400)
    assert.equal(noBody.body['error'].code, 'ifc-invalid-body')

    const emptyPath = await json(host, 'POST', '/api/ifc/links', { body: { path: '  ' } })
    assert.equal(emptyPath.status, 400)
    assert.equal(emptyPath.body['error'].code, 'ifc-invalid-body')

    const badDiscipline = await json(host, 'POST', '/api/ifc/links', {
      body: { path: FIXTURE_PATH, discipline: 'hvac' },
    })
    assert.equal(badDiscipline.status, 400)
    assert.equal(badDiscipline.body['error'].code, 'ifc-invalid-body')

    const wrongMethod = await json(host, 'PUT', '/api/ifc/links')
    assert.equal(wrongMethod.status, 405)

    const wrongDelete = await json(host, 'GET', '/api/ifc/links/lnk-1')
    assert.equal(wrongDelete.status, 405)

    assert.equal((await json(host, 'GET', '/api/ifc/links')).body['links'].length, 0)
  } finally {
    host.links.closeAll()
    host.service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
