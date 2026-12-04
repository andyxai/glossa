/**
 * 角色路由。
 *
 * 只解析「这个角色用哪个服务商的哪个模型」，不创建网关、不读设置存储。
 * 缺省规则只有一条：`chat.fast` 未单独配置时退到 `chat.main`。
 * 服务商或模型缺失直接报错，不静默换第一个可用模型 —— 换模型会改变
 * 成本、上下文长度与 JSON 稳定性，必须由配置决定。
 */

export type ModelRole = 'chat.main' | 'chat.fast'

export type ModelRouteErrorCode = 'not_configured' | 'missing_model'

export class ModelRouteError extends Error {
  readonly code: ModelRouteErrorCode

  constructor(code: ModelRouteErrorCode, message: string) {
    super(message)
    this.name = 'ModelRouteError'
    this.code = code
  }
}

export interface ModelRoleConfig {
  /** 服务商标识；空值视为该角色未配置。 */
  providerId?: string
  /** `chat.main` 的模型名。 */
  main?: string
  /** `chat.fast` 的模型名；缺省回退 `main`。 */
  fast?: string
}

export interface ResolvedModel {
  role: ModelRole
  providerId: string
  model: string
}

const clean = (value: string | undefined): string => value?.trim() ?? ''

export function resolveModelRole(
  role: ModelRole,
  config: ModelRoleConfig | null | undefined,
): ResolvedModel {
  const providerId = clean(config?.providerId)
  if (!providerId) {
    throw new ModelRouteError('not_configured', `模型角色 ${role} 未配置服务商`)
  }
  const main = clean(config?.main)
  const model = role === 'chat.fast' ? clean(config?.fast) || main : main
  if (!model) {
    throw new ModelRouteError('missing_model', `模型角色 ${role} 未配置模型`)
  }
  return { role, providerId, model }
}
