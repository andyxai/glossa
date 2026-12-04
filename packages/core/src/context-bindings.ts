/**
 * 运行上下文绑定：宿主签发 contextId，绑定插件实例与可选运行。
 * contextId 不是跨插件 bearer token：换插件、换实例或撤销后都不再有效。
 */

export interface ContextBindingInput {
  pluginId: string
  /** 宿主办的实例标识；重载即换新实例。 */
  instanceId: string
  runId?: string
  /** 缺省一小时；到期后需要重新绑定。 */
  ttlMs?: number
}

export interface ContextBinding {
  contextId: string
  pluginId: string
  instanceId: string
  runId?: string
  expiresAt: number
  revoked: boolean
}

export type ContextCheck =
  | { ok: true; binding: ContextBinding }
  | { ok: false; reason: 'unknown' | 'revoked' | 'expired' | 'plugin' | 'instance' }

const DEFAULT_TTL_MS = 60 * 60 * 1000
const MAX_ID = 200

const validId = (value: string | undefined): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID

export class ContextBindingRegistry {
  readonly #bindings = new Map<string, ContextBinding>()
  #counter = 0

  bind(input: ContextBindingInput, now = Date.now()): ContextBinding {
    if (!validId(input.pluginId) || !validId(input.instanceId)) {
      throw new Error('context binding 需要合法的 pluginId 与 instanceId')
    }
    this.#counter += 1
    const binding: ContextBinding = {
      contextId: `ctx-${now.toString(36)}-${this.#counter.toString(36)}`,
      pluginId: input.pluginId,
      instanceId: input.instanceId,
      ...(input.runId ? { runId: input.runId } : {}),
      expiresAt: now + Math.max(1, input.ttlMs ?? DEFAULT_TTL_MS),
      revoked: false,
    }
    this.#bindings.set(binding.contextId, binding)
    return binding
  }

  revoke(contextId: string | undefined): boolean {
    const binding = contextId ? this.#bindings.get(contextId) : undefined
    if (!binding) return false
    binding.revoked = true
    return true
  }

  /** 卸载或重载时整实例撤销，晚到的调用无法复用旧绑定。 */
  revokeInstance(instanceId: string): number {
    let count = 0
    for (const binding of this.#bindings.values()) {
      if (binding.instanceId === instanceId && !binding.revoked) {
        binding.revoked = true
        count += 1
      }
    }
    return count
  }

  /**
   * 传入 instanceId 时同时校验实例归属：同插件的另一个 frame 拷走 contextId 也不放行。
   */
  check(
    contextId: string | undefined,
    pluginId: string,
    now = Date.now(),
    instanceId?: string,
  ): ContextCheck {
    const binding = contextId ? this.#bindings.get(contextId) : undefined
    if (!binding) return { ok: false, reason: 'unknown' }
    if (binding.revoked) return { ok: false, reason: 'revoked' }
    if (binding.expiresAt <= now) return { ok: false, reason: 'expired' }
    if (binding.pluginId !== pluginId) return { ok: false, reason: 'plugin' }
    if (instanceId !== undefined && binding.instanceId !== instanceId) {
      return { ok: false, reason: 'instance' }
    }
    return { ok: true, binding }
  }

  /** 清理已撤销或已过期的绑定；返回删除条数。 */
  purge(now = Date.now()): number {
    let count = 0
    for (const [id, binding] of this.#bindings) {
      if (binding.revoked || binding.expiresAt <= now) {
        this.#bindings.delete(id)
        count += 1
      }
    }
    return count
  }
}
