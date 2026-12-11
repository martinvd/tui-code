import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { createWrapped, rowOf, rowStart, wrapLine } from "../src/columns.ts"
import { createViewer, theme } from "../src/viewer.ts"

const cleanup: (() => void)[] = []
after(() => {
  for (const each of cleanup.splice(0)) {
    each()
  }
})

function folder(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-wrap-"))
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body)
  }
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function start(root: string, columns = 100, rows = 20) {
  const viewer = createViewer(root, () => {})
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
  return app
}

type App = Awaited<ReturnType<typeof start>>

function openFile(app: App, name: string) {
  app.press("ctrl+p")
  app.type(name)
  app.press("enter")
  assert.ok(app.focused().startsWith("viewer"), app.focused())
}

/** A wheel report as the terminal sends it: 66 and 67 are sideways, and 4 more is with Shift. */
function wheel(app: App, code: number, x: number, y: number) {
  app.input(`\x1b[<${code};${x + 1};${y + 1}M`)
}

function status(app: App) {
  return app.screen().at(-1) ?? ""
}

// ---------------------------------------------------------------------------------------------
// Where lines break

function rows(line: string, width: number) {
  const wrapped = wrapLine(line, width, createWrapped())
  const out: string[] = []
  for (let row = 0; row < wrapped.count; row++) {
    out.push(line.slice(rowStart(wrapped, width, row), row + 1 < wrapped.count ? rowStart(wrapped, width, row + 1) : line.length))
  }
  return out
}

test("lines break after spaces, and inside a word only when it's wider than the row", () => {
  assert.deepEqual(rows("short", 10), ["short"])
  assert.deepEqual(rows("hello there world", 10), ["hello ", "there ", "world"])
  assert.deepEqual(rows("abcdefghijklmnop", 5), ["abcde", "fghij", "klmno", "p"])
  assert.deepEqual(rows("a bcdefghijkl", 5), ["a ", "bcdef", "ghijk", "l"])
  // Spaces past the edge stay on their row.
  assert.deepEqual(rows("abcde    fg", 5), ["abcde    ", "fg"])
  assert.deepEqual(rows("", 5), [""])
})

test("a column is found on its row, and tabs and wide characters count their width", () => {
  const wrapped = wrapLine("\tab cd", 4, createWrapped())
  // The tab takes four columns, so "ab " starts the second row, and "cd" the third.
  assert.deepEqual(wrapped.starts, [0, 4, 7])
  assert.equal(rowOf(wrapped, 4, 3), 0)
  assert.equal(rowOf(wrapped, 4, 4), 1)
  const wide = wrapLine("日本語です", 4, createWrapped())
  assert.deepEqual(wide.starts, [0, 4, 8])
})

test("a very long line breaks every row's width without being walked", () => {
  const line = "x".repeat(10000)
  const wrapped = wrapLine(line, 80, createWrapped())
  assert.equal(wrapped.count, 125)
  assert.equal(rowStart(wrapped, 80, 3), 240)
  assert.equal(rowOf(wrapped, 80, 9999), 124)
})

// ---------------------------------------------------------------------------------------------
// In the viewer

const LONG = `${Array.from({ length: 40 }, (_, at) => `word${at}`).join(" ")}\nsecond`

test("the wheel sideways, or with Shift, pans a file that doesn't wrap", async () => {
  const dir = folder({ "a.txt": `${"0123456789".repeat(30)}\nend\n` })
  const app = await start(dir)
  openFile(app, "a.txt")
  app.press("escape")
  const at = app.find("0123456789")
  assert.ok(at)
  const first = () => app.cell(at.x, at.y).text
  wheel(app, 67, at.x + 5, at.y)
  assert.equal(first(), "4")
  wheel(app, 69, at.x + 5, at.y)
  assert.equal(first(), "8")
  wheel(app, 66, at.x + 5, at.y)
  wheel(app, 68, at.x + 5, at.y)
  assert.equal(first(), "0")
})

test("Alt+Z wraps long lines, numbering only their first row, and turns it off again", async () => {
  const dir = folder({ "a.txt": LONG })
  const app = await start(dir)
  openFile(app, "a.txt")
  assert.equal(app.find("word39"), null, "the end of the line is off the right edge")
  app.press("alt+z")
  const end = app.find("word39")
  assert.ok(end, app.screen().join("\n"))
  const first = app.find("word0 ")
  assert.ok(first && end.y > first.y)
  const second = app.find("second")
  assert.ok(second && second.y === end.y + 1)
  // The continuation row has no number; the next line is numbered 2.
  const screen = app.screen()
  assert.match(screen[end.y] ?? "", /│\s+word/)
  assert.match(screen[second.y] ?? "", /2 +second/)
  app.press("alt+z")
  assert.equal(app.find("word39"), null)
})

test("while lines wrap, up and down move a row at a time, and a click lands on its row", async () => {
  const dir = folder({ "a.txt": LONG })
  const app = await start(dir)
  openFile(app, "a.txt")
  app.press("alt+z")
  assert.match(status(app), /Ln 1\/2 · Col 1$/)
  app.press("down")
  const line = status(app)
  assert.match(line, /Ln 1\/2/, "still on the first line, a row down")
  assert.doesNotMatch(line, /Col 1$/)
  let presses = 1
  while (!/Ln 2\/2/.test(status(app)) && presses < 10) {
    app.press("down")
    presses++
  }
  assert.ok(presses > 2 && presses < 10, `${presses} rows`)
  app.press("up")
  assert.match(status(app), /Ln 1\/2/)
  const word = app.find("word39")
  assert.ok(word)
  app.click(word.x, word.y)
  const col = LONG.indexOf("word39") + 1
  assert.match(status(app), new RegExp(`Ln 1/2 · Col ${col}$`))
  app.type("!")
  assert.ok(app.find("!word39"))
})

test("a single tall line scrolls by rows with the wheel and the keys", async () => {
  const words = Array.from({ length: 2000 }, (_, at) => `w${at}`).join(" ")
  const dir = folder({ "a.txt": words })
  const app = await start(dir)
  openFile(app, "a.txt")
  app.press("alt+z")
  app.press("escape")
  assert.ok(app.find("w0 "))
  const top = app.find("w0 ")
  assert.ok(top)
  wheel(app, 65, top.x, top.y)
  assert.equal(app.find("w0 "), null, "the wheel scrolled within the line")
  wheel(app, 64, top.x, top.y)
  assert.ok(app.find("w0 "))
  // The end key, then the last word is on screen.
  app.click(top.x, top.y)
  app.press("ctrl+end")
  assert.ok(app.find("w1999"))
  app.press("ctrl+home")
  assert.ok(app.find("w0 "))
})

test("Toggle Word Wrap in quick open wraps too", async () => {
  const dir = folder({ "a.txt": LONG })
  const app = await start(dir)
  openFile(app, "a.txt")
  app.press("ctrl+p")
  app.type(">wrap")
  app.press("enter")
  assert.ok(app.find("word39"))
})

test("wrapping a 16 MB line keeps typing and scrolling fast", async () => {
  const big = "abc ".repeat(4 * 1024 * 1024)
  const dir = folder({ "big.txt": big })
  const app = await start(dir)
  openFile(app, "big.txt")
  app.press("alt+z")
  app.press("ctrl+end")
  const started = performance.now()
  for (let at = 0; at < 20; at++) {
    app.type("x")
    app.press("up")
    app.press("pageup")
  }
  const each = (performance.now() - started) / 60
  assert.ok(each < 20, `${each.toFixed(1)} ms a key`)
})
