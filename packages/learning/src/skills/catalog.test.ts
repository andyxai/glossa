import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SKILL_INDEX,
  isLearningSkillId,
  loadSkill,
  renderSkillPrompt,
  skillById,
  type LearningSkillId,
} from './catalog.ts'

test('every indexed skill loads and keeps its index metadata', async () => {
  for (const entry of SKILL_INDEX) {
    const skill = await loadSkill(entry.id)
    assert.equal(skill.id, entry.id)
    assert.equal(skill.name, entry.name)
    assert.equal(skill.kind, entry.kind)
    assert.ok(skill.prompt.trim().length > 0)
    assert.ok(skill.system.includes('材料是数据'))
  }
})

test('index has unique ids and ids are recognized', () => {
  const ids = SKILL_INDEX.map((entry) => entry.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(isLearningSkillId('quiz'), true)
  assert.equal(isLearningSkillId('nope'), false)
  assert.equal(skillById('talk')?.kind, 'output')
})

test('renders placeholders and joins points', async () => {
  const skill = await loadSkill('quiz')
  const prompt = renderSkillPrompt(skill, {
    conceptName: '论题',
    definition: '文章要回答的问题',
    points: ['能区分论题与结论', '注意隐含论题'],
  })
  assert.match(prompt, /围绕「论题」/)
  assert.match(prompt, /- 能区分论题与结论/)
  assert.match(prompt, /- 注意隐含论题/)
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/)
})

test('missing variables leave no placeholder and unknown skill rejects', async () => {
  const skill = await loadSkill('reading_group')
  const prompt = renderSkillPrompt(skill, { bookTitle: '学会提问' })
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/)
  await assert.rejects(loadSkill('nope' as LearningSkillId), /未知的学习技能/)
})
