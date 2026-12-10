import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { parseBranch, parseDiff, parseStatus } from "../src/git.ts"
import { createViewer, theme } from "../src/viewer.ts"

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
  assert.match(rows[0] ?? "", /^ Changes on main +3$/, rows.join("\n"))
  assert.match(rows[1] ?? "", /^ {2}a\.txt +M$/)
  assert.match(rows[2] ?? "", /^ {2}new\.txt +U$/)
  assert.match(rows[3] ?? "", /^ {2}gone\.txt sub +D$/)
  // The explorer follows, after a line across the sidebar.
  assert.equal(rows[4], "─".repeat(24))
  assert.equal(app.cell(0, 4).fg, "#2b2b2b")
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
  assert.equal(app.cell(added.x, added.y).bg, "#1f3326")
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
  assert.deepEqual(branch, { name: "main", detached: false, ahead: 0, behind: 0 })
  assert.deepEqual(changes, [
    { path: "a.ts", from: "", kind: "M", staged: false },
    { path: "n/x.ts", from: "", kind: "U", staged: false },
    { path: "new.ts", from: "old.ts", kind: "R", staged: true },
  ])
})

test("the branch line gives the name, commits ahead and behind, or no branch", () => {
  assert.deepEqual(parseBranch("## feature/x...origin/feature/x [ahead 2, behind 1]"), {
    name: "feature/x",
    detached: false,
    ahead: 2,
    behind: 1,
  })
  assert.deepEqual(parseBranch("## main...origin/main [gone]"), { name: "main", detached: false, ahead: 0, behind: 0 })
  assert.deepEqual(parseBranch("## No commits yet on trunk"), { name: "trunk", detached: false, ahead: 0, behind: 0 })
  assert.deepEqual(parseBranch("## HEAD (no branch)"), { name: "", detached: true, ahead: 0, behind: 0 })
})

test("the heading follows a checkout, shows a commit with no branch, and how far ahead it is", async () => {
  const root = repo()
  const { app, viewer } = await start(root, 120)
  const heading = () => sidebar(app)[0] ?? ""
  const wait = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) {
      await new Promise((done) => setTimeout(done, 50))
      app.settle()
    }
    assert.ok(ok(), heading())
  }
  git(root, "checkout", "-q", "-b", "topic")
  await wait(() => /^ Changes on topic +3$/.test(heading()))
  git(root, "checkout", "-q", "--detach")
  await wait(() => /^ Changes at [0-9a-f]{7,} +3$/.test(heading()))

  // A clone one commit ahead of where it came from.
  const clone = mkdtempSync(join(tmpdir(), "tui-code-clone-"))
  git(clone, "clone", "-q", root, ".")
  git(clone, "commit", "-q", "--allow-empty", "-m", "ahead")
  viewer.close()
  const other = await start(clone, 120)
  assert.match(sidebar(other.app)[0] ?? "", /^ Changes on topic ↑1 *$|^ Changes on main ↑1 *$/)
})

test("a long branch name keeps its room in a narrow sidebar", async () => {
  const root = repo()
  git(root, "checkout", "-q", "-b", "a-rather-long-branch-name")
  const { app } = await start(root)
  assert.match(sidebar(app)[0] ?? "", /^ a-rather-long-bran\S*… 3$/, sidebar(app).join("\n"))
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
