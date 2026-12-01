/**
 * 结构插件客户端访问 i18n 的**唯一入口**。
 *
 * 为什么多这一层：`messages.js` 里 `registerCatalog` 是**副作用注册**，
 * 只 import `t` 而不 import 本文件的地方（例如纯函数模块）会拿到"词条尚未
 * 注册"的状态，`t()` 返回 key。所有用到 `t` 的模块统一从这里取，注册时序
 * 就由 ESM 的依赖图保证：先执行 messages.js，再导出 t。
 *
 * 也不直接在调用点 `import '@building-in-one/bio-i18n'`：浏览器里它是 importmap
 * 映射的 `/vendor/bio-i18n/index.js`，Node 测试里是 workspace 包的 dist——
 * 两条路径必须是**同一个** catalog 实例（见 examples/bio-demo-web/server.ts
 * 的 `/vendor/bio-i18n/` 注释）。
 */

import './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'
