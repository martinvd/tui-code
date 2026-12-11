import assert from "node:assert/strict"
import { test } from "node:test"
import { codePointWidth } from "tui"
import { carry, columnOf, indexAt, visibleSlice } from "../src/columns.ts"
import { settings } from "../src/settings.ts"

/** Columns measured from the line's start, with nothing kept: what the fast paths must agree with. */
function slowColumnOf(line: string, col: number) {
  let column = 0
  let index = 0
  for (const char of line) {
    if (index >= col) {
      break
    }
    const code = char.codePointAt(0) as number
    column += code === 9 ? settings.tabSize - (column % settings.tabSize) : code < 0x20 || code === 0x7f ? 1 : codePointWidth(code)
    index += char.length
  }
  return column
}

// A seeded generator, so a failure can be run again.
let seed = 42
function random(below: number) {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed % below
}

const PIECES = ["a", "b", " ", "\t", "é", "漢", "😀", "{", "\x01", "xyz"]

function randomText(length: number) {
  let out = ""
  while (out.length < length) {
    out += PIECES[random(PIECES.length)]
  }
  return out
}

/** A code point boundary at or before `index`. */
function boundary(line: string, index: number) {
  const low = line.charCodeAt(index)
  return index > 0 && low >= 0xdc00 && low <= 0xdfff ? index - 1 : index
}

function check(line: string, label: string) {
  for (let probe = 0; probe < 40; probe++) {
    const col = boundary(line, random(line.length + 1))
    const column = slowColumnOf(line, col)
    assert.equal(columnOf(line, col), column, `${label}: columnOf at ${col}`)
    // Every character here takes at least one column, so the column a character starts at finds it again.
    assert.equal(indexAt(line, column), col, `${label}: indexAt ${column}`)
    const skip = random(slowColumnOf(line, line.length) + 1)
    const slice = visibleSlice(line, skip, 30)
    assert.ok(slice.length > 0 || skip >= slowColumnOf(line, line.length) - 1, `${label}: slice at ${skip}`)
  }
}

for (const kind of ["mixed", "ascii", "no tabs"]) {
  test(`edits in a long ${kind} line keep columns right`, () => {
    const make = (length: number) =>
      kind === "ascii" ? "x".repeat(length) : kind === "no tabs" ? randomText(length).replaceAll("\t", "-") : randomText(length)
    let line = make(20000)
    check(line, "fresh")
    for (let round = 0; round < 60; round++) {
      const at = boundary(line, random(line.length))
      const removed = boundary(line, Math.min(line.length, at + random(5))) - at
      const inserted = round % 7 === 0 ? make(3000) : make(random(4))
      const next = line.slice(0, at) + inserted + line.slice(at + Math.max(0, removed))
      carry(line, next, at, Math.max(0, removed), inserted)
      line = next
      check(line, `round ${round}`)
    }
  })
}

/** The slice measured from the line's start, as it was before lines kept checkpoints. */
function slowSlice(line: string, skip: number, columns: number) {
  let out = ""
  let column = 0
  const end = skip + columns
  for (const char of line) {
    if (column >= end) {
      break
    }
    const code = char.codePointAt(0) as number
    if (code === 9) {
      const stop = settings.tabSize - (column % settings.tabSize)
      for (let space = 0; space < stop; space++, column++) {
        if (column >= skip && column < end) {
          out += " "
        }
      }
      continue
    }
    const control = code < 0x20 || code === 0x7f
    const width = control ? 1 : codePointWidth(code)
    if (column >= skip && column + width <= end) {
      out += control ? "·" : char
    } else if (column < skip && column + width > skip) {
      out += " ".repeat(column + width - skip)
    }
    column += width
  }
  return out
}

test("a long line's slices match the same slices measured from the start", () => {
  let line = randomText(50000)
  const width = slowColumnOf(line, line.length)
  for (let probe = 0; probe < 200; probe++) {
    const skip = random(width)
    assert.equal(visibleSlice(line, skip, 30), slowSlice(line, skip, 30), `at column ${skip}`)
  }
  // And after edits carried over.
  for (let round = 0; round < 20; round++) {
    const at = boundary(line, random(line.length))
    const inserted = randomText(random(5))
    const next = line.slice(0, at) + inserted + line.slice(at)
    carry(line, next, at, 0, inserted)
    line = next
    const skip = random(slowColumnOf(line, line.length))
    assert.equal(visibleSlice(line, skip, 30), slowSlice(line, skip, 30), `round ${round} at column ${skip}`)
  }
})
