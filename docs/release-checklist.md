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

## 2. 本地预检（全绿才允许打 tag）

```bash
pnpm install --frozen-lockfile
pnpm run build
node scripts/verify-publish-install.mjs   # pack 全部包 → 装进干净项目 → CLI + 逐包 import
```

- [ ] `verify-publish-install` 通过：所有 tarball 无 `workspace:` 依赖、入口文件
      齐全、干净项目可安装、CLI `--version` exit 0、逐包 import 成功；
- [ ] 失败时先排查：`--keep` 保留临时目录，`--offline` 用 npm 缓存安装（网络受限）；
- [ ] `pnpm exec tsc -b` 通过。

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
