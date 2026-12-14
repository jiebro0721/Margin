// KaTeX emits spacing characters. OMML m:acc uses combining characters.
const accents = [
  ['ˉ','\u0304','bar'], ['^','\u0302','hat'], ['~','\u0303','tilde'],
  ['˙','\u0307','dot'], ['¨','\u0308','ddot'], ['\u20d7','\u20d7','vec'],
  ['˘','\u0306','breve'], ['ˇ','\u030c','check'], ['ˊ','\u0301','acute'],
  ['ˋ','\u0300','grave'], ['˚','\u030a','mathring'], ['←','\u20d6','overleftarrow'],
]
export const wordAccents = new Map(accents.map(([mark,chr])=>[mark,chr]))
wordAccents.set('→','\u20d7')
export const texAccents = new Map(accents.flatMap(([mark,chr,command])=>[[chr,command] as const,[mark,command] as const]))
texAccents.set('\u0305','overline')
