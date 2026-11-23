/**
 * 结构视口面板（主屏槽位）。
 *
 * 这是**插件贡献的面板**：它知道"我有一个 three.js 场景、我要画构件/支座/荷载/
 * 结果"，对外壳一无所知；外壳也只知道它是个面板（ADR-0015）。
 *
 * ## 场景组成
 *
 *  - 主场景：Z 轴向上的透视相机 + OrbitControls（与求解器同一坐标约定，
 *    见 `docs/identity-and-spatial.md`）；环境光 + 主/补两盏方向光；
 *    **跟随当前工作平面（CPlane）**的自适应格网；深色渐变背景。
 *  - 工作平面：世界 XY（可锁到任意楼层标高）/ XZ 立面 / YZ 侧立面。它决定
 *    "视线落在哪个平面上"，也是下一阶段点击绘制与吸附的基准面。网格与平面
 *    由 `workplane.js` 的纯函数算出、这里只做 three 侧包装。
 *  - 第二个小场景：右下角三维坐标轴 gizmo。它是**真三维**（独立的 scene +
 *    正交相机，每帧复制主相机朝向），不是一张固定方向的小图。
 *  - 组：构件 / 板墙 / 未激活幽灵 / 支座 / 荷载 / 标签 / 变形 / 内力旗 / 选中。
 *  - 画布顶部 32px 状态提示条（`prompt.js`）：命令的下一步/已完成步骤/可选项
 *    与取消都在这里，和底部 `✦` AI 条分工（结构化命令 vs 自然语言）。
 *    顶部的 46px 工具条 + 32px 提示条把 HUD 顶到 84px 起。
 *  - 对外命令入口：`viewportCommands`（模块级注册表）。功能区「视图」命令在
 *    `index.js` 里注册，通过它调用当前视口实例，不需要跨包、也不会循环 import。
 *
 * ## 数据从哪里来
 *
 *  - 构件、结点、支座掩码、位移/反力：`/api/state` + `/api/solve`（store）；
 *  - 截面真实尺寸、板/墙角点、荷载样式：`/api/struct/state` 的 `document`
 *    （只读，store 里叫 `document`）。`/api/state` 只有截面**名**，画不出
 *    真实的 300×600 盒子；没有文档时退化为解析截面名并显式提示。
 *
 * ## 结论性的数据缺口
 *
 * 内力图/应力云图需要 `CaseResult.localEndForces`，但当前 `/api/solve`
 * （`examples/bio-demo-web/src/solve.ts` 的 `casesOf`）只序列化位移与反力。
 * 本视口已经实现"端力 → 内力采样 → 三角带旗帜"的完整路径；数据缺失时
 * **显式提示**（不是画假图，也不是静默什么都不画）。解锁条件写在内力渲染处。
 *
 * ## 性能与生命周期
 *
 *  - 只在"需要时"渲染：OrbitControls 交互/阻尼/相机动画/脏标记，空闲不占帧；
 *  - 每类重建各自独立（模型/荷载/结果/选中），拖动变形倍数不会重建模型；
 *  - 重建时释放旧几何/贴图/非共享材质，卸载时 `renderer.dispose()` 并摘监听。
 */
import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'

import { createWarnOnce, displacedPoint, displacementMismatch, rotationAt } from './deformation.js'
import { DISPLAY_MODE_LABELS, buildModelDisplay } from './display.js'
import * as G from './geometry.js'
import * as L from './loads.js'
import { createViewportPanel } from './panel-meta.js'
import { createPromptBar, selectionPromptText } from './prompt.js'
import {
  buildArrowRow,
  buildForceFlag,
  buildLabel,
  buildMemberMesh,
  buildNodalArrow,
  buildPlateMesh,
  buildSupportGroup,
  buildWireCurves,
  buildWireDeformed,
  buildWireMembers,
  buildWireNodes,
  buildWirePlates,
  buildWireSelectionNodes,
  buildWireSupports,
  buildWorkplaneGrid,
  createGizmo,
  createPalette,
  disposeObject,
  gradientTexture,
  paintUtilization,
  planeQuaternion,
  updateWireMemberSelection,
} from './scene.js'
import { store } from './store.js'
import { wirePickThresholds } from './wire.js'
import {
  WORKPLANE_PRESETS,
  floorWorkplane,
  intersectRay,
  pointOnPlane,
  projectToPlane,
  workplaneGridLayout,
} from './workplane.js'

/**
 * 视口命令注册表（模块级）：`index.js` 注册功能区「视图」命令时通过它调用视口能力。
 *
 * ## 为什么是注册表而不是直接导出函数
 *
 * 相机、场景、`applyPreset` / `fitToView` / `cycleWorkplane` 全是 `mount` 闭包里的
 * 局部函数；模块加载时还没有视口实例，导出不了。这里只在 `mount` 时把**当前实例**
 * 的薄包装填进来，卸载时清掉——功能区命令点下去拿到的永远是"当前挂着的视口"，
 * 不会打到已经 dispose 的旧相机上。
 *
 * ## 为什么不会循环 import
 *
 * `index.js` 已经 import 了本文件的 `viewportPanel`；本文件**不 import index.js**，
 * 所以 index.js → prompt.js / view-commands.js / viewport.js 是单向依赖，没有环。
 *
 * 返回值约定：`preset`/`fit` 返回是否真的动了相机（没有模型时 false），
 * `cycleWorkplane` 返回新工作平面的界面名，供提示条回报。
 */
let activeViewportCommands = null

export const viewportCommands = {
  /** @param {number} preset 1 透视 / 2 立面 / 3 平面 */
  preset(preset) {
    return activeViewportCommands?.preset(preset) ?? false
  },
  fit() {
    return activeViewportCommands?.fit() ?? false
  },
  /** @returns {string|null} 新工作平面名；没有视口时 null */
  cycleWorkplane() {
    return activeViewportCommands?.cycleWorkplane() ?? null
  },
  /** 画布顶部提示条实例；视口尚未挂载时为 null。 */
  get prompt() {
    return activeViewportCommands?.prompt ?? null
  },
}

/**
 * 填充注册表；返回的函数只清**自己填的**那一份（面板重挂时新旧实例交替，
 * 旧实例的卸载不能把新实例的命令抹掉）。
 *
 * @param {{preset: Function, fit: Function, cycleWorkplane: Function, prompt: object}} commands
 * @returns {() => void}
 */
function setViewportCommands(commands) {
  activeViewportCommands = commands
  return () => {
    if (activeViewportCommands === commands) activeViewportCommands = null
  }
}

/** 右下角 gizmo 的像素尺寸与边距（与 CSS 图例错开）。 */
const GIZMO_SIZE = 92
const GIZMO_MARGIN = 14

/** 结果视图的显示名。 */
const VIEW_LABEL = {
  deformation: '变形',
  moment: '弯矩 M',
  shear: '剪力 V',
  axial: '轴力 N',
  stress: '应力 / 利用率',
}

/** 结果视图 → 端力分量（与 loads.js 的 VIEW_COMPONENT 保持一致）。 */
const VIEW_COMPONENT = { moment: 'Mz', shear: 'Vy', axial: 'N' }

/** 内力图在截面平面里的偏移方向：Mz 绕局部 z 弯 → 画在局部 y（width）。 */
const COMPONENT_PLANE = { Mz: 'width', My: 'height', Vy: 'width', Vz: 'height', N: 'width' }

const DASH = '—'

function vec3(vector) {
  return new THREE.Vector3(vector[0], vector[1], vector[2])
}

export const viewportPanel = createViewportPanel(function mount(container) {
    // ── DOM 骨架 ─────────────────────────────────────────────
    const wrapper = document.createElement('div')
    wrapper.className = 'bio-viewport'
    wrapper.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#0b1015;'
    container.append(wrapper)

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.domElement.tabIndex = 0
    renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;outline:none;touch-action:none;'
    wrapper.append(renderer.domElement)

    /**
     * 画布工具条。本阶段只放**工作平面**下拉（右侧）；左侧空组留给下一阶段的
     * 绘制工具（选择 / 构件 / 板 / 结点…），这样工具条布局现在就是最终形状，
     * 下一阶段加按钮不会把右侧控件挤走。
     */
    const toolbar = document.createElement('div')
    toolbar.className = 'bio-vtool'
    toolbar.style.cssText =
      'position:absolute;left:10px;right:10px;top:10px;height:30px;display:flex;' +
      'align-items:center;gap:8px;padding:0 8px;border-radius:4px;' +
      'background:rgba(13,18,24,.92);border:1px solid #26313d;color:#9fb0c0;' +
      'font:11px/1.5 ui-sans-serif,system-ui,sans-serif;z-index:15;'
    wrapper.append(toolbar)

    /**
     * 左侧工具组：目前只有「视图 ▾」。分组本身不写死宽度，避免挤占右侧的
     * 工作平面下拉（任务要求两者分列工具条两端）。
     */
    const toolLeft = document.createElement('div')
    toolLeft.className = 'bio-vtool-group'
    toolLeft.style.cssText = 'display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;'

    /**
     * 「视图 ▾」菜单按钮：显示模式与图层开关。
     *
     * 菜单是 HTML 控件（允许叠在画布上），**模型图元**仍然是三维的——
     * 两者不能混：把构件画成 HTML 在三维场景里没有位置。
     */
    const viewButton = document.createElement('button')
    viewButton.type = 'button'
    viewButton.className = 'bio-vtool-view'
    viewButton.textContent = '视图 ▾'
    viewButton.title =
      '视图：显示模式（M 切换 点线/实体）、荷载、信息标签、支座、网格。' +
      '切到实体不改变荷载/标签/支座开关。'
    viewButton.style.cssText =
      'height:22px;padding:0 8px;border:1px solid #26313d;border-radius:3px;' +
      'background:#0d1218;color:#c8d6e2;font:11px ui-sans-serif,system-ui,sans-serif;' +
      'cursor:pointer;outline:none;'
    toolLeft.append(viewButton)
    /** 右侧工具组：工作平面下拉固定在最右（任务要求，与提示条分开）。 */
    const toolRight = document.createElement('div')
    toolRight.className = 'bio-vtool-group'
    toolRight.style.cssText = 'display:flex;align-items:center;gap:6px;flex:0 0 auto;'
    toolbar.append(toolLeft, toolRight)

    /**
     * 画布顶部的 **32px 状态提示条**（工具条 46px 下方）。
     *
     * 位置与高度由视口预留（46 + 32 → HUD 从 84px 起），内容由
     * `prompt.js` 的 `createPromptBar` 填：命令下一步、已完成步骤、可选项、
     * 取消/重试都在这里。`display:none` 只是首帧占位，提示条一创建就接管
     * 成 idle 常驻（用户裁决：无命令时也要有上下文提示，不空着）。
     */
    const promptBar = document.createElement('div')
    promptBar.className = 'bio-vprompt'
    promptBar.style.cssText =
      'position:absolute;left:10px;right:10px;top:46px;height:32px;display:none;' +
      'pointer-events:none;z-index:14;'
    wrapper.append(promptBar)

    /** 状态提示条实例：其余模块通过 `viewportCommands.prompt` 拿到它。 */
    const prompt = createPromptBar(promptBar)
    prompt.idle(selectionPromptText(store.selection))

    /** 顶部的工作平面下拉（右侧工具组）。标签 + 选项拼起来就是任务要的状态：`工作平面：世界 XY（Z = 3.000）`。 */
    const planeLabel = document.createElement('span')
    planeLabel.className = 'bio-vtool-label'
    planeLabel.textContent = '工作平面：'
    planeLabel.style.cssText = 'color:#7d8b9a;white-space:nowrap;'

    const planeSelect = document.createElement('select')
    planeSelect.className = 'bio-vtool-select'
    planeSelect.style.cssText =
      'height:22px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
      'background:#0d1218;color:#d8e2ec;font:11px ui-sans-serif,system-ui,sans-serif;' +
      'outline:none;cursor:pointer;max-width:300px;'
    planeSelect.title =
      '工作平面是会话态（换工作区重置为世界 XY @ 0），不写入 layout store。' +
      '快捷键 W 在 世界 XY → 世界 XZ → 世界 YZ 之间循环（回 XY 时保留当前标高）。'

    /** 「自定义标高…」的行内输入（只在选中该项时显示，避免工具条常驻一个空框）。 */
    const customLabel = document.createElement('label')
    customLabel.className = 'bio-vtool-custom'
    customLabel.style.cssText =
      'display:none;align-items:center;gap:4px;color:#7d8b9a;white-space:nowrap;'
    const customInput = document.createElement('input')
    customInput.type = 'number'
    customInput.step = '0.1'
    customInput.title = '自定义标高（m，世界 XY 平面）'
    customInput.style.cssText =
      'width:72px;height:22px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
      'background:#0d1218;color:#d8e2ec;font:11px ui-sans-serif,system-ui,sans-serif;' +
      'outline:none;font-variant-numeric:tabular-nums;'
    customLabel.append(document.createTextNode('Z ='), customInput, document.createTextNode('m'))
    toolRight.append(planeLabel, planeSelect, customLabel)

    /** 左上角图例（HTML 允许：它是控件/图例，不是模型图元）。 */
    const hud = document.createElement('div')
    hud.style.cssText =
      'position:absolute;left:12px;top:84px;max-width:calc(100% - 32px);' +
      'padding:6px 9px;border-radius:4px;background:rgba(13,18,24,.82);' +
      'border:1px solid #26313d;color:#7d8b9a;font:11px/1.6 ui-sans-serif,system-ui,sans-serif;' +
      'pointer-events:none;white-space:nowrap;'
    wrapper.append(hud)

    /** 左下角问题清单：数据缺失/不支持的显式提示。 */
    const notices = document.createElement('div')
    notices.style.cssText =
      'position:absolute;left:12px;bottom:46px;max-width:min(560px,calc(100% - 150px));' +
      'display:flex;flex-direction:column;gap:4px;pointer-events:none;' +
      'font:11px/1.55 ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(notices)

    /**
     * 左下角落点读数：鼠标所在**工作平面**上的世界坐标（mm）。吸附是下一阶段
     * 的事，这里显示吸附前的原始交点——它同时是"平面到底在哪"的可见证据。
     */
    const cursorReadout = document.createElement('div')
    cursorReadout.className = 'bio-vcursor'
    cursorReadout.title = '工作平面上的世界坐标（mm，吸附前）'
    cursorReadout.style.cssText =
      'position:absolute;left:12px;bottom:12px;display:flex;align-items:baseline;gap:14px;' +
      'padding:5px 9px;border-radius:4px;background:rgba(13,18,24,.9);border:1px solid #26313d;' +
      'color:#7d8b9a;font:11px/1.5 ui-sans-serif,system-ui,sans-serif;' +
      'font-variant-numeric:tabular-nums;pointer-events:none;white-space:nowrap;'
    /** 轴名 → 数值 span；只改 textContent，不为每帧重建 DOM。 */
    const readoutValues = {}
    for (const axis of ['X', 'Y', 'Z']) {
      const group = document.createElement('span')
      group.style.cssText = 'display:inline-flex;align-items:baseline;gap:4px;'
      const label = document.createElement('span')
      label.textContent = axis
      label.style.cssText = 'color:#5f6d7a;'
      const value = document.createElement('span')
      value.textContent = DASH
      value.style.cssText = 'color:#d8e2ec;'
      group.append(label, value)
      cursorReadout.append(group)
      readoutValues[axis] = value
    }
    const readoutHint = document.createElement('span')
    readoutHint.style.cssText = 'color:#c08a45;'
    cursorReadout.append(readoutHint)
    wrapper.append(cursorReadout)

    /** 右下角色标（HTML 图例；模型本身仍是三维）。 */
    const colorbar = document.createElement('div')
    colorbar.style.cssText =
      'position:absolute;right:12px;bottom:120px;width:150px;display:none;' +
      'padding:8px 10px;border-radius:4px;background:rgba(13,18,24,.86);' +
      'border:1px solid #26313d;color:#7d8b9a;font:11px ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(colorbar)

    /** 顶部临时提示（"未实现"之类）。压在工作平面下拉下方，不遮工具条。 */
    const toast = document.createElement('div')
    toast.style.cssText =
      'position:absolute;left:50%;top:84px;transform:translateX(-50%);display:none;' +
      'padding:6px 12px;border-radius:4px;background:rgba(37,29,16,.95);' +
      'border:1px solid #7a5a25;color:#ffd9a0;font:12px ui-sans-serif,system-ui,sans-serif;' +
      'z-index:16;'
    wrapper.append(toast)

    /** 右键上下文菜单（占位：只渲染菜单 + "未实现"提示）。 */
    const menu = document.createElement('div')
    menu.style.cssText =
      'position:absolute;z-index:20;display:none;min-width:158px;padding:4px;' +
      'background:rgba(13,18,24,.97);border:1px solid #33414e;border-radius:5px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.45);font:12px ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(menu)

    /** 「视图 ▾」弹出菜单：勾选项直接改 store，视口按变化范围重建。 */
    const viewMenu = document.createElement('div')
    viewMenu.className = 'bio-vmenu'
    viewMenu.style.cssText =
      'position:absolute;z-index:21;display:none;min-width:180px;max-width:280px;padding:4px;' +
      'background:rgba(13,18,24,.97);border:1px solid #33414e;border-radius:5px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.45);font:12px ui-sans-serif,system-ui,sans-serif;'
    wrapper.append(viewMenu)

    let toastTimer = 0
    const showToast = (text) => {
      toast.textContent = text
      toast.style.display = 'block'
      window.clearTimeout(toastTimer)
      toastTimer = window.setTimeout(() => {
        toast.style.display = 'none'
      }, 2600)
    }

    // ── 渲染器 / 相机 / 控制器 ──────────────────────────────
    const scene = new THREE.Scene()
    const background = gradientTexture('#0d1218', '#0b1015')
    if (background !== null) scene.background = background

    // 平台约定 Z 轴向上；three.js / OrbitControls 默认 Y 向上，必须显式指定。
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500)
    camera.up.set(0, 0, 1)
    camera.position.set(13, -10, 9)

    // Shift+左键临时改成平移：必须在 OrbitControls 读取 mouseButtons 之前设置。
    // 用 window 捕获阶段监听（事件先于 canvas 上的 controls 处理）最稳。
    const mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: null,
    }
    const onWindowPointerDown = (event) => {
      if (event.target !== renderer.domElement) return
      if (event.button === 0 && event.shiftKey) mouseButtons.LEFT = THREE.MOUSE.PAN
    }
    const onWindowPointerUp = () => {
      mouseButtons.LEFT = THREE.MOUSE.ROTATE
    }
    window.addEventListener('pointerdown', onWindowPointerDown, true)
    window.addEventListener('pointerup', onWindowPointerUp, true)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.mouseButtons = mouseButtons
    controls.target.set(3, 0, 2)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.screenSpacePanning = true
    controls.zoomSpeed = 0.9

    // ── 光照：环境光 + 主光 + 补光 ──────────────────────────
    // 半球光沿 Y 轴取"天空/地面"，Z-up 下会把顶面照黑；方向光方向显式按 Z-up 摆。
    scene.add(new THREE.AmbientLight(0xbfd8ff, 0.95))
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.0)
    const fillLight = new THREE.DirectionalLight(0x9ec4e8, 0.7)
    scene.add(keyLight, keyLight.target, fillLight, fillLight.target)

    // ── 组 ─────────────────────────────────────────────────
    const groups = {}
    for (const name of [
      'members',
      'plates',
      'inactive',
      'restraints',
      'loads',
      'labels',
      'deformed',
      'internalForces',
      'selection',
    ]) {
      groups[name] = new THREE.Group()
      scene.add(groups[name])
    }

    /** 工作平面网格：每次重建模型/切平面都换一份（几何与平面尺寸绑定）。 */
    let grid = null
    /** 切平面时的 200 ms 网格过渡；任何重建都会取消它。 */
    let gridTween = null

    const palette = createPalette()
    const gizmo = createGizmo()

    // ── 状态 ───────────────────────────────────────────────
    let disposed = false
    let rafId = 0
    let dirty = true
    let interacting = false
    let tween = null
    let sceneBox = new THREE.Box3(new THREE.Vector3(-5, -5, 0), new THREE.Vector3(5, 5, 4))
    let extent = 6
    let cloudValues = null // { map: Map<number, number>, min, max } 或 null
    let pickables = []
    /**
     * 线框模式的三个批次（构件 / 结点 / 板轮廓）。
     *
     * 它们不是"每构件一个对象"，所以拾取与包围盒都不能再按 `userData.memberId`
     * 找构件；命中顶点下标后经批次里的 `ids` / `segmentIds` 反查。
     */
    let wireObjects = { members: null, nodes: null, plates: null }
    /**
     * 结点坐标索引：id → `coords` 数组。
     *
     * **只存坐标、不存结点对象**（角点、支座锚点这些热路径只要坐标）。
     * 名字写全 `coordsByNodeId` 是为了让"这里拿到的是坐标数组"一眼可见——
     * 变形图曾经把这里当成结点对象去读 `.coords`，于是 `vec3(undefined)`
     * 抛 TypeError（见 `rebuildDeformation` 处的注释）。
     */
    const coordsByNodeId = new Map()
    /** 结点对象索引：id → 派生 IR 的结点（变形图同时需要 `id` 与 `coords`）。 */
    const nodesByNodeId = new Map()
    let docMembers = new Map()
    let plateCornerCache = new Map()
    let loadEntries = []
    const notes = { model: [], loads: [], results: [] }

    /**
     * 同一原因只打一次 warning（去重规则在 `deformation.js` 里，Node 测试可覆盖）。
     * 用户能看到的持久提示在画布左下角的问题清单里。
     */
    const warnOnce = createWarnOnce((message) => console.warn(`[bio-plugin-struct] ${message}`))

    let lastFitGeometry = null

    // ── 工作平面（会话态）────────────────────────────────────
    /** 界面口径（mm）↔ 场景口径（SI 米）的唯一换算比例。 */
    const MM_PER_METRE = 1000
    /**
     * 工作平面是**会话态**：不写 layout store、不进文档。换工作区时在
     * `sync()` 里重置为世界 XY @ 0（任务明确要求，避免切工作区后还锁着
     * 上一个模型 6 m 的楼层）。
     *
     * `zMillimetres` 只在 `axis === 'xy'` 时有意义；XZ / YZ 过世界原点。
     */
    let workplaneState = { axis: 'xy', zMillimetres: 0 }
    /** 模型里出现过的结点标高（mm，升序去重），用于楼层锁定下拉。 */
    let floorLevels = []
    /** 最近一次鼠标位置（NDC）；相机/平面变化时据此重算落点读数。 */
    let lastPointer = null
    /** 上一个工作区 id：换了工作区就把工作平面重置为世界 XY @ 0。 */
    let lastWorkspaceId

    /** 标高显示：界面用 m、三位小数（与任务示例 `Z = 3.000` 一致）。 */
    const formatMetres = (millimetres) => (millimetres / MM_PER_METRE).toFixed(3)

    /** 当前工作平面的显示名（不含前缀"工作平面："）。 */
    const workplaneLabel = () => {
      if (workplaneState.axis === 'xz') return '世界 XZ（立面）'
      if (workplaneState.axis === 'yz') return '世界 YZ（侧立面）'
      return `世界 XY（Z = ${formatMetres(workplaneState.zMillimetres)}）`
    }

    /** 当前工作平面（界面口径 mm）。`floorWorkplane` 只在 xy 时才有实例。 */
    const activeWorkplane = () => {
      if (workplaneState.axis === 'xz') return WORKPLANE_PRESETS.worldXZ
      if (workplaneState.axis === 'yz') return WORKPLANE_PRESETS.worldYZ
      return floorWorkplane(workplaneState.zMillimetres) ?? WORKPLANE_PRESETS.worldXY
    }

    /** 场景口径（米）：只缩放原点；u / v / normal 本来就是单位向量。 */
    const scenePlaneOf = (plane) => ({
      origin: [
        plane.origin[0] / MM_PER_METRE,
        plane.origin[1] / MM_PER_METRE,
        plane.origin[2] / MM_PER_METRE,
      ],
      u: plane.u,
      v: plane.v,
      normal: plane.normal,
    })

    // ── 渲染循环（按需）────────────────────────────────────
    const schedule = () => {
      if (rafId !== 0 || disposed) return
      rafId = requestAnimationFrame(frame)
    }
    const requestRender = () => {
      dirty = true
      schedule()
    }

    const renderGizmo = () => {
      const width = renderer.domElement.clientWidth
      const height = renderer.domElement.clientHeight
      if (width <= 0 || height <= 0) return
      gizmo.follow(camera, controls.target)
      renderer.autoClear = false
      renderer.setScissorTest(true)
      renderer.setViewport(width - GIZMO_SIZE - GIZMO_MARGIN, GIZMO_MARGIN, GIZMO_SIZE, GIZMO_SIZE)
      renderer.setScissor(width - GIZMO_SIZE - GIZMO_MARGIN, GIZMO_MARGIN, GIZMO_SIZE, GIZMO_SIZE)
      renderer.clearDepth()
      renderer.render(gizmo.scene, gizmo.camera)
      renderer.setScissorTest(false)
      renderer.setViewport(0, 0, width, height)
      renderer.autoClear = true
    }

    const stepTween = () => {
      if (tween === null) return false
      const t = Math.min(1, (performance.now() - tween.start) / tween.duration)
      // ease-in-out（200ms 的过渡要能看出"到了"，但不能拖）。
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      camera.position.lerpVectors(tween.fromPosition, tween.toPosition, eased)
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, eased)
      if (t >= 1) tween = null
      return true
    }

    function frame() {
      rafId = 0
      if (disposed) return
      const moved = controls.update()
      const tweening = stepTween()
      const gridMoving = stepGridTween()
      // 相机在动时落点也跟着动：否则旋转过程中读数会停在旧视线的交点上。
      if (lastPointer !== null && (moved || tweening)) updateCursorReadout()
      if (moved || dirty || tweening || gridMoving) {
        renderer.render(scene, camera)
        renderGizmo()
        dirty = false
      }
      if (moved || tweening || gridMoving || interacting) schedule()
    }

    controls.addEventListener('start', () => {
      interacting = true
      schedule()
    })
    controls.addEventListener('end', () => {
      interacting = false
      requestRender()
    })

    /** 相机过渡（120–200ms）：预设视图与 fit 共用。 */
    const animateCamera = (position, target, duration = 200) => {
      tween = {
        start: performance.now(),
        duration,
        fromPosition: camera.position.clone(),
        toPosition: position.clone(),
        fromTarget: controls.target.clone(),
        toTarget: target.clone(),
      }
      requestRender()
    }

    // ── 数据索引 ───────────────────────────────────────────
    const indexNodes = () => {
      coordsByNodeId.clear()
      nodesByNodeId.clear()
      for (const node of store.geometry?.nodes ?? []) {
        if (Array.isArray(node?.coords)) {
          coordsByNodeId.set(node.id, node.coords)
          nodesByNodeId.set(node.id, node)
        }
      }
      docMembers = new Map()
      for (const member of store.document?.members ?? []) {
        if (member !== null && typeof member === 'object' && Number.isFinite(member.id)) {
          docMembers.set(member.id, member)
        }
      }
      plateCornerCache = new Map()
      // 楼层锁定下拉的候选标高：结点 Z 去重（mm 整数，避免 2.9999999 这样的
      // 浮点尾巴把"同一层"拆成两个选项）。模型里没有结点时就是空列表。
      const levels = new Set()
      for (const coords of coordsByNodeId.values()) {
        if (Number.isFinite(coords[2])) levels.add(Math.round(coords[2] * MM_PER_METRE))
      }
      floorLevels = [...levels].sort((left, right) => left - right)
    }

    const docMemberOf = (member) => docMembers.get(member?.id)

    const isPlateMember = (member) => {
      if (member?.type === 'shell4') return true
      const kind = docMemberOf(member)?.kind
      return kind === 'slab' || kind === 'wall'
    }

    /**
     * 板/墙角点：文档的 `corners` 优先（权威），否则用派生的 4 个结点。
     *
     * 缓存键必须带 **elementId**：一块板派生多个 shell 单元时，每个单元的
     * 4 个结点不同；只按构件 id 缓存会让所有单元都拿到第一块的角点。
     * 有文档 `corners` 时整块板只画一次，键里的 elementId 无关紧要。
     */
    const cornersOf = (member) => {
      const id = member?.id
      const cacheKey = `${String(id)}:${String(member?.elementId ?? '')}`
      if (plateCornerCache.has(cacheKey)) return plateCornerCache.get(cacheKey)
      let corners = null
      const documentCorners = docMemberOf(member)?.corners
      if (Array.isArray(documentCorners) && documentCorners.length >= 4) {
        corners = documentCorners.slice(0, 4).map((corner) => [corner[0], corner[1], corner[2]])
      } else if (Array.isArray(member?.nodeIds) && member.nodeIds.length >= 4) {
        const points = member.nodeIds.slice(0, 4).map((nodeId) => coordsByNodeId.get(nodeId))
        if (points.every((point) => Array.isArray(point))) {
          corners = points.map((point) => [point[0], point[1], point[2]])
        }
      }
      plateCornerCache.set(cacheKey, corners)
      return corners
    }

    const sectionSizeOf = (member) => G.sectionSize(member, store.document?.sections)
    // `/api/state` 的构件行不带 `sectionId`（那是文档成员的字段），所以第二个来源
    // 必须经 `docMemberOf` 把单元接回文档，否则 16 块板都会退回默认 0.2 m。
    const thicknessOf = (member) =>
      G.plateThickness(member, store.document?.sections, docMemberOf(member))
    const memberKindOf = (member) => {
      if (isPlateMember(member)) return 'slab'
      const kind = docMemberOf(member)?.kind
      if (typeof kind === 'string') return kind
      // 没有文档时按几何近似：竖向（|Δz| 大于水平长度）当柱，其余当梁。
      // 只是配色/分区用的视觉提示，不参与任何计算。
      if (Array.isArray(member?.from) && Array.isArray(member?.to)) {
        const dz = Math.abs(member.to[2] - member.from[2])
        const horizontal = Math.hypot(member.to[0] - member.from[0], member.to[1] - member.from[1])
        if (dz > horizontal) return 'column'
      }
      return 'beam'
    }

    const baseMaterialFor = (mesh) => {
      if (mesh.userData.plate) return palette.plate
      return mesh.userData.kind === 'column' ? palette.column : palette.beam
    }

    // ── 包围盒 / 相机适配 ──────────────────────────────────
    const selectedMeshes = () => {
      // 线框模式的批次对象没有单一 `memberId`，选中范围另由 `selectionBounds` 算。
      if (store.selection === null || store.displayMode !== 'solid') return []
      return pickables.filter((mesh) => mesh.userData.memberId === store.selection)
    }

    /** 包围盒直接由**已建好的网格**求（板/墙自然包含在内）。 */
    const boundsOf = (meshes) => {
      const box = new THREE.Box3()
      for (const mesh of meshes) box.expandByObject(mesh)
      if (!box.isEmpty()) return box
      // 没有网格时（几何为空/全部坏数据）退化为结点包围盒，避免相机原地不动。
      const nodes = store.geometry?.nodes ?? []
      if (nodes.length === 0) return null
      const fallback = new THREE.Box3()
      for (const node of nodes) {
        if (Array.isArray(node.coords)) fallback.expandByPoint(vec3(node.coords))
      }
      return fallback.isEmpty() ? null : fallback
    }

    /**
     * 把相机贴到包围盒上。
     *
     * @returns {boolean} 真的动了相机才 true——功能区「缩放到全部」据此给
     *   "已缩放到全部 / 没有可缩放的模型"，而不是假装成功。
     */
    const applyFit = (box, animate) => {
      if (box === null) return false
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      const radius = Math.max(sphere.radius, 0.5)
      const distance = G.fitDistance(radius, camera.fov, camera.aspect, 1.2)
      const direction = new THREE.Vector3().subVectors(camera.position, controls.target)
      if (direction.lengthSq() < 1e-9) direction.set(0.75, -0.85, 0.6)
      direction.normalize()
      const position = sphere.center.clone().addScaledVector(direction, distance)
      camera.near = Math.max(0.02, radius * 0.01)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      controls.minDistance = radius * 0.15
      controls.maxDistance = radius * 40
      if (animate) animateCamera(position, sphere.center, 200)
      else {
        camera.position.copy(position)
        controls.target.copy(sphere.center)
        controls.update()
        requestRender()
      }
      return true
    }

    /**
     * 选中对象的包围盒。
     *
     * 线框模式没有"每构件一个对象"，直接从派生 IR 的端点 / 板角点算——
     * 否则双击 / `F` 在选中时会把整个模型当成选中范围（体验上像"缩放到全部"）。
     */
    const selectionBounds = () => {
      if (store.selection === null) return null
      if (store.displayMode === 'solid') {
        const meshes = selectedMeshes()
        return meshes.length > 0 ? boundsOf(meshes) : null
      }
      const member = (store.geometry?.members ?? []).find(
        (item) => item !== null && typeof item === 'object' && item.id === store.selection,
      )
      if (member === undefined) return null
      const box = new THREE.Box3()
      if (isPlateMember(member)) {
        const corners = cornersOf(member)
        if (corners === null) return null
        for (const corner of corners) box.expandByPoint(vec3(corner))
      } else {
        if (!Array.isArray(member.from) || !Array.isArray(member.to)) return null
        box.expandByPoint(vec3(member.from))
        box.expandByPoint(vec3(member.to))
      }
      return box.isEmpty() ? null : box
    }

    /** @returns {boolean} 是否真的调整了相机（见 `applyFit`） */
    const fitToView = (scope = 'all', animate = true) => {
      if (scope === 'selection') {
        // 选中对象不存在时退回全局，避免相机原地不动（与原来行为一致）。
        return applyFit(selectionBounds() ?? boundsOf(pickables), animate)
      }
      return applyFit(boundsOf(pickables), animate)
    }

    /**
     * 相机预设：1 透视 / 2 立面 / 3 平面（与键盘 `1/2/3` 同一实现）。
     *
     * @returns {boolean} 没有可画的几何时 false（功能区据此提示"没有可显示的模型"）
     */
    const applyPreset = (preset) => {
      const box = boundsOf(pickables)
      if (box === null) return false
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      const radius = Math.max(sphere.radius, 0.5)
      const distance = G.fitDistance(radius, camera.fov, camera.aspect, 1.25)
      const directions = {
        1: new THREE.Vector3(0.75, -0.85, 0.6), // 透视（西南等轴）
        2: new THREE.Vector3(0, -1, 0), // 立面 X：沿 +Y 看 XZ 平面
        3: new THREE.Vector3(0, 0, 1), // 平面：俯视（正上方）
      }
      /**
       * 屏幕上方向（`camera.up`）。
       *
       * **俯视必须换一个 up**：世界 Z-up 时相机沿 +Z 看下，`up` 与视线平行会让
       * `lookAt` 退化——three 会给出一个任意的横滚，画面里的模型会斜成 45°（实测）。
       * 平面图约定"屏幕向上 = +Y（北）、向右 = +X"，所以俯视时 `up = +Y`；
       * 立面与透视仍用世界 `+Z` 向上。
       */
      const ups = {
        1: new THREE.Vector3(0, 0, 1),
        2: new THREE.Vector3(0, 0, 1),
        3: new THREE.Vector3(0, 1, 0),
      }
      const direction = directions[preset]
      if (direction === undefined) return false
      const up = ups[preset]
      if (up !== undefined) camera.up.copy(up)
      const position = sphere.center.clone().addScaledVector(direction.normalize(), distance)
      camera.near = Math.max(0.02, radius * 0.01)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      animateCamera(position, sphere.center, 200)
      // 平面/立面预设**同时切工作平面**：这是"在视图里点击编辑"成立的前提。
      // 透视（1）保持当前平面，避免用户刚锁的楼层/立面被一次"转回 3D"重置。
      if (preset === 2) applyWorkplane({ axis: 'xz' })
      else if (preset === 3) applyWorkplane({ axis: 'xy' })
      return true
    }

    // ── 清空 / 释放 ────────────────────────────────────────
    const clearGroup = (group) => {
      if (group === null || group === undefined) return
      for (const child of [...group.children]) {
        group.remove(child)
        disposeObject(child)
      }
    }

    const clearAll = () => {
      for (const group of Object.values(groups)) clearGroup(group)
      clearGrid()
    }

    // ── 云图数据 ───────────────────────────────────────────
    /** 求解结果里的构件级利用率/应力（可选字段，尚无生产方）。 */
    const readCloudValues = () => {
      const caseResult = store.activeCase()
      const raw = caseResult?.memberUtilization ?? caseResult?.utilization
      const map = new Map()
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item === null || typeof item !== 'object') continue
          if (!Number.isFinite(item.memberId) || !Number.isFinite(item.value)) continue
          map.set(item.memberId, item.value)
        }
      } else if (raw !== null && typeof raw === 'object') {
        for (const [key, value] of Object.entries(raw)) {
          const id = Number(key)
          if (Number.isInteger(id) && Number.isFinite(value)) map.set(id, value)
        }
      }
      if (map.size === 0) return null
      let min = Infinity
      let max = -Infinity
      for (const value of map.values()) {
        min = Math.min(min, value)
        max = Math.max(max, value)
      }
      return { map, min, max }
    }

    const cloudWanted = () => store.resultView === 'stress' && readCloudValues() !== null

    const paintCloud = (mesh, memberId) => {
      if (cloudValues === null) return
      const value = cloudValues.map.get(memberId)
      if (value === undefined) return
      paintUtilization(mesh, G.colorScale(value, cloudValues.min, cloudValues.max), palette.cloud)
    }

    // ── 模型重建 ───────────────────────────────────────────
    /** 选中构件的端点结点 id（线框模式给它们上高亮色）。 */
    const selectedNodeIdsOf = (memberId) => {
      if (memberId === null || memberId === undefined) return []
      const member = (store.geometry?.members ?? []).find(
        (item) => item !== null && typeof item === 'object' && item.id === memberId,
      )
      if (member === undefined || isPlateMember(member)) return []
      if (!Array.isArray(member.nodeIds)) return []
      return member.nodeIds.slice(0, 2).filter((nodeId) => Number.isFinite(nodeId))
    }

    /** 选中构件的端点（结点 id + 坐标）：线框模式画更大更亮的点。 */
    const selectedNodeDescriptors = (memberId) => {
      if (memberId === null || memberId === undefined) return []
      const member = (store.geometry?.members ?? []).find(
        (item) => item !== null && typeof item === 'object' && item.id === memberId,
      )
      if (member === undefined || isPlateMember(member)) return []
      const nodes = []
      const ids = Array.isArray(member.nodeIds) ? member.nodeIds.slice(0, 2) : []
      for (const nodeId of ids) {
        const coords = coordsByNodeId.get(nodeId)
        if (Array.isArray(coords)) nodes.push({ id: nodeId, coords })
      }
      // 派生 IR 没有 nodeIds 时退回端点坐标：这里的 id 只用于"整批置亮"。
      if (nodes.length === 0) {
        if (Array.isArray(member.from)) nodes.push({ id: -1, coords: member.from })
        if (Array.isArray(member.to)) nodes.push({ id: -2, coords: member.to })
      }
      return nodes
    }

    /** 线框模式的可拾取 / 可求包围盒对象：只有三个批次。 */
    const wirePickableObjects = () => {
      const objects = []
      if (wireObjects.members !== null) objects.push(wireObjects.members.object)
      if (wireObjects.nodes !== null) objects.push(wireObjects.nodes.object)
      if (wireObjects.plates !== null) objects.push(wireObjects.plates.object)
      return objects
    }

    /**
     * 支座重建：与显示模式、`showSupports` 开关绑定。
     *
     * 从 `rebuildModel` 里拆出来，是因为"勾选显示支座"不该重建 10 万构件的
     * 线框——支座只有几十个对象。
     */
    const rebuildRestraints = () => {
      clearGroup(groups.restraints)
      const geometry = store.geometry
      if (geometry === null || !store.showSupports) return
      const unit = Math.max(0.16, Math.min(1.2, extent * 0.05))
      if (store.displayMode === 'wire') {
        const built = buildWireSupports(
          geometry.restraints ?? [],
          coordsByNodeId,
          unit,
          palette.wireSupport,
        )
        if (built !== null) groups.restraints.add(built)
        return
      }
      for (const restraint of geometry.restraints ?? []) {
        const coords = coordsByNodeId.get(restraint?.node)
        if (!Array.isArray(coords)) continue
        groups.restraints.add(buildSupportGroup(restraint, coords, unit, palette))
      }
    }

    const rebuildModel = ({ fit = false } = {}) => {
      clearGroup(groups.members)
      clearGroup(groups.plates)
      clearGroup(groups.inactive)
      clearGroup(groups.restraints)
      clearGroup(groups.selection)
      pickables = []
      wireObjects = { members: null, nodes: null, plates: null }
      notes.model = []
      cloudValues = cloudWanted() ? readCloudValues() : null

      const geometry = store.geometry
      if (geometry === null) {
        // 切工作区时几何会先变成 null；此时旧网格还停在**上一个模型的平面**上，
        // 留着比没有更误导（用户会以为新模型就在那层）。等新几何到达再重建。
        clearGrid()
        extent = 6
        return
      }

      const inactive = new Set((store.inactiveMemberIds ?? []).map(Number))
      let fallbackSections = 0
      let fallbackThickness = 0
      let invalidMembers = 0

      // 第一遍：算出每个构件画什么（真实截面尺寸/角点）。
      const visuals = []
      const seenPlates = new Set()
      for (const member of geometry.members ?? []) {
        if (member === null || typeof member !== 'object') continue
        if (isPlateMember(member)) {
          // 有文档 `corners` 时，一根板会派生多个 shell 单元——只画一次整块板，
          // 否则同一块板会被重复叠画。没有文档时按单元逐个画（各单元的 4 个
          // 结点正好铺满整块板），不能去重，否则只画出第一块单元。
          const hasDocumentCorners = Array.isArray(docMemberOf(member)?.corners)
          if (hasDocumentCorners && seenPlates.has(member.id)) continue
          if (hasDocumentCorners) seenPlates.add(member.id)
          const corners = cornersOf(member)
          if (corners === null) {
            invalidMembers += 1
            continue
          }
          const thickness = thicknessOf(member)
          if (thickness.source === 'fallback') fallbackThickness += 1
          visuals.push({
            kind: 'plate',
            member,
            corners,
            thickness: thickness.thickness,
            kindName: 'slab',
          })
        } else {
          const size = sectionSizeOf(member)
          if (size.source === 'fallback') fallbackSections += 1
          if (!Array.isArray(member.from) || !Array.isArray(member.to)) {
            invalidMembers += 1
            continue
          }
          visuals.push({ kind: 'member', member, size, kindName: memberKindOf(member) })
        }
      }

      // 第二遍：按显示模式建图元。
      //
      // `wire` 路径只产出三个批次（构件一个 LineSegments、结点一个 Points、
      // 板一个带索引 LineSegments），**一次也不建 BoxGeometry**——10 万构件
      // 能不能打开就取决于这个分支。`solid` 是原来那套实体画法，逐字保留。
      const displayed = buildModelDisplay(
        {
          mode: store.displayMode,
          visuals,
          nodes: (geometry.nodes ?? []).filter(
            (node) => node !== null && typeof node === 'object' && Array.isArray(node.coords),
          ),
          selectedId: store.selection,
          selectedNodeIds: selectedNodeIdsOf(store.selection),
          inactiveIds: inactive,
          cloud: store.displayMode === 'wire' ? cloudValues : null,
        },
        {
          solidMember: (visual) => {
            const built = buildMemberMesh(visual.member, visual.size, palette.beam)
            if (built === null) return null
            const { mesh } = built
            mesh.userData.kind = visual.kindName
            mesh.material = visual.kindName === 'column' ? palette.column : palette.beam
            paintCloud(mesh, visual.member.id)
            return mesh
          },
          solidPlate: (visual) => {
            const mesh = buildPlateMesh(
              visual.corners,
              visual.thickness,
              palette.plate,
              visual.member.id,
            )
            if (mesh === null) return null
            mesh.userData.plate = true
            mesh.userData.kind = 'slab'
            paintCloud(mesh, visual.member.id)
            return mesh
          },
          markInactive: (mesh) => {
            // 施工阶段未激活：半透明幽灵 + 虚线边（不是把构件藏掉）。
            mesh.material = palette.ghost
            addDashedEdges(mesh, groups.inactive)
          },
          wireMembers: (members, options) =>
            buildWireMembers(members, options, palette.wireMember),
          wireNodes: (nodes, options) => buildWireNodes(nodes, options, palette.wireNode),
          wirePlates: (plates, options) =>
            buildWirePlates(plates, options, palette.wirePlate),
        },
      )
      invalidMembers += displayed.skipped

      wireObjects = displayed.wire
      if (displayed.path === 'wire') {
        // 结点挂在 members 组：它和构件一起构成"原构形"，变形视图里应一起隐藏。
        if (displayed.wire.members !== null) groups.members.add(displayed.wire.members.object)
        if (displayed.wire.nodes !== null) groups.members.add(displayed.wire.nodes.object)
        if (displayed.wire.plates !== null) groups.plates.add(displayed.wire.plates.object)
        pickables = wirePickableObjects()
      } else {
        for (const mesh of displayed.memberObjects) {
          groups.members.add(mesh)
          pickables.push(mesh)
        }
        for (const mesh of displayed.plateObjects) {
          groups.plates.add(mesh)
          pickables.push(mesh)
        }
        for (const mesh of displayed.inactiveObjects) groups.inactive.add(mesh)
      }

      // 包围盒：**由已建网格求**，板/墙自然算进去（任务点名的验收点）。
      const box = boundsOf(pickables)
      if (box !== null) {
        sceneBox = box
        const size = box.getSize(new THREE.Vector3())
        extent = Math.max(size.x, size.y, size.z, 1)
      }

      // 支座：实体模式画墩/锥/滚轴/弹簧，线框模式只画极简线标记。
      rebuildRestraints()

      rebuildGrid()
      updateLights()
      updateCameraRange()

      if (fit || lastFitGeometry !== geometry) {
        lastFitGeometry = geometry
        fitToView('all', false)
      }

      // 截面尺寸 / 板厚只在**实体模式**参与绘制：线框模式画的是端点与轮廓，
      // 报"按默认 300×500 显示"会让用户以为线框的粗细代表截面，反而误导。
      if (store.displayMode === 'solid' && fallbackSections > 0) {
        notes.model.push(
          `${fallbackSections} 根构件没有可用的截面尺寸（文档未载入），按默认 300×500 显示`,
        )
      }
      if (store.displayMode === 'solid' && fallbackThickness > 0) {
        notes.model.push(G.fallbackThicknessNote(fallbackThickness))
      }
      if (invalidMembers > 0) {
        notes.model.push(`${invalidMembers} 个构件几何无效，已跳过绘制`)
      }
    }

    /** 幽灵构件的虚线边。`LineDashedMaterial` 必须 computeLineDistances。 */
    function addDashedEdges(mesh, group) {
      const edges = new THREE.EdgesGeometry(mesh.geometry, 20)
      const line = new THREE.LineSegments(edges, palette.ghostEdge)
      line.position.copy(mesh.position)
      line.quaternion.copy(mesh.quaternion)
      line.computeLineDistances()
      group.add(line)
    }

    const clearGrid = () => {
      gridTween = null
      if (grid === null) return
      scene.remove(grid)
      disposeObject(grid)
      grid = null
    }

    /**
     * 按当前工作平面重建网格。
     *
     * 几何建在**局部 XY 平面**（平面原点落在格点 0,0），再用 group 的位置与
     * 四元数摆到工作平面上。于是"平面朝向"与"网格跨度"是两件事：切平面时
     * 只改变换，还能顺手做 200 ms 过渡（见 `stepGridTween`）。
     *
     * @param {{animate?: boolean}} [options]
     */
    function rebuildGrid({ animate = false } = {}) {
      // 关掉网格时连几何都不建：它只是交互参考，不该占内存/显存。
      if (!store.showGrid) {
        clearGrid()
        return
      }
      const plane = scenePlaneOf(activeWorkplane())
      const previous =
        grid === null
          ? null
          : { position: grid.position.clone(), quaternion: grid.quaternion.clone() }
      clearGrid()

      // 平面内跨度：包围盒 8 个角投影过去取最大边，网格才能盖满模型。
      let minA = Infinity
      let maxA = -Infinity
      let minB = Infinity
      let maxB = -Infinity
      for (const x of [sceneBox.min.x, sceneBox.max.x]) {
        for (const y of [sceneBox.min.y, sceneBox.max.y]) {
          for (const z of [sceneBox.min.z, sceneBox.max.z]) {
            const corner = projectToPlane([x, y, z], plane)
            if (corner === undefined) continue
            minA = Math.min(minA, corner.a)
            maxA = Math.max(maxA, corner.a)
            minB = Math.min(minB, corner.b)
            maxB = Math.max(maxB, corner.b)
          }
        }
      }
      const span = Math.max(maxA - minA, maxB - minB, 1)
      // `floorWorkplane` 的 gridSpacing 是界面口径 mm（默认 1000 = 1 m）。
      const spacing = (activeWorkplane().gridSpacing ?? 1000) / MM_PER_METRE
      const layout = workplaneGridLayout(span, spacing)
      const built = buildWorkplaneGrid(layout, palette.workplaneGrid)
      if (built === null) return

      // 网格中心取格距的整数倍：平面原点因此正好落在网格交点上。否则
      // "原点"会偏半格，下一阶段从平面坐标画线时看起来像整体错位。
      const center = sceneBox.getCenter(new THREE.Vector3())
      const projected = projectToPlane([center.x, center.y, center.z], plane)
      const centerA =
        projected === undefined ? 0 : Math.round(projected.a / layout.cell) * layout.cell
      const centerB =
        projected === undefined ? 0 : Math.round(projected.b / layout.cell) * layout.cell
      const target = pointOnPlane(plane, centerA, centerB)
      if (target === undefined) return
      const targetPosition = new THREE.Vector3(target[0], target[1], target[2])
      const targetQuaternion = planeQuaternion(plane)

      grid = built
      if (animate && previous !== null) {
        // 从旧平面的位置/朝向插值到新平面（200 ms，与相机预设同一节奏）。
        built.position.copy(previous.position)
        built.quaternion.copy(previous.quaternion)
        gridTween = {
          start: performance.now(),
          duration: 200,
          fromPosition: previous.position,
          toPosition: targetPosition,
          fromQuaternion: previous.quaternion,
          toQuaternion: targetQuaternion,
        }
      } else {
        built.position.copy(targetPosition)
        built.quaternion.copy(targetQuaternion)
      }
      scene.add(built)
      requestRender()
    }

    /** 网格平面过渡；返回本帧是否还在动（帧循环据此继续调度）。 */
    const stepGridTween = () => {
      if (gridTween === null || grid === null) return false
      const t = Math.min(1, (performance.now() - gridTween.start) / gridTween.duration)
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      grid.position.lerpVectors(gridTween.fromPosition, gridTween.toPosition, eased)
      grid.quaternion.slerpQuaternions(gridTween.fromQuaternion, gridTween.toQuaternion, eased)
      if (t >= 1) gridTween = null
      return true
    }

    // ── 工作平面：下拉 / 快捷键 / 状态显示 ─────────────────
    /** 当前平面在 `<select>` 里的 value；必须与 `rebuildWorkplaneOptions` 生成的集合一致。 */
    const selectedPlaneValue = () => {
      if (workplaneState.axis === 'xz') return 'world:xz'
      if (workplaneState.axis === 'yz') return 'world:yz'
      if (workplaneState.zMillimetres === 0) return 'world:xy'
      if (floorLevels.includes(workplaneState.zMillimetres)) {
        return `floor:${workplaneState.zMillimetres}`
      }
      return `custom:${workplaneState.zMillimetres}`
    }

    const syncWorkplaneUi = () => {
      planeSelect.value = selectedPlaneValue()
      planeSelect.title =
        `当前：工作平面：${workplaneLabel()}（会话态，不写入 layout store）。` +
        '快捷键 W 在 世界 XY → 世界 XZ → 世界 YZ 之间循环（回 XY 时保留当前标高）。'
    }

    /**
     * 重建下拉选项：世界 XY / XZ / YZ + 模型里出现过的标高（楼层锁定）+ 自定义。
     *
     * XY 那一项自带 `Z = 0.000`：标签 + 选项拼起来就是"工作平面：世界 XY
     * （Z = 0.000）"，与楼层锁定的显示格式一致，不会出现"默认状态没有 Z"。
     * 标高从**结点 Z 去重**得到（几何到达后才有）；0 由 XY 项代表，其余
     * 非零标高按 `世界 XY（Z = 3.000）` 列出。
     */
    const rebuildWorkplaneOptions = () => {
      planeSelect.textContent = ''
      const add = (value, text, disabled = false) => {
        const option = document.createElement('option')
        option.value = value
        option.textContent = text
        option.disabled = disabled
        planeSelect.append(option)
      }
      add('world:xy', '世界 XY（Z = 0.000）')
      add('world:xz', '世界 XZ（立面）')
      add('world:yz', '世界 YZ（侧立面）')
      const floors = floorLevels.filter((level) => level !== 0)
      if (floors.length > 0) {
        add('divider:floors', '── 楼层锁定 ──', true)
        for (const level of floors) {
          add(`floor:${level}`, `世界 XY（Z = ${formatMetres(level)}）`)
        }
      }
      // 自定义标高若不在结点标高里，单独补一条，否则 select 显示不出当前状态。
      if (
        workplaneState.axis === 'xy' &&
        workplaneState.zMillimetres !== 0 &&
        !floorLevels.includes(workplaneState.zMillimetres)
      ) {
        add(
          `custom:${workplaneState.zMillimetres}`,
          `世界 XY（Z = ${formatMetres(workplaneState.zMillimetres)}）`,
        )
      }
      add('custom', '自定义标高…')
      syncWorkplaneUi()
    }

    /**
     * 切工作平面。只有真的变了才重建网格——相机预设（2/3）每次都会调用它，
     * 不能因为"又设成同一个平面"就把网格重置一遍。
     *
     * @param {{axis?: 'xy'|'xz'|'yz', zMillimetres?: number}} next 部分状态
     * @param {{animate?: boolean}} [options]
     */
    const applyWorkplane = (next, { animate = true } = {}) => {
      const merged = { ...workplaneState, ...next }
      const changed =
        merged.axis !== workplaneState.axis || merged.zMillimetres !== workplaneState.zMillimetres
      workplaneState = merged
      const value = selectedPlaneValue()
      // 只有当前状态在选项里还不存在（自定义标高）时才重排整个下拉；
      // 平级切换只改 `<select>.value`，不会在用户刚选完时重建 DOM。
      if ([...planeSelect.options].some((option) => option.value === value)) syncWorkplaneUi()
      else rebuildWorkplaneOptions()
      if (!changed) return
      rebuildGrid({ animate })
      updateCursorReadout()
    }

    /**
     * W：世界 XY → 世界 XZ → 世界 YZ → 世界 XY；回 XY 时保留用户锁的标高。
     *
     * @returns {string} 切换后的工作平面界面名（功能区命令用它回报当前平面）
     */
    const cycleWorkplane = () => {
      const order = ['xy', 'xz', 'yz']
      const index = order.indexOf(workplaneState.axis)
      applyWorkplane({ axis: order[(index + 1) % order.length] ?? 'xy' })
      return workplaneLabel()
    }

    let customActive = false
    const beginCustom = () => {
      customActive = true
      customLabel.style.display = 'inline-flex'
      customInput.value = formatMetres(workplaneState.zMillimetres)
      customInput.focus()
      customInput.select()
    }
    const endCustom = (apply) => {
      if (!customActive) return
      customActive = false
      customLabel.style.display = 'none'
      if (!apply) {
        syncWorkplaneUi()
        return
      }
      // `Number('')` 是 0：空输入不能当成"标高 0"，必须显式拒绝。
      const raw = customInput.value.trim()
      const metres = raw === '' ? Number.NaN : Number(raw)
      if (!Number.isFinite(metres)) {
        showToast('自定义标高需要数字（单位 m）')
        syncWorkplaneUi()
        return
      }
      applyWorkplane({ axis: 'xy', zMillimetres: Math.round(metres * MM_PER_METRE) })
    }

    planeSelect.addEventListener('change', () => {
      const value = planeSelect.value
      if (value === 'custom') {
        beginCustom()
        return
      }
      if (value === 'world:xy') applyWorkplane({ axis: 'xy', zMillimetres: 0 })
      else if (value === 'world:xz') applyWorkplane({ axis: 'xz' })
      else if (value === 'world:yz') applyWorkplane({ axis: 'yz' })
      else if (value.startsWith('floor:')) {
        const level = Number(value.slice('floor:'.length))
        if (Number.isFinite(level)) applyWorkplane({ axis: 'xy', zMillimetres: level })
      } else if (value.startsWith('custom:')) {
        const level = Number(value.slice('custom:'.length))
        if (Number.isFinite(level)) applyWorkplane({ axis: 'xy', zMillimetres: level })
      }
      // 坏 value（理论上不会出现）也把显示拉回真实状态，不留假选中。
      syncWorkplaneUi()
      // 选完平面把焦点还给画布：快捷键 W 与相机预设继续可用，不用再点一下。
      canvas.focus({ preventScroll: true })
    })

    customInput.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Enter') {
        event.preventDefault()
        endCustom(true)
        canvas.focus({ preventScroll: true })
      } else if (event.key === 'Escape') {
        event.preventDefault()
        endCustom(false)
        canvas.focus({ preventScroll: true })
      }
    })
    customInput.addEventListener('blur', () => {
      // 点别处等价于确认；Esc 会先把 `customActive` 置 false，不会重复提交。
      if (customActive) endCustom(true)
    })

    // ── 视图菜单（显示模式 / 图层开关）─────────────────────
    /**
     * 菜单行的状态：显示模式是**单选**（点线/实体），其余是复选。
     *
     * 勾选标记不写死：`store` 是唯一事实来源，`syncViewMenu` 在每次打开
     * 与每次 store 变化后刷新——键盘 `M`、设置分区、菜单三条入口必须一致。
     */
    const viewMenuRows = []
    const buildViewMenu = () => {
      viewMenu.textContent = ''
      viewMenuRows.length = 0
      const addRow = (label, active, pick, title) => {
        const row = document.createElement('button')
        row.type = 'button'
        if (typeof title === 'string') row.title = title
        row.style.cssText =
          'display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;' +
          'border:0;border-radius:3px;background:transparent;color:#c8d6e2;' +
          'font:12px ui-sans-serif,system-ui,sans-serif;text-align:left;cursor:pointer;'
        const mark = document.createElement('span')
        mark.style.cssText = 'width:12px;color:#4cc2ff;'
        const text = document.createElement('span')
        text.textContent = label
        row.append(mark, text)
        row.addEventListener('mouseenter', () => {
          row.style.background = '#1d2a35'
        })
        row.addEventListener('mouseleave', () => {
          row.style.background = 'transparent'
        })
        row.addEventListener('click', () => {
          pick()
          // 立即刷一次：即使 store 的同步回调被面板卸载影响，勾选也不滞后。
          syncViewMenu()
        })
        viewMenu.append(row)
        viewMenuRows.push({ row, mark, active })
      }
      const separator = () => {
        const line = document.createElement('div')
        line.style.cssText = 'height:1px;margin:4px 2px;background:#26313d;'
        viewMenu.append(line)
      }

      const modeHint =
        'M 切换显示模式（点线 ⇄ 实体）。切到实体不改变荷载/标签/支座开关。'
      addRow(
        '显示模式：点线（M）',
        () => store.displayMode === 'wire',
        () => store.setDisplayMode('wire'),
        modeHint,
      )
      addRow(
        '显示模式：实体',
        () => store.displayMode === 'solid',
        () => store.setDisplayMode('solid'),
        modeHint,
      )
      separator()
      addRow('显示荷载（集中力 / 均布 / 面荷载）', () => store.showLoads, () =>
        store.setShowLoads(!store.showLoads),
      )
      addRow('显示信息标签（集中力数值等）', () => store.showLabels, () =>
        store.setShowLabels(!store.showLabels),
      )
      addRow('显示支座', () => store.showSupports, () => store.setShowSupports(!store.showSupports))
      addRow('显示工作平面网格', () => store.showGrid, () => store.setShowGrid(!store.showGrid))

      const hint = document.createElement('div')
      hint.textContent = 'M 点线 ⇄ 实体 · W 工作平面 · F 缩放到全部'
      hint.style.cssText = 'padding:4px 8px 2px;color:#5f6d7a;font-size:10px;'
      viewMenu.append(hint)
    }

    const syncViewMenu = () => {
      for (const row of viewMenuRows) row.mark.textContent = row.active() ? '✓' : ' '
    }

    const hideViewMenu = () => {
      viewMenu.style.display = 'none'
    }

    /** 贴着按钮下方弹出：菜单挂在 wrapper 里，坐标要减掉 wrapper 的位置。 */
    const showViewMenu = () => {
      syncViewMenu()
      const wrapperRect = wrapper.getBoundingClientRect()
      const buttonRect = viewButton.getBoundingClientRect()
      viewMenu.style.left = `${buttonRect.left - wrapperRect.left}px`
      viewMenu.style.top = `${buttonRect.bottom - wrapperRect.top + 4}px`
      viewMenu.style.display = 'block'
    }

    viewButton.addEventListener('click', (event) => {
      event.stopPropagation()
      if (viewMenu.style.display === 'block') hideViewMenu()
      else showViewMenu()
    })

    buildViewMenu()

    const updateLights = () => {
      const center = sceneBox.getCenter(new THREE.Vector3())
      const span = Math.max(extent, 1)
      keyLight.position.copy(center).add(new THREE.Vector3(1.0, -1.2, 2.1).multiplyScalar(span))
      keyLight.target.position.copy(center)
      fillLight.position.copy(center).add(new THREE.Vector3(-1.3, 1.0, 0.7).multiplyScalar(span))
      fillLight.target.position.copy(center)
      keyLight.target.updateMatrixWorld()
      fillLight.target.updateMatrixWorld()
    }

    const updateCameraRange = () => {
      const radius = Math.max(extent, 1)
      camera.near = Math.max(0.02, radius * 0.005)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      controls.minDistance = radius * 0.1
      controls.maxDistance = radius * 50
    }

    // ── 荷载重建 ───────────────────────────────────────────
    const rebuildLoads = () => {
      clearGroup(groups.loads)
      clearGroup(groups.labels)
      notes.loads = []
      loadEntries = []

      // 荷载与信息标签是两个开关：只勾"显示信息标签"时仍有标签可看（数值本身
      // 就是信息），所以这里不能再用 `showLoads` 一票否决。
      const showArrows = store.showLoads
      if (!showArrows && !store.showLabels) return
      if (store.document === null) {
        if (store.documentError !== null) {
          notes.loads.push(`荷载不可用：${store.documentError}`)
        } else {
          notes.loads.push('荷载不可用：尚未读取结构工作台文档（/api/struct/state）')
        }
        return
      }

      const expanded = L.expandCaseLoads(store.document, store.caseName)
      loadEntries = expanded.entries
      if (expanded.error !== null) notes.loads.push(expanded.error)
      if (expanded.entries.length === 0) return

      const maxima = L.maxLoadMagnitudes(expanded.entries)
      const maxArrow = Math.max(0.22, extent * 0.09)
      const labelHeight = Math.max(0.12, extent * 0.028)
      const memberById = new Map((store.geometry?.members ?? []).map((item) => [item.id, item]))
      const documentMembers = store.document.members ?? []

      for (const entry of expanded.entries) {
        const load = entry.load
        const scale = entry.factor
        if (load.kind === 'temperature') {
          if (showArrows) notes.loads.push('温度荷载以约束应变参与求解，不绘制箭头')
          continue
        }
        if (load.kind === 'nodal') {
          const point = L.resolveNodalPoint(load, documentMembers)
          if (point === null) {
            notes.loads.push(`结点荷载找不到锚点（构件 #${String(load.member)}）`)
            continue
          }
          const { force, magnitude } = L.nodalForceVector(load.components)
          const label = L.loadLabel(load, scale)
          if (magnitude > 0 && maxima.nodal > 0) {
            const sign = scale >= 0 ? 1 : -1
            const direction = [
              (force[0] / magnitude) * sign,
              (force[1] / magnitude) * sign,
              (force[2] / magnitude) * sign,
            ]
            const length = L.arrowLength(magnitude * Math.abs(scale), maxima.nodal, maxArrow)
            // 尖端贴到锚定构件的截面表面（否则箭头会钻进 300×600 的梁里看不见）。
            const anchorMember = memberById.get(load.member)
            let tip = point
            if (anchorMember !== undefined) {
              const basis = G.memberBasis(anchorMember.from, anchorMember.to, anchorMember.bDir)
              const size = sectionSizeOf(anchorMember)
              const tipOffset =
                Math.abs(
                  direction[0] * basis.width[0] + direction[1] * basis.width[1] + direction[2] * basis.width[2],
                ) *
                  (size.b / 2) +
                Math.abs(
                  direction[0] * basis.height[0] + direction[1] * basis.height[1] + direction[2] * basis.height[2],
                ) *
                  (size.h / 2)
              tip = G.sub(point, G.mul(direction, tipOffset))
            }
            const arrow = buildNodalArrow(tip, direction, length, palette.loadNodal, palette)
            if (arrow !== null) {
              if (showArrows) groups.loads.add(arrow)
              if (label !== null) {
                // 标签贴在箭头尾部（离开结点，不压住构件上的其他标注）。
                addLabel(label, G.sub(tip, G.mul(direction, length)), labelHeight)
              }
            }
          } else if (label !== null) {
            // 纯力矩：没有可画的方向，但数值标签仍要出现。
            addLabel(label, G.add(point, [0, 0, labelHeight]), labelHeight)
          }
          continue
        }
        if (load.kind === 'line') {
          const member = memberById.get(load.member)
          if (member === undefined) {
            notes.loads.push(`线荷载找不到构件 #${String(load.member)}`)
            continue
          }
          const basis = G.memberBasis(member.from, member.to, member.bDir)
          const directionVector = L.memberDirectionVector(load.direction, basis)
          if (directionVector === null) {
            notes.loads.push(`线荷载方向 ${String(load.direction)} 无法在三维里表达，已跳过`)
            continue
          }
          const q = Number.isFinite(load.q) ? load.q : 0
          const magnitude = Math.abs(q * scale)
          if (!(magnitude > 0) || !(maxima.line > 0)) continue
          const sign = q * scale >= 0 ? 1 : -1
          const direction = directionVector.map((value) => value * sign)
          const length = L.arrowLength(magnitude, maxima.line, maxArrow)
          const size = sectionSizeOf(member)
          // 尖端贴到截面表面：只在力的方向上计算截面投影。
          const tipOffset =
            Math.abs(direction[0] * basis.width[0] + direction[1] * basis.width[1] + direction[2] * basis.width[2]) *
              (size.b / 2) +
            Math.abs(direction[0] * basis.height[0] + direction[1] * basis.height[1] + direction[2] * basis.height[2]) *
              (size.h / 2)
          const count = G.clamp(Math.round(basis.length / 0.55), 3, 14)
          const arrows = G.arrowsAlong({
            from: member.from,
            to: member.to,
            dir: direction,
            count,
            length,
            tipOffset,
          })
          if (showArrows) groups.loads.add(buildArrowRow(arrows, palette.loadLine, palette))
          const label = L.loadLabel(load, scale)
          if (label !== null && arrows.length > 0) {
            const middle = arrows[Math.floor(arrows.length / 2)]
            addLabel(label, middle.origin, labelHeight)
          }
          continue
        }
        if (load.kind === 'surface') {
          const member = memberById.get(load.member)
          if (member === undefined) {
            notes.loads.push(`面荷载找不到板/墙 #${String(load.member)}`)
            continue
          }
          const corners = cornersOf(member)
          if (corners === null) {
            notes.loads.push(`面荷载所在构件 #${String(load.member)} 没有四角点，已跳过`)
            continue
          }
          const axes = G.plateAxes(corners)
          if (axes === null) {
            notes.loads.push(`面荷载所在构件 #${String(load.member)} 的角点退化，已跳过`)
            continue
          }
          const directionVector = L.plateDirectionVector(load.direction, axes)
          if (directionVector === null) {
            notes.loads.push(`面荷载方向 ${String(load.direction)} 无法在三维里表达，已跳过`)
            continue
          }
          const q = Number.isFinite(load.q) ? load.q : 0
          const magnitude = Math.abs(q * scale)
          if (!(magnitude > 0) || !(maxima.surface > 0)) continue
          const sign = q * scale >= 0 ? 1 : -1
          const direction = directionVector.map((value) => value * sign)
          const length = L.arrowLength(magnitude, maxima.surface, maxArrow)
          const solid = G.plateSolid(corners, thicknessOf(member).thickness)
          const area = solid?.area ?? 1
          const side = G.clamp(Math.round(Math.sqrt(area) / 0.65), 2, 5)
          const thickness = thicknessOf(member).thickness
          const arrows = G.arrowsOnQuad({
            corners,
            dir: direction,
            rows: side,
            cols: side,
            length,
            thickness,
          })
          if (showArrows) groups.loads.add(buildArrowRow(arrows, palette.loadSurface, palette))
          const label = L.loadLabel(load, scale)
          if (label !== null) {
            const centroid = G.quadPoint(corners, 0.5, 0.5)
            const tail = G.add(centroid, G.mul(axes.e3, thickness / 2 + labelHeight * 1.4))
            addLabel(label, tail, labelHeight)
          }
        }
      }

      // 自重/体积力：默认关（一上来满屏箭头没有信息量）；箭头总开关关掉时
      // 也不画（它是"荷载箭头"的一种），只勾标签时同理。
      if (showArrows && store.showGravity) {
        const selfWeight = L.selfWeightEntries(store.document, store.caseName, documentMembers)
        if (selfWeight.multiplier > 0) {
          const maxWeight = Math.max(...selfWeight.entries.map((item) => item.weight), 0)
          for (const item of selfWeight.entries) {
            const member = memberById.get(item.memberId)
            if (member === undefined || !(maxWeight > 0)) continue
            const size = sectionSizeOf(member)
            const length = L.arrowLength(item.weight, maxWeight, maxArrow * 0.6)
            const tip = G.add(G.lerp(member.from, member.to, 0.5), [0, 0, size.h / 2])
            const arrow = G.forceArrow({ point: tip, dir: [0, 0, -1], length })
            if (arrow === null) continue
            groups.loads.add(buildNodalArrow(tip, [0, 0, -1], length, palette.loadGravity, palette))
          }
          if (selfWeight.entries.some((item) => !item.densityKnown)) {
            notes.loads.push('自重箭头按体积相对长度（材料未给密度，不能读成牛顿值）')
          }
        } else if (selfWeight.error === null) {
          notes.loads.push('当前工况没有自重系数（selfWeightMultiplier），未绘制自重箭头')
        }
      }
    }

    /**
     * 场景内的数值标签（`CanvasTexture` + `Sprite`，真三维位置）。
     *
     * @param {string} text
     * @param {number[]} position 世界坐标（标签中心）
     * @param {number} [worldHeight] 字高（米）
     */
    function addLabel(text, position, worldHeight) {
      // 信息标签（集中力数值等）默认关：用户裁决"不需要显示荷载和其他信息标签"。
      // 坐标轴 gizmo 的字由 `createGizmo` 自己建，不受这个开关影响。
      if (!store.showLabels) return
      if (!Array.isArray(position)) return
      const height = worldHeight ?? Math.max(0.12, extent * 0.026)
      const sprite = buildLabel(text, height)
      if (sprite === null) return
      sprite.position.set(position[0], position[1], position[2])
      groups.labels.add(sprite)
    }

    // ── 结果重建 ───────────────────────────────────────────
    /**
     * 变形图。
     *
     * 两条前置校验，任一失败就**整张不画**并把原因放进画布左下角的问题清单
     * （`notes.results`），而不是抛异常：
     *
     *  1. `displacements.length === nodes.length * dofs`：不等说明 `/api/solve`
     *     的位移与 `/api/state` 的结点不是同一份模型，按下标猜会画出别的模型；
     *  2. 每个结点都能在 `nodesByNodeId` 里找到（`displacedPoint` 自己还会
     *     跳过单点坏数据，并保证同一原因只 warning 一次）。
     *
     * **曾经的真 bug**：这里从 `nodeById` 取结点，而那张表存的是 `coords`
     * 数组本身，于是 `vec3(node.coords)` 收到 `undefined`，在 `vec3` 里抛
     * `TypeError: Cannot read properties of undefined (reading '0')`。
     * 索引现在分成 `coordsByNodeId` / `nodesByNodeId` 两张表，名字写清楚
     * 各自存什么，避免再被当成同一种东西。
     */
    const rebuildDeformation = (caseResult) => {
      const geometry = store.geometry
      const dofs = store.solution?.dofs ?? 6
      const scale = store.scale
      const nodes = geometry?.nodes ?? []
      const mismatch = displacementMismatch(caseResult.displacements, nodes.length, dofs)
      if (mismatch !== null) {
        notes.results.push(`变形图不可用：${mismatch}`)
        warnOnce(mismatch)
        return
      }
      // 线框模式把全部曲线压进一个 LineSegments：10 万根构件逐根建 Line 就是
      // 10 万次 draw call，和"点线模式能打开大模型"直接冲突。
      const wire = store.displayMode === 'wire'
      const polylines = []
      for (const member of geometry?.members ?? []) {
        if (isPlateMember(member)) {
          const corners = cornersOf(member)
          const nodeIds = member.nodeIds ?? []
          if (corners === null || nodeIds.length < 4) continue
          const points = []
          for (let index = 0; index < 4; index += 1) {
            const point = displacedPoint(
              nodesByNodeId.get(nodeIds[index]),
              caseResult.displacements,
              dofs,
              scale,
              warnOnce,
            )
            if (point === undefined) {
              points.length = 0
              break
            }
            points.push(new THREE.Vector3(...point))
          }
          if (points.length !== 4) continue
          if (wire) {
            const loop = points.map((point) => [point.x, point.y, point.z])
            polylines.push([...loop, loop[0]])
            continue
          }
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([...points, points[0].clone()]),
            palette.deformed,
          )
          line.renderOrder = 999
          groups.deformed.add(line)
          continue
        }
        const node0 = nodesByNodeId.get(member.nodeIds?.[0])
        const node1 = nodesByNodeId.get(member.nodeIds?.[1])
        if (node0 === undefined || node1 === undefined) continue
        const p0 = displacedPoint(node0, caseResult.displacements, dofs, scale, warnOnce)
        const p1 = displacedPoint(node1, caseResult.displacements, dofs, scale, warnOnce)
        if (p0 === undefined || p1 === undefined) continue
        const length = new THREE.Vector3(...node0.coords).distanceTo(new THREE.Vector3(...node1.coords))
        const m0 = rotationAt(node0, caseResult.displacements, dofs).map((value) => value * length * scale)
        const m1 = rotationAt(node1, caseResult.displacements, dofs).map((value) => value * length * scale)
        const curvePoints = G.hermiteCurvePoints(p0, p1, m0, m1, 24)
        if (wire) {
          polylines.push(curvePoints)
          continue
        }
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(
            curvePoints.map((point) => new THREE.Vector3(...point)),
          ),
          palette.deformed,
        )
        line.renderOrder = 999
        groups.deformed.add(line)
      }
      if (wire) {
        const batch = buildWireDeformed(polylines, palette.wireDeformed)
        if (batch !== null) groups.deformed.add(batch)
      }
    }

    /** 当前工况里带跨间荷载（线荷载）的构件 id：端力线性插值在它们身上不成立。 */
    const memberIdsWithLineLoads = () => {
      const set = new Set()
      // 荷载开关关掉时 `loadEntries` 是空的，但内力图的线性假设仍要知道
      // "这根构件上有没有跨间线荷载"，所以按需重新展开一次（纯引用展开）。
      let entries = loadEntries
      if (entries.length === 0 && store.document !== null) {
        entries = L.expandCaseLoads(store.document, store.caseName).entries
      }
      for (const entry of entries) {
        if (entry.load?.kind === 'line' && Number.isFinite(entry.load.member)) set.add(entry.load.member)
      }
      return set
    }

    const rebuildInternalForces = (caseResult, component) => {
      notes.results = []
      const localEndForces = caseResult?.localEndForces ?? store.solution?.localEndForces ?? null
      const explicit = Array.isArray(caseResult?.memberForces) ? caseResult.memberForces : null
      const lineLoadMembers = memberIdsWithLineLoads()
      let rendered = 0
      let skippedByLoads = 0
      let firstError = ''
      const maxOffset = Math.max(0.18, extent * 0.12)
      // 线框模式只画曲线、不画三角带填充：旗帜是"面"，会把线框盖住。
      const wire = store.displayMode === 'wire'
      const curves = []

      for (const member of store.geometry?.members ?? []) {
        if (isPlateMember(member)) continue
        let stations = null
        if (explicit !== null) {
          const entry = explicit.find(
            (item) =>
              item !== null &&
              typeof item === 'object' &&
              item.memberId === member.id &&
              (item.component === undefined || item.component === component) &&
              Array.isArray(item.stations),
          )
          if (entry !== undefined) stations = entry.stations
        } else if (localEndForces !== null && Number.isFinite(member.elementId)) {
          if (lineLoadMembers.has(member.id)) {
            skippedByLoads += 1
            continue
          }
          const sampled = L.internalForceSamples(localEndForces, member.elementId, component)
          if (sampled.stations === null) {
            firstError ||= sampled.error
          } else {
            stations = sampled.stations
          }
        }
        if (stations === null) continue
        const basis = G.memberBasis(member.from, member.to, member.bDir)
        const planeDir = basis[COMPONENT_PLANE[component] ?? 'width']
        const flag = G.internalForceFlag({
          from: member.from,
          to: member.to,
          planeDir,
          stations,
          maxOffset,
        })
        if (flag === null) continue
        if (wire) curves.push(flag.curve)
        else groups.internalForces.add(buildForceFlag(flag, palette))
        rendered += 1
      }
      if (wire && curves.length > 0) {
        const batch = buildWireCurves(curves, palette.wireCurve)
        if (batch !== null) groups.internalForces.add(batch)
      }

      if (rendered === 0) {
        if (localEndForces === null && explicit === null) {
          const reason =
            '求解响应不含单元端力：`/api/solve` 只序列化位移/反力。' +
            '视口已实现"端力→内力采样→三角带旗帜"的渲染路径，数据到位即生效；' +
            '需要求解响应提供 `cases[].localEndForces` 或 `cases[].memberForces`。'
          notes.results.push(`${VIEW_LABEL[store.resultView] ?? '内力图'}不可用：${reason}`)
        } else if (skippedByLoads > 0) {
          notes.results.push(
            `${skippedByLoads} 根构件带跨间线荷载：端力线性插值还原不了二次/三次内力分布，已跳过（不画错的直线）`,
          )
        } else if (firstError.length > 0) {
          notes.results.push(`内力图不可用：${firstError}`)
        } else {
          notes.results.push(
            '内力图不可用：结果里没有与构件 id 对应的单元端力（`geometry.members[].elementId` 或端力表为空）。',
          )
        }
      } else {
        notes.results.push(
          `内力图：${rendered} 根构件（${COMPONENT_PLANE[component] === 'width' ? '局部 y' : '局部 z'} 平面，` +
            `${wire ? '点线：仅曲线、无填充带' : '正/负两色填充带'}，最大偏移 ${maxOffset.toFixed(2)} m）`,
        )
        if (skippedByLoads > 0) {
          notes.results.push(`${skippedByLoads} 根构件带跨间线荷载，内力图已跳过`)
        }
      }
    }

    const rebuildResults = () => {
      clearGroup(groups.deformed)
      clearGroup(groups.internalForces)
      notes.results = []
      const caseResult = store.activeCase()

      // 原构形与变形图：默认同时显示；取消"显示原构形"时隐藏实体构件，
      // 只留下琥珀色变形线（与真实软件的"仅显示变形后"一致）。
      updateVisibility()

      if (caseResult !== null && store.resultView === 'deformation') {
        rebuildDeformation(caseResult)
      }
      if (store.resultView === 'moment' || store.resultView === 'shear' || store.resultView === 'axial') {
        const component = VIEW_COMPONENT[store.resultView]
        rebuildInternalForces(caseResult, component)
      }
      if (store.resultView === 'stress') {
        cloudValues = readCloudValues()
        if (cloudValues === null) {
          notes.results.push(
            '应力/利用率云图不可用：求解响应没有 `memberUtilization`。视口已实现顶点着色与色标映射，数据到位即生效。',
          )
        } else {
          notes.results.push(
            `云图：${cloudValues.map.size} 根构件（${cloudValues.min.toFixed(3)} – ${cloudValues.max.toFixed(3)}，` +
              '蓝→绿→黄→红，超界夹紧）',
          )
        }
      }
      renderLegend()
    }

    /** 实体构件/板是否可见：只在"变形视图 + 取消显示原构形 + 有结果"时隐藏。 */
    const updateVisibility = () => {
      const hideOriginal =
        store.resultView === 'deformation' &&
        store.solution !== null &&
        store.activeCase() !== null &&
        !store.showUndeformed
      groups.members.visible = !hideOriginal
      groups.plates.visible = !hideOriginal
    }

    // ── 选中 ───────────────────────────────────────────────
    /**
     * 选中高亮。
     *
     * 线框模式**不重建几何**：构件颜色直接写回同一个 `Float32Array`，
     * 10 万构件也不重新分配 GPU 缓冲。板轮廓数量少，重建一小批（仍是一次
     * draw call）；选中构件的端结点另放一个更亮的小 `Points`。
     */
    const updateWireSelection = () => {
      const selectedId = store.selection
      if (wireObjects.members !== null) {
        updateWireMemberSelection(wireObjects.members, selectedId)
      }
      // 板轮廓：重建（数量 = 板/墙块数，远小于构件数）。
      const plateBatch = wireObjects.plates
      if (plateBatch !== null) {
        groups.plates.remove(plateBatch.object)
        disposeObject(plateBatch.object)
        const rebuilt = buildWirePlates(
          plateBatch.descriptors,
          { ...plateBatch.options, selectedId },
          palette.wirePlate,
        )
        wireObjects.plates = rebuilt
        if (rebuilt !== null) groups.plates.add(rebuilt.object)
        pickables = wirePickableObjects()
      }
      // 选中构件的端点：更大更亮的点（几何只有 ≤2 个顶点）。
      if (selectedId !== null) {
        const nodes = selectedNodeDescriptors(selectedId)
        if (nodes.length > 0) {
          const batch = buildWireSelectionNodes(nodes, palette.wireNodeSelected)
          if (batch !== null) groups.selection.add(batch)
        }
      }
    }

    const updateSelection = () => {
      clearGroup(groups.selection)
      if (store.displayMode === 'wire') {
        updateWireSelection()
        requestRender()
        return
      }
      const cloudActive = cloudValues !== null && store.resultView === 'stress'
      for (const mesh of pickables) {
        if (cloudActive) continue
        const selected = mesh.userData.memberId === store.selection
        mesh.material = selected ? palette.selected : baseMaterialFor(mesh)
      }
      if (store.selection === null) {
        requestRender()
        return
      }
      const meshes = selectedMeshes()
      if (meshes.length === 0) {
        requestRender()
        return
      }
      const handleRadius = G.clamp(extent * 0.012, 0.055, 0.22)
      const handleMaterial = palette.handle
      const addedHandles = new Set()
      for (const mesh of meshes) {
        const edges = new THREE.EdgesGeometry(mesh.geometry, 20)
        const line = new THREE.LineSegments(edges, palette.edge)
        line.position.copy(mesh.position)
        line.quaternion.copy(mesh.quaternion)
        groups.selection.add(line)

        const member = (store.geometry?.members ?? []).find((item) => item.id === store.selection)
        const points = []
        if (member !== undefined) {
          if (isPlateMember(member)) {
            const corners = cornersOf(member)
            if (corners !== null) points.push(...corners)
          } else {
            points.push(member.from, member.to)
          }
        }
        for (const point of points) {
          const key = `${point[0].toFixed(4)},${point[1].toFixed(4)},${point[2].toFixed(4)}`
          if (addedHandles.has(key)) continue
          addedHandles.add(key)
          // 每个抓手各自一份几何：共享几何会在 clearGroup 时被 dispose 多次。
          const handle = new THREE.Mesh(new THREE.SphereGeometry(handleRadius, 14, 12), handleMaterial)
          handle.position.set(point[0], point[1], point[2])
          groups.selection.add(handle)
        }
      }
      requestRender()
    }

    // ── 图例 / 色标 / 提示 ─────────────────────────────────
    const renderLegend = () => {
      hud.textContent = ''
      if (store.geometry === null) {
        hud.textContent = store.status || '正在加载模型…'
        notices.textContent = ''
        colorbar.style.display = 'none'
        return
      }
      const addDot = (color, label) => {
        const dot = document.createElement('span')
        dot.style.cssText =
          `display:inline-block;width:9px;height:9px;border-radius:2px;background:${color};` +
          'margin:0 4px 0 8px;vertical-align:middle;'
        hud.append(dot, document.createTextNode(label))
      }
      addDot('#8fb8d8', '原始构架')
      if (store.solution !== null && store.resultView === 'deformation') {
        addDot('#ffb454', `变形（放大 ${store.scale}×）`)
      }
      const mode = VIEW_LABEL[store.resultView] ?? store.resultView
      const caseName = store.caseName === null ? DASH : store.caseName
      const display = DISPLAY_MODE_LABELS[store.displayMode] ?? '点线'
      hud.append(document.createTextNode(`  ·  显示 ${display}  ·  视图 ${mode}  ·  工况 ${caseName}`))

      // 色标：云图有数据时才显示（HTML 图例允许，模型本身仍是三维）。
      if (store.resultView === 'stress' && cloudValues !== null) {
        const stops = [0, 0.25, 0.5, 0.75, 1]
          .map((t) => {
            const [r, g, b] = G.colorScale(t * (cloudValues.max - cloudValues.min) + cloudValues.min, cloudValues.min, cloudValues.max)
            return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`
          })
          .join(',')
        colorbar.innerHTML =
          '<div style="display:flex;justify-content:space-between;margin-bottom:5px">' +
          '<span>利用率 / 应力</span><span style="color:#d8e2ec">云图</span></div>' +
          `<div style="height:9px;border-radius:2px;background:linear-gradient(90deg,${stops})"></div>` +
          `<div style="display:flex;justify-content:space-between;margin-top:4px;font-size:10px">` +
          `<span>${cloudValues.min.toFixed(3)}</span><span>${cloudValues.max.toFixed(3)}</span></div>`
        colorbar.style.display = 'block'
      } else {
        colorbar.style.display = 'none'
      }
    }

    const renderNotes = () => {
      notices.textContent = ''
      const lines = []
      if (store.documentError !== null && store.showLoads) lines.push(`荷载/截面数据：${store.documentError}`)
      for (const line of notes.model) lines.push(line)
      for (const line of notes.loads) lines.push(line)
      for (const line of notes.results) lines.push(line)
      // 最多显示 4 条：多了会盖住模型，完整信息在控制台/报告里。
      for (const line of lines.slice(0, 4)) {
        const item = document.createElement('div')
        item.textContent = `⚠ ${line}`
        item.style.cssText =
          'padding:4px 8px;border-radius:3px;background:rgba(38,29,16,.85);border:1px solid #5c4721;color:#e6c98f;'
        notices.append(item)
      }
    }

    // ── 交互：拾取 ─────────────────────────────────────────
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const canvas = renderer.domElement

    /**
     * 线框模式拾取。
     *
     * 顺序是**结点 → 构件 → 板轮廓**：结点是 5px 的小点，点中它比点中一条
     * 线更难，所以 `Points` 阈值（9px）比 `Line`（6px）大；点中结点时选
     * **连在它上面的构件**（store 的选中量是构件 id，结点没有独立选中态）。
     *
     * 阈值必须按屏幕像素折算成世界单位：`Raycaster` 的 threshold 是常量
     * 世界长度，不折算的话远处点不中、近处整片都能点中。
     */
    const pickWire = () => {
      // 未激活构件（施工阶段幽灵）在实体模式不可拾取，线框模式也必须一致：
      // 点到一根压暗的线不该选中它。
      const inactive = new Set((store.inactiveMemberIds ?? []).map(Number))
      const thresholds = wirePickThresholds({
        distance: camera.position.distanceTo(controls.target),
        fovDeg: camera.fov,
        viewportHeightPixels: canvas.clientHeight,
      })
      raycaster.params.Line.threshold = thresholds.line
      raycaster.params.Points.threshold = thresholds.node

      if (wireObjects.nodes !== null) {
        const hits = raycaster.intersectObject(wireObjects.nodes.object, false)
        if (hits.length > 0) {
          const memberId = memberAtNode(wireObjects.nodes.ids[hits[0].index], inactive)
          if (memberId !== null) return memberId
        }
      }
      if (wireObjects.members !== null) {
        const hits = raycaster.intersectObject(wireObjects.members.object, false)
        if (hits.length > 0) {
          // 非索引 LineSegments：命中下标是顶点下标，第 i 段 = 顶点 2i、2i+1。
          const id = wireObjects.members.ids[Math.floor(hits[0].index / 2)]
          if (Number.isFinite(id) && id > 0 && !inactive.has(id)) return id
        }
      }
      if (wireObjects.plates !== null) {
        const hits = raycaster.intersectObject(wireObjects.plates.object, false)
        if (hits.length > 0) {
          // 索引几何：命中下标是索引数组位置，每段 2 个索引。
          const id = wireObjects.plates.segmentIds[Math.floor(hits[0].index / 2)]
          if (Number.isFinite(id) && id > 0 && !inactive.has(id)) return id
        }
      }
      return null
    }

    /**
     * 结点 → 连在它上面的构件。
     *
     * 一个结点连多根构件时选**射线离它最近**的那根：用户点的是结点，
     * 想要的是鼠标下方、从结点伸出去的那根，而不是碰巧穿过结点的别的线。
     */
    const memberAtNode = (nodeId, inactive) => {
      if (!Number.isFinite(nodeId) || nodeId <= 0) return null
      const incident = (store.geometry?.members ?? []).filter(
        (member) =>
          member !== null &&
          typeof member === 'object' &&
          !isPlateMember(member) &&
          !inactive.has(member.id) &&
          Array.isArray(member.nodeIds) &&
          member.nodeIds.includes(nodeId),
      )
      if (incident.length === 0) return null
      if (incident.length === 1) return incident[0].id
      let best = null
      let bestDistance = Infinity
      for (const member of incident) {
        if (!Array.isArray(member.from) || !Array.isArray(member.to)) continue
        const distanceSq = raycaster.ray.distanceSqToSegment(vec3(member.from), vec3(member.to))
        if (distanceSq < bestDistance) {
          bestDistance = distanceSq
          best = member.id
        }
      }
      return best
    }

    const pickAt = (event) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      if (store.displayMode === 'wire') return pickWire()
      const visiblePickables = pickables.filter(
        (mesh) => mesh.visible && (mesh.parent === null || mesh.parent.visible),
      )
      const hits = raycaster.intersectObjects(visiblePickables, false)
      return hits.length > 0 ? hits[0].object.userData.memberId ?? null : null
    }

    // ── 交互：工作平面落点读数（本阶段只显示，不绘制）──────────
    /** NDC → 工作平面上的世界点（场景米）；视线与平面平行时返回 undefined。 */
    const rayHitOnPlane = (ndc, plane) => {
      raycaster.setFromCamera(ndc, camera)
      const hit = intersectRay(
        [raycaster.ray.origin.x, raycaster.ray.origin.y, raycaster.ray.origin.z],
        [raycaster.ray.direction.x, raycaster.ray.direction.y, raycaster.ray.direction.z],
        plane,
      )
      return hit?.point
    }

    /**
     * **下一阶段（绘制 + 吸附）直接复用的接口**：当前鼠标位置在活动工作平面
     * 上的世界点，单位 mm（界面口径，与文档层 SI 米的换算在调用处做）。
     *
     * 现在只喂给左下角读数；下一阶段把"移动"换成"按下"就能拿到落点。
     *
     * @returns {number[]|undefined}
     */
    const pointerOnPlane = () => {
      if (lastPointer === null) return undefined
      const point = rayHitOnPlane(lastPointer, scenePlaneOf(activeWorkplane()))
      if (point === undefined) return undefined
      return [
        point[0] * MM_PER_METRE,
        point[1] * MM_PER_METRE,
        point[2] * MM_PER_METRE,
      ]
    }

    /**
     * 左下角落点读数：把鼠标位置还原成射线，与**当前工作平面**求交。
     *
     * 显示的是**吸附前**的世界坐标（mm，保留 0.1 mm）；吸附与点击画构件
     * 是下一阶段。没有交点时给 `—` 和一条可操作提示——Rhino 里 CPlane
     * 侧对视线时用户看到的也是这个状态。
     */
    const updateCursorReadout = () => {
      const point = pointerOnPlane()
      if (point === undefined) {
        for (const axis of ['X', 'Y', 'Z']) readoutValues[axis].textContent = DASH
        readoutHint.textContent = lastPointer === null ? '' : '视线与工作平面平行，旋转视角'
        return
      }
      readoutHint.textContent = ''
      const axes = ['X', 'Y', 'Z']
      for (let index = 0; index < axes.length; index += 1) {
        // 0.1 mm 精度足够表达"吸附前"的连续值，又不会让读数一直抖小数。
        const millimetres = Math.round(point[index] * 10) / 10
        readoutValues[axes[index]].textContent = String(
          Object.is(millimetres, -0) ? 0 : millimetres,
        )
      }
    }

    const updatePointer = (event) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      )
      lastPointer = pointer.clone()
      return true
    }
    const onPointerMove = (event) => {
      if (!updatePointer(event)) return
      updateCursorReadout()
    }
    const onPointerLeave = () => {
      lastPointer = null
      updateCursorReadout()
    }

    let pointerDown = null
    const onPointerDown = (event) => {
      canvas.focus({ preventScroll: true })
      hideMenu()
      pointerDown = { x: event.clientX, y: event.clientY, button: event.button }
      requestRender()
    }
    const onPointerUp = (event) => {
      if (pointerDown === null) return
      const start = pointerDown
      pointerDown = null
      if (start.button !== 0) return
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
      const id = pickAt(event)
      if (id === null) store.select(null)
      else store.select({ kind: 'member', id })
    }
    const onDoubleClick = (event) => {
      const id = pickAt(event)
      if (id !== null) store.select({ kind: 'member', id })
      fitToView(id !== null || store.selection !== null ? 'selection' : 'all', true)
    }

    // ── 交互：右键菜单 ─────────────────────────────────────
    const hideMenu = () => {
      menu.style.display = 'none'
    }
    const menuItems = [
      { label: '加荷载…', action: '加荷载' },
      { label: '释放约束…', action: '释放约束' },
      { label: '删除构件', action: '删除构件' },
    ]
    for (const item of menuItems) {
      const button = document.createElement('div')
      button.textContent = item.label
      button.style.cssText = 'padding:7px 10px;border-radius:3px;color:#c8d6e2;cursor:default;'
      button.addEventListener('mouseenter', () => {
        button.style.background = '#1d2a35'
      })
      button.addEventListener('mouseleave', () => {
        button.style.background = 'transparent'
      })
      button.addEventListener('click', () => {
        hideMenu()
        showToast(`「${item.action}」尚未实现（本任务只渲染菜单与占位提示）`)
      })
      menu.append(button)
    }
    const onContextMenu = (event) => {
      event.preventDefault()
      const rect = wrapper.getBoundingClientRect()
      const x = G.clamp(event.clientX - rect.left, 4, Math.max(4, rect.width - 172))
      const y = G.clamp(event.clientY - rect.top, 4, Math.max(4, rect.height - 120))
      menu.style.left = `${x}px`
      menu.style.top = `${y}px`
      menu.style.display = 'block'
    }
    const onWindowPointerDownHide = (event) => {
      if (!menu.contains(event.target)) hideMenu()
      // 「视图 ▾」同样点外面收起；但点按钮本身要交给它自己的 click 处理
      // （pointerdown 先于 click，这里不能把按钮的 click 吃掉）。
      if (!viewMenu.contains(event.target) && event.target !== viewButton) hideViewMenu()
    }

    // ── 交互：键盘 ─────────────────────────────────────────
    // 本阶段**没有**给工作平面加 T / F / R 单键：`F` 已经是"缩放到全部"
    // （既有习惯优先），单字母键留给下一阶段的绘制工具。工作平面只给一个
    // 无冲突的加速器 `W`（Workplane）循环，与工具条 tooltip 一致。
    const onKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      // M：点线 ⇄ 实体。放在 W/F/1/2/3 之前，且不占用它们的键位。
      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault()
        store.toggleDisplayMode()
        return
      }
      if (event.key === 'w' || event.key === 'W') {
        event.preventDefault()
        cycleWorkplane()
        return
      }
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        fitToView('all', true)
        return
      }
      if (event.key === '1' || event.key === '2' || event.key === '3') {
        event.preventDefault()
        applyPreset(Number(event.key))
        return
      }
      if (event.key === 'Escape') {
        hideMenu()
        hideViewMenu()
        store.select(null)
      }
    }

    // ── 尺寸 ───────────────────────────────────────────────
    const resize = () => {
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      requestRender()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(wrapper)
    window.addEventListener('resize', resize)

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('dblclick', onDoubleClick)
    canvas.addEventListener('contextmenu', onContextMenu)
    /**
     * 键盘绑在 **window** 上而不是 canvas 上。
     *
     * 绑 canvas 的前提是"画布已聚焦"——但用鼠标点一下画布并不会稳定地给它焦点
     * （实测 `activeElement` 仍是 `BODY`，`1/2/3`、`F`、`W` 全都不响应）。
     * 改成 window 监听后，只要焦点不在输入框里就生效。
     */
    const onKeyDownWindow = (event) => {
      // 面板被卸载/替换后，这个闭包可能还挂在 window 上（外壳重挂时不一定
      // 调 dispose）。画布已摘出文档就说明是旧实例，直接忽略，避免它去改
      // 一个已经不在屏幕上的相机。
      if (!canvas.isConnected) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return
        }
      }
      onKeyDown(event)
    }
    window.addEventListener('keydown', onKeyDownWindow)
    window.addEventListener('pointerdown', onWindowPointerDownHide, true)

    // 工作平面初始状态：世界 XY @ 0。几何到达后 `sync()` 会补上楼层选项
    // （楼层从结点 Z 去重）；这里先渲染一份，避免工具条空着。
    rebuildWorkplaneOptions()
    updateCursorReadout()

    resize()
    // 首帧先给一个"看得到东西"的相机；几何到达后会 fit。
    controls.update()
    requestRender()

    // ── 数据订阅（按变化范围最小重建）──────────────────────
    let last = {
      geometry: undefined,
      document: undefined,
      solution: undefined,
      caseName: undefined,
      scale: undefined,
      selection: undefined,
      showUndeformed: undefined,
      showLoads: undefined,
      showGravity: undefined,
      resultView: undefined,
      inactive: '',
      cloud: false,
    }

    const sync = () => {
      if (disposed) return
      const cloud = cloudWanted()
      const geometryChanged = store.geometry !== last.geometry
      const documentChanged = store.document !== last.document
      // 工作平面是会话态：换工作区必须回到世界 XY @ 0，不能沿用上一个模型
      // 锁定的楼层（那层在新模型里可能根本不存在）。
      const workspaceChanged = store.workspaceId !== lastWorkspaceId
      lastWorkspaceId = store.workspaceId
      if (workspaceChanged) workplaneState = { axis: 'xy', zMillimetres: 0 }
      const inactiveKey = (store.inactiveMemberIds ?? []).join(',')
      const inactiveChanged = inactiveKey !== last.inactive
      const solutionChanged = store.solution !== last.solution
      const caseChanged = store.caseName !== last.caseName
      const scaleChanged = store.scale !== last.scale
      const viewChanged = store.resultView !== last.resultView
      const selectionChanged = store.selection !== last.selection
      const loadsToggle = store.showLoads !== last.showLoads
      const gravityToggle = store.showGravity !== last.showGravity
      const ghostToggle = store.showUndeformed !== last.showUndeformed
      const modeChanged = store.displayMode !== last.displayMode
      const labelsToggle = store.showLabels !== last.showLabels
      const supportsToggle = store.showSupports !== last.showSupports
      const gridToggle = store.showGrid !== last.showGrid
      const cloudChanged = cloud !== last.cloud

      last = {
        geometry: store.geometry,
        document: store.document,
        solution: store.solution,
        caseName: store.caseName,
        scale: store.scale,
        selection: store.selection,
        showUndeformed: store.showUndeformed,
        showLoads: store.showLoads,
        showGravity: store.showGravity,
        displayMode: store.displayMode,
        showLabels: store.showLabels,
        showSupports: store.showSupports,
        showGrid: store.showGrid,
        resultView: store.resultView,
        inactive: inactiveKey,
        cloud,
      }

      // 云图颜色是**烘焙进几何**的：换了工况/结果而仍处于应力视图时，
      // 必须重建模型才能换色（否则还是上一工况的颜色）。
      const needsCloudRepaint = cloud && (solutionChanged || caseChanged)
      //
      // 单个渲染器异常不许拖垮 store：`store.emit` 已经有 per-subscriber 的
      // try/catch，但异常一旦从 `sync` 里逃出去，本帧剩下的
      // `renderNotes`/`requestRender` 就不执行，视口会停在半更新状态（旧变形
      // 图还挂在场景里、连提示都不刷新）。所以在**viewport 内部**兜住：
      // 把异常变成画布角落的一条提示，本次重建的其余部分照常收尾。
      try {
        if (
          geometryChanged ||
          documentChanged ||
          workspaceChanged ||
          inactiveChanged ||
          cloudChanged ||
          needsCloudRepaint ||
          modeChanged
        ) {
          // 文档与几何是**两条异步到达的数据**（`/api/state` 先到、求解后的
          // `/api/struct/state` 后到）。文档晚到时必须重建 docMembers，否则
          // `docMemberOf()` 永远查不到板构件，板厚/角点都退回默认——这正是
          // "16 块板按 0.2 m 显示"的直接原因。
          if (geometryChanged || documentChanged) {
            indexNodes()
            // 楼层锁定下拉的候选来自结点 Z；几何/文档一到就刷新。
            rebuildWorkplaneOptions()
          } else if (workspaceChanged) {
            rebuildWorkplaneOptions()
          }
          rebuildModel()
          rebuildLoads()
          rebuildResults()
          updateSelection()
        } else {
          if (solutionChanged || caseChanged || scaleChanged || viewChanged) rebuildResults()
          if (solutionChanged || caseChanged || loadsToggle || gravityToggle || labelsToggle)
            rebuildLoads()
          // 支座/网格不重建模型：勾一下开关不该重算 10 万构件的线框几何。
          if (supportsToggle) rebuildRestraints()
          if (gridToggle) rebuildGrid()
          if (selectionChanged) updateSelection()
          if (ghostToggle) updateVisibility()
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        notes.results.push(`视口重建失败：${message}（其余面板不受影响，数据变化时会重试）`)
        warnOnce(`视口重建异常：${message}`)
      }
      syncViewMenu()
      renderLegend()
      renderNotes()
      requestRender()
    }

    // 把当前实例的命令入口交给功能区（见文件顶部的 `viewportCommands`）。
    // 必须在 `sync()` 之前填好：首帧之后就可能有人点功能区命令。
    const detachViewportCommands = setViewportCommands({
      preset: (preset) => applyPreset(preset),
      fit: () => fitToView('all', true),
      cycleWorkplane: () => cycleWorkplane(),
      prompt,
    })

    const unsubscribe = store.subscribe(sync)
    sync()

    return () => {
      disposed = true
      // 先摘命令入口：之后功能区命令拿到的 prompt 为 null，会退回 toast，
      // 而不是继续操作一个正在销毁的相机/提示条。
      detachViewportCommands()
      prompt.destroy()
      if (rafId !== 0) cancelAnimationFrame(rafId)
      observer.disconnect()
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointerdown', onWindowPointerDown, true)
      window.removeEventListener('pointerup', onWindowPointerUp, true)
      window.removeEventListener('pointerdown', onWindowPointerDownHide, true)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('dblclick', onDoubleClick)
      canvas.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKeyDownWindow)
      window.clearTimeout(toastTimer)
      gridTween = null
      lastPointer = null
      unsubscribe()
      controls.dispose()
      clearAll()
      palette.dispose()
      gizmo.dispose()
      if (background !== null) background.dispose()
      renderer.dispose()
      // `dispose()` 只释放 GPU 资源，**不释放 WebGL 上下文**：浏览器每页有
      // 上下文数量上限（常见 16 个），反复切工作区/重挂面板时上下文会累积，
      // 到顶后浏览器丢弃最老的上下文——表现为画布突然变白、控制台
      // `Too many active WebGL contexts`。显式丢失上下文才会真正回收。
      renderer.forceContextLoss()
      renderer.domElement.remove()
      wrapper.remove()
    }
})
