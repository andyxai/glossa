/**
 * WebView 里的 `interrupt()` 需要一份 runnable config。
 *
 * Node 下 `@langchain/langgraph` 的入口会注册真正的 AsyncLocalStorage；
 * 浏览器构建（`dist/web.js`）没有这一步，`@langchain/core` 只剩一个
 * 永远返回 undefined 的 mock，`interrupt()` 会直接抛
 * "Called interrupt() outside the context of a graph."。
 *
 * 这里不改全局异步语义：只替换 mock 的 `getStore`，并在同步调用
 * `interrupt()` 的那一小段窗口里临时放进当前工具任务的 configurable。
 * 工具调用在 v2 里按 Send 拆成独立任务、可能并发，同步窗口保证互不串台。
 */
import {
  AsyncLocalStorageProviderSingleton,
  MockAsyncLocalStorage,
} from '@langchain/core/singletons'

/** 与 `@langchain/core` 内部读取的键保持一致。 */
const CHILD_CONFIG_KEY = Symbol.for('lc:child_config')

let mockStore: unknown
let patched = false

const patchMock = (storage: MockAsyncLocalStorage) => {
  if (patched) return
  patched = true
  ;(storage as unknown as { getStore: () => unknown }).getStore = () => mockStore
}

/**
 * 在 `configurable` 可见的作用域里同步执行 `run`。
 * Node 下走真正的 ALS；WebView 下只对同步段生效。
 */
export const withInterruptConfig = <T>(
  configurable: Record<string, unknown> | undefined,
  run: () => T,
): T => {
  const storage = AsyncLocalStorageProviderSingleton.getInstance()
  const store = { extra: { [CHILD_CONFIG_KEY]: { configurable: configurable ?? {} } } }
  if (!(storage instanceof MockAsyncLocalStorage)) {
    return storage.run(store, run) as T
  }
  patchMock(storage)
  const previous = mockStore
  mockStore = store
  try {
    return run()
  } finally {
    mockStore = previous
  }
}
