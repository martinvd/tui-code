import { readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { codePointWidth } from "tui"

/** An open file: its lines, or why it can't be shown. */
export interface Doc {
  path: string
  lines: string[]
  /** Set when the file is binary, too large, or unreadable. Then `lines` is empty. */
  notice: string
  bytes: number
  /** The widest line in columns, roughly: how far the view scrolls sideways. */
  width: number
}

const MAX_BYTES = 16 * 1024 * 1024
const CACHE_SIZE = 32
const TAB = 4

const cache = new Map<string, Doc>()

function sizeLabel(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function read(root: string, path: string): Doc {
  const doc: Doc = { path, lines: [], notice: "", bytes: 0, width: 0 }
  try {
    const stat = statSync(join(root, path))
    doc.bytes = stat.size
    if (!stat.isFile()) {
      doc.notice = "Not a regular file."
      return doc
    }
    if (stat.size > MAX_BYTES) {
      doc.notice = `This file is ${sizeLabel(stat.size)}, too large to show.`
      return doc
    }
    const buffer = readFileSync(join(root, path))
    if (buffer.subarray(0, 8000).includes(0)) {
      doc.notice = `Binary file, ${sizeLabel(stat.size)}.`
      return doc
    }
    const lines = buffer.toString("utf8").split("\n")
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop()
    }
    let width = 0
    for (let index = 0; index < lines.length; index++) {
      let line = lines[index] as string
      if (line.endsWith("\r")) {
        line = line.slice(0, -1)
        lines[index] = line
      }
      if (line.length > width) {
        width = line.length
      }
    }
    doc.lines = lines
    // Tabs widen a line; the bound only needs to be generous, not exact.
    doc.width = width * 2
  } catch (error) {
    doc.notice = `Can't read this file: ${(error as Error).message}`
  }
  return doc
}

/**
 * Reads a file once and keeps the most recent ones, so moving between files is instant. Kept by
 * full path: the same relative path names another file once the root changes.
 */
export function openDoc(root: string, path: string): Doc {
  const key = join(root, path)
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const doc = read(root, path)
  cache.set(key, doc)
  if (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  return doc
}

export function describe(doc: Doc) {
  return sizeLabel(doc.bytes)
}

const PLAIN = /^[\x20-\x7e]*$/

/**
 * The part of a line that shows from column `skip`, at most `columns` wide: tabs expanded to the
 * next stop, control characters shown as `·`, and no wide character split at either edge.
 */
export function visibleSlice(line: string, skip: number, columns: number): string {
  if (PLAIN.test(line)) {
    return line.slice(skip, skip + columns)
  }
  let out = ""
  let column = 0
  const end = skip + columns
  for (const char of line) {
    if (column >= end) {
      break
    }
    const code = char.codePointAt(0) as number
    if (char === "\t") {
      const stop = TAB - (column % TAB)
      for (let space = 0; space < stop; space++) {
        if (column >= skip && column < end) {
          out += " "
        }
        column++
      }
      continue
    }
    const shown = code < 0x20 || code === 0x7f ? "·" : char
    const width = code < 0x20 || code === 0x7f ? 1 : codePointWidth(code)
    if (column >= skip && column + width <= end) {
      out += shown
    } else if (column < skip && column + width > skip) {
      // A wide character cut by the left edge: pad the half that shows.
      out += " ".repeat(column + width - skip)
    }
    column += width
  }
  return out
}

/** Forgets the files read from `folder`, so the next look reads them again. */
export function forgetDocs(root: string, folder: string) {
  const at = join(root, folder)
  for (const key of [...cache.keys()]) {
    if (dirname(key) === at) {
      cache.delete(key)
    }
  }
}
