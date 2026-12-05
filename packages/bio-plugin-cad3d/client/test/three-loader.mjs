/**
 * Node 测试用的 `three` 解析钩子（P2 视口增量一致性测试）。
 *
 * `bio-plugin-cad3d` 的 client 代码在浏览器里由宿主的 import map 提供 `three`，
 * 包本身没有把 three 声明成依赖（保持客户端包轻量）。Node 测试要真的加载
 * `geo-viewport.js`，就只能在测试进程里把 `three` 指到工作区已安装的那份；
 * 生产代码/浏览器解析不受影响。
 */
const THREE_URL = new URL(
  '../../../bio-viewport/node_modules/three/build/three.module.js',
  import.meta.url,
).href

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'three') return { url: THREE_URL, shortCircuit: true }
  return nextResolve(specifier, context)
}
