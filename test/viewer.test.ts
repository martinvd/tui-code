import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { createViewer, theme } from "../src/viewer.ts"

async function start(columns = 100, rows = 24, root = resolve(import.meta.dirname, "..")) {
  let quit = false
  const viewer = createViewer(root, () => {
    quit = true
  })
  const app = createTestApp({ columns, rows, view: viewer.view, theme, mouse: { motion: false } })
  viewer.attach(app)
  await viewer.indexed()
  app.settle()
  return { app, viewer, quitted: () => quit }
}

test("the explorer lists the folder, folders first", async () => {
  const { app } = await start()
  const screen = app.screen().join("\n")
  assert.match(screen, /tui-code/)
  assert.ok(app.find("▸ src"))
  assert.ok(app.find("app.ts"))
  assert.ok((app.find("▸ src")?.y ?? 99) < (app.find("app.ts")?.y ?? 0))
})

test("moving onto a file previews it with line numbers", async () => {
  const { app } = await start()
  const target = app.find("app.ts")
  assert.ok(target)
  // Move the highlight down to app.ts.
  for (let i = 0; i < 30 && !app.screen().some((line) => line.includes("createViewer(root")); i++) {
    app.press("down")
  }
  const screen = app.screen().join("\n")
  assert.match(screen, /1  import \{ resolve \} from "node:path"/)
  assert.match(screen, /Ln 1\//)
})

/** Moves the tree's highlight onto the row whose text includes `label`. */
function highlight(app: Awaited<ReturnType<typeof start>>["app"], label: string) {
  for (let i = 0; i < 40; i++) {
    const row = app.screen().findIndex((line) => line.slice(0, 24).includes(label))
    if (row >= 0 && app.cell(3, row).bg === "#04395e") {
      return
    }
    app.press("down")
  }
  throw new Error(`never reached ${label}`)
}

test("Enter on a folder opens it, Enter on a file focuses the viewer, Esc comes back", async () => {
  const { app } = await start()
  highlight(app, "▸ src")
  app.press("enter")
  assert.ok(app.find("▾ src"))
  assert.ok(app.find("viewer.ts"))
  highlight(app, "viewer.ts")
  app.press("enter")
  assert.ok(app.focused().startsWith("viewer"), app.focused())
  assert.match(app.screen()[0] ?? "", /viewer\.ts\s+src/)
  app.press("escape")
  assert.ok(app.focused().startsWith("files"))
})

test("the viewer scrolls and remembers where each file was", async () => {
  const { app } = await start(100, 20)
  app.press("ctrl+p")
  app.type("viewer.ts")
  app.press("enter")
  app.press("pagedown")
  app.press("pagedown")
  const at = app.screen().at(-1)?.match(/Ln (\d+)\//)?.[1]
  assert.ok(Number(at) > 20, app.screen().at(-1))
  app.press("ctrl+p")
  app.type("app.ts")
  app.press("enter")
  assert.match(app.screen().at(-1) ?? "", /Ln 1\//)
  app.press("ctrl+p")
  app.type("viewer.ts")
  app.press("enter")
  assert.match(app.screen().at(-1) ?? "", new RegExp(`Ln ${at}/`))
})

test("a click opens a file and the wheel scrolls it", async () => {
  const { app } = await start()
  const target = app.find("package.json")
  assert.ok(target)
  app.click(target.x, target.y)
  assert.match(app.screen()[0] ?? "", /package\.json/)
  app.press("ctrl+p")
  app.type("src/viewer.ts")
  app.press("enter")
  app.wheel(60, 10, "down")
  assert.doesNotMatch(app.screen().at(-1) ?? "", /Ln 1\//)
})

test("quick open finds and opens a file", async () => {
  const { app } = await start()
  app.press("ctrl+p")
  app.type("fuzzy")
  assert.ok(app.find("fuzzy.ts"), app.screen().join("\n"))
  app.press("enter")
  const screen = app.screen().join("\n")
  assert.match(screen, /export function fuzzyScore/)
  assert.ok(app.focused().startsWith("viewer"), app.focused())
  // The tree revealed it.
  assert.ok(app.find("▾ src"), screen)
  // Scroll and pan.
  app.press("pagedown")
  assert.match(app.screen().join("\n"), /Ln \d+\/\d+/)
  app.press("escape")
  assert.ok(app.focused().startsWith("files"))
  app.press("q")
})

test("] steps to the next file and q quits", async () => {
  const { app, quitted } = await start()
  app.press("ctrl+p")
  app.type("q")
  assert.ok(!quitted(), "typing q in the search box must not quit")
  app.press("backspace")
  app.type("README")
  app.press("enter")
  app.press("]")
  assert.doesNotMatch(app.screen()[0] ?? "", /README/)
  app.press("q")
  assert.ok(quitted())
})

/** outer/{sibling.txt, inner/{a.txt, sub/deep.txt}}, started in `inner`. */
function fixture() {
  const outer = join(mkdtempSync(join(tmpdir(), "tui-code-")), "outer")
  mkdirSync(join(outer, "inner", "sub"), { recursive: true })
  writeFileSync(join(outer, "sibling.txt"), "next door\n")
  writeFileSync(join(outer, "inner", "a.txt"), "alpha\n")
  writeFileSync(join(outer, "inner", "sub", "deep.txt"), "deep down\n")
  return join(outer, "inner")
}

/** The explorer's rows, as text. */
function explorer(app: Awaited<ReturnType<typeof start>>["app"]) {
  return app.screen().map((line) => line.slice(0, 24).trimEnd())
}

test("Backspace goes up a folder and keeps your place", async () => {
  const { app, viewer } = await start(100, 24, fixture())
  assert.match(explorer(app)[0] ?? "", /outer\/inner$/)
  assert.equal(explorer(app)[1], "   ..")
  highlight(app, "a.txt")
  app.press("backspace")
  await viewer.indexed()
  app.settle()
  const rows = explorer(app)
  assert.match(rows[0] ?? "", /\/outer$/)
  assert.ok(rows.includes(" ▾ inner"), rows.join("\n"))
  assert.ok(rows.includes("     a.txt"), rows.join("\n"))
  assert.ok(rows.includes("   sibling.txt"), rows.join("\n"))
  // The open file stayed open, and the folder you came from is highlighted.
  assert.match(app.screen()[0] ?? "", /a\.txt\s+inner/)
  assert.equal(app.cell(3, rows.indexOf(" ▾ inner")).bg, "#04395e")
  // So . goes straight back.
  app.press(".")
  assert.match(explorer(app)[0] ?? "", /outer\/inner$/)
  app.press("backspace")
  await viewer.indexed()
  app.settle()
  // Quick open now searches the parent.
  app.press("ctrl+p")
  app.type("sibling")
  assert.ok(app.find("sibling.txt"), app.screen().join("\n"))
})

test("Enter on .. goes up, and . on a folder makes it the root again", async () => {
  const { app } = await start(100, 24, fixture())
  highlight(app, "..")
  app.press("enter")
  assert.match(explorer(app)[0] ?? "", /\/outer$/)
  // The folder you came from is highlighted, so . takes you straight back.
  app.press(".")
  const rows = explorer(app)
  assert.match(rows[0] ?? "", /outer\/inner$/)
  assert.ok(!rows.some((row) => row.includes("sibling.txt")), rows.join("\n"))
  assert.ok(rows.includes(" ▸ sub"), rows.join("\n"))
})

test(". on a folder narrows the root, and the open file stays open", async () => {
  const { app, viewer } = await start(100, 24, fixture())
  highlight(app, "a.txt")
  highlight(app, "▸ sub")
  app.press(".")
  await viewer.indexed()
  app.settle()
  const rows = explorer(app)
  assert.match(rows[0] ?? "", /inner\/sub$/)
  assert.deepEqual(rows.slice(1, 3), ["   ..", "   deep.txt"])
  assert.match(app.screen().join("\n"), /alpha/)
  app.press("ctrl+p")
  app.type("a.txt")
  assert.ok(app.find("No matching files"), app.screen().join("\n"))
})
