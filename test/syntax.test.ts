import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp, widthOf } from "tui"
import { createBuffer, insert, moveTo, newline, remove, undo } from "../src/buffer.ts"
import { settings } from "../src/settings.ts"
import {
  advance,
  COMMENT,
  CONSTANT,
  createSpans,
  createSyntax,
  FUNCTION,
  KEYWORD,
  languageOf,
  lex,
  MAX_LINE,
  NUMBER,
  OPERATOR,
  PROPERTY,
  STRING,
  TYPE,
} from "../src/syntax.ts"
import { createViewer, theme } from "../src/viewer.ts"

const NAMES = ["plain", "comment", "keyword", "string", "number", "function", "type", "constant", "property", "operator"]

/** Each line's colored pieces as `kind:text`, lexing from the first line's start. */
/** Row `index` of what `pieces` gives, which must be there. */
function row(rows: string[][], index: number): string[] {
  const found = rows[index]
  if (!found) {
    throw new Error(`no row ${index}`)
  }
  return found
}

function pieces(path: string, source: string): string[][] {
  const lang = languageOf(path)
  assert.ok(lang, path)
  const spans = createSpans()
  let state = 0
  return source.split("\n").map((line) => {
    const next = lex(lang, line, state, spans)
    state = next
    const found: string[] = []
    for (let span = 0; span < spans.count; span++) {
      const [start, end, kind] = [spans.data[span * 3], spans.data[span * 3 + 1], spans.data[span * 3 + 2]] as number[]
      found.push(`${NAMES[kind]}:${line.slice(start, end)}`)
    }
    return found
  })
}

function kindOf(path: string, source: string, piece: string) {
  for (const line of pieces(path, source)) {
    for (const each of line) {
      const at = each.indexOf(":")
      if (each.slice(at + 1) === piece) {
        return each.slice(0, at)
      }
    }
  }
  return "plain"
}

test("TypeScript: keywords, strings, numbers, comments, calls and types", () => {
  const source = 'export const answer: Answer = compute(42, "yes") // note'
  assert.deepEqual(row(pieces("a.ts", source), 0), [
    "keyword:export",
    "keyword:const",
    "type:Answer",
    "operator:=",
    "function:compute",
    "number:42",
    'string:"yes"',
    "comment:// note",
  ])
})

test("TypeScript: soft keywords name values too", () => {
  const source = 'import { type A, from } from "x"\nconst from = range(from, to)'
  const lines = pieces("a.ts", source)
  assert.deepEqual(row(lines, 0), ["keyword:import", "keyword:type", "type:A", "keyword:from", 'string:"x"'])
  assert.deepEqual(row(lines, 1), ["keyword:const", "operator:=", "function:range"])
})

test("TypeScript: a regex where a value can't be, a division where it can", () => {
  assert.equal(kindOf("a.ts", "const re = /a\\/b[/]/g", "/a\\/b[/]/g"), "string")
  assert.equal(kindOf("a.ts", "return /x/.test(s)", "/x/"), "string")
  assert.deepEqual(row(pieces("a.ts", "half = total / 2 / count"), 0), ["operator:=", "operator:/", "number:2", "operator:/"])
})

test("TypeScript: template strings span lines and hold expressions, nested ones too", () => {
  const lines = pieces("a.ts", "const s = `a ${b + `c ${d}`} e\nf ${g} h` + 1")
  assert.deepEqual(row(lines, 0).slice(2), ["string:`a ", "operator:${", "operator:+", "string:`c ", "operator:${", "operator:}", "string:`", "operator:}", "string: e"])
  assert.deepEqual(row(lines, 1), ["string:f ", "operator:${", "operator:}", "string: h`", "operator:+", "number:1"])
})

test("block comments carry over lines and end where they close", () => {
  const lines = pieces("a.c", "int a; /* one\ntwo\nthree */ int b;")
  assert.deepEqual(row(lines, 1), ["comment:two"])
  assert.deepEqual(row(lines, 2), ["comment:three */", "type:int"])
})

test("Python: triple-quoted strings, string prefixes, decorators and declarations", () => {
  const lines = pieces("a.py", '@cache\nclass A(Base):\n    """doc\n    more"""\n    x = f"{y}" # c')
  assert.deepEqual(row(lines, 0), ["function:@cache"])
  assert.deepEqual(row(lines, 1), ["keyword:class", "type:A", "type:Base"])
  assert.deepEqual(row(lines, 3), ['string:    more"""'])
  assert.deepEqual(row(lines, 4), ["operator:=", 'string:f"{y}"', "comment:# c"])
})

test("keys in JSON, YAML, TOML and CSS", () => {
  assert.deepEqual(row(pieces("a.json", '{"name": "x", "n": [1, true]}'), 0), ['property:"name"', 'string:"x"', 'property:"n"', "number:1", "constant:true"])
  assert.deepEqual(row(pieces("a.yaml", "- name: x # c\n  on: true\n  url: http://a"), 0), ["operator:-", "property:name", "comment:# c"])
  assert.equal(kindOf("a.yaml", "url: http://a", "http"), "plain")
  assert.deepEqual(row(pieces("a.toml", '[tool]\nname = "x"'), 1), ["property:name", "operator:=", 'string:"x"'])
  assert.equal(kindOf("a.toml", "[tool]", "[tool]"), "type")
  assert.deepEqual(row(pieces("a.css", "a:hover { color: #fff !important; }"), 0), ["property:color", "constant:#fff", "keyword:!important"])
})

test("Rust lifetimes and macros, Go raw strings, shell variables", () => {
  assert.deepEqual(row(pieces("a.rs", "fn f<'a>(x: &'a str) { println!(\"{}\", 'c') }"), 0), [
    "keyword:fn",
    "function:f",
    "operator:<",
    "type:'a",
    "operator:>",
    "operator:&",
    "type:'a",
    "type:str",
    "function:println",
    "operator:!",
    'string:"{}"',
    "string:'c'",
  ])
  assert.deepEqual(row(pieces("a.go", "x := `one\ntwo` + 1"), 1), ["string:two`", "operator:+", "number:1"])
  assert.deepEqual(row(pieces("a.sh", 'echo "$HOME" $PATH # c\nx#y'), 0), ['string:"$HOME"', "constant:$PATH", "comment:# c"])
  assert.deepEqual(row(pieces("a.sh", "x#y"), 0), [])
})

test("HTML tags and Markdown", () => {
  assert.deepEqual(row(pieces("a.html", '<a href="x">&amp; <!-- c --></a>'), 0), ["keyword:a", "property:href", 'string:"x"', "constant:&amp;", "comment:<!-- c -->", "keyword:a"])
  const md = pieces("a.md", "# Title\n- see `code` and [link](url)\n```\nconst x = 1\n```\ntext")
  assert.deepEqual(row(md, 0), ["keyword:# Title"])
  assert.deepEqual(row(md, 1), ["operator:-", "string:`code`", "function:[link]", "comment:(url)"])
  assert.deepEqual(row(md, 3), ["string:const x = 1"])
  assert.deepEqual(row(md, 5), [])
})

test("files of other kinds stay plain", () => {
  assert.equal(languageOf("notes.txt"), null)
  assert.equal(languageOf("LICENSE"), null)
  assert.equal(languageOf("x.constructor"), null)
  assert.equal(languageOf("toString"), null)
  assert.equal(languageOf("Dockerfile")?.name, "docker")
  assert.equal(languageOf("src/App.TSX")?.name, "typescript")
})

test("a line longer than the limit is left plain and passes its state on", () => {
  const lang = languageOf("a.ts")
  assert.ok(lang)
  const spans = createSpans()
  const long = `"${"x".repeat(MAX_LINE)}`
  assert.equal(lex(lang, long, 1, spans), 1)
  assert.equal(spans.count, 0)
})

test("lexing stops at the view's edge", () => {
  const lang = languageOf("a.ts")
  assert.ok(lang)
  const spans = createSpans()
  lex(lang, "a = 1 + 2 + 3 + 4", 0, spans, 6)
  assert.deepEqual(Array.from(spans.data.subarray(0, spans.count * 3)), [2, 3, OPERATOR, 4, 5, NUMBER])
})

// ---------------------------------------------------------------------------------------------
// States across edits

/** Every line's state worked out from the top, for comparing with what edits leave. */
function fresh(path: string, lines: string[]) {
  const lang = languageOf(path)
  assert.ok(lang)
  const syntax = createSyntax(lang)
  advance(syntax, lines, lines.length, Number.POSITIVE_INFINITY)
  return syntax.states.slice(0, lines.length)
}

test("after any edit, the states match working them out again from the top", () => {
  const source = [
    "const a = 1",
    "/* open",
    "   still */ const b = `x",
    "y ${z} w`",
    "function f() {",
    "  return '/*'",
    "}",
    'const c = "*/"',
  ]
  const b = createBuffer(source.slice(), "\n", false, 0)
  const lang = languageOf("a.ts")
  assert.ok(lang)
  b.syntax = createSyntax(lang)
  advance(b.syntax, b.lines, b.lines.length, Number.POSITIVE_INFINITY)
  // A seeded walk of edits: typing comment and string openers, line breaks and deletions.
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed % below
  }
  const typed = ["/*", "*/", "`", "${", "}", "x", '"', "\n", "\n\n", "a\nb\nc"]
  for (let round = 0; round < 400; round++) {
    const line = random(b.lines.length)
    const col = random(b.lines[line].length + 1)
    moveTo(b, { line, col }, false)
    const action = random(10)
    if (action < 6) {
      insert(b, typed[random(typed.length)])
    } else if (action < 8) {
      remove(b, -1)
    } else if (action < 9) {
      newline(b)
    } else {
      undo(b)
    }
    // Sometimes the screen only reaches part way down before the next edit.
    const reach = random(3) === 0 ? random(b.lines.length) : b.lines.length
    advance(b.syntax, b.lines, reach, Number.POSITIVE_INFINITY)
  }
  advance(b.syntax, b.lines, b.lines.length, Number.POSITIVE_INFINITY)
  assert.deepEqual(b.syntax.states.slice(0, b.lines.length), fresh("a.ts", b.lines))
})

test("an edit far above the view costs only the lines until the states agree again", () => {
  const lines = Array.from({ length: 200000 }, (_, index) => `const value${index} = "text" // ${index}`)
  const b = createBuffer(lines, "\n", false, 0)
  const lang = languageOf("a.ts")
  assert.ok(lang)
  b.syntax = createSyntax(lang)
  advance(b.syntax, b.lines, b.lines.length, Number.POSITIVE_INFINITY)
  moveTo(b, { line: 10, col: 0 }, false)
  insert(b, "x")
  const started = performance.now()
  advance(b.syntax, b.lines, b.lines.length, Number.POSITIVE_INFINITY)
  assert.ok(performance.now() - started < 5, "the states after the edit were reused")
  assert.equal(b.syntax.valid, b.lines.length)
})

test("working out states stops at its deadline and picks up where it stopped", () => {
  const lines = Array.from({ length: 300000 }, () => "let a = 'b' + `c` // d")
  const lang = languageOf("a.ts")
  assert.ok(lang)
  const syntax = createSyntax(lang)
  assert.equal(advance(syntax, lines, lines.length, 0), false)
  assert.ok(syntax.valid < lines.length)
  assert.equal(advance(syntax, lines, lines.length, Number.POSITIVE_INFINITY), true)
})

// ---------------------------------------------------------------------------------------------
// On screen

const cleanup: (() => void)[] = []
after(() => {
  for (const each of cleanup.splice(0)) {
    each()
  }
})

async function open(files: Record<string, string>, name: string) {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-syntax-"))
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(join(dir, file), body)
  }
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const viewer = createViewer(dir, () => {})
  cleanup.push(() => viewer.close())
  const app = createTestApp({ columns: 100, rows: 20, view: viewer.view, theme, mouse: true })
  viewer.attach({
    focus: (id) => app.focus(id),
    focused: () => app.focused(),
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
  })
  await viewer.indexed()
  app.settle()
  app.press("ctrl+p")
  app.type(name)
  app.press("enter")
  return app
}

/** The first cell where `piece` shows, or the one `shift` cells after it. */
function colorAt(app: Awaited<ReturnType<typeof open>>, piece: string, shift = 0) {
  const found = app.screen().findIndex((line) => line.includes(piece))
  assert.ok(found >= 0, `"${piece}" is on screen`)
  const line = app.screen()[found]
  const x = widthOf(line.slice(0, line.indexOf(piece)))
  return app.cell(x + shift, found)
}

test("the open file is drawn in the settings' syntax colors", async () => {
  const app = await open({ "a.ts": 'const greeting = "hello" // say it\n' }, "a.ts")
  const colors = settings.colors
  assert.equal(colorAt(app, "const").fg, colors.keyword)
  assert.equal(colorAt(app, '"hello"').fg, colors.string)
  assert.equal(colorAt(app, "// say").fg, colors.comment)
  assert.equal(colorAt(app, "// say").italic, true)
  assert.equal(colorAt(app, "greeting").fg, colors.text)
  assert.equal(colorAt(app, "const").bg, colors.editor)
})

test("selected text keeps its colors on the selection's background", async () => {
  const app = await open({ "a.ts": "const a = 1\n" }, "a.ts")
  app.press("shift+end")
  const keyword = colorAt(app, "const")
  assert.equal(keyword.fg, settings.colors.keyword)
  assert.equal(keyword.bg, settings.colors.selection)
})

test("typing a comment opener recolors the lines below it", async () => {
  const app = await open({ "a.ts": "let a = 1\nlet b = 2\nlet c = 3 */\nlet d = 4\n" }, "a.ts")
  assert.equal(colorAt(app, "let b").fg, settings.colors.keyword)
  app.type("/*")
  assert.equal(colorAt(app, "let b").fg, settings.colors.comment)
  assert.equal(colorAt(app, "let d").fg, settings.colors.keyword)
  app.press("ctrl+z")
  assert.equal(colorAt(app, "let b").fg, settings.colors.keyword)
})

test("tabs and wide characters keep the colors on the right cells", async () => {
  const app = await open({ "a.ts": '\tconst s = "日本" + 1\n' }, "a.ts")
  assert.equal(colorAt(app, "const").fg, settings.colors.keyword)
  assert.equal(colorAt(app, "+").fg, settings.colors.operator)
  assert.equal(colorAt(app, "+ 1", 2).fg, settings.colors.number)
})

test("a file of no known language stays plain", async () => {
  const app = await open({ "notes.txt": 'const x = "y"\n' }, "notes.txt")
  assert.equal(colorAt(app, "const").fg, settings.colors.text)
})

test("kinds have their own numbers", () => {
  assert.equal(new Set([COMMENT, KEYWORD, STRING, NUMBER, FUNCTION, TYPE, CONSTANT, PROPERTY, OPERATOR]).size, 9)
})
