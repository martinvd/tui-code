import { type Dirent, readdirSync, statSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { TreeItem } from "tui"
import { ignoredPaths } from "./ignored.ts"

export interface FileInfo {
  item: TreeItem
  dir: boolean
  /** Whether a folder's entries have been read. */
  loaded: boolean
  stale?: boolean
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

export function createFileTree(root: string) {
  const nodes = new Map<string, FileInfo>()

  function scan(path: string): FileInfo[] {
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
        join(root, path),
        list.map((info) => info.item.label),
      )
      for (const info of list) {
        info.ignored = ignored.has(info.item.label)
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

  function drop(path: string) {
    nodes.delete(path)
    const prefix = `${path}/`
    for (const key of nodes.keys()) {
      if (key.startsWith(prefix)) {
        nodes.delete(key)
      }
    }
  }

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
