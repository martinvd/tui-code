import { execFile, spawnSync } from "node:child_process"
import { errorMessage } from "./errors.ts"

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

/** Where the working copy is: on a branch, or at a commit with no branch. */
export interface Branch {
  /** The branch's name, or the commit's short hash when `detached`. */
  name: string
  detached: boolean
  /** The branch it pushes to and pulls from, such as `origin/main`, or "" when it has none. */
  upstream: string
  /** Whether the branch has no commits yet. */
  unborn: boolean
  /** Commits on the branch that its upstream doesn't have, and the other way round. */
  ahead: number
  behind: number
}

/** The changes under a folder, and the branch they are measured from. */
export interface Status {
  branch: Branch
  changes: Change[]
  /** Whether the repository has a remote, so there is somewhere to publish a branch. */
  remote: boolean
  pull: PullMode
}

/**
 * How a plain `git pull` combines your commits with the remote's when both have new ones, as the
 * git config says: by rebasing, by merging, or not at all ("ask": git stops and asks to choose).
 */
export interface PullMode {
  mode: "rebase" | "merge" | "ask"
  /** The setting that decided it, such as "pull.rebase", or "" when nothing is set. */
  setting: string
  /** Whether pull.ff is false: a merge commit even when the branch could just move forward. */
  alwaysMerge: boolean
}

const REBASE_VALUES = new Set(["true", "merges", "m", "interactive", "i", "preserve", "p"])

/**
 * Reads the pull settings from `git config -z --get-regexp`: each entry is the name, a newline and
 * the value, ending in NUL. branch.<name>.rebase wins over pull.rebase, as it does in git.
 */
export function parsePullMode(output: string, branch: string): PullMode {
  const values = new Map<string, string>()
  for (const entry of output.split("\0")) {
    const newline = entry.indexOf("\n")
    if (newline > 0) {
      values.set(entry.slice(0, newline).toLowerCase(), entry.slice(newline + 1).trim().toLowerCase())
    }
  }
  const ff = values.get("pull.ff") ?? ""
  const alwaysMerge = ff === "false"
  for (const setting of [`branch.${branch.toLowerCase()}.rebase`, "pull.rebase"]) {
    const value = values.get(setting)
    if (value !== undefined) {
      const rebase = REBASE_VALUES.has(value)
      return { mode: rebase ? "rebase" : "merge", setting, alwaysMerge: !rebase && alwaysMerge }
    }
  }
  // pull.ff alone: true or false merges; only refuses to combine at all.
  if (ff === "true" || ff === "false") {
    return { mode: "merge", setting: "pull.ff", alwaysMerge }
  }
  return { mode: "ask", setting: ff === "only" ? "pull.ff" : "", alwaysMerge: false }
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

/**
 * Reads the branch line `git status -b` puts first, such as `## main...origin/main [ahead 2]`,
 * `## No commits yet on main` or `## HEAD (no branch)`.
 */
export function parseBranch(line: string): Branch {
  const branch: Branch = { name: "", detached: false, upstream: "", unborn: false, ahead: 0, behind: 0 }
  let head = line.slice(3)
  if (head.startsWith("No commits yet on ")) {
    branch.name = head.slice("No commits yet on ".length)
    branch.unborn = true
    return branch
  }
  if (head === "HEAD (no branch)") {
    branch.detached = true
    return branch
  }
  const counts = /\[(.*)\]$/.exec(head)
  if (counts) {
    head = head.slice(0, counts.index).trimEnd()
    branch.ahead = Number(/ahead (\d+)/.exec(counts[1] as string)?.[1] ?? 0)
    branch.behind = Number(/behind (\d+)/.exec(counts[1] as string)?.[1] ?? 0)
  }
  // A branch name can't contain "..", so this is where the upstream starts.
  const dots = head.indexOf("...")
  branch.name = dots >= 0 ? head.slice(0, dots) : head
  // An upstream that was deleted on the remote is reported "[gone]": there's nowhere to push.
  branch.upstream = dots >= 0 && counts?.[1] !== "gone" ? head.slice(dots + 3) : ""
  return branch
}

/**
 * Reads `git status --porcelain -z -b`: the branch line, then entries that end in NUL, a rename
 * carrying its old path next.
 */
export function parseStatus(output: string, prefix: string): Status {
  const changes: Change[] = []
  let branch: Branch = { name: "", detached: false, upstream: "", unborn: false, ahead: 0, behind: 0 }
  const parts = output.split("\0")
  const local = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length) : path)
  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index] as string
    if (entry.startsWith("## ")) {
      branch = parseBranch(entry)
      continue
    }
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
  changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { branch, changes, remote: false, pull: { mode: "ask", setting: "", alwaysMerge: false } }
}

/**
 * The changed files under `root`, staged or not, untracked ones included, and the branch. Resolves
 * to null when `root` isn't inside a git repository.
 */
export async function readChanges(root: string): Promise<Status | null> {
  const where = await run(root, ["rev-parse", "--show-prefix"])
  if (where.code !== 0) {
    return null
  }
  const prefix = where.out.trim()
  const status = await run(root, ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all", "--", "."])
  if (status.code !== 0) {
    return null
  }
  const parsed = parseStatus(status.out, prefix)
  // A branch with an upstream has a remote; only one without needs asking.
  parsed.remote = parsed.branch.upstream !== "" || (await publishRemote(root)) !== ""
  const config = await run(root, ["config", "-z", "--get-regexp", "^(pull\\.(rebase|ff)|branch\\..*\\.rebase)$"])
  parsed.pull = parsePullMode(config.out, parsed.branch.name)
  if (parsed.branch.detached) {
    const commit = await run(root, ["rev-parse", "--short", "HEAD"])
    parsed.branch.name = commit.code === 0 ? commit.out.trim() : "HEAD"
  }
  return parsed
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

/**
 * What the app can do with the remote. Push and pull run plain, so the user's git config (such
 * as `pull.rebase` or `pull.ff`) decides how; the variants say what they do outright.
 */
export type SyncAction =
  | "push"
  | "force-push"
  | "publish"
  | "pull"
  | "pull-ff"
  | "pull-rebase"
  | "pull-merge"
  | "fetch"

/**
 * The environment for git commands that reach a remote. The app owns the terminal, so git and ssh
 * must fail rather than ask for a password or passphrase: a credential helper or ssh agent still
 * works, and anything that needs typing is left to a terminal.
 */
function remoteEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: "0" }
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH) {
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes"
  }
  return env
}

/** The last line git wrote that says something, for a one-line message. */
function lastLine(output: string): string {
  const lines = output
    .split(/\r?\n|\r/)
    .map((line) => line.replace(/^(error|fatal|hint): /, "").trim())
    .filter((line) => line && !line.startsWith("To ") && !line.startsWith("From "))
  return lines.find((line) => /rejected|denied|could not|failed|not possible|diverg|conflict/i.test(line)) ?? lines.at(-1) ?? ""
}

/** The remote a new branch is published to: `origin`, or the only remote there is. */
async function publishRemote(root: string): Promise<string> {
  const remotes = await run(root, ["remote"])
  const names = remotes.out.split("\n").map((name) => name.trim()).filter(Boolean)
  return names.includes("origin") ? "origin" : (names[0] ?? "")
}

const VERBS: Record<SyncAction, string> = {
  push: "Push",
  "force-push": "Force push",
  publish: "Publish",
  pull: "Pull",
  "pull-ff": "Pull",
  "pull-rebase": "Rebase",
  "pull-merge": "Merge",
  fetch: "Fetch",
}

/** The files git lists, indented, under a line such as "...would be overwritten by merge:". */
function listedFiles(output: string, heading: RegExp): string[] {
  const lines = output.split("\n")
  const at = lines.findIndex((line) => heading.test(line))
  if (at < 0) {
    return []
  }
  const files: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (!/^\s/.test(line) || !line.trim()) {
      break
    }
    files.push(line.trim())
  }
  return files
}

/** "a.txt", "a.txt and b.txt", or "a.txt, b.txt and 3 more". */
function fileList(files: string[]): string {
  if (files.length <= 2) {
    return files.join(" and ")
  }
  return `${files.slice(0, 2).join(", ")} and ${files.length - 2} more`
}

/** Says why git refused and what to do next, in the app's words. Empty when git's own line will do. */
function advice(action: SyncAction, output: string): string {
  if (/terminal prompts disabled|could not read (Username|Password)|Permission denied|passphrase|Host key verification/i.test(output)) {
    return "Git needs a password or passphrase, and can't ask for one here. Run it once in a terminal."
  }
  const overwritten = listedFiles(output, /local changes to the following files would be overwritten/i)
  if (overwritten.length > 0) {
    return `You have changes to ${fileList(overwritten)}, and the pull changes ${overwritten.length > 1 ? "them" : "it"} too. Nothing was changed. Commit or stash your changes, then pull again.`
  }
  const untracked = listedFiles(output, /untracked working tree files would be (overwritten|removed)/i)
  if (untracked.length > 0) {
    return `The pull brings in ${fileList(untracked)}, which you have as new files that aren't committed. Nothing was changed. Move or commit them, then pull again.`
  }
  if (/cannot (pull with rebase|rebase)|You have unstaged changes|Your index contains uncommitted changes/i.test(output)) {
    return "A rebase needs a clean working copy, and you have uncommitted changes. Nothing was changed. Commit or stash them first, or set rebase.autoStash in your git config."
  }
  if (/divergent branches|Not possible to fast-forward/i.test(output)) {
    return "Your branch and the remote both have new commits, so they have to be combined. Click ↓ in the Changes heading to choose rebase or merge."
  }
  if (/CONFLICT|could not apply|Resolve all conflicts|Automatic merge failed/i.test(output)) {
    return "It stopped on a conflict. The files are marked C in the changes. Resolve them, then finish the merge or rebase in a terminal."
  }
  if (/stale info|fetch first|non-fast-forward|\[rejected\]/i.test(output)) {
    return action === "force-push"
      ? "The remote has commits you haven't fetched. Fetch, look at them, then try again."
      : "The remote has commits you don't have. Pull first, or Force Push if you rebased."
  }
  if (/no upstream|has no upstream/i.test(output)) {
    return "The branch has no upstream yet. Push it to publish it."
  }
  return ""
}

/** What a push, pull or fetch reports: a short title, and a sentence or two under it. */
export interface SyncResult {
  ok: boolean
  title: string
  detail: string
}

/**
 * Runs a push, pull or fetch. Publish pushes a branch with no upstream and sets one. Force push
 * uses --force-with-lease: it refuses when the remote has commits this clone hasn't fetched. Resolves to whether it worked and a message to show.
 */
export async function sync(root: string, action: SyncAction, branch: Branch): Promise<SyncResult> {
  let args: string[]
  let where = branch.upstream
  if (action === "publish") {
    const remote = await publishRemote(root)
    if (!remote) {
      return { ok: false, title: "Publish failed", detail: "This repository has no remote." }
    }
    args = ["push", "--set-upstream", remote, branch.name]
    where = `${remote}/${branch.name}`
  } else if (action === "force-push") {
    // --force-if-includes would add a check on the reflog, but it refuses safe pushes too, such as
    // an amend right after a clone; the lease alone stops a push over commits not yet fetched.
    args = ["push", "--force-with-lease"]
  } else if (action === "pull-rebase") {
    args = ["pull", "--rebase"]
  } else if (action === "pull-merge") {
    args = ["pull", "--no-rebase"]
  } else if (action === "pull-ff") {
    args = ["pull", "--ff-only"]
  } else {
    args = [action]
  }
  const result = await new Promise<{ ok: boolean; output: string }>((done) => {
    try {
      execFile(
        "git",
        [...GIT, ...args],
        { cwd: root, encoding: "utf8", env: remoteEnv(), maxBuffer: 16 * 1024 * 1024, timeout: 120_000 },
        (error, out, err) => {
          done({ ok: !error, output: `${out ?? ""}\n${err ?? ""}` })
        },
      )
    } catch (error) {
      done({ ok: false, output: errorMessage(error) })
    }
  })
  if (result.ok) {
    const upToDate = /Already up to date/i.test(result.output)
    const titles: Record<SyncAction, string> = {
      push: `Pushed to ${where}`,
      "force-push": `Force pushed to ${where}`,
      publish: `Published to ${where}`,
      pull: upToDate ? "Already up to date" : `Pulled from ${where}`,
      "pull-ff": upToDate ? "Already up to date" : `Pulled from ${where}`,
      "pull-rebase": upToDate ? "Already up to date" : `Rebased onto ${where}`,
      "pull-merge": upToDate ? "Already up to date" : `Merged ${where}`,
      fetch: "Fetched",
    }
    return { ok: true, title: titles[action], detail: "" }
  }
  const detail = advice(action, result.output) || lastLine(result.output)
  return { ok: false, title: `${VERBS[action]} failed`, detail }
}
