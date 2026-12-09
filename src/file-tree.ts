import { type Dirent, readdirSync, statSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { TreeItem } from "tui"

/** A file or folder in the explorer. `value` is its path relative to the root, with `/`. */
export interface FileNode extends TreeItem {
  value: string
  label: string
  dir: boolean
  /** Whether a folder's entries have been read. */
  loaded: boolean
  children?: FileNode[]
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
function byName(a: FileNode, b: FileNode) {
  if (a.dir !== b.dir) {
    return a.dir ? -1 : 1
  }
  const left = a.label.toLowerCase()
  const right = b.label.toLowerCase()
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
 * component sees the change.
 */
export function createFileTree(root: string) {
  const nodes = new Map<string, FileNode>()

  function read(path: string): FileNode[] {
    let entries: Dirent[]
    try {
      entries = readdirSync(join(root, path), { withFileTypes: true })
    } catch {
      return []
    }
    const list: FileNode[] = []
    for (const entry of entries) {
      if (HIDDEN.has(entry.name)) {
        continue
      }
      const value = path ? `${path}/${entry.name}` : entry.name
      const dir = isDirectory(root, value, entry)
      const node: FileNode = {
        value,
        label: entry.name,
        dir,
        loaded: !dir,
        // An unread folder gets one placeholder child, so the tree draws it as one that opens.
        children: dir ? [{ value: `${value}/\u0000`, label: "…", dir: false, loaded: true }] : undefined,
      }
      nodes.set(value, node)
      list.push(node)
    }
    return list.sort(byName)
  }

  let items: FileNode[] = read("")

  /** Reads a folder's entries if they haven't been read yet. */
  function load(path: string) {
    const node = nodes.get(path)
    if (!node || !node.dir || node.loaded) {
      return
    }
    node.children = read(path)
    node.loaded = true
    items = items.slice()
  }

  return {
    items: () => items,
    node: (path: string) => nodes.get(path),
    load,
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
