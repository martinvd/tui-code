import { watch } from "node:fs"
import { join } from "node:path"
import { errorCode } from "./errors.ts"

const SETTLE_MS = 80
const POLL_MS = 2000

function parentOf(folder: string): string {
  const slash = folder.lastIndexOf("/")
  return slash === -1 ? "" : folder.slice(0, slash)
}

/**
 * What changed is left to the caller to find by reading the folder, since an event's type and file
 * name aren't reliable across systems.
 */
export function watchFolders(onChange: (folders: string[]) => void) {
  let root = ""
  let shown = ""
  const watchers = new Map<string, () => void>()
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

  function gone(folder: string) {
    changed(parentOf(folder))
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
    try {
      const watcher = watch(join(root, folder), () => changed(folder))
      watcher.on("error", () => {
        stop(folder)
        gone(folder)
      })
      watchers.set(folder, () => watcher.close())
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        gone(folder)
      } else {
        startPolling(folder)
      }
    }
  }

  function stop(folder: string) {
    watchers.get(folder)?.()
    watchers.delete(folder)
    polled.delete(folder)
    if (polled.size === 0 && poll !== 0) {
      clearInterval(poll)
      poll = 0
    }
  }

  function watched(): string[] {
    return [...watchers.keys(), ...polled]
  }

  function close() {
    for (const folder of watched()) {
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
      const key = folders.join("\n")
      if (next === root && key === shown) {
        return []
      }
      if (next !== root) {
        close()
        root = next
      }
      shown = key
      const want = new Set(["", ...folders])
      const dropped: string[] = []
      for (const folder of watched()) {
        if (!want.has(folder)) {
          stop(folder)
          dropped.push(folder)
        }
      }
      for (const folder of want) {
        if (!watchers.has(folder) && !polled.has(folder)) {
          start(folder)
        }
      }
      return dropped
    },
    close,
  }
}
