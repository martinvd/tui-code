import { type Dirent, readdirSync, statSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { TreeItem } from "tui"
import { ignoredPaths } from "./ignored.ts"

/** What the explorer knows about a path besides its tree row. */
export interface FileInfo {
  /** The tree row. `value` is the path relative to the root, with `/`. */
  item: TreeItem
  dir: boolean
  /** Whether a folder's entries have been read. */
  loaded: boolean
  /** A read folder no longer watched, so its entries may be out of date. Read again when it opens. */
  stale?: boolean
  /** Ignored by git, or inside a folder that is. */
  ignored: boolean
}

/** Never shown, never walked. */
const HIDDEN = new Set([".git", ".DS_Store"])

/** Skipped by the quick-open walk: big, generated, and rarely what you want to open. */
const SKIP_WALK = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
])

const WALK_LIMIT = 50_000

/** Folders first, then files, each by name without regard to case. */
function byName(a: FileInfo, b: FileInfo) {
  if (a.dir !== b.dir) {
    return a.dir ? -1 : 1
  }
  const left = a.item.label.toLowerCase()
  const right = b.item.label.toLowerCase()
  return left < right ? -1 : left > right ? 1 : 0
}

function isDirectory(root: string, path: string, entry: Dirent) {
  if (entry.isDirectory()) {
    return true
  }
  if (!entry.isSymbolicLink()) {
    return false
  }
  try {
    return statSync(join(root, path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * The project's files as a tree whose folders are read the first time they open, so a repo of any
 * size starts at once. `items()` returns a new array whenever a folder is read, so the Tree
 * component sees the change. The rows are plain `TreeItem`s, with what else is known kept beside
 * them: a native build then hands the Tree the very objects it was given, not copies.
 */
export function createFileTree(root: string) {
  const nodes = new Map<string, FileInfo>()

  /** A folder's entries, sorted, as new rows that are not yet in `nodes`. */
  function scan(path: string): FileInfo[] {
    // Everything in an ignored folder is ignored too, so git needn't be asked.
    const inIgnored = path !== "" && nodes.get(path)?.ignored === true
    let entries: Dirent[]
    try {
      entries = readdirSync(join(root, path), { withFileTypes: true })
    } catch {
      return []
    }
    const list: FileInfo[] = []
    for (const entry of entries) {
      if (HIDDEN.has(entry.name)) {
        continue
      }
      const value = path ? `${path}/${entry.name}` : entry.name
      const dir = isDirectory(root, value, entry)
      const item: TreeItem = {
        value,
        label: entry.name,
        // An unread folder gets one placeholder child, so the tree draws it as one that opens.
        children: dir ? [{ value: `${value}/\u0000`, label: "…" }] : undefined,
      }
      list.push({ item, dir, loaded: !dir, ignored: inIgnored })
    }
    if (!inIgnored) {
      const ignored = ignoredPaths(
        root,
        list.map((info) => info.item.value),
      )
      for (const info of list) {
        info.ignored = ignored.has(info.item.value)
      }
    }
    return list.sort(byName)
  }

  function read(path: string): TreeItem[] {
    return scan(path).map((info) => {
      nodes.set(info.item.value, info)
      return info.item
    })
  }

  let items: TreeItem[] = read("")

  /** Drops a path and everything under it. */
  function drop(path: string) {
    nodes.delete(path)
    const prefix = `${path}/`
    for (const key of nodes.keys()) {
      if (key.startsWith(prefix)) {
        nodes.delete(key)
      }
    }
  }

  /**
   * Reads a read folder again ("" for the root). Entries that are still there keep their rows, so
   * open folders stay open. Returns whether anything was added or removed: if not, nothing changes
   * and the tree has nothing to redraw.
   */
  function refresh(path: string): boolean {
    const node = path ? nodes.get(path) : undefined
    if (path && (!node || !node.dir || !node.loaded)) {
      return false
    }
    if (node) {
      node.stale = false
    }
    const before = path ? (node?.item.children ?? []) : items
    const fresh = scan(path)
    let changed = fresh.length !== before.length
    const kept = new Set<string>()
    const next = fresh.map((info, at) => {
      const value = info.item.value
      kept.add(value)
      if (before[at]?.value !== value) {
        changed = true
      }
      const old = nodes.get(value)
      if (old && old.dir === info.dir) {
        // A `.gitignore` edit can change what's ignored without adding or removing anything.
        if (old.ignored !== info.ignored) {
          old.ignored = info.ignored
          changed = true
        }
        return old.item
      }
      changed = true
      if (old) {
        drop(value)
      }
      nodes.set(value, info)
      return info.item
    })
    if (!changed) {
      return false
    }
    for (const item of before) {
      if (!kept.has(item.value)) {
        drop(item.value)
      }
    }
    if (node) {
      node.item.children = next
      items = items.slice()
    } else {
      items = next
    }
    return true
  }

  /** Reads a folder's entries if they haven't been read yet, or again if they may be out of date. */
  function load(path: string) {
    const node = nodes.get(path)
    if (!node || !node.dir) {
      return
    }
    if (node.loaded) {
      if (node.stale) {
        refresh(path)
      }
      return
    }
    node.item.children = read(path)
    node.loaded = true
    items = items.slice()
  }

  return {
    items: () => items,
    node: (path: string) => nodes.get(path),
    load,
    refresh,
    /** Marks a read folder as possibly out of date, once nothing watches it. */
    markStale(path: string) {
      const node = nodes.get(path)
      if (node?.loaded && node.dir) {
        node.stale = true
      }
    },
    /** Reads every folder on the way to `path` and returns them, outermost first. */
    ancestors(path: string): string[] {
      const parts = path.split("/")
      const folders: string[] = []
      for (let index = 1; index < parts.length; index++) {
        const folder = parts.slice(0, index).join("/")
        load(folder)
        folders.push(folder)
      }
      return folders
    },
  }
}

/**
 * Every file under `root` for quick open, skipping generated folders. Reads in the background,
 * a folder at a time, so the app never waits on it.
 */
export async function listAllFiles(root: string): Promise<string[]> {
  const files: string[] = []
  const pending = [""]
  while (pending.length > 0 && files.length < WALK_LIMIT) {
    const path = pending.pop() as string
    let entries: Dirent[]
    try {
      entries = await readdir(join(root, path), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (HIDDEN.has(entry.name)) {
        continue
      }
      const value = path ? `${path}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!SKIP_WALK.has(entry.name)) {
          pending.push(value)
        }
      } else if (entry.isFile()) {
        files.push(value)
      }
    }
  }
  return files.sort()
}
