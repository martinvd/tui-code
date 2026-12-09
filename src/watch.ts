import { watch } from "node:fs"
import { join } from "node:path"

const SETTLE_MS = 80
const POLL_MS = 2000

interface Watch {
  folder: string | null
}

/**
 * What changed is left to the caller to find by reading the folder, since an event's type and file
 * name aren't reliable across systems.
 */
export function watchFolders(onChange: (folders: string[]) => void) {
  let root = ""
  let shown: readonly string[] | null = null
  const watches = new Map<string, Watch>()
  const live = new Set<string>()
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
      const watcher = watch(path, { persistent: false }, () => {
        if (entry.folder !== null) {
          changed(entry.folder)
        }
      })
      watcher.on("error", () => {
        watches.delete(path)
        if (entry.folder !== null) {
          live.delete(entry.folder)
          changed(entry.folder)
        }
        entry.folder = null
      })
    } catch (error) {
      live.delete(folder)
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
