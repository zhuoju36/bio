# @building-in-one/bio-site-context

BiO 场地上下文（`SiteContext`）纯契约库（ADR-0108 M0），从 `bio-plugin-site` 下沉而来：

- `SiteContext` 校验、归一化、序列化与解析；
- 真北、经纬度、地形与周边遮挡数据；
- 文档级 `bio.site.context.v1` 读写；
- 红线多边形提取与角色标记。

本包不依赖 DOM、three 或建筑方案界面；建筑场地插件与光伏基础包共用这一份契约。
