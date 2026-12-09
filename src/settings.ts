import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

/** What the user can change in `settings.json`. Every key is optional. */
export interface Settings {
  /** Columns between tab stops in the viewer. */
  tabSize: number
  /** Names of files and folders the explorer and quick open never show. */
  exclude: Set<string>
  /** The explorer's width in columns, or 0 to size it to the screen. Dragging its border sets it. */
  sideBarWidth: number
}

/** The narrowest and widest `workbench.sideBar.width` the file may set. */
export const SIDEBAR_MIN = 12
export const SIDEBAR_MAX = 200

export function defaultSettings(): Settings {
  return { tabSize: 4, exclude: new Set([".git", ".DS_Store"]), sideBarWidth: 0 }
}

function tilde(path: string) {
  const home = homedir()
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** The settings in use. `app.ts` replaces them at startup; everything else reads them. */
export const settings: Settings = defaultSettings()

export function useSettings(next: Settings) {
  settings.tabSize = next.tabSize
  settings.exclude = next.exclude
  settings.sideBarWidth = next.sideBarWidth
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
    if ((error as { code?: string }).code === "ENOENT") {
      return { settings: defaultSettings(), warnings: [] }
    }
    return { settings: defaultSettings(), warnings: [`Can't read settings: ${(error as Error).message}`] }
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

/** Parses the text of a settings file, which may have comments and trailing commas like VS Code's. */
export function parseSettings(source: string, path = "settings.json"): { settings: Settings; warnings: string[] } {
  const result = defaultSettings()
  const warnings: string[] = []
  let data: unknown
  try {
    data = JSON.parse(stripJsonc(source))
  } catch (error) {
    return { settings: result, warnings: [`Settings aren't valid JSON: ${(error as Error).message} (in ${tilde(path)})`] }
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
    } else if (key === "workbench.sideBar.width") {
      if (typeof value === "number" && Number.isInteger(value) && value >= SIDEBAR_MIN && value <= SIDEBAR_MAX) {
        result.sideBarWidth = value
      } else {
        warnings.push(`"workbench.sideBar.width" should be a whole number from ${SIDEBAR_MIN} to ${SIDEBAR_MAX}`)
      }
    } else {
      warnings.push(`Unknown setting "${key}"`)
    }
  }
  return { settings: result, warnings: warnings.map((warning) => `${warning} (in ${tilde(path)})`) }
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
  // Comments become spaces, so an index in `plain` is the same index in `source`.
  const plain = stripJsonc(source)
  const data: unknown = JSON.parse(plain)
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("Settings should be an object")
  }
  // Where the key's value starts and ends, and where the object closes.
  let depth = 0
  let close = -1
  let valueAt = -1
  let found: [number, number] | null = null
  for (let at = 0; at < plain.length; at++) {
    const char = plain[at] as string
    // The value ends at the first comma or closing brace back at the object's own depth.
    if (valueAt >= 0 && found === null && depth === 1 && (char === "," || char === "}")) {
      found = [valueAt, at]
    }
    if (char === '"') {
      let end = at + 1
      while (end < plain.length && plain[end] !== '"') {
        end += plain[end] === "\\" ? 2 : 1
      }
      if (depth === 1 && valueAt < 0) {
        let colon = end + 1
        while (/\s/.test(plain[colon] ?? "")) {
          colon++
        }
        if (plain[colon] === ":" && plain.slice(at, end + 1) === quoted) {
          valueAt = colon + 1
        }
      }
      at = end
    } else if (char === "{" || char === "[") {
      depth++
    } else if (char === "}" || char === "]") {
      depth--
      if (depth === 0) {
        close = at
        break
      }
    }
  }
  if (found) {
    const [from, to] = found
    // Measured in `plain`, so a comment next to the old value stays.
    const text = plain.slice(from, to)
    const lead = text.length - text.trimStart().length
    const trail = text.length - text.trimEnd().length
    return source.slice(0, from + lead) + json + source.slice(to - trail)
  }
  // A new key: indented like the first one, after the last thing in the object.
  const indent = /\n([ \t]+)"/.exec(source)?.[1] ?? "  "
  let last = close - 1
  while (last >= 0 && /\s/.test(plain[last] as string)) {
    last--
  }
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
 * Sets the top-level `key` to `value` in the settings file at `path`, creating the file and its
 * folder if need be. Returns a warning instead when the file can't be read or isn't valid.
 */
export function saveSetting(path: string, key: string, value: unknown): string {
  let source = ""
  try {
    source = readFileSync(path, "utf8")
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") {
      return `Can't save ${key}: ${(error as Error).message}`
    }
  }
  try {
    const next = setSetting(source, key, value)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, next)
    return ""
  } catch (error) {
    return `Can't save ${key}: ${(error as Error).message} (in ${tilde(path)})`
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
