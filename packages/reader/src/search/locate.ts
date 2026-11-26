export interface Locator {
  offsets: number[]
  /** 返回包含该字符偏移的节点下标（末尾位置返回最后一个节点） */
  locate(offset: number): number
}

export const createLocator = (strs: string[]): Locator => {
  const offsets: number[] = []
  let total = 0
  for (const value of strs) {
    offsets.push(total)
    total += value.length
  }
  return {
    offsets,
    locate(offset: number): number {
      let low = 0
      let high = offsets.length - 1
      while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        if (offsets[mid] <= offset) low = mid
        else high = mid - 1
      }
      return low
    },
  }
}
