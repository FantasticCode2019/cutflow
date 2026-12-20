const digits = '零一二三四五六七八九'
export function numberOf(word: string) {
  if (/^[\d.]+$/.test(word)) return Number(word)
  const [whole, fraction] = word.replace(/两/g, '二').replace(/〇/g, '零').split('点')
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
  let sum = 0
  let current = 0
  for (const char of whole) {
    if (units[char]) {
      sum += (current || 1) * units[char]
      current = 0
    } else current = current * 10 + digits.indexOf(char)
  }
  return sum + current + (fraction ? Number('0.' + [...fraction].map((c) => digits.indexOf(c)).join('')) : 0)
}

export function normalizeCommand(command: string) {
  return command
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s/g, '')
    .replace(/分贝/g, 'db')
    .replace(/负(?=[\d零〇一二两三四五六七八九十百])/g, '-')
    .replace(/百分之([\d.零〇一二两三四五六七八九十百点]+)/g, (_, n) => numberOf(n) + '%')
    .replace(
      /[零〇一二两三四五六七八九十百千点]+(?=分|毫秒|秒|倍|%|成|db|lufs|[到至]第?[\d零一二两三四五六七八九十])/g,
      (n) => (n === '点' ? n : String(numberOf(n))),
    )
    .replace(/半秒/g, '0.5秒')
    .replace(
      /(\d+(?::\d+){1,2}(?:\.\d+)?)秒?/g,
      (_, stamp: string) => stamp.split(':').reduce((n, part) => n * 60 + Number(part), 0) + '秒',
    )
    .replace(/(\d+)分(?:钟)?(?:(\d+(?:\.\d+)?)秒)?/g, (_, m, s) => Number(m) * 60 + Number(s ?? 0) + '秒')
    .replace(/(\d)s(?![a-z])/g, '$1秒')
    .replace(/秒钟/g, '秒')
}
