import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { defaultSettings, useSettings } from "../src/settings.ts"
import { createViewer, theme } from "../src/viewer.ts"

const viewers: { close: () => void }[] = []
/** Stops the viewers started so far, so none reloads a settings file a test is about to delete. */
function stopViewers() {
  for (const viewer of viewers.splice(0)) {
    viewer.close()
  }
}
after(stopViewers)

async function start(columns = 100, rows = 24, root = resolve(import.meta.dirname, ".."), warnings: string[] = []) {
  let quit = false
  const viewer = createViewer(
    root,
    () => {
      quit = true
    },
    warnings,
  )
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

/** The sidebar's rows, with the changes panel above the explorer blanked out. */
function sidebar(app: Awaited<ReturnType<typeof start>>["app"]) {
  const rows = app.screen().map((line) => line.slice(0, 24).trimEnd())
  // The changes panel, when there is one, ends at the line between it and the explorer.
  const end = rows.findIndex((line) => line.startsWith("──"))
  for (let row = 0; row <= end; row++) {
    rows[row] = ""
  }
  return rows
}

/** Moves the tree's highlight onto the row whose text includes `label`. */
function highlight(app: Awaited<ReturnType<typeof start>>["app"], label: string) {
  for (let i = 0; i < 40; i++) {
    const row = sidebar(app).findIndex((line) => line.includes(label))
    if (row >= 0 && app.cell(3, row).bg === "#2d4f67") {
      return
    }
    app.press("down")
  }
  throw new Error(`never reached ${label}`)
}

test("Enter on a folder opens it, Enter on a file focuses the viewer, Esc comes back", async () => {
  const { app } = await start(100, 48)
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
  // The wheel scrolls the view; the cursor stays on line 1.
  assert.doesNotMatch(app.screen()[2] ?? "", /│ +1  /)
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
  // In the file, ] is typed; from the explorer it steps.
  app.press("escape")
  app.press("]")
  assert.doesNotMatch(app.screen()[0] ?? "", /README/)
  app.press("q")
  assert.ok(quitted())
})

function fixture() {
  const outer = join(mkdtempSync(join(tmpdir(), "tui-code-")), "outer")
  mkdirSync(join(outer, "inner", "sub"), { recursive: true })
  writeFileSync(join(outer, "sibling.txt"), "next door\n")
  writeFileSync(join(outer, "inner", "a.txt"), "alpha\n")
  writeFileSync(join(outer, "inner", "sub", "deep.txt"), "deep down\n")
  return join(outer, "inner")
}

function explorer(app: Awaited<ReturnType<typeof start>>["app"]) {
  return sidebar(app)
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
  assert.match(app.screen()[0] ?? "", /a\.txt\s+inner/)
  assert.equal(app.cell(3, rows.indexOf(" ▾ inner")).bg, "#2d4f67")
  app.press(".")
  assert.match(explorer(app)[0] ?? "", /outer\/inner$/)
  app.press("backspace")
  await viewer.indexed()
  app.settle()
  app.press("ctrl+p")
  app.type("sibling")
  assert.ok(app.find("sibling.txt"), app.screen().join("\n"))
})

test("Enter on .. goes up, and . on a folder makes it the root again", async () => {
  const { app } = await start(100, 24, fixture())
  highlight(app, "..")
  app.press("enter")
  assert.match(explorer(app)[0] ?? "", /\/outer$/)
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

async function until(app: Awaited<ReturnType<typeof start>>["app"], ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) {
    await new Promise((done) => setTimeout(done, 20))
    app.settle()
  }
  assert.ok(ok(), app.screen().join("\n"))
}

test("files and folders added or removed outside the app show up in the explorer", async () => {
  const root = fixture()
  const { app, viewer } = await start(100, 24, root)
  highlight(app, "▸ sub")
  app.press("enter")
  assert.ok(explorer(app).includes("     deep.txt"))

  writeFileSync(join(root, "new.txt"), "fresh\n")
  mkdirSync(join(root, "made"))
  writeFileSync(join(root, "sub", "deeper.txt"), "deeper\n")
  await until(app, () => {
    const rows = explorer(app)
    return rows.includes("   new.txt") && rows.includes(" ▸ made") && rows.includes("     deeper.txt")
  })
  assert.ok(explorer(app).includes(" ▾ sub"))

  rmSync(join(root, "new.txt"))
  rmSync(join(root, "sub"), { recursive: true })
  await until(app, () => {
    const rows = explorer(app)
    return !rows.includes("   new.txt") && !rows.some((row) => row.includes("sub"))
  })
  viewer.close()
})

test("the open file shows its new contents when it changes on disk", async () => {
  const root = fixture()
  const { app, viewer } = await start(100, 24, root)
  highlight(app, "a.txt")
  assert.match(app.screen().join("\n"), /alpha/)
  writeFileSync(join(root, "a.txt"), "changed on disk\n")
  await until(app, () => app.screen().join("\n").includes("changed on disk"))
  viewer.close()
})

test("quick open finds a file added while the app runs", async () => {
  const root = fixture()
  const { app, viewer } = await start(100, 24, root)
  writeFileSync(join(root, "later.txt"), "later\n")
  await until(app, () => explorer(app).includes("   later.txt"))
  app.press("ctrl+p")
  await viewer.indexed()
  app.settle()
  app.type("later")
  assert.ok(app.find("later.txt"), app.screen().join("\n"))
  viewer.close()
})

test("a closed folder isn't watched, but shows what changed when it opens again", async () => {
  const root = fixture()
  const { app, viewer } = await start(100, 24, root)
  highlight(app, "▸ sub")
  app.press("enter")
  app.press("enter")
  assert.ok(explorer(app).includes(" ▸ sub"))
  writeFileSync(join(root, "sub", "while-closed.txt"), "hi\n")
  await new Promise((done) => setTimeout(done, 200))
  app.press("enter")
  assert.ok(explorer(app).includes("     while-closed.txt"), app.screen().join("\n"))
  viewer.close()
})

test("files and folders git ignores are dimmed, and follow .gitignore edits", async () => {
  const root = fixture()
  execFileSync("git", ["init", "-q"], { cwd: root })
  writeFileSync(join(root, ".gitignore"), "sub/\n*.log\n")
  writeFileSync(join(root, "debug.log"), "noise\n")
  const { app, viewer } = await start(100, 24, root)
  const color = (label: string) => {
    const row = explorer(app).findIndex((line) => line.endsWith(label))
    assert.ok(row >= 0, explorer(app).join("\n"))
    return app.cell(explorer(app)[row]?.indexOf(label) ?? 0, row).fg
  }
  assert.equal(color("debug.log"), "#75797f")
  // The focused row is drawn bright, ignored or not: move off the first row before reading it.
  highlight(app, ".gitignore")
  assert.equal(color("sub"), "#75797f")
  assert.equal(color("a.txt"), "#c5c9c7")
  highlight(app, "▸ sub")
  app.press("enter")
  assert.equal(color("deep.txt"), "#75797f")
  assert.equal(color("sub"), "#f2f1ef")
  app.press("up")

  writeFileSync(join(root, ".gitignore"), "*.log\n")
  await until(app, () => color("sub") === "#c5c9c7")
  assert.equal(color("debug.log"), "#75797f")
  viewer.close()
})

test("ignored files are dimmed inside a repo opened from the folder above it", async () => {
  const repo = fixture()
  execFileSync("git", ["init", "-q"], { cwd: repo })
  writeFileSync(join(repo, ".gitignore"), "sub/\n")
  const { app, viewer } = await start(100, 24, dirname(repo))
  highlight(app, "▸ inner")
  app.press("enter")
  app.press("up")
  const row = explorer(app).findIndex((line) => line.endsWith("▸ sub"))
  assert.ok(row >= 0, explorer(app).join("\n"))
  assert.equal(app.cell(explorer(app)[row]?.indexOf("sub") ?? 0, row).fg, "#75797f")
  viewer.close()
})

test("typing a name in the explorer moves to it, and q . [ ] still work once you stop", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tui-code-"))
  mkdirSync(join(folder, "assets"))
  for (const name of ["apple.txt", "apricot.txt", "banana.txt", "quince.txt"]) {
    writeFileSync(join(folder, name), `${name}\n`)
  }
  const { app, quitted } = await start(100, 24, folder)
  const current = () => {
    const rows = explorer(app)
    return rows.find((_, y) => y > 0 && app.cell(3, y).bg === "#2d4f67")?.trim()
  }
  app.type("apr")
  assert.equal(current(), "apricot.txt")
  assert.match(app.screen()[0] ?? "", /apricot\.txt/)
  app.type("a")
  assert.equal(current(), "▸ assets", "a typed again starts over with the next name")
  app.type("q")
  assert.equal(current(), "quince.txt", "q in the middle of typing searches")
  assert.ok(!quitted())
  await new Promise((done) => setTimeout(done, 600))
  app.type("b")
  assert.equal(current(), "banana.txt", "after a pause, typing starts a new name")
  await new Promise((done) => setTimeout(done, 600))
  app.press("q")
  assert.ok(quitted(), "q on its own still quits")
})

test("Left on a top-level row moves to .. without going up", async () => {
  const { app } = await start(100, 24, fixture())
  const current = () => explorer(app).find((_, y) => y > 0 && app.cell(3, y).bg === "#2d4f67")?.trim()
  highlight(app, "▸ sub")
  app.press("right")
  highlight(app, "deep.txt")
  app.press("left")
  assert.equal(current(), "▾ sub", "Left from a nested file goes to its folder")
  app.press("left")
  assert.equal(current(), "▸ sub", "then folds it")
  app.press("left")
  assert.equal(current(), "..")
  app.press("left")
  assert.equal(current(), "..")
  assert.match(explorer(app)[0] ?? "", /outer\/inner$/, "the root stays where it was")
})

test("an empty folder opens and closes like any other, showing nothing inside", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tui-code-"))
  mkdirSync(join(folder, "empty"))
  mkdirSync(join(folder, "full"))
  writeFileSync(join(folder, "full", "in.txt"), "in\n")
  const { app } = await start(100, 24, folder)
  const current = () => explorer(app).find((_, y) => y > 0 && app.cell(3, y).bg === "#2d4f67")?.trim()
  highlight(app, "▸ empty")
  app.press("right")
  assert.equal(current(), "▾ empty")
  assert.ok(explorer(app).includes(" ▸ full"), "nothing is drawn under it")
  app.press("right")
  assert.equal(current(), "▾ empty", "Right again has nowhere to go")
  app.press("left")
  assert.equal(current(), "▸ empty", "Left closes it rather than leaving it")
  app.press("enter")
  assert.equal(current(), "▾ empty")
  app.press("enter")
  assert.equal(current(), "▸ empty")
  app.press("left")
  assert.equal(current(), "..")
})

test("Right on .. goes back to the row Left came from", async () => {
  const { app } = await start(100, 24, fixture())
  const current = () => explorer(app).find((_, y) => y > 0 && app.cell(3, y).bg === "#2d4f67")?.trim()
  highlight(app, "a.txt")
  app.press("left")
  assert.equal(current(), "..")
  app.press("right")
  assert.equal(current(), "a.txt")
  highlight(app, "▸ sub")
  app.press("left")
  app.press("right")
  assert.equal(current(), "▸ sub", "back on the folder, still closed")
  assert.match(explorer(app)[0] ?? "", /outer\/inner$/)
})

test("a settings warning shows in the status bar until a key is pressed", async () => {
  const { app } = await start(100, 24, undefined, ['Unknown setting "colour" (in settings.json)'])
  assert.match(app.screen().at(-1) as string, /Unknown setting "colour"/)
  app.press("down")
  assert.doesNotMatch(app.screen().at(-1) as string, /colour/)
  assert.match(app.screen().at(-1) as string, /expand/)
})

test("> in quick open runs commands, and Open Settings opens the settings file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-settings-"))
  const file = join(dir, "settings.json")
  process.env.TUI_CODE_SETTINGS = file
  try {
    const { app } = await start()
    app.press("ctrl+p")
    app.type(">set")
    assert.ok(app.find("Open Settings"), app.screen().join("\n"))
    app.press("enter")
    app.settle()
    assert.ok(app.focused().startsWith("viewer"), app.focused())
    assert.match(app.screen().join("\n"), /No settings yet/)
    assert.match(app.screen().join("\n"), /tui-code/, "the explorer still shows the repo")

    writeFileSync(file, `{\n  // two columns\n  "editor.tabSize": 2,\n}\n`)
    app.press("escape")
    app.press("ctrl+,")
    app.settle()
    assert.match(app.screen().join("\n"), /"editor\.tabSize": 2/, "Ctrl+, opens it too")
    assert.ok(app.focused().startsWith("viewer"), app.focused())
  } finally {
    delete process.env.TUI_CODE_SETTINGS
    stopViewers()
    rmSync(dir, { recursive: true })
  }
})

test("quick open says when no command matches, and Escape leaves it", async () => {
  const { app } = await start()
  app.press("ctrl+p")
  app.type(">zzz")
  assert.match(app.screen().join("\n"), /No matching commands/)
  app.press("enter")
  app.settle()
  assert.doesNotMatch(app.screen().join("\n"), /No matching commands/)
  assert.ok(app.focused().startsWith("files"), app.focused())
})

test(", is no longer a shortcut: the explorer types it like any other character", async () => {
  const { app } = await start()
  app.press(",")
  app.settle()
  assert.ok(app.focused().startsWith("files"), app.focused())
  assert.doesNotMatch(app.screen().join("\n"), /settings\.json/)
})

test("saving the settings file applies it at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-live-"))
  const repo = join(dir, "repo")
  mkdirSync(join(repo, "secret"), { recursive: true })
  writeFileSync(join(repo, "tabbed.txt"), "\tx\n")
  const file = join(dir, "settings.json")
  process.env.TUI_CODE_SETTINGS = file
  const settle = async (app: { settle: () => void }) => {
    await new Promise((done) => setTimeout(done, 700))
    app.settle()
  }
  try {
    const { app } = await start(100, 24, repo)
    app.press("down")
    app.press("enter")
    app.settle()
    assert.match(app.screen().join("\n"), /secret/)
    assert.match(app.screen().join("\n"), /1 {6}x/, "a tab is 4 columns by default")

    writeFileSync(file, `{ "editor.tabSize": 2, "files.exclude": { "secret": true } }`)
    await settle(app)
    assert.doesNotMatch(app.screen().join("\n"), /secret/)
    assert.match(app.screen().join("\n"), /1 {4}x/, "and 2 once saved")

    writeFileSync(file, `{ "editor.tabSize": 2, "files.exclude": { "secret": true }, "workbench.colors": { "editor": "#102030" } }`)
    await settle(app)
    const line = app.find("1    x")
    assert.ok(line)
    assert.equal(app.cell(line.x, line.y).bg, "#102030", "colors change too")

    writeFileSync(file, `{ "editor.tabSize": 99 }`)
    await settle(app)
    assert.match(app.screen().join("\n"), /secret/, "removing a name shows it again")
    assert.match(app.screen().at(-1) as string, /"editor\.tabSize" should be/)
  } finally {
    delete process.env.TUI_CODE_SETTINGS
    useSettings(defaultSettings())
    stopViewers()
    rmSync(dir, { recursive: true })
  }
})

/** What the terminal sends for the left button at a cell: pressed, dragged there, or let go. */
function mouse(action: "press" | "drag" | "release", x: number, y: number) {
  const code = action === "drag" ? 32 : 0
  return `\x1b[<${code};${x + 1};${y + 1}${action === "release" ? "m" : "M"}`
}

/** The column of the border between the explorer and the file, on the given row. */
function border(app: { screen: () => string[] }, y = 5) {
  return Array.from(app.screen()[y] ?? "").indexOf("│")
}

test("dragging the border resizes the explorer and saves its width to the settings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-resize-"))
  const file = join(dir, "settings.json")
  writeFileSync(file, `{\n  // mine\n  "editor.tabSize": 4,\n}\n`)
  process.env.TUI_CODE_SETTINGS = file
  try {
    const { app } = await start()
    assert.equal(border(app), 24, "about a fifth of the screen to begin with")
    app.input(mouse("press", 24, 5))
    // Across the file and back over the explorer: neither takes the drag.
    app.input(mouse("drag", 60, 8))
    app.input(mouse("drag", 35, 3))
    assert.equal(border(app), 35)
    assert.equal(readFileSync(file, "utf8"), `{\n  // mine\n  "editor.tabSize": 4,\n}\n`, "saved only when let go")
    app.input(mouse("release", 35, 3))
    assert.equal(border(app), 35)
    assert.equal(
      readFileSync(file, "utf8"),
      `{\n  // mine\n  "editor.tabSize": 4,\n  "workbench.sideBar.width": 35\n}\n`,
    )

    // It never squeezes the file below 20 columns, or the explorer below 12.
    app.input(mouse("press", 35, 5))
    app.input(mouse("drag", 99, 5))
    assert.equal(border(app), 80)
    app.input(mouse("drag", 0, 5))
    assert.equal(border(app), 12)
    app.input(mouse("release", 0, 5))
    assert.match(readFileSync(file, "utf8"), /"workbench\.sideBar\.width": 12\n/)

    // A click on the border alone changes nothing.
    app.input(mouse("press", 12, 5) + mouse("release", 12, 5))
    assert.equal(border(app), 12)
  } finally {
    delete process.env.TUI_CODE_SETTINGS
    useSettings(defaultSettings())
    stopViewers()
    rmSync(dir, { recursive: true })
  }
})

/** The row of the line between the changes panel and the explorer. */
function rule(app: { screen: () => string[] }) {
  return app.screen().findIndex((line) => line.startsWith("──"))
}

test("dragging the line under the changes resizes them, and a double-click resets it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-changes-"))
  const file = join(dir, "settings.json")
  writeFileSync(file, `{\n  "editor.tabSize": 4\n}\n`)
  process.env.TUI_CODE_SETTINGS = file
  const root = fixture()
  execFileSync("git", ["init", "-q"], { cwd: root })
  try {
    const { app } = await start(100, 24, root)
    const fitted = rule(app)
    assert.ok(fitted > 0, app.screen().join("\n"))

    // Over the file and back: the drag stays with the line.
    app.input(mouse("press", 5, fitted))
    app.input(mouse("drag", 60, 15))
    app.input(mouse("drag", 5, 12))
    assert.equal(rule(app), 12)
    assert.equal(readFileSync(file, "utf8"), `{\n  "editor.tabSize": 4\n}\n`, "saved only when let go")
    app.input(mouse("release", 5, 12))
    assert.equal(rule(app), 12)
    assert.equal(readFileSync(file, "utf8"), `{\n  "editor.tabSize": 4,\n  "workbench.changes.height": 12\n}\n`)

    // The explorer keeps its heading and two rows, and the changes their heading and one.
    app.input(mouse("press", 5, 12))
    app.input(mouse("drag", 5, 22))
    assert.equal(rule(app), 19)
    app.input(mouse("drag", 5, 0))
    assert.equal(rule(app), 2)
    app.input(mouse("release", 5, 0))
    assert.match(readFileSync(file, "utf8"), /"workbench\.changes\.height": 2\n/)

    const click = mouse("press", 5, 2) + mouse("release", 5, 2)
    app.input(click + click)
    assert.equal(rule(app), fitted, "fits the changes again")
    assert.equal(readFileSync(file, "utf8"), `{\n  "editor.tabSize": 4\n}\n`)
  } finally {
    delete process.env.TUI_CODE_SETTINGS
    useSettings(defaultSettings())
    stopViewers()
    rmSync(dir, { recursive: true })
  }
})

test("the width from the settings is used, but leaves the file room", async () => {
  try {
    useSettings({ ...defaultSettings(), sideBarWidth: 40 })
    const { app } = await start(100)
    assert.equal(border(app), 40)
    app.resize(50, 24)
    app.settle()
    assert.equal(border(app), 30)
  } finally {
    useSettings(defaultSettings())
  }
})

test("double-clicking the border resets the width and takes it out of the settings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-reset-"))
  const file = join(dir, "settings.json")
  writeFileSync(file, `{\n  "editor.tabSize": 4,\n  "workbench.sideBar.width": 40, // mine\n}\n`)
  process.env.TUI_CODE_SETTINGS = file
  const click = (x: number) => mouse("press", x, 5) + mouse("release", x, 5)
  try {
    useSettings({ ...defaultSettings(), sideBarWidth: 40 })
    const { app } = await start()
    assert.equal(border(app), 40)

    // Two clicks far apart are not a double-click.
    app.input(click(40))
    await new Promise((done) => setTimeout(done, 450))
    app.input(click(40))
    assert.equal(border(app), 40)

    app.input(click(40))
    assert.equal(border(app), 24, "back to about a fifth of the screen")
    assert.equal(readFileSync(file, "utf8"), `{\n  "editor.tabSize": 4\n}\n`)

    // A drag and then a quick click isn't one either.
    app.input(mouse("press", 24, 5) + mouse("drag", 30, 5) + mouse("release", 30, 5))
    app.input(click(30))
    assert.equal(border(app), 30)
  } finally {
    delete process.env.TUI_CODE_SETTINGS
    useSettings(defaultSettings())
    stopViewers()
    rmSync(dir, { recursive: true })
  }
})
