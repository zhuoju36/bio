# ADR-0071：底座与专业套件按需拆分安装及动态 Profile 注册

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已接受（M1–M4 已落地）
- **日期**：2026-12-14
- **影响**：`@building-in-one/bio-host`、`@building-in-one/bio-bundle`、`@building-in-one/bio-updater`、`@building-in-one/bio-cli`、`@building-in-one/bio-server`、`docs/legal/publish-intent.json`

---

## 1. 背景

当前 BiO 的分发形态是“**全量安装 + 运行时按 Profile 装配**”：

1. `@building-in-one/bio` 直接强依赖 `@building-in-one/bio-server`，而 `examples/bio-demo-web/package.json` 把五大内置工作台（`cad-only`、`modeling`、`arch-scheme`、`struct`、`bim`）的全部专业插件、几何/有限元内核以及 `opencascade.js`、`three` 等重型依赖一次性全部装入用户环境；
2. `examples/bio-demo-web/src/profiles.ts` 静态 `import` 了全部内置插件层与 `PROFILES` 数组，用户无法只安装其中某一个专业套件（例如只装结构或只装二维制图），后续再按需安装其他专业套件；
3. 虽然平台已通过 `bio-updater` 与 `user-plugins.ts`（`~/.bio/plugins`）具备外部扩展插件的安装/更新/回滚能力，但该通道目前禁止外部插件声明 `trustLevel: "official"`，且 `mergeUserPluginsIntoProfile()` 只能将插件追加到既有 `baseProfile` 末尾的 `user-plugins` 层，无法向宿主动态注册新的独立工作台 `BioProfile`。

随着 `cad-only`、`modeling`、`arch-scheme`、`struct`、`bim` 各自能力与 WASM/Native 依赖持续扩大，有必要在架构上支持**“轻量化公共底座 + 按专业独立安装套件 + 后续增量追加套件与 Addon”**。

---

## 2. 决策

采用**“公共底座 + 可独立安装的 Suite Bundle 包 + 动态 Profile 发现与合成”**方案，分 4 个里程碑演进：

### M1（本轮实施）：动态 Suite Bundle 扫描、合成与管理通道
1. **目录与约定**：
   - 新增独立套件目录 `~/.bio/suites`（Windows `%APPDATA%\BiO\suites`，可用 `BIO_SUITES_DIR` 覆盖），支持 npm 安装包（`<suitesDir>/node_modules/<pkg>`）与本地 drop-in 目录（`<suitesDir>/<dir>`），读取根目录 `bundle.json` 或 `package.json#bioBundle`；
   - 提取 `bio-host` 公共扫描工具（`package-scan-utils.ts`），与 `user-plugins.ts` 共用路径逃逸/软链校验逻辑，不重复实现安全检查。
2. **信任与安全边界**：
   - 只有来源为 `user-package` 且 npm 包名属于官方作用域 `@building-in-one/` 的套件允许保留 `publisher.official: true` 及随套件声明的 `official` 插件信任级别；drop-in 目录或非官方作用域包严禁伪造官方标识；
   - 已安装的外部套件不能覆盖内置同名 `profile.id`。
3. **动态组合与入口解析**：
   - 在 `bio-host` 中引入 `@building-in-one/bio-bundle`，通过 `scanSuiteBundles()` 校验清单并将 manifest 的 `entry` 解析为锚定到该套件根目录（或宿主要求的额外锚点）的 `file://` URL；
   - 通过 `composeInstalledSuiteProfiles()` 将 `kind: 'base'` 套件与匹配 `extends` 的 `kind: 'addon'` 套件组合成完整 `BioProfile` 与 `BioBundleLock`。
4. **运行时与 CLI 接入**：
   - `ProfileSwitchController` 支持动态 `getProfiles()` 回调；`bio-demo-web` 启动与切换时合并内置 `PROFILES` 与已安装套件 Profile，并新增 `/api/suites` 及 `/api/suites/{install,update,remove}` 管理端点；
   - `bio-cli` 新增 `bio suite <list|install|update|remove>` 子命令（复用 `@building-in-one/bio-updater` 原子快照与回滚引擎），允许任意已发现的动态 profile id。

### M2：服务端 HTTP 路由与插件宿主解耦
1. 消除 `examples/bio-demo-web/server.ts` 顶部对具体专业包（`bio-plugin-steel-design`、`bio-plugin-concrete-design`、`bio-plugin-ifc`、`bio-plugin-struct-workbench`、`bio-plugin-python-sandbox` 等）的编译期静态 `import`；
2. 在插件宿主扩展轻量 HTTP 路由注册契约（或按需动态导入网关），使专业 HTTP 端点随对应插件的 `apply()` / `dispose()` 生命周期挂卸，而非在底座包编译期强绑死。

### M3：五套官方 Suite 元包拆分与底座瘦身
1. 拆分并发布五套官方套件包（`@building-in-one/bio-suite-cad`、`@building-in-one/bio-suite-modeling`、`@building-in-one/bio-suite-arch-scheme`、`@building-in-one/bio-suite-struct`、`@building-in-one/bio-suite-bim`），各自携带 `bundle.json` 与本专业专属依赖（例如 `opencascade.js` 归 `modeling` / `arch-scheme`，`fem-wasm` 归 `struct`，`draft-wasm` 归 `cad`）；
2. 将具体专业插件与重型 WASM 从 `@building-in-one/bio-server` 的强制 `dependencies` 移出，底座仅保留公共宿主、UI 壳、设置与插件/套件管理器，并将新包同步登记至 `docs/legal/publish-intent.json`。

### M4：首次按需安装引导与设置页套件商店
1. `npx @building-in-one/bio --profile <id>` 启动时若本地尚未安装目标套件，提示或自动拉取目标套件到 `~/.bio/suites` 后启动；
2. 设置页新增「专业套件」视图（与 `bio-site` 静态目录联动），支持在界面中一键下载安装其它专业套件并经 `ProfileSwitchController` 无缝切换；跨套件共享包（如 `bio-plugin-cad3d`）通过包管理共享依赖缓存去重。

---

## 3. 理由与被否方案

- **为什么保留 `~/.bio/suites` 与 `~/.bio/plugins` 分目录，而不是混进同一个目录？**
  - 插件（`~/.bio/plugins`）的语义是“向当前正在使用的工作台追加功能（`user-plugins` 层）”；套件（`~/.bio/suites`）的语义是“注册一套完整独立工作台（`BioProfile`）或针对某套工作台的官方/第三方 `addon` bundle”。分目录让清单校验（`bio.plugin.json` vs `bundle.json`）、覆盖优先级与卸载范围都保持清晰。
- **被否方案：通过 `npm optionalDependencies` 在一次 `npm install` 时控制安装哪些套件**
  - npm `optionalDependencies` 默认仍会尝试全量下载，只有失败时跳过，不能实现“初次不下载、之后在 GUI/CLI 内随时追加安装其它专业”的交互需求。

---

## 4. 后果

- **向后兼容**：M1 保持已有 `PROFILES`、`user-plugins` 和 `bio-server` 启动流程 100% 不变；已有内置工作台不退化；
- **演进路径明确**：M2 消除 `server.ts` 静态跨包耦合后，M3 即可平滑缩减 `@building-in-one/bio` 首次安装体积，同时继续兼容全量开发工作区调试。

---

## 5. 关联

- [ADR-0012](0012-discipline-profiles.md)（专业 profile —— 装配层的命名组合）
- [ADR-0014](0014-loader-as-runtime-engine.md)（cordis loader 作为运行时引擎）
- [`docs/bundle.md`](../bundle.md)（bundle 契约、组合与 lock 规范）
