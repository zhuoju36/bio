# ADR-0015：客户端插件——界面也归插件

- **状态**：已接受
- **日期**：2026-11-19
- **影响**：`PluginManifest.client`、`ClientPlugin` 契约、`/plugins/<id>/` 静态服务

---

## 背景

[ADR-0014](0014-loader-as-runtime-engine.md) 之后，服务端已经**从 profile 装配**：
换 `BIO_PROFILE` 就换一套能力，接口不足时会明确拒绝。

但界面还是应用硬编码的：

```js
// 改之前：面板写死在应用里
import { viewportPanel } from './panels/viewport.js'
shell.registerPanel(viewportPanel)
```

这意味着"从 profile 装配"**只做了一半**——能力换了，界面没换。
一个 `cad-only` 的 profile 仍然会渲染结构求解面板（只是点了会报错）。

---

## 决策

### 一、插件可以同时提供服务端模块与**客户端模块**

```jsonc
// 插件包的 package.json
{
  "name": "@building-in-one/bio-plugin-cad",
  "exports": { ".": "./dist/index.js", "./client": "./client/index.js" }
}
```

```jsonc
// profile 清单
{ "id": "bio-plugin-cad", "entry": "@building-in-one/bio-plugin-cad", "client": "./client/index.js" }
```

`client` **相对插件包根**（不是应用根）——它是插件自己的产物。

### 二、客户端模块的形状

```js
export default {
  id: 'bio-plugin-cad',
  apply(api) {
    const off = api.registerPanel({ ... })
    return () => off()   // 可选卸载
  },
}
```

应用动态 `import()` 后调用 `apply(api)`，**不 import 任何面板**。

### 三、`api` 是 facade，不是应用内部模块

```ts
interface ClientPluginApi {
  shell: Shell
  registerPanel(panel): () => void
  registerSettingsSection(section): () => void
  setWorkspaces(workspaces): void
  onWorkspaceChange(handler): () => void
  notify(message, kind?): void
  setStatus(text): void
  params: URLSearchParams
}
```

插件**只依赖这个 facade**，不依赖应用的 store、路由、DOM 结构。
这样同一个插件能被不同应用加载。

### 四、工作区可以由插件提供

`setWorkspaces` + `onWorkspaceChange` 让插件自己管理"打开哪些项目"。
毕竟"门式刚架 / 悬臂梁"是结构算例，不是应用的通用概念。

实测：`cad-only` profile 下结构插件不加载，**左栏的工作区选择自动消失**——
因为没有插件声明工作区。

### 五、服务端服务整个客户端目录，不是单个入口文件

客户端入口会 import 同目录的兄弟模块（`./layers.js`），浏览器会按相对路径
再发请求。只服务入口文件会让这些子模块 404。

```
/plugins/<id>/<任意相对路径>  →  <插件客户端目录>/<相对路径>
```

### 六、一个插件加载失败不拖垮应用，但要**持久可见**

`loadClientPlugins` 逐插件 try/catch，失败记入 `failed` 并继续。
应用把失败显示成**不会自动消失的横幅**——

> toast 会消失，但"少了半块界面"不该消失。

---

## 踩到的坑（都是静默失败）

| 现象 | 根因 |
|---|---|
| 状态栏「客户端插件 0」，无报错 | `loadClientPlugins` 拿到空描述符（`clientModules` 未传） |
| 同上 | 客户端入口的**具名导入与导出不匹配**（`layersPanel` vs `draftLayersPanel`）→ 链接期失败 |
| 同上 | URL 写死 `/plugins/<id>/client.js`，而入口实际是 `index.js` → 404 |
| 界面空 | 服务端只服务入口文件，子模块 404 |

这些全部表现为"界面空了，但没有任何报错"。因此本 ADR 强制两条：

1. 加载失败必须**持久可见**（横幅），不能只发 toast；
2. 服务端按**真实文件名**生成 URL，按**整个目录**提供服务。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 面板继续由应用硬编码，只按能力开关 | 换 profile 只换接口不换界面，"装配"名不副实 |
| 用打包器为每个插件产出独立 bundle | 引入构建链；最小实现用浏览器原生 ESM 即可 |
| 客户端插件直接 import 应用的 store | 插件绑死在一个应用上，无法复用 |
| 失败只打 console | 用户看不到，界面静默变空 |

---

## 后果

**正面**
- 换 profile 换掉**能力与界面**，两端一致
- 插件自包含：服务端能力 + 客户端界面在同一个包里
- 应用变成纯宿主：`app.js` 只剩装配，没有任何面板 import
- 故障隔离：一个插件炸了，其余照常

**负面**
- 插件要维护两个入口（服务端 / 客户端），必须都声明
- 客户端模块没有构建步骤，是裸 ESM——生产环境需要打包与版本指纹
- 静态服务把插件目录暴露给浏览器：只应服务 `client/` 子目录，不得越界

**中立**
- 客户端插件之间暂无共享状态契约（目前靠各自持有）
- 面板的懒加载、缓存、版本指纹都留待生产化

---

## 关联

- [ADR-0012](0012-discipline-profiles.md)（profile）· [ADR-0013](0013-settings-from-config-schema.md)（设置）· [ADR-0014](0014-loader-as-runtime-engine.md)（loader 引擎）
- 实现：`packages/bio-ui/src/client-plugin.ts`、`examples/bio-demo-web/server.ts` 的 `/plugins/` 路由
- 客户端插件：`packages/bio-plugin-cad/client/`、`packages/bio-plugin-struct/client/`
