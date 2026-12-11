import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { errorCode, errorMessage } from "./errors.ts"

/** What the user can change in `settings.json`. Every key is optional. */
export interface Settings {
  /** Columns between tab stops in the viewer. */
  tabSize: number
  /** Whether long lines wrap onto more rows when a file opens, rather than scrolling sideways. */
  wordWrap: boolean
  /** Names of files and folders the explorer and quick open never show. */
  exclude: Set<string>
  /** The explorer's width in columns, or 0 to size it to the screen. Dragging its border sets it. */
  sideBarWidth: number
  /**
   * The changes panel's height in rows, its heading included, or 0 to fit it to the changes.
   * Dragging the line under it sets it.
   */
  changesHeight: number
  /** The colors the app draws with. `workbench.colors` changes any of them. */
  colors: Colors
}

/** Every color the app draws with, by what it colors. Each is `#rrggbb`. */
/** A color as `#rrggbb`. */
export type Hex = `#${string}`

export interface Colors {
  /** The file's background. */
  editor: Hex
  /** The explorer, the changes panel, the title and the status bar. */
  sideBar: Hex
  /** Quick open, dialogs and toasts. */
  overlay: Hex
  /** Rules and the explorer's border. */
  border: Hex
  /** Most text. */
  text: Hex
  /** Text that stands out: the open file, the focused row, titles. */
  bright: Hex
  /** Secondary text: hints, the status bar, empty lists. */
  muted: Hex
  /** Text further back: line numbers, folder names next to files. */
  faint: Hex
  /** What acts or matches: the prompt mark, matched letters, a hovered button. */
  accent: Hex
  /** The row the keys are on, in the part with the focus. */
  focused: Hex
  /** The row the keys are on elsewhere, and resting buttons. */
  unfocused: Hex
  /** The row of the file that's open. */
  open: Hex
  /** Selected text in the file. */
  selection: Hex
  /** Files and folders git ignores. */
  ignored: Hex
  /** Problems in the status bar. */
  warning: Hex
  /** Added lines' sign, added files' letter, and what's done. */
  added: Hex
  /** Removed lines' sign, deleted files' letter, and what failed. */
  removed: Hex
  /** The background of an added line in a diff. */
  addedLine: Hex
  /** The background of a removed line in a diff. */
  removedLine: Hex
  /** The background of a diff's `@@` lines. */
  hunk: Hex
  /** Modified files' letter. */
  modified: Hex
  /** Renamed and untracked files' letter. */
  renamed: Hex
  /** Conflicted files' letter. */
  conflict: Hex
  /** Comments in code. */
  comment: Hex
  /** Keywords, HTML tags and Markdown headings. */
  keyword: Hex
  /** Strings, regular expressions and Markdown code. */
  string: Hex
  /** Numbers. */
  number: Hex
  /** Functions where they are called or declared, and Markdown links. */
  function: Hex
  /** Types and classes. */
  type: Hex
  /** Constants: `true`, `null`, names in capitals, entities. */
  constant: Hex
  /** Keys in JSON, YAML, TOML and CSS, and HTML attributes. */
  property: Hex
  /** Operators, such as `=` and `=>`. */
  operator: Hex
}

export function defaultColors(): Colors {
  return {
    editor: "#090e13",
    sideBar: "#14171d",
    overlay: "#22262d",
    border: "#393b44",
    text: "#c5c9c7",
    bright: "#f2f1ef",
    muted: "#a4a7a4",
    faint: "#5c6066",
    accent: "#8ba4b0",
    focused: "#2d4f67",
    unfocused: "#393b44",
    open: "#1c1e25",
    selection: "#223249",
    ignored: "#75797f",
    warning: "#dca561",
    added: "#87a987",
    removed: "#e46876",
    addedLine: "#2b3328",
    removedLine: "#43242b",
    hunk: "#252535",
    modified: "#dca561",
    renamed: "#7aa89f",
    conflict: "#c34043",
    comment: "#737c73",
    keyword: "#8992a7",
    string: "#8a9a7b",
    number: "#a292a3",
    function: "#8ba4b0",
    type: "#8ea4a2",
    constant: "#b6927b",
    property: "#c4b28a",
    operator: "#c4746e",
  }
}

const HEX = /^#[0-9a-fA-F]{6}$/

/** A size that dragging a border sets: its key in the file, and the sizes it may be. */
export interface SizeSetting {
  key: string
  min: number
  max: number
}

/** The explorer's width, in columns. */
export const SIDEBAR_WIDTH: SizeSetting = { key: "workbench.sideBar.width", min: 12, max: 200 }
/** The changes panel's height, in rows. */
export const CHANGES_HEIGHT: SizeSetting = { key: "workbench.changes.height", min: 2, max: 200 }

/** A size from the file, or 0 with a warning when it's out of its range. */
function parseSize(value: unknown, size: SizeSetting, warnings: string[]): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= size.min && value <= size.max) {
    return value
  }
  warnings.push(`"${size.key}" should be a whole number from ${size.min} to ${size.max}`)
  return 0
}

export function defaultSettings(): Settings {
  return {
    tabSize: 4,
    wordWrap: false,
    exclude: new Set([".git", ".DS_Store"]),
    sideBarWidth: 0,
    changesHeight: 0,
    colors: defaultColors(),
  }
}

function tilde(path: string) {
  const home = homedir()
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** The settings in use. `app.ts` replaces them at startup; everything else reads them. */
export const settings: Settings = defaultSettings()

export function useSettings(next: Settings) {
  settings.tabSize = next.tabSize
  settings.wordWrap = next.wordWrap
  settings.exclude = next.exclude
  settings.sideBarWidth = next.sideBarWidth
  settings.changesHeight = next.changesHeight
  // Copied into the same object, so whatever holds `settings.colors` sees the new ones.
  Object.assign(settings.colors, next.colors)
}

/**
 * Where the settings file lives: `$TUI_CODE_SETTINGS` if set, else
 * `$XDG_CONFIG_HOME/tui-code/settings.json`, else `~/.config/tui-code/settings.json`.
 */
export function settingsPath(env: Record<string, string | undefined> = process.env): string {
  if (env.TUI_CODE_SETTINGS) {
    return env.TUI_CODE_SETTINGS
  }
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config")
  return join(base, "tui-code", "settings.json")
}

/**
 * The settings in the file at `path`, over the defaults. A missing file gives the defaults.
 * Anything wrong gives a warning and leaves that setting at its default: it never throws.
 */
export function loadSettings(path: string = settingsPath()): { settings: Settings; warnings: string[] } {
  let source: string
  try {
    source = readFileSync(path, "utf8")
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { settings: defaultSettings(), warnings: [] }
    }
    return { settings: defaultSettings(), warnings: [`Can't read settings: ${errorMessage(error)}`] }
  }
  return parseSettings(source, path)
}

/** How often `watchSettings` looks at the file. */
const CHECK_MS = 500

/** When the file at `path` last changed, or "" when there's none. */
function stamp(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return ""
  }
}

/**
 * Calls `changed` when the file at `path` is created, saved or removed, and returns a function that
 * stops watching. It checks the file's time and size every half second rather than watching its
 * folder, which may not exist yet, and which editors that save by renaming confuse.
 */
export function watchSettings(path: string, changed: () => void): () => void {
  let last = stamp(path)
  const timer = setInterval(() => {
    const now = stamp(path)
    if (now !== last) {
      last = now
      changed()
    }
  }, CHECK_MS) as unknown as number
  return () => clearInterval(timer)
}

/** Parses the text of a settings file, which may have comments and trailing commas. */
export function parseSettings(source: string, path = "settings.json"): { settings: Settings; warnings: string[] } {
  const result = defaultSettings()
  const warnings: string[] = []
  let data: unknown
  try {
    data = JSON.parse(stripJsonc(source))
  } catch (error) {
    return { settings: result, warnings: [`Settings aren't valid JSON: ${errorMessage(error)} (in ${tilde(path)})`] }
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { settings: result, warnings: [`Settings should be an object, like { "editor.tabSize": 2 } (in ${tilde(path)})`] }
  }
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (key === "editor.tabSize") {
      if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 16) {
        result.tabSize = value
      } else {
        warnings.push(`"editor.tabSize" should be a whole number from 1 to 16`)
      }
    } else if (key === "editor.wordWrap") {
      if (value === "on") {
        result.wordWrap = true
      } else if (value === "off") {
        result.wordWrap = false
      } else {
        warnings.push(`"editor.wordWrap" should be "on" or "off"`)
      }
    } else if (key === "files.exclude") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        warnings.push(`"files.exclude" should be an object of names, like { "node_modules": true }`)
        continue
      }
      for (const [name, on] of Object.entries(value as Record<string, unknown>)) {
        if (on === true) {
          result.exclude.add(name)
        } else if (on === false) {
          result.exclude.delete(name)
        } else {
          warnings.push(`"files.exclude" › "${name}" should be true or false`)
        }
      }
    } else if (key === SIDEBAR_WIDTH.key) {
      result.sideBarWidth = parseSize(value, SIDEBAR_WIDTH, warnings)
    } else if (key === CHANGES_HEIGHT.key) {
      result.changesHeight = parseSize(value, CHANGES_HEIGHT, warnings)
    } else if (key === "workbench.colors") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        warnings.push(`"workbench.colors" should be an object of colors, like { "accent": "#8ba4b0" }`)
        continue
      }
      const colors = result.colors as unknown as Record<string, Hex>
      for (const [name, color] of Object.entries(value as Record<string, unknown>)) {
        if (!(name in colors)) {
          warnings.push(`Unknown color "${name}" in "workbench.colors"`)
        } else if (typeof color === "string" && HEX.test(color)) {
          colors[name] = color.toLowerCase() as Hex
        } else {
          warnings.push(`"workbench.colors" › "${name}" should be a color like "#8ba4b0"`)
        }
      }
    } else {
      warnings.push(`Unknown setting "${key}"`)
    }
  }
  return { settings: result, warnings: warnings.map((warning) => `${warning} (in ${tilde(path)})`) }
}

/** Where a top-level key is in a settings file's text, with its comments blanked out. */
interface Spot {
  /** The text with comments and trailing commas turned to spaces: indexes match the original. */
  plain: string
  /** Where the key's opening quote is, or -1 when it isn't there. */
  keyAt: number
  /** Where its value starts (just after the colon) and ends (at the comma or brace after it). */
  valueAt: number
  valueEnd: number
  /** Where the object's closing brace is. */
  close: number
}

/** Finds the top-level `key`. Throws when the text isn't a valid settings object. */
function locate(source: string, key: string): Spot {
  const plain = stripJsonc(source)
  const data: unknown = JSON.parse(plain)
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("Settings should be an object")
  }
  const quoted = JSON.stringify(key)
  const spot: Spot = { plain, keyAt: -1, valueAt: -1, valueEnd: -1, close: -1 }
  let depth = 0
  for (let at = 0; at < plain.length; at++) {
    const char = plain[at] as string
    // The value ends at the first comma or closing brace back at the object's own depth.
    if (spot.valueAt >= 0 && spot.valueEnd < 0 && depth === 1 && (char === "," || char === "}")) {
      spot.valueEnd = at
    }
    if (char === '"') {
      let end = at + 1
      while (end < plain.length && plain[end] !== '"') {
        end += plain[end] === "\\" ? 2 : 1
      }
      if (depth === 1 && spot.keyAt < 0) {
        let colon = end + 1
        while (/\s/.test(plain[colon] ?? "")) {
          colon++
        }
        if (plain[colon] === ":" && plain.slice(at, end + 1) === quoted) {
          spot.keyAt = at
          spot.valueAt = colon + 1
        }
      }
      at = end
    } else if (char === "{" || char === "[") {
      depth++
    } else if (char === "}" || char === "]") {
      depth--
      if (depth === 0) {
        spot.close = at
        break
      }
    }
  }
  return spot
}

/** Moves `at` back over whitespace in `text`, to the last character that isn't. */
function backOverSpace(text: string, at: number) {
  let index = at
  while (index >= 0 && /\s/.test(text[index] as string)) {
    index--
  }
  return index
}

/**
 * The text of a settings file with the top-level `key` set to `value`, keeping everything else as
 * it was, comments included. A key that's there has its value replaced; a new one goes at the end.
 * Throws when the text isn't a valid settings object, rather than lose what's in it.
 */
export function setSetting(source: string, key: string, value: unknown): string {
  const json = JSON.stringify(value)
  const quoted = JSON.stringify(key)
  if (source.trim() === "") {
    return `{\n  ${quoted}: ${json}\n}\n`
  }
  const { plain, keyAt, valueAt, valueEnd, close } = locate(source, key)
  if (keyAt >= 0) {
    // Measured in `plain`, so a comment next to the old value stays.
    const text = plain.slice(valueAt, valueEnd)
    const lead = text.length - text.trimStart().length
    const trail = text.length - text.trimEnd().length
    return source.slice(0, valueAt + lead) + json + source.slice(valueEnd - trail)
  }
  // A new key: indented like the first one, after the last thing in the object.
  const indent = /\n([ \t]+)"/.exec(source)?.[1] ?? "  "
  let last = backOverSpace(plain, close - 1)
  // `plain` has a trailing comma blanked out; the new entry goes after it.
  for (let at = last + 1; at < close; at++) {
    if (source[at] === "," && plain[at] === " ") {
      last = at
      break
    }
  }
  const entry = `${indent}${quoted}: ${json}`
  const comma = source[last] === "{" || source[last] === "," ? "" : ","
  // On its own line before the closing brace, after any comment that ends the last line.
  const newline = source.lastIndexOf("\n", close)
  if (newline > last) {
    return source.slice(0, last + 1) + comma + source.slice(last + 1, newline) + "\n" + entry + source.slice(newline)
  }
  return source.slice(0, last + 1) + comma + "\n" + entry + "\n" + source.slice(last + 1)
}

/**
 * The text of a settings file without the top-level `key`, keeping everything else as it was. Its
 * line goes too, with any comment at the end of it. Throws when the text isn't a valid settings
 * object; text without the key comes back as it was.
 */
export function removeSetting(source: string, key: string): string {
  if (source.trim() === "") {
    return source
  }
  const { plain, keyAt, valueEnd } = locate(source, key)
  if (keyAt < 0) {
    return source
  }
  let from = keyAt
  let to = valueEnd
  // The comma after it goes with it. The last one takes the comma before it instead.
  let comma = -1
  if (plain[to] === ",") {
    to++
  } else {
    to = backOverSpace(plain, to - 1) + 1
    const before = backOverSpace(plain, keyAt - 1)
    if (plain[before] === ",") {
      comma = before
    }
  }
  // Its whole line, when it has one to itself; a comment after it on that line goes too.
  const lineStart = source.lastIndexOf("\n", from - 1) + 1
  const ownLine = plain.slice(lineStart, from).trim() === ""
  let lineEnd = source.indexOf("\n", to)
  lineEnd = lineEnd < 0 ? source.length : lineEnd
  if (plain.slice(to, lineEnd).trim() === "") {
    to = ownLine ? Math.min(source.length, lineEnd + 1) : lineEnd
    from = ownLine ? lineStart : from
  }
  if (comma < 0) {
    return source.slice(0, from) + source.slice(to)
  }
  return source.slice(0, comma) + source.slice(comma + 1, from) + source.slice(to)
}

/**
 * Sets the top-level `key` to `value` in the settings file at `path`, creating the file and its
 * folder if need be; `undefined` removes the key instead. Returns a warning when the file can't be
 * read or isn't valid, and leaves it alone.
 */
export function saveSetting(path: string, key: string, value: unknown): string {
  let source = ""
  try {
    source = readFileSync(path, "utf8")
  } catch (error) {
    if (errorCode(error) === "ENOENT" && value === undefined) {
      return ""
    }
    if (errorCode(error) !== "ENOENT") {
      return `Can't save ${key}: ${errorMessage(error)}`
    }
  }
  try {
    const next = value === undefined ? removeSetting(source, key) : setSetting(source, key, value)
    if (next === source) {
      return ""
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, next)
    return ""
  } catch (error) {
    return `Can't save ${key}: ${errorMessage(error)} (in ${tilde(path)})`
  }
}

/**
 * JSON with comments (`//` and `/* *\/`) and trailing commas, turned into plain JSON. Removed text
 * becomes spaces, so line and column numbers in parse errors still point at the right place.
 */
export function stripJsonc(source: string): string {
  const out: string[] = []
  let index = 0
  let inString = false
  while (index < source.length) {
    const char = source[index] as string
    const next = source[index + 1]
    if (inString) {
      out.push(char)
      if (char === "\\" && next !== undefined) {
        out.push(next)
        index += 2
        continue
      }
      if (char === '"') {
        inString = false
      }
      index++
    } else if (char === '"') {
      inString = true
      out.push(char)
      index++
    } else if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") {
        out.push(" ")
        index++
      }
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2)
      const stop = end === -1 ? source.length : end + 2
      for (; index < stop; index++) {
        out.push(source[index] === "\n" ? "\n" : " ")
      }
    } else {
      out.push(char)
      index++
    }
  }
  // A comma with only whitespace before the closing bracket is a trailing comma.
  for (let at = 0, quoted = false; at < out.length; at++) {
    const char = out[at]
    if (quoted) {
      if (char === "\\") {
        at++
      } else if (char === '"') {
        quoted = false
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ",") {
      let ahead = at + 1
      while (ahead < out.length && /\s/.test(out[ahead] as string)) {
        ahead++
      }
      if (out[ahead] === "}" || out[ahead] === "]") {
        out[at] = " "
      }
    }
  }
  return out.join("")
}
