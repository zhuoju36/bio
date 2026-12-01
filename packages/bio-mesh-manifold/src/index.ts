/**
 * `@building-in-one/bio-mesh-manifold` —— `bio-mesh` 的 manifold-3d wasm 适配。
 *
 * 上层只依赖 `@building-in-one/bio-mesh` 的 `MeshKernel` SPI；本包把 manifold-3d 的
 * 类型与 wasm 生命周期关在里面，换内核时不改调用方。
 */
export { ManifoldMeshKernel, createManifoldMeshKernel } from './manifold-kernel.ts'
