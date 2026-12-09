import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { visibleSlice } from "../src/document.ts"
import {
  defaultSettings,
  loadSettings,
  parseSettings,
  settings,
  settingsPath,
  stripJsonc,
  useSettings,
} from "../src/settings.ts"

test("comments and trailing commas are allowed, like VS Code's settings.json", () => {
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

test("a broken file warns instead of throwing", () => {
  const { settings, warnings } = parseSettings(`{ "editor.tabSize": `)
  assert.equal(settings.tabSize, 4)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] as string, /aren't valid JSON/)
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
