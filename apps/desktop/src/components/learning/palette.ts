// 学习域共享色板：唯一事实源在 styles.css 的 --spine-* / --mastery-* token。
// 本文件只做 token 引用聚合，禁止在此写颜色字面量（设计标准治理 §3.1/§5）。
// 消费方式均为 DOM 内联 style，var() 由浏览器解析，暗色主题随 token 覆盖生效。

export const SPINE_COLORS = [
  'var(--spine-1)',
  'var(--spine-2)',
  'var(--spine-3)',
  'var(--spine-4)',
  'var(--spine-5)',
] as const

export const DIST_COLORS = {
  untested: 'var(--mastery-untested)',
  weak: 'var(--mastery-weak)',
  learning: 'var(--mastery-learning)',
  solid: 'var(--mastery-solid)',
  mastered: 'var(--mastery-mastered)',
} as const
