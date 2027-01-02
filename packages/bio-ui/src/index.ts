/**
 * `@building-in-one/bio-ui` —— UI 外壳（L5 机制层）。
 *
 * 只提供几样东西：
 *
 *  1. **布局**：功能区（Ribbon）+ 三栏（结构树/画布/属性结果）+ 底部表格 + AI 条
 *     + 状态栏，宽度/高度可拖、可折叠、可持久化；
 *  2. **槽位注册**：插件把面板挂进槽位，外壳负责标签、挂载与卸载；
 *  3. **组合点**：宿主面板声明区域，别的插件往里挂贡献（时序由外壳保证）；
 *  4. **设置页**：齿轮入口在左栏（平台所有），分区可由插件注册。
 *
 * 它**不知道"专业"是什么**——不知道梁、墙、结点、求解器。
 * 3D 视口、结果表、属性编辑器对它而言都只是"面板"。
 *
 * 按 [ADR-0009](../../../docs/adr/0009-ui-shared-components.md)，
 * 共享组件层（`ui-base`）与专业内容层（专业面板）都建立在这层之上。
 */
export * from './types.ts'
export * from './client-plugin.ts'
export * from './client-tools.ts'
export * from './plugin-services.ts'
export * from './layout.ts'
export {
  DOCK_COLLAPSED_HEIGHT,
  DOCK_HEAD_HEIGHT,
  DOCK_MIN_HEIGHT,
  DOCK_STORAGE_KEY,
  DOCK_STYLES,
  DOCK_TAB_WIDTH_LIMITS,
  clampDockHeight,
  clampDockTabWidth,
  createDock,
  createLocalStorageDockStore,
  createMemoryDockStore,
  defaultDockState,
  dockBadgeText,
} from './dock.ts'
export type { CreateDockOptions, DockHandle, DockPersistedState, DockStore } from './dock.ts'
export * from './regions.ts'
export * from './namespace.ts'
export * from './ribbon.ts'
export * from './svg-icon.ts'
export * from './i18n.ts'
export { createShell } from './shell.ts'
export { SHELL_STYLES } from './styles.ts'
export {
  BASE_TOKENS,
  COLOR_TOKEN_NAMES,
  CONTROL_TOKEN_NAMES,
  DURATION_TOKEN_NAMES,
  FONT_TOKEN_NAMES,
  RADIUS_TOKEN_NAMES,
  RESOLVED_THEMES,
  SPACE_TOKEN_NAMES,
  THEME_COLORS,
  designTokens,
  themeCss,
  tokensCss,
} from './tokens.ts'
export type {
  ColorTokenName,
  ControlTokenName,
  DesignTokens,
  DurationTokenName,
  FontTokenName,
  RadiusTokenName,
  ResolvedTheme,
  SpaceTokenName,
  ThemeCssOptions,
} from './tokens.ts'
export {
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  createThemeService,
  createThemeSettingsSection,
  isThemePreference,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
} from './theme.ts'
export type {
  ThemeListener,
  ThemePreference,
  ThemeService,
  ThemeServiceOptions,
  ThemeState,
  ThemeStore,
} from './theme.ts'
export { injectStylesOnce } from './inject-styles.ts'
export type { InjectStylesOptions, StylesDisposer } from './inject-styles.ts'
export { PRIMITIVES_STYLES } from './primitives-styles.ts'
export {
  Button,
  Card,
  Checkbox,
  ColorInput,
  Field,
  FormGrid,
  FormRow,
  IconButton,
  NumberInput,
  SearchBox,
  Section,
  Select,
  Spacer,
  StatusChip,
  Switch,
  TextInput,
  Toolbar,
} from './primitives.ts'
export type {
  ButtonHandle,
  ButtonProps,
  ButtonSize,
  ButtonUpdate,
  ButtonVariant,
  CardHandle,
  CardPadding,
  CardProps,
  CardUpdate,
  CheckboxHandle,
  CheckboxProps,
  CheckboxUpdate,
  ColorInputHandle,
  ColorInputProps,
  ColorInputUpdate,
  FieldHandle,
  FieldProps,
  FieldUpdate,
  FormGridDensity,
  FormGridHandle,
  FormGridProps,
  FormGridUpdate,
  FormRowHandle,
  FormRowProps,
  FormRowUpdate,
  IconButtonHandle,
  IconButtonProps,
  IconButtonUpdate,
  NumberInputHandle,
  NumberInputProps,
  NumberInputUpdate,
  PrimitiveHandle,
  PrimitiveOptions,
  SearchBoxHandle,
  SearchBoxProps,
  SearchBoxUpdate,
  SectionHandle,
  SectionDensity,
  SectionProps,
  SectionUpdate,
  SelectHandle,
  SelectOption,
  SelectProps,
  SelectUpdate,
  SpacerHandle,
  SpacerProps,
  StatusChipHandle,
  StatusChipProps,
  StatusChipUpdate,
  StatusTone,
  SwitchHandle,
  SwitchProps,
  SwitchUpdate,
  TextInputHandle,
  TextInputProps,
  TextInputType,
  TextInputUpdate,
  ToolbarHandle,
  ToolbarProps,
  ToolbarUpdate,
  UiPrimitives,
} from './primitives.ts'
export {
  TOAST_FADE_MS,
  TOAST_HOLD_MS,
  TOAST_MAX_VISIBLE,
  TOAST_POSITIONS,
  TOAST_STYLES,
  TOAST_TONES,
  createToastHost,
  normalizeToastPosition,
  normalizeToastTone,
} from './toast.ts'
export type {
  ToastHost,
  ToastHostOptions,
  ToastItemHandle,
  ToastOptions,
  ToastPosition,
  ToastTimers,
  ToastTone,
} from './toast.ts'
export { DIALOG_SHELL_STYLES, closeAllDialogShells, openDialogShell } from './dialog-shell.ts'
export type {
  DialogShellAction,
  DialogShellHandle,
  DialogShellOptions,
} from './dialog-shell.ts'
export { POPOVER_STYLES, createPopover, hasOpenPopover, placeFloating } from './popover.ts'
export type {
  FloatingPlacement,
  PopoverHandle,
  PopoverOptions,
  PopoverPlacement,
  PopoverRect,
  PopoverSize,
  PopoverViewport,
} from './popover.ts'
export { TOOLTIP_STYLES, attachTooltip } from './tooltip.ts'
export type { TooltipHandle, TooltipOptions } from './tooltip.ts'
export { MENU_STYLES, createMenu } from './menu.ts'
export type { MenuHandle, MenuItem, MenuItemType, MenuOptions } from './menu.ts'
export { LISTBOX_SELECT_STYLES, ListboxSelect, installListboxSelects } from './listbox-select.ts'
export type { ListboxSelectHandle, ListboxSelectOptions } from './listbox-select.ts'
export { DIALOG_LIST_STYLES, DialogListPane } from './dialog-list.ts'
export type {
  DialogListPaneHandle,
  DialogListPaneOptions,
  DialogListPaneProps,
  DialogListPaneUpdate,
} from './dialog-list.ts'
export { EMPTY_STATE_STYLES, EmptyState } from './empty-state.ts'
export type { EmptyStateHandle, EmptyStateProps, EmptyStateUpdate } from './empty-state.ts'
export {
  COLOR_SWATCH_STYLES,
  ColorPalette,
  ColorSwatch,
  createColorPopover,
} from './color-swatch.ts'
export type {
  ColorOption,
  ColorPaletteHandle,
  ColorPaletteProps,
  ColorPaletteUpdate,
  ColorPopoverHandle,
  ColorPopoverOptions,
  ColorSwatchHandle,
  ColorSwatchProps,
  ColorSwatchSize,
  ColorSwatchTone,
  ColorSwatchUpdate,
} from './color-swatch.ts'
export { Tree, canRenameNode, collectExpandableIds } from './tree.ts'
export type {
  TreeHandle,
  TreeNode,
  TreeNodeAction,
  TreeProps,
  TreeSelectionMode,
  TreeUpdate,
} from './tree.ts'
export {
  TABLE_COLUMN_WIDTH_MAX,
  TABLE_COLUMN_WIDTH_MIN,
  TABLE_LAYOUT_SCHEMA_VERSION,
  TABLE_LAYOUT_STORAGE_PREFIX,
  Table,
  clampColumnWidth,
  createMemoryTableLayoutStore,
  normalizeHiddenColumns,
  parsePersistedTableLayout,
  tableLayoutStorageKey,
} from './table.ts'
export type {
  TableAlign,
  TableColumn,
  TableHandle,
  TableLayoutStore,
  TablePersistedLayout,
  TableProps,
  TableSelectionMode,
  TableSort,
  TableSortDirection,
  TableState,
  TableUpdate,
} from './table.ts'
export { CommandDock, commandMessagePresentation } from './command-dock.ts'
export type {
  CommandChip,
  CommandDockHandle,
  CommandDockProps,
  CommandDockUpdate,
  CommandMessage,
  CommandMessageKind,
  CommandPrompt,
  CommandRecallAdapter,
} from './command-dock.ts'
export {
  COMMAND_SERVICE_DEFAULT_TAB_ID,
  createCommandService,
} from './command-service.ts'
export type {
  CommandProviderCancelRequest,
  CommandProviderDock,
  CommandProviderDockSink,
  CommandProviderDockTab,
  CommandService,
  CommandServiceOptions,
  CommandServiceProvider,
} from './command-service.ts'
export {
  PROPERTY_INSPECTOR_CAPABILITIES,
  PropertyInspector,
} from './property-inspector.ts'
export type {
  PropertyGroup,
  PropertyInspectorCapabilities,
  PropertyInspectorFactory,
  PropertyInspectorHandle,
  PropertyInspectorProps,
  PropertyInspectorUpdate,
  PropertyRow,
  PropertyRowAction,
  PropertyRowKind,
  PropertyRowValidate,
  PropertySelectOption,
  PropertySubgroup,
  PropertyValue,
} from './property-inspector.ts'
export { renderConfigForm } from './config-form.ts'
export type { ConfigFormHandle, ConfigFormOptions } from './config-form.ts'
export type { SettingsSectionContext, SettingsUi } from './types.ts'
export {
  DIALOG_DEFAULT_WIDTH,
  DIALOG_MIN_VISIBLE,
  DIALOG_STYLES,
  DIALOG_Z_INDEX,
  clampDialogGeometry,
  closeAllDialogs,
  closeDialog,
  configureDialogs,
  fitDialogGeometry,
  listDialogs,
  openDialog,
  resolveDialogDocument,
} from './dialog.ts'
export type {
  DialogHandle,
  DialogHostOptions,
  DialogInitialFocus,
  DialogOptions,
  DialogResizeTarget,
  DialogSize,
  DialogViewport,
} from './dialog.ts'
export { DIALOG_SIZES } from './dialog.ts'
export {
  MESSAGE_DIALOG_IDS,
  MESSAGE_DIALOG_STYLES,
  alertDialog,
  confirmDialog,
  messageDialogApi,
  promptDialog,
} from './message-dialogs.ts'
export type {
  AlertDialogOptions,
  ConfirmDialogOptions,
  MessageDialogApi,
  MessageTone,
  PromptDialogOptions,
} from './message-dialogs.ts'
