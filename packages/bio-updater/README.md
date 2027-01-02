# @building-in-one/bio-updater

BiO 自动检查更新、版本比较、受控安装与失败回滚模块。

- **零遥测**：仅向公开 npm registry 发起匿名 `GET /<pkg>/latest` 请求，不附带设备或用户信息，可随时关闭。
- **安全边界**：严格校验 `@building-in-one/*` 包名白名单与合法 semver，`execFile` 数组传参防止命令注入。
- **可回滚**：更新前备份 `package.json`（及锁文件），失败时自动回滚，也支持手动回退。

## 随包 npm

`bio-updater` 直接依赖 `npm@11.17.0`，用于在没有系统 Node/npm 的环境中执行
Bundle/插件安装与受控更新（尤其 Windows/macOS 桌面安装包）。解析顺序是
`npm_execpath` → 当前 Node 同级的 `npm-cli.js` → 随本包打包的 npm，最终通过
`process.execPath` + `shell: false` 执行；不会再回退到用户系统的 `npm.cmd`，
除非随包 npm 也缺失。许可证见 [`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md)。

## npm 源回退

用户通过 `.npmrc` 或 `NPM_REGISTRY` 使用镜像时，若镜像缺少官方
`@building-in-one/*` 包或 tarball（npm 报 `E404` / `ECONNRESET` 等），
官方 Bundle/插件的安装与更新会自动改用 `https://registry.npmjs.org` 重试一次；
第三方插件目标仍只走用户配置的 registry。失败后的回滚会先恢复
`package.json` / `package-lock.json`，避免第一次失败的镜像地址残留在锁文件里。
