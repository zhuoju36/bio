# @building-in-one/bio-updater

BiO 自动检查更新、版本比较、受控安装与失败回滚模块。

- **零遥测**：仅向公开 npm registry 发起匿名 `GET /<pkg>/latest` 请求，不附带设备或用户信息，可随时关闭。
- **安全边界**：严格校验 `@building-in-one/*` 包名白名单与合法 semver，`execFile` 数组传参防止命令注入。
- **可回滚**：更新前备份 `package.json`（及锁文件），失败时自动回滚，也支持手动回退。
