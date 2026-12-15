import { Service } from 'cordis'
import type { Context } from 'cordis'

import {
  CoordinationServiceImpl,
  HttpRouteRegistryImpl,
  PluginRegistryImpl,
  IfcIfcProfileRegistryImpl,
  SpatialIndexImpl,
  ToolRegistryImpl,
} from '@building-in-one/bio-core'
import type {
  CoordinationService,
  HttpRouteRegistry,
  IfcProfile,
  IfcProfileRegistry,
  IfcProfileValidator,
  MutableSpatialIndex,
  PluginRegistry,
  SpatialNode,
  ToolRegistry,
} from '@building-in-one/bio-core'

/** 宿主实现版本。 */
export const HOST_VERSION = '0.1.0'

/** 平台契约版本。插件声明兼容范围时用它。 */
export const CONTRACT_VERSION = '0.1.0'

/** 宿主内建的能力标识。 */
export const PLATFORM_CAPABILITIES = ['spatial', 'coordination', 'profiles'] as const

/** 宿主内建的能力标识。 */
export type PlatformCapability = (typeof PLATFORM_CAPABILITIES)[number]

/** 宿主的构造选项。 */
export interface BioOptions {
  /** 初始空间节点。宿主会据此建立空间索引。 */
  readonly spatial?: readonly SpatialNode[]
  /** 覆盖默认能力声明。 */
  readonly capabilities?: readonly string[]
  /** 覆盖契约版本号。 */
  readonly contractVersion?: string
  /**
   * 创建服务时注入的 IFC profile。
   *
   * 校验器由部署方提供（例如 `createExternalIdsValidator` 构造的外部命令适配器）；
   * 只注册 profile 而不给校验器时，校验保持 fail-closed。
   */
  readonly ifcProfiles?: readonly IfcProfileRegistration[]
}

/** 一个待注入的 IFC profile 及其校验器。 */
export interface IfcProfileRegistration {
  readonly profile: IfcProfile
  readonly validator?: IfcProfileValidator
}

/**
 * 平台门面服务，挂在 `ctx.bio`。
 *
 * **为什么是一个门面而不是多个平铺的 ctx 槽位？**
 *
 * Cordis 的惯例是每个服务占一个 `ctx.<key>`。但 `ctx.coordination` 这类通用名
 * 很容易与第三方插件的槽位撞名，而平台服务是**所有**插件都要用的——
 * 撞名的代价由所有插件承担。
 *
 * 因此平台服务收拢到**单一命名空间** `ctx.bio`：
 * 插件访问平台能力的方式与运行时实现无关（见 ADR-0002），
 * 也给插件自己的服务（`ctx.mep`、`ctx.render`…）留出了干净的命名空间。
 */
export class BioService extends Service {
  /** 契约版本。插件据此判断兼容性。 */
  readonly contractVersion: string
  /** 宿主内建能力清单。 */
  readonly capabilities: readonly string[]
  /** 空间索引。 */
  readonly spatial: MutableSpatialIndex
  /** 协调服务。 */
  readonly coordination: CoordinationService
  /** IFC profile 注册表。 */
  readonly profiles: IfcProfileRegistry
  /** 已加载插件注册表。 */
  readonly plugins: PluginRegistry
  /**
   * 工具注册表：插件能力的**声明面**，供模型、脚本与界面共同消费。
   *
   * 放在门面上而不是各插件互相 import，理由与 `plugins` 相同——
   * 见 [ADR-0016](../../../docs/adr/0016-llm-as-caller.md)。
   */
  readonly tools: ToolRegistry
  /** 插件 HTTP 路由注册表：供专业插件注册框架无关的 `/api/*` 处理器。 */
  readonly http: HttpRouteRegistry

  constructor(ctx: Context, options: BioOptions = {}) {
    super(ctx, 'bio')
    this.contractVersion = options.contractVersion ?? CONTRACT_VERSION
    this.capabilities = options.capabilities ?? PLATFORM_CAPABILITIES
    this.spatial = new SpatialIndexImpl(options.spatial ?? [])
    this.coordination = new CoordinationServiceImpl()
    this.profiles = new IfcIfcProfileRegistryImpl()
    for (const registration of options.ifcProfiles ?? []) {
      this.profiles.register(registration.profile, registration.validator)
    }
    this.plugins = new PluginRegistryImpl()
    this.tools = new ToolRegistryImpl()
    this.http = new HttpRouteRegistryImpl()
  }
}

declare module 'cordis' {
  interface Context {
    /** 平台门面服务。 */
    bio: BioService
  }
}
