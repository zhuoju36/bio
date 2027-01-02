/**
 * 服务端下发的设置文案（插件配置、插件名称/说明、套件名称/说明及少量
 * 可操作的接口错误）在中英文之间的本地化。
 *
 * 服务端的 `ConfigDescribe` 里 label / description 只有中文原文（平台侧
 * 配置由各插件自己声明，不在本仓库的 UI 文件里）。前端不能改服务端，就按
 * “中文原文 → 英文”查表：命中时走 `t()` 取当前 locale，未命中时**回退原值**，
 * 这样新插件或新字段上线时界面至少还能显示原文，不会变成 key 或空白。
 *
 * 用当前默认 profile 的 `GET /api/settings` 输出生成/核对；新增插件配置时
 * 把新的 label / description / option label 原文补到 `CONFIG_TEXT_EN` 即可。
 */
import { registerCatalog, t } from '@building-in-one/bio-i18n'

/** 词条 key 前缀：避免中文原文直接当全局 key 与其它 catalog 相撞。 */
const KEY_PREFIX = 'settings-config-text:'

/** 中文原文 → 自然英文。只列含中文的原文；已经是英文/技术名的值无需列入。 */
export const CONFIG_TEXT_EN = {
  "AI 助手": "AI Assistant",
  "用对话驱动图纸编辑。需要 OpenAI 兼容接口与一个 API Key。": "Edit drawings through conversation. Requires an OpenAI-compatible endpoint and an API Key.",
  "服务商": "Provider",
  "决定下面接口地址 / 模型 / 密钥环境变量的默认值；custom 为自定义 OpenAI 兼容服务，接口地址必须显式填写。显式填写下面字段则覆盖预设。": "Sets the defaults for the endpoint / model / key environment variables below; custom is a user-defined OpenAI-compatible service, and its endpoint must be entered explicitly. Filling in the fields below overrides the preset.",
  "接口地址": "API endpoint",
  "留空 = 按所选服务商的内置 OpenAI 兼容端点（DeepSeek / Kimi / 通义千问 / 智谱 / MiniMax / 小米 / 蚂蚁百灵 / OpenAI / Anthropic / Google）。Anthropic 与 Google 使用官方 OpenAI 兼容层。选择 custom 时必须填自定义根地址（如 https://example.com/v1）。只接受 https://；默认拒绝私网 / 回环 / 元数据地址。本地开发用 http://127.0.0.1 时需 由部署方启用本地地址访问。换成非预设主机时必须重新填写 API Key（不会继承旧配置）。路径会自动补 /chat/completions": "Leave blank to use the selected provider's built-in OpenAI-compatible endpoint (DeepSeek / Kimi / Qwen / Zhipu / MiniMax / Xiaomi / Ant Ling / OpenAI / Anthropic / Google). Anthropic and Google use their official OpenAI-compatible layers. When custom is selected, a custom base URL (e.g. https://example.com/v1) is required. Only https:// is accepted; private, loopback and metadata addresses are rejected by default. To use http://127.0.0.1 in local development, the deployment must enable local-address access. Changing to a non-preset host requires re-entering the API Key (the previous configuration's key is not inherited). The /chat/completions path is appended automatically",
  "模型": "Model",
  "留空 = 按服务商默认模型（例如 DeepSeek deepseek-flash、OpenAI gpt-5.4、Anthropic claude-opus-5-6、Google gemini-3.5-flash、通义千问 qwen3.8-max、智谱 glm-5.4、MiniMax MiniMax-M4、小米 mimo-v2.6-pro、蚂蚁百灵 Ling-3.2-flash）；custom 时必须填写自定义端点支持的模型 id。设置页会在选择服务商后从服务商 /models 读取可用模型，内置服务商在没有目录接口时使用内置模型清单；custom 也可手动填写模型。": "Leave blank to use the provider's default model (for example DeepSeek deepseek-flash, OpenAI gpt-5.4, Anthropic claude-opus-5-6, Google gemini-3.5-flash, Qwen qwen3.8-max, Zhipu glm-5.4, MiniMax MiniMax-M4, Xiaomi mimo-v2.6-pro, Ant Ling Ling-3.2-flash); with custom, enter a model id supported by the custom endpoint. After a provider is selected, the settings page reads available models from the provider's /models endpoint; built-in providers use their built-in model list when no catalog endpoint is available; for custom you can also enter a model manually.",
  "思考强度": "Reasoning effort",
  "留空 = 使用模型默认档位；可用档位随模型元数据（/models 的 effort / reasoning 信息）自动填入，常见值 low / high / max。": "Leave blank to use the model's default effort level. Available levels are filled in from model metadata (the effort / reasoning information in /models); common values are low / high / max.",
  "最大上下文（tokens）": "Max context (tokens)",
  "0 = 未指定，由模型元数据自动填入；这是模型的最大上下文档位，不是单次输出长度。": "0 = unspecified, filled in from model metadata. This is the model's maximum context window, not the maximum output length for a single request.",
  "图片输入": "Image input",
  "允许在 AI 对话里上传图片。需要所选模型支持图片输入（当前 DeepSeek Flash 已实测支持）；关闭后隐藏图片入口并拒绝上传请求。": "Allow uploading images in AI conversations. The selected model must support image input (DeepSeek Flash currently supports it in testing); turning this off hides the image entry point and rejects upload requests.",
  "留空则使用服务端已预先配置的 API Key（各内置服务商可由对应的环境变量提供；custom 不继承旧服务商的 key，必须在此填写）；也可在此填写。": "Leave blank to use the API Key already configured on the server (each built-in provider can be provided via its environment variable; custom does not inherit the previous provider's key and must be entered here). You can also enter a key here.",
  "femrs 求解器": "femrs solver",
  "把分析模型 IR 交给 femrs 内核求解（原生 sidecar 优先，能力不足 / 握手失败回退 WASM）。求解器以服务形式登记进 ctx.structSolvers。": "Hand the analysis model IR to the femrs kernel for solving (native sidecar preferred; falls back to WASM if capabilities are insufficient or the handshake fails). The solver is registered as a service in ctx.structSolvers.",
  "求解内核（wasm 路径）": "Solver kernel (wasm path)",
  "femrs 的 femrs.js 路径；留空则使用服务端配置的默认路径": "Path to femrs's femrs.js; leave blank to use the default path configured on the server",
  "原生侧车二进制（femrs --sidecar-v2）": "Native sidecar binary (femrs --sidecar-v2)",
  "可选：原生 femrs 可执行文件路径（协议 v2）；留空则按标准安装目录自动探测，未找到时使用 WASM 求解": "Optional: path to the native femrs executable (protocol v2); leave blank to auto-detect from the standard installation directory and fall back to the WASM solver if not found",
  "求解后端策略": "Solver backend policy",
  "auto = 原生优先（握手/能力不足在求解开始前回退 WASM 并记录原因）；native = 强制原生（不回退）；wasm = 强制 WASM。结果溯源记录实际后端": "auto = native first (falls back to WASM before solving starts if the handshake or capabilities are insufficient, and records the reason); native = force native (no fallback); wasm = force WASM. Result provenance records the actual backend",
  "重力加速度（m/s²）": "Gravity acceleration (m/s²)",
  "自重工况的加速度；IR 里的 gravity 是系数，适配层乘上本值再给内核": "Acceleration used for self-weight load cases; gravity in the IR is a factor, and the adapter multiplies it by this value before passing it to the kernel",
  "木结构设计": "Timber design",
  "GB 50005-2017 木结构构件验算（轴心拉压/受弯/受剪/拉弯/压弯/挠度）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。": "Preferences, design groups and member overrides for GB 50005-2017 timber member checks (axial tension/compression, bending, shear, combined tension-bending, combined compression-bending, deflection). Design parameters are stored in the plugin's own sidecar, not in the base document.",
  "sidecar 数据目录": "Sidecar data directory",
  "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；木结构设计参数写 <dataDir>/timber-design/<guid>.json": "Leave blank to use BIO_DATA_DIR (otherwise ~/.bio); timber design parameters are written to <dataDir>/timber-design/<guid>.json",
  "混凝土设计": "Concrete design",
  "GB 50010-2010 / GB 55008-2021 / GB/T 50011-2010 / JGJ 3-2010 矩形梁柱配筋的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。": "Preferences, design groups and member overrides for GB 50010-2010 / GB 55008-2021 / GB/T 50011-2010 / JGJ 3-2010 rectangular beam and column reinforcement. Design parameters are stored in the plugin's own sidecar, not in the base document.",
  "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；混凝土设计参数写 <dataDir>/concrete-design/<guid>.json": "Leave blank to use BIO_DATA_DIR (otherwise ~/.bio); concrete design parameters are written to <dataDir>/concrete-design/<guid>.json",
  "结构提取": "Structural extraction",
  "从图纸提取梁柱的规则。这些是结构专业的判断，平台不知道。": "Rules for extracting beams and columns from drawings. These are structural-engineering judgments that the platform does not know.",
  "梁截面": "Beam section",
  "格式「宽x高」，单位毫米；加载时转成 FrameSectionDef（米）": "Format: width x height, in millimeters; converted to FrameSectionDef (meters) when loaded",
  "柱截面": "Column section",
  "梁标高（m）": "Beam elevation (m)",
  "柱底标高（m）": "Column base elevation (m)",
  "柱高（m）": "Column height (m)",
  "材料": "Material",
  "把轴网也算作梁": "Treat grid lines as beams",
  "打开后轴网图层上的线也会变成梁构件": "When enabled, lines on grid layers also become beam members",
  "语音识别": "Speech recognition",
  "AI 助手语音输入的语音转文字服务。支持 DeepSeek 语音接口（/v1/tools/asr）和 OpenAI 兼容的 /audio/transcriptions；密钥只保存在服务端。": "Speech-to-text service for AI assistant voice input. Supports the DeepSeek speech API (/v1/tools/asr) and OpenAI-compatible /audio/transcriptions; keys are stored only on the server.",
  "deepseek 使用 /v1/tools/asr；custom 使用 OpenAI 兼容的 /audio/transcriptions。": "deepseek uses /v1/tools/asr; custom uses OpenAI-compatible /audio/transcriptions.",
  "deepseek 留空默认 https://api.deepseek.com；custom 必须填写。只接受 https，本地开发使用回环 http 时需部署方设置 BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1。路径会自动补：DeepSeek /v1/tools/asr，custom /audio/transcriptions。": "Leave blank for deepseek to default to https://api.deepseek.com; required for custom. Only https is accepted; to use loopback http in local development, the deployment must set BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1. The path is appended automatically: DeepSeek /v1/tools/asr, custom /audio/transcriptions.",
  "模型（自定义服务）": "Model (custom service)",
  "仅 provider=custom 使用；DeepSeek 服务自动识别，不需要填写模型。": "Only used when provider=custom; the DeepSeek service recognizes speech automatically and does not need a model.",
  "留空可回退环境变量：DeepSeek 用 DEEPSEEK_API_KEY，custom 用 SPEECH_API_KEY。密钥不会返回浏览器。": "Leave blank to fall back to environment variables: DeepSeek uses DEEPSEEK_API_KEY, custom uses SPEECH_API_KEY. Keys are never returned to the browser.",
  "识别超时（秒）": "Recognition timeout (s)",
  "包含上传与等待识别结果的总时限。": "Total time limit including upload and waiting for the recognition result.",
  "钢结构设计": "Steel design",
  "GB 50017-2017 压弯/拉弯验算的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。": "Preferences, design groups and member overrides for GB 50017-2017 combined compression-bending/tension-bending checks. Design parameters are stored in the plugin's own sidecar, not in the base document.",
  "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；钢结构设计参数写 <dataDir>/steel-design/<guid>.json": "Leave blank to use BIO_DATA_DIR (otherwise ~/.bio); steel design parameters are written to <dataDir>/steel-design/<guid>.json",
  "铝合金设计": "Aluminum design",
  "GB 50429-2007 铝合金框架构件验算（拉压/受弯/压弯/稳定）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。": "Preferences, design groups and member overrides for GB 50429-2007 aluminum frame member checks (tension/compression, bending, combined compression-bending, stability). Design parameters are stored in the plugin's own sidecar, not in the base document.",
  "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；铝合金结构设计参数写 <dataDir>/aluminum-design/<guid>.json": "Leave blank to use BIO_DATA_DIR (otherwise ~/.bio); aluminum design parameters are written to <dataDir>/aluminum-design/<guid>.json",
  // /api/plugins 返回的展示名（用户插件自定义名称不会命中，按原值回退）
  "命令运行时": "Command runtime",
  "三维视口": "3D viewport",
  "结构工作台": "Structural workbench",
  "GB 常用材料/截面库": "GB material & section library",
  "结构（提取）": "Structural extraction",
  "结构工具表": "Structural tools",
  "中国建筑规范验算": "Chinese building code checks",
  "规范荷载组合生成器": "Code load combination generator",
  "结构制图": "Structural drawings",
  "文件管理器": "File manager",
  // /api/suites 的内置工作台
  "二维绘图": "2D drafting",
  "不装专业插件时的 2D 图纸编辑器": "2D drawing editor when no discipline plugins are installed",
  "三维建模": "3D modeling",
  "纯三维建模：AI + 三维 CAD；与建筑方案的 base 一致，不含日照/场地/指标/体块等建筑专业 addon": "Pure 3D modeling: AI + 3D CAD; uses the same base as the architectural scheme profile, without architecture addons such as sunlight, site, metrics or massing",
  "建筑方案": "Architectural scheme",
  "建筑方案三维设计：三维 CAD + AI 助手；不含结构 / CAD2D": "Architectural scheme 3D design: 3D CAD + AI Assistant; no structural design or 2D CAD",
  "结构设计": "Structural design",
  "结构工作台（femrs 求解）+ AI 助手 + 三维视口；不含 CAD / 图纸插件；多高层可选 Addon 按需叠加": "Structural workbench (femrs solver) + AI Assistant + 3D viewport; no CAD or drawing plugins; optional multistorey addon can be layered on demand",
  "BIM 查看": "BIM viewer",
  "只读查看 IFC：模型树 / 属性 / 三维视口；不做建模、荷载与求解": "Read-only IFC viewing: model tree, properties and 3D viewport; no modeling, loads or solving",
  // 会在设置页直接显示的可操作接口错误
  "未配置 API Key：请在本页「API Key」里填写。": "API Key not configured: enter it in the “API Key” field on this page.",
  "模型目录读取失败": "Failed to read the model catalog",
}

/**
 * 两种 locale 由同一份映射生成，key 集合天然一致；zh-CN 的值保留中文原文，
 * 使 `t()` 在中文 locale 下也返回原文而不是 key。
 */
export const CONFIG_TEXT_MESSAGES = {
  'zh-CN': Object.fromEntries(
    Object.keys(CONFIG_TEXT_EN).map((text) => [KEY_PREFIX + text, text]),
  ),
  'en-US': Object.fromEntries(
    Object.entries(CONFIG_TEXT_EN).map(([text, english]) => [KEY_PREFIX + text, english]),
  ),
}

registerCatalog('demo-settings-config-text', CONFIG_TEXT_MESSAGES)

/** 已登记的原文集合：未命中的文本不调用 t()，避免把原文误记为 missing 词条。 */
const KNOWN_TEXTS = new Set(Object.keys(CONFIG_TEXT_EN))

/**
 * 一条服务端配置文案 → 当前 locale 的文案。未知/非字符串原样返回。
 *
 * @param {unknown} text
 * @returns {unknown}
 */
export function localizeConfigText(text) {
  if (typeof text !== 'string' || text === '' || !KNOWN_TEXTS.has(text)) return text
  return t(KEY_PREFIX + text)
}

/**
 * 一个配置字段的本地化：label / description 与 `options[].label`。
 * 返回浅拷贝，不改服务端下发的对象（同一份 schema 可能被多次渲染）。
 *
 * @param {unknown} field
 * @returns {unknown}
 */
export function localizeConfigField(field) {
  if (field === null || typeof field !== 'object') return field
  const source = /** @type {Record<string, unknown>} */ (field)
  const next = { ...source }
  if (typeof source.label === 'string') next.label = localizeConfigText(source.label)
  if (typeof source.description === 'string') {
    next.description = localizeConfigText(source.description)
  }
  if (Array.isArray(source.options)) {
    next.options = source.options.map((option) => {
      if (option === null || typeof option !== 'object') return option
      const record = /** @type {Record<string, unknown>} */ (option)
      return typeof record.label === 'string'
        ? { ...record, label: localizeConfigText(record.label) }
        : option
    })
  }
  return next
}

/**
 * 一份 `ConfigDescribe` 的本地化：schema 自身与每个字段。
 * 字段顺序、key、values 等技术字段保持不变。
 *
 * @param {unknown} schema
 * @returns {unknown}
 */
export function localizeConfigSchema(schema) {
  if (schema === null || typeof schema !== 'object') return schema
  const source = /** @type {Record<string, unknown>} */ (schema)
  const next = { ...source }
  if (typeof source.label === 'string') next.label = localizeConfigText(source.label)
  if (typeof source.description === 'string') {
    next.description = localizeConfigText(source.description)
  }
  if (Array.isArray(source.fields)) {
    next.fields = source.fields.map((item) => {
      if (item === null || typeof item !== 'object') return item
      const record = /** @type {Record<string, unknown>} */ (item)
      return { ...record, field: localizeConfigField(record.field) }
    })
  }
  return next
}
