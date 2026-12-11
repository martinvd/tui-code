import { codePointWidth } from "tui"
import { settings } from "./settings.ts"

// Where text lands on screen: tabs go to the next stop, wide characters take two columns, and
// control characters show as one `·`. A column is found by walking the line from its start, so a
// long line keeps checkpoints along it, and one that is plain ASCII needs no walking at all.

const PLAIN = /^[\x20-\x7e]*$/
/** Lines shorter than this are walked from the start: cheaper than keeping anything for them. */
const LONG = 1024
/** How far apart a long line's checkpoints are, in UTF-16 units: the most any lookup walks. */
const STEP = 1024
/** How much text the measured lines may add up to, in UTF-16 units, before the oldest are dropped. */
const BUDGET = 64 * 1024 * 1024

interface Metrics {
  line: string
  tabSize: number
  /** Printable ASCII only: every column is its index. */
  plain: boolean
  /** Whether it has a tab, whose width depends on where it starts. */
  tabs: boolean
  /** Checkpoints: the index of a character, and the column it starts at. */
  indexes: number[]
  columns: number[]
}

/** The long lines measured last, newest first. */
const recent: Metrics[] = []
let kept = 0

function widthAt(code: number, column: number) {
  if (code === 9) {
    return settings.tabSize - (column % settings.tabSize)
  }
  return code < 0x20 || code === 0x7f ? 1 : codePointWidth(code)
}

function find(line: string): Metrics | null {
  for (const each of recent) {
    // Strings of different lengths compare at once; the same string compares by reference.
    if (each.line.length === line.length && each.line === line && each.tabSize === settings.tabSize) {
      return each
    }
  }
  return null
}

function keep(made: Metrics) {
  recent.unshift(made)
  kept += made.line.length
  while (kept > BUDGET && recent.length > 1) {
    kept -= (recent.pop() as Metrics).line.length
  }
}

function forget(line: string) {
  const at = recent.findIndex((each) => each.line === line)
  if (at >= 0) {
    kept -= line.length
    recent.splice(at, 1)
  }
}

/** Adds checkpoints from `index` at `column` up to `end`. Returns the column at `end`. */
function measure(made: Metrics, index: number, column: number, end: number) {
  const line = made.line
  let next = (made.indexes[made.indexes.length - 1] as number) + STEP
  while (index < end) {
    if (index >= next) {
      made.indexes.push(index)
      made.columns.push(column)
      next = index + STEP
    }
    const code = line.codePointAt(index) as number
    column += widthAt(code, column)
    index += code > 0xffff ? 2 : 1
  }
  return column
}

/** A long line's checkpoints, measured once and kept; null for a short line. */
function metrics(line: string): Metrics | null {
  if (line.length < LONG) {
    return null
  }
  const found = find(line)
  if (found) {
    return found
  }
  const plain = PLAIN.test(line)
  const made: Metrics = { line, tabSize: settings.tabSize, plain, tabs: !plain && line.includes("\t"), indexes: [0], columns: [0] }
  if (!plain) {
    measure(made, 0, 0, line.length)
  }
  keep(made)
  return made
}

/**
 * Measures `after`, made from `before` by replacing `removed` characters at `at` with `inserted`,
 * from what `before`'s measurements already know: typing in a long line measures only the typing.
 */
export function carry(before: string, after: string, at: number, removed: number, inserted: string) {
  const old = after.length >= LONG ? find(before) : null
  if (!old) {
    return
  }
  const tailBefore = at + removed
  const tailAfter = at + inserted.length
  const plain = old.plain && PLAIN.test(inserted)
  const tabs = old.tabs || inserted.includes("\t")
  const made: Metrics = { line: after, tabSize: old.tabSize, plain, tabs, indexes: [0], columns: [0] }
  if (!plain) {
    // A plain line keeps no checkpoints: every column is its index, so make them up.
    const oldIndexes = old.plain ? Array.from({ length: Math.floor(before.length / STEP) + 1 }, (_, step) => step * STEP) : old.indexes
    const oldColumns = old.plain ? oldIndexes : old.columns
    // The checkpoints before the change stay; the inserted text is measured from the last of them.
    const head = floor(oldIndexes, at)
    made.indexes = oldIndexes.slice(0, head + 1)
    made.columns = oldColumns.slice(0, head + 1)
    const column = measure(made, made.indexes[head] as number, made.columns[head] as number, tailAfter)
    // The rest moves over as a block, unless tabs after it would now land on other stops.
    const shift = column - columnOf(before, tailBefore)
    if (!old.tabs || shift % old.tabSize === 0) {
      for (let index = floor(oldIndexes, tailBefore); index < oldIndexes.length; index++) {
        const was = oldIndexes[index] as number
        if (was > tailBefore) {
          made.indexes.push(was - tailBefore + tailAfter)
          made.columns.push((oldColumns[index] as number) + shift)
        }
      }
    } else {
      measure(made, tailAfter, column, after.length)
    }
  }
  forget(before)
  keep(made)
}

/** The last checkpoint at or before `value` in a sorted list. */
function floor(list: number[], value: number) {
  let low = 0
  let high = list.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if ((list[middle] as number) <= value) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return low
}

/** The display column where the character at `col` starts. */
export function columnOf(line: string, col: number) {
  const known = metrics(line)
  if (known?.plain) {
    return Math.min(col, line.length)
  }
  const at = known ? floor(known.indexes, col) : 0
  let index = known ? (known.indexes[at] as number) : 0
  let column = known ? (known.columns[at] as number) : 0
  while (index < col && index < line.length) {
    const code = line.codePointAt(index) as number
    column += widthAt(code, column)
    index += code > 0xffff ? 2 : 1
  }
  return column
}

/** The index in `line` whose display column is nearest `column`, not past it. */
export function indexAt(line: string, column: number) {
  const known = metrics(line)
  if (known?.plain) {
    return Math.min(Math.max(0, column), line.length)
  }
  const start = known ? floor(known.columns, column) : 0
  let index = known ? (known.indexes[start] as number) : 0
  let at = known ? (known.columns[start] as number) : 0
  while (index < line.length) {
    const code = line.codePointAt(index) as number
    const size = code > 0xffff ? 2 : 1
    const width = widthAt(code, at)
    if (at + width > column) {
      // Land on whichever edge of the character is nearer.
      return column - at > width / 2 ? index + size : index
    }
    at += width
    index += size
  }
  return line.length
}

/**
 * The part of a line that shows from column `skip`, at most `columns` wide: tabs expanded to the
 * next stop, control characters shown as `·`, and no wide character split at either edge.
 */
export function visibleSlice(line: string, skip: number, columns: number): string {
  const known = metrics(line)
  if (known ? known.plain : PLAIN.test(line)) {
    return line.slice(skip, skip + columns)
  }
  const start = known ? floor(known.columns, skip) : 0
  let index = known ? (known.indexes[start] as number) : 0
  let column = known ? (known.columns[start] as number) : 0
  let out = ""
  const end = skip + columns
  while (index < line.length && column < end) {
    const code = line.codePointAt(index) as number
    const size = code > 0xffff ? 2 : 1
    if (code === 9) {
      const stop = settings.tabSize - (column % settings.tabSize)
      for (let space = 0; space < stop; space++) {
        if (column >= skip && column < end) {
          out += " "
        }
        column++
      }
      index += size
      continue
    }
    const control = code < 0x20 || code === 0x7f
    const width = control ? 1 : codePointWidth(code)
    if (column >= skip && column + width <= end) {
      out += control ? "·" : line.slice(index, index + size)
    } else if (column < skip && column + width > skip) {
      // A wide character cut by the left edge: pad the half that shows.
      out += " ".repeat(column + width - skip)
    }
    column += width
    index += size
  }
  return out
}

/**
 * Turns the UTF-16 indexes in `data`, `count` triples of start, end and kind in order along the
 * line, into the display columns they start at, in place: one walk along the line for all of them.
 */
export function spansToColumns(line: string, data: Int32Array, count: number) {
  if (count === 0) {
    return
  }
  const known = metrics(line)
  if (known ? known.plain : PLAIN.test(line)) {
    return
  }
  const first = data[0] as number
  const at = known ? floor(known.indexes, first) : 0
  let index = known ? (known.indexes[at] as number) : 0
  let column = known ? (known.columns[at] as number) : 0
  for (let span = 0; span < count; span++) {
    for (let side = 0; side < 2; side++) {
      const slot = span * 3 + side
      const target = data[slot] as number
      while (index < target && index < line.length) {
        const code = line.codePointAt(index) as number
        column += widthAt(code, column)
        index += code > 0xffff ? 2 : 1
      }
      data[slot] = column
    }
  }
}

/** Lines longer than this wrap every `width` columns, not at spaces: they're never walked. */
const WRAP_WALK = 4096

/**
 * How a line wraps to a width: how many screen rows it takes, and the display column each starts
 * at. A line longer than `WRAP_WALK` breaks every `width` columns, so its starts aren't listed.
 */
export interface Wrapped {
  count: number
  starts: number[]
}

export function createWrapped(): Wrapped {
  return { count: 1, starts: [0] }
}

/**
 * Wraps `line` to rows `width` columns wide, into `into`. Rows break after a space or tab where
 * one is, and inside a word only when the word is wider than the row. Spaces that reach past the
 * edge stay on their row, out of sight, as editors do.
 */
export function wrapLine(line: string, width: number, into: Wrapped): Wrapped {
  const starts = into.starts
  starts.length = 0
  width = Math.max(1, width)
  if (line.length > WRAP_WALK) {
    into.count = Math.max(1, Math.ceil(columnOf(line, line.length) / width))
    return into
  }
  starts.push(0)
  into.count = 1
  if (line.length <= width && PLAIN.test(line)) {
    return into
  }
  let index = 0
  let column = 0
  let start = 0
  /** The column after the last space on this row, where it can break. */
  let after = -1
  while (index < line.length) {
    const code = line.codePointAt(index) as number
    const size = code > 0xffff ? 2 : 1
    const space = code === 32 || code === 9
    const w = widthAt(code, column)
    if (!space && column + w > start + width && column > start) {
      start = after > start ? after : column
      if (column + w > start + width && column > start) {
        start = column
      }
      starts.push(start)
      after = -1
    }
    if (space) {
      after = column + w
    }
    column += w
    index += size
  }
  into.count = starts.length
  return into
}

/** The display column row `row` of a wrapped line starts at. */
export function rowStart(wrapped: Wrapped, width: number, row: number) {
  return wrapped.starts.length > 0 ? (wrapped.starts[row] ?? 0) : row * Math.max(1, width)
}

/** The row of a wrapped line that display column `column` is on. */
export function rowOf(wrapped: Wrapped, width: number, column: number) {
  const starts = wrapped.starts
  if (starts.length === 0) {
    return Math.min(wrapped.count - 1, Math.floor(column / Math.max(1, width)))
  }
  let row = 0
  while (row + 1 < starts.length && (starts[row + 1] as number) <= column) {
    row++
  }
  return row
}
