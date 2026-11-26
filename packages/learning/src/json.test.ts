import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseJsonObject } from './json.ts'

test('解析对象时容忍代码围栏与前后说明', () => {
  assert.deepEqual(parseJsonObject('```json\n{"ok":true}\n```'), { ok: true })
  assert.deepEqual(parseJsonObject('结果如下：{"ok":true} 以上。'), { ok: true })
  assert.throws(() => parseJsonObject('没有对象'), /不是 JSON 对象/)
})

test('解析对象时修复字符串内未转义引号、裸换行与尾逗号', () => {
  const quoted = parseJsonObject(
    '{"definition":"让 Agent 成为"懂你的助手"。","points":["要点一",],}',
  ) as { definition: string; points: string[] }
  assert.equal(quoted.definition, '让 Agent 成为"懂你的助手"。')
  assert.deepEqual(quoted.points, ['要点一'])

  const multiline = parseJsonObject('{"text":"第一行\n第二行。"}') as { text: string }
  assert.equal(multiline.text, '第一行\n第二行。')
})
