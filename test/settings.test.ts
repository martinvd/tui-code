import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { visibleSlice } from "../src/columns.ts"
import {
  defaultSettings,
  loadSettings,
  parseSettings,
  settings,
  removeSetting,
  saveSetting,
  setSetting,
  settingsPath,
  stripJsonc,
  useSettings,
} from "../src/settings.ts"

test("comments and trailing commas are allowed", () => {
  const { settings, warnings } = parseSettings(`{
    // two columns per tab
    "editor.tabSize": 2, /* inline */
    "files.exclude": {
      "node_modules": true,
      ".git": false,
    },
  }`)
  assert.deepEqual(warnings, [])
  assert.equal(settings.tabSize, 2)
  assert.ok(settings.exclude.has("node_modules"))
  assert.ok(settings.exclude.has(".DS_Store"), "defaults stay unless turned off")
  assert.ok(!settings.exclude.has(".git"), "false turns a default off")
})

test("comment and comma lookalikes inside strings are kept", () => {
  assert.equal(stripJsonc(`{"a": "x // y", "b": "/* z */", "c": "1,]"}`), `{"a": "x // y", "b": "/* z */", "c": "1,]"}`)
  assert.equal(stripJsonc(`{"a": "say \\"hi\\" // no"}`), `{"a": "say \\"hi\\" // no"}`)
})

test("bad values warn and fall back to the default", () => {
  const { settings, warnings } = parseSettings(`{"editor.tabSize": 0, "files.exclude": [], "colour": 1}`, "s.json")
  assert.equal(settings.tabSize, 4)
  assert.deepEqual(warnings, [
    `"editor.tabSize" should be a whole number from 1 to 16 (in s.json)`,
    `"files.exclude" should be an object of names, like { "node_modules": true } (in s.json)`,
    `Unknown setting "colour" (in s.json)`,
  ])
})

test("editor.wordWrap is on or off", () => {
  assert.equal(parseSettings(`{}`).settings.wordWrap, false)
  assert.equal(parseSettings(`{"editor.wordWrap": "on"}`).settings.wordWrap, true)
  const { settings, warnings } = parseSettings(`{"editor.wordWrap": true}`, "s.json")
  assert.equal(settings.wordWrap, false)
  assert.deepEqual(warnings, [`"editor.wordWrap" should be "on" or "off" (in s.json)`])
})

test("a broken file warns instead of throwing", () => {
  const { settings, warnings } = parseSettings(`{ "editor.tabSize": `)
  assert.equal(settings.tabSize, 4)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /aren't valid JSON/)
})

test("a missing file gives the defaults with no warning", () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-settings-"))
  try {
    assert.deepEqual(loadSettings(join(dir, "nope.json")).warnings, [])
    writeFileSync(join(dir, "settings.json"), `{ "editor.tabSize": 8 }`)
    assert.equal(loadSettings(join(dir, "settings.json")).settings.tabSize, 8)
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test("the file lives under XDG_CONFIG_HOME, or ~/.config", () => {
  assert.equal(settingsPath({ TUI_CODE_SETTINGS: "/x/s.json" }), "/x/s.json")
  assert.equal(settingsPath({ XDG_CONFIG_HOME: "/cfg" }), "/cfg/tui-code/settings.json")
  assert.match(settingsPath({}), /\.config\/tui-code\/settings\.json$/)
})

test("the tab size setting changes how tabs are drawn", () => {
  try {
    useSettings({ ...defaultSettings(), tabSize: 2 })
    assert.equal(settings.tabSize, 2)
    assert.equal(visibleSlice("\tx", 0, 10), "  x")
  } finally {
    useSettings(defaultSettings())
  }
  assert.equal(visibleSlice("\tx", 0, 10), "    x")
})

test("the sidebar width is a whole number of columns from 12 to 200", () => {
  assert.equal(parseSettings(`{ "workbench.sideBar.width": 30 }`).settings.sideBarWidth, 30)
  assert.equal(parseSettings(`{}`).settings.sideBarWidth, 0, "0 sizes it to the screen")
  const { settings, warnings } = parseSettings(`{ "workbench.sideBar.width": 5 }`)
  assert.equal(settings.sideBarWidth, 0)
  assert.match(warnings[0] ?? "", /"workbench\.sideBar\.width" should be a whole number from 12 to 200/)
})

test("the changes panel's height is a whole number of rows from 2 to 200", () => {
  assert.equal(parseSettings(`{ "workbench.changes.height": 10 }`).settings.changesHeight, 10)
  assert.equal(parseSettings(`{}`).settings.changesHeight, 0, "0 fits it to the changes")
  const { settings, warnings } = parseSettings(`{ "workbench.changes.height": 1 }`)
  assert.equal(settings.changesHeight, 0)
  assert.match(warnings[0] ?? "", /"workbench\.changes\.height" should be a whole number from 2 to 200/)
})

test("colors replace the defaults one by one", () => {
  const { settings, warnings } = parseSettings(
    `{ "workbench.colors": { "accent": "#ABCDEF", "editor": "blue", "glow": "#000000" } }`,
  )
  assert.equal(settings.colors.accent, "#abcdef")
  assert.equal(settings.colors.editor, defaultSettings().colors.editor, "a bad color keeps its default")
  assert.match(warnings[0] ?? "", /"workbench\.colors" › "editor" should be a color/)
  assert.match(warnings[1] ?? "", /Unknown color "glow"/)
  assert.match(parseSettings(`{ "workbench.colors": [] }`).warnings[0] ?? "", /should be an object of colors/)
})

test("using new settings keeps the same colors object", () => {
  const colors = settings.colors
  try {
    useSettings({ ...defaultSettings(), colors: { ...defaultSettings().colors, text: "#123456" } })
    assert.equal(colors.text, "#123456")
  } finally {
    useSettings(defaultSettings())
  }
})

test("setting one value keeps the rest of the file, comments and all", () => {
  const key = "workbench.sideBar.width"
  assert.equal(setSetting("", key, 30), `{\n  "workbench.sideBar.width": 30\n}\n`)
  assert.equal(setSetting("{}", key, 30), `{\n  "workbench.sideBar.width": 30\n}`)
  // Replaced in place, with the comment beside it.
  assert.equal(
    setSetting(`{\n  "workbench.sideBar.width": 20, // mine\n  "editor.tabSize": 2\n}\n`, key, 30),
    `{\n  "workbench.sideBar.width": 30, // mine\n  "editor.tabSize": 2\n}\n`,
  )
  // A key of the same name inside another object isn't it.
  assert.equal(
    setSetting(`{\n  "files.exclude": { "workbench.sideBar.width": true }\n}\n`, key, 30),
    `{\n  "files.exclude": { "workbench.sideBar.width": true },\n  "workbench.sideBar.width": 30\n}\n`,
  )
  // Added after a trailing comma without doubling it, and after a comment that ends the last line.
  assert.equal(
    setSetting(`{\n    // tabs\n    "editor.tabSize": 2,\n}\n`, key, 30),
    `{\n    // tabs\n    "editor.tabSize": 2,\n    "workbench.sideBar.width": 30\n}\n`,
  )
  assert.equal(
    setSetting(`{\n  "editor.tabSize": 2 // two\n}\n`, key, 30),
    `{\n  "editor.tabSize": 2, // two\n  "workbench.sideBar.width": 30\n}\n`,
  )
  assert.throws(() => setSetting("{ oops", key, 30))
  assert.throws(() => setSetting("[]", key, 30))
})

test("saving a setting creates the file, and leaves a broken one alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-save-"))
  try {
    const file = join(dir, "new", "settings.json")
    assert.equal(saveSetting(file, "workbench.sideBar.width", 30), "")
    assert.equal(loadSettings(file).settings.sideBarWidth, 30)

    const broken = join(dir, "broken.json")
    writeFileSync(broken, "{ oops")
    assert.match(saveSetting(broken, "workbench.sideBar.width", 30), /Can't save workbench\.sideBar\.width/)
    assert.equal(readFileSync(broken, "utf8"), "{ oops")
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test("removing a setting takes its line, and keeps the file valid", () => {
  const key = "workbench.sideBar.width"
  assert.equal(removeSetting(`{\n  "workbench.sideBar.width": 30\n}\n`, key), `{\n}\n`)
  assert.equal(
    removeSetting(`{\n  "workbench.sideBar.width": 30, // mine\n  "editor.tabSize": 2\n}\n`, key),
    `{\n  "editor.tabSize": 2\n}\n`,
  )
  // The last one takes the comma before it, but not the comment there.
  assert.equal(
    removeSetting(`{\n  "editor.tabSize": 2, // two\n  "workbench.sideBar.width": 30\n}\n`, key),
    `{\n  "editor.tabSize": 2 // two\n}\n`,
  )
  assert.equal(removeSetting(`{ "editor.tabSize": 2, "workbench.sideBar.width": 30 }`, key), `{ "editor.tabSize": 2  }`)
  assert.equal(removeSetting(`{ "editor.tabSize": 2 }`, key), `{ "editor.tabSize": 2 }`)
  assert.throws(() => removeSetting("{ oops", key))
})

test("removing a setting from no file creates none", () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-code-remove-"))
  try {
    const file = join(dir, "settings.json")
    assert.equal(saveSetting(file, "workbench.sideBar.width", undefined), "")
    assert.throws(() => readFileSync(file))
  } finally {
    rmSync(dir, { recursive: true })
  }
})
