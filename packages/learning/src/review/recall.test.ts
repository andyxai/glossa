import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  RECALL_MAX_MISSING_POINTS,
  RECALL_MIN_CHARS,
  RECALL_THRESHOLDS,
  RECALL_VERDICT_CONFIDENCE,
  countEffectiveChars,
  finalRating,
  judgeRecall,
  normalizeRecallText,
  type RecallSelfRating,
  type RecallVerdict,
} from './recall.ts'

/**
 * 30 条人工标注夹具：概念与文本均为合成，不引用任何书正文。
 *
 * 标注口径按 DESIGN §3.2：命中 = 覆盖主要术语与关系；部分 = 只复述名词或
 * 半个机制；未命中 = 几乎无重叠、跑题、空/过短/纯符号。期望值在写夹具时
 * 按语义给出，不按实现输出反推；下面单独统计一致率。
 */
interface RecallFixture {
  id: string
  concept: string
  userText: string
  reference: string
  points: string[]
  expected: RecallVerdict
}

const GRADIENT = {
  reference:
    '梯度下降是一种优化算法，沿着损失函数梯度的反方向更新参数，学习率决定每次更新的步长，反复迭代直到损失收敛。',
  points: ['沿梯度反方向更新参数', '学习率决定步长', '反复迭代直到收敛'],
}

const OPPORTUNITY = {
  reference:
    '机会成本是选择某个方案时放弃的其他方案中价值最高的收益，它不进入会计账目，但决定实际决策。',
  points: ['放弃的其他方案中价值最高的收益', '不进入会计账目', '影响实际决策'],
}

const COMPOUND = {
  reference: '复利是把每一期利息计入本金后继续计息，因此本金随时间呈指数增长，期限越长差距越大。',
  points: ['利息计入本金继续计息', '本金随时间指数增长', '期限越长差距越大'],
}

const MARGINAL_UTILITY = {
  reference: '边际效用递减指每多消费一单位同种商品带来的新增满足感下降，所以需求曲线向右下方倾斜。',
  points: ['新增满足感逐单位下降', '需求曲线向右下方倾斜'],
}

const PHOTOSYNTHESIS = {
  reference: '光合作用利用光能把二氧化碳和水转化成葡萄糖并释放氧气，发生在叶绿体中。',
  points: ['利用光能', '二氧化碳和水变葡萄糖', '释放氧气', '发生在叶绿体'],
}

const SUPPLY_DEMAND = {
  reference: '供需均衡是供给量与需求量相等时的价格，价格高于均衡点会过剩，低于均衡点会短缺。',
  points: ['供给量与需求量相等', '高于均衡点过剩', '低于均衡点短缺'],
}

const ATTENTION = {
  reference:
    '自注意力让每个 token 根据 query 与 key 的相似度计算权重，再对 value 加权求和，因此能建模长距离依赖。',
  points: ['query 与 key 相似度算权重', '对 value 加权求和', '建模长距离依赖'],
}

const FEEDBACK = {
  reference: '负反馈回路在偏离目标时产生反向调节，使系统回到稳定状态；正反馈则放大偏离。',
  points: ['偏离目标时反向调节', '回到稳定状态', '正反馈放大偏离'],
}

const OCCAM = {
  reference: '奥卡姆剃刀主张在解释力相同时选择假设更少的方案，避免引入不必要的实体。',
  points: ['解释力相同时选假设更少', '避免不必要的实体'],
}

const MARGINAL_COST = {
  reference: '边际成本是多生产一单位产品增加的总成本，短期里先降后升，与固定成本无关。',
  points: ['多生产一单位增加的总成本', '短期先降后升', '与固定成本无关'],
}

const FIXTURES: RecallFixture[] = [
  // 命中 10 条：复制原文、同义复述、中英混排。
  {
    id: 'hit-copy',
    concept: '梯度下降',
    userText:
      '梯度下降是一种优化算法，沿着损失函数梯度的反方向更新参数，学习率决定每次更新的步长，反复迭代直到损失收敛。',
    ...GRADIENT,
    expected: 'hit',
  },
  {
    id: 'hit-paraphrase',
    concept: '梯度下降',
    userText: '梯度下降沿着损失函数梯度的反方向更新参数，学习率决定步长，迭代到损失收敛。',
    ...GRADIENT,
    expected: 'hit',
  },
  {
    id: 'hit-tight',
    concept: '梯度下降',
    userText: '梯度下降是优化算法，用梯度反方向更新参数，学习率控制步长，反复迭代到收敛。',
    ...GRADIENT,
    expected: 'hit',
  },
  {
    id: 'hit-opportunity',
    concept: '机会成本',
    userText:
      '机会成本是选择这个方案时放弃的其他方案里价值最高的收益，虽然不记进会计账目，但会影响真正的决策。',
    ...OPPORTUNITY,
    expected: 'hit',
  },
  {
    id: 'hit-compound',
    concept: '复利',
    userText: '复利就是把每期利息计入本金再计息，本金随时间指数增长，期限越长差距越大。',
    ...COMPOUND,
    expected: 'hit',
  },
  {
    id: 'hit-marginal-utility',
    concept: '边际效用递减',
    userText:
      '边际效用递减是说每多消费一单位同种商品，新增的满足感会下降，所以需求曲线向右下方倾斜。',
    ...MARGINAL_UTILITY,
    expected: 'hit',
  },
  {
    id: 'hit-photosynthesis-mixed',
    concept: '光合作用',
    userText: 'photosynthesis 用光能把二氧化碳和水变成葡萄糖，同时释放氧气，发生在叶绿体。',
    ...PHOTOSYNTHESIS,
    expected: 'hit',
  },
  {
    id: 'hit-attention-mixed',
    concept: '自注意力',
    userText:
      'self-attention 让每个 token 用 query 和 key 的相似度算权重，再对 value 加权求和，能建模长距离依赖。',
    ...ATTENTION,
    expected: 'hit',
  },
  {
    id: 'hit-feedback',
    concept: '反馈回路',
    userText: '负反馈回路在偏离目标时做反向调节，让系统回到稳定；正反馈会放大偏离。',
    ...FEEDBACK,
    expected: 'hit',
  },
  {
    id: 'hit-occam',
    concept: '奥卡姆剃刀',
    userText: '奥卡姆剃刀说解释力相同时选假设更少的方案，避免引入不必要的实体。',
    ...OCCAM,
    expected: 'hit',
  },

  // 部分 10 条：只复述名词或半个机制，缺少关键关系。
  {
    id: 'partial-gradient',
    concept: '梯度下降',
    userText: '梯度下降是一种优化算法，用来让损失函数变小。',
    ...GRADIENT,
    expected: 'partial',
  },
  {
    id: 'partial-opportunity',
    concept: '机会成本',
    userText: '机会成本是选择方案时放弃掉的收益，不一定记进账本。',
    ...OPPORTUNITY,
    expected: 'partial',
  },
  {
    id: 'partial-compound',
    concept: '复利',
    userText: '复利是把每期利息计入本金继续计息，所以本金会随时间不断增长。',
    ...COMPOUND,
    expected: 'partial',
  },
  {
    id: 'partial-marginal-utility',
    concept: '边际效用递减',
    userText: '边际效用递减就是每多消费一单位，满足感越来越低，越买越不想买。',
    ...MARGINAL_UTILITY,
    expected: 'partial',
  },
  {
    id: 'partial-photosynthesis',
    concept: '光合作用',
    userText: '光合作用利用光能把二氧化碳变成能量，同时放出氧气。',
    ...PHOTOSYNTHESIS,
    expected: 'partial',
  },
  {
    id: 'partial-attention',
    concept: '自注意力',
    userText: '自注意力让每个 token 分配不同的权重，再对结果加权。',
    ...ATTENTION,
    expected: 'partial',
  },
  {
    id: 'partial-feedback',
    concept: '反馈回路',
    userText: '负反馈回路会在偏离目标时调节系统。',
    ...FEEDBACK,
    expected: 'partial',
  },
  {
    id: 'partial-occam',
    concept: '奥卡姆剃刀',
    userText: '奥卡姆剃刀说解释力相同时，应该选假设更少的那个。',
    ...OCCAM,
    expected: 'partial',
  },
  {
    id: 'partial-marginal-cost',
    concept: '边际成本',
    userText: '边际成本就是每多生产一件产品增加的成本。',
    ...MARGINAL_COST,
    expected: 'partial',
  },
  {
    id: 'partial-supply-demand',
    concept: '供需均衡',
    userText: '供需均衡就是供给和需求相等时的价格。',
    ...SUPPLY_DEMAND,
    expected: 'partial',
  },

  // 未命中 10 条：跑题、只写名词、空/过短/纯符号、英文无关文本。
  {
    id: 'miss-gradient',
    concept: '梯度下降',
    userText: '牛顿第二定律说力等于质量乘以加速度。',
    ...GRADIENT,
    expected: 'miss',
  },
  {
    id: 'miss-opportunity',
    concept: '机会成本',
    userText: '欧姆定律说电流等于电压除以电阻。',
    ...OPPORTUNITY,
    expected: 'miss',
  },
  {
    id: 'miss-compound',
    concept: '复利',
    userText: '牛顿第一定律说物体不受外力时保持匀速直线运动。',
    ...COMPOUND,
    expected: 'miss',
  },
  {
    id: 'miss-marginal-utility',
    concept: '边际效用递减',
    userText: '需求定律说明价格越低买得越多。',
    ...MARGINAL_UTILITY,
    expected: 'miss',
  },
  {
    id: 'miss-supply-demand',
    concept: '供需均衡',
    userText: '机会成本是放弃的最高价值收益。',
    ...SUPPLY_DEMAND,
    expected: 'miss',
  },
  {
    id: 'miss-feedback-english',
    concept: '反馈回路',
    userText: 'Machine learning models need large datasets.',
    ...FEEDBACK,
    expected: 'miss',
  },
  {
    id: 'miss-photosynthesis-short',
    concept: '光合作用',
    userText: '光合作用',
    ...PHOTOSYNTHESIS,
    expected: 'miss',
  },
  {
    id: 'miss-empty',
    concept: '机会成本',
    userText: '',
    ...OPPORTUNITY,
    expected: 'miss',
  },
  {
    id: 'miss-punctuation',
    concept: '复利',
    userText: '……，。！？；：',
    ...COMPOUND,
    expected: 'miss',
  },
  {
    id: 'miss-symbols',
    concept: '反馈回路',
    userText: '★☆◆→……',
    ...FEEDBACK,
    expected: 'miss',
  },
]

test('夹具为 30 条，命中/部分/未命中各 10 条', () => {
  assert.equal(FIXTURES.length, 30)
  const counts: Record<RecallVerdict, number> = { hit: 0, partial: 0, miss: 0 }
  for (const fixture of FIXTURES) counts[fixture.expected] += 1
  assert.deepEqual(counts, { hit: 10, partial: 10, miss: 10 })
  assert.equal(new Set(FIXTURES.map((fixture) => fixture.id)).size, FIXTURES.length)
  for (const fixture of FIXTURES) {
    assert.ok(fixture.reference.length > 0, fixture.id)
    assert.ok(fixture.points.length > 0, fixture.id)
  }
})

test('30 条夹具与人工判定一致率不低于 80%', () => {
  const misses: string[] = []
  let matched = 0
  for (const fixture of FIXTURES) {
    const result = judgeRecall(fixture.userText, fixture.reference, fixture.points)
    if (result.verdict === fixture.expected) matched += 1
    else misses.push(`${fixture.id}: 期望 ${fixture.expected}，实际 ${result.verdict}`)
  }
  const rate = matched / FIXTURES.length
  console.log(`回忆夹具一致率：${matched}/${FIXTURES.length} = ${(rate * 100).toFixed(1)}%`)
  assert.ok(rate >= 0.8, `一致率 ${(rate * 100).toFixed(1)}% 低于 80%：${misses.join('；')}`)
})

test('明显正确的答案不得被判未命中', () => {
  for (const fixture of FIXTURES.filter((entry) => entry.expected === 'hit')) {
    const result = judgeRecall(fixture.userText, fixture.reference, fixture.points)
    assert.notEqual(result.verdict, 'miss', fixture.id)
  }
})

test('判定置信度按区间固定', () => {
  assert.equal(RECALL_VERDICT_CONFIDENCE.hit, 0.8)
  assert.equal(RECALL_VERDICT_CONFIDENCE.partial, 0.55)
  assert.equal(RECALL_VERDICT_CONFIDENCE.miss, 0.6)
  for (const fixture of FIXTURES) {
    const result = judgeRecall(fixture.userText, fixture.reference, fixture.points)
    assert.equal(result.confidence, RECALL_VERDICT_CONFIDENCE[result.verdict], fixture.id)
    assert.ok(result.similarity >= 0 && result.similarity <= 1, fixture.id)
  }
})

test('归一化：NFKC、小写、去空白与标点', () => {
  assert.equal(normalizeRecallText(' ＧＰＵ  加速！ '), 'gpu加速')
  assert.equal(normalizeRecallText('Query / Key。'), 'querykey')
  assert.equal(normalizeRecallText('…，。！？；：'), '')
  assert.equal(normalizeRecallText('★☆◆→'), '')
  assert.equal(countEffectiveChars('  ，。！ '), 0)
  assert.equal(countEffectiveChars('梯度下降'), 4)
  assert.equal(RECALL_MIN_CHARS, 8)
})

test('空输入与空参考文本返回 miss 且相似度为 0', () => {
  const empty = judgeRecall('', GRADIENT.reference, GRADIENT.points)
  assert.equal(empty.verdict, 'miss')
  assert.equal(empty.similarity, 0)
  assert.deepEqual(empty.missingPoints, [])

  const noReference = judgeRecall('梯度下降沿梯度反方向更新参数', '')
  assert.equal(noReference.verdict, 'miss')
  assert.equal(noReference.similarity, 0)

  const symbols = judgeRecall('★☆◆→……', GRADIENT.reference)
  assert.equal(symbols.verdict, 'miss')
  assert.equal(symbols.similarity, 0)
})

test('字符二元组边界：单字、完全相同与完全无关', () => {
  assert.equal(judgeRecall('梯度', '梯度').similarity, 1)
  assert.equal(judgeRecall('梯度', '梯度').verdict, 'hit')
  assert.equal(judgeRecall('光', '光').similarity, 1)
  assert.equal(judgeRecall('梯度下降', '学习率').similarity, 0)
  assert.equal(judgeRecall('梯度下降', '学习率').verdict, 'miss')
  // 阈值边界：命中 ≥0.35、部分 ≥0.18。
  assert.equal(RECALL_THRESHOLDS.hit, 0.35)
  assert.equal(RECALL_THRESHOLDS.partial, 0.18)
})

test('缺失要点最多 3 条，最缺的在前；命中时不报缺失', () => {
  // 「损失收敛」与用户文本有一点点重叠，应排在完全没提到的要点之后。
  const partial = judgeRecall('梯度下降沿着损失函数梯度反方向更新参数。', GRADIENT.reference, [
    '学习率决定步长',
    '损失收敛',
    '反复迭代直到收敛',
    '需要二阶导数信息',
  ])
  assert.equal(partial.verdict, 'partial')
  assert.equal(partial.missingPoints.length, RECALL_MAX_MISSING_POINTS)
  // 前三条完全没写到的要点占满名额，稍有重叠的「损失收敛」被截掉。
  for (const point of ['学习率决定步长', '反复迭代直到收敛', '需要二阶导数信息']) {
    assert.ok(partial.missingPoints.includes(point), point)
  }
  assert.ok(!partial.missingPoints.includes('损失收敛'))

  const hit = judgeRecall(
    '梯度下降是一种优化算法，沿着损失函数梯度的反方向更新参数，学习率决定每次更新的步长，反复迭代直到损失收敛。',
    GRADIENT.reference,
    GRADIENT.points,
  )
  assert.equal(hit.verdict, 'hit')
  assert.deepEqual(hit.missingPoints, [])
})

test('finalRating 九种组合：只降不升、最多降一档', () => {
  const order: RecallSelfRating[] = ['forgot', 'hazy', 'remembered']
  const expected: Record<RecallSelfRating, Record<RecallVerdict, RecallSelfRating>> = {
    remembered: { hit: 'remembered', partial: 'hazy', miss: 'hazy' },
    hazy: { hit: 'hazy', partial: 'hazy', miss: 'forgot' },
    forgot: { hit: 'forgot', partial: 'forgot', miss: 'forgot' },
  }
  for (const self of order) {
    for (const verdict of ['hit', 'partial', 'miss'] as RecallVerdict[]) {
      const final = finalRating(self, verdict)
      assert.equal(final, expected[self][verdict], `${self} + ${verdict}`)
      const drop = order.indexOf(self) - order.indexOf(final)
      assert.ok(drop >= 0, `${self} + ${verdict} 不允许升级`)
      assert.ok(drop <= 1, `${self} + ${verdict} 最多降一档`)
    }
  }
  // ACCEPTANCE Q1-2.2 的三个边界。
  assert.equal(finalRating('forgot', 'hit'), 'forgot')
  assert.equal(finalRating('remembered', 'miss'), 'hazy')
  assert.equal(finalRating('hazy', 'miss'), 'forgot')
})
