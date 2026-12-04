export const CHROME_MESSAGES = [
  '上一页',
  '下一页',
  '书库',
  '书库还是空的',
  '书签',
  '删除',
  '删除书签',
  '删除书籍？',
  '应用界面语言',
  '导入书籍',
  '快速添加书签',
  '打开',
  '操作失败',
  '目录',
  '继续阅读',
  '跟随系统（{name}）',
  '返回书库',
  '还没有书签。读到想记住的地方，点上面的按钮存一个。',
  '这本书打开失败了',
  '加载中…',
] as const

export type ChromeMessage = (typeof CHROME_MESSAGES)[number]
