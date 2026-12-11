import { carry, columnOf, indexAt } from "./columns.ts"
import { settings } from "./settings.ts"
import { type Syntax, shiftStates } from "./syntax.ts"

/** A place in a file: a line, and a UTF-16 index into it. */
export interface Pos {
  line: number
  col: number
}

/** One change, as undo and redo replay it. */
interface Step {
  /** Tells the steps apart: the buffer is unchanged since a save while the top step is the saved one. */
  id: number
  from: Pos
  removed: string
  inserted: string
  cursorBefore: Pos
  anchorBefore: Pos | null
  cursorAfter: Pos
  /** Typing and deleting a character at a time join the step before them, as one undo. */
  kind: "type" | "back" | "other"
  at: number
}

/** A file being edited: its lines, the cursor and selection, and what undo takes back. */
export interface Buffer {
  lines: string[]
  /** False while `lines` is still the document's own array, which other views share. */
  owned: boolean
  eol: "\n" | "\r\n"
  /** Whether the file ends with a line break, so a save keeps it as it was. */
  finalNewline: boolean
  cursor: Pos
  /** The selection's other end, or null when nothing is selected. */
  anchor: Pos | null
  /** The column up and down aim for, so a short line on the way doesn't pull the cursor left. */
  goal: number
  /** What Tab inserts: a tab when the file indents with tabs, else spaces. */
  indent: "\t" | " "
  undo: Step[]
  redo: Step[]
  /** The top step's id when the file was last read or saved. */
  savedId: number
  /** The file's modification time when it was read or saved, to tell when something else changes it. */
  mtime: number
  /** Where each line starts for the highlighter, made when the file is first drawn; edits shift it. */
  syntax: Syntax | null
}

let nextId = 1
/** Keystrokes further apart than this start a new undo step. */
const MERGE_MS = 1000
const UNDO_LIMIT = 1000

export function createBuffer(lines: string[], eol: "\n" | "\r\n", finalNewline: boolean, mtime: number): Buffer {
  return {
    lines,
    owned: false,
    eol,
    finalNewline,
    cursor: { line: 0, col: 0 },
    anchor: null,
    goal: -1,
    indent: detectIndent(lines),
    undo: [],
    redo: [],
    savedId: 0,
    mtime,
    syntax: null,
  }
}

function detectIndent(lines: string[]): "\t" | " " {
  let tabs = 0
  let spaces = 0
  for (let index = 0; index < lines.length && index < 500; index++) {
    const first = (lines[index] as string)[0]
    if (first === "\t") {
      tabs++
    } else if (first === " ") {
      spaces++
    }
  }
  return tabs > spaces ? "\t" : " "
}

/** Takes in the file as it is on disk now, keeping the cursor where it was as far as it can. */
export function reload(buffer: Buffer, lines: string[], eol: "\n" | "\r\n", finalNewline: boolean, mtime: number) {
  buffer.lines = lines
  buffer.owned = false
  buffer.eol = eol
  buffer.finalNewline = finalNewline
  buffer.mtime = mtime
  buffer.undo = []
  buffer.redo = []
  buffer.savedId = 0
  buffer.syntax = null
  buffer.cursor = clamp(buffer, buffer.cursor)
  buffer.anchor = buffer.anchor ? clamp(buffer, buffer.anchor) : null
}

export function isDirty(buffer: Buffer) {
  return topId(buffer) !== buffer.savedId
}

function topId(buffer: Buffer) {
  return buffer.undo[buffer.undo.length - 1]?.id ?? 0
}

/** The text to write: the lines joined with the file's own line break. */
export function contents(buffer: Buffer) {
  const body = buffer.lines.join(buffer.eol)
  return buffer.finalNewline ? body + buffer.eol : body
}

export function markSaved(buffer: Buffer, mtime: number) {
  buffer.savedId = topId(buffer)
  buffer.mtime = mtime
}

// ---------------------------------------------------------------------------------------------
// Positions

export function compare(a: Pos, b: Pos) {
  return a.line - b.line || a.col - b.col
}

function lineAt(buffer: Buffer, line: number) {
  return buffer.lines[line] ?? ""
}

function clamp(buffer: Buffer, pos: Pos): Pos {
  const line = Math.max(0, Math.min(pos.line, buffer.lines.length - 1))
  return { line, col: Math.max(0, Math.min(pos.col, lineAt(buffer, line).length)) }
}

/** The selection's start and end, in order, or null when nothing is selected. */
export function selection(buffer: Buffer): [Pos, Pos] | null {
  const anchor = buffer.anchor
  if (!anchor || compare(anchor, buffer.cursor) === 0) {
    return null
  }
  return compare(anchor, buffer.cursor) < 0 ? [anchor, buffer.cursor] : [buffer.cursor, anchor]
}

export function textIn(buffer: Buffer, from: Pos, to: Pos) {
  if (from.line === to.line) {
    return lineAt(buffer, from.line).slice(from.col, to.col)
  }
  const parts = [lineAt(buffer, from.line).slice(from.col)]
  for (let line = from.line + 1; line < to.line; line++) {
    parts.push(lineAt(buffer, line))
  }
  parts.push(lineAt(buffer, to.line).slice(0, to.col))
  return parts.join("\n")
}

function endOf(from: Pos, text: string): Pos {
  const last = text.lastIndexOf("\n")
  if (last < 0) {
    return { line: from.line, col: from.col + text.length }
  }
  let breaks = 0
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1)) {
    breaks++
  }
  return { line: from.line + breaks, col: text.length - last - 1 }
}

// ---------------------------------------------------------------------------------------------
// Changes

/** Puts `text` in place of what is between `from` and `to`. Returns where the new text ends. */
function replace(buffer: Buffer, from: Pos, to: Pos, text: string): Pos {
  if (!buffer.owned) {
    buffer.lines = buffer.lines.slice()
    buffer.owned = true
  }
  const parts = text.split("\n")
  const head = lineAt(buffer, from.line).slice(0, from.col)
  const tail = lineAt(buffer, to.line).slice(to.col)
  const last = parts.length - 1
  const end: Pos = { line: from.line + last, col: (last === 0 ? head.length : 0) + (parts[last] as string).length }
  const before = last === 0 && from.line === to.line ? lineAt(buffer, from.line) : ""
  parts[0] = head + parts[0]
  parts[last] = parts[last] + tail
  if (before) {
    // Typing in a long line measures only what changed, not the whole line again.
    carry(before, parts[0] as string, from.col, to.col - from.col, text)
  }
  const count = to.line - from.line + 1
  shiftStates(buffer.syntax, from.line, count, parts.length)
  if (parts.length < 10000) {
    buffer.lines.splice(from.line, count, ...parts)
  } else {
    // Spreading a long paste into splice's arguments overflows the stack.
    buffer.lines = buffer.lines.slice(0, from.line).concat(parts, buffer.lines.slice(from.line + count))
  }
  return end
}

/** Replaces `from`..`to` with `text`, as one step undo takes back, and puts the cursor after it. */
export function edit(buffer: Buffer, from: Pos, to: Pos, text: string, kind: Step["kind"] = "other") {
  const removed = textIn(buffer, from, to)
  if (removed === "" && text === "") {
    return
  }
  const cursorBefore = buffer.cursor
  const anchorBefore = buffer.anchor
  const end = replace(buffer, from, to, text)
  buffer.cursor = end
  buffer.anchor = null
  buffer.goal = -1
  buffer.redo = []
  const now = Date.now()
  const top = buffer.undo[buffer.undo.length - 1]
  const fresh = top && top.id !== buffer.savedId && now - top.at < MERGE_MS && top.kind === kind
  if (fresh && kind === "type" && removed === "" && compare(top.cursorAfter, from) === 0 && !/\s/.test(text)) {
    top.inserted += text
    top.cursorAfter = end
    top.at = now
    return
  }
  if (fresh && kind === "back" && text === "" && top.inserted === "" && compare(to, top.from) === 0) {
    top.from = from
    top.removed = removed + top.removed
    top.cursorAfter = end
    top.at = now
    return
  }
  buffer.undo.push({ id: nextId++, from, removed, inserted: text, cursorBefore, anchorBefore, cursorAfter: end, kind, at: now })
  if (buffer.undo.length > UNDO_LIMIT) {
    buffer.undo.shift()
  }
}

export function undo(buffer: Buffer) {
  const step = buffer.undo.pop()
  if (!step) {
    return false
  }
  replace(buffer, step.from, endOf(step.from, step.inserted), step.removed)
  buffer.cursor = step.cursorBefore
  buffer.anchor = step.anchorBefore
  buffer.goal = -1
  step.at = 0
  buffer.redo.push(step)
  return true
}

export function redo(buffer: Buffer) {
  const step = buffer.redo.pop()
  if (!step) {
    return false
  }
  replace(buffer, step.from, endOf(step.from, step.removed), step.inserted)
  buffer.cursor = step.cursorAfter
  buffer.anchor = null
  buffer.goal = -1
  buffer.undo.push(step)
  return true
}

/** Types `text` over the selection, or at the cursor. */
export function insert(buffer: Buffer, text: string, kind: Step["kind"] = "other") {
  const range = selection(buffer)
  const clean = text.replace(/\r\n?/g, "\n")
  edit(buffer, range ? range[0] : buffer.cursor, range ? range[1] : buffer.cursor, clean, range ? "other" : kind)
}

/** Enter: a new line, indented as the one the cursor is on. */
export function newline(buffer: Buffer) {
  const line = lineAt(buffer, buffer.cursor.line)
  const indent = /^[ \t]*/.exec(line.slice(0, buffer.cursor.col))?.[0] ?? ""
  insert(buffer, `\n${indent}`)
}

/** Backspace and Delete: the selection, or the character (or word) before or after the cursor. */
export function remove(buffer: Buffer, direction: -1 | 1, word = false) {
  const range = selection(buffer)
  if (range) {
    edit(buffer, range[0], range[1], "")
    return
  }
  const other = word ? wordStep(buffer, buffer.cursor, direction) : charStep(buffer, buffer.cursor, direction)
  if (compare(other, buffer.cursor) === 0) {
    return
  }
  const [from, to] = direction < 0 ? [other, buffer.cursor] : [buffer.cursor, other]
  edit(buffer, from, to, "", direction < 0 && !word ? "back" : "other")
}

/** Tab: indents the selected lines, or inserts a tab or spaces to the next stop. */
export function indent(buffer: Buffer) {
  const range = selection(buffer)
  if (range && range[0].line !== range[1].line) {
    shiftLines(buffer, 1)
    return
  }
  if (buffer.indent === "\t") {
    insert(buffer, "\t")
    return
  }
  const at = columnOf(lineAt(buffer, buffer.cursor.line), (range ? range[0] : buffer.cursor).col)
  insert(buffer, " ".repeat(settings.tabSize - (at % settings.tabSize)))
}

/** Shift+Tab: takes one level of indentation off the selected lines, or the cursor's. */
export function outdent(buffer: Buffer) {
  shiftLines(buffer, -1)
}

function shiftLines(buffer: Buffer, direction: 1 | -1) {
  const range = selection(buffer) ?? [buffer.cursor, buffer.cursor]
  const first = range[0].line
  // A selection that ends at the start of a line leaves that line alone.
  const last = range[1].line > first && range[1].col === 0 ? range[1].line - 1 : range[1].line
  const unit = buffer.indent === "\t" ? "\t" : " ".repeat(settings.tabSize)
  const shifts: number[] = []
  const next: string[] = []
  for (let line = first; line <= last; line++) {
    const text = lineAt(buffer, line)
    if (direction > 0) {
      const add = text === "" ? "" : unit
      shifts.push(add.length)
      next.push(add + text)
    } else {
      const lead = /^[ \t]*/.exec(text)?.[0] ?? ""
      const cut = lead.startsWith("\t") ? 1 : Math.min(lead.length, settings.tabSize)
      shifts.push(-cut)
      next.push(text.slice(cut))
    }
  }
  if (shifts.every((shift) => shift === 0)) {
    return
  }
  const move = (pos: Pos): Pos =>
    pos.line < first || pos.line > last ? pos : { line: pos.line, col: Math.max(0, pos.col + (shifts[pos.line - first] as number)) }
  const cursor = move(buffer.cursor)
  const anchor = buffer.anchor ? move(buffer.anchor) : null
  edit(buffer, { line: first, col: 0 }, { line: last, col: lineAt(buffer, last).length }, next.join("\n"))
  buffer.cursor = cursor
  buffer.anchor = anchor
  const top = buffer.undo[buffer.undo.length - 1]
  if (top) {
    top.cursorAfter = cursor
  }
}

// ---------------------------------------------------------------------------------------------
// Moving

function charStep(buffer: Buffer, pos: Pos, direction: -1 | 1): Pos {
  const line = lineAt(buffer, pos.line)
  if (direction < 0) {
    if (pos.col > 0) {
      const low = line.charCodeAt(pos.col - 1)
      const pair = pos.col > 1 && low >= 0xdc00 && low <= 0xdfff
      return { line: pos.line, col: pos.col - (pair ? 2 : 1) }
    }
    return pos.line > 0 ? { line: pos.line - 1, col: lineAt(buffer, pos.line - 1).length } : pos
  }
  if (pos.col < line.length) {
    const high = line.charCodeAt(pos.col)
    const pair = high >= 0xd800 && high <= 0xdbff && pos.col + 1 < line.length
    return { line: pos.line, col: pos.col + (pair ? 2 : 1) }
  }
  return pos.line < buffer.lines.length - 1 ? { line: pos.line + 1, col: 0 } : pos
}

const WORD = /[\p{L}\p{N}_$]/u

/** To the start of the word before, or the end of the word after, as Ctrl+arrows do. */
function wordStep(buffer: Buffer, pos: Pos, direction: -1 | 1): Pos {
  const line = lineAt(buffer, pos.line)
  if (direction < 0 && pos.col === 0) {
    return charStep(buffer, pos, -1)
  }
  if (direction > 0 && pos.col === line.length) {
    return charStep(buffer, pos, 1)
  }
  let col = pos.col
  const at = (index: number) => line[index] ?? ""
  if (direction < 0) {
    while (col > 0 && /\s/.test(at(col - 1))) col--
    const word = WORD.test(at(col - 1))
    while (col > 0 && !/\s/.test(at(col - 1)) && WORD.test(at(col - 1)) === word) col--
  } else {
    while (col < line.length && /\s/.test(at(col))) col++
    const word = WORD.test(at(col))
    while (col < line.length && !/\s/.test(at(col)) && WORD.test(at(col)) === word) col++
  }
  return { line: pos.line, col }
}

/** Moves the cursor to `pos`. With `extend` the selection grows from where it was; without, it goes. */
export function moveTo(buffer: Buffer, pos: Pos, extend: boolean, keepGoal = false) {
  if (extend) {
    buffer.anchor = buffer.anchor ?? buffer.cursor
  } else {
    buffer.anchor = null
  }
  buffer.cursor = clamp(buffer, pos)
  if (!keepGoal) {
    buffer.goal = -1
  }
}

export type Motion = "left" | "right" | "wordLeft" | "wordRight" | "up" | "down" | "home" | "end" | "top" | "bottom"

/** Where a motion takes the cursor; `rows` is how far up and down go, for the page keys. */
export function move(buffer: Buffer, motion: Motion, extend: boolean, rows = 1) {
  const range = selection(buffer)
  const cursor = buffer.cursor
  // Left and right without Shift close a selection at its edge, as editors do.
  if (range && !extend && (motion === "left" || motion === "right")) {
    moveTo(buffer, motion === "left" ? range[0] : range[1], false)
    return
  }
  const line = lineAt(buffer, cursor.line)
  switch (motion) {
    case "left":
    case "right":
      moveTo(buffer, charStep(buffer, cursor, motion === "left" ? -1 : 1), extend)
      return
    case "wordLeft":
    case "wordRight":
      moveTo(buffer, wordStep(buffer, cursor, motion === "wordLeft" ? -1 : 1), extend)
      return
    case "home": {
      // First to the text, then to the very start, and back.
      const text = /^[ \t]*/.exec(line)?.[0].length ?? 0
      moveTo(buffer, { line: cursor.line, col: cursor.col === text ? 0 : text }, extend)
      return
    }
    case "end":
      moveTo(buffer, { line: cursor.line, col: line.length }, extend)
      return
    case "top":
      moveTo(buffer, { line: 0, col: 0 }, extend)
      return
    case "bottom":
      moveTo(buffer, { line: buffer.lines.length - 1, col: lineAt(buffer, buffer.lines.length - 1).length }, extend)
      return
    case "up":
    case "down": {
      const goal = buffer.goal >= 0 ? buffer.goal : columnOf(line, cursor.col)
      const target = cursor.line + (motion === "up" ? -rows : rows)
      if (target < 0) {
        moveTo(buffer, { line: 0, col: 0 }, extend)
        return
      }
      if (target >= buffer.lines.length) {
        moveTo(buffer, { line: buffer.lines.length - 1, col: lineAt(buffer, buffer.lines.length - 1).length }, extend)
        return
      }
      moveTo(buffer, { line: target, col: indexAt(lineAt(buffer, target), goal) }, extend, true)
      buffer.goal = goal
      return
    }
  }
}

export function selectAll(buffer: Buffer) {
  buffer.anchor = { line: 0, col: 0 }
  const last = buffer.lines.length - 1
  buffer.cursor = { line: last, col: lineAt(buffer, last).length }
}
