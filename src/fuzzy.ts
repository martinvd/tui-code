/**
 * Scores `path` against `query` as a subsequence, case ignored: higher is better, -1 when the
 * letters don't all appear in order. Matches in the file name, at word starts, and in a row score
 * higher, so `appts` finds `src/app.ts` before `src/apps/test.ts`.
 */
export function fuzzyScore(path: string, query: string): number {
  if (query === "") {
    return 0
  }
  const lower = path.toLowerCase()
  const nameStart = lower.lastIndexOf("/") + 1
  let score = 0
  let from = 0
  let last = -2
  for (let index = 0; index < query.length; index++) {
    const char = query[index] as string
    const at = lower.indexOf(char, from)
    if (at < 0) {
      return -1
    }
    let points = 1
    if (at === last + 1) {
      points += 4
    }
    const before = at === 0 ? "/" : (lower[at - 1] as string)
    if (before === "/" || before === "-" || before === "_" || before === "." || before === " ") {
      points += 3
    }
    if (at >= nameStart) {
      points += 2
    }
    score += points
    last = at
    from = at + 1
  }
  // Shorter paths win ties.
  return score * 1000 - path.length
}

/** The best `limit` paths for `query`, best first. */
export function fuzzyFind(paths: readonly string[], query: string, limit: number): string[] {
  const needle = query.toLowerCase().replace(/\s+/g, "")
  if (needle === "") {
    return paths.slice(0, limit)
  }
  const scored: { path: string; score: number }[] = []
  for (const path of paths) {
    const score = fuzzyScore(path, needle)
    if (score >= 0) {
      scored.push({ path, score })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((entry) => entry.path)
}
