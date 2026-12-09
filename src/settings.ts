import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** What the user can change in `settings.json`. Every key is optional. */
export interface Settings {
  /** Columns between tab stops in the viewer. */
  tabSize: number
  /** Names of files and folders the explorer and quick open never show. */
  exclude: Set<string>
}

export function defaultSettings(): Settings {
  return { tabSize: 4, exclude: new Set([".git", ".DS_Store"]) }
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
    } else {
      warnings.push(`Unknown setting "${key}"`)
    }
  }
  return { settings: result, warnings: warnings.map((warning) => `${warning} (in ${tilde(path)})`) }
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
