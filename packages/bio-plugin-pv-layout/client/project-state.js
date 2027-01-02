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

/** 判断屋面是否为无孔洞的原点轴对齐矩形（允许任意起点与顺/逆时针绕序）。 */
export function isEditableOriginRectSurface(surface) {
  if (!isRecord(surface)) return false
  if (Array.isArray(surface.holes) && surface.holes.length > 0) return false
  if (surface.holes !== undefined && !Array.isArray(surface.holes)) return false
  const outline = surface.outline
  if (!Array.isArray(outline) || outline.length !== 4) return false

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let index = 0; index < 4; index += 1) {
    const point = outline[index]
    if (!Array.isArray(point) || point.length !== 2) return false
    const x = point[0]
    const y = point[1]
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      return false
    }
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const eps = 1e-6
  if (Math.abs(minX) > eps || Math.abs(minY) > eps) return false
  if (!(maxX > eps) || !(maxY > eps)) return false

  let seenMask = 0
  for (let index = 0; index < 4; index += 1) {
    const a = outline[index]
    const b = outline[(index + 1) % 4]
    const atLeft = Math.abs(a[0]) <= eps
    const atRight = Math.abs(a[0] - maxX) <= eps
    const atBottom = Math.abs(a[1]) <= eps
    const atTop = Math.abs(a[1] - maxY) <= eps
    if (!((atLeft || atRight) && (atBottom || atTop))) return false
    const cornerBit = (atRight ? 1 : 0) | (atTop ? 2 : 0)
    seenMask |= 1 << cornerBit
    const dx = Math.abs(b[0] - a[0])
    const dy = Math.abs(b[1] - a[1])
    if (dx > eps && dy > eps) return false
  }
  return seenMask === 0b1111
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

  function failLocal(issues) {
    sequence += 1
    setState({ busy: false, issues, error: null })
    return { ok: false, issues }
  }

  function requireProject() {
    if (state.project === null) {
      failLocal([issue('pv-no-project', '', '当前还没有可编辑的光伏项目；请先新建或打开项目。')])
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
        return failLocal([
          issue(
            'pv-json-invalid',
            '',
            `项目文件不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
          ),
        ])
      }
      return post({ action: 'inspect', project: parsed })
    },

    /**
     * 调整第一块屋面的矩形尺寸（界面输入为 mm）。
     * 不自动缩放阵列；若阵列因此越界，服务端会拒绝并保留上一个有效项目。
     */
    async setRoofSizeMm(widthMm, heightMm) {
      const project = requireProject()
      if (project === null) return { ok: false, issues: state.issues }
      if (
        typeof widthMm !== 'number' ||
        typeof heightMm !== 'number' ||
        !Number.isFinite(widthMm) ||
        !Number.isFinite(heightMm) ||
        widthMm <= 0 ||
        heightMm <= 0
      ) {
        return failLocal([
          issue('pv-roof-size-invalid', 'roofs[0].surfaces[0].outline', '屋面宽度和进深必须是大于 0 的有限数（mm）。'),
        ])
      }
      const surface = project.roofs?.[0]?.surfaces?.[0]
      if (surface === undefined) {
        return failLocal([
          issue('pv-roof-missing', 'roofs[0].surfaces[0]', '当前项目没有可编辑的平面屋面。'),
        ])
      }
      if (!isEditableOriginRectSurface(surface)) {
        return failLocal([
          issue(
            'pv-roof-outline-unsupported',
            'roofs[0].surfaces[0].outline',
            '当前屋面不是无孔洞的原点轴对齐矩形，无法直接用宽高覆盖轮廓；请通过项目 JSON 编辑。',
          ),
        ])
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
      if (project === null) return { ok: false, issues: state.issues }
      if (project.arrays?.[0] === undefined) {
        return failLocal([
          issue('pv-array-missing', 'arrays[0]', '当前项目没有可编辑的阵列块。'),
        ])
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
