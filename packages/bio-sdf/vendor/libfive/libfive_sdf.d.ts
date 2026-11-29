/** Generated wasm module surface for the libfive SDF spike build. */
export interface LibfiveMesh {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly vertexCount: number
  readonly triangleCount: number
  /** Effective libfive min_feature (longest bbox edge / resolution). */
  readonly minFeature: number
  /** Meshing time measured inside wasm, milliseconds. */
  readonly meshMs: number
  /** [minX,minY,minZ,maxX,maxY,maxZ] */
  readonly bounds: readonly number[]
}

export interface LibfiveModule {
  /** Build and optimize an f-rep from a JSON document; 0 on error (see lastError). */
  createTree(json: string): number
  /** Evaluate the SDF at a point (float precision inside libfive). */
  eval(handle: number, x: number, y: number, z: number): number
  /** Mesh with libfive Dual Contouring. Returns null on error. */
  mesh(
    handle: number,
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
    resolution: number,
  ): LibfiveMesh | null
  dispose(handle: number): void
  lastError(): string
  version(): string
}

export interface LibfiveModuleOptions {
  locateFile?: (path: string, prefix: string) => string
  wasmBinary?: ArrayBuffer | Uint8Array
  print?: (text: string) => void
  printErr?: (text: string) => void
}

declare const createLibfiveSdf: (options?: LibfiveModuleOptions) => Promise<LibfiveModule>
export default createLibfiveSdf
