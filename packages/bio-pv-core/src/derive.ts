import {
  moduleRect2d,
  moduleSizeMm,
  planeNormal,
  planePoint,
} from './geometry.ts'
import type {
  PvArrayBlock,
  PvDerivedLayout,
  PvDerivedSurface,
  PvModuleInstance,
  PvProject,
  PvRoofSurface,
} from './types.ts'

function assertFiniteVec3(vec: readonly [number, number, number], label: string): void {
  if (!Number.isFinite(vec[0]) || !Number.isFinite(vec[1]) || !Number.isFinite(vec[2])) {
    throw new RangeError(`derivePvProject: ${label} 包含非有限数值。`)
  }
}

/**
 * 从已校验项目派生屋面多边形与组件实例。
 *
 * 这里只做确定性的几何展开；不校验输入、不做遮挡、不产生发电量。
 */
export function derivePvProject(project: PvProject): PvDerivedLayout {
  const specs = new Map(project.moduleSpecs.map((spec) => [spec.id, spec]))
  const surfacesById = new Map<string, PvRoofSurface>()
  const surfaces: PvDerivedSurface[] = []

  for (const roof of project.roofs) {
    for (const surface of roof.surfaces) {
      surfacesById.set(surface.id, surface)
      const normal = planeNormal(surface.plane)
      const outline = surface.outline.map((point) => {
        const pt = planePoint(surface.plane, point)
        assertFiniteVec3(pt, `surface ${surface.id} outline`)
        return pt
      })
      const holes = surface.holes.map((hole) =>
        hole.map((point) => {
          const pt = planePoint(surface.plane, point)
          assertFiniteVec3(pt, `surface ${surface.id} hole`)
          return pt
        }),
      )
      surfaces.push({
        roofId: roof.id,
        surfaceId: surface.id,
        name: surface.name,
        outline,
        holes,
        normal,
      })
    }
  }

  const modules: PvModuleInstance[] = []
  let totalPowerW = 0
  let totalAreaMm2 = 0
  const arrays: readonly PvArrayBlock[] = project.arrays

  for (const array of arrays) {
    const moduleSpec = specs.get(array.moduleSpecId)
    const surface = surfacesById.get(array.surfaceId)
    if (moduleSpec === undefined || surface === undefined) continue
    const size = moduleSizeMm(moduleSpec, array.orientation)
    const normal = planeNormal(surface.plane)

    for (let row = 0; row < array.rows; row += 1) {
      for (let column = 0; column < array.columns; column += 1) {
        const rect = moduleRect2d(array, moduleSpec, row, column)
        const lowerLeft = planePoint(surface.plane, [rect.x0, rect.y0])
        const lowerRight = planePoint(surface.plane, [rect.x1, rect.y0])
        const upperRight = planePoint(surface.plane, [rect.x1, rect.y1])
        const upperLeft = planePoint(surface.plane, [rect.x0, rect.y1])
        const center = planePoint(surface.plane, [(rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2])
        assertFiniteVec3(lowerLeft, `module ${array.id}:${row}:${column} corner`)
        assertFiniteVec3(lowerRight, `module ${array.id}:${row}:${column} corner`)
        assertFiniteVec3(upperRight, `module ${array.id}:${row}:${column} corner`)
        assertFiniteVec3(upperLeft, `module ${array.id}:${row}:${column} corner`)
        assertFiniteVec3(center, `module ${array.id}:${row}:${column} center`)
        modules.push({
          id: `${array.id}:${row}:${column}`,
          arrayId: array.id,
          roofId: array.roofId,
          surfaceId: array.surfaceId,
          moduleSpecId: moduleSpec.id,
          row,
          column,
          corners: [lowerLeft, lowerRight, upperRight, upperLeft],
          center,
          normal,
          widthMm: size.width,
          heightMm: size.height,
          ratedPowerW: moduleSpec.ratedPowerW,
        })
        totalPowerW += moduleSpec.ratedPowerW
        totalAreaMm2 += size.width * size.height
      }
    }
  }

  const dcCapacityKWp = totalPowerW / 1000
  const moduleAreaM2 = totalAreaMm2 / 1e6
  if (!Number.isFinite(dcCapacityKWp) || !Number.isFinite(moduleAreaM2)) {
    throw new RangeError('derivePvProject: 派生摘要包含非有限数值。')
  }

  return {
    surfaces,
    modules,
    summary: {
      roofCount: project.roofs.length,
      surfaceCount: surfaces.length,
      arrayCount: project.arrays.length,
      moduleSpecCount: project.moduleSpecs.length,
      moduleCount: modules.length,
      dcCapacityKWp,
      moduleAreaM2,
    },
  }
}
