import { homedir } from "node:os"
import { existsSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import {
  createTypeahead,
  defaultTheme,
  definePrimitive,
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  mergeStyles,
  paint,
  type Rect,
  ScrollArea,
  split,
  type StyleInput,
  text,
  type Theme,
  Tree,
  type TreeItem,
  truncate,
  widthOf,
} from "tui"
import { type Doc, describe, forgetDocs, openDoc, visibleSlice } from "./document.ts"
import { createFileTree, listAllFiles } from "./file-tree.ts"
import { fuzzyFind } from "./fuzzy.ts"
import {
  loadSettings,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  saveSetting,
  settings,
  settingsPath,
  useSettings,
  watchSettings,
} from "./settings.ts"
import { watchFolders } from "./watch.ts"

// Colors: one page, one raised sidebar, one overlay, greys for text, one accent.
const EDITOR = "#1e1e1e"
const SIDEBAR = "#181818"
const OVERLAY = "#252526"
const LINE = "#2b2b2b"
const TEXT = "#cccccc"
const BRIGHT = "#ffffff"
const MUTED = "#858585"
const FAINT = "#5a5a5a"
const ACCENT = "#3794ff"
const ROW_FOCUSED = "#04395e"
const ROW_RESTING = "#37373d"
const ROW_OPEN = "#2a2d2e"
const IGNORED = "#6e6e6e"
const WARNING = "#cca700"

// Without this, scriptc types each entry by its own fields and copies it into StyleInput (warning SC6001).
function styles<Name extends string>(table: Record<Name, StyleInput>): Record<Name, StyleInput> {
  return table
}

const style = styles({
  editor: { bg: EDITOR, fg: TEXT },
  sidebar: { bg: SIDEBAR, fg: TEXT },
  overlay: { bg: OVERLAY, fg: TEXT },
  gutter: { bg: EDITOR, fg: FAINT },
  notice: { bg: EDITOR, fg: MUTED, italic: true },
  title: { bg: SIDEBAR, fg: TEXT, bold: true },
  titlePath: { bg: SIDEBAR, fg: FAINT },
  tab: { bg: EDITOR, fg: BRIGHT },
  tabPath: { bg: EDITOR, fg: MUTED },
  status: { bg: SIDEBAR, fg: MUTED },
  warning: { bg: SIDEBAR, fg: WARNING },
  statusKey: { bg: SIDEBAR, fg: TEXT },
  accent: { bg: SIDEBAR, fg: ACCENT },
  rule: { bg: EDITOR, fg: LINE },
  ignored: { fg: IGNORED },
})

export const theme: Theme = {
  ...defaultTheme,
  primary: { fg: ACCENT, bold: true },
  muted: { fg: FAINT },
  highlight: { bg: ROW_FOCUSED, fg: BRIGHT },
  selected: {},
  border: { fg: LINE },
  match: { fg: ACCENT, bold: true },
  surface: { bg: OVERLAY },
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
 * A repo viewer for the folder at `root`: an explorer on the left, the open file on the right.
 * Pass `view` and `keys` to `runApp`, then `attach` the app it returns.
 */
export function createViewer(start: string, quit: () => void, warnings: readonly string[] = []) {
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
  }

  const watcher = watchFolders(foldersChanged)

  const settingsFile = settingsPath()
  const stopSettings = watchSettings(settingsFile, () => {
    const loaded = loadSettings(settingsFile)
    const before = [...settings.exclude].sort().join("\n")
    useSettings(loaded.settings)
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
    if (path === openPath) {
      return
    }
    openPath = path
    across = 0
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
    for (const [path, offset] of scrolled) {
      offsets.set(move(path), offset)
    }
    scrollToTop = true
    indexed = index()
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
    if (visibleFiles.length === 0) {
      return
    }
    const at = visibleFiles.indexOf(openPath || highlighted)
    const next =
      at < 0
        ? visibleFiles[direction > 0 ? 0 : visibleFiles.length - 1]
        : visibleFiles[(at + direction + visibleFiles.length) % visibleFiles.length]
    if (next) {
      highlighted = next
      open(next)
    }
  }

  /**
   * What quick open runs when its query starts with `>`, as in VS Code. Each returns the part to
   * focus next.
   */
  const commands = new Map<string, () => string>([["Open Settings", openSettings]])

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
        text(frame, box.x + 1, field.y, "›", mergeStyles(style.overlay, { fg: ACCENT }))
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
        text(frame, box.x, box.y + 2, "─".repeat(box.columns), mergeStyles(style.overlay, { fg: LINE }))
        const list: Rect = { x: box.x, y: box.y + 3, columns: box.columns, rows: box.rows - 3 }
        if (quick.results.length === 0) {
          const empty = inCommands(quick.query)
            ? "No matching commands"
            : quick.all
              ? "No matching files"
              : "Indexing files…"
        text(frame, list.x + 2, list.y, empty, mergeStyles(style.overlay, { fg: MUTED }))
          return
        }
        const first = Math.max(0, Math.min(quick.index - list.rows + 1, quick.results.length - list.rows))
        const top = Math.max(0, Math.min(first, quick.index))
        for (let row = 0; row < list.rows && top + row < quick.results.length; row++) {
          const path = quick.results[top + row] as string
          const on = top + row === quick.index
          const ground: StyleInput = on ? { bg: ROW_FOCUSED, fg: BRIGHT } : style.overlay
          const y = list.y + row
          paint(frame, { x: list.x, y, columns: list.columns, rows: 1 }, ground)
          const slash = path.lastIndexOf("/")
          const name = path.slice(slash + 1)
          const folder = slash >= 0 ? path.slice(0, slash) : ""
          const x = text(frame, list.x + 2, y, truncate(name, list.columns - 4), ground)
          if (folder) {
            const room = list.x + list.columns - 2 - (x + 1)
            if (room > 3) {
              text(frame, x + 1, y, truncate(folder, room), mergeStyles(ground, { fg: on ? TEXT : MUTED }))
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
          if (app.focused().startsWith("files") && foldEmpty(key)) {
            return true
          }
          // Only some terminals send Ctrl+, (kitty, Ghostty, WezTerm); the command works everywhere.
          if (matchesShortcut(key, "ctrl+,")) {
            app.focus(openSettings())
            return true
          }
          if (!matchesShortcut(key, "ctrl+p")) {
            return false
          }
          showQuickOpen()
          return true
        },
        // Keys the focused part didn't take. An open layer keeps its keys from `runApp`'s handler.
        keys: (key) => keys(key),
      }),
    }),
  })

  // ---------------------------------------------------------------------------------------------
  // Explorer

  function drawExplorer(frame: Frame, rect: Rect) {
    paint(frame, rect, style.sidebar)
    const [title, body] = split(rect, "rows", [1, -1])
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
        tabIndex: 1,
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
              ? ROW_FOCUSED
              : ROW_RESTING
            : row.value === openPath
              ? ROW_OPEN
              : SIDEBAR
          const active = current && focused
          const base: StyleInput = { bg, fg: active ? BRIGHT : row.value === UP ? MUTED : TEXT }
          const dim = node?.ignored === true && !active
          const ground = dim ? mergeStyles(base, style.ignored) : base
          paint(frame, { x: body.x, y, columns: body.columns, rows: 1 }, ground)
          const indent = 1 + row.depth * 2
          if (node?.dir) {
            const arrow = dim ? ground : mergeStyles(ground, { fg: MUTED })
            text(frame, body.x + indent, y, expanded.includes(row.value) ? "▾" : "▸", arrow)
          }
          const name = truncate(row.label, Math.max(0, body.columns - indent - 3))
          const opened: StyleInput = dim ? { bold: true } : { fg: BRIGHT, bold: true }
          const nameStyle = row.value === openPath ? mergeStyles(ground, opened) : ground
          text(frame, body.x + indent + 2, y, name, nameStyle)
        }
      },
    )
  }

  // ---------------------------------------------------------------------------------------------
  // Viewer

  function drawViewer(frame: Frame, rect: Rect) {
    paint(frame, rect, style.editor)
    const [header, rule, body] = split(rect, "rows", [1, 1, -1])
    text(frame, rule.x, rule.y, "─".repeat(rule.columns), style.rule)

    const doc: Doc | null = openPath ? openDoc(root, openPath) : null

    if (doc) {
      const slash = openPath.lastIndexOf("/")
      const name = openPath.slice(slash + 1)
      const x = text(frame, header.x + 2, header.y, truncate(name, header.columns - 4), style.tab)
      if (slash > 0) {
        const room = header.x + header.columns - (x + 3)
        if (room > 3) {
          text(frame, x + 2, header.y, truncate(shortPath(openPath.slice(0, slash)), room), style.tabPath)
        }
      }
    }

    const lines = doc?.lines ?? []
    ScrollArea.Root(
      frame,
      {
        id: "viewer",
        label: doc ? `File ${openPath}` : "File",
        total: lines.length,
        offset: offsets.get(openPath) ?? 0,
        tabIndex: 2,
        style: style.editor,
        onOffsetChange: (offset) => {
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
          if (doc.notice) {
            const missingSettings = openPath === settingsFile && !existsSync(openPath)
            const notice = missingSettings ? SETTINGS_HINT : [doc.notice]
            notice.forEach((line, row) => {
              if (row + 1 < rows) {
                text(frame, x + 2, y + 1 + row, truncate(line, columns - 2), style.notice)
              }
            })
            return
          }
          const gutter = Math.max(3, String(lines.length).length) + 2
          const room = Math.max(0, columns - gutter - 1)
          const offset = viewport.api.offset()
          for (let row = 0; row < rows && offset + row < lines.length; row++) {
            const number = String(offset + row + 1)
            text(frame, x + gutter - 1 - number.length, y + row, number, style.gutter)
            const line = visibleSlice(lines[offset + row] as string, across, room)
            if (line) {
              text(frame, x + gutter + 1, y + row, line, style.editor, viewport.rect)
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
    const inViewer = app.focused().startsWith("viewer")
    const hints: [string, string][] = inViewer
      ? [
          ["↑↓ PgUp PgDn", "scroll"],
          ["←→", "pan"],
          ["[ ]", "prev/next file"],
          ["Esc", "explorer"],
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
    let x = rect.x + 1
    for (const [keys, what] of hints) {
      const width = widthOf(keys) + 1 + widthOf(what) + 3
      if (x + width > rect.x + rect.columns - 24) {
        break
      }
      x = text(frame, x, rect.y, keys, style.statusKey)
      x = text(frame, x + 1, rect.y, what, style.status) + 3
    }
    if (openPath) {
      const doc = openDoc(root, openPath)
      const offset = offsets.get(openPath) ?? 0
      const info = doc.notice
        ? describe(doc)
        : `Ln ${Math.min(offset + 1, doc.lines.length)}/${doc.lines.length}${across ? ` · Col ${across + 1}` : ""} · ${describe(doc)}`
      text(frame, rect.x + rect.columns - widthOf(info) - 1, rect.y, info, style.status)
    }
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
    if (focusNext && !quick.open) {
      app.focus(focusNext)
      focusNext = ""
    }
  }

  function drawScreen(frame: Frame) {
    paint(frame, frame.rect, style.editor)
    const [main, status] = split(frame.rect, "rows", [-1, 1])
    const [explorer, divider, viewer] = split(main, "columns", [sideBarWidth(main.columns), 1, -1])
    drawExplorer(frame, explorer)
    for (let y = divider.y; y < divider.y + divider.rows; y++) {
      text(frame, divider.x, y, "│", { bg: SIDEBAR, fg: drag.on ? ACCENT : LINE })
    }
    drawViewer(frame, viewer)
    drawStatus(frame, status)
    drawResize(frame, main, divider)
    if (quick.open) {
      drawQuickOpen(frame)
    }
  }

  function keys(key: Key): boolean {
    if (app.focused().startsWith("files") && typeToFind(key)) {
      return true
    }
    if (key.name === "char" && key.alone && (key.text === "q" || key.text === "Q")) {
      quit()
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
        if (openPath && files.node(openPath)) {
          highlighted = openPath
        }
        app.focus("files")
        return true
      }
      const doc = openPath ? openDoc(root, openPath) : null
      const most = doc ? Math.max(0, doc.width - 10) : 0
      if (key.name === "right") {
        across = Math.min(most, across + (key.shift ? 20 : 4))
        return true
      }
      if (key.name === "left") {
        across = Math.max(0, across - (key.shift ? 20 : 4))
        return true
      }
      if (matchesShortcut(key, "ctrl+d") || matchesShortcut(key, "ctrl+u")) {
        const total = doc?.lines.length ?? 0
        const half = Math.max(1, Math.floor(viewRows / 2))
        const now = offsets.get(openPath) ?? 0
        const next = key.base === "d" ? now + half : now - half
        offsets.set(openPath, Math.max(0, Math.min(next, Math.max(0, total - viewRows))))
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
    close: () => {
      watcher.close()
      stopSettings()
    },
  }
}
