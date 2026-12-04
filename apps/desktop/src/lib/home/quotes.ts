export interface Quote {
  text: string
  author: string
  source?: string
}

export const QUOTES: readonly Quote[] = [
  { text: '学而不思则罔，思而不学则殆。', author: '孔子', source: '论语·为政' },
  { text: '温故而知新，可以为师矣。', author: '孔子', source: '论语·为政' },
  { text: '知之者不如好之者，好之者不如乐之者。', author: '孔子', source: '论语·雍也' },
  { text: '敏而好学，不耻下问。', author: '孔子', source: '论语·公冶长' },
  { text: '三人行，必有我师焉。', author: '孔子', source: '论语·述而' },
  { text: '知之为知之，不知为不知，是知也。', author: '孔子', source: '论语·为政' },
  { text: '学而时习之，不亦说乎。', author: '孔子', source: '论语·学而' },
  { text: '千里之行，始于足下。', author: '老子', source: '道德经' },
  { text: '知人者智，自知者明。', author: '老子', source: '道德经' },
  { text: '为学日益，为道日损。', author: '老子', source: '道德经' },
  { text: '吾生也有涯，而知也无涯。', author: '庄子', source: '庄子·养生主' },
  { text: '水之积也不厚，则其负大舟也无力。', author: '庄子', source: '庄子·逍遥游' },
  { text: '不积跬步，无以至千里；不积小流，无以成江海。', author: '荀子', source: '劝学' },
  { text: '锲而舍之，朽木不折；锲而不舍，金石可镂。', author: '荀子', source: '劝学' },
  { text: '学然后知不足，教然后知困。', author: '礼记', source: '学记' },
  { text: '博学之，审问之，慎思之，明辨之，笃行之。', author: '礼记', source: '中庸' },
  { text: '尽信书，则不如无书。', author: '孟子', source: '孟子·尽心下' },
  { text: '业精于勤，荒于嬉；行成于思，毁于随。', author: '韩愈', source: '进学解' },
  { text: '读书患不多，思义患不明。', author: '韩愈', source: '赠别元十八协律' },
  { text: '读书破万卷，下笔如有神。', author: '杜甫', source: '奉赠韦左丞丈二十二韵' },
  { text: '旧书不厌百回读，熟读深思子自知。', author: '苏轼', source: '送安惇秀才失解西归' },
  { text: '问渠那得清如许，为有源头活水来。', author: '朱熹', source: '观书有感' },
  { text: '读书之法，在循序而渐进，熟读而精思。', author: '朱熹', source: '读书之要' },
  { text: '纸上得来终觉浅，绝知此事要躬行。', author: '陆游', source: '冬夜读书示子聿' },
  { text: '好读书，不求甚解；每有会意，便欣然忘食。', author: '陶渊明', source: '五柳先生传' },
  { text: '奇文共欣赏，疑义相与析。', author: '陶渊明', source: '移居' },
  { text: '书犹药也，善读之可以医愚。', author: '刘向', source: '说苑' },
  { text: '知是行之始，行是知之成。', author: '王阳明', source: '传习录' },
  { text: '黑发不知勤学早，白首方悔读书迟。', author: '颜真卿', source: '劝学' },
  { text: '读书不觉已春深，一寸光阴一寸金。', author: '王贞白', source: '白鹿洞二首' },
]

export const quoteOfDay = (date = new Date()): Quote => {
  const start = new Date(date.getFullYear(), 0, 0)
  const day = Math.floor((date.getTime() - start.getTime()) / 86_400_000)
  return QUOTES[Math.abs(day) % QUOTES.length]
}
