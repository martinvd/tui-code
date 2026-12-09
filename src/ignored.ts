import { spawnSync } from "node:child_process"

/** Tracked files are never reported, as in `git status`. */
export function ignoredPaths(root: string, paths: readonly string[]): Set<string> {
  const ignored = new Set<string>()
  if (paths.length === 0) {
    return ignored
  }
  let output: string
  try {
    const result = spawnSync("git", ["check-ignore", "-z", "--stdin"], {
      cwd: root,
      input: `${paths.join("\0")}\0`,
      encoding: "utf8",
    })
    // 0: some are ignored. 1: none are. 128: not a repository, or another fatal error.
    if (result.status !== 0) {
      return ignored
    }
    output = result.stdout
  } catch {
    return ignored
  }
  for (const path of output.split("\0")) {
    if (path) {
      ignored.add(path)
    }
  }
  return ignored
}
