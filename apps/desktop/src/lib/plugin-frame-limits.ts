import { MAX_EXPORT_BYTES } from '@glossa/plugins-system'

/** 普通帧消息上限；入参与返回值都按这个阈值校验。 */
export const MAX_FRAME_MESSAGE_CHARS = 256 * 1024

/**
 * 导出结果要把整个文件带回宿主：二进制走 base64（膨胀 4/3），
 * 再给信封与 JSON 转义留 128 KiB 余量。
 */
export const MAX_FRAME_EXPORT_CHARS = Math.ceil((MAX_EXPORT_BYTES * 4) / 3) + 128 * 1024

/** 只有导出结果放宽；其他 provider 与插件主动请求仍按普通上限。 */
export const frameMessageLimit = (type: unknown, slot: string | undefined): number =>
  type === 'provider.result' && slot === 'export.target'
    ? MAX_FRAME_EXPORT_CHARS
    : MAX_FRAME_MESSAGE_CHARS
