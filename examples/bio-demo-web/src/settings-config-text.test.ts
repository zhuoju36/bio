/**
 * `/api/settings` 下发的插件配置文案本地化测试。
 *
 * fixture 是当前默认 profile 的 `GET /api/settings` 真实输出（8 个 entry、27 个字段），
 * 只保留文案与字段结构：任何服务端新增中文 label/description 没进映射表，都会在这里失败。
 * 另有 DOM 测试验证 `createPluginSettingsSections()` 的 section 标题随 locale 返回新语言、
 * 表单字段 label 在英文下真的渲染成英文。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import {
  CONFIG_TEXT_EN,
  CONFIG_TEXT_MESSAGES,
  localizeConfigField,
  localizeConfigSchema,
  localizeConfigText,
} from '../public/settings-config-text.js'
import { createPluginSettingsSections } from '../public/settings-sections.js'
import { createSettingsTestUi, TestElement } from './settings-test-ui.js'

interface FixtureField {
  readonly key: string
  readonly field: {
    readonly kind: string
    readonly label: string
    readonly description?: string
    readonly default?: string | number | boolean
    readonly values?: readonly string[]
    readonly options?: readonly { readonly value?: string; readonly label?: string }[]
    readonly [name: string]: unknown
  }
}

interface FixtureEntry {
  readonly ns: string
  readonly label: string
  readonly description?: string
  readonly schema: {
    readonly label?: string
    readonly description?: string
    readonly fields: readonly FixtureField[]
  }
}

interface FixtureSnapshot {
  readonly entries: readonly FixtureEntry[]
}

const SETTINGS_SNAPSHOT: FixtureSnapshot = {
  "entries": [
    {
      "ns": "bio-plugin-ai",
      "label": "AI 助手",
      "description": "用对话驱动图纸编辑。需要 OpenAI 兼容接口与一个 API Key。",
      "schema": {
        "label": "AI 助手",
        "description": "用对话驱动图纸编辑。需要 OpenAI 兼容接口与一个 API Key。",
        "fields": [
          {
            "key": "provider",
            "field": {
              "kind": "select",
              "label": "服务商",
              "default": "deepseek",
              "values": [
                "deepseek",
                "kimi",
                "qwen",
                "zhipu",
                "minimax",
                "xiaomi",
                "antling",
                "openai",
                "anthropic",
                "google",
                "custom"
              ],
              "description": "决定下面接口地址 / 模型 / 密钥环境变量的默认值；custom 为自定义 OpenAI 兼容服务，接口地址必须显式填写。显式填写下面字段则覆盖预设。"
            }
          },
          {
            "key": "baseUrl",
            "field": {
              "kind": "string",
              "label": "接口地址",
              "default": "",
              "pattern": "^(?:https://[^\\s]+|http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d+)?(?:/[^\\s]*)?)?$",
              "description": "留空 = 按所选服务商的内置 OpenAI 兼容端点（DeepSeek / Kimi / 通义千问 / 智谱 / MiniMax / 小米 / 蚂蚁百灵 / OpenAI / Anthropic / Google）。Anthropic 与 Google 使用官方 OpenAI 兼容层。选择 custom 时必须填自定义根地址（如 https://example.com/v1）。只接受 https://；默认拒绝私网 / 回环 / 元数据地址。本地开发用 http://127.0.0.1 时需 由部署方启用本地地址访问。换成非预设主机时必须重新填写 API Key（不会继承旧配置）。路径会自动补 /chat/completions"
            }
          },
          {
            "key": "model",
            "field": {
              "kind": "string",
              "label": "模型",
              "default": "",
              "description": "留空 = 按服务商默认模型（例如 DeepSeek deepseek-flash、OpenAI gpt-5.4、Anthropic claude-opus-5-6、Google gemini-3.5-flash、通义千问 qwen3.8-max、智谱 glm-5.4、MiniMax MiniMax-M4、小米 mimo-v2.6-pro、蚂蚁百灵 Ling-3.2-flash）；custom 时必须填写自定义端点支持的模型 id。设置页会在选择服务商后从服务商 /models 读取可用模型，内置服务商在没有目录接口时使用内置模型清单；custom 也可手动填写模型。"
            }
          },
          {
            "key": "reasoningEffort",
            "field": {
              "kind": "string",
              "label": "思考强度",
              "default": "",
              "description": "留空 = 使用模型默认档位；可用档位随模型元数据（/models 的 effort / reasoning 信息）自动填入，常见值 low / high / max。"
            }
          },
          {
            "key": "contextWindow",
            "field": {
              "kind": "number",
              "label": "最大上下文（tokens）",
              "default": 0,
              "min": 0,
              "step": 1,
              "description": "0 = 未指定，由模型元数据自动填入；这是模型的最大上下文档位，不是单次输出长度。"
            }
          },
          {
            "key": "imageInput",
            "field": {
              "kind": "boolean",
              "label": "图片输入",
              "default": true,
              "description": "允许在 AI 对话里上传图片。需要所选模型支持图片输入（当前 DeepSeek Flash 已实测支持）；关闭后隐藏图片入口并拒绝上传请求。"
            }
          },
          {
            "key": "apiKey",
            "field": {
              "kind": "string",
              "label": "API Key",
              "default": "",
              "secret": true,
              "description": "留空则使用服务端已预先配置的 API Key（各内置服务商可由对应的环境变量提供；custom 不继承旧服务商的 key，必须在此填写）；也可在此填写。"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-struct-solver-femrs",
      "label": "femrs 求解器",
      "description": "把分析模型 IR 交给 femrs 内核求解（原生 sidecar 优先，能力不足 / 握手失败回退 WASM）。求解器以服务形式登记进 ctx.structSolvers。",
      "schema": {
        "label": "femrs 求解器",
        "description": "把分析模型 IR 交给 femrs 内核求解（原生 sidecar 优先，能力不足 / 握手失败回退 WASM）。求解器以服务形式登记进 ctx.structSolvers。",
        "fields": [
          {
            "key": "femrsModule",
            "field": {
              "kind": "string",
              "label": "求解内核（wasm 路径）",
              "default": "",
              "description": "femrs 的 femrs.js 路径；留空则使用服务端配置的默认路径"
            }
          },
          {
            "key": "femrsSidecarBin",
            "field": {
              "kind": "string",
              "label": "原生侧车二进制（femrs --sidecar-v2）",
              "default": "",
              "description": "可选：原生 femrs 可执行文件路径（协议 v2）；留空则按标准安装目录自动探测，未找到时使用 WASM 求解"
            }
          },
          {
            "key": "femrsBackendPolicy",
            "field": {
              "kind": "select",
              "label": "求解后端策略",
              "default": "auto",
              "values": [
                "auto",
                "native",
                "wasm"
              ],
              "description": "auto = 原生优先（握手/能力不足在求解开始前回退 WASM 并记录原因）；native = 强制原生（不回退）；wasm = 强制 WASM。结果溯源记录实际后端"
            }
          },
          {
            "key": "gravity",
            "field": {
              "kind": "number",
              "label": "重力加速度（m/s²）",
              "default": 9.80665,
              "min": 0,
              "max": 100,
              "step": 0.00001,
              "description": "自重工况的加速度；IR 里的 gravity 是系数，适配层乘上本值再给内核"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-timber-design",
      "label": "木结构设计",
      "description": "GB 50005-2017 木结构构件验算（轴心拉压/受弯/受剪/拉弯/压弯/挠度）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
      "schema": {
        "label": "木结构设计",
        "description": "GB 50005-2017 木结构构件验算（轴心拉压/受弯/受剪/拉弯/压弯/挠度）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
        "fields": [
          {
            "key": "dataDir",
            "field": {
              "kind": "string",
              "label": "sidecar 数据目录",
              "default": "",
              "description": "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；木结构设计参数写 <dataDir>/timber-design/<guid>.json"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-concrete-design",
      "label": "混凝土设计",
      "description": "GB 50010-2010 / GB 55008-2021 / GB/T 50011-2010 / JGJ 3-2010 矩形梁柱配筋的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
      "schema": {
        "label": "混凝土设计",
        "description": "GB 50010-2010 / GB 55008-2021 / GB/T 50011-2010 / JGJ 3-2010 矩形梁柱配筋的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
        "fields": [
          {
            "key": "dataDir",
            "field": {
              "kind": "string",
              "label": "sidecar 数据目录",
              "default": "",
              "description": "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；混凝土设计参数写 <dataDir>/concrete-design/<guid>.json"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-struct",
      "label": "结构提取",
      "description": "从图纸提取梁柱的规则。这些是结构专业的判断，平台不知道。",
      "schema": {
        "label": "结构提取",
        "description": "从图纸提取梁柱的规则。这些是结构专业的判断，平台不知道。",
        "fields": [
          {
            "key": "beamSection",
            "field": {
              "kind": "string",
              "label": "梁截面",
              "default": "300x600",
              "pattern": "^\\d+[x×]\\d+$",
              "volatile": true,
              "description": "格式「宽x高」，单位毫米；加载时转成 FrameSectionDef（米）"
            }
          },
          {
            "key": "columnSection",
            "field": {
              "kind": "string",
              "label": "柱截面",
              "default": "400x400",
              "pattern": "^\\d+[x×]\\d+$",
              "volatile": true,
              "description": "格式「宽x高」，单位毫米；加载时转成 FrameSectionDef（米）"
            }
          },
          {
            "key": "beamZ",
            "field": {
              "kind": "number",
              "label": "梁标高（m）",
              "default": 4,
              "min": 0,
              "max": 20,
              "step": 0.5,
              "volatile": true
            }
          },
          {
            "key": "columnBaseZ",
            "field": {
              "kind": "number",
              "label": "柱底标高（m）",
              "default": 0,
              "min": -10,
              "max": 10,
              "step": 0.5
            }
          },
          {
            "key": "columnHeight",
            "field": {
              "kind": "number",
              "label": "柱高（m）",
              "default": 4,
              "min": 1,
              "max": 30,
              "step": 0.5
            }
          },
          {
            "key": "material",
            "field": {
              "kind": "select",
              "label": "材料",
              "default": "C30",
              "values": [
                "C30",
                "C35",
                "C40",
                "C45"
              ]
            }
          },
          {
            "key": "includeGridAsBeams",
            "field": {
              "kind": "boolean",
              "label": "把轴网也算作梁",
              "default": false,
              "volatile": true,
              "description": "打开后轴网图层上的线也会变成梁构件"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-speech",
      "label": "语音识别",
      "description": "AI 助手语音输入的语音转文字服务。支持 DeepSeek 语音接口（/v1/tools/asr）和 OpenAI 兼容的 /audio/transcriptions；密钥只保存在服务端。",
      "schema": {
        "label": "语音识别",
        "description": "AI 助手语音输入的语音转文字服务。支持 DeepSeek 语音接口（/v1/tools/asr）和 OpenAI 兼容的 /audio/transcriptions；密钥只保存在服务端。",
        "fields": [
          {
            "key": "provider",
            "field": {
              "kind": "select",
              "label": "服务商",
              "default": "deepseek",
              "values": [
                "deepseek",
                "custom"
              ],
              "description": "deepseek 使用 /v1/tools/asr；custom 使用 OpenAI 兼容的 /audio/transcriptions。"
            }
          },
          {
            "key": "baseUrl",
            "field": {
              "kind": "string",
              "label": "接口地址",
              "default": "",
              "pattern": "^(?:https://[^\\s]+|http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d+)?(?:/[^\\s]*)?)?$",
              "description": "deepseek 留空默认 https://api.deepseek.com；custom 必须填写。只接受 https，本地开发使用回环 http 时需部署方设置 BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1。路径会自动补：DeepSeek /v1/tools/asr，custom /audio/transcriptions。"
            }
          },
          {
            "key": "model",
            "field": {
              "kind": "string",
              "label": "模型（自定义服务）",
              "default": "whisper-1",
              "description": "仅 provider=custom 使用；DeepSeek 服务自动识别，不需要填写模型。"
            }
          },
          {
            "key": "apiKey",
            "field": {
              "kind": "string",
              "label": "API Key",
              "default": "",
              "secret": true,
              "description": "留空可回退环境变量：DeepSeek 用 DEEPSEEK_API_KEY，custom 用 SPEECH_API_KEY。密钥不会返回浏览器。"
            }
          },
          {
            "key": "timeoutSeconds",
            "field": {
              "kind": "number",
              "label": "识别超时（秒）",
              "default": 30,
              "min": 5,
              "max": 300,
              "step": 1,
              "description": "包含上传与等待识别结果的总时限。"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-steel-design",
      "label": "钢结构设计",
      "description": "GB 50017-2017 压弯/拉弯验算的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
      "schema": {
        "label": "钢结构设计",
        "description": "GB 50017-2017 压弯/拉弯验算的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
        "fields": [
          {
            "key": "dataDir",
            "field": {
              "kind": "string",
              "label": "sidecar 数据目录",
              "default": "",
              "description": "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；钢结构设计参数写 <dataDir>/steel-design/<guid>.json"
            }
          }
        ]
      }
    },
    {
      "ns": "bio-plugin-aluminum-design",
      "label": "铝合金设计",
      "description": "GB 50429-2007 铝合金框架构件验算（拉压/受弯/压弯/稳定）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
      "schema": {
        "label": "铝合金设计",
        "description": "GB 50429-2007 铝合金框架构件验算（拉压/受弯/压弯/稳定）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。",
        "fields": [
          {
            "key": "dataDir",
            "field": {
              "kind": "string",
              "label": "sidecar 数据目录",
              "default": "",
              "description": "留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；铝合金结构设计参数写 <dataDir>/aluminum-design/<guid>.json"
            }
          }
        ]
      }
    }
  ]
}

const CHINESE = /[\u4e00-\u9fff]/u

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function all(node: TestElement): TestElement[] {
  const result: TestElement[] = []
  const visit = (current: TestElement): void => {
    result.push(current)
    for (const child of current.children) visit(child as TestElement)
  }
  visit(node)
  return result
}

const byClass = (node: TestElement, className: string): TestElement[] =>
  all(node).filter((element) => element.classList.contains(className))

function chineseTexts(snapshot: FixtureSnapshot): string[] {
  const out: string[] = []
  const add = (value: unknown): void => {
    if (typeof value === "string" && CHINESE.test(value)) out.push(value)
  }
  for (const entry of snapshot.entries) {
    add(entry.label)
    add(entry.description)
    add(entry.schema.label)
    add(entry.schema.description)
    for (const { field } of entry.schema.fields) {
      add(field.label)
      add(field.description)
      for (const option of field.options ?? []) add(option.label)
    }
  }
  return [...new Set(out)]
}

test("当前默认 profile 的全部插件配置文案都有英文；未知文本回退原值", () => {
  const texts = chineseTexts(SETTINGS_SNAPSHOT)
  assert.ok(texts.length >= 55, "fixture 应包含当前 API 的全部中文文案，实际 " + texts.length)
  setLocale("en-US")
  try {
    for (const text of texts) {
      const english = localizeConfigText(text)
      assert.equal(typeof english, "string", text)
      assert.notEqual(english, text, "英文未命中：" + text)
      assert.doesNotMatch(String(english), CHINESE, "英文仍残留中文：" + text)
    }
    // 新插件 / 新字段上线时的保底：不认识的原文原样返回，而不是显示 key。
    assert.equal(localizeConfigText("未来插件的新文案"), "未来插件的新文案")
    assert.equal(localizeConfigText("API Key"), "API Key")
    assert.equal(localizeConfigText(42), 42)
  } finally {
    setLocale("zh-CN")
  }
  for (const text of texts) assert.equal(localizeConfigText(text), text)
})

test("localizeConfigSchema：字段 label/description/options.label 查表，未知字段原样保留", () => {
  const sample = {
    label: "AI 助手",
    description: "用对话驱动图纸编辑。需要 OpenAI 兼容接口与一个 API Key。",
    fields: [
      {
        key: "provider",
        field: {
          kind: "select",
          label: "服务商",
          default: "deepseek",
          values: ["deepseek"],
          description: "决定下面接口地址 / 模型 / 密钥环境变量的默认值；custom 为自定义 OpenAI 兼容服务，接口地址必须显式填写。显式填写下面字段则覆盖预设。",
          options: [
            { value: "deepseek", label: "服务商" },
            { value: "future", label: "未来选项" },
          ],
        },
      },
      {
        key: "future",
        field: {
          kind: "string",
          label: "未来字段",
          default: "",
          description: "未来字段说明",
        },
      },
    ],
  }
  setLocale("en-US")
  try {
    const localized = localizeConfigSchema(sample) as {
      label?: string
      description?: string
      fields: Array<{ key: string; field: Record<string, unknown> }>
    }
    assert.equal(localized.label, "AI Assistant")
    assert.match(localized.description ?? "", /^Edit drawings through conversation\./u)
    const provider = localized.fields[0]?.field as {
      label: string
      description: string
      options: Array<{ label: string }>
      values: string[]
    }
    assert.equal(provider.label, "Provider")
    assert.match(provider.description, /^Sets the defaults for the endpoint/u)
    assert.equal(provider.options[0]?.label, "Provider")
    assert.equal(provider.options[1]?.label, "未来选项")
    assert.deepEqual(provider.values, ["deepseek"], "技术取值不翻译")
    assert.equal(localized.fields[1]?.field.label, "未来字段")
    assert.equal(localized.fields[1]?.field.description, "未来字段说明")
    // 不能改服务端下发的原对象（同一份 schema 会渲染多次）。
    assert.equal(sample.fields[0]?.field.label, "服务商")
    const localizedField = localizeConfigField(sample.fields[0]?.field) as { label: string }
    assert.equal(localizedField.label, "Provider")
  } finally {
    setLocale("zh-CN")
  }
  assert.equal(localizeConfigText("服务商"), "服务商")
  assert.equal(CONFIG_TEXT_EN["服务商"], "Provider")
  assert.equal(
    CONFIG_TEXT_MESSAGES["en-US"]["settings-config-text:" + "服务商"],
    "Provider",
  )
})

const runtimeEntries = () =>
  SETTINGS_SNAPSHOT.entries.map((entry) => ({
    ...entry,
    revision: 0,
    value: {},
    user: {},
    secrets: {},
  }))

const settingsFetch = (entries: unknown[]) =>
  (async (input: string | URL | Request) => {
    const url = String(input)
    if (url === "/api/settings") return json({ ok: true, entries })
    if (url === "/api/ai/status") {
      return json({ configured: false, provider: "deepseek", providerLabel: "DeepSeek", model: "" })
    }
    if (url === "/api/ai/models") {
      return json({ ok: true, provider: "deepseek", providerLabel: "DeepSeek", model: "", models: [] })
    }
    throw new Error("未预期的请求：" + url)
  }) as typeof fetch

test("createPluginSettingsSections：标题随 locale 切换，8 个插件的字段 label 在英文下全部本地化", async () => {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as { document: unknown; window: unknown }
  const originalDocument = globals.document
  const originalWindow = globals.window
  const originalFetch = globalThis.fetch
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }
  globalThis.fetch = settingsFetch(runtimeEntries())
  try {
    setLocale("zh-CN")
    const sections = await createPluginSettingsSections().load()
    assert.equal(sections.length, SETTINGS_SNAPSHOT.entries.length)
    const ai = sections.find((section) => section.id === "plugin.bio-plugin-ai")
    assert.ok(ai)
    assert.equal(ai.title, "AI 助手")
    // 同一个 section 对象：切换语言后 getter 必须返回新语言。
    setLocale("en-US")
    assert.equal(ai.title, "AI Assistant")
    assert.match(ai.description ?? "", /^Edit drawings through conversation\./u)
    for (const entry of SETTINGS_SNAPSHOT.entries) {
      const section = sections.find((candidate) => candidate.id === "plugin." + entry.ns)
      assert.ok(section, entry.ns)
      assert.doesNotMatch(section.title, CHINESE, entry.ns + " 标题未英文化")
      assert.doesNotMatch(String(section.description ?? ""), CHINESE, entry.ns + " 说明未英文化")
      const container = doc.createElement("div")
      const unmount = section.render(container as never, { ui } as never)
      const labels = byClass(container, "bio-ui-field-label-text").map((element) => element.textContent)
      for (const { field } of entry.schema.fields) {
        const expected = String(localizeConfigText(field.label))
        assert.ok(labels.includes(expected), entry.ns + " 缺少字段 label：" + expected + "，实际：" + labels.join(" | "))
      }
      unmount()
    }
    // 让 AI 分区的状态/模型读取落地，避免断言结束后还有未完成的请求。
    await new Promise((resolve) => setTimeout(resolve, 0))
  } finally {
    setLocale("zh-CN")
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.window = originalWindow
  }
})

test("插件配置 section：服务端新增的未知标题/说明/字段在英文下回退原文", async () => {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as { document: unknown; window: unknown }
  const originalDocument = globals.document
  const originalWindow = globals.window
  const originalFetch = globalThis.fetch
  globals.document = doc
  globals.window = { dispatchEvent: () => {} }
  globalThis.fetch = settingsFetch([
    {
      ns: "bio-plugin-future",
      label: "未来插件",
      description: "未来插件的说明",
      revision: 0,
      value: {},
      user: {},
      secrets: {},
      schema: {
        label: "未来插件",
        description: "未来插件的说明",
        fields: [
          { key: "mode", field: { kind: "select", label: "未来模式", default: "a", values: ["a"] } },
        ],
      },
    },
  ])
  try {
    setLocale("en-US")
    const sections = await createPluginSettingsSections().load()
    const section = sections[0]
    assert.ok(section)
    assert.equal(section.title, "未来插件")
    assert.equal(section.description, "未来插件的说明")
    const container = doc.createElement("div")
    const unmount = section.render(container as never, { ui } as never)
    const labels = byClass(container, "bio-ui-field-label-text").map((element) => element.textContent)
    assert.ok(labels.includes("未来模式"))
    unmount()
  } finally {
    setLocale("zh-CN")
    globalThis.fetch = originalFetch
    globals.document = originalDocument
    globals.window = originalWindow
  }
})

test("服务端插件/套件显示名与可操作错误在英文下本地化，未知名称保持原值", () => {
  try {
    setLocale("en-US")
    for (const [zh, en] of [
      ["命令运行时", "Command runtime"],
      ["结构工作台", "Structural workbench"],
      ["GB 常用材料/截面库", "GB material & section library"],
      ["二维绘图", "2D drafting"],
      ["建筑方案", "Architectural scheme"],
      ["BIM 查看", "BIM viewer"],
      ["未配置 API Key：请在本页「API Key」里填写。", "API Key not configured: enter it in the “API Key” field on this page."],
    ] as const) {
      assert.equal(localizeConfigText(zh), en)
    }
    assert.equal(localizeConfigText("未来插件的显示名"), "未来插件的显示名")
  } finally {
    setLocale("zh-CN")
  }
  assert.equal(localizeConfigText("二维绘图"), "二维绘图")
  assert.equal(localizeConfigText("AI 助手"), "AI 助手")
})
