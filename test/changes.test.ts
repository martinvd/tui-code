import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { parseDiff, parseStatus } from "../src/git.ts"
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
  git(root, "init", "-q")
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
  const title = rows.findIndex((row) => row.startsWith(" Changes"))
  assert.equal(title, 0, rows.join("\n"))
  assert.ok(rows[0]?.endsWith("3"))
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
  const changes = parseStatus("R  src/new.ts\0src/old.ts\0 M src/a.ts\0?? src/n/x.ts\0", "src/")
  assert.deepEqual(changes, [
    { path: "a.ts", from: "", kind: "M", staged: false },
    { path: "n/x.ts", from: "", kind: "U", staged: false },
    { path: "new.ts", from: "old.ts", kind: "R", staged: true },
  ])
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
