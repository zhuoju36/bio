# 发布检查清单

> 0.1.0 事故：版本号没 bump，`scripts/publish-npm.mjs` 把 registry 上已存在的
> `name@version` 当成“已发布”直接跳过，导致同一次发布里新旧代码混装；npm 版本
> 不可覆盖，坏版本永久留在 registry。以下每一步都是为了防止它再发生。

## 1. 版本号

- [ ] root `package.json` 与 **全部** publishable workspace 包（`packages/`、
      `examples/` 下非 `private`）的 `version` bump 到同一个 `X.Y.Z`；
- [ ] 在**完整克隆**里跑 `node scripts/check-release-version.mjs`：
      相对最近 `v*` tag 有 publishable 包内容变化时就**必须** bump，否则 exit 1；
- [ ] 若输出 “找不到可达的 v* tag” 并跳过，说明当前是浅克隆/没有基线——
      以完整克隆的结果为准，不要把“跳过”当成“通过”。
- [ ] `pnpm run check:publish-deps` 通过：publishable 包的运行时依赖不得指向
      private workspace 包（发布 CI 会在构建前自动跑这一步）。

## 2. 本地预检（全绿才允许打 tag）

```bash
pnpm install --frozen-lockfile
pnpm run build
node scripts/verify-publish-install.mjs   # pack 全部包 → 装进干净项目 → CLI + 逐包 import
node scripts/e2e-suite-plugin-lifecycle.mjs  # 真实 npm 安装套件/插件 + 起隔离服务端走完整生命周期
```

- [ ] `verify-publish-install` 通过：所有 tarball 无 `workspace:` 依赖、入口文件
      齐全、干净项目可安装、CLI `--version` exit 0、逐包 import 成功；
- [ ] 失败时先排查：`--keep` 保留临时目录，`--offline` 用 npm 缓存安装（网络受限）；
- [ ] `pnpm exec tsc -b` 通过。

### 2.1 套件 / 插件真实安装生命周期（E2E）

`node scripts/e2e-suite-plugin-lifecycle.mjs`（也可 `pnpm run e2e:suite-plugin`）
不是 mock：它把当前 workspace 的套件/插件闭包 `pnpm pack` 成 tarball，起一个
仅本机可访问的临时 npm registry，然后用真实 `npm install` 安装到隔离的
`BIO_SUITES_DIR` / `BIO_PLUGINS_DIR`，并起一个只带服务端 production
dependencies 的隔离服务端，走真实 HTTP API 完成：

- [ ] `bio suite install`（CLI bootstrap）→ `/api/suites` → struct 启动即装配；
- [ ] 套件树断言：`@building-in-one/bio-suite-struct` 必须从安装树解析出
      `@building-in-one/fem-wasm`（`femrs.js` + `femrs_bg.wasm`），服务端日志
      出现“从已安装套件发现 femrs 内核”；
- [ ] 套件树断言：`bio-suite-cad` 与 `bio-suite-struct` 必须声明并携带
      `@building-in-one/draft-wasm` 的 `./io` / `./geom` 入口及 wasm 产物；
      服务端日志出现“从已安装套件发现 draft-wasm/io|geom 内核”；
- [ ] `/api/suites/install`（SSE）→ `/api/profile/switch` → 求解冒烟
      （`solverId=femrs`）→ 重启服务验证套件/激活 profile 持久化；
- [ ] 移除非激活/激活套件，激活项被移除时回退到默认 `struct`；
      移除“当前激活且唯一可用”的套件必须被 409 `last-active-profile` 拦截，
      不得清空 `availableProfiles` 或留下旧 runtime；
- [ ] cad 套件安装后无需本地 `draft-rs` 即可切换到 `cad-only` 并看到 CAD 能力；
      另用不含 `draft-wasm` 的套件视图验证缺失内核时切换显式 409
      （`draft-module-missing`）且当前运行时保持不变；
- [ ] 覆盖全部 5 个官方套件（`--suites struct` 可做快速子集）；
- [ ] 外部插件 `@building-in-one/bio-example-hello-plugin` 走
      `/api/plugins/install` → `/api/plugins` → 启/停 → `/api/plugins/remove`，
      并验证 node_modules 与 `plugins/package.json` 清理。

运行要求与已知边界：

- [ ] 需要能访问 npm 上游 registry：`fem-wasm`、`cordis`、`three`、`web-ifc`
      等外部依赖从上游安装；**Bio workspace 包不会从公网取**（未打包的
      workspace 包在本地 registry 直接 404）。
- [ ] 默认端口/目录随机且由脚本清理；失败时用 `--keep` 保留现场。CI 的
      `suite-plugin-install-e2e` job 在 PR/push 上运行，失败会上传日志与服务端诊断。
- [ ] 当前 `@building-in-one/bio-suite-arch-scheme` 的依赖闭包含 4 个
      `private: true` 的 plugin（arch-mass / metrics / site / sunlight）。
      本地 E2E 会安装并验证它们（当前运行路径可用），但真实 npm 发布不会包含
      private 包；脚本会打印发布缺口告警。**已发布的
      `@building-in-one/bio-bundle-addon-*` 依赖这些插件，而它们在 npm 上
      404**。发布 `bio-suite-arch-scheme` 前的最小修复：
      1. 去掉这 4 个 plugin 的 `private: true`（确认 `files` 含许可文本、
         `repository`/`homepage`/`bugs` 齐备，必要时补 `publishConfig`）；
      2. 版本对齐到与套件/bundle 相同的 `X.Y.Z`（当前 arch-mass / metrics /
         site 为 0.1.0、sunlight 为 0.1.1，套件已是 0.1.1）；
      3. 把这 4 个包加入 `docs/legal/publish-intent.json`；
      4. 按依赖顺序先发布 4 个 plugin，再重发布/确认 4 个 addon bundle 与
         `bio-suite-arch-scheme`（`publish-npm.mjs` 的拓扑排序会处理顺序）。
      本轮不授权发布时，保持 `private` 与现有告警即可，但不要把 E2E 弄红。

## 3. Tag 与 CI

- [ ] 提交（中文提交信息），本地打 tag：`git tag vX.Y.Z`；
- [ ] **只有用户明确授权时才 push**（分支与 tag 都不自动推送）；
- [ ] push `vX.Y.Z` 后，`.github/workflows/publish-npm.yml` 的
      “Check release version bump” 与 “Verify publishable tarballs install cleanly”
      两步必须通过——dry-run 与正式 publish 之前都会跑，失败即阻断发布。

## 4. 发布后冒烟

- [ ] 用**安装用户**的路径验证，而不是仓库里的 dist：

```bash
npx --yes @building-in-one/bio@X.Y.Z --version   # 必须输出 X.Y.Z 且 exit 0
npm view @building-in-one/bio dist-tags --json   # latest 指向新版本
```

- [ ] 抽查一个会 import 跨包导出的包（例如 bio-server）能启动；
- [ ] 发现问题：**不要重发同版本**（npm 不接受覆盖）。`npm deprecate` 标记坏版本，
      bump patch、重走本清单。

## 附：脚本参数

| 命令 | 作用 |
|---|---|
| `node scripts/check-release-version.mjs` | 内容变了但版本未 bump → exit 1；无 tag 时 warning + exit 0 |
| `node scripts/check-release-version.mjs --base <ref>` | 指定基线（自测 / 回放） |
| `node scripts/verify-publish-install.mjs` | 完整发布预检 |
| `... --keep` | 保留临时 tarball / 安装目录便于排查 |
| `... --offline` | `npm install --offline`（依赖须已在 npm 缓存） |
| `... --no-build` | 缺构建产物直接失败，不自动 `pnpm run build` |
