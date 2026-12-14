/**
 * 结构插件的设置分区（本地界面部分）。
 *
 * 显示模式、原始构架显隐、荷载/标签/支座/网格开关、结果视图都属于
 * **结构视图**的偏好，因此归结构插件自己。偏好经 `store` 落到
 * `localStorage`（见 `persist.js`）；插件配置参数不在这里——那些由后端
 * schema 派生，见 ADR-0013。
 *
 * 变形放大与变形着色**不在**这里（P72 用户裁决）：两者移入结果页 Ribbon
 * 「变形与模态」组（order 13/14），与振型/阶次相邻。保留设置分区里的旧控件
 * 会形成双入口、两处状态可能不同步——所以直接删除，而不是留一个"快捷方式"。
 *
 * P1b：不再自己拼 `.bio-settings-row-*` 的标签/控件/说明 DOM，也不写复选框
 * 样式；每行是一个 `FormRow`，控件是 `Select` / `Checkbox`，整块是一张
 * `Card`。原语由设置分区上下文注入（客户端插件不 import bio-ui）。
 *
 * P7.13：显示开关的**信息回执**统一走画布顶部居中短回声（`info.js` →
 * `bio-viewport` 的 `overlay.ts`），与视图页命令、模型锁同一条通道。这里不写死文案：名词取
 * `struct.view.noun.*`，中英各自组句；动作完成后立刻提示，不需要用户再点。
 */
import { t } from './i18n.js'
import { notifyInfo } from './info.js'
import { RESULT_FORCE_VIEWS } from './loads.js'
import { COLOR_MODES } from './model-color.js'
import {
  SNAP_GEOMETRY_KINDS,
  SNAP_GRID_SPACINGS,
  SNAP_RADIUS_PRESETS,
} from './snap-source.js'
import { SURFACE_DISPLAY_MODES, surfaceDisplayPath } from './surface-display.js'
import { store } from './store.js'
import { UNIT_SYSTEMS, setUnitSystem, subscribeUnitSystem, unitSystem } from './units.js'
import { displayModeLabel, surfaceDisplayModeLabel } from './view-commands.js'

/**
 * 可切换的结果视图；顺序与 Ribbon / 视口一致。
 *
 * 第二列是 **i18n key**（不是文案）：设置分区会随语言重新渲染，文案必须在
 * render 时用 `t()` 现取，不能冻结在模块加载那一刻。第一项「原始模型」与
 * 功能区 `struct.result.none` 同一语义，但下拉里多一句"不显示结果"，让
 * 用户知道切过去不是"结果丢了"。
 *
 * 内力视图的名称与顺序直接取自 `loads.js` 的 `RESULT_FORCE_VIEWS`（对象键
 * 按插入顺序枚举）——设置下拉、Ribbon 按钮、视口图例不能各写一份文案，
 * 否则"弯矩 M_y"在三个地方会出现三种写法。
 */
const VIEW_OPTIONS = [
  ['none', 'struct.settings.resultView.none'],
  ['deformation', 'struct.viewport.view.deformation'],
  ...Object.entries(RESULT_FORCE_VIEWS).map(([view]) => [view, `struct.result.${view}`]),
  ['stress', 'struct.viewport.view.stress'],
  ['frameStress', 'struct.settings.resultView.frameStress'],
  // 跨包结果云图（P326）：真正可用的提供者由其它插件注册；这里保留入口，
  // 没有提供者时切过去视口会明确说"未选择提供者"，不会画一张假云图。
  ['resultColor', 'struct.settings.resultView.resultColor'],
  ['mode', 'struct.viewport.view.mode'],
]

/**
 * 显示模式选项。`wire` 在前：默认值与用户裁决一致，打开设置第一眼看到
 * 的就是"点线（默认）"。
 */
const DISPLAY_MODE_OPTION_KEYS = [
  ['wire', 'struct.settings.mode.wire'],
  ['solid', 'struct.settings.mode.solid'],
  ['hidden', 'struct.settings.mode.hidden'],
]

/** 捕捉类型 → 设置页复选框标题（与「建模 → 捕捉」组的按钮同词条）。 */
const SNAP_KIND_LABEL_KEYS = Object.freeze({
  endpoint: 'struct.model.snap.endpoint',
  intersection: 'struct.model.snap.intersection',
  node: 'struct.model.snap.node',
  quadrant: 'struct.model.snap.quadrant',
  center: 'struct.model.snap.center',
  midpoint: 'struct.model.snap.midpoint',
})

/** 捕捉类型 → 开关回执里的名词（「已显示端点捕捉」）。 */
const SNAP_KIND_NOUN_KEYS = Object.freeze({
  endpoint: 'struct.view.noun.snapEndpoint',
  intersection: 'struct.view.noun.snapIntersection',
  node: 'struct.view.noun.snapNode',
  quadrant: 'struct.view.noun.snapQuadrant',
  center: 'struct.view.noun.snapCenter',
  midpoint: 'struct.view.noun.snapMidpoint',
})

/** 显示相关的设置。 */
export const displaySettings = {
  id: 'bio.display',
  get title() {
    return t('struct.settings.title')
  },
  get description() {
    return t('struct.settings.description')
  },
  order: 10,
  group: 'interface',
  icon: '◐',
  render(container, context) {
    const { Card, Checkbox, FormRow, Select } = context.ui
    /** 渲染期间创建的原语句柄：卸载时逐个 destroy，避免样式引用计数泄漏。 */
    const handles = []

    // ── 显示模式 ─────────────────────────────────────────
    const modeSelect = Select({
      options: DISPLAY_MODE_OPTION_KEYS.map(([value, key]) => ({ value, label: t(key) })),
      value: store.displayMode,
      onChange: (value) => {
        store.setDisplayMode(value)
        // 显示模式切换是信息回执：顶部 toast（与视图页命令同一句词条）。
        notifyInfo(t('struct.view.displayMode.toast', { mode: displayModeLabel(value) }))
      },
    })
    modeSelect.element.title = t('struct.settings.modeTitle')
    handles.push(modeSelect)
    const mode = FormRow({
      label: t('struct.settings.mode'),
      hint: t('struct.settings.modeHelp'),
      control: modeSelect.element,
    })

    // ── 面显示模式（P157）────────────────────────────────
    // 与上面的工作模式（点线/实体）**独立**：框架怎么画是一件事，面画不画
    // 是另一件事。选项顺序 = 默认在前，文案与 Ribbon 同源（i18n）。
    const surfaceSelect = Select({
      id: 'bio-struct-surface-mode',
      options: SURFACE_DISPLAY_MODES.map((value) => ({
        value,
        label: surfaceDisplayModeLabel(value),
      })),
      value: surfaceDisplayPath(store.surfaceDisplayMode),
      onChange: (value) => {
        store.setSurfaceDisplayMode(value)
        // 非法值被 store 忽略时不要播报"已切换"；只有真的落库才回执。
        if (store.surfaceDisplayMode === value) {
          notifyInfo(t('struct.view.surfaceMode.toast', { mode: surfaceDisplayModeLabel(value) }))
        }
      },
    })
    surfaceSelect.element.title = t('struct.settings.surfaceModeTitle')
    handles.push(surfaceSelect)
    const surface = FormRow({
      label: t('struct.settings.surfaceMode'),
      hint: t('struct.settings.surfaceModeHelp'),
      control: surfaceSelect.element,
    })

    // ── 结果显示单位系统（P315 用户裁决：SAP2000 式组合）────────────
    // 一个组合同时决定力 / 长度 / 温度；应力 = 力/长度²、弯矩 = 力×长度、
    // 线/面荷载自动派生。改这里的**只影响显示**，文档仍 SI、不重新求解。
    const unitSelect = Select({
      id: 'bio-struct-unit-system',
      options: UNIT_SYSTEMS.map((system) => ({
        value: system.id,
        label: t('struct.settings.unitSystemOption', {
          label: system.label,
          force: system.force,
          length: system.length,
          stress: system.stress,
        }),
      })),
      value: unitSystem().id,
      onChange: (value) => {
        if (!setUnitSystem(value)) return
        const system = unitSystem()
        notifyInfo(
          t('struct.settings.unitSystemToast', {
            label: system.label,
            force: system.force,
            length: system.length,
            stress: system.stress,
            moment: `${system.force}·${system.length}`,
          }),
        )
      },
    })
    unitSelect.element.title = t('struct.settings.unitSystemTitle')
    handles.push(unitSelect)
    const unitSystemRow = FormRow({
      label: t('struct.settings.unitSystem'),
      hint: t('struct.settings.unitSystemHelp'),
      control: unitSelect.element,
    })

    // ── 原始构架 / 荷载 / 自重 / 视图开关 ────────────────
    // 每项都是「FormRow（标题+说明在左，复选框右对齐）」：整行可点、hover
    // 一致，复选框尺寸/焦点环由 Checkbox 原语保证。
    const toggles = [
      {
        get: () => store.showGrid,
        set: (checked) => store.setShowGrid(checked),
        label: t('struct.settings.grid'),
        hint: t('struct.settings.gridHelp'),
        nounKey: 'struct.view.noun.grid',
      },
      {
        get: () => store.showUndeformed,
        set: (checked) => store.setShowUndeformed(checked),
        label: t('struct.settings.undeformed'),
        hint: t('struct.settings.undeformedHelp'),
        nounKey: 'struct.view.noun.undeformed',
      },
      {
        get: () => store.showLoads,
        set: (checked) => store.setShowLoads(checked),
        label: t('struct.settings.loads'),
        hint: t('struct.settings.loadsHelp'),
        nounKey: 'struct.view.noun.loads',
      },
      {
        get: () => store.showLabels,
        set: (checked) => store.setShowLabels(checked),
        label: t('struct.settings.labels'),
        hint: t('struct.settings.labelsHelp'),
        nounKey: 'struct.view.noun.labels',
      },
      {
        get: () => store.showSupports,
        set: (checked) => store.setShowSupports(checked),
        label: t('struct.settings.supports'),
        hint: t('struct.settings.supportsHelp'),
        nounKey: 'struct.view.noun.supports',
      },
      {
        // 需求 8：框架端部释放标记。工作台还有一个「释放」按钮走窗口事件，
        // 两处入口写同一个 store 字段，所以勾选态在这里也保持同步。
        get: () => store.showReleases,
        set: (checked) => store.setShowReleases(checked),
        label: t('struct.settings.releases'),
        hint: t('struct.settings.releasesHelp'),
        nounKey: 'struct.view.noun.releases',
      },
      {
        get: () => store.showGravity,
        set: (checked) => store.setShowGravity(checked),
        label: t('struct.settings.gravity'),
        hint: t('struct.settings.gravityHelp'),
        nounKey: 'struct.view.noun.gravity',
      },
    ].map((entry) => {
      const checkbox = Checkbox({
        checked: entry.get(),
        onChange: (checked) => {
          entry.set(checked)
          notifyInfo(
            t(checked ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
              label: t(entry.nounKey),
            }),
          )
        },
      })
      handles.push(checkbox)
      return {
        sync: () => checkbox.update({ checked: entry.get() }),
        row: FormRow({
          label: entry.label,
          hint: entry.hint,
          control: checkbox.element,
        }),
      }
    })

    // ── 着色方式（P153）──────────────────────────────────
    // 旧「按组着色」复选框升级成下拉：材料 / 截面 / 对象类型 / 分组。
    // 只在原始模型视图生效；结果视图的色阶优先，这里的偏好先记住不覆盖。
    const colorModeSelect = Select({
      id: 'bio-struct-color-mode',
      options: COLOR_MODES.map((value) => ({
        value,
        label: t(`struct.view.colorMode.${value}`),
      })),
      value: store.colorMode,
      onChange: (value) => {
        store.setColorMode(value)
        // 非法值被 store 忽略时不要播报"已切换"；只有真的落库才回执。
        if (store.colorMode === value) {
          notifyInfo(t('struct.view.colorMode.toast', { mode: t(`struct.view.colorMode.${value}`) }))
        }
      },
    })
    handles.push(colorModeSelect)
    const colorMode = FormRow({
      label: t('struct.settings.colorMode'),
      hint: t('struct.settings.colorModeHelp'),
      control: colorModeSelect.element,
    })

    // ── 结果视图 ─────────────────────────────────────────
    const viewSelect = Select({
      options: VIEW_OPTIONS.map(([value, key]) => ({ value, label: t(key) })),
      value: store.resultView,
      onChange: (value) => store.setResultView(value),
    })
    handles.push(viewSelect)
    const view = FormRow({
      label: t('struct.settings.resultView'),
      hint: t('struct.settings.resultViewHelp'),
      control: viewSelect.element,
    })

    // ── 对象捕捉（2026-12-05 用户需求：参照三维建模专业做捕捉）────────
    //
    // 与「建模 → 捕捉」组写同一批 store 字段：两处入口不是两份状态。设置页
    // 给完整一行（标题 + 说明），功能区给紧凑小按钮；两边都通过 store 的
    // `setSnap*` 落到 localStorage。
    const snapEnabledCheckbox = Checkbox({
      id: 'bio-struct-snap-enabled',
      checked: store.snapEnabled === true,
      onChange: (checked) => {
        if (!store.setSnapEnabled(checked)) return
        notifyInfo(
          t(checked ? 'struct.model.snap.enabled' : 'struct.model.snap.disabled', {
            radius: String(store.snapRadius),
          }),
        )
      },
    })
    handles.push(snapEnabledCheckbox)
    const snapEnabledRow = FormRow({
      label: t('struct.settings.snapEnabled'),
      hint: t('struct.settings.snapEnabledHelp'),
      control: snapEnabledCheckbox.element,
    })

    const snapGridCheckbox = Checkbox({
      id: 'bio-struct-snap-grid',
      checked: store.snapGrid === true,
      onChange: (checked) => {
        if (!store.setSnapGrid(checked)) return
        notifyInfo(
          t(checked ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
            label: t('struct.view.noun.snapGrid'),
          }),
        )
      },
    })
    handles.push(snapGridCheckbox)
    const snapGridRow = FormRow({
      label: t('struct.settings.snapGrid'),
      hint: t('struct.settings.snapGridHelp'),
      control: snapGridCheckbox.element,
    })

    // 网格间距：0.1 / 1 m 两档（需求只要求网格开关，间距是点画精度的配套项）。
    const snapSpacingSelect = Select({
      id: 'bio-struct-snap-grid-spacing',
      options: SNAP_GRID_SPACINGS.map((spacing) => ({
        value: String(spacing),
        label: `${spacing} m`,
      })),
      value: String(store.snapGridSpacing),
      onChange: (value) => {
        if (!store.setSnapGridSpacing(Number(value))) return
        notifyInfo(
          t('struct.settings.snapGridSpacingToast', { spacing: String(store.snapGridSpacing) }),
        )
      },
    })
    handles.push(snapSpacingSelect)
    const snapSpacingRow = FormRow({
      label: t('struct.settings.snapGridSpacing'),
      hint: t('struct.settings.snapGridSpacingHelp'),
      control: snapSpacingSelect.element,
    })

    // 半径：5 / 10 / 20 px 三档；store 会 clamp 到内核允许的 5–30。旧偏好
    // 可能存着 15 / 30 这类非预设值——把当前值补进候选，下拉才不会显示空白。
    const snapRadiusValues = SNAP_RADIUS_PRESETS.includes(store.snapRadius)
      ? [...SNAP_RADIUS_PRESETS]
      : [...SNAP_RADIUS_PRESETS, store.snapRadius].sort((left, right) => left - right)
    const snapRadiusSelect = Select({
      id: 'bio-struct-snap-radius',
      options: snapRadiusValues.map((radius) => ({
        value: String(radius),
        label: `${radius} px`,
      })),
      value: String(store.snapRadius),
      onChange: (value) => {
        if (!store.setSnapRadius(Number(value))) return
        notifyInfo(t('struct.settings.snapRadiusToast', { radius: String(store.snapRadius) }))
      },
    })
    handles.push(snapRadiusSelect)
    const snapRadiusRow = FormRow({
      label: t('struct.settings.snapRadius'),
      hint: t('struct.settings.snapRadiusHelp'),
      control: snapRadiusSelect.element,
    })

    // 逐类型开关：只列结构候选源真正会生成的类型（ADR-0070 M2 起含轴线
    // 端点 / 交点 / 象限 / 圆心；不提供"打开也永远没有候选"的开关）。
    const snapKindEnabled = (kind) =>
      Array.isArray(store.snapKinds)
        ? store.snapKinds.includes(kind)
        : SNAP_GEOMETRY_KINDS.includes(kind)
    const snapKindRows = SNAP_GEOMETRY_KINDS.map((kind) => {
      const checkbox = Checkbox({
        id: `bio-struct-snap-kind-${kind}`,
        checked: snapKindEnabled(kind),
        onChange: (checked) => {
          if (!store.setSnapKind(kind, checked)) return
          notifyInfo(
            t(checked ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
              label: t(SNAP_KIND_NOUN_KEYS[kind]),
            }),
          )
        },
      })
      handles.push(checkbox)
      return {
        kind,
        checkbox,
        row: FormRow({
          label: t(SNAP_KIND_LABEL_KEYS[kind]),
          // 各类型不各写一段说明：通用解释只放第一行，后续行只给名称，
          // 设置页才不会变成六倍长的文字墙。
          hint: kind === 'endpoint' ? t('struct.settings.snapKindsHelp') : '',
          control: checkbox.element,
        }),
      }
    })

    const rows = [
      mode,
      surface,
      unitSystemRow,
      ...toggles.map((entry) => entry.row),
      colorMode,
      view,
      snapEnabledRow,
      snapGridRow,
      snapSpacingRow,
      snapRadiusRow,
      ...snapKindRows.map((entry) => entry.row),
    ]
    const card = Card({ children: rows.map((row) => row.element) })
    container.append(card.element)

    const unsubscribe = store.subscribe(() => {
      for (const entry of toggles) entry.sync()
      snapEnabledCheckbox.update({ checked: store.snapEnabled === true })
      snapGridCheckbox.update({ checked: store.snapGrid === true })
      for (const entry of snapKindRows) {
        entry.checkbox.update({ checked: snapKindEnabled(entry.kind) })
      }
      if (snapSpacingSelect.element.value !== String(store.snapGridSpacing)) {
        snapSpacingSelect.update({ value: String(store.snapGridSpacing) })
      }
      if (snapRadiusSelect.element.value !== String(store.snapRadius)) {
        snapRadiusSelect.update({ value: String(store.snapRadius) })
      }
      if (modeSelect.element.value !== store.displayMode) {
        modeSelect.update({ value: store.displayMode })
      }
      if (surfaceSelect.element.value !== surfaceDisplayPath(store.surfaceDisplayMode)) {
        surfaceSelect.update({ value: surfaceDisplayPath(store.surfaceDisplayMode) })
      }
      if (colorModeSelect.element.value !== store.colorMode) {
        colorModeSelect.update({ value: store.colorMode })
      }
      if (viewSelect.element.value !== store.resultView) {
        viewSelect.update({ value: store.resultView })
      }
    })
    const unsubscribeUnits = subscribeUnitSystem(() => {
      const current = unitSystem().id
      if (unitSelect.element.value !== current) unitSelect.update({ value: current })
    })
    return () => {
      unsubscribe()
      unsubscribeUnits()
      for (const handle of handles) handle.destroy()
      for (const row of rows) row.destroy()
      card.destroy()
    }
  },
}
