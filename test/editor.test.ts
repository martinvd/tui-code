import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { createBuffer, contents, edit, indent, insert, isDirty, markSaved, move, newline, outdent, redo, remove, selectAll, undo } from "../src/buffer.ts"
import { createViewer, theme } from "../src/viewer.ts"

const cleanup: (() => void)[] = []
after(() => {
  for (const each of cleanup.splice(0)) {
    each()
  }
})

function folder(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-edit-"))
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body)
  }
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function start(root: string, columns = 100, rows = 20) {
  let quit = false
  const viewer = createViewer(root, () => {
    quit = true
  })
  cleanup.push(() => viewer.close())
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
  return { app, quitted: () => quit }
}

/** Opens a file with quick open, which focuses it. */
function openFile(app: Awaited<ReturnType<typeof start>>["app"], name: string) {
  app.press("ctrl+p")
  app.type(name)
  app.press("enter")
  assert.ok(app.focused().startsWith("viewer"), app.focused())
}

// ---------------------------------------------------------------------------------------------
// The buffer on its own

function buffer(text: string) {
  const lines = text.split("\n")
  return createBuffer(lines, "\n", false, 0)
}

test("typing, Enter and Backspace change the lines, and undo takes them back", () => {
  const b = buffer("  one\ntwo")
  move(b, "end", false)
  insert(b, "!", "type")
  newline(b)
  insert(b, "x", "type")
  assert.deepEqual(b.lines, ["  one!", "  x", "two"])
  remove(b, -1)
  remove(b, -1)
  remove(b, -1)
  assert.deepEqual(b.lines, ["  one!", "", "two"])
  assert.ok(isDirty(b))
  undo(b)
  assert.deepEqual(b.lines, ["  one!", "  x", "two"])
  while (undo(b)) {}
  assert.deepEqual(b.lines, ["  one", "two"])
  assert.ok(!isDirty(b))
  redo(b)
  assert.deepEqual(b.lines, ["  one!", "two"])
})

test("typing a word is one undo step, and a save ends it", () => {
  const b = buffer("")
  for (const char of "hello") {
    insert(b, char, "type")
  }
  markSaved(b, 1)
  insert(b, "!", "type")
  undo(b)
  assert.deepEqual(b.lines, ["hello"])
  assert.ok(!isDirty(b))
  undo(b)
  assert.deepEqual(b.lines, [""])
})

test("a selection is replaced by what is typed, across lines", () => {
  const b = buffer("abc\ndef\nghi")
  move(b, "right", false)
  move(b, "down", true)
  insert(b, "X")
  assert.deepEqual(b.lines, ["aXef", "ghi"])
  undo(b)
  assert.deepEqual(b.lines, ["abc", "def", "ghi"])
  selectAll(b)
  insert(b, "a\r\nb")
  assert.deepEqual(b.lines, ["a", "b"])
})

test("Tab indents to the next stop, and indents and outdents selected lines", () => {
  const b = buffer("ab\ncd\nef")
  move(b, "right", false)
  indent(b)
  assert.equal(b.lines[0], "a   b")
  edit(b, { line: 0, col: 0 }, { line: 0, col: 5 }, "ab")
  move(b, "top", false)
  move(b, "down", true)
  move(b, "end", true)
  indent(b)
  assert.deepEqual(b.lines, ["    ab", "    cd", "ef"])
  outdent(b)
  assert.deepEqual(b.lines, ["ab", "cd", "ef"])
})

test("a file indented with tabs gets tabs, and contents keeps CRLF and the last line break", () => {
  const b = createBuffer(["\tx", "y"], "\r\n", true, 0)
  move(b, "bottom", false)
  indent(b)
  assert.equal(contents(b), "\tx\r\ny\t\r\n")
})

test("up and down keep the column they aimed for over a short line", () => {
  const b = buffer("abcdef\nab\nabcdef")
  move(b, "end", false)
  move(b, "down", false)
  assert.deepEqual(b.cursor, { line: 1, col: 2 })
  move(b, "down", false)
  assert.deepEqual(b.cursor, { line: 2, col: 6 })
})

test("word moves and word deletes stop at word edges", () => {
  const b = buffer("const answer = 42")
  move(b, "end", false)
  remove(b, -1, true)
  assert.equal(b.lines[0], "const answer = ")
  move(b, "wordLeft", false)
  assert.equal(b.cursor.col, 13)
  move(b, "wordLeft", false)
  assert.equal(b.cursor.col, 6)
})

// ---------------------------------------------------------------------------------------------
// In the app

test("typing in the open file changes it, Ctrl+S saves it", async () => {
  const dir = folder({ "notes.txt": "first\r\nsecond\r\n" })
  const { app } = await start(dir)
  openFile(app, "notes.txt")
  app.type("[q] ")
  assert.match(app.screen().join("\n"), /1 +\[q\] first/)
  assert.match(app.screen()[0] ?? "", /notes\.txt ●/)
  assert.match(app.screen().at(-1) ?? "", /Ln 1\/2 · Col 5/)
  app.press("ctrl+s")
  assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "[q] first\r\nsecond\r\n")
  assert.doesNotMatch(app.screen()[0] ?? "", /●/)
})

test("Tab in the file indents instead of moving the focus", async () => {
  const dir = folder({ "a.txt": "x\n" })
  const { app } = await start(dir)
  openFile(app, "a.txt")
  app.press("tab")
  assert.ok(app.focused().startsWith("viewer"), app.focused())
  app.press("ctrl+s")
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "    x\n")
})

test("edits stay when another file opens, and quitting asks to save them", async () => {
  const dir = folder({ "a.txt": "alpha\n", "b.txt": "beta\n" })
  const { app, quitted } = await start(dir)
  openFile(app, "a.txt")
  app.type("1")
  openFile(app, "b.txt")
  openFile(app, "a.txt")
  assert.match(app.screen().join("\n"), /1alpha/)
  app.press("escape")
  assert.ok(app.focused().startsWith("files"))
  assert.ok(app.find("●"), "the explorer marks the edited file")
  app.press("q")
  assert.ok(!quitted())
  assert.match(app.screen().join("\n"), /Save before quitting\?/)
  app.press("escape")
  assert.ok(!quitted())
  app.press("ctrl+c")
  assert.match(app.screen().join("\n"), /Save before quitting\?/)
  app.press("enter")
  assert.ok(quitted())
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "1alpha\n")
})

test("quitting can throw edits away", async () => {
  const dir = folder({ "a.txt": "alpha\n" })
  const { app, quitted } = await start(dir)
  openFile(app, "a.txt")
  app.type("zzz")
  app.press("ctrl+q")
  app.press("d")
  assert.ok(quitted())
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "alpha\n")
})

test("a click puts the cursor in the text, and Shift+arrows select", async () => {
  const dir = folder({ "a.txt": "hello world\nsecond line\n" })
  const { app } = await start(dir)
  openFile(app, "a.txt")
  const at = app.find("second line")
  assert.ok(at)
  app.click(at.x + 7, at.y)
  assert.match(app.screen().at(-1) ?? "", /Ln 2\/2 · Col 8/)
  app.press("shift+end")
  assert.match(app.screen().at(-1) ?? "", /4 selected/)
  app.type("path")
  assert.match(app.screen().join("\n"), /second path/)
})

test("saving over a file changed on disk asks for a second Ctrl+S", async () => {
  const dir = folder({ "a.txt": "one\n" })
  const { app } = await start(dir)
  openFile(app, "a.txt")
  app.type("mine ")
  const file = join(dir, "a.txt")
  writeFileSync(file, "theirs\n")
  const later = new Date(Date.now() + 5000)
  // Make sure the time differs even on file systems with coarse times.
  const { utimesSync } = await import("node:fs")
  utimesSync(file, later, later)
  app.press("ctrl+s")
  assert.equal(readFileSync(file, "utf8"), "theirs\n")
  assert.match(app.screen().join("\n"), /changed on disk/)
  app.press("ctrl+s")
  assert.equal(readFileSync(file, "utf8"), "mine one\n")
})
