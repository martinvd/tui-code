import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { parseBranch, parseDiff, parsePullMode, parseStatus } from "../src/git.ts"
import { settings } from "../src/settings.ts"
import { createViewer, theme } from "../src/viewer.ts"

// The git the app runs must not read the user's own config, such as pull.rebase, or ask who they are.
process.env.GIT_CONFIG_GLOBAL = "/dev/null"
process.env.GIT_CONFIG_NOSYSTEM = "1"
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "test"
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.com"

const viewers: { close: () => void }[] = []
after(() => {
  for (const viewer of viewers.splice(0)) {
    viewer.close()
  }
})

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd })
}

/** A repository with one commit, then a file changed, one added and one deleted. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), "tui-code-changes-"))
  mkdirSync(join(root, "sub"))
  writeFileSync(join(root, "a.txt"), "one\ntwo\nthree\n")
  writeFileSync(join(root, "sub", "gone.txt"), "bye\n")
  git(root, "init", "-q", "-b", "main")
  git(root, "add", ".")
  git(root, "commit", "-q", "-m", "first")
  writeFileSync(join(root, "a.txt"), "one\n2\nthree\n")
  writeFileSync(join(root, "new.txt"), "hello\n")
  rmSync(join(root, "sub", "gone.txt"))
  return root
}

async function start(root: string, columns = 100, rows = 24) {
  const viewer = createViewer(root, () => {})
  viewers.push(viewer)
  const app = createTestApp({ columns, rows, view: viewer.view, theme, mouse: true })
  viewer.attach({
    focus: (id) => app.focus(id),
    focused: () => app.focused(),
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
  })
  await viewer.indexed()
  await viewer.changesRead()
  app.settle()
  return { app, viewer }
}

/** The sidebar's rows, without the border and the file. */
function sidebar(app: Awaited<ReturnType<typeof start>>["app"]) {
  return app.screen().map((line) => line.slice(0, line.indexOf("│")).trimEnd())
}

test("the changes panel lists changed, added and deleted files above the explorer", async () => {
  const { app } = await start(repo())
  const rows = sidebar(app)
  assert.match(rows[0] ?? "", /^ Changes on main$/, rows.join("\n"))
  assert.match(rows[1] ?? "", /^ {2}a\.txt +M$/)
  assert.match(rows[2] ?? "", /^ {2}new\.txt +U$/)
  assert.match(rows[3] ?? "", /^ {2}gone\.txt sub +D$/)
  // The explorer follows, after a line across the sidebar.
  assert.equal(rows[4], "─".repeat(24))
  assert.equal(app.cell(0, 4).fg, "#393b44")
  assert.match(rows[5] ?? "", /…|tui-code-changes-/)
})

test("clicking a change shows its diff with old and new line numbers", async () => {
  const { app } = await start(repo())
  const row = sidebar(app).findIndex((line) => line.includes("a.txt"))
  app.click(4, row)
  const screen = app.screen().join("\n")
  assert.match(screen, /a\.txt {2}Modified/)
  assert.match(screen, /│ {3}1 {3}1 {3}one/)
  assert.match(screen, /│ {3}2 {5}- two/)
  assert.match(screen, /│ {7}2 \+ 2/)
  assert.match(screen, /\+1 −1/)
  // The diff starts at line 1, so there is no marker for lines left out above it.
  assert.doesNotMatch(screen, /⋯/)
  const added = app.find("+ 2")
  assert.ok(added)
  assert.equal(app.cell(added.x, added.y).bg, "#2b3328")
})

test("a diff wraps its long lines with Alt+Z, numbering only their first row", async () => {
  const root = repo()
  const long = Array.from({ length: 40 }, (_, at) => `word${at}`).join(" ")
  writeFileSync(join(root, "a.txt"), `one\n${long}\nthree\n`)
  const { app } = await start(root)
  const row = sidebar(app).findIndex((line) => line.includes("a.txt"))
  app.click(4, row)
  app.press("enter")
  assert.equal(app.find("word39"), null)
  app.press("alt+z")
  const end = app.find("word39")
  assert.ok(end, app.screen().join("\n"))
  const start2 = app.find("+ word0 ")
  assert.ok(start2 && start2.y < end.y)
  // The rows after the first carry no numbers or sign, on the added line's green.
  const screen = app.screen()
  assert.match(screen[end.y] ?? "", /│ +word\d/)
  assert.equal(app.cell(end.x, end.y).bg, "#2b3328")
  assert.match(screen[end.y + 1] ?? "", /│ {3}3 {3}3 {3}three/)
})

test("the keys move through the changes, Enter goes to the diff, and Esc comes back", async () => {
  const { app } = await start(repo())
  app.focus("changes")
  app.settle()
  app.press("down")
  assert.match(app.screen().join("\n"), /new\.txt {2}Untracked/)
  assert.match(app.screen().join("\n"), /│ {7}1 \+ hello/)
  app.press("enter")
  assert.ok(app.focused().startsWith("viewer"))
  app.press("]")
  assert.match(app.screen().join("\n"), /gone\.txt {2}Deleted/)
  assert.match(app.screen().join("\n"), /│ {3}1 {5}- bye/)
  app.press("escape")
  assert.ok(app.focused().startsWith("changes"))
})

test("opening a file from the explorer shows the file, not its diff", async () => {
  const root = repo()
  const { app } = await start(root)
  app.focus("changes")
  app.settle()
  app.focus("files")
  app.settle()
  for (let i = 0; i < 10 && !app.screen().some((line) => line.includes("Ln ")); i++) {
    app.press("down")
  }
  assert.doesNotMatch(app.screen().join("\n"), /Modified|Untracked/)
})

test("changes made while the app runs show up, and a commit clears them", async () => {
  const root = repo()
  const { app, viewer } = await start(root)
  writeFileSync(join(root, "later.txt"), "later\n")
  for (let i = 0; i < 100 && !sidebar(app).some((row) => row.includes("later.txt")); i++) {
    await new Promise((done) => setTimeout(done, 50))
    app.settle()
  }
  assert.ok(sidebar(app).some((row) => row.includes("later.txt")), sidebar(app).join("\n"))
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "second")
  for (let i = 0; i < 100 && !sidebar(app).some((row) => row.includes("No changes")); i++) {
    await new Promise((done) => setTimeout(done, 50))
    app.settle()
  }
  assert.ok(sidebar(app).some((row) => row.includes("No changes")), sidebar(app).join("\n"))
  viewer.close()
})

test("a folder outside a git repository has no changes panel", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-code-plain-"))
  writeFileSync(join(root, "a.txt"), "a\n")
  const { app } = await start(root)
  assert.ok(!sidebar(app).some((row) => row.includes("Changes")))
})

test("status paths are made relative to the folder shown, renames keep where they came from", () => {
  const { branch, changes } = parseStatus(
    "## main...origin/main\0R  src/new.ts\0src/old.ts\0 M src/a.ts\0?? src/n/x.ts\0",
    "src/",
  )
  assert.deepEqual(branch, { name: "main", detached: false, upstream: "origin/main", unborn: false, ahead: 0, behind: 0 })
  assert.deepEqual(changes, [
    { path: "a.ts", from: "", kind: "M", staged: false },
    { path: "n/x.ts", from: "", kind: "U", staged: false },
    { path: "new.ts", from: "old.ts", kind: "R", staged: true },
  ])
})

test("the branch line gives the name, commits ahead and behind, or no branch", () => {
  const none = { name: "", detached: false, upstream: "", unborn: false, ahead: 0, behind: 0 }
  assert.deepEqual(parseBranch("## feature/x...origin/feature/x [ahead 2, behind 1]"), {
    ...none,
    name: "feature/x",
    upstream: "origin/feature/x",
    ahead: 2,
    behind: 1,
  })
  assert.deepEqual(parseBranch("## main...origin/main [gone]"), { ...none, name: "main" })
  assert.deepEqual(parseBranch("## main"), { ...none, name: "main" })
  assert.deepEqual(parseBranch("## No commits yet on trunk"), { ...none, name: "trunk", unborn: true })
  assert.deepEqual(parseBranch("## HEAD (no branch)"), { ...none, detached: true })
})

/** Whether the screen shows this text, a notice's title included. */
function screenHas(app: Awaited<ReturnType<typeof start>>["app"], value: string) {
  return app.screen().join("\n").includes(value) || notice(app).includes(value)
}

/** The notice box's text as one paragraph: what follows its colored edge on each row. */
function notice(app: Awaited<ReturnType<typeof start>>["app"]) {
  return app
    .screen()
    .filter((line) => line.includes("▌"))
    .map((line) => line.slice(line.indexOf("▌") + 1).trim())
    .filter(Boolean)
    .join(" ")
}

/** Waits until `ok` holds, drawing as it goes: git runs in the background. */
async function until(app: Awaited<ReturnType<typeof start>>["app"], ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) {
    await new Promise((done) => setTimeout(done, 25))
    app.settle()
  }
  assert.ok(ok(), app.screen().join("\n"))
}

test("the heading follows a checkout, and shows a commit with no branch", async () => {
  const root = repo()
  const { app } = await start(root, 120)
  const heading = () => sidebar(app)[0] ?? ""
  git(root, "checkout", "-q", "-b", "topic")
  await until(app, () => heading() === " Changes on topic")
  git(root, "checkout", "-q", "--detach")
  await until(app, () => /^ Changes at [0-9a-f]{7,}$/.test(heading()))
})

test("a long branch name keeps its room in a narrow sidebar", async () => {
  const root = repo()
  git(root, "checkout", "-q", "-b", "a-rather-long-branch-name")
  const { app } = await start(root)
  assert.match(sidebar(app)[0] ?? "", /^ a-rather-long-bran\S*…$/, sidebar(app).join("\n"))
})

/** A bare repository with one commit on main, and two clones of it, `mine` and `theirs`. */
function remote() {
  const folder = mkdtempSync(join(tmpdir(), "tui-code-remote-"))
  const bare = join(folder, "remote.git")
  git(folder, "init", "-q", "--bare", "-b", "main", bare)
  const seed = join(folder, "seed")
  git(folder, "clone", "-q", bare, seed)
  git(seed, "checkout", "-q", "-b", "main")
  writeFileSync(join(seed, "a.txt"), "one\n")
  git(seed, "add", ".")
  git(seed, "commit", "-q", "-m", "first")
  git(seed, "push", "-q", "-u", "origin", "main")
  const mine = join(folder, "mine")
  const theirs = join(folder, "theirs")
  git(folder, "clone", "-q", bare, mine)
  git(folder, "clone", "-q", bare, theirs)
  return { mine, theirs }
}

/** Clicks the heading's button with this label. */
function press(app: Awaited<ReturnType<typeof start>>["app"], label: string) {
  const at = app.find(` ${label} `)
  assert.ok(at && at.y === 0, app.screen().join("\n"))
  app.click(at.x + 1, at.y)
}

test("↑ pushes the commits the remote doesn't have", async () => {
  const { mine } = remote()
  const { app } = await start(mine, 120)
  assert.equal(sidebar(app)[0], " Changes on main")
  git(mine, "commit", "-q", "--allow-empty", "-m", "mine")
  await until(app, () => (sidebar(app)[0] ?? "").endsWith(" ↑1 Push"))
  press(app, "↑1 Push")
  await until(app, () => screenHas(app, "Pushed to origin/main") === true)
  await until(app, () => sidebar(app)[0] === " Changes on main")
  // The message goes with the next key.
  app.press("down")
  assert.doesNotMatch(app.screen().join("\n"), /Pushed/)
})

test("while git runs, a spinner turns left of the buttons, which stay where they are", async () => {
  const { mine } = remote()
  git(mine, "commit", "-q", "--allow-empty", "-m", "mine")
  const { app } = await start(mine, 120)
  const before = sidebar(app)[0] ?? ""
  assert.match(before, / {2}↑1 Push$/)
  const push = app.find(" ↑1 Push ")
  assert.ok(push)
  const idle = app.cell(push.x + 1, 0).fg
  press(app, "↑1 Push")
  const during = sidebar(app)[0] ?? ""
  // Same place, same width: the spinner fills the cell that was blank, two left of the button.
  assert.match(during, /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] {2}↑1 Push$/)
  assert.equal(during.indexOf("↑1 Push"), before.indexOf("↑1 Push"))
  // Greyed out while it runs.
  assert.notEqual(app.cell(push.x + 1, 0).fg, idle)
  await until(app, () => screenHas(app, "Pushed to origin/main"))
  await until(app, () => !/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(sidebar(app)[0] ?? ""))
})

test("Fetch shows what's new on the remote, and ↓ pulls it", async () => {
  const { mine, theirs } = remote()
  git(theirs, "commit", "-q", "--allow-empty", "-m", "theirs")
  git(theirs, "push", "-q")
  const { app } = await start(mine, 120)
  assert.equal(sidebar(app)[0], " Changes on main")
  app.press("ctrl+p")
  app.type(">fetch")
  app.press("enter")
  await until(app, () => (sidebar(app)[0] ?? "").endsWith(" ↓1 Pull"))
  press(app, "↓1 Pull")
  await until(app, () => screenHas(app, "Pulled from origin/main") === true)
  await until(app, () => sidebar(app)[0] === " Changes on main")
})

/** Both clones with a commit of their own, and `mine` fetched: the branches have diverged. */
function diverged() {
  const { mine, theirs } = remote()
  git(theirs, "commit", "-q", "--allow-empty", "-m", "theirs")
  git(theirs, "push", "-q")
  git(mine, "commit", "-q", "--allow-empty", "-m", "mine")
  git(mine, "fetch", "-q")
  return { mine, theirs }
}

test("when both sides have commits and git config doesn't say how, Pull… asks", async () => {
  const { mine } = diverged()
  const { app } = await start(mine, 160, 30)
  assert.match(sidebar(app)[0] ?? "", / ↓1 Pull… {3}↑1 Push$/)
  // Push is grey until the remote's commit is pulled in, and a click says why.
  const push = app.find(" ↑1 Push ")
  assert.ok(push)
  assert.equal(app.cell(push.x + 1, 0).fg, "#5c6066")
  press(app, "↑1 Push")
  assert.ok(screenHas(app, "Pull first"), app.screen().join("\n"))
  app.press("down")

  press(app, "↓1 Pull…")
  assert.ok(screenHas(app, "Both sides have new commits"), app.screen().join("\n"))
  assert.ok(screenHas(app, "› Rebase"))
  app.press("down")
  assert.ok(screenHas(app, "› Merge"))
  app.press("escape")
  assert.ok(!screenHas(app, "Both sides have new commits"))

  press(app, "↓1 Pull…")
  app.press("enter")
  await until(app, () => screenHas(app, "Rebased onto origin/main"))
  await until(app, () => (sidebar(app)[0] ?? "").endsWith(" ↑1 Push"))
})

test("with pull.rebase set the button says Rebase or Merge, and does that", async () => {
  const { mine } = diverged()
  git(mine, "config", "pull.rebase", "false")
  const { app } = await start(mine, 160, 30)
  assert.match(sidebar(app)[0] ?? "", / ↓1 Merge {3}↑1 Push$/)
  git(mine, "config", "pull.rebase", "true")
  await until(app, () => / ↓1 Rebase {3}↑1 Push$/.test(sidebar(app)[0] ?? ""))
  git(mine, "config", "pull.rebase", "false")
  await until(app, () => / ↓1 Merge {3}↑1 Push$/.test(sidebar(app)[0] ?? ""))
  press(app, "↓1 Merge")
  await until(app, () => screenHas(app, "Merged origin/main"))
  // The merge commit is one more to push.
  await until(app, () => (sidebar(app)[0] ?? "").endsWith(" ↑2 Push"))
})

test("pointing at a button says what it will do", async () => {
  const { mine } = diverged()
  git(mine, "config", "pull.rebase", "true")
  const { app } = await start(mine, 160, 30)
  const rebase = app.find(" ↓1 Rebase ")
  assert.ok(rebase)
  app.input(`\x1b[<35;${rebase.x + 3};1M`)
  app.settle()
  assert.match(app.screen().at(-1) ?? "", /Put your 1 commit on top of the 1 from origin\/main \(pull\.rebase in your git config\)/)
  const push = app.find(" ↑1 Push ")
  assert.ok(push)
  app.input(`\x1b[<35;${push.x + 3};1M`)
  app.settle()
  assert.match(app.screen().at(-1) ?? "", /origin\/main has 1 commit you don't, so git would refuse the push\. Pull first\./)
})

test("a narrow sidebar drops the counts before the branch name", async () => {
  const { mine } = diverged()
  git(mine, "config", "pull.rebase", "true")
  const { app } = await start(mine, 100, 24)
  assert.match(sidebar(app)[0] ?? "", /^ main +Rebase {3}Push$/, sidebar(app).join("\n"))
})

test("Pull with Rebase rebases whatever the config says", async () => {
  const { mine, theirs } = remote()
  git(theirs, "commit", "-q", "--allow-empty", "-m", "theirs")
  git(theirs, "push", "-q")
  git(mine, "commit", "-q", "--allow-empty", "-m", "mine")
  const { app } = await start(mine, 160)
  app.press("ctrl+p")
  app.type(">pull with rebase")
  app.press("enter")
  await until(app, () => screenHas(app, "Rebased onto origin/main") === true)
  await until(app, () => (sidebar(app)[0] ?? "").endsWith(" ↑1 Push"))
})

test("a rejected push suggests what to do, and Force Push asks first, then replaces the remote", async () => {
  const { mine } = remote()
  // Rewrite the commit the remote has, as a rebase or an amend does.
  git(mine, "commit", "-q", "--amend", "--allow-empty", "-m", "first, reworded")
  const { app } = await start(mine, 160)
  assert.match(sidebar(app)[0] ?? "", / ↓1 Pull… {3}↑1 Push$/)
  app.press("ctrl+p")
  app.type(">push")
  assert.ok(screenHas(app, "Push"))
  app.press("enter")
  await until(app, () => screenHas(app, "Push failed") && screenHas(app, "The remote has commits you don't have"))

  app.press("ctrl+p")
  app.type(">force push")
  app.press("enter")
  assert.ok(app.find("Force push main to origin/main?"), app.screen().join("\n"))
  app.press("escape")
  assert.ok(!app.find("Force push main to origin/main?"))
  assert.match(sidebar(app)[0] ?? "", / ↓1 Pull… {3}↑1 Push$/)

  app.press("ctrl+p")
  app.type(">force push")
  app.press("enter")
  app.press("enter")
  await until(app, () => screenHas(app, "Force pushed to origin/main") === true)
  await until(app, () => sidebar(app)[0] === " Changes on main")
})

test("a pull that would overwrite your changes stops, says which files, and keeps them", async () => {
  const { mine, theirs } = remote()
  writeFileSync(join(theirs, "a.txt"), "theirs\n")
  git(theirs, "commit", "-q", "-am", "theirs")
  git(theirs, "push", "-q")
  git(mine, "fetch", "-q")
  writeFileSync(join(mine, "a.txt"), "mine, not committed\n")
  const { app } = await start(mine, 160, 30)
  press(app, "↓1 Pull")
  await until(app, () => screenHas(app, "Pull failed"))
  assert.ok(screenHas(app, "You have changes to a.txt"), app.screen().join("\n"))
  assert.ok(screenHas(app, "Press any key to close"))
  assert.equal(readFileSync(join(mine, "a.txt"), "utf8"), "mine, not committed\n")
  // The notice stays while the pointer moves, and goes with a key.
  app.input("\x1b[<35;6;6M")
  app.settle()
  assert.ok(screenHas(app, "Pull failed"))
  app.press("down")
  assert.ok(!screenHas(app, "Pull failed"))
})

test("a pull that doesn't touch your changes goes ahead and keeps them", async () => {
  const { mine, theirs } = remote()
  writeFileSync(join(theirs, "b.txt"), "theirs\n")
  git(theirs, "add", ".")
  git(theirs, "commit", "-q", "-m", "theirs")
  git(theirs, "push", "-q")
  git(mine, "fetch", "-q")
  writeFileSync(join(mine, "a.txt"), "mine, not committed\n")
  const { app } = await start(mine, 160, 30)
  press(app, "↓1 Pull")
  await until(app, () => screenHas(app, "Pulled from origin/main"))
  assert.equal(readFileSync(join(mine, "a.txt"), "utf8"), "mine, not committed\n")
  assert.equal(readFileSync(join(mine, "b.txt"), "utf8"), "theirs\n")
})

test("a rebase pull with uncommitted changes says to commit or stash first", async () => {
  const { mine, theirs } = remote()
  git(theirs, "commit", "-q", "--allow-empty", "-m", "theirs")
  git(theirs, "push", "-q")
  writeFileSync(join(mine, "a.txt"), "mine, not committed\n")
  const { app } = await start(mine, 160, 30)
  app.press("ctrl+p")
  app.type(">pull with rebase")
  app.press("enter")
  await until(app, () => screenHas(app, "Rebase failed"))
  assert.ok(screenHas(app, "A rebase needs a clean working copy"), app.screen().join("\n"))
  assert.equal(readFileSync(join(mine, "a.txt"), "utf8"), "mine, not committed\n")
})

test("a branch with no upstream can be published; a repo with no remote offers nothing", async () => {
  const { mine } = remote()
  git(mine, "checkout", "-q", "-b", "topic")
  const { app } = await start(mine, 120)
  assert.match(sidebar(app)[0] ?? "", /^ (Changes on )?topic +Publish$/)
  press(app, "Publish")
  await until(app, () => screenHas(app, "Published to origin/topic") === true)
  await until(app, () => sidebar(app)[0] === " Changes on topic")

  const plain = repo()
  git(plain, "checkout", "-q", "-b", "topic")
  const other = await start(plain, 120)
  assert.equal(sidebar(other.app)[0], " Changes on topic")
})

test("git config decides how a pull combines commits, the branch's own setting first", () => {
  const config = (entries: [string, string][]) => entries.map(([name, value]) => `${name}\n${value}\0`).join("")
  assert.deepEqual(parsePullMode("", "main"), { mode: "ask", setting: "", alwaysMerge: false })
  assert.deepEqual(parsePullMode(config([["pull.rebase", "true"]]), "main"), { mode: "rebase", setting: "pull.rebase", alwaysMerge: false })
  assert.deepEqual(parsePullMode(config([["pull.rebase", "merges"]]), "main"), { mode: "rebase", setting: "pull.rebase", alwaysMerge: false })
  assert.deepEqual(parsePullMode(config([["pull.rebase", "false"]]), "main"), { mode: "merge", setting: "pull.rebase", alwaysMerge: false })
  assert.deepEqual(parsePullMode(config([["pull.ff", "only"]]), "main"), { mode: "ask", setting: "pull.ff", alwaysMerge: false })
  assert.deepEqual(parsePullMode(config([["pull.ff", "false"]]), "main"), { mode: "merge", setting: "pull.ff", alwaysMerge: true })
  assert.deepEqual(
    parsePullMode(config([["pull.rebase", "false"], ["branch.Topic.rebase", "true"]]), "Topic"),
    { mode: "rebase", setting: "branch.topic.rebase", alwaysMerge: false },
  )
})

test("a unified diff becomes rows with line numbers", () => {
  const diff = parseDiff(
    [
      "diff --git a/f b/f",
      "--- a/f",
      "+++ b/f",
      "@@ -3,3 +3,3 @@ function f() {",
      " keep",
      "-old",
      "+new",
      "\\ No newline at end of file",
      "",
    ].join("\n"),
  )
  assert.deepEqual(diff.rows, [
    { kind: "hunk", old: 0, new: 0, text: "function f() {" },
    { kind: "same", old: 3, new: 3, text: "keep" },
    { kind: "del", old: 4, new: 0, text: "old" },
    { kind: "add", old: 0, new: 4, text: "new" },
    { kind: "note", old: 0, new: 0, text: "No newline at end of file" },
  ])
  assert.equal(diff.added, 1)
  assert.equal(diff.removed, 1)
})

test("a diff is drawn in syntax colors, on each line's own background, carrying comments over lines", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-code-changes-"))
  writeFileSync(join(root, "a.ts"), "/* start\nold */\nconst a = 1\n")
  git(root, "init", "-q", "-b", "main")
  git(root, "add", ".")
  git(root, "commit", "-q", "-m", "first")
  writeFileSync(join(root, "a.ts"), "/* start\nnew */\nconst a = 2\n")
  const { app } = await start(root)
  const row = sidebar(app).findIndex((line) => line.includes("a.ts"))
  app.click(4, row)
  const removed = app.find("old */")
  assert.ok(removed)
  assert.equal(app.cell(removed.x, removed.y).fg, settings.colors.comment)
  assert.equal(app.cell(removed.x, removed.y).bg, settings.colors.removedLine)
  const added = app.find("const a = 2")
  assert.ok(added)
  assert.equal(app.cell(added.x, added.y).fg, settings.colors.keyword)
  assert.equal(app.cell(added.x, added.y).bg, settings.colors.addedLine)
})
