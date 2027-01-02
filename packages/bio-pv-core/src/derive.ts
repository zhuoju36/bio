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
      surfaces.push({
        roofId: roof.id,
        surfaceId: surface.id,
        name: surface.name,
        outline: surface.outline.map((point) => planePoint(surface.plane, point)),
        holes: surface.holes.map((hole) => hole.map((point) => planePoint(surface.plane, point))),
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

  return {
    surfaces,
    modules,
    summary: {
      roofCount: project.roofs.length,
      surfaceCount: surfaces.length,
      arrayCount: project.arrays.length,
      moduleSpecCount: project.moduleSpecs.length,
      moduleCount: modules.length,
      dcCapacityKWp: totalPowerW / 1000,
      moduleAreaM2: totalAreaMm2 / 1e6,
    },
  }
}
