# -*- coding: utf-8 -*-
from PIL import Image, ImageDraw, ImageFont

W, H = 2200, 1520
BG = (11, 18, 25)
BAND = (18, 28, 38)
BAND_LINE = (36, 56, 74)
BOX = (22, 34, 46)
BOX_LINE = (47, 74, 95)
TEXT = (232, 240, 248)
DIM = (159, 179, 200)
TEAL = (76, 194, 255)
GREEN = (110, 231, 183)
AMBER = (255, 209, 102)
PURPLE = (183, 148, 244)

FONT = '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'

def f(size):
    return ImageFont.truetype(FONT, size)

img = Image.new('RGB', (W, H), BG)
d = ImageDraw.Draw(img)

def text_w(s, font):
    b = d.textbbox((0, 0), s, font=font)
    return b[2] - b[0]

def wrap(s, font, max_w):
    lines, cur = [], ''
    for ch in s:
        if ch == '\n':
            lines.append(cur); cur = ''; continue
        if text_w(cur + ch, font) <= max_w:
            cur += ch
        else:
            lines.append(cur); cur = ch
    if cur:
        lines.append(cur)
    return lines

def box(x, y, w, h, title, bullets, title_color=TEAL, fill=BOX, outline=BOX_LINE, title_size=25, body_size=18, pad=16):
    d.rounded_rectangle([x, y, x + w, y + h], radius=14, fill=fill, outline=outline, width=2)
    tf = f(title_size)
    d.text((x + pad, y + 12), title, font=tf, fill=title_color)
    bf = f(body_size)
    cy = y + 16 + title_size + 8
    for b in bullets:
        for line in wrap(b, bf, w - 2 * pad):
            if cy > y + h - body_size - 6:
                break
            d.text((x + pad, cy), line, font=bf, fill=DIM if not b.startswith('•') else TEXT)
            cy += body_size + 7

def band(x, y, w, h, label):
    d.rounded_rectangle([x, y, x + w, y + h], radius=18, fill=BAND, outline=BAND_LINE, width=2)
    d.text((x + 20, y + 12), label, font=f(23), fill=DIM)

def arrow(x1, y1, x2, y2, color=TEAL, width=3, dashed=False, label=None, label_font=None):
    if dashed:
        # draw dashes along the line
        import math
        dx, dy = x2 - x1, y2 - y1
        dist = math.hypot(dx, dy)
        if dist == 0: return
        n = int(dist // 16)
        for i in range(n):
            t0, t1 = i / n, (i + 0.55) / n
            d.line([x1 + dx * t0, y1 + dy * t0, x1 + dx * t1, y1 + dy * t1], fill=color, width=width)
    else:
        d.line([x1, y1, x2, y2], fill=color, width=width)
    import math
    ang = math.atan2(y2 - y1, x2 - x1)
    size = 12
    p1 = (x2 - size * math.cos(ang - 0.4), y2 - size * math.sin(ang - 0.4))
    p2 = (x2 - size * math.cos(ang + 0.4), y2 - size * math.sin(ang + 0.4))
    d.polygon([ (x2, y2), p1, p2 ], fill=color)
    if label:
        lf = label_font or f(16)
        d.text((min(x1, x2) + 8, (y1 + y2) / 2 - 22), label, font=lf, fill=color)

# ── Title ──────────────────────────────────────────────
d.text((70, 32), 'BiO 结构专业 profile（struct）架构', font=f(40), fill=TEXT)
d.text((72, 84), 'UI / HTTP / AI 三个入口共用同一份 ProjectDocument 与派生 IR；求解在内核 worker 中执行', font=f(21), fill=DIM)

# ── Band 1: client UI ─────────────────────────────────
band(60, 130, 2080, 280, '① 客户端（浏览器）· bio-host 外壳 + bio-ui 设计令牌 + bio-i18n')
box(80, 175, 500, 215, '结构工作台面板', [
    '模型树 · 属性 · 底栏表 · 工况树',
    '阶段编辑器 · 编组（构件/连接/节点）',
    '荷载/支座/刚性连接 · 定义库',
    '只读面板 + 命令式编辑（一步撤销）',
], TEAL)
box(600, 175, 380, 215, '3D 视口与显示', [
    '几何 / 选择 / 隐藏显示',
    '变形 · 内力 · 应力云图 · 模态',
    '按组着色 · 自动局部基提示',
    '显示不写文档、不进撤销',
], GREEN)
box(1000, 175, 500, 215, 'AI 助手面板', [
    '流式对话 · 停止 · steer/followup 队列',
    '计划审批（批准前零写入）· 撤销',
    'planner / modeler / reviewer',
    '提案卡 · 参数校验 · 手册按需查阅',
], PURPLE)
box(1520, 175, 600, 215, '文件 / 工作区面板', [
    '工作区树 · 项目保存/打开 · 导入导出',
    'DXF 导入（draft-rs）· DXF 导出',
    'CSV 结果/模型导出',
    '文件页打开 = editable（坏文档可修）',
], AMBER)

# ── Band 2: server ────────────────────────────────────
band(60, 440, 2080, 240, '② 应用宿主（HTTP / SSE）· examples/bio-demo-web')
box(80, 485, 380, 175, '结构编辑 API', [
    '/api/struct/{members,sections,',
    'loads,groups,nodes,links,',
    'restraints,stages,rigid-links}',
    '锁定 422 · 求解中拒绝',
], TEAL, body_size=17)
box(480, 485, 380, 175, '求解 API', [
    '/api/solve · /api/solve/stream',
    '/api/solve/cancel',
    'worker_threads · NDJSON 首行',
    '10 min 超时 · 并发 409',
], GREEN, body_size=17)
box(880, 485, 360, 175, '工具网关', [
    '/api/tools · /api/tools/call',
    '/api/tools/preview',
    '逐次校验工具/参数/能力',
    'confirmed 只来自请求体',
], PURPLE, body_size=17)
box(1260, 485, 400, 175, 'AI 运行时 API', [
    '/api/ai/chat/stream（NDJSON）',
    '/api/ai/session/{id,events,stop,plan}',
    '队列/停止/计划/角色执行器',
    '工具调用 → 工具网关 · → 外部 provider（SSE）',
], PURPLE, body_size=17)
box(1680, 485, 440, 175, '工作区 / 图纸 API', [
    '/api/state · /api/workspace/*',
    '/api/struct/import-dxf · export-dxf',
    '项目保存/打开（v5→v6 迁移）',
    'AI 会话持久化 DATA_DIR',
], AMBER, body_size=17)

# ── Band 3: core ──────────────────────────────────────
band(60, 710, 2080, 300, '③ 结构核心（packages）· 契约 → 存储/派生 → 适配；同一 inputHash 判结果有效性')
box(80, 760, 460, 230, 'StructWorkbench 编排', [
    '模型锁 · 撤销栈 · 结果缓存',
    '阶段化 / 非线性 / 时程入口',
    'adoptRun(inputHash) · 结果过期',
    '唯一“一次只算一个”的互斥点',
], TEAL, body_size=18)
box(560, 760, 400, 230, '契约与校验', [
    'bio-struct-analysis',
    'ProjectDocument / 迁移',
    'validateProjectDocument',
    'validateForAnalysis（分析门禁）',
    'IR 校验（单元/路径组合）',
], GREEN, body_size=18)
box(980, 760, 400, 230, '存储与派生', [
    'bio-struct-model',
    'StructModelStore（命令/撤销）',
    'deriveAnalysisModel：',
    'frame / shell / plate / membrane',
    '/ solid / 阶段 / MPC',
], GREEN, body_size=18)
box(1400, 760, 360, 230, '求解适配', [
    'bio-struct-solver-femrs',
    'IR → wasm 调用',
    '结果/应力/模态/阶段',
    '温度 · 面压力 · 刚接 MPC',
    'solver provenance',
], TEAL, body_size=18)
box(1780, 760, 340, 230, '特化与提取', [
    'multistory：层/体系指标',
    'struct-from-draft：DXF→文档',
    'bio-plugin-struct：提取',
    '只登记能力，不参与派生',
], AMBER, body_size=18)

# ── Band 4: kernels ───────────────────────────────────
band(60, 1040, 2080, 220, '④ 内核与平台基础（Rust→wasm / TypeScript 装配）')
box(80, 1090, 760, 150, 'femrs（Rust / wasm）', [
    'frame3d · shell3/shell4 · plate3/plate4 · membrane3/membrane4 · solid(hex8/tet4/hex8-tl)',
    '静力 · 模态 · 屈曲 · P-Δ · 非线性 · 弧长 · 时程 · 施工阶段（活动集单调增长）',
], GREEN, title_size=23, body_size=18)
box(880, 1090, 540, 150, 'draft-rs（Rust / wasm）', [
    'DXF 读取：LINE/多段线/圆/圆弧/',
    'HATCH/3DFACE/真实 Z/INSUNITS',
    'DXF 写出（P6.4 导出）',
], AMBER, title_size=23, body_size=18)
box(1460, 1090, 660, 150, 'bio-core / bio-sdk / bio-host', [
    'cordis 插件装配 · 能力图 · requires/provides',
    '工具注册表（impact/required/execute）· 插件上下文',
    '设计令牌 / i18n / 设置存储 / 事件总线',
], TEAL, title_size=23, body_size=18)

# ── Band 5: data ──────────────────────────────────────
band(60, 1300, 2080, 180, '⑤ 数据与状态')
box(80, 1340, 460, 120, '工作区文档 ProjectDocument', [
    '构件/截面(框架·面)/材料/荷载/编组/阶段',
    'guid · nextId · FORMAT_VERSION',
], AMBER, title_size=21, body_size=17)
box(560, 1340, 420, 120, '派生 IR 与求解结果', [
    'inputHash 绑定 · 位移/反力/内力/应力',
    '模态/屈曲/阶段结果',
], GREEN, title_size=21, body_size=17)
box(1000, 1340, 440, 120, 'AI 会话', [
    'append-only 事件 · 计划/角色预算',
    'DATA_DIR/ai-sessions · 2MB 裁剪',
], PURPLE, title_size=21, body_size=17)
box(1460, 1340, 660, 120, '事件与撤销', [
    '/api/struct/events（SSE）· document-changed',
    '命令栈撤销 · 锁状态 · 结果过期标记',
], TEAL, title_size=21, body_size=17)

# ── Arrows: UI → server ───────────────────────────────
arrow(330, 390, 270, 485, TEAL, label='编辑/命令')
arrow(790, 390, 650, 485, GREEN, label='重拉几何')
arrow(1250, 390, 1460, 485, PURPLE, label='对话/计划')
arrow(1820, 390, 1900, 485, AMBER, label='文件/导入导出')

# AI runtime ←→ tool gateway (tool calls) dashed
# AI 运行时 -> 工具网关（模型发起的 tool call）
arrow(1260, 540, 1240, 540, PURPLE, dashed=True)

# ── Server → core ─────────────────────────────────────
arrow(270, 660, 310, 760, TEAL, label='edit/solve')
arrow(670, 660, 700, 760, GREEN, label='prepare/derive')
arrow(1240, 660, 1560, 760, PURPLE, dashed=True, label='工具 → 工作台/适配')
arrow(1050, 660, 1180, 760, GREEN, label='读文档')

# ── Core internal ─────────────────────────────────────
arrow(480, 875, 560, 875, TEAL, label='')
arrow(560, 895, 480, 895, TEAL, label='')
arrow(960, 875, 980, 875, GREEN)
arrow(1380, 875, 1400, 875, GREEN)
arrow(1760, 875, 1780, 875, AMBER, dashed=True)

# ── Core → kernels ────────────────────────────────────
arrow(1580, 990, 900, 1090, GREEN, label='IR → wasm')
arrow(1900, 990, 1200, 1090, AMBER, label='DXF bytes')

# ── Kernels → data (results) ──────────────────────────
arrow(760, 1240, 800, 1340, GREEN, dashed=True, label='求解结果')

# Legend
d.line([80, 1495, 140, 1495], fill=TEAL, width=3); d.text((150, 1484), '同步调用/数据流', font=f(17), fill=DIM)
d.line([360, 1495, 420, 1495], fill=PURPLE, width=3); d.text((430, 1484), '异步/事件/工具链', font=f(17), fill=DIM)
d.text((620, 1484), '• 每次求解结果与 inputHash 绑定；文档/结果/迁移/AI 会话均在服务端单进程内保持一致', font=f(17), fill=DIM)

img.save('/home/zhuoju36/software-automation/bio/docs/architecture/struct-profile-architecture.png')
print('saved', img.size)
