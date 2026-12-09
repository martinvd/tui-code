import { watch } from "node:fs"
import { join } from "node:path"

/** How long to wait after an event for more, so a save or a checkout is one refresh. */
const SETTLE_MS = 80
/** How often folders that can't be watched are read again. */
const POLL_MS = 2000

/** One folder's watch. A native build can't close a watcher, so one no longer wanted is muted. */
interface Watch {
  /** The folder relative to the root it's watched for, or null while muted. */
  folder: string | null
}

/**
 * Watches a few folders, each on its own, not their subfolders: the root and the folders open in
 * the explorer. That's one cheap watch per folder on screen on every system, where a recursive
 * watch on Linux walks and watches the whole repo, `node_modules` included.
 *
 * Events are batched: `onChange` gets each folder that had one, once, after things go quiet. What
 * changed is left to the caller to find by reading the folder, since an event's type and file name
 * aren't reliable across systems. Where a folder can't be watched, such as on some network drives
 * or past Linux's watch limit, it is read every couple of seconds instead.
 *
 * scriptc can't close a watcher yet, so one no longer wanted stays open but muted, and is unmuted
 * if its folder is watched again: there's at most one per folder opened while the app runs.
 */
export function watchFolders(onChange: (folders: string[]) => void) {
  let root = ""
  let shown: readonly string[] | null = null
  /** Every watcher made, by full path, muted or not. */
  const watches = new Map<string, Watch>()
  /** The folders watched now, relative to the root. */
  const live = new Set<string>()
  /** Folders that couldn't be watched, read on a timer instead. */
  const polled = new Set<string>()
  const pending = new Set<string>()
  let settle = 0
  let poll = 0

  function flush() {
    settle = 0
    if (pending.size === 0) {
      return
    }
    const folders = [...pending]
    pending.clear()
    onChange(folders)
  }

  function changed(folder: string) {
    pending.add(folder)
    if (settle === 0) {
      settle = setTimeout(flush, SETTLE_MS) as unknown as number
    }
  }

  function startPolling(folder: string) {
    polled.add(folder)
    if (poll === 0) {
      poll = setInterval(() => {
        for (const path of polled) {
          pending.add(path)
        }
        flush()
      }, POLL_MS) as unknown as number
    }
  }

  function start(folder: string) {
    live.add(folder)
    const path = join(root, folder)
    const known = watches.get(path)
    if (known) {
      known.folder = folder
      return
    }
    const entry: Watch = { folder }
    try {
      // Not persistent: the app keeps the process running, and a finished test mustn't wait on it.
      const watcher = watch(path, { persistent: false }, () => {
        if (entry.folder !== null) {
          changed(entry.folder)
        }
      })
      watcher.on("error", () => {
        // The folder went away or can't be watched any more: read it once more and forget it.
        watches.delete(path)
        if (entry.folder !== null) {
          live.delete(entry.folder)
          changed(entry.folder)
        }
        entry.folder = null
      })
    } catch (error) {
      live.delete(folder)
      // A folder that's gone is dropped when its parent is read again, so it needn't be polled.
      if ((error as { code?: string }).code !== "ENOENT") {
        startPolling(folder)
      }
      return
    }
    watches.set(path, entry)
  }

  function stop(folder: string) {
    live.delete(folder)
    polled.delete(folder)
    const entry = watches.get(join(root, folder))
    if (entry) {
      entry.folder = null
    }
    if (polled.size === 0 && poll !== 0) {
      clearInterval(poll)
      poll = 0
    }
  }

  function close() {
    for (const folder of [...live, ...polled]) {
      stop(folder)
    }
    pending.clear()
    if (settle !== 0) {
      clearTimeout(settle)
      settle = 0
    }
  }

  return {
    /**
     * Watches `next`'s root and `folders` under it, and nothing else. Cheap to call on every frame:
     * nothing happens unless the root or the folders array changed. Returns the folders no longer
     * watched, whose entries may now go out of date.
     */
    sync(next: string, folders: readonly string[]): string[] {
      if (next === root && folders === shown) {
        return []
      }
      if (next !== root) {
        close()
        root = next
      }
      shown = folders
      const want = new Set(["", ...folders])
      const dropped: string[] = []
      for (const folder of [...live, ...polled]) {
        if (!want.has(folder)) {
          stop(folder)
          dropped.push(folder)
        }
      }
      for (const folder of want) {
        if (!live.has(folder) && !polled.has(folder)) {
          start(folder)
        }
      }
      return dropped
    },
    close,
  }
}
