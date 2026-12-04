import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeText, detectTxtEncoding } from './encoding.ts'

const bufferOf = (hex: string): ArrayBuffer => {
  const pairs = hex.match(/../g) ?? []
  return Uint8Array.from(pairs, (pair) => Number.parseInt(pair, 16)).buffer
}

/** Big5：「繁體中文測試這是一本小說第一章開始今天天氣很好我們去公園散步」 */
const BIG5 =
  'c163c5e9a4a4a4e5b4fab8d5b36fac4fa440a5bba470bba1b2c4a440b3b9b67da96ca4b5a4d1a4d1aef0abdca66ea7daadcca568a4bdb6e9b4b2a842'
/** GB18030：「简体中文测试这是一本小说第一章开始今天天气很好我们去公园散步」 */
const GB =
  'bcf2cce5d6d0cec4b2e2cad4d5e2cac7d2bbb1bed0a1cbb5b5dad2bbd5c2bfaacabcbdf1ccecccecc6f8badcbac3ced2c3c7c8a5b9abd4b0c9a2b2bd'
/** GB18030 短样本：chardet 会误判成 Shift_JIS，必须回退到关键词 / 字符密度判断 */
const GB_SHORT = 'd5e2cac7d2bbb8f6b2e2cad4cec4bcfea1a3'
/** GB18030 混排样本：旧启发式与 Big5 同分，只能靠 tie-break 兜底 */
const GB_MIX =
  'b5dad2bbd5c2bfaacabcced2c3c7d2bbc6f0c8a5cdbccae9b9ddbde8cae9c8bbbaf3bbd8bcd2b3d4b7b9b5dab6fed5c2bde1caf8b9cacac2b5bdd5e2c0efbecdbde1caf8c1cbb8d0d0bbd4c4b6c1'

test('Big5 文本能被识别并正确解码', () => {
  const buffer = bufferOf(BIG5)
  assert.equal(detectTxtEncoding(buffer), 'big5')
  assert.ok(decodeText(buffer).includes('繁體中文測試'))
})

test('GB18030 文本能被识别并正确解码', () => {
  const buffer = bufferOf(GB)
  assert.equal(detectTxtEncoding(buffer), 'gb18030')
  assert.ok(decodeText(buffer).includes('简体中文测试'))
})

test('统计判定不可靠时回退到启发式，仍判为 GB18030', () => {
  assert.equal(detectTxtEncoding(bufferOf(GB_SHORT)), 'gb18030')
  assert.ok(decodeText(bufferOf(GB_SHORT)).includes('这是一个测试文件'))
})

test('GB18030 混排样本不会误判成 Big5', () => {
  assert.equal(detectTxtEncoding(bufferOf(GB_MIX)), 'gb18030')
  assert.ok(decodeText(bufferOf(GB_MIX)).includes('第一章开始'))
})

test('BOM 优先于统计判定', () => {
  const utf8 = bufferOf('efbbbfe4bda0e5a5bd')
  assert.equal(detectTxtEncoding(utf8), 'utf-8')
  assert.equal(decodeText(utf8), '你好')

  const utf16le = bufferOf('fffe604f7d59')
  assert.equal(detectTxtEncoding(utf16le), 'utf-16le')
  assert.equal(decodeText(utf16le), '你好')

  const utf16be = bufferOf('feff4f60597d')
  assert.equal(detectTxtEncoding(utf16be), 'utf-16be')
  assert.equal(decodeText(utf16be), '你好')
})

test('纯 ASCII 判为 UTF-8，显式编码按指定解码', () => {
  const ascii = bufferOf('68656c6c6f')
  assert.equal(detectTxtEncoding(ascii), 'utf-8')
  assert.equal(decodeText(ascii), 'hello')
  assert.equal(decodeText(bufferOf(GB), 'gb18030'), decodeText(bufferOf(GB)))
})
