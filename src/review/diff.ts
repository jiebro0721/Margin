export interface Run {text: string; changed: boolean}
type Pair = {before: Run[]; after: Run[]}

function append(runs: Run[], part: string, changed: boolean) {
  if (!part) return
  const last = runs.at(-1)
  if (last?.changed === changed) last.text += part
  else runs.push({text: part, changed})
}

const graphemes = new Intl.Segmenter('zh', {granularity: 'grapheme'})
const split = (s: string) => Array.from(graphemes.segment(s), item => item.segment)

/** Produce lossless runs. A bounded LCS keeps emoji intact while finding multiple edits on one line. */
export function textDiff(before: string, after: string): Pair {
  const pair: Pair = {before: [], after: []}
  const same = (s: string) => {append(pair.before, s, false); append(pair.after, s, false)}
  if (before === after) {
    same(before)
    return pair
  }
  // Literal escaping can expand a short source range manyfold. Keep the full strings visible
  // without materialising millions of grapheme objects for an oversized replacement.
  if (before.length + after.length > 512_000) {
    append(pair.before, before, true)
    append(pair.after, after, true)
    return pair
  }
  const a = split(before), b = split(after)
  let start = 0, m = a.length, n = b.length
  while (start < m && start < n && a[start] === b[start]) start++
  while (m > start && n > start && a[m - 1] === b[n - 1]) {m--; n--}
  same(a.slice(0, start).join(''))
  // For long rewrites use short common strings as anchors instead of allocating a quadratic table.
  const width = n - start + 1, cells = (m - start + 1) * width
  if (cells > 600_000) {
    const positions = new Map<string, number>()
    for (let j = start; j + 8 <= n; j += 8) {
      const key = b.slice(j, j + 8).join('')
      positions.set(key, positions.has(key) ? -1 : j)
    }
    let x = start, y = start
    for (let i = start; i + 8 <= m; i++) {
      const j = positions.get(a.slice(i, i + 8).join(''))
      if (j === undefined || j < y) continue
      let l = i, r = j
      while (l > x && r > y && a[l - 1] === b[r - 1]) {l--; r--}
      append(pair.before, a.slice(x, l).join(''), true)
      append(pair.after, b.slice(y, r).join(''), true)
      x = i + 8; y = j + 8
      while (x < m && y < n && a[x] === b[y]) {x++; y++}
      same(a.slice(l, x).join(''))
      i = x - 1
    }
    append(pair.before, a.slice(x, m).join(''), true)
    append(pair.after, b.slice(y, n).join(''), true)
  } else {
    const lengths = new Uint32Array(cells)
    const at = (i: number, j: number) => (i - start) * width + j - start
    for (let i = m - 1; i >= start; i--) for (let j = n - 1; j >= start; j--) {
      lengths[at(i, j)] = a[i] === b[j] ? 1 + lengths[at(i + 1, j + 1)] : Math.max(lengths[at(i + 1, j)], lengths[at(i, j + 1)])
    }
    let i = start, j = start
    while (i < m || j < n) {
      if (i < m && j < n && a[i] === b[j]) {same(a[i++]); j++}
      else if (j >= n || (i < m && lengths[at(i + 1, j)] >= lengths[at(i, j + 1)])) append(pair.before, a[i++], true)
      else append(pair.after, b[j++], true)
    }
  }
  same(a.slice(m).join(''))
  return pair
}
