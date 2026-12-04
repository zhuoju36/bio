/**
 * 对象页签（框架 / 面）的**分组槽位**（用户需求 3）。
 *
 * 用户裁决：框架与面两个标签页的分组顺序统一为
 * **截面 → 绘制 → 指定 → 视图**。功能区按"组内最小 `order`"排组
 * （`bio-ui/src/ribbon.ts` 的 `orderedGroups`），所以这里给的是**组的基准槽位**，
 * 不是注册顺序——注册先后完全不影响最终顺序，这正是需求要的"用数值保证"。
 *
 * | 组 | 槽位 | 谁注册 |
 * |---|---|---|
 * | 截面 | 10 | 本包（框架 / 面截面定义） |
 * | 绘制 | 20 | `bio-plugin-struct`（构件 / 三角形面 / 四边形面） |
 * | 指定 | 30 | 本包（指定截面 / 材料 / 端部释放 / 方向 / 分段 …） |
 * | 视图 | 40 | `bio-plugin-struct`（线框 / 实体 / 隐藏 / 局部轴）；本包只加**显示释放标记**开关（50） |
 *
 * 为什么把「截面」从 26/34 提到 10：旧值让「指定」组（最小 20/30）排在
 * 「截面」之前；与「绘制」组同为 20 时还会退化成按组 id 字母序（assign 在
 * draw 前）。用户要的顺序是"先定截面、再画、再指定、最后看显示"，必须由
 * 数值显式表达，不能碰巧成立。
 *
 * 另一个插件的槽位（绘制 20 / 视图 40）不在本包内注册，这里只把契约写下来：
 * 本包只用小于 20 与 30–39 的槽位，给绘制留出 20–29、给视图留出 40+。
 */
export const OBJECT_TAB_GROUP_ORDER = Object.freeze({
  /** 截面定义（本包）。 */
  section: 10,
  /** 绘制（`bio-plugin-struct` 的 model-commands；本包不注册，仅约定）。 */
  draw: 20,
  /** 指定属性（本包）。 */
  assign: 30,
  /** 视图 / 显示（`bio-plugin-struct` 的 view-commands；本包只加「释放」）。 */
  view: 40,
})

/** 截面组的精确槽位（框架 / 面共用同一个值）。 */
export const SECTION_GROUP_ORDER = OBJECT_TAB_GROUP_ORDER.section

/** 指定组的基准槽位；组内命令从它开始往上排。 */
export const ASSIGN_GROUP_ORDER = OBJECT_TAB_GROUP_ORDER.assign

/** 视图组的基准槽位（`bio-plugin-struct` 的显示按钮从这里开始）。 */
export const VIEW_GROUP_ORDER = OBJECT_TAB_GROUP_ORDER.view

/**
 * 「释放」开关在视图组内的槽位：50。
 *
 * 排在 `bio-plugin-struct` 的框架显示（40–42）与局部轴（43）之后，同组内
 * 显示类按钮先、构件级显示开关后。
 */
export const VIEW_RELEASES_ORDER = 50
