# @building-in-one/bio-plugin-struct-multistory

多高层结构特化插件（ADR-0017 / ADR-0085）。它由可选官方 Addon
`@building-in-one/bio-bundle-addon-struct-multistory` 安装后叠加到 `struct` Bundle，
默认不在 `.struct` Base Bundle 中：

- `storey` 分组种类：显式楼层编组 `attributes.storey`（`elevation` / `height` /
  `tower?` / `order?`）与兼容的规则楼层组；
- 体系指标：`storey.member-count`、`storey.drift-ratio`、`storey.displacement-ratio`；
- 服务端路由：`/api/struct/multistory/storeys`（GET/POST）与
  `/api/struct/multistory/metrics`（GET，`?format=csv` 可导出）；
- AI 工具：`struct.list_storeys` / `struct.set_storey_groups` /
  `struct.propose_storeys` / `struct.storey_metrics`；
- 客户端 Ribbon「多高层」（order 96）：指定楼层 / 自动划层 / 楼层表 / 楼层指标表。
