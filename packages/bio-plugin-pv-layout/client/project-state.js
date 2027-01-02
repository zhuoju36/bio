/**
 * 光伏项目的前端状态机（ADR-0108 M0）。
 *
 * 项目 JSON 的合法性、归一化与几何派生只在服务端 `bio-pv-core` 中执行；本模块
 * 只负责把候选项目 POST 给 `/api/pv/project`、保存最近一次**有效**项目与
 * 派生，并把校验问题暴露给面板与 AI 工具。
 *
 * 并发口径：后发请求的序号覆盖先发请求；过期响应不覆盖当前状态。M0 不做
 * 本地猜测式校验——校验失败时保留上一个有效项目。
 */

export const PV_PROJECT_ENDPOINT = '/api/pv/project'
export const PV_PROJECT_SERVICE_ID = 'pv.project.v1'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function defaultNewId() {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : Date.now().toString(36)
  return `pv-${random}`
}

/** 项目名 → 安全的文件名（浏览器下载用）。 */
export function projectFileName(project) {
  const raw = typeof project?.name === 'string' ? project.name : 'pv-project'
  const safe = raw
    .replace(/[\\/:*?"<>|]/gu, '_')
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .trim()
    .slice(0, 60)
  return `${safe === '' ? 'pv-project' : safe}.pv.json`
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   endpoint?: string,
 *   newId?: () => string,
 * }} [options]
 */
export function createPvProjectSession(options = {}) {
  const fetchImpl = Object.prototype.hasOwnProperty.call(options, 'fetchImpl')
    ? typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : null
    : typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : null
  const endpoint = options.endpoint ?? PV_PROJECT_ENDPOINT
  const newId = typeof options.newId === 'function' ? options.newId : defaultNewId

  /** @type {{ busy: boolean, project: object|null, derived: object|null, issues: readonly object[], error: string|null }} */
  let state = {
    busy: false,
    project: null,
    derived: null,
    issues: [],
    error: null,
  }
  const listeners = new Set()
  let sequence = 0

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.error('[bio-plugin-pv-layout] 项目订阅方抛错：', error)
      }
    }
  }

  function setState(patch) {
    state = { ...state, ...patch }
    emit()
  }

  function issue(code, path, message) {
    return { code, path, message }
  }

  async function post(body) {
    sequence += 1
    const seq = sequence
    setState({ busy: true, issues: [], error: null })

    if (fetchImpl === null) {
      if (seq === sequence) {
        setState({ busy: false, error: '当前宿主没有 fetch，无法连接光伏项目接口。' })
      }
      return { ok: false }
    }

    let payload
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      try {
        payload = await response.json()
      } catch {
        if (seq === sequence) {
          setState({
            busy: false,
            error: `光伏项目接口返回了无法解析的响应（HTTP ${String(response.status)}）。`,
          })
        }
        return { ok: false }
      }
    } catch (error) {
      if (seq === sequence) {
        setState({
          busy: false,
          error: `无法连接光伏项目接口：${error instanceof Error ? error.message : String(error)}`,
        })
      }
      return { ok: false }
    }

    if (seq !== sequence) return { ok: false }
    if (
      isRecord(payload) &&
      payload.ok === true &&
      isRecord(payload.project) &&
      isRecord(payload.derived)
    ) {
      setState({
        busy: false,
        project: payload.project,
        derived: payload.derived,
        issues: [],
        error: null,
      })
      return { ok: true, project: payload.project, derived: payload.derived }
    }
    if (isRecord(payload) && payload.ok === false && Array.isArray(payload.issues)) {
      setState({ busy: false, issues: payload.issues, error: null })
      return { ok: false, issues: payload.issues }
    }
    setState({
      busy: false,
      error: '光伏项目接口返回了不符合契约的响应。',
    })
    return { ok: false }
  }

  function requireProject() {
    if (state.project === null) {
      setState({
        issues: [issue('pv-no-project', '', '当前还没有可编辑的光伏项目；请先新建或打开项目。')],
        error: null,
      })
      return null
    }
    return state.project
  }

  return {
    getState: () => state,
    getProject: () => state.project,
    getDerived: () => state.derived,
    getSummary: () => state.derived?.summary ?? null,

    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('subscribe 需要函数。')
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    /** 新建：由服务端核心生成示例项目，id 由前端给出。 */
    async newProject() {
      return post({ action: 'default', id: newId() })
    },

    /** 对候选项目做校验 / 派生，不落盘。 */
    async inspectCandidate(project) {
      return post({ action: 'inspect', project })
    },

    /** 打开一个项目 JSON 文本；解析失败或校验失败都保留当前有效项目。 */
    async openText(text) {
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        setState({
          busy: false,
          issues: [
            issue(
              'pv-json-invalid',
              '',
              `项目文件不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
            ),
          ],
          error: null,
        })
        return { ok: false }
      }
      return post({ action: 'inspect', project: parsed })
    },

    /**
     * 调整第一块屋面的矩形尺寸（界面输入为 mm）。
     * 不自动缩放阵列；若阵列因此越界，服务端会拒绝并保留上一个有效项目。
     */
    async setRoofSizeMm(widthMm, heightMm) {
      const project = requireProject()
      if (project === null) return { ok: false }
      if (
        typeof widthMm !== 'number' ||
        typeof heightMm !== 'number' ||
        !Number.isFinite(widthMm) ||
        !Number.isFinite(heightMm) ||
        widthMm <= 0 ||
        heightMm <= 0
      ) {
        setState({
          issues: [issue('pv-roof-size-invalid', 'roofs[0].surfaces[0].outline', '屋面宽度和进深必须是大于 0 的有限数（mm）。')],
          error: null,
        })
        return { ok: false }
      }
      const surface = project.roofs?.[0]?.surfaces?.[0]
      if (surface === undefined) {
        setState({
          issues: [issue('pv-roof-missing', 'roofs[0].surfaces[0]', '当前项目没有可编辑的平面屋面。')],
          error: null,
        })
        return { ok: false }
      }
      const next = structuredClone(project)
      next.roofs[0].surfaces[0].outline = [
        [0, 0],
        [widthMm, 0],
        [widthMm, heightMm],
        [0, heightMm],
      ]
      return post({ action: 'inspect', project: next })
    },

    /** 只改第一组阵列允许的字段，引用与 id 不在可改范围。 */
    async setArrayBlock(patch) {
      const project = requireProject()
      if (project === null) return { ok: false }
      if (project.arrays?.[0] === undefined) {
        setState({
          issues: [issue('pv-array-missing', 'arrays[0]', '当前项目没有可编辑的阵列块。')],
          error: null,
        })
        return { ok: false }
      }
      const next = structuredClone(project)
      const array = next.arrays[0]
      for (const key of ['columns', 'rows', 'orientation', 'columnGapMm', 'rowGapMm']) {
        if (patch?.[key] !== undefined) array[key] = patch[key]
      }
      return post({ action: 'inspect', project: next })
    },

    /** 归一化项目的规范化 JSON 文本；没有有效项目时返回 null。 */
    serializeProject() {
      return state.project === null ? null : `${JSON.stringify(state.project, null, 2)}\n`
    },
  }
}
