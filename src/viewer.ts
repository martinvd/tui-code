import { homedir } from "node:os"
import { basename, dirname, join, relative, sep } from "node:path"
import {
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
/** Files and folders git ignores: dimmer than text, still readable on the open-file row. */
const IGNORED = "#6e6e6e"

/** Each style typed as tui's own, so a native build passes these objects as they are. */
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
  statusKey: { bg: SIDEBAR, fg: TEXT },
  accent: { bg: SIDEBAR, fg: ACCENT },
  rule: { bg: EDITOR, fg: LINE },
  /** Laid over an explorer row's own background, so only the text dims. */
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

/** A path with the home folder as `~`. */
function shortPath(path: string) {
  return path === HOME || path.startsWith(HOME + sep) ? `~${path.slice(HOME.length)}` : path
}

/** Cuts text from the left to fit `columns`, marking the cut with `…`. */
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
export function createViewer(start: string, quit: () => void) {
  /** The folder the explorer shows. `..` and Backspace move it up, `.` moves it into a folder. */
  let root = start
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
    /** Set when files were added or removed: the index is redone the next time quick open shows. */
    stale: false,
  }

  /**
   * Indexes every file under the root in the background, so Ctrl+P opens at once. An index still
   * running when the root changes is dropped.
   */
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
        quick.results = fuzzyFind(all, quick.query, 200)
        app.redraw()
      }
      return all
    })
  }

  let indexed = index()

  /**
   * Folders the watcher saw change: each is read again, and only what was added or removed changes.
   * The screen is drawn again only if the tree or the open file changed.
   */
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
      // Folders that are gone close; a highlight that's gone moves to its nearest folder still there.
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

  function open(path: string) {
    if (path === openPath) {
      return
    }
    openPath = path
    across = 0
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

  /** The row above the root's entries that moves the explorer up. No real entry is named `..`. */
  const UP = ".."
  const UP_ROW: TreeItem = { value: UP, label: ".." }
  let itemsFrom: readonly TreeItem[] = []
  let itemsShown: readonly TreeItem[] = []
  /** Set when the root changes: the tree then scrolls back to the top, then to the highlight. */
  let scrollToTop = false

  /** The tree's rows: the root's entries, under a `..` row unless the root is the filesystem's. */
  function treeItems(): readonly TreeItem[] {
    const items = files.items()
    if (items !== itemsFrom) {
      itemsFrom = items
      itemsShown = dirname(root) === root ? items : [UP_ROW, ...items]
    }
    return itemsShown
  }

  /**
   * Shows `next` in the explorer, keeping your place: open folders, the highlight and the open file
   * carry over. Paths outside `next` leave the tree, but the open file stays open.
   */
  function setRoot(next: string) {
    const old = root
    /** A path under the old root as a path under the new one, with `/`. */
    const move = (path: string) => relative(next, join(old, path)).split(sep).join("/")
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

  /**
   * Moves the explorer to the parent folder, with the folder you came from open and highlighted,
   * so `.` goes straight back.
   */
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

  /** Makes the highlighted folder, or the highlighted file's folder, the root. */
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

  /** The files visible in the tree, in order: what `[` and `]` step through. */
  let visibleFiles: string[] = []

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

  function showQuickOpen() {
    quick.open = true
    quick.query = ""
    quick.index = 0
    quick.results = fuzzyFind(quick.all ?? [], "", 200)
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
    const path = quick.results[quick.index]
    quick.open = false
    if (path) {
      reveal(path)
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
            label: "Open file",
            value: quick.query,
            placeholder: "Search files by name",
            autoFocus: true,
            onValueChange: (value) => {
              quick.query = value
              quick.index = 0
              quick.results = fuzzyFind(quick.all ?? [], value, 200)
            },
          },
          (input) => Input.Field(input, field),
        )
        text(frame, box.x, box.y + 2, "─".repeat(box.columns), mergeStyles(style.overlay, { fg: LINE }))
        const list: Rect = { x: box.x, y: box.y + 3, columns: box.columns, rows: box.rows - 3 }
        if (quick.results.length === 0) {
          const empty = quick.all ? "No matching files" : "Indexing files…"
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
    // The root's path, cut from the left when it doesn't fit: its folder faint, its name bright.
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
        for (const row of rows) {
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
          // Ignored rows dim, but the focused highlight keeps bright text so your row always reads.
          const dim = node?.ignored === true && !active
          const ground = dim ? mergeStyles(base, style.ignored) : base
          paint(frame, { x: body.x, y, columns: body.columns, rows: 1 }, ground)
          const indent = 1 + row.depth * 2
          if (node?.dir) {
            const arrow = dim ? ground : mergeStyles(ground, { fg: MUTED })
            text(frame, body.x + indent, y, row.expanded ? "▾" : "▸", arrow)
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
          text(frame, x + 2, header.y, truncate(openPath.slice(0, slash), room), style.tabPath)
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
            text(frame, x + 2, y + 1, truncate(doc.notice, columns - 2), style.notice)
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
  // App

  function view(frame: Frame) {
    // Watch what the explorer shows. Folders it stops showing may go out of date: read on next open.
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
    // A sidebar like an editor's: about a fifth of the screen, never narrower than 24 or wider than 48.
    const side = Math.max(24, Math.min(48, Math.round(frame.rect.columns * 0.22)))
    const [explorer, divider, viewer] = split(main, "columns", [Math.min(side, main.columns - 20), 1, -1])
    drawExplorer(frame, explorer)
    for (let y = divider.y; y < divider.y + divider.rows; y++) {
      text(frame, divider.x, y, "│", { bg: SIDEBAR, fg: LINE })
    }
    drawViewer(frame, viewer)
    drawStatus(frame, status)
    if (quick.open) {
      drawQuickOpen(frame)
    }
  }

  function keys(key: Key): boolean {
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
      if (key.name === "char" && key.alone && key.text === ".") {
        goInto()
        return true
      }
    }
    const inViewer = app.focused().startsWith("viewer")
    if (inViewer) {
      if (key.name === "escape") {
        if (openPath) {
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
    /** Settles once every file under the current root is indexed for quick open. */
    indexed: () => indexed,
    attach(host: Host) {
      app = host
    },
    /** Stops watching the folder. */
    close: () => watcher.close(),
  }
}
