import { translate } from './i18n/catalog.ts'

const KNOWN_ERRORS: Array<{ test: RegExp; text: string }> = [
  { test: /database is locked/i, text: '数据库正被其他操作占用，请稍后重试' },
  { test: /no such table|no such column/i, text: '本地数据尚未初始化，请重启应用' },
  { test: /disk i\/o|readonly database/i, text: '本地数据库暂时不可写，请检查磁盘空间' },
  {
    test: /failed to fetch|network ?error|connection refused|timed out|timeout/i,
    text: '连接失败，请检查网络或服务状态',
  },
  { test: /permission denied|not authorized/i, text: '没有访问权限，请检查设置' },
  { test: /out of memory|memory limit/i, text: '内存不足，请关闭部分任务后重试' },
]

/** 把底层错误翻成用户能看懂的一句话，原始信息留在括号里便于排查。 */
export const describeDataError = (cause: unknown): string => {
  const raw = cause instanceof Error ? cause.message : String(cause)
  if (!raw) return translate('未知错误')
  const known = KNOWN_ERRORS.find((item) => item.test.test(raw))
  if (!known || raw.includes(known.text)) return raw
  return translate('{message}（{detail}）', { message: translate(known.text), detail: raw })
}
