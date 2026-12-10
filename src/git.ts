import { execFile, spawnSync } from "node:child_process"

/** What happened to a file since the last commit, as one letter. */
export type ChangeKind = "M" | "A" | "D" | "R" | "U" | "C"

export interface Change {
  /** Relative to the folder the changes were read from. */
  path: string
  /** Where a renamed file came from, relative to the same folder. */
  from: string
  kind: ChangeKind
  /** Whether the change is in the index, waiting for the next commit. */
  staged: boolean
}

export const KIND_NAMES: Record<ChangeKind, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  U: "Untracked",
  C: "Conflict",
}

// Git escapes and quotes unusual paths unless told not to; with -z it never quotes, but the
// option keeps paths readable in the diff headers too.
const GIT = ["-c", "core.quotepath=off"]

function run(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    try {
      execFile("git", [...GIT, ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, out) => {
        done({ code: error ? 1 : 0, out: out ?? "" })
      })
    } catch {
      done({ code: 1, out: "" })
    }
  })
}

function kindOf(x: string, y: string): ChangeKind {
  if (x === "?" && y === "?") {
    return "U"
  }
  if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
    return "C"
  }
  if (x === "D" || y === "D") {
    return "D"
  }
  if (x === "R" || x === "C") {
    return "R"
  }
  if (x === "A") {
    return "A"
  }
  return "M"
}

/** Reads `git status --porcelain -z`: entries end in NUL, and a rename carries its old path next. */
export function parseStatus(output: string, prefix: string): Change[] {
  const changes: Change[] = []
  const parts = output.split("\0")
  const local = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length) : path)
  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index] as string
    if (entry.length < 4) {
      continue
    }
    const x = entry[0] as string
    const y = entry[1] as string
    const path = entry.slice(3)
    let from = ""
    if (x === "R" || x === "C") {
      from = local(parts[index + 1] ?? "")
      index++
    }
    // Folders git lists whole, such as a nested repository, can't be shown as a diff.
    if (path.endsWith("/")) {
      continue
    }
    changes.push({ path: local(path), from, kind: kindOf(x, y), staged: x !== " " && x !== "?" })
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * The changed files under `root`, staged or not, untracked ones included. Resolves to null when
 * `root` isn't inside a git repository.
 */
export async function readChanges(root: string): Promise<Change[] | null> {
  const where = await run(root, ["rev-parse", "--show-prefix"])
  if (where.code !== 0) {
    return null
  }
  const prefix = where.out.trim()
  const status = await run(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."])
  if (status.code !== 0) {
    return null
  }
  return parseStatus(status.out, prefix)
}

export type DiffRowKind = "hunk" | "add" | "del" | "same" | "note"

export interface DiffRow {
  kind: DiffRowKind
  /** Line numbers in the old and the new file, 0 where the row has none. */
  old: number
  new: number
  text: string
}

export interface Diff {
  rows: DiffRow[]
  added: number
  removed: number
  /** The widest line in columns, roughly: how far the view scrolls sideways. */
  width: number
}

/** Turns a unified diff into rows to draw. The file headers before the first hunk are dropped. */
export function parseDiff(output: string): Diff {
  const diff: Diff = { rows: [], added: 0, removed: 0, width: 0 }
  let old = 0
  let now = 0
  let inHunk = false
  for (const raw of output.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
    if (line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line)
      old = match ? Number(match[1]) : 0
      now = match ? Number(match[2]) : 0
      inHunk = true
      // A marker between hunks shows where lines are left out; at the top of the file none are.
      if (diff.rows.length > 0 || old > 1 || now > 1) {
        diff.rows.push({ kind: "hunk", old: 0, new: 0, text: match?.[3] ?? "" })
      }
      continue
    }
    if (!inHunk) {
      if (line.startsWith("Binary files")) {
        diff.rows.push({ kind: "note", old: 0, new: 0, text: "Binary file changed." })
      }
      continue
    }
    if (line.startsWith("diff --git")) {
      inHunk = false
      continue
    }
    const sign = line[0]
    const text = line.slice(1)
    if (sign === "+") {
      diff.rows.push({ kind: "add", old: 0, new: now++, text })
      diff.added++
    } else if (sign === "-") {
      diff.rows.push({ kind: "del", old: old++, new: 0, text })
      diff.removed++
    } else if (sign === " ") {
      diff.rows.push({ kind: "same", old: old++, new: now++, text })
    } else if (sign === "\\") {
      diff.rows.push({ kind: "note", old: 0, new: 0, text: line.slice(2) })
    } else {
      continue
    }
    if (text.length > diff.width) {
      diff.width = text.length
    }
  }
  // Tabs widen a line; the bound only needs to be generous, not exact.
  diff.width *= 2
  return diff
}

function diffOutput(root: string, args: string[]): string {
  try {
    const result = spawnSync("git", [...GIT, "--no-pager", ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
    // `diff --no-index` exits with 1 when the files differ.
    return result.status === 0 || result.status === 1 ? result.stdout : ""
  } catch {
    return ""
  }
}

/** The change to one file since the last commit, staged and unstaged together. */
export function readDiff(root: string, change: Change): Diff {
  const flags = ["--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"]
  // A new file has nothing to compare with in the last commit: show all of it as added.
  if (change.kind === "U" || change.kind === "A") {
    return parseDiff(diffOutput(root, ["diff", ...flags, "--no-index", "--", "/dev/null", change.path]))
  }
  const paths = change.from ? [change.from, change.path] : [change.path]
  const output = diffOutput(root, ["diff", ...flags, "-M", "HEAD", "--", ...paths])
  if (output || change.kind !== "C") {
    return parseDiff(output)
  }
  // A file with a conflict: show the markers git wrote into the working copy.
  return parseDiff(diffOutput(root, ["diff", ...flags, "--", change.path]))
}
