# @building-in-one/bio-bundle-addon-struct-multistory

多高层结构官方 **Addon Bundle**（ADR-0085）。它只叠加到 `struct` 基础 Base Bundle，默认不安装：

- `bio-plugin-struct-multistory`：`storey` 特化（显式楼层编组 `attributes.storey` 与兼容规则楼层组）、
  `storey.member-count` / `storey.drift-ratio` / `storey.displacement-ratio` 指标、服务端路由与 AI 工具；
- `client/index.js`：独立「多高层」Ribbon 页签（order 96）与楼层指定 / 自动划层 / 楼层表 / 楼层指标表对话框。

安装到 `BIO_BUNDLES_DIR` 后由宿主叠加到内置 `struct` profile；卸载后恢复纯净 `struct`。
本包只包含清单与组合函数，不包含插件实现，也不被 `@building-in-one/bio-bundle-struct` 依赖。
