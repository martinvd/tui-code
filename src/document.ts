import { readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { errorCode, errorMessage } from "./errors.ts"

/** An open file: its lines, or why it can't be shown. */
export interface Doc {
  path: string
  lines: string[]
  /** Set when the file is binary, too large, or unreadable. Then `lines` is empty. */
  notice: string
  bytes: number
  /** The widest line in columns, roughly: how far the view scrolls sideways. */
  width: number
  /** The line break the file uses: CRLF when any line ends with one. */
  eol: "\n" | "\r\n"
  /** Whether the file ends with a line break. */
  finalNewline: boolean
  /** When the file last changed on disk, in milliseconds. */
  mtime: number
}

const MAX_BYTES = 16 * 1024 * 1024
const CACHE_SIZE = 32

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
  const doc: Doc = { path, lines: [], notice: "", bytes: 0, width: 0, eol: "\n", finalNewline: false, mtime: 0 }
  try {
    const stat = statSync(resolve(root, path))
    doc.bytes = stat.size
    doc.mtime = stat.mtimeMs
    if (!stat.isFile()) {
      doc.notice = "Not a regular file."
      return doc
    }
    if (stat.size > MAX_BYTES) {
      doc.notice = `This file is ${sizeLabel(stat.size)}, too large to show.`
      return doc
    }
    const buffer = readFileSync(resolve(root, path))
    if (buffer.subarray(0, 8000).includes(0)) {
      doc.notice = `Binary file, ${sizeLabel(stat.size)}.`
      return doc
    }
    const lines = buffer.toString("utf8").split("\n")
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop()
      doc.finalNewline = true
    }
    let width = 0
    for (let index = 0; index < lines.length; index++) {
      let line = lines[index] as string
      if (line.endsWith("\r")) {
        line = line.slice(0, -1)
        lines[index] = line
        doc.eol = "\r\n"
      }
      if (line.length > width) {
        width = line.length
      }
    }
    doc.lines = lines
    // Tabs widen a line; the bound only needs to be generous, not exact.
    doc.width = width * 2
  } catch (error) {
    doc.notice =
      errorCode(error) === "ENOENT"
        ? "This file doesn't exist."
        : `Can't read this file: ${errorMessage(error)}`
  }
  return doc
}

/** The file at `path`, relative to `root` or absolute. */
export function openDoc(root: string, path: string): Doc {
  const key = resolve(root, path)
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

/** Drops one file from the cache, so it is read again. */
export function forgetDoc(root: string, path: string) {
  cache.delete(resolve(root, path))
}

export function forgetDocs(root: string, folder: string) {
  const at = resolve(root, folder)
  for (const key of cache.keys()) {
    if (dirname(key) === at) {
      cache.delete(key)
    }
  }
}
