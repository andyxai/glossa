export interface SettingScopes {
  global: Record<string, unknown>
  book: Record<string, unknown>
}

/**
 * 三级配置解析的最后一步：book 覆盖 global，global 覆盖调用方的内置默认。
 * normalize 同时承担类型收敛与非法值回退，调用方不必再判空。
 */
export const resolveSetting = <T>(
  scopes: SettingScopes,
  key: string,
  normalize: (value: unknown) => T,
  options: { bookId?: string | null } = {},
): T => {
  if (options.bookId) {
    const bookValue = scopes.book[key]
    if (bookValue !== undefined) return normalize(bookValue)
  }
  return normalize(scopes.global[key])
}
