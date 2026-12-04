import type { CatalogPlugin, SlotId } from '@glossa/core'
import { pluginAssetUrl } from './plugin-install'
import { providerMethodsFor } from './plugin-provider-adapters.ts'
import { userPluginCatalog } from './plugin-catalog'

/**
 * worker 执行面：只开放 provider 调用，不开放 UI、存储与宿主能力。
 * 协议 `glossa.worker/v1`：ready → call/result；超时或非法消息直接丢弃宿主。
 */

const WORKER_CHANNEL = 'glossa.worker/v1'
const READY_TIMEOUT_MS = 15_000

interface WorkerSlot {
  version: string
  worker: Worker
  ready: Promise<void>
  calls: Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: number }>
  seq: number
}

const slots = new Map<string, WorkerSlot>()

const disposeSlot = (pluginId: string): void => {
  const slot = slots.get(pluginId)
  if (!slot) return
  slots.delete(pluginId)
  for (const call of slot.calls.values()) {
    window.clearTimeout(call.timer)
    call.reject(new Error('插件 worker 已销毁'))
  }
  slot.calls.clear()
  slot.worker.terminate()
}

export const disposePluginWorkerHosts = (): void => {
  for (const pluginId of [...slots.keys()]) disposeSlot(pluginId)
}

const ensureWorker = async (plugin: CatalogPlugin): Promise<WorkerSlot> => {
  const existing = slots.get(plugin.id)
  if (existing && existing.version === plugin.version) return existing
  if (existing) disposeSlot(plugin.id)

  const entry = plugin.manifest.entry
  if (!entry) throw new Error('worker 插件缺少入口')
  const worker = new Worker(pluginAssetUrl(plugin.id, plugin.version, entry), {
    type: 'module',
  })
  const calls: WorkerSlot['calls'] = new Map()
  let settle: { resolve(): void; reject(error: Error): void } | null = null
  const ready = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })
  let timer: number | null = window.setTimeout(() => {
    finish(new Error('插件 worker 握手超时'))
  }, READY_TIMEOUT_MS)

  const finish = (error?: Error): void => {
    if (!settle) return
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
    const current = settle
    settle = null
    if (error) {
      current.reject(error)
      disposeSlot(plugin.id)
    } else {
      current.resolve()
    }
  }

  worker.onmessage = (event: MessageEvent) => {
    const message = event.data as Record<string, unknown> | null
    if (!message || message.channel !== WORKER_CHANNEL) return
    if (message.type === 'ready') {
      finish()
      return
    }
    if (message.type === 'result' && typeof message.id === 'string') {
      const call = calls.get(message.id)
      if (!call) return
      calls.delete(message.id)
      window.clearTimeout(call.timer)
      if (message.ok === true) call.resolve(message.data)
      else
        call.reject(
          new Error(typeof message.error === 'string' ? message.error : '插件能力执行失败'),
        )
    }
  }
  worker.onerror = () => {
    finish(new Error('插件 worker 加载失败'))
  }

  const slot: WorkerSlot = { version: plugin.version, worker, ready, calls, seq: 0 }
  slots.set(plugin.id, slot)
  try {
    await ready
  } catch (error) {
    disposeSlot(plugin.id)
    throw error
  }
  return slot
}

export const callPluginWorkerProvider = async (call: {
  pluginId: string
  slot: SlotId
  providerId: string
  method: string
  input: unknown
  timeoutMs: number
}): Promise<unknown> => {
  const plugin = userPluginCatalog().find((entry) => entry.id === call.pluginId)
  if (!plugin) throw new Error(`插件未加载：${call.pluginId}`)
  if (!plugin.active) throw new Error(`插件未启用：${plugin.name}`)
  const methods = providerMethodsFor(call.slot)
  if (!methods?.includes(call.method)) throw new Error(`未登记的 provider 方法：${call.method}`)
  const declared = plugin.manifest.provides?.some(
    (provide) => provide.slot === call.slot && provide.id === call.providerId,
  )
  if (!declared) throw new Error('插件未声明该 provider')

  const slot = await ensureWorker(plugin)
  const id = `worker-${++slot.seq}`
  return new Promise<unknown>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      slot.calls.delete(id)
      reject(new Error('插件能力执行超时'))
    }, call.timeoutMs)
    slot.calls.set(id, { resolve, reject, timer })
    slot.worker.postMessage({
      channel: WORKER_CHANNEL,
      type: 'call',
      id,
      slot: call.slot,
      providerId: call.providerId,
      method: call.method,
      input: call.input,
    })
  })
}
