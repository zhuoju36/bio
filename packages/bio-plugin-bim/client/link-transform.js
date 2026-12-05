/**
 * 链接坐标对齐的**纯逻辑**（不 import three / DOM）。
 *
 * ## 为什么需要它
 *
 * 各专业 IFC 的项目基点/共享坐标/单位不同，直接叠加会错位。M2 给每条链接
 * 一个刚体变换（+可选单位缩放），把**文件世界坐标**映射到统一的项目坐标：
 *
 * ```text
 * 项目坐标 = T(translate) · Rz(rotateZ) · S(scale · unitScale) · 文件世界坐标
 * ```
 *
 * 这里只做三件事：解析/校验文档字段、把变换组合成 4×4 矩阵、把 AABB 的
 * 8 个角点变换后取世界 AABB。矩阵采用 three.js `Matrix4.elements` 的
 * **列主序** 16 元数组布局，所以 `scene-provider.js` 可以不经转换直接
 * `fromArray()`；单测也可以在纯 Node 里逐分量断言。
 *
 * ## 文档口径
 *
 * - `translate` 单位 **米**，`rotateZ` 单位 **度**（用户对话框输入什么就存
 *   什么，避免 JSON 里出现 0.5235987755982988 这种不可读的数）；
 * - `scale` 是用户缩放，`unitScale` 是"文件单位 → 米"的换算系数，两者相乘
 *   得到最终缩放；bio-ifc 已经把几何换算成米，所以 `unitScale` 默认 1；
 * - 缺失字段 = 单位变换（老文档没有这些字段也能打开）。
 */

/** 单位变换（完整形态；运行时统一用这个形状，避免到处 `?? 0`）。 */
export const IDENTITY_LINK_TRANSFORM = Object.freeze({
  translate: Object.freeze([0, 0, 0]),
  rotateZ: 0,
  scale: 1,
  unitScale: 1,
})

/** 复制成可变数组（快照/文档序列化时不能被调用方改到内部状态）。 */
export function cloneLinkTransform(transform) {
  const source = transform ?? IDENTITY_LINK_TRANSFORM
  return {
    translate: [source.translate[0], source.translate[1], source.translate[2]],
    rotateZ: source.rotateZ,
    scale: source.scale,
    unitScale: source.unitScale,
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 解析文档里的链接变换。
 *
 * 输入来自 `links[i].transform` + `links[i].unitScale`（或 `view.linkTransforms`
 * 的镜像条目）。**任何非法值都不抛异常**，而是返回字段级问题清单，由项目
 * store 拼成 `links[0].transform.translate` 这样的路径展示。
 *
 * @param {unknown} rawTransform
 * @param {unknown} rawUnitScale
 * @returns {{ok:true, transform:ReturnType<typeof cloneLinkTransform>, present:boolean}
 *   | {ok:false, problems:Array<{field:string,message:string}>}}
 *   `present` 表示文档里确实写了变换字段（即使写的是单位变换）。
 */
export function normalizeLinkTransform(rawTransform, rawUnitScale = undefined) {
  const problems = []
  const present = rawTransform !== undefined && rawTransform !== null
  if (!present && rawUnitScale === undefined) {
    return { ok: true, transform: cloneLinkTransform(IDENTITY_LINK_TRANSFORM), present: false }
  }
  let source = {}
  if (present) {
    if (!isPlainObject(rawTransform)) {
      problems.push({ field: 'transform', message: 'transform 必须是 JSON 对象。' })
      source = {}
    } else {
      source = rawTransform
    }
  }

  // `translate`：三个有限数（米）；缺省 = 不平移。
  let translate = [0, 0, 0]
  if (source.translate !== undefined) {
    const raw = source.translate
    if (
      !Array.isArray(raw) ||
      raw.length < 3 ||
      !isFiniteNumber(raw[0]) ||
      !isFiniteNumber(raw[1]) ||
      !isFiniteNumber(raw[2])
    ) {
      problems.push({
        field: 'transform.translate',
        message: 'translate 必须是 3 个有限数的数组（单位：米）。',
      })
    } else {
      translate = [raw[0], raw[1], raw[2]]
    }
  }

  // `rotateZ`：有限数（度）；缺省 = 不旋转。
  let rotateZ = 0
  if (source.rotateZ !== undefined) {
    if (!isFiniteNumber(source.rotateZ)) {
      problems.push({
        field: 'transform.rotateZ',
        message: 'rotateZ 必须是有限数（单位：度）。',
      })
    } else {
      rotateZ = source.rotateZ
    }
  }

  // `scale`：有限且 > 0；缺省 = 1。
  let scale = 1
  if (source.scale !== undefined) {
    if (!isFiniteNumber(source.scale) || source.scale <= 0) {
      problems.push({
        field: 'transform.scale',
        message: 'scale 必须是大于 0 的有限数。',
      })
    } else {
      scale = source.scale
    }
  }

  // `unitScale`：文档里可能是链接级字段，也可能写在 transform 里（view 镜像）。
  const unitRaw = rawUnitScale !== undefined ? rawUnitScale : source.unitScale
  let unitScale = 1
  if (unitRaw !== undefined) {
    if (!isFiniteNumber(unitRaw) || unitRaw <= 0) {
      problems.push({
        field: 'unitScale',
        message: 'unitScale 必须是大于 0 的有限数。',
      })
    } else {
      unitScale = unitRaw
    }
  }

  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, transform: { translate, rotateZ, scale, unitScale }, present: true }
}

/** 是否单位变换（全零平移 / 零旋转 / 缩放与单位缩放都是 1）。 */
export function isIdentityLinkTransform(transform) {
  if (transform === null || transform === undefined) return true
  const { translate, rotateZ, scale, unitScale } = transform
  return (
    translate[0] === 0 &&
    translate[1] === 0 &&
    translate[2] === 0 &&
    rotateZ === 0 &&
    scale === 1 &&
    unitScale === 1
  )
}

/**
 * 运行时变换 → 文档字段（`links[i].transform` + `links[i].unitScale`）。
 *
 * 单位变换返回空对象：老读者/老文档看到的就是"没有对齐字段"，项目文档
 * 也不会因为用户点了一次「重置」而多出三个 0。
 *
 * @returns {{transform?:{translate:number[],rotateZ:number,scale:number},unitScale?:number}}
 */
export function linkTransformDocFields(transform) {
  if (isIdentityLinkTransform(transform)) return {}
  const fields = {
    transform: {
      translate: [transform.translate[0], transform.translate[1], transform.translate[2]],
      rotateZ: transform.rotateZ,
      scale: transform.scale,
    },
  }
  if (transform.unitScale !== 1) fields.unitScale = transform.unitScale
  return fields
}

/**
 * 变换 → 16 元列主序矩阵（`T · Rz · S`，S = scale × unitScale）。
 *
 * 只支持绕 Z 的刚体旋转 + 等比缩放：IFC 对齐只需要"平移/转向/单位换算"，
 * 非等比缩放会让圆的投影变椭圆，属于本任务明确不做的语义。
 */
export function composeLinkMatrix(transform) {
  const t = transform ?? IDENTITY_LINK_TRANSFORM
  const radians = (t.rotateZ * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const scale = t.scale * t.unitScale
  return [
    cos * scale, sin * scale, 0, 0,
    -sin * scale, cos * scale, 0, 0,
    0, 0, scale, 0,
    t.translate[0], t.translate[1], t.translate[2], 1,
  ]
}

/** 列主序矩阵变换一个点；矩阵/点非法返回 null。 */
export function transformPointByMatrix(elements, point) {
  if (!Array.isArray(elements) || elements.length < 16) return null
  if (!Array.isArray(point) || point.length < 3) return null
  const x = Number(point[0])
  const y = Number(point[1])
  const z = Number(point[2])
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  const w = elements[3] * x + elements[7] * y + elements[11] * z + elements[15]
  if (!(w > 1e-12)) return null
  return [
    (elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) / w,
    (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) / w,
    (elements[2] * x + elements[6] * y + elements[10] * z + elements[14]) / w,
  ]
}

/**
 * AABB 经矩阵变换后的世界 AABB：**先变换 8 个角点再取 min/max**。
 *
 * 为什么不是"变换 min/max 两个点"：旋转 90° 后局部 min 会变成世界 max 的
 * 一侧，直接变换两个角点得到的区间可能反了；8 角取包络才是旋转后的正确
 * AABB（也是框选/缩放的判定口径）。
 *
 * @returns {{min:number[],max:number[]}|null} 非法输入返回 null
 */
export function transformAabbByMatrix(elements, min, max) {
  if (
    !Array.isArray(elements) ||
    elements.length < 16 ||
    !Array.isArray(min) ||
    min.length < 3 ||
    !Array.isArray(max) ||
    max.length < 3
  ) {
    return null
  }
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let corner = 0; corner < 8; corner += 1) {
    const point = [
      corner & 1 ? max[0] : min[0],
      corner & 2 ? max[1] : min[1],
      corner & 4 ? max[2] : min[2],
    ]
    const world = transformPointByMatrix(elements, point)
    if (world === null) return null
    if (world[0] < minX) minX = world[0]
    if (world[1] < minY) minY = world[1]
    if (world[2] < minZ) minZ = world[2]
    if (world[0] > maxX) maxX = world[0]
    if (world[1] > maxY) maxY = world[1]
    if (world[2] > maxZ) maxZ = world[2]
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** 变换的稳定比较键（provider 用它跳过重复的 setTransform）。 */
export function linkTransformKey(transform) {
  if (transform === null || transform === undefined) return 'identity'
  const t = transform
  return `${t.translate[0]},${t.translate[1]},${t.translate[2]}|${t.rotateZ}|${t.scale}|${t.unitScale}`
}
