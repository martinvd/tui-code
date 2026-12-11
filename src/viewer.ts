import { homedir } from "node:os"
import { existsSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import {
  createTypeahead,
  defaultTheme,
  definePrimitive,
  type Frame,
  Input,
  type Key,
  Listbox,
  matchesShortcut,
  mergeStyles,
  paint,
  type Rect,
  ScrollArea,
  split,
  type StyleInput,
  text,
  type Theme,
  wrap,
  Tree,
  type TreeItem,
  truncate,
  widthOf,
} from "tui"
import {
  type Buffer,
  contents,
  createBuffer,
  indent,
  insert,
  isDirty,
  markSaved,
  move,
  moveTo,
  newline,
  outdent,
  redo,
  reload,
  remove,
  selectAll,
  selection,
  textIn,
  undo,
} from "./buffer.ts"
import { columnOf, createWrapped, indexAt, rowOf, rowStart, spansToColumns, visibleSlice, wrapLine } from "./columns.ts"
import { type Doc, describe, forgetDoc, forgetDocs, openDoc } from "./document.ts"
import { errorMessage } from "./errors.ts"
import { createFileTree, listAllFiles } from "./file-tree.ts"
import {
  type Branch,
  type Change,
  type ChangeKind,
  type Diff,
  KIND_NAMES,
  type PullMode,
  readChanges,
  readDiff,
  type SyncAction,
  sync,
} from "./git.ts"
import { fuzzyFind } from "./fuzzy.ts"
import {
  type Hex,
  loadSettings,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  saveSetting,
  settings,
  settingsPath,
  useSettings,
  watchSettings,
} from "./settings.ts"
import {
  advance,
  COMMENT,
  createSpans,
  createSyntax,
  KINDS,
  type Lang,
  languageOf,
  lex,
  MAX_LINE,
  type Spans,
  type Syntax,
} from "./syntax.ts"
import { watchFolders } from "./watch.ts"

// Colors come from the settings: one page, one raised sidebar, one overlay, greys for text, one accent.
const color = settings.colors

/** How often the changes panel asks git again, for edits in folders that aren't watched and commits. */
const CHANGES_POLL_MS = 2000

function splitTwo(rect: Rect, direction: "rows" | "columns", sizes: number[]): [Rect, Rect] {
  const [first, second] = split(rect, direction, sizes)
  if (!first || !second) {
    throw new Error("split gave fewer rects than sizes")
  }
  return [first, second]
}

function splitThree(rect: Rect, direction: "rows" | "columns", sizes: number[]): [Rect, Rect, Rect] {
  const [first, second, third] = split(rect, direction, sizes)
  if (!first || !second || !third) {
    throw new Error("split gave fewer rects than sizes")
  }
  return [first, second, third]
}

// Without this, scriptc types each entry by its own fields and copies it into StyleInput (warning SC6001).
function styles<Name extends string>(table: Record<Name, StyleInput>): Record<Name, StyleInput> {
  return table
}

function buildStyles() {
  return styles({
    editor: { bg: color.editor, fg: color.text },
    sidebar: { bg: color.sideBar, fg: color.text },
    overlay: { bg: color.overlay, fg: color.text },
    gutter: { bg: color.editor, fg: color.faint },
    notice: { bg: color.editor, fg: color.muted, italic: true },
    title: { bg: color.sideBar, fg: color.text, bold: true },
    titlePath: { bg: color.sideBar, fg: color.faint },
    tab: { bg: color.editor, fg: color.bright },
    tabPath: { bg: color.editor, fg: color.muted },
    status: { bg: color.sideBar, fg: color.muted },
    warning: { bg: color.sideBar, fg: color.warning },
    statusKey: { bg: color.sideBar, fg: color.text },
    accent: { bg: color.sideBar, fg: color.accent },
    rule: { bg: color.editor, fg: color.border },
    diffTag: { bg: color.editor, fg: color.accent },
    button: { bg: color.unfocused, fg: color.text },
    buttonHover: { bg: color.accent, fg: color.bright },
    buttonBlocked: { bg: color.open, fg: color.faint },
    choiceOn: { bg: color.focused, fg: color.bright },
    spinner: { bg: color.sideBar, fg: color.accent },
    confirm: { bg: color.overlay, fg: color.text },
    confirmTitle: { bg: color.overlay, fg: color.bright, bold: true },
    confirmHint: { bg: color.overlay, fg: color.muted },
    dirty: { bg: color.editor, fg: color.modified },
    selected: { bg: color.selection, fg: color.bright },
    lineNumber: { bg: color.editor, fg: color.muted },
    toast: { bg: color.overlay, fg: color.text },
    toastTitle: { bg: color.overlay, fg: color.bright, bold: true },
    toastFailed: { bg: color.overlay, fg: color.removed },
    toastDone: { bg: color.overlay, fg: color.added },
    hunk: { bg: color.hunk, fg: color.muted },
    ignored: { fg: color.ignored },
  })
}

const style = buildStyles()

/** The color of each kind of change's letter in the changes panel. */
const KIND_STYLES: Record<ChangeKind, StyleInput> = buildKindStyles()

function buildKindStyles(): Record<ChangeKind, StyleInput> {
  return {
    M: { fg: color.modified, bold: true },
    A: { fg: color.added, bold: true },
    D: { fg: color.removed, bold: true },
    R: { fg: color.renamed, bold: true },
    U: { fg: color.renamed, bold: true },
    C: { fg: color.conflict, bold: true },
  }
}

function buildTheme(): Theme {
  return {
    ...defaultTheme,
    primary: { fg: color.accent, bold: true },
    muted: { fg: color.faint },
    highlight: { bg: color.focused, fg: color.bright },
    selected: {},
    border: { fg: color.border },
    match: { fg: color.accent, bold: true },
    surface: { bg: color.overlay },
  }
}

export const theme: Theme = buildTheme()

/** The setting that colors each kind of text the highlighter finds, by its number. */
const SYNTAX_COLORS = ["text", "comment", "keyword", "string", "number", "function", "type", "constant", "property", "operator"] as const

/** The style of each kind of text on a background, by kind: looked up once a frame, not once a cell. */
function syntaxStyles(frame: Frame, bg: Hex): number[] {
  const ids: number[] = []
  for (let kind = 0; kind < KINDS; kind++) {
    ids.push(frame.styles.style({ bg, fg: color[SYNTAX_COLORS[kind] as (typeof SYNTAX_COLORS)[number]], italic: kind === COMMENT }))
  }
  return ids
}

/** How long a frame may spend lexing toward the lines on screen before it draws them roughly. */
const FRAME_LEX_MS = 4
/** How long each step that lexes a large file in the background may take before keys get a turn. */
const IDLE_LEX_MS = 12

/** The pieces of one line, filled again for every line drawn. */
const spans: Spans = createSpans()

/**
 * Colors what `lex` found on one drawn row, by setting the style of the cells it covers: the text
 * is already written, so this costs a store per colored cell. The spans must be in display
 * columns, from `spansToColumns`. `left` is the screen column of display column `across`, and
 * `room` columns show; cells from column `from` to `to` are selected and take `chosen`.
 */
function colorRow(frame: Frame, y: number, left: number, across: number, room: number, ids: number[], from = 0, to = 0, chosen: number[] = ids) {
  const count = spans.count
  const cells = frame.cells
  if (count === 0 || y < 0 || y >= cells.rows) {
    return
  }
  const data = spans.data
  const styles = cells.styles
  const rowStart = y * cells.columns
  const right = Math.min(across + room, cells.columns - left + across)
  for (let span = 0; span < count; span++) {
    const start = Math.max(data[span * 3] as number, across)
    const end = Math.min(data[span * 3 + 1] as number, right)
    if (end <= start) {
      continue
    }
    const kind = data[span * 3 + 2] as number
    for (let column = start; column < end; column++) {
      styles[rowStart + left + column - across] = (column >= from && column < to ? chosen[kind] : ids[kind]) as number
    }
  }
}

/**
 * Lexes one line for drawing, only as far as the view's right edge reaches into it, and turns what
 * it found into display columns for `colorRow`.
 */
function lexShown(lang: Lang, line: string, state: number, across: number, room: number) {
  const stop = line.length > 2000 ? Math.min(line.length, indexAt(line, across + room) + 2) : line.length
  lex(lang, line, state, spans, stop)
  spansToColumns(line, spans.data, spans.count)
}

/** Draws with the colors in the settings from now on. The objects stay the same, so `runApp` keeps its theme. */
export function restyle() {
  Object.assign(style, buildStyles())
  Object.assign(KIND_STYLES, buildKindStyles())
  Object.assign(theme, buildTheme())
}

const HOME = homedir()

/** Shown in place of the settings file before there is one. */
const SETTINGS_HINT = [
  "No settings yet. Create this file to change them, for example:",
  "",
  "{",
  "  // Columns between tab stops",
  '  "editor.tabSize": 2,',
  "  // Names to hide; .git and .DS_Store are hidden already",
  '  "files.exclude": { "node_modules": true },',
  "}",
]

function shortPath(path: string) {
  return path === HOME || path.startsWith(HOME + sep) ? `~${path.slice(HOME.length)}` : path
}

function truncateStart(value: string, columns: number) {
  if (widthOf(value) <= columns) {
    return value
  }
  const chars = Array.from(value)
  while (chars.length > 0 && widthOf(`…${chars.join("")}`) > columns) {
    chars.shift()
  }
  return `…${chars.join("")}`
}

// ---------------------------------------------------------------------------------------------
// State
/** What the viewer needs from the running app: `runApp`'s app or a test app. */
export interface Host {
  focus(id: string): boolean
  focused(): string
  redraw(): void
}

/**
 * A repo viewer for the folder at `root`: the changed files and an explorer on the left, the open
 * file or a change's diff on the right.
 * Pass `view` and `keys` to `runApp`, then `attach` the app it returns.
 */
export function createViewer(start: string, quit: () => void, warnings: readonly string[] = []) {
  restyle()
  let root = start
  /** Shown in the status bar until the first key press: problems with the settings file. */
  let warning = warnings.join(" · ")
  let app: Host = { focus: () => false, focused: () => "", redraw: () => {} }

  let files = createFileTree(root)
  let expanded: readonly string[] = []
  let highlighted = files.items()[0]?.value ?? ""
  /** The file shown on the right, or "" before one is opened. */
  let openPath = ""
  /** Where each file was scrolled to, so going back to it lands where you left. */
  const offsets = new Map<string, number>()
  let across = 0
  /** The viewer's last height, for half-page jumps. */
  let viewRows = 1
  /** Whether long lines wrap onto more rows, instead of running past the right edge. Alt+Z turns it. */
  let wrapping = settings.wordWrap
  /** The setting as last read, so saving the file changes `wrapping` only when the setting changed. */
  let wrapSetting = settings.wordWrap
  /**
   * While lines wrap, the first row in view of the top line, by the same keys as `offsets`: a line
   * taller than the view still scrolls a row at a time.
   */
  const subrows = new Map<string, number>()
  /** The width lines wrap to, as last drawn. */
  let wrapWidth = 80
  /** One line's rows, measured again for each line drawn or stepped over. */
  const wrapped = createWrapped()

  /** The changed files, or null outside a git repository and before git has answered. */
  let changes: Change[] | null = null
  /** The branch the changes are measured from, while `changes` is set. */
  let branch: Branch | null = null
  /** Whether the repository has a remote to publish a branch to. */
  let hasRemote = false
  /** How the git config says a pull combines commits when both sides have new ones. */
  let pullMode: PullMode = { mode: "ask", setting: "", alwaysMerge: false }
  /** What the heading button under the pointer would do, shown in the status bar. */
  let hoverHint = ""
  /** Whether the rebase-or-merge choice is open, and which of the two is highlighted. */
  let choosing = false
  let choice: "pull-rebase" | "pull-merge" = "pull-rebase"
  /** The push, pull or fetch under way, or "" when none is. */
  let syncing: SyncAction | "" = ""
  /**
   * What the last push, pull or fetch said, in a box at the bottom right. A failure stays until
   * the next key; anything else goes by itself after a few seconds.
   */
  const notice = { title: "", detail: "", failed: false, id: 0 }
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  const NOTICE_MS = 4000

  function tell(title: string, detail: string, failed: boolean) {
    notice.title = title
    notice.detail = detail
    notice.failed = failed
    const id = ++notice.id
    clearTimeout(noticeTimer)
    if (!failed) {
      noticeTimer = setTimeout(() => {
        if (notice.id === id) {
          notice.title = ""
          app.redraw()
        }
      }, NOTICE_MS)
    }
  }
  /** Whether the force push confirmation is open. */
  let confirmingForce = false
  let changeHighlighted = ""
  /** Whether the viewer shows the open file's diff rather than the file. */
  let showDiff = false
  /** Diffs read since git last reported the changes. */
  const diffs = new Map<string, Diff>()
  /** The changes as git last reported them, to tell whether anything changed. */
  let changesSeen = ""
  let reading = false
  let readAgain = false
  let closed = false
  let changesRead: Promise<void> = Promise.resolve()

  /** Asks git for the changed files, and redraws when they or the shown diff are different. */
  function refreshChanges() {
    if (reading) {
      readAgain = true
      return
    }
    reading = true
    const from = root
    changesRead = readChanges(from).then((status) => {
      const next = status?.changes ?? null
      reading = false
      if (closed) {
        return
      }
      if (readAgain || from !== root) {
        readAgain = false
        refreshChanges()
        if (from !== root) {
          return
        }
      }
      const head = status ? `${JSON.stringify(status.branch)} ${status.remote} ${JSON.stringify(status.pull)}\n` : ""
      const seen = next ? head + next.map((change) => `${change.kind}${change.staged ? "+" : " "}${change.path}`).join("\n") : "-"
      const before = showDiff ? diffs.get(openPath) : undefined
      diffs.clear()
      let changed = seen !== changesSeen
      changesSeen = seen
      changes = next
      branch = status?.branch ?? null
      hasRemote = status?.remote ?? false
      pullMode = status?.pull ?? pullMode
      if (next && !next.some((change) => change.path === changeHighlighted)) {
        changeHighlighted = next[0]?.path ?? ""
      }
      if (showDiff && !changed) {
        const after = diffFor(openPath)
        changed = !before || !after || before.rows.length !== after.rows.length || before.rows.some((row, index) => row.text !== after.rows[index]?.text)
      }
      if (changed) {
        app.redraw()
      }
    })
  }

  /** The diff of a changed file, or null when the file has no changes. */
  function diffFor(path: string): Diff | null {
    const change = changes?.find((each) => each.path === path)
    if (!change) {
      return null
    }
    let diff = diffs.get(path)
    if (!diff) {
      diff = readDiff(root, change)
      diffs.set(path, diff)
    }
    return diff
  }

  /** Where the viewer's scroll position is kept: a file and its diff each have their own. */
  function scrollKey() {
    return showDiff ? `diff ${openPath}` : openPath
  }

  refreshChanges()
  const poll = setInterval(refreshChanges, CHANGES_POLL_MS)

  // ---------------------------------------------------------------------------------------------
  // Wrapping: with it on, a line takes as many rows as it needs, and the view scrolls by rows.
  // Only the lines on screen, or stepped over, are measured: a large file costs what a small one does.

  /** A place in what the viewer shows: a line, and which of its rows. */
  interface Spot {
    line: number
    row: number
  }

  /** What the viewer shows, line by line: the file's lines, or the diff's rows, whose code alone wraps. */
  interface Shown {
    total: number
    text: (index: number) => string | null
  }

  function shown(): Shown {
    if (showDiff) {
      const rows = diffFor(openPath)?.rows ?? []
      return {
        total: rows.length,
        text: (index) => {
          const row = rows[index]
          return row && row.kind !== "hunk" && row.kind !== "note" ? row.text : null
        },
      }
    }
    const lines = bufferFor(openPath)?.lines ?? (openPath ? openDoc(root, openPath).lines : [])
    return { total: lines.length, text: (index) => lines[index] ?? null }
  }

  /** How many rows a line takes: one unless lines wrap. */
  function rowsIn(line: string | null) {
    return wrapping && line !== null ? wrapLine(line, wrapWidth, wrapped).count : 1
  }

  /** The spot `count` rows below `from`, or the last row when there aren't that many. */
  function below(view: Shown, from: Spot, count: number): Spot {
    let { line, row } = from
    let rows = rowsIn(view.text(line))
    while (count > 0) {
      if (row + 1 < rows) {
        const step = Math.min(count, rows - 1 - row)
        row += step
        count -= step
      } else if (line + 1 < view.total) {
        line++
        row = 0
        rows = rowsIn(view.text(line))
        count--
      } else {
        break
      }
    }
    return { line, row }
  }

  /** The spot `count` rows above `from`, or the first row when there aren't that many. */
  function above(view: Shown, from: Spot, count: number): Spot {
    let { line, row } = from
    while (count > 0) {
      if (row > 0) {
        const step = Math.min(count, row)
        row -= step
        count -= step
      } else if (line > 0) {
        line--
        row = rowsIn(view.text(line)) - 1
        count--
      } else {
        break
      }
    }
    return { line, row }
  }

  function earlier(a: Spot, b: Spot) {
    return a.line < b.line || (a.line === b.line && a.row < b.row)
  }

  /** The first row in view. */
  function topSpot(view: Shown): Spot {
    const key = scrollKey()
    const line = Math.max(0, Math.min(offsets.get(key) ?? 0, view.total - 1))
    return { line, row: Math.min(subrows.get(key) ?? 0, rowsIn(view.text(line)) - 1) }
  }

  /** Scrolls so `spot` is the first row in view, but no further than puts the last row at the bottom. */
  function setTop(view: Shown, spot: Spot) {
    let top = spot
    if (view.total === 0) {
      top = { line: 0, row: 0 }
    } else {
      const last = view.total - 1
      const most = above(view, { line: last, row: rowsIn(view.text(last)) - 1 }, viewRows - 1)
      if (earlier(most, top)) {
        top = most
      }
    }
    offsets.set(scrollKey(), top.line)
    subrows.set(scrollKey(), top.row)
  }

  /** Scrolls the view down `delta` rows, or up when it's negative. */
  function scrollRows(delta: number) {
    const view = shown()
    const top = topSpot(view)
    setTop(view, delta > 0 ? below(view, top, delta) : above(view, top, -delta))
  }

  /**
   * The rows the scroll area is told there are. With wrapping, the last line can be the first in
   * view, and the bar shows how far down the lines the view is.
   */
  function scrollTotal(lines: number, rows: number) {
    if (!wrapping || lines <= 1) {
      return lines
    }
    if (lines <= rows) {
      // Whether it all fits, in which case there's nothing to scroll and no bar.
      const view = shown()
      let used = 0
      for (let index = 0; index < lines && used <= rows; index++) {
        used += rowsIn(view.text(index))
      }
      if (used <= rows) {
        return lines
      }
    }
    return lines + rows - 1
  }

  /** Turns wrapping on or off, keeping the top line and the cursor in view. */
  function setWrapping(on: boolean) {
    if (on === wrapping) {
      return
    }
    wrapping = on
    across = 0
    subrows.clear()
    for (const buffer of buffers.values()) {
      buffer.goal = -1
    }
    const buffer = showDiff ? null : bufferFor(openPath)
    if (buffer) {
      revealCursor(buffer)
    }
  }

  /** Scrolls the view sideways, as far as its widest line, when lines don't wrap. */
  function pan(delta: number) {
    if (wrapping) {
      return
    }
    const doc = openPath && !showDiff ? openDoc(root, openPath) : null
    const wide = showDiff ? (diffFor(openPath)?.width ?? 0) : (doc?.width ?? 0)
    const most = Math.max(0, wide - 10)
    across = delta < 0 ? Math.max(0, across + delta) : Math.max(across, Math.min(most, across + delta))
  }

  /** Columns the wheel moves the view sideways, a report at a time. */
  const WHEEL_COLUMNS = 4

  /**
   * The wheel over the file or diff: sideways, or with Shift, it pans; up and down it scrolls by
   * rows when lines wrap, and otherwise leaves it to the scroll area.
   */
  function wheelView(key: Key): boolean {
    const action = key.mouse?.action
    const vertical = action === "scroll-up" || action === "scroll-down"
    if (vertical && !key.shift) {
      if (!wrapping) {
        return false
      }
      scrollRows((action === "scroll-up" ? -1 : 1) * (lastFrame?.wheelRows ?? 3))
      return true
    }
    if (!vertical && action !== "scroll-left" && action !== "scroll-right") {
      return false
    }
    pan(action === "scroll-left" || action === "scroll-up" ? -WHEEL_COLUMNS : WHEEL_COLUMNS)
    return true
  }

  /** The text of the file or diff as last drawn, where the wheel pans it; null when there's none. */
  let viewBody: Rect | null = null

  const Pan = definePrimitive({
    name: "pan",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      Body: part("body", { wheel: (key) => wheelView(key) }),
    }),
  })

  function drawPan(frame: Frame) {
    const body = viewBody
    Pan.Root(frame, { id: "pan", agent: "hidden" }, (pan) => {
      if (body) {
        Pan.Body(pan, body, () => {})
      }
    })
  }

  /** Scrolls a file or diff that isn't being edited by rows, while lines wrap. True when it took the key. */
  function scrollWrapped(key: Key): boolean {
    if (key.ctrl || key.alt) {
      return false
    }
    const page = Math.max(1, viewRows - 1)
    if (key.name === "up" || key.name === "down") {
      scrollRows(key.name === "up" ? -1 : 1)
    } else if (key.name === "pageup" || key.name === "pagedown") {
      scrollRows(key.name === "pageup" ? -page : page)
    } else if (key.name === "char" && key.text === " ") {
      scrollRows(page)
    } else if (key.name === "home" || key.name === "end") {
      const view = shown()
      setTop(view, key.name === "home" ? { line: 0, row: 0 } : { line: view.total, row: 0 })
    } else {
      return false
    }
    return true
  }

  /**
   * Moves the cursor `delta` rows down, or up when it's negative, through wrapped lines: it keeps
   * its place across the row, as it keeps its column without wrapping.
   */
  function moveRows(buffer: Buffer, delta: number, extend: boolean) {
    const view = shown()
    const { line, col } = buffer.cursor
    const text = buffer.lines[line] ?? ""
    const x = columnOf(text, col)
    wrapLine(text, wrapWidth, wrapped)
    const row = rowOf(wrapped, wrapWidth, x)
    const goal = buffer.goal >= 0 ? buffer.goal : x - rowStart(wrapped, wrapWidth, row)
    const to = delta > 0 ? below(view, { line, row }, delta) : above(view, { line, row }, -delta)
    if (to.line === line && to.row === row) {
      // Already on the first or last row: to the very start or end, as without wrapping.
      move(buffer, delta > 0 ? "bottom" : "top", extend)
      return
    }
    moveTo(buffer, placeInRow(buffer, to, goal), extend, true)
    buffer.goal = goal
  }

  /** The place `x` columns into a row of a wrapped line, no further than the row's end. */
  function placeInRow(buffer: Buffer, spot: Spot, x: number) {
    const text = buffer.lines[spot.line] ?? ""
    wrapLine(text, wrapWidth, wrapped)
    const start = rowStart(wrapped, wrapWidth, spot.row)
    const end = spot.row + 1 < wrapped.count ? rowStart(wrapped, wrapWidth, spot.row + 1) - 1 : Number.MAX_SAFE_INTEGER
    return { line: spot.line, col: indexAt(text, Math.min(start + Math.max(0, x), end)) }
  }


  const quick = {
    open: false,
    query: "",
    index: 0,
    results: [] as string[],
    all: null as string[] | null,
    stale: false,
  }

  function index(keep = false): Promise<string[]> {
    const from = root
    quick.stale = false
    if (!keep) {
      quick.all = null
    }
    return listAllFiles(from).then((all) => {
      if (root !== from) {
        return all
      }
      quick.all = all
      if (quick.open) {
        quick.results = search(quick.query)
        app.redraw()
      }
      return all
    })
  }

  let indexed = index()

  function foldersChanged(folders: string[]) {
    let changed = false
    let reopen = false
    const openFolder = openPath.includes("/") ? openPath.slice(0, openPath.lastIndexOf("/")) : ""
    for (const folder of folders) {
      forgetDocs(root, folder)
      if (openPath && folder === openFolder) {
        reopen = true
      }
      if (files.refresh(folder)) {
        changed = true
      }
    }
    if (changed) {
      quick.stale = true
      const left = expanded.filter((folder) => files.node(folder))
      if (left.length !== expanded.length) {
        expanded = left
      }
      if (highlighted !== UP && !files.node(highlighted)) {
        let path = highlighted
        while (path.includes("/") && !files.node(path)) {
          path = path.slice(0, path.lastIndexOf("/"))
        }
        highlighted = files.node(path) ? path : (files.items()[0]?.value ?? "")
      }
    }
    if (changed || reopen) {
      app.redraw()
    }
    refreshChanges()
  }

  const watcher = watchFolders(foldersChanged)

  const settingsFile = settingsPath()
  const stopSettings = watchSettings(settingsFile, () => {
    const loaded = loadSettings(settingsFile)
    const before = [...settings.exclude].sort().join("\n")
    useSettings(loaded.settings)
    if (settings.wordWrap !== wrapSetting) {
      wrapSetting = settings.wordWrap
      setWrapping(settings.wordWrap)
    }
    restyle()
    warning = loaded.warnings.join(" · ")
    forgetDocs(root, dirname(settingsFile))
    if ([...settings.exclude].sort().join("\n") !== before) {
      // Read the shown folders again, so newly hidden names go and newly shown ones appear.
      foldersChanged(["", ...expanded])
      quick.stale = true
    }
    app.redraw()
  })

  function open(path: string) {
    if (path === openPath && !showDiff) {
      return
    }
    openPath = path
    showDiff = false
    across = 0
  }

  /** Shows what changed in a file since the last commit. */
  function openDiff(path: string) {
    changeHighlighted = path
    if (path === openPath && showDiff) {
      return
    }
    openPath = path
    showDiff = true
    across = 0
  }

  /** The spinner's frames, and how often it turns while git runs. */
  const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
  const SPIN_MS = 80
  let spinTimer: ReturnType<typeof setInterval> | undefined
  /** Whether git itself is running. The spinner turns a little longer, until the new counts are in. */
  let gitBusy = false
  /** Which run the spinner belongs to, so an earlier run finishing doesn't stop a later one's. */
  let syncRun = 0

  const SYNCING: Record<SyncAction, string> = {
    push: "Pushing…",
    "force-push": "Force pushing…",
    publish: "Publishing…",
    pull: "Pulling…",
    "pull-ff": "Pulling…",
    "pull-rebase": "Rebasing…",
    "pull-merge": "Merging…",
    fetch: "Fetching…",
  }

  /**
   * Pushes, pulls or fetches in the background, then says how it went. A push of a branch with no
   * upstream publishes it instead.
   */
  function runSync(wanted: SyncAction) {
    if (gitBusy && syncing) {
      tell("Git is still working", `${SYNCING[syncing]} Try again when it's done.`, true)
      return
    }
    const on = branch
    if (!on) {
      tell("Nothing to sync", "This folder isn't in a git repository.", true)
      return
    }
    if (on.detached && wanted !== "fetch") {
      tell("Nothing to sync", "No branch is checked out, so there is nothing to push or pull.", true)
      return
    }
    const action: SyncAction = wanted === "push" && !on.upstream ? "publish" : wanted
    if (action !== "push" && action !== "publish" && action !== "fetch" && !on.upstream) {
      tell(`${on.name} has no upstream`, "Push it first to publish it, then it can be pulled.", true)
      return
    }
    syncing = action
    notice.title = ""
    // The app draws only on changes; while git runs, the spinner is one.
    clearInterval(spinTimer)
    spinTimer = setInterval(() => app.redraw(), SPIN_MS)
    gitBusy = true
    const run = ++syncRun
    const from = root
    const finish = () => {
      if (run !== syncRun) {
        return
      }
      clearInterval(spinTimer)
      syncing = ""
      app.redraw()
    }
    void sync(from, action, on).then((result) => {
      gitBusy = false
      if (closed || from !== root) {
        finish()
        return
      }
      tell(result.title, result.detail, !result.ok)
      // Keep the buttons as they were until git's new counts are in, so none flashes stale.
      refreshChanges()
      void changesRead.then(finish, finish)
    })
  }

  /** Asks before a force push; Enter in the confirmation runs it. */
  function askForcePush() {
    if (!branch || branch.detached || !branch.upstream) {
      runSync("force-push")
      return
    }
    confirmingForce = true
  }

  /** Where focus goes after a command that leaves the screen as it was. */
  function stay() {
    return openPath ? "viewer" : "files"
  }

  /** Moves to the changes panel. Returns the part to focus next. */
  function showChanges() {
    if (!changes || changes.length === 0) {
      return openPath ? "viewer" : "files"
    }
    if (!changes.some((change) => change.path === changeHighlighted)) {
      changeHighlighted = changes[0]?.path ?? ""
    }
    openDiff(changeHighlighted)
    return "changes"
  }

  /**
   * Opens the settings file in the viewer, wherever it is. The explorer stays where it was.
   * Returns the part to focus next.
   */
  function openSettings() {
    // Read it fresh: a save may be newer than the last check for changes.
    forgetDocs(root, dirname(settingsFile))
    open(settingsFile)
    return "viewer"
  }

  /** Opens a file and shows it in the tree: its folders opened, its row highlighted. */
  function reveal(path: string) {
    const folders = files.ancestors(path)
    const missing = folders.filter((folder) => !expanded.includes(folder))
    if (missing.length > 0) {
      expanded = [...expanded, ...missing]
    }
    highlighted = path
    open(path)
  }

  // Tree values are strings in tui, and readdir never returns an entry named "..".
  const UP = ".."
  const UP_ROW: TreeItem = { value: UP, label: ".." }
  let itemsFrom: readonly TreeItem[] = []
  let itemsShown: readonly TreeItem[] = []
  let scrollToTop = false
  let leftFrom = ""

  function treeItems(): readonly TreeItem[] {
    const items = files.items()
    if (items !== itemsFrom) {
      itemsFrom = items
      itemsShown = dirname(root) === root ? items : [UP_ROW, ...items]
    }
    return itemsShown
  }

  function setRoot(next: string) {
    const old = root
    leftFrom = ""
    const move = (path: string) =>
      isAbsolute(path) ? path : relative(next, join(old, path)).split(sep).join("/")
    const inside = (path: string) => path !== "" && path !== ".." && !path.startsWith("../")
    root = next
    files = createFileTree(root)
    expanded = expanded.map(move).filter(inside)
    for (const folder of expanded) {
      files.ancestors(folder)
      files.load(folder)
    }
    const mark = highlighted === UP ? "" : move(highlighted)
    highlighted = inside(mark) ? mark : (files.items()[0]?.value ?? "")
    if (openPath) {
      openPath = move(openPath)
    }
    const scrolled = [...offsets]
    offsets.clear()
    subrows.clear()
    for (const [path, offset] of scrolled) {
      offsets.set(path.startsWith("diff ") ? `diff ${move(path.slice(5))}` : move(path), offset)
    }
    changeHighlighted = changeHighlighted ? move(changeHighlighted) : ""
    changes = null
    branch = null
    changesSeen = ""
    diffs.clear()
    scrollToTop = true
    indexed = index()
    refreshChanges()
  }

  function goUp() {
    const parent = dirname(root)
    if (parent === root) {
      return
    }
    const from = basename(root)
    setRoot(parent)
    files.load(from)
    expanded = [from, ...expanded.filter((folder) => folder !== from)]
    highlighted = from
  }

  function goInto() {
    const node = files.node(highlighted)
    if (!node) {
      return
    }
    const folder = node.dir ? highlighted : highlighted.slice(0, Math.max(0, highlighted.lastIndexOf("/")))
    if (folder) {
      setRoot(join(root, folder))
    }
  }

  function toggleFolder(path: string) {
    if (expanded.includes(path)) {
      expanded = expanded.filter((value) => value !== path)
    } else {
      files.load(path)
      expanded = [...expanded, path]
    }
  }

  /**
   * Right and Left open and close an empty folder. The tree leaves a folder with nothing in it
   * closed, and on Left moves to its parent.
   */
  function foldEmpty(key: Key): boolean {
    if ((key.name !== "left" && key.name !== "right") || key.ctrl || key.alt) {
      return false
    }
    const node = files.node(highlighted)
    if (!node?.dir || !node.loaded || (node.item.children?.length ?? 0) > 0) {
      return false
    }
    const open = expanded.includes(highlighted)
    if (open !== (key.name === "left")) {
      return false
    }
    toggleFolder(highlighted)
    return true
  }

  /** The files visible in the tree, in order: what `[` and `]` step through. */
  let visibleFiles: string[] = []
  /** Every row visible in the tree but `..`, in order: what typing a name searches. */
  let visibleRows: string[] = []
  const labels = new Map<string, string>()

  // Typing a name moves to it, as in Finder. Keys typed less than this far apart add up.
  const TYPE_PAUSE = 500
  const typeahead = createTypeahead({ timeout: TYPE_PAUSE })
  let typedAt = 0

  /**
   * Moves the highlight to the row whose name starts with what was typed. A key that does
   * something else in the explorer (q . [ ]) does that, unless it comes in the middle of a name.
   */
  function typeToFind(key: Key): boolean {
    if (key.name !== "char" || key.ctrl || key.alt || key.text === " ") {
      return false
    }
    const now = Date.now()
    if (now - typedAt > TYPE_PAUSE && "qQ.[]".includes(key.text)) {
      return false
    }
    typedAt = now
    const found = typeahead.find(visibleRows, (value) => labels.get(value) ?? value, highlighted, key)
    if (found !== null) {
      highlighted = found
      if (files.node(found)?.dir === false) {
        open(found)
      }
    }
    return true
  }

  function step(direction: 1 | -1) {
    const diffing = showDiff || app.focused().startsWith("changes")
    const list = diffing ? (changes ?? []).map((change) => change.path) : visibleFiles
    if (list.length === 0) {
      return
    }
    const at = list.indexOf(diffing ? changeHighlighted : openPath || highlighted)
    const next =
      at < 0 ? list[direction > 0 ? 0 : list.length - 1] : list[(at + direction + list.length) % list.length]
    if (!next) {
      return
    }
    if (diffing) {
      openDiff(next)
    } else {
      highlighted = next
      open(next)
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Editing: the open file is a buffer with a cursor. Its edits stay in memory until Ctrl+S, also
  // while another file is open.

  /** Every file opened for editing, by absolute path: clean ones keep their cursor, dirty ones their edits. */
  const buffers = new Map<string, Buffer>()
  const BUFFERS_KEPT = 64
  /** The text area as last drawn, for a click to find a place in: its first cell, size and line numbers' width. */
  let textArea = { x: 0, y: 0, columns: 0, rows: 0, left: 0 }
  /** Columns of text in view, for keeping the cursor in sight sideways. */
  let textRoom = 1
  /** Whether a press in the text is being dragged into a selection. */
  let selecting = false
  /** What Ctrl+C or Ctrl+X took last, and whether it was a whole line, which Ctrl+V puts above the cursor's. */
  let clipboard = { text: "", line: false }
  /** The file a save over a newer one on disk has been warned about once: Ctrl+S again saves. */
  let overwriteArmed = ""
  /** The frame last drawn, to put text on the system clipboard. */
  let lastFrame: Frame | null = null
  /** Whether the "save before quitting?" dialog is open. */
  let confirmingQuit = false

  function keyOf(path: string) {
    return resolve(root, path)
  }

  /** The buffer for a file, read from its document; null when the file can't be edited. */
  function bufferFor(path: string): Buffer | null {
    if (!path) {
      return null
    }
    const key = keyOf(path)
    const doc = openDoc(root, path)
    const buffer = buffers.get(key)
    if (doc.notice) {
      // Gone or unreadable on disk: unsaved edits stay, to save again; a clean buffer goes.
      if (buffer && isDirty(buffer)) {
        return buffer
      }
      buffers.delete(key)
      return null
    }
    if (!buffer) {
      const made = createBuffer(doc.lines, doc.eol, doc.finalNewline, doc.mtime)
      buffers.set(key, made)
      prune()
      return made
    }
    if (doc.mtime !== buffer.mtime && !isDirty(buffer)) {
      reload(buffer, doc.lines, doc.eol, doc.finalNewline, doc.mtime)
    }
    return buffer
  }

  /** The highlighter's states for a buffer, or null when its file's language isn't known. */
  function syntaxOf(buffer: Buffer, path: string): Syntax | null {
    if (!buffer.syntax) {
      const lang = languageOf(path)
      buffer.syntax = lang ? createSyntax(lang) : null
    }
    return buffer.syntax
  }

  let lexTimer: ReturnType<typeof setTimeout> | undefined

  /** Lexes the open file toward the lines on screen in steps, between keys, and draws again once there. */
  function lexLater() {
    if (lexTimer) {
      return
    }
    lexTimer = setTimeout(function step() {
      lexTimer = undefined
      const buffer = showDiff ? undefined : buffers.get(keyOf(openPath))
      if (!buffer?.syntax) {
        return
      }
      const target = (offsets.get(openPath) ?? 0) + viewRows
      if (advance(buffer.syntax, buffer.lines, target, Date.now() + IDLE_LEX_MS)) {
        app.redraw()
      } else {
        lexTimer = setTimeout(step, 0)
      }
    }, 0)
  }

  /** Forgets the oldest clean buffers past the limit. */
  function prune() {
    for (const [key, buffer] of buffers) {
      if (buffers.size <= BUFFERS_KEPT) {
        return
      }
      if (!isDirty(buffer) && key !== keyOf(openPath)) {
        buffers.delete(key)
      }
    }
  }

  /** The files with unsaved edits, as absolute paths. */
  function dirtyFiles() {
    return [...buffers].filter(([, buffer]) => isDirty(buffer)).map(([key]) => key)
  }

  /** Whether the file at `key` changed on disk since it was read or saved: "changed", "deleted" or "". */
  function diskState(key: string, buffer: Buffer) {
    try {
      return statSync(key).mtimeMs === buffer.mtime ? "" : "changed"
    } catch {
      return "deleted"
    }
  }

  /** Writes a buffer to its file. Returns whether it did; says why not in a notice. */
  function save(key: string): boolean {
    const buffer = buffers.get(key)
    if (!buffer) {
      return false
    }
    const name = basename(key)
    if (diskState(key, buffer) === "changed" && overwriteArmed !== key) {
      overwriteArmed = key
      tell(`${name} changed on disk`, "Something else saved it since you opened it. Press Ctrl+S again to save over it with yours.", true)
      return false
    }
    overwriteArmed = ""
    try {
      writeFileSync(key, contents(buffer))
      markSaved(buffer, statSync(key).mtimeMs)
    } catch (error) {
      tell(`Can't save ${name}`, errorMessage(error), true)
      return false
    }
    forgetDoc(root, key)
    tell(`Saved ${name}`, "", false)
    refreshChanges()
    return true
  }

  /** Saves every file with edits. Returns whether all of them saved. */
  function saveAll() {
    return dirtyFiles().every((key) => save(key))
  }

  /** Quits, or asks first while files have unsaved edits. */
  function requestQuit() {
    if (dirtyFiles().length > 0) {
      confirmingQuit = true
      return
    }
    quit()
  }

  /** Whether the keys go to the open file: it's focused, it's not a diff, and no layer is open. */
  function editing() {
    return (
      !showDiff &&
      openPath !== "" &&
      app.focused().startsWith("viewer") &&
      !quick.open &&
      !choosing &&
      !confirmingForce &&
      !confirmingQuit
    )
  }

  /** Whether the keys go to a file or diff that isn't being edited, with no layer open. */
  function browsing() {
    return (
      openPath !== "" &&
      app.focused().startsWith("viewer") &&
      !editing() &&
      !quick.open &&
      !choosing &&
      !confirmingForce &&
      !confirmingQuit
    )
  }

  /** Scrolls so the cursor is in view, down and across. */
  function revealCursor(buffer: Buffer) {
    const { line, col } = buffer.cursor
    if (wrapping) {
      const view = shown()
      const text = buffer.lines[line] ?? ""
      const cursor = { line, row: rowOf(wrapLine(text, wrapWidth, wrapped), wrapWidth, columnOf(text, col)) }
      const top = topSpot(view)
      if (earlier(cursor, top)) {
        setTop(view, cursor)
      } else if (earlier(below(view, top, viewRows - 1), cursor)) {
        setTop(view, above(view, cursor, viewRows - 1))
      }
      return
    }
    const top = offsets.get(openPath) ?? 0
    if (line < top) {
      offsets.set(openPath, line)
    } else if (line >= top + viewRows) {
      offsets.set(openPath, line - viewRows + 1)
    }
    const x = columnOf(buffer.lines[line] ?? "", col)
    if (x < across) {
      across = Math.max(0, x - 4)
    } else if (x >= across + textRoom) {
      across = x - textRoom + 5
    }
  }

  function copy(text: string, line: boolean) {
    clipboard = { text, line }
    lastFrame?.copy(text)
  }

  /** Copies the selection, or the cursor's line when nothing is selected. Cutting takes it out too. */
  function copyOrCut(buffer: Buffer, cut: boolean) {
    const range = selection(buffer)
    if (range) {
      copy(textIn(buffer, range[0], range[1]), false)
      if (cut) {
        remove(buffer, -1)
      }
      return
    }
    const line = buffer.cursor.line
    copy(`${buffer.lines[line] ?? ""}\n`, true)
    if (!cut) {
      return
    }
    const last = buffer.lines.length - 1
    if (line < last) {
      moveTo(buffer, { line, col: 0 }, false)
      moveTo(buffer, { line: line + 1, col: 0 }, true)
    } else if (line > 0) {
      moveTo(buffer, { line: line - 1, col: (buffer.lines[line - 1] ?? "").length }, false)
      moveTo(buffer, { line, col: (buffer.lines[line] ?? "").length }, true)
    } else {
      moveTo(buffer, { line, col: 0 }, false)
      moveTo(buffer, { line, col: (buffer.lines[line] ?? "").length }, true)
    }
    remove(buffer, -1)
  }

  function paste(buffer: Buffer) {
    if (!clipboard.text) {
      return
    }
    if (clipboard.line && !selection(buffer)) {
      // A whole line goes above the cursor's, and the cursor stays on its text.
      const { line, col } = buffer.cursor
      moveTo(buffer, { line, col: 0 }, false)
      insert(buffer, clipboard.text)
      moveTo(buffer, { line: buffer.cursor.line, col }, false)
      return
    }
    insert(buffer, clipboard.text)
  }

  /** A key for the open file. True when it took it. */
  function editKey(key: Key): boolean {
    const buffer = bufferFor(openPath)
    if (!buffer) {
      return false
    }
    const shift = key.shift
    const word = key.ctrl || key.alt
    let handled = true
    let reveal = true
    if (key.name === "char" && !key.ctrl && !key.alt) {
      insert(buffer, key.text, "type")
    } else if (key.name === "paste") {
      insert(buffer, key.text)
    } else if (key.name === "enter" || key.name === "newline") {
      newline(buffer)
    } else if (key.name === "tab") {
      if (shift) {
        outdent(buffer)
      } else {
        indent(buffer)
      }
    } else if (key.name === "backspace") {
      remove(buffer, -1, word)
    } else if (key.name === "delete") {
      remove(buffer, 1, word)
    } else if (key.name === "left" || key.name === "right") {
      const motion = word ? (key.name === "left" ? "wordLeft" : "wordRight") : key.name
      move(buffer, motion, shift)
    } else if (key.name === "up" || key.name === "down") {
      vertical(buffer, key.name === "down" ? 1 : -1, shift)
    } else if (key.name === "home" || key.name === "end") {
      move(buffer, key.ctrl ? (key.name === "home" ? "top" : "bottom") : key.name, shift)
    } else if (key.name === "pageup" || key.name === "pagedown") {
      vertical(buffer, (key.name === "pageup" ? -1 : 1) * Math.max(1, viewRows - 1), shift)
    } else if (matchesShortcut(key, "ctrl+d") || matchesShortcut(key, "ctrl+u")) {
      vertical(buffer, (key.base === "d" ? 1 : -1) * Math.max(1, Math.floor(viewRows / 2)), false)
    } else if (matchesShortcut(key, "ctrl+s")) {
      save(keyOf(openPath))
      reveal = false
    } else if (matchesShortcut(key, "ctrl+z")) {
      undo(buffer)
    } else if (matchesShortcut(key, "ctrl+y") || matchesShortcut(key, "ctrl+shift+z")) {
      redo(buffer)
    } else if (matchesShortcut(key, "ctrl+a")) {
      selectAll(buffer)
    } else if (matchesShortcut(key, "ctrl+c")) {
      if (!selection(buffer)) {
        // Without a selection, Ctrl+C quits as it does everywhere else.
        return false
      }
      copyOrCut(buffer, false)
      reveal = false
    } else if (matchesShortcut(key, "ctrl+x")) {
      copyOrCut(buffer, true)
    } else if (matchesShortcut(key, "ctrl+v")) {
      paste(buffer)
    } else if (key.name === "escape" && selection(buffer)) {
      buffer.anchor = null
    } else {
      handled = false
    }
    if (handled && reveal) {
      revealCursor(buffer)
    }
    return handled
  }

  /** Moves the cursor down `delta` lines, or rows of them while lines wrap; up when it's negative. */
  function vertical(buffer: Buffer, delta: number, extend: boolean) {
    if (wrapping) {
      moveRows(buffer, delta, extend)
    } else {
      move(buffer, delta > 0 ? "down" : "up", extend, Math.abs(delta))
    }
  }

  /** The place in the text under a cell of the text area. */
  function placeAt(buffer: Buffer, x: number, y: number) {
    const top = offsets.get(openPath) ?? 0
    const row = Math.max(0, Math.min(y - textArea.y, textArea.rows - 1))
    if (wrapping) {
      const view = shown()
      return placeInRow(buffer, below(view, topSpot(view), row), x - textArea.x - textArea.left)
    }
    const line = Math.min(buffer.lines.length - 1, top + row)
    const column = Math.max(0, x - textArea.x - textArea.left) + across
    return { line, col: indexAt(buffer.lines[line] ?? "", column) }
  }

  const EditArea = definePrimitive({
    name: "edit-area",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      // The text: a press puts the cursor there, and Shift+press selects to it. The wheel passes
      // through to the scroll area under it.
      Text: part("text", {
        mouse: (key) => {
          const mouse = key.mouse
          if (mouse?.action !== "press" || mouse.button !== "left") {
            return false
          }
          const buffer = bufferFor(openPath)
          if (!buffer) {
            return false
          }
          moveTo(buffer, placeAt(buffer, mouse.x, mouse.y), key.shift)
          selecting = true
          app.focus("viewer")
          return true
        },
      }),
      // While a press drags, the whole screen: the pointer can leave the text and still select.
      Grab: part("grab", {
        mouse: (key) => {
          const mouse = key.mouse
          if (!mouse || mouse.action.startsWith("scroll-")) {
            return true
          }
          const buffer = bufferFor(openPath)
          if (mouse.action === "drag" && buffer) {
            moveTo(buffer, placeAt(buffer, mouse.x, mouse.y), true)
            revealCursor(buffer)
            return true
          }
          // A release, or anything else: a terminal may miss the release outside its window.
          selecting = false
          return true
        },
      }),
    }),
  })

  function drawEditArea(frame: Frame) {
    const shown = !showDiff && bufferFor(openPath) !== null
    if (!shown) {
      selecting = false
    }
    EditArea.Root(frame, { id: "edit-area", agent: "hidden" }, (area) => {
      if (!shown) {
        return
      }
      EditArea.Text(area, { x: textArea.x, y: textArea.y, columns: Math.max(0, textArea.columns - 1), rows: textArea.rows }, () => {})
      if (selecting) {
        EditArea.Grab(area, frame.rect, () => {})
      }
    })
  }

  /** What quick open runs when its query starts with `>`. Each returns the part to focus next. */
  const commands = new Map<string, () => string>([
    ["Open Settings", openSettings],
    ["Save", () => (openPath && buffers.has(keyOf(openPath)) && save(keyOf(openPath)), stay())],
    ["Save All", () => (saveAll(), stay())],
    ["Show Changes", showChanges],
    ["Toggle Word Wrap", () => (setWrapping(!wrapping), stay())],
    ["Pull", () => (runSync("pull"), stay())],
    ["Pull with Rebase", () => (runSync("pull-rebase"), stay())],
    ["Pull with Merge", () => (runSync("pull-merge"), stay())],
    ["Push", () => (runSync("push"), stay())],
    ["Force Push", () => (askForcePush(), stay())],
    ["Fetch", () => (runSync("fetch"), stay())],
  ])

  /** Quick open's query starts with `>` for commands; without it, it searches files. */
  function inCommands(query: string) {
    return query.startsWith(">")
  }

  function search(query: string): string[] {
    if (inCommands(query)) {
      return fuzzyFind([...commands.keys()], query.slice(1).trim(), 200)
    }
    return fuzzyFind(quick.all ?? [], query, 200)
  }

  function showQuickOpen() {
    quick.open = true
    quick.query = ""
    quick.index = 0
    quick.results = search("")
    if (quick.stale) {
      indexed = index(true)
    }
  }

  /** A part to focus once the frame without the quick-open layer is drawn: inside it, nothing else can be. */
  let focusNext = ""

  function hideQuickOpen() {
    quick.open = false
    focusNext = openPath ? "viewer" : "files"
  }

  function pickQuickOpen() {
    const picked = quick.results[quick.index]
    quick.open = false
    const command = inCommands(quick.query) && picked ? commands.get(picked) : undefined
    if (command) {
      focusNext = command()
    } else if (inCommands(quick.query)) {
      focusNext = openPath ? "viewer" : "files"
    } else if (picked) {
      reveal(picked)
      focusNext = "viewer"
    } else {
      focusNext = "files"
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Quick open: a modal layer that takes the arrows, Enter and Escape before its input does.

  const QuickOpen = definePrimitive({
    name: "quick-open",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      Layer: part("layer", {
        trap: true,
        keys: (key) => {
          const count = quick.results.length
          if (key.name === "escape") {
            hideQuickOpen()
            return true
          }
          if (matchesShortcut(key, "ctrl+c") || matchesShortcut(key, "ctrl+q")) {
            hideQuickOpen()
            requestQuit()
            return true
          }
          if (key.name === "enter") {
            pickQuickOpen()
            return true
          }
          if (key.name === "up" || matchesShortcut(key, "ctrl+k")) {
            quick.index = count ? (quick.index - 1 + count) % count : 0
            return true
          }
          if (key.name === "down" || matchesShortcut(key, "ctrl+j")) {
            quick.index = count ? (quick.index + 1) % count : 0
            return true
          }
          return false
        },
      }),
    }),
  })

  function drawQuickOpen(frame: Frame) {
    const width = Math.min(80, frame.rect.columns - 4)
    const height = Math.min(18, frame.rect.rows - 4)
    const box: Rect = {
      x: Math.floor((frame.rect.columns - width) / 2),
      y: 2,
      columns: width,
      rows: height,
    }
    QuickOpen.Root(frame, { id: "quick-open", agent: "hidden" }, (root) =>
      QuickOpen.Layer(root, box, () => {
        paint(frame, box, style.overlay)
        const field: Rect = { x: box.x + 2, y: box.y + 1, columns: box.columns - 4, rows: 1 }
        text(frame, box.x + 1, field.y, "›", mergeStyles(style.overlay, { fg: color.accent }))
        Input.Root(
          frame,
          {
            id: "quick-search",
            label: inCommands(quick.query) ? "Run command" : "Open file",
            value: quick.query,
            placeholder: "Search files by name, or type > for commands",
            autoFocus: true,
            onValueChange: (value) => {
              quick.query = value
              quick.index = 0
              quick.results = search(value)
            },
          },
          (input) => Input.Field(input, field),
        )
        text(frame, box.x, box.y + 2, "─".repeat(box.columns), mergeStyles(style.overlay, { fg: color.border }))
        const list: Rect = { x: box.x, y: box.y + 3, columns: box.columns, rows: box.rows - 3 }
        if (quick.results.length === 0) {
          const empty = inCommands(quick.query)
            ? "No matching commands"
            : quick.all
              ? "No matching files"
              : "Indexing files…"
        text(frame, list.x + 2, list.y, empty, mergeStyles(style.overlay, { fg: color.muted }))
          return
        }
        const first = Math.max(0, Math.min(quick.index - list.rows + 1, quick.results.length - list.rows))
        const top = Math.max(0, Math.min(first, quick.index))
        for (let row = 0; row < list.rows && top + row < quick.results.length; row++) {
          const path = quick.results[top + row] as string
          const on = top + row === quick.index
          const ground: StyleInput = on ? { bg: color.focused, fg: color.bright } : style.overlay
          const y = list.y + row
          paint(frame, { x: list.x, y, columns: list.columns, rows: 1 }, ground)
          const slash = path.lastIndexOf("/")
          const name = path.slice(slash + 1)
          const folder = slash >= 0 ? path.slice(0, slash) : ""
          const x = text(frame, list.x + 2, y, truncate(name, list.columns - 4), ground)
          if (folder) {
            const room = list.x + list.columns - 2 - (x + 1)
            if (room > 3) {
              text(frame, x + 1, y, truncate(folder, room), mergeStyles(ground, { fg: on ? color.text : color.muted }))
            }
          }
        }
      }),
    )
  }

  // The whole screen as one layer: it hears Ctrl+P before the focused part (the tree would take
  // it as "up"), and then every key no part took.
  const Shell = definePrimitive({
    name: "shell",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      Screen: part("screen", {
        trap: true,
        keysFirst: (key) => {
          warning = ""
          if (key.name !== "mouse") {
            notice.title = ""
          }
          if (app.focused().startsWith("files") && foldEmpty(key)) {
            return true
          }
          // Only some terminals send Ctrl+, (kitty, Ghostty, WezTerm); the command works everywhere.
          if (matchesShortcut(key, "ctrl+,")) {
            app.focus(openSettings())
            return true
          }
          if (matchesShortcut(key, "ctrl+p")) {
            showQuickOpen()
            return true
          }
          if (matchesShortcut(key, "alt+z")) {
            setWrapping(!wrapping)
            return true
          }
          if (editing() && editKey(key)) {
            return true
          }
          if (wrapping && browsing() && scrollWrapped(key)) {
            return true
          }
          // Ctrl+C and Ctrl+Q quit, but ask first while files have unsaved edits.
          if (matchesShortcut(key, "ctrl+q") || matchesShortcut(key, "ctrl+c")) {
            if (!confirmingQuit) {
              requestQuit()
            }
            return true
          }
          return false
        },
        // Keys the focused part didn't take. An open layer keeps its keys from `runApp`'s handler.
        keys: (key) => keys(key),
        // A move no part took: redraw when it goes onto a heading button or off one, so the button
        // lights up and the status bar says what it does.
        mouse: (key) => {
          const mouse = key.mouse
          if (mouse?.action !== "move") {
            return false
          }
          const over = headingButtons.some((button) => mouse.y === headingRow && mouse.x >= button.x && mouse.x < button.x + button.columns)
          return over || hoverHint !== ""
        },
      }),
    }),
  })

  // ---------------------------------------------------------------------------------------------
  // Changes: the files changed since the last commit, above the explorer.

  /** The sidebar: the changes on top when the folder is in a git repository, the explorer below. */
  function drawSidebar(frame: Frame, rect: Rect) {
    if (!changes) {
      drawExplorer(frame, rect)
      return
    }
    // The list takes up to two fifths of the sidebar; past that it scrolls.
    const most = Math.max(1, Math.floor(rect.rows * 0.4) - 1)
    const listRows = Math.min(Math.max(1, changes.length), most)
    const [top, rule, rest] = splitThree(rect, "rows", [1 + listRows, 1, -1])
    drawChanges(frame, top, changes, branch)
    text(frame, rule.x, rule.y, "─".repeat(rule.columns), { bg: color.sideBar, fg: color.border })
    drawExplorer(frame, rest)
  }

  function drawChanges(frame: Frame, rect: Rect, list: Change[], on: Branch | null) {
    paint(frame, rect, style.sidebar)
    const [title, body] = splitTwo(rect, "rows", [1, -1])
    drawChangesTitle(frame, title, on)
    Listbox.Root(
      frame,
      {
        id: "changes",
        label: "Changes",
        items: list.map((change) => ({ value: change.path, label: change.path })),
        highlighted: changeHighlighted,
        tabIndex: 1,
        typeahead: false,
        spaceSelects: false,
        loop: false,
        style: style.sidebar,
        onHighlight: (value) => {
          // Moving through the changes previews each diff, as the explorer previews each file.
          openDiff(value)
        },
        onValueChange: (value, details) => {
          details.cancel()
          openDiff(value)
          if (details.source === "keyboard") {
            app.focus("viewer")
          }
        },
      },
      (listbox) => {
        Listbox.Content(listbox, body)
        if (list.length === 0) {
          text(frame, body.x + 2, body.y, truncate("No changes", body.columns - 2), mergeStyles(style.sidebar, { fg: color.muted, italic: true }))
          return
        }
        const focused = app.focused().startsWith("changes")
        const offset = listbox.state.offset
        for (let index = 0; index < body.rows && offset + index < list.length; index++) {
          const change = list[offset + index] as Change
          const y = body.y + index
          const current = change.path === changeHighlighted
          const opened = showDiff && change.path === openPath
          const bg = current ? (focused ? color.focused : color.unfocused) : opened ? color.open : color.sideBar
          const active = current && focused
          const ground: StyleInput = { bg, fg: active ? color.bright : color.text }
          paint(frame, { x: body.x, y, columns: body.columns, rows: 1 }, ground)
          // The letter at the right edge, the name, then its folder in grey in what room is left.
          const letterX = body.x + body.columns - 2
          text(frame, letterX, y, change.kind, mergeStyles(ground, KIND_STYLES[change.kind]))
          const slash = change.path.lastIndexOf("/")
          const name = change.path.slice(slash + 1)
          const folder = slash >= 0 ? change.path.slice(0, slash) : ""
          const nameStyle = mergeStyles(ground, {
            fg: change.kind === "D" ? color.muted : active ? color.bright : color.text,
            strikethrough: change.kind === "D",
            bold: opened,
          })
          const end = letterX - 1
          const x = text(frame, body.x + 2, y, truncate(name, Math.max(0, end - body.x - 2)), nameStyle)
          const room = end - (x + 1)
          if (folder && room > 3) {
            text(frame, x + 1, y, truncateStart(folder, room), mergeStyles(ground, { fg: active ? color.text : color.faint }))
          }
        }
      },
    )
  }

  /** "1 commit", "2 commits". */
  function commits(count: number) {
    return count === 1 ? "1 commit" : `${count} commits`
  }

  /** Whether there are changes to tracked files: what keeps a rebase from starting. */
  function uncommitted() {
    return (changes ?? []).some((change) => change.kind !== "U")
  }

  /** What the config said, for a hint: " (pull.rebase in your git config)". */
  function fromConfig() {
    return pullMode.setting ? ` (${pullMode.setting} in your git config)` : ""
  }

  interface HeadingButton {
    /** With the commit count, and without it for a narrow sidebar. */
    label: string
    short: string
    hint: string
    run: () => void
    /** Drawn grey: clicking it only says why it can't run. */
    blocked?: boolean
  }

  /**
   * The buttons the branch needs now. Each says what it does: Pull when the branch can only move
   * forward, Rebase or Merge when both sides have commits and the git config says which, and
   * "Pull…" to choose when it doesn't. Push is grey while there is something to pull first.
   */
  function headingButtonsFor(on: Branch): HeadingButton[] {
    if (!on.upstream) {
      if (!hasRemote || on.unborn) {
        return []
      }
      return [
        {
          label: "Publish",
          short: "Publish",
          hint: `Push ${on.name} to the remote and pull from it from now on.`,
          run: () => runSync("publish"),
        },
      ]
    }
    const buttons: HeadingButton[] = []
    const where = on.upstream
    if (on.behind) {
      const count = `↓${on.behind}`
      if (!on.ahead && !pullMode.alwaysMerge) {
        buttons.push({
          label: `${count} Pull`,
          short: "Pull",
          hint: `Bring in ${commits(on.behind)} from ${where}. Your branch moves forward; nothing is merged or rewritten.`,
          run: () => runSync("pull-ff"),
        })
      } else if (pullMode.mode === "rebase" && on.ahead) {
        const dirty = uncommitted() ? " You have uncommitted changes: commit or stash them first." : ""
        buttons.push({
          label: `${count} Rebase`,
          short: "Rebase",
          hint: `Put your ${commits(on.ahead)} on top of the ${on.behind} from ${where}${fromConfig()}.${dirty}`,
          run: () => runSync("pull-rebase"),
        })
      } else if (pullMode.mode === "merge" || pullMode.alwaysMerge) {
        buttons.push({
          label: `${count} Merge`,
          short: "Merge",
          hint: `Merge the ${commits(on.behind)} from ${where} with a merge commit${fromConfig()}.`,
          run: () => runSync(pullMode.alwaysMerge ? "pull" : "pull-merge"),
        })
      } else {
        buttons.push({
          label: `${count} Pull…`,
          short: "Pull…",
          hint: `You and ${where} both have new commits. Click to choose rebase or merge.`,
          run: () => {
            choice = "pull-rebase"
            choosing = true
          },
        })
      }
    }
    if (on.ahead) {
      const blocked = on.behind > 0
      buttons.push({
        label: `↑${on.ahead} Push`,
        short: "Push",
        hint: blocked
          ? `${where} has ${commits(on.behind)} you don't, so git would refuse the push. Pull first.`
          : `Push your ${commits(on.ahead)} to ${where}.`,
        blocked,
        run: blocked
          ? () => tell("Pull first", `${where} has ${commits(on.behind)} you don't have, so git would refuse the push. Pull them in, then push.`, true)
          : () => runSync("push"),
      })
    }
    return buttons
  }

  /** The heading's buttons as last drawn, and the row they are on, for a click to find. */
  let headingButtons: { x: number; columns: number; run: () => void }[] = []
  let headingRow = -1

  const SyncButtons = definePrimitive({
    name: "sync-buttons",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      // The heading row: a press on a button runs it. Not focusable: the keys use the commands.
      Row: part("row", {
        mouse: (key) => {
          const mouse = key.mouse
          if (mouse?.action !== "press" || mouse.button !== "left") {
            return false
          }
          const hit = headingButtons.find((button) => mouse.x >= button.x && mouse.x < button.x + button.columns)
          if (!hit) {
            return false
          }
          hit.run()
          return true
        },
      }),
    }),
  })

  /**
   * The panel's heading says what the changes are measured from: "Changes on main", or "Changes at
   * 1a2b3c4" with no branch. At the right are the buttons the branch needs now. Where the sidebar
   * is narrow, "Changes on" goes first, then the buttons lose their counts, then the name is cut.
   */
  function drawChangesTitle(frame: Frame, title: Rect, on: Branch | null) {
    const end = title.x + title.columns - 1
    const buttons = on && !on.detached ? headingButtonsFor(on) : []
    let right = end
    headingButtons = []
    headingRow = title.y
    const name = on?.name ?? ""
    const width = (labels: string[]) => labels.reduce((sum, label) => sum + widthOf(label) + 3, 0)
    const full = buttons.map((button) => button.label)
    // Keep at least 8 columns, or the whole name, for the branch.
    const wanted = Math.min(8, widthOf(name))
    const compact = right - (title.x + 1) - width(full) < wanted
    for (const button of [...buttons].reverse()) {
      const label = compact ? button.short : button.label
      const columns = widthOf(label) + 2
      const x = right - columns
      const hover = frame.pointer.y === title.y && frame.pointer.x >= x && frame.pointer.x < x + columns
      // While git runs, the buttons stay where they are, grey, and do nothing.
      const look = button.blocked || syncing ? style.buttonBlocked : hover ? style.buttonHover : style.button
      text(frame, x, title.y, ` ${label} `, look)
      if (hover) {
        hoverHint = syncing ? `${SYNCING[syncing]} The buttons work again when it's done.` : button.hint
      }
      headingButtons.push({ x, columns, run: syncing ? () => {} : button.run })
      right = x - 1
    }
    // The spinner's cell, left of the buttons, is kept even when idle: nothing moves when git starts.
    if (on) {
      const spinX = right - 1
      if (syncing) {
        text(frame, spinX, title.y, SPINNER[Math.floor(Date.now() / SPIN_MS) % SPINNER.length] as string, style.spinner)
        if (frame.pointer.y === title.y && frame.pointer.x === spinX) {
          hoverHint = SYNCING[syncing]
        }
      }
      right = spinX - 1
    }
    SyncButtons.Root(frame, { id: "sync-buttons", agent: "hidden" }, (root) => SyncButtons.Row(root, title, () => {}))

    const lead = on ? (on.detached ? "Changes at " : "Changes on ") : "Changes"
    const room = right - (title.x + 1)
    const showLead = !name || widthOf(lead) + widthOf(name) <= room
    let x = title.x + 1
    if (showLead) {
      x = text(frame, x, title.y, lead, name ? style.titlePath : style.title)
    }
    text(frame, x, title.y, truncate(name, Math.max(0, right - x)), style.title)
  }

  // ---------------------------------------------------------------------------------------------
  // Rebase or merge: asked when both sides have commits and the git config doesn't say how.

  /** The choice's two rows as last drawn, for a click to find. */
  let choiceRows: { y: number; action: "pull-rebase" | "pull-merge" }[] = []

  function closeChoice(run: boolean) {
    choosing = false
    focusNext = stay()
    if (run) {
      runSync(choice)
    }
  }

  const PullChoice = definePrimitive({
    name: "pull-choice",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      Layer: part("layer", {
        trap: true,
        // First, before the focused part: Enter and the arrows must not reach the explorer.
        keysFirst: (key) => {
          if (key.name === "mouse") {
            const mouse = key.mouse
            const row = choiceRows.find((each) => each.y === mouse?.y)
            if (mouse?.action === "press" && mouse.button === "left" && row) {
              choice = row.action
              closeChoice(true)
            }
            return true
          }
          if (key.name === "escape") {
            closeChoice(false)
          } else if (key.name === "enter") {
            closeChoice(true)
          } else if (key.name === "up" || key.name === "down" || key.name === "tab") {
            choice = choice === "pull-rebase" ? "pull-merge" : "pull-rebase"
          } else if (key.name === "char" && key.alone && key.text.toLowerCase() === "r") {
            choice = "pull-rebase"
            closeChoice(true)
          } else if (key.name === "char" && key.alone && key.text.toLowerCase() === "m") {
            choice = "pull-merge"
            closeChoice(true)
          }
          return true
        },
      }),
    }),
  })

  function drawPullChoice(frame: Frame) {
    const on = branch
    const open = choosing && on !== null
    choiceRows = []
    PullChoice.Root(frame, { id: "pull-choice", label: "Rebase or merge", agent: "hidden" }, (root) => {
      if (!open || !on) {
        return
      }
      const width = Math.min(frame.rect.columns - 4, 66)
      const inner = width - 6
      const intro = wrap(
        `You have ${commits(on.ahead)} that ${on.upstream} doesn't, and it has ${commits(on.behind)} you don't. How do you want to combine them?`,
        inner,
      )
      const options: { action: "pull-rebase" | "pull-merge"; name: string; what: string }[] = [
        { action: "pull-rebase", name: "Rebase", what: `put your ${commits(on.ahead)} on top of theirs` },
        { action: "pull-merge", name: "Merge", what: "add a merge commit that joins both" },
      ]
      const note = uncommitted() ? wrap("You have uncommitted changes: a rebase won't start until you commit or stash them.", inner) : []
      const rows = 1 + 1 + 1 + intro.length + 1 + options.length + 1 + (note.length ? note.length + 1 : 0) + 1 + 1
      const box: Rect = {
        x: Math.floor((frame.rect.columns - width) / 2),
        y: Math.max(1, Math.floor((frame.rect.rows - rows) / 3)),
        columns: width,
        rows: Math.min(rows, frame.rect.rows - 2),
      }
      PullChoice.Layer(root, box, () => {
        paint(frame, box, style.confirm)
        let y = box.y + 1
        text(frame, box.x + 3, y, "Both sides have new commits", style.confirmTitle)
        y += 2
        for (const line of intro) {
          text(frame, box.x + 3, y++, line, style.confirm)
        }
        y++
        for (const option of options) {
          const on = option.action === choice
          const ground = on ? style.choiceOn : style.confirm
          paint(frame, { x: box.x + 2, y, columns: box.columns - 4, rows: 1 }, ground)
          const x = text(frame, box.x + 3, y, `${on ? "›" : " "} ${option.name}`, mergeStyles(ground, { bold: true }))
          text(frame, Math.max(x + 2, box.x + 14), y, truncate(option.what, box.x + box.columns - 3 - Math.max(x + 2, box.x + 14)), ground)
          choiceRows.push({ y, action: option.action })
          y++
        }
        y++
        if (note.length) {
          for (const line of note) {
            text(frame, box.x + 3, y++, line, style.confirmHint)
          }
          y++
        }
        text(frame, box.x + 3, y, truncate("↑↓ choose   Enter run   Esc cancel", inner), style.confirmHint)
      })
    })
  }

  /** The last push, pull or fetch's notice, in the bottom right corner above the status bar. */
  function drawNotice(frame: Frame, main: Rect) {
    if (!notice.title) {
      return
    }
    const width = Math.min(58, main.columns - 4)
    if (width < 20) {
      return
    }
    const inner = width - 5
    const lines = notice.detail ? wrap(notice.detail, inner) : []
    const hint = notice.failed ? "Press any key to close" : ""
    // A row of padding, the title, then a gap and the detail, then a gap and the hint, and padding.
    const rows = 3 + (lines.length ? lines.length + 1 : 0) + (hint ? 2 : 0)
    const box: Rect = {
      x: main.x + main.columns - width - 2,
      y: Math.max(main.y, main.y + main.rows - rows - 1),
      columns: width,
      rows: Math.min(rows, main.rows),
    }
    paint(frame, box, style.toast)
    const mark = notice.failed ? style.toastFailed : style.toastDone
    for (let y = box.y; y < box.y + box.rows; y++) {
      text(frame, box.x, y, "▌", mark)
    }
    let y = box.y + 1
    text(frame, box.x + 3, y, truncate(notice.title, inner), style.toastTitle)
    y += 2
    for (const line of lines) {
      if (y >= box.y + box.rows - 1) {
        break
      }
      text(frame, box.x + 3, y, line, style.toast)
      y++
    }
    if (hint && box.rows > 4) {
      text(frame, box.x + 3, box.y + box.rows - 2, truncate(hint, inner), style.confirmHint)
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Force push: a confirmation over everything, since it replaces commits on the remote.

  const ForceConfirm = definePrimitive({
    name: "force-confirm",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      Layer: part("layer", {
        trap: true,
        // First, before the focused part: Enter must not reach the explorer behind it.
        keysFirst: (key) => {
          if (key.name === "mouse") {
            return true
          }
          if (key.name === "escape" || (key.name === "char" && key.alone && key.text.toLowerCase() === "n")) {
            confirmingForce = false
            focusNext = stay()
            return true
          }
          if (key.name === "enter" || (key.name === "char" && key.alone && key.text.toLowerCase() === "y")) {
            confirmingForce = false
            focusNext = stay()
            runSync("force-push")
            return true
          }
          // Nothing else reaches the screen behind it while it's open.
          return true
        },
      }),
    }),
  })

  function drawForceConfirm(frame: Frame) {
    const on = branch
    const open = confirmingForce && on !== null
    const lines = on
      ? [
          `Force push ${on.name} to ${on.upstream}?`,
          "",
          "This replaces the remote branch with yours. It stops if the",
          "remote has commits you haven't fetched, so none are lost unseen.",
        ]
      : []
    const width = Math.min(frame.rect.columns - 4, Math.max(...lines.map((line) => widthOf(line)), 30) + 6)
    const box: Rect = {
      x: Math.floor((frame.rect.columns - width) / 2),
      y: Math.max(1, Math.floor(frame.rect.rows / 3) - 3),
      columns: width,
      rows: lines.length + 4,
    }
    ForceConfirm.Root(frame, { id: "force-confirm", label: "Force push", agent: "hidden" }, (root) => {
      if (!open) {
        return
      }
      ForceConfirm.Layer(root, box, () => {
        paint(frame, box, style.confirm)
        lines.forEach((line, row) => {
          text(frame, box.x + 3, box.y + 1 + row, truncate(line, box.columns - 6), row === 0 ? style.confirmTitle : style.confirm)
        })
        const hint = "Enter force push   Esc cancel"
        text(frame, box.x + 3, box.y + box.rows - 2, truncate(hint, box.columns - 6), style.confirmHint)
      })
    })
  }

  // ---------------------------------------------------------------------------------------------
  // Quit with unsaved edits: save them, throw them away, or stay.

  function closeQuit(then: "save" | "discard" | "stay") {
    confirmingQuit = false
    focusNext = stay()
    if (then === "discard" || (then === "save" && saveAll())) {
      quit()
    }
  }

  const QuitConfirm = definePrimitive({
    name: "quit-confirm",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      Layer: part("layer", {
        trap: true,
        keysFirst: (key) => {
          const letter = key.name === "char" && key.alone ? key.text.toLowerCase() : ""
          if (key.name === "enter" || letter === "s" || matchesShortcut(key, "ctrl+s")) {
            closeQuit("save")
          } else if (letter === "d") {
            closeQuit("discard")
          } else if (key.name === "escape" || letter === "c") {
            closeQuit("stay")
          }
          // Nothing else reaches the screen behind it while it's open.
          return true
        },
      }),
    }),
  })

  function drawQuitConfirm(frame: Frame) {
    const dirty = confirmingQuit ? dirtyFiles() : []
    const names = dirty.map((key) => basename(key))
    const listed = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ")
    const width = Math.min(frame.rect.columns - 4, 62)
    const detail = wrap(`${names.length === 1 ? "1 file has" : `${names.length} files have`} unsaved changes: ${listed}.`, width - 6)
    const box: Rect = {
      x: Math.floor((frame.rect.columns - width) / 2),
      y: Math.max(1, Math.floor(frame.rect.rows / 3) - 3),
      columns: width,
      rows: detail.length + 6,
    }
    QuitConfirm.Root(frame, { id: "quit-confirm", label: "Unsaved changes", agent: "hidden" }, (root) => {
      if (!confirmingQuit) {
        return
      }
      QuitConfirm.Layer(root, box, () => {
        paint(frame, box, style.confirm)
        text(frame, box.x + 3, box.y + 1, truncate("Save before quitting?", box.columns - 6), style.confirmTitle)
        detail.forEach((line, row) => {
          text(frame, box.x + 3, box.y + 3 + row, line, style.confirm)
        })
        const hint = "Enter save all   d discard   Esc cancel"
        text(frame, box.x + 3, box.y + box.rows - 2, truncate(hint, box.columns - 6), style.confirmHint)
      })
    })
  }

  // ---------------------------------------------------------------------------------------------
  // Explorer

  function drawExplorer(frame: Frame, rect: Rect) {
    paint(frame, rect, style.sidebar)
    const [title, body] = splitTwo(rect, "rows", [1, -1])
    const path = truncateStart(shortPath(root), title.columns - 2)
    const name = basename(root)
    const folder = name && path.endsWith(name) ? path.slice(0, path.length - name.length) : ""
    const x = text(frame, title.x + 1, title.y, folder, style.titlePath)
    text(frame, x, title.y, path.slice(folder.length), style.title)

    Tree.Root(
      frame,
      {
        id: "files",
        label: "Files",
        items: treeItems(),
        expanded,
        highlighted,
        autoFocus: true,
        tabIndex: 2,
        typeahead: false,
        spaceSelects: false,
        style: style.sidebar,
        onExpandedChange: (next) => {
          for (const value of next) {
            if (!expanded.includes(value)) {
              files.load(value)
            }
          }
          expanded = next
        },
        onHighlight: (value) => {
          highlighted = value
          // Moving through the tree previews each file, as a single click does in an editor.
          if (files.node(value)?.dir === false) {
            open(value)
          }
        },
        onValueChange: (value, details) => {
          // Enter or a click: a folder opens or closes, a file opens. Nothing stays "selected".
          details.cancel()
          if (value === UP) {
            goUp()
            return
          }
          const node = files.node(value)
          if (!node) {
            return
          }
          highlighted = value
          if (node.dir) {
            toggleFolder(value)
            return
          }
          open(value)
          if (details.source === "keyboard") {
            app.focus("viewer")
          }
        },
      },
      (tree) => {
        if (scrollToTop) {
          scrollToTop = false
          tree.state.offset = 0
          tree.state.reveal = true
        }
        Tree.Content(tree, body)
        // Draw the rows over the built-in ones: our own markers, colors and the open file.
        const rows = tree.api.rows()
        const focused = app.focused().startsWith("files")
        visibleFiles = []
        visibleRows = []
        labels.clear()
        for (const row of rows) {
          if (row.value === UP) {
            continue
          }
          visibleRows.push(row.value)
          labels.set(row.value, row.label)
          if (files.node(row.value)?.dir === false) {
            visibleFiles.push(row.value)
          }
        }
        const offset = tree.state.offset
        for (let index = 0; index < body.rows && offset + index < rows.length; index++) {
          const row = rows[offset + index]
          if (!row) {
            continue
          }
          const node = files.node(row.value)
          const y = body.y + index
          const current = row.value === highlighted
          const bg = current
            ? focused
              ? color.focused
              : color.unfocused
            : row.value === openPath && !showDiff
              ? color.open
              : color.sideBar
          const active = current && focused
          const base: StyleInput = { bg, fg: active ? color.bright : row.value === UP ? color.muted : color.text }
          const dim = node?.ignored === true && !active
          const ground = dim ? mergeStyles(base, style.ignored) : base
          paint(frame, { x: body.x, y, columns: body.columns, rows: 1 }, ground)
          const indent = 1 + row.depth * 2
          if (node?.dir) {
            const arrow = dim ? ground : mergeStyles(ground, { fg: color.muted })
            text(frame, body.x + indent, y, expanded.includes(row.value) ? "▾" : "▸", arrow)
          }
          const edited = buffers.get(keyOf(row.value))
          const dirty = edited !== undefined && isDirty(edited) && body.columns > indent + 6
          const name = truncate(row.label, Math.max(0, body.columns - indent - (dirty ? 5 : 3)))
          const opened: StyleInput = dim ? { bold: true } : { fg: color.bright, bold: true }
          const nameStyle = row.value === openPath && !showDiff ? mergeStyles(ground, opened) : ground
          text(frame, body.x + indent + 2, y, name, nameStyle)
          if (dirty) {
            text(frame, body.x + body.columns - 2, y, "●", mergeStyles(ground, { fg: color.modified }))
          }
        }
      },
    )
  }

  // ---------------------------------------------------------------------------------------------
  // Viewer

  function drawViewer(frame: Frame, rect: Rect) {
    paint(frame, rect, style.editor)
    viewBody = null
    const [header, rule, body] = splitThree(rect, "rows", [1, 1, -1])
    text(frame, rule.x, rule.y, "─".repeat(rule.columns), style.rule)

    if (showDiff) {
      drawDiff(frame, header, body)
      return
    }

    const doc: Doc | null = openPath ? openDoc(root, openPath) : null
    const buffer = bufferFor(openPath)

    if (doc) {
      const slash = openPath.lastIndexOf("/")
      const name = openPath.slice(slash + 1)
      let x = text(frame, header.x + 2, header.y, truncate(name, header.columns - 4), style.tab)
      if (buffer && isDirty(buffer)) {
        const disk = diskState(keyOf(openPath), buffer)
        const mark = disk === "deleted" ? "● deleted on disk" : disk === "changed" ? "● changed on disk" : "●"
        x = text(frame, x + 1, header.y, truncate(mark, Math.max(0, header.x + header.columns - x - 2)), style.dirty)
      }
      if (slash > 0) {
        const room = header.x + header.columns - (x + 3)
        if (room > 3) {
          text(frame, x + 2, header.y, truncate(shortPath(openPath.slice(0, slash)), room), style.tabPath)
        }
      }
    }

    const lines = buffer?.lines ?? doc?.lines ?? []
    const focused = app.focused().startsWith("viewer")
    const gutter = Math.max(3, String(lines.length).length) + 2
    if (doc) {
      // Measured as if the scroll bar shows, so the rows don't change when it comes or goes, and
      // a column is kept for the cursor at the end of a full row.
      wrapWidth = Math.max(1, body.columns - gutter - 3)
    }
    ScrollArea.Root(
      frame,
      {
        id: "viewer",
        label: doc ? `File ${openPath}` : "File",
        total: scrollTotal(lines.length, body.rows),
        offset: offsets.get(openPath) ?? 0,
        tabIndex: 3,
        style: style.editor,
        onOffsetChange: (offset) => {
          if (offset !== (offsets.get(openPath) ?? 0)) {
            subrows.delete(openPath)
          }
          offsets.set(openPath, offset)
        },
      },
      (area) =>
        ScrollArea.Viewport(area, body, (viewport) => {
          const { x, y, rows, columns } = viewport.rect
          viewRows = rows
          if (!doc) {
            const hint = "Pick a file on the left, or press Ctrl+P to search."
            text(frame, x + 2, y + 1, truncate(hint, columns - 2), style.notice)
            return
          }
          if (doc.notice && !buffer) {
            const missingSettings = openPath === settingsFile && !existsSync(openPath)
            const notice = missingSettings ? SETTINGS_HINT : [doc.notice]
            notice.forEach((line, row) => {
              if (row + 1 < rows) {
                text(frame, x + 2, y + 1 + row, truncate(line, columns - 2), style.notice)
              }
            })
            return
          }
          viewBody = viewport.rect
          const room = Math.max(0, columns - gutter - 1)
          textArea = { x, y, columns, rows, left: gutter + 1 }
          textRoom = Math.max(1, room)
          const textX = x + gutter + 1
          const offset = viewport.api.offset()
          const range = buffer ? selection(buffer) : null
          const cursorLine = buffer?.cursor.line ?? -1
          const cursorX = buffer && focused ? columnOf(lines[cursorLine] ?? "", buffer.cursor.col) : -1
          const syntax = buffer ? syntaxOf(buffer, openPath) : null
          const ids = syntax ? syntaxStyles(frame, color.editor) : null
          const chosen = syntax ? syntaxStyles(frame, color.selection) : null
          // The lines on screen need the state each starts in; a large file gets there a slice at a time.
          if (syntax && !advance(syntax, lines, offset + rows, Date.now() + FRAME_LEX_MS)) {
            lexLater()
          }
          let rough = 0
          let row = 0
          for (let index = offset; row < rows && index < lines.length; index++) {
            const full = lines[index] as string
            // Without wrapping, each line is one row from column `across`; with it, rows of `wrapWidth`.
            const count = wrapping ? wrapLine(full, wrapWidth, wrapped).count : 1
            const first = wrapping && index === offset ? Math.min(subrows.get(openPath) ?? 0, count - 1) : 0
            const end = Math.min(count, first + rows - row)
            let from = 0
            let to = 0
            if (range && index >= range[0].line && index <= range[1].line) {
              // The selected columns of this line, and one more for its line break when the selection goes on.
              from = index === range[0].line ? columnOf(full, range[0].col) : 0
              to = index === range[1].line ? columnOf(full, range[1].col) : columnOf(full, full.length) + 1
            }
            // Past what's worked out, each line starts where the one above it left off, from a guess.
            const state = syntax ? (index < syntax.valid ? (syntax.states[index] as number) : rough) : 0
            const colored = syntax !== null && full.length > 0
            if (colored) {
              const reach = !wrapping ? across + room : end < count ? rowStart(wrapped, wrapWidth, end) : Number.MAX_SAFE_INTEGER
              lexShown(syntax.lang, full, state, 0, reach)
            }
            for (let sub = first; sub < end; sub++, row++) {
              const left = wrapping ? rowStart(wrapped, wrapWidth, sub) : across
              const next = wrapping && sub + 1 < count ? rowStart(wrapped, wrapWidth, sub + 1) : Number.MAX_SAFE_INTEGER
              const span = Math.min(room, next - left)
              const lineY = y + row
              if (sub === 0) {
                const number = String(index + 1)
                text(frame, x + gutter - 1 - number.length, lineY, number, index === cursorLine ? style.lineNumber : style.gutter)
              }
              const line = visibleSlice(full, left, span)
              if (line) {
                text(frame, textX, lineY, line, style.editor, viewport.rect)
              }
              const start = Math.max(from, left)
              const stop = Math.min(to, left + span)
              if (stop > start) {
                const cellX = textX + start - left
                paint(frame, { x: cellX, y: lineY, columns: stop - start, rows: 1 }, style.selected)
                const shown = visibleSlice(full, start, stop - start)
                if (shown) {
                  text(frame, cellX, lineY, shown, style.selected, viewport.rect)
                }
              }
              if (colored && ids && chosen) {
                colorRow(frame, lineY, textX, left, span, ids, from, to, chosen)
              }
              if (index === cursorLine && cursorX >= left && cursorX < next) {
                // Past the edge only on a row whose spaces run off it: keep the cursor on the last column.
                const cellX = textX + Math.min(cursorX - left, wrapping ? room - 1 : room)
                if (cellX >= textX && cellX < textX + room) {
                  frame.cursor = { x: cellX, y: lineY }
                }
              }
            }
            if (syntax && index + 1 >= syntax.valid) {
              rough = lex(syntax.lang, full, state, null)
            }
          }
        }),
    )
  }

  /** The open file's diff: old and new line numbers, then each line on green, red or the page. */
  function drawDiff(frame: Frame, header: Rect, body: Rect) {
    const change = changes?.find((each) => each.path === openPath)
    const diff = diffFor(openPath)
    const slash = openPath.lastIndexOf("/")
    const name = openPath.slice(slash + 1)
    let x = text(frame, header.x + 2, header.y, truncate(name, header.columns - 4), style.tab)
    const kind = change ? KIND_NAMES[change.kind] : "No changes"
    x = text(frame, x + 2, header.y, truncate(kind, Math.max(0, header.x + header.columns - x - 4)), style.diffTag)
    const where = change?.from ? `${change.from} → ${openPath}` : slash > 0 ? openPath.slice(0, slash) : ""
    const room = header.x + header.columns - (x + 3)
    if (where && room > 3) {
      text(frame, x + 2, header.y, truncateStart(shortPath(where), room), style.tabPath)
    }

    const rows = diff?.rows ?? []
    const key = scrollKey()
    let last = 0
    for (const row of rows) {
      last = Math.max(last, row.old, row.new)
    }
    const digits = Math.max(3, String(last).length)
    // Columns before the text: a space, both line numbers and the sign, then two spaces.
    const lead = digits * 2 + 5
    // As in the file, measured as if the scroll bar shows.
    wrapWidth = Math.max(1, body.columns - lead - 2)
    ScrollArea.Root(
      frame,
      {
        id: "viewer",
        label: `Diff ${openPath}`,
        total: scrollTotal(rows.length, body.rows),
        offset: offsets.get(key) ?? 0,
        tabIndex: 3,
        style: style.editor,
        onOffsetChange: (offset) => {
          if (offset !== (offsets.get(key) ?? 0)) {
            subrows.delete(key)
          }
          offsets.set(key, offset)
        },
      },
      (area) =>
        ScrollArea.Viewport(area, body, (viewport) => {
          const { x, y, rows: height, columns } = viewport.rect
          viewRows = height
          if (rows.length === 0) {
            const notice = diff ? "Nothing to show: only the file's mode changed." : "This file has no changes since the last commit."
            text(frame, x + 2, y + 1, truncate(notice, columns - 2), style.notice)
            return
          }
          viewBody = viewport.rect
          const oldX = x + 1
          const newX = oldX + digits + 1
          const signX = newX + digits + 1
          const textX = x + lead
          const textRoom = Math.max(0, x + columns - textX - 1)
          const offset = viewport.api.offset()
          // Old and new lines each carry their own state, from the start of the hunk on screen.
          const lang = languageOf(openPath)
          let oldState = 0
          let newState = 0
          if (lang) {
            let start = offset
            while (start > 0 && offset - start < 2000 && (rows[start] as (typeof rows)[number]).kind !== "hunk") start--
            for (let index = start; index < offset; index++) {
              const row = rows[index] as (typeof rows)[number]
              if (row.kind === "hunk") {
                oldState = 0
                newState = 0
              } else if (row.kind === "same") {
                oldState = newState = lex(lang, row.text, newState, null)
              } else if (row.kind === "add") {
                newState = lex(lang, row.text, newState, null)
              } else if (row.kind === "del") {
                oldState = lex(lang, row.text, oldState, null)
              }
            }
          }
          const syntaxOn = lang ? { add: syntaxStyles(frame, color.addedLine), del: syntaxStyles(frame, color.removedLine), same: syntaxStyles(frame, color.editor) } : null
          let screenRow = 0
          for (let index = offset; screenRow < height && index < rows.length; index++) {
            const row = rows[index] as (typeof rows)[number]
            const rowY = y + screenRow
            if (row.kind === "hunk") {
              paint(frame, { x, y: rowY, columns, rows: 1 }, style.hunk)
              const label = row.text ? `⋯ ${row.text}` : "⋯"
              text(frame, oldX, rowY, truncate(label, columns - 2), style.hunk)
              screenRow++
              continue
            }
            if (row.kind === "note") {
              text(frame, textX, rowY, truncate(row.text, textRoom), style.notice)
              screenRow++
              continue
            }
            const count = wrapping ? wrapLine(row.text, wrapWidth, wrapped).count : 1
            const first = wrapping && index === offset ? Math.min(subrows.get(key) ?? 0, count - 1) : 0
            const end = Math.min(count, first + height - screenRow)
            const bg = row.kind === "add" ? color.addedLine : row.kind === "del" ? color.removedLine : color.editor
            const ground: StyleInput = { bg, fg: color.text }
            paint(frame, { x, y: rowY, columns, rows: end - first }, ground)
            if (first === 0) {
              const numbers = mergeStyles(ground, { fg: color.faint })
              if (row.old) {
                const number = String(row.old)
                text(frame, oldX + digits - number.length, rowY, number, numbers)
              }
              if (row.new) {
                const number = String(row.new)
                text(frame, newX + digits - number.length, rowY, number, numbers)
              }
              if (row.kind !== "same") {
                const sign = row.kind === "add" ? "+" : "-"
                text(frame, signX, rowY, sign, mergeStyles(ground, { fg: row.kind === "add" ? color.added : color.removed }))
              }
            }
            const state = row.kind === "del" ? oldState : newState
            const colored = lang !== null && syntaxOn !== null && row.text.length > 0
            if (colored) {
              const reach = !wrapping ? across + textRoom : end < count ? rowStart(wrapped, wrapWidth, end) : Number.MAX_SAFE_INTEGER
              lexShown(lang, row.text, state, 0, reach)
            }
            for (let sub = first; sub < end; sub++, screenRow++) {
              const left = wrapping ? rowStart(wrapped, wrapWidth, sub) : across
              const next = wrapping && sub + 1 < count ? rowStart(wrapped, wrapWidth, sub + 1) : Number.MAX_SAFE_INTEGER
              const span = Math.min(textRoom, next - left)
              const shown = visibleSlice(row.text, left, span)
              if (shown) {
                text(frame, textX, y + screenRow, shown, ground, viewport.rect)
              }
              if (colored) {
                colorRow(frame, y + screenRow, textX, left, span, syntaxOn[row.kind])
              }
            }
            if (lang) {
              const next = row.text.length > MAX_LINE ? state : lex(lang, row.text, state, null)
              if (row.kind !== "del") {
                newState = next
              }
              if (row.kind !== "add") {
                oldState = next
              }
            }
          }
        }),
    )
  }

  // ---------------------------------------------------------------------------------------------
  // Status bar

  function drawStatus(frame: Frame, rect: Rect) {
    paint(frame, rect, style.status)
    if (warning) {
      text(frame, rect.x + 1, rect.y, truncate(warning, rect.columns - 2), style.warning)
      return
    }
    if (hoverHint) {
      text(frame, rect.x + 1, rect.y, truncate(hoverHint, rect.columns - 2), style.statusKey)
      return
    }
    const focused = app.focused()
    const inViewer = focused.startsWith("viewer")
    const editable = inViewer && !showDiff && bufferFor(openPath) !== null
    const hints: [string, string][] = editable
      ? [
          ["Ctrl+S", "save"],
          ["Ctrl+Z", "undo"],
          ["Esc", "explorer"],
          ["Ctrl+P", "open"],
          ["Ctrl+Q", "quit"],
        ]
      : inViewer
      ? [
          ["↑↓ PgUp PgDn", "scroll"],
          ...(wrapping ? [] : ([["←→", "pan"]] as [string, string][])),
          ["Alt+Z", wrapping ? "unwrap" : "wrap"],
          ["[ ]", showDiff ? "prev/next change" : "prev/next file"],
          ["Esc", showDiff ? "changes" : "explorer"],
          ["Ctrl+P", "open"],
          ["q", "quit"],
        ]
      : focused.startsWith("changes")
        ? [
            ["↑↓", "move"],
            ["Enter", "open diff"],
            ["Tab", "explorer"],
            ["Ctrl+P", "open"],
            ["q", "quit"],
          ]
        : [
          ["↑↓", "move"],
          ["→←", "expand"],
          ["Enter", "open"],
          ["⌫ .", "folder up/into"],
          ["Tab", "viewer"],
          ["Ctrl+P", "open"],
          ["q", "quit"],
        ]
    const info = statusInfo()
    let x = rect.x + 1
    for (const [keys, what] of hints) {
      const width = widthOf(keys) + 1 + widthOf(what) + 3
      if (x + width > rect.x + rect.columns - Math.max(24, widthOf(info) + 3)) {
        break
      }
      x = text(frame, x, rect.y, keys, style.statusKey)
      x = text(frame, x + 1, rect.y, what, style.status) + 3
    }
    if (info) {
      text(frame, rect.x + rect.columns - widthOf(info) - 1, rect.y, info, style.status)
    }
  }

  /** The status bar's right side: where the cursor or view is in the open file or diff. */
  function statusInfo() {
    if (openPath && showDiff) {
      const diff = diffFor(openPath)
      const offset = offsets.get(scrollKey()) ?? 0
      return diff
        ? `+${diff.added} −${diff.removed} · Ln ${Math.min(offset + 1, diff.rows.length)}/${diff.rows.length}${across ? ` · Col ${across + 1}` : ""}`
        : "No changes"
    }
    const buffer = bufferFor(openPath)
    if (buffer) {
      const { line, col } = buffer.cursor
      const range = selection(buffer)
      let count = 0
      if (range) {
        // Counted without joining the text: a whole large file can be selected.
        for (let at = range[0].line; at <= range[1].line; at++) {
          const end = at === range[1].line ? range[1].col : (buffer.lines[at] ?? "").length + 1
          count += end - (at === range[0].line ? range[0].col : 0)
        }
      }
      const chosen = range ? `${count} selected · ` : ""
      return `${chosen}Ln ${line + 1}/${buffer.lines.length} · Col ${columnOf(buffer.lines[line] ?? "", col) + 1}`
    }
    if (openPath) {
      const doc = openDoc(root, openPath)
      const offset = offsets.get(openPath) ?? 0
      return doc.notice
        ? describe(doc)
        : `Ln ${Math.min(offset + 1, doc.lines.length)}/${doc.lines.length}${across ? ` · Col ${across + 1}` : ""} · ${describe(doc)}`
    }
    return ""
  }

  // ---------------------------------------------------------------------------------------------
  // Resizing the explorer: drag the border between it and the file.

  /** A drag of the border under way: the width it has made so far, and whether it moved at all. */
  const drag = { on: false, width: 0, moved: false }
  /** When the border was last pressed, to tell a double-click. Terminals report only presses. */
  let borderPressedAt = 0
  const DOUBLE_CLICK = 400

  /**
   * The explorer's width: the one being dragged, else the one in the settings, else about a fifth
   * of the screen, from 24 to 48. Always leaves the file at least 20 columns.
   */
  function sideBarWidth(columns: number) {
    const auto = Math.max(24, Math.min(48, Math.round(columns * 0.22)))
    const wanted = drag.on ? drag.width : settings.sideBarWidth || auto
    return Math.min(wanted, columns - 20)
  }

  /** Ends a drag, and saves the width it made to the settings file. */
  function endDrag() {
    drag.on = false
    if (!drag.moved || drag.width === settings.sideBarWidth) {
      return
    }
    settings.sideBarWidth = drag.width
    warning = saveSetting(settingsFile, "workbench.sideBar.width", drag.width)
  }

  /** Goes back to the width that suits the screen, and takes the width out of the settings file. */
  function resetWidth() {
    drag.on = false
    if (settings.sideBarWidth === 0) {
      return
    }
    settings.sideBarWidth = 0
    warning = saveSetting(settingsFile, "workbench.sideBar.width", undefined)
  }

  const Resize = definePrimitive({
    name: "resize",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      // The border itself: a press on it starts a drag, and a double-click resets the width.
      Handle: part("handle", {
        mouse: (key, handle) => {
          if (key.mouse?.action !== "press" || key.mouse.button !== "left") {
            return false
          }
          const now = Date.now()
          // The first click of the two must not have dragged.
          if (now - borderPressedAt < DOUBLE_CLICK && !drag.moved) {
            borderPressedAt = 0
            resetWidth()
            return true
          }
          borderPressedAt = now
          drag.on = true
          drag.moved = false
          drag.width = handle.rect.x
          return true
        },
      }),
      // While dragging, the whole screen, drawn over everything else: the pointer can cross the
      // explorer and the file without them taking the drag.
      Grab: part("grab", {
        mouse: (key, grab) => {
          const mouse = key.mouse
          if (!mouse || mouse.action.startsWith("scroll-")) {
            return true
          }
          if (mouse.action === "drag") {
            const most = Math.min(SIDEBAR_MAX, grab.rect.columns - 20)
            const width = Math.max(SIDEBAR_MIN, Math.min(most, mouse.x - grab.rect.x))
            drag.moved = drag.moved || width !== drag.width
            drag.width = width
            return true
          }
          // A release, or anything else: a terminal may miss the release outside its window.
          endDrag()
          return true
        },
      }),
    }),
  })

  function drawResize(frame: Frame, main: Rect, divider: Rect) {
    Resize.Root(frame, { id: "resize", agent: "hidden" }, (resize) => {
      Resize.Handle(resize, divider, () => {})
      if (drag.on) {
        Resize.Grab(resize, main, () => {})
      }
    })
  }

  // ---------------------------------------------------------------------------------------------
  // App

  function view(frame: Frame) {
    for (const folder of watcher.sync(root, expanded)) {
      files.markStale(folder)
    }
    Shell.Root(frame, { id: "shell", agent: "hidden" }, (shell) =>
      Shell.Screen(shell, frame.rect, () => drawScreen(frame)),
    )
    lastFrame = frame
    if (focusNext && !quick.open && !confirmingForce && !choosing && !confirmingQuit) {
      app.focus(focusNext)
      focusNext = ""
    }
  }

  function drawScreen(frame: Frame) {
    hoverHint = ""
    headingButtons = []
    paint(frame, frame.rect, style.editor)
    const [main, status] = splitTwo(frame.rect, "rows", [-1, 1])
    const [explorer, divider, viewer] = splitThree(main, "columns", [sideBarWidth(main.columns), 1, -1])
    drawSidebar(frame, explorer)
    for (let y = divider.y; y < divider.y + divider.rows; y++) {
      text(frame, divider.x, y, "│", { bg: color.sideBar, fg: drag.on ? color.accent : color.border })
    }
    drawViewer(frame, viewer)
    drawPan(frame)
    drawStatus(frame, status)
    drawResize(frame, main, divider)
    drawEditArea(frame)
    drawNotice(frame, main)
    drawForceConfirm(frame)
    drawQuitConfirm(frame)
    drawPullChoice(frame)
    if (quick.open) {
      drawQuickOpen(frame)
    }
  }

  function keys(key: Key): boolean {
    if (app.focused().startsWith("files") && typeToFind(key)) {
      return true
    }
    if (key.name === "char" && key.alone && (key.text === "q" || key.text === "Q")) {
      requestQuit()
      return true
    }
    if (key.name === "char" && key.text === "]") {
      step(1)
      return true
    }
    if (key.name === "char" && key.text === "[") {
      step(-1)
      return true
    }
    if (app.focused().startsWith("files")) {
      if (key.name === "backspace") {
        goUp()
        return true
      }
      // The tree passes on Left from a top-level row with nothing to fold: `..` is its parent.
      const topLevel = highlighted !== UP && !highlighted.includes("/")
      if (key.name === "left" && !key.ctrl && !key.alt && topLevel && treeItems()[0] === UP_ROW) {
        leftFrom = highlighted
        highlighted = UP
        return true
      }
      if (key.name === "right" && !key.ctrl && !key.alt && highlighted === UP && files.node(leftFrom)) {
        highlighted = leftFrom
        if (files.node(leftFrom)?.dir === false) {
          open(leftFrom)
        }
        return true
      }
      if (key.name === "char" && key.alone && key.text === ".") {
        goInto()
        return true
      }
    }
    const inViewer = app.focused().startsWith("viewer")
    if (inViewer) {
      if (key.name === "escape") {
        if (showDiff && changes?.some((change) => change.path === openPath)) {
          changeHighlighted = openPath
          app.focus("changes")
          return true
        }
        if (openPath && files.node(openPath)) {
          highlighted = openPath
        }
        app.focus("files")
        return true
      }
      const doc = openPath && !showDiff ? openDoc(root, openPath) : null
      if (key.name === "right" || key.name === "left") {
        pan((key.name === "left" ? -1 : 1) * (key.shift ? 20 : 4))
        return true
      }
      if (matchesShortcut(key, "ctrl+d") || matchesShortcut(key, "ctrl+u")) {
        if (wrapping) {
          scrollRows((key.base === "d" ? 1 : -1) * Math.max(1, Math.floor(viewRows / 2)))
          return true
        }
        const total = showDiff ? (diffFor(openPath)?.rows.length ?? 0) : (doc?.lines.length ?? 0)
        const half = Math.max(1, Math.floor(viewRows / 2))
        const now = offsets.get(scrollKey()) ?? 0
        const next = key.base === "d" ? now + half : now - half
        offsets.set(scrollKey(), Math.max(0, Math.min(next, Math.max(0, total - viewRows))))
        return true
      }
    }
    return false
  }

  return {
    view,
    indexed: () => indexed,
    attach(host: Host) {
      app = host
    },
    changesRead: () => changesRead,
    close: () => {
      closed = true
      clearInterval(poll)
      clearInterval(spinTimer)
      clearTimeout(noticeTimer)
      watcher.close()
      stopSettings()
      clearTimeout(lexTimer)
    },
  }
}
