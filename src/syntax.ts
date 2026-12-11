// Syntax highlighting: a small hand-written lexer, set up per language by a table.
//
// It is built to cost nothing you can feel. Only the lines on screen are lexed for their colors,
// each frame, and only up to the right edge of the view. What carries from one line to the next,
// such as being inside a block comment or a template string, is one number per line. Those
// numbers are kept, worked out at most once per line, a slice of time at a go for a large file,
// and an edit takes back only the ones after it, until the lines below come out as before.

/** What a piece of text is: an index into a style table. 0 is plain text, never emitted. */
export const COMMENT = 1
export const KEYWORD = 2
export const STRING = 3
export const NUMBER = 4
export const FUNCTION = 5
export const TYPE = 6
export const CONSTANT = 7
export const PROPERTY = 8
export const OPERATOR = 9
export const KINDS = 10

/** Lines longer than this are left plain, and pass on the state they start with. */
export const MAX_LINE = 20000

// ---------------------------------------------------------------------------------------------
// Languages

interface Spec {
  /** What starts a comment to the end of the line. */
  line?: string
  /** What starts and ends a block comment. */
  block?: [string, string]
  /** Quotes of strings that end with the line. */
  quotes?: string
  /** Quotes of strings that may go on to the next line. */
  multi?: string
  /** Backtick strings hold `${...}` expressions. */
  template?: boolean
  /** `"""` and `'''` strings. */
  triple?: boolean
  /** Backslash escapes the next character in a string (default true). */
  escapes?: boolean
  /** `/regex/` literals where a value can't be. */
  regex?: boolean
  keywords?: string
  /** Keywords only when another word follows them, so `from` or `type` can still name a value. */
  soft?: string
  types?: string
  constants?: string
  /** Capitalized words are types, and words in capitals are constants. */
  caps?: boolean
  /** Characters that go in a word besides letters, digits and `_`. */
  word?: string
  /** A character that makes the word after it one kind, as `@` does for decorators. */
  sigils?: Record<string, number | undefined>
  /** `:` or `=`: a word or string just before it, at the start of a line or after `,{`, is a key. */
  keys?: string
  /** Words compare in any case, as in SQL. */
  nocase?: boolean
  /** A `#` starts a comment only at the start of a word, as in shells. */
  hashWord?: boolean
  /** `#include` and friends. */
  preprocessor?: boolean
  /** A word just before `!` is a macro call. */
  macros?: boolean
  /** `'` makes a character only when it closes right away; otherwise it is a lifetime. */
  lifetimes?: boolean
  /** Characters that are operators; the default is the usual ones. */
  operators?: string
  /** Letters that may go just before a string's quote and belong to it, as `f` in `f"..."`. */
  prefixes?: string
}

export interface Lang {
  name: string
  mode: "code" | "markup" | "markdown" | "diff"
  line: string
  blockOpen: string
  blockClose: string
  quotes: string
  multi: string
  template: boolean
  triple: boolean
  escapes: boolean
  regex: boolean
  keywords: Set<string>
  soft: Set<string>
  types: Set<string>
  constants: Set<string>
  caps: boolean
  word: string
  sigils: Record<string, number | undefined>
  keys: string
  nocase: boolean
  hashWord: boolean
  preprocessor: boolean
  macros: boolean
  lifetimes: boolean
  operators: string
  prefixes: Set<string>
  /** What each ASCII character is to this language, as the flags below, for a lookup per character. */
  chars: Uint8Array
}

const IS_OPERATOR = 1
const IS_QUOTE = 2
const IS_MULTI = 4
const IS_WORD = 8

function charTable(spec: Spec) {
  const table = new Uint8Array(128)
  const mark = (list: string, flag: number) => {
    for (let index = 0; index < list.length; index++) {
      const code = list.charCodeAt(index)
      table[code] = (table[code] as number) | flag
    }
  }
  mark(spec.operators ?? OPERATORS, IS_OPERATOR)
  mark(spec.quotes ?? "", IS_QUOTE)
  mark(spec.multi ?? "", IS_MULTI)
  mark(spec.word ?? "", IS_WORD)
  return table
}

const OPERATORS = "+-*/%=&|^!<>?~"

function words(list: string | undefined) {
  return new Set(list ? list.split(" ") : [])
}

function lang(name: string, mode: Lang["mode"], spec: Spec): Lang {
  return {
    name,
    mode,
    line: spec.line ?? "",
    blockOpen: spec.block?.[0] ?? "",
    blockClose: spec.block?.[1] ?? "",
    quotes: spec.quotes ?? "",
    multi: spec.multi ?? "",
    template: spec.template ?? false,
    triple: spec.triple ?? false,
    escapes: spec.escapes ?? true,
    regex: spec.regex ?? false,
    keywords: words(spec.keywords),
    soft: words(spec.soft),
    types: words(spec.types),
    constants: words(spec.constants),
    caps: spec.caps ?? false,
    word: spec.word ?? "",
    sigils: spec.sigils ?? {},
    keys: spec.keys ?? "",
    nocase: spec.nocase ?? false,
    hashWord: spec.hashWord ?? false,
    preprocessor: spec.preprocessor ?? false,
    macros: spec.macros ?? false,
    lifetimes: spec.lifetimes ?? false,
    operators: spec.operators ?? OPERATORS,
    prefixes: words(spec.prefixes),
    chars: charTable(spec),
  }
}

/** Keywords after which a name is being declared: a type's, or a function's. */
const DECLARES_TYPE = new Set(["class", "struct", "interface", "enum", "trait", "union", "protocol", "extension", "record", "object", "module", "namespace", "type"])
const DECLARES_FUNCTION = new Set(["function", "def", "fn", "func", "fun"])

const C_LIKE = "break case continue default do else for goto if return switch while"

/** Each language's table, made the first time a file of it opens. */
const SPECS: Record<string, () => Lang> = {
  typescript: () =>
    lang("typescript", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: "\"'",
      multi: "`",
      template: true,
      regex: true,
      keywords:
        "break case catch class const continue debugger default delete do else enum export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await static implements interface private protected public",
      soft: "as from of get set type declare namespace module keyof infer is satisfies readonly abstract override accessor using unique asserts",
      types: "string number boolean any unknown never object symbol bigint",
      constants: "true false null undefined NaN Infinity",
      caps: true,
      word: "$",
      sigils: { "@": FUNCTION, "#": PROPERTY },
    }),
  json: () => lang("json", "code", { line: "//", block: ["/*", "*/"], quotes: "\"'", constants: "true false null", keys: ":" }),
  css: () =>
    lang("css", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: "\"'",
      keywords: "important and not only from to",
      word: "-",
      sigils: { "@": KEYWORD, "#": CONSTANT, $: CONSTANT, "!": KEYWORD },
      keys: ":",
      operators: "+>~*=|^",
    }),
  python: () =>
    lang("python", "code", {
      line: "#",
      quotes: "\"'",
      triple: true,
      keywords:
        "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield",
      soft: "match case type",
      types: "int str float bool list dict set tuple bytes bytearray object complex frozenset",
      constants: "True False None NotImplemented Ellipsis self cls",
      caps: true,
      sigils: { "@": FUNCTION },
      prefixes: "f r b u rb br fr rf F R B U",
    }),
  go: () =>
    lang("go", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: "\"'",
      multi: "`",
      escapes: true,
      keywords: `${C_LIKE} chan const defer fallthrough func go import interface map package range select struct type var`,
      types:
        "int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 string bool byte rune error any comparable",
      constants: "true false nil iota",
    }),
  rust: () =>
    lang("rust", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: '"',
      multi: '"',
      lifetimes: true,
      keywords:
        "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
      types: "i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str",
      constants: "true false",
      caps: true,
      macros: true,
      sigils: { "#": KEYWORD },
      prefixes: "b r br",
    }),
  c: () =>
    lang("c", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: "\"'",
      preprocessor: true,
      keywords: `${C_LIKE} auto const enum extern inline register restrict sizeof static struct typedef union volatile class namespace template typename public private protected virtual override new delete this throw try catch using constexpr consteval noexcept static_cast dynamic_cast reinterpret_cast const_cast operator friend explicit mutable final co_await co_return co_yield concept requires`,
      types: "void char short int long float double signed unsigned bool size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t wchar_t",
      constants: "true false NULL nullptr",
      caps: true,
    }),
  java: () =>
    lang("java", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: "\"'",
      triple: true,
      keywords: `${C_LIKE} abstract assert catch class const enum extends final finally implements import instanceof interface native new package private protected public static strictfp super synchronized this throw throws transient try volatile var record sealed permits yield fun val when object companion data inline override open internal lateinit suspend is in out by init typealias`,
      types: "void boolean byte char short int long float double String Int Long Boolean Unit Any",
      constants: "true false null",
      caps: true,
      sigils: { "@": FUNCTION },
    }),
  csharp: () =>
    lang("csharp", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: "\"'",
      preprocessor: true,
      keywords: `${C_LIKE} abstract as base catch checked class const delegate enum event explicit extern finally fixed foreach implicit in interface internal is lock namespace new operator out override params private protected public readonly ref sealed sizeof stackalloc static struct this throw try typeof unchecked unsafe using virtual volatile async await var record`,
      soft: "get set init value yield where select from let",
      types: "void bool byte sbyte char decimal double float int uint long ulong object short ushort string dynamic",
      constants: "true false null",
      caps: true,
    }),
  swift: () =>
    lang("swift", "code", {
      line: "//",
      block: ["/*", "*/"],
      quotes: '"',
      triple: true,
      keywords: `${C_LIKE} associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var catch defer guard in repeat throw throws try as is self Self super async await some any where`,
      constants: "true false nil",
      caps: true,
      sigils: { "@": FUNCTION, "#": KEYWORD },
    }),
  ruby: () =>
    lang("ruby", "code", {
      line: "#",
      quotes: "\"'",
      multi: "`",
      keywords:
        "alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return super then undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor private protected public raise lambda proc",
      constants: "true false nil self",
      caps: true,
      word: "?!",
      sigils: { "@": PROPERTY, $: CONSTANT },
    }),
  lua: () =>
    lang("lua", "code", {
      line: "--",
      block: ["--[[", "]]"],
      quotes: "\"'",
      keywords: "and break do else elseif end for function goto if in local not or repeat return then until while",
      constants: "true false nil self",
    }),
  shell: () =>
    lang("shell", "code", {
      line: "#",
      quotes: "",
      multi: "\"'`",
      hashWord: true,
      keywords:
        "if then else elif fi for while until do done case esac in function return select time export local readonly declare unset shift break continue source alias exit eval exec set trap",
      word: "-",
      sigils: { $: CONSTANT },
      operators: "|&<>=!;",
    }),
  yaml: () =>
    lang("yaml", "code", {
      line: "#",
      quotes: "\"'",
      hashWord: true,
      constants: "true false null yes no on off True False Null ~",
      word: "-./",
      keys: ":",
      sigils: { "&": CONSTANT, "*": CONSTANT, "!": TYPE },
      operators: "|>-",
    }),
  toml: () =>
    lang("toml", "code", {
      line: "#",
      quotes: "\"'",
      triple: true,
      escapes: true,
      constants: "true false",
      word: "-.",
      keys: "=",
      operators: "=",
    }),
  sql: () =>
    lang("sql", "code", {
      line: "--",
      block: ["/*", "*/"],
      quotes: "'\"`",
      nocase: true,
      keywords:
        "select from where and or not insert into values update set delete create table drop alter add column index view join inner left right outer full on as group by order having limit offset union all distinct case when then else end primary key foreign references default unique check is in like between exists returning with begin commit rollback transaction if cascade",
      types: "int integer bigint smallint text varchar char boolean bool real float double numeric decimal date time timestamp timestamptz json jsonb uuid serial blob",
      constants: "true false null",
    }),
  docker: () =>
    lang("docker", "code", {
      line: "#",
      quotes: "\"'",
      hashWord: true,
      nocase: true,
      keywords: "from run cmd label expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell as maintainer",
      sigils: { $: CONSTANT },
      word: "-",
    }),
  make: () =>
    lang("make", "code", {
      line: "#",
      quotes: "\"'",
      keywords: "ifeq ifneq ifdef ifndef else endif include define endef export override",
      sigils: { $: CONSTANT },
      word: "-.",
      operators: ":=?+|",
    }),
  markup: () => lang("markup", "markup", {}),
  markdown: () => lang("markdown", "markdown", {}),
  diff: () => lang("diff", "diff", {}),
}

const EXTENSIONS = new Map<string, string>(Object.entries({
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "typescript",
  jsx: "typescript",
  mjs: "typescript",
  cjs: "typescript",
  json: "json",
  jsonc: "json",
  json5: "json",
  css: "css",
  scss: "css",
  less: "css",
  py: "python",
  pyi: "python",
  go: "go",
  rs: "rust",
  c: "c",
  h: "c",
  cc: "c",
  cpp: "c",
  cxx: "c",
  hpp: "c",
  hh: "c",
  m: "c",
  mm: "c",
  zig: "c",
  java: "java",
  kt: "java",
  kts: "java",
  scala: "java",
  groovy: "java",
  gradle: "java",
  dart: "java",
  cs: "csharp",
  swift: "swift",
  rb: "ruby",
  lua: "lua",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  ini: "toml",
  cfg: "toml",
  conf: "toml",
  sql: "sql",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  vue: "markup",
  svelte: "markup",
  plist: "markup",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  diff: "diff",
  patch: "diff",
}))

const NAMES = new Map<string, string>(Object.entries({
  Dockerfile: "docker",
  Makefile: "make",
  makefile: "make",
  GNUmakefile: "make",
  ".bashrc": "shell",
  ".zshrc": "shell",
  ".profile": "shell",
  ".gitconfig": "toml",
  ".editorconfig": "toml",
}))

const made = new Map<string, Lang>()

/** The language of a file, by its name, or null to leave it plain. */
export function languageOf(path: string): Lang | null {
  const name = path.slice(path.lastIndexOf("/") + 1)
  const dot = name.lastIndexOf(".")
  const id = NAMES.get(name) ?? (name.startsWith("Dockerfile") ? "docker" : dot > 0 ? EXTENSIONS.get(name.slice(dot + 1).toLowerCase()) : undefined)
  if (!id) {
    return null
  }
  let found = made.get(id)
  if (!found) {
    found = (SPECS[id] as () => Lang)()
    made.set(id, found)
  }
  return found
}

// ---------------------------------------------------------------------------------------------
// Spans: what a lexed line comes out as. Three numbers each, start and end index and kind, in a
// buffer that is used again for every line, so lexing makes no garbage.

export interface Spans {
  data: Int32Array
  count: number
}

export function createSpans(): Spans {
  return { data: new Int32Array(768), count: 0 }
}

function push(out: Spans | null, start: number, end: number, kind: number) {
  if (out === null || end <= start || kind === 0) {
    return
  }
  let at = out.count * 3
  // Joins a piece of the same kind that touches the last, as a string's parts do.
  if (at > 0 && out.data[at - 1] === kind && out.data[at - 2] === start) {
    out.data[at - 2] = end
    return
  }
  if (at + 3 > out.data.length) {
    const grown = new Int32Array(out.data.length * 2)
    grown.set(out.data)
    out.data = grown
  }
  out.data[at] = start
  out.data[at + 1] = end
  out.data[at + 2] = kind
  out.count++
}

// ---------------------------------------------------------------------------------------------
// States: what one line passes to the next. The low byte is the mode, the rest its detail.

const NORMAL = 0
const BLOCK = 1
/** In a string that goes on past the line; the quote is in the high bits. */
const MULTI = 2
/** In a `"""` string. */
const TRIPLE = 3
/** In a template's `${...}`; the brace depth is in the high bits. */
const EXPRESSION = 4
/** Markup: inside a tag, between its name and `>`. */
const TAG = 5
/** Markdown: inside a fenced code block. */
const FENCE = 6

function isDigit(code: number) {
  return code >= 48 && code <= 57
}

function isWordStart(code: number) {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 95 || code >= 0x80
}

function isWord(code: number) {
  return isWordStart(code) || isDigit(code)
}

function isSpace(code: number) {
  return code === 32 || code === 9
}

/** The next character's code after spaces from `index`, or -1 at the end. */
function nextCode(line: string, index: number) {
  while (index < line.length && isSpace(line.charCodeAt(index))) {
    index++
  }
  return index < line.length ? line.charCodeAt(index) : -1
}

/** The previous character's code before spaces from `index`, or -1 at the start. */
function prevCode(line: string, index: number) {
  index--
  while (index >= 0 && isSpace(line.charCodeAt(index))) {
    index--
  }
  return index >= 0 ? line.charCodeAt(index) : -1
}

/**
 * Lexes `line`, which starts in `state`, putting its colored pieces in `out` up to index `stop`.
 * Returns the state the next line starts in; with `out` null it only works that out.
 */
export function lex(lang: Lang, line: string, state: number, out: Spans | null, stop = line.length): number {
  if (out) {
    out.count = 0
  }
  if (line.length > MAX_LINE) {
    return state
  }
  switch (lang.mode) {
    case "code":
      return lexCode(lang, line, state, out, stop)
    case "markup":
      return lexMarkup(line, state, out, stop)
    case "markdown":
      return lexMarkdown(line, state, out)
    default:
      return lexDiff(line, out)
  }
}

/** A string from `index`, which is just past its opening quote. Returns the index past its end, or -1 when the line ends first. */
function stringEnd(lang: Lang, line: string, index: number, quote: number, template: boolean, triple: boolean) {
  const end = line.length
  while (index < end) {
    const code = line.charCodeAt(index)
    if (code === 92 && lang.escapes) {
      index += 2
      continue
    }
    if (code === quote) {
      if (!triple) {
        return index + 1
      }
      if (line.charCodeAt(index + 1) === quote && line.charCodeAt(index + 2) === quote) {
        return index + 3
      }
    }
    if (template && code === 36 && line.charCodeAt(index + 1) === 123) {
      // `${`: the caller picks up from here.
      return -2 - index
    }
    index++
  }
  return -1
}

function lexCode(lang: Lang, line: string, state: number, out: Spans | null, stop: number): number {
  const end = Math.min(line.length, stop)
  let index = 0
  let mode = state & 0xff
  let detail = state >>> 8
  /** The brace depth inside the innermost template's `${...}`, or 0 outside any. */
  let depth = 0
  /** The depths of the templates around this one, in this line. */
  let outer: number[] | null = null
  /** Whether what came last was a value, so a `/` after it divides instead of starting a regex. */
  let value = false
  /** What the last keyword declares: the next word is a TYPE or FUNCTION name, or 0. */
  let declares = 0
  /** Where the last word ended, to tell `return /re/` from `total / count`. */
  let wordEnd = -1
  if (mode === EXPRESSION) {
    depth = detail
    mode = NORMAL
  }
  while (index < end) {
    if (mode === BLOCK) {
      const close = line.indexOf(lang.blockClose, index)
      if (close < 0) {
        push(out, index, line.length, COMMENT)
        return BLOCK
      }
      push(out, index, close + lang.blockClose.length, COMMENT)
      index = close + lang.blockClose.length
      mode = NORMAL
      continue
    }
    if (mode === MULTI || mode === TRIPLE) {
      const quote = detail
      const template = lang.template && quote === 96
      const after = stringEnd(lang, line, index, quote, template, mode === TRIPLE)
      if (after === -1) {
        push(out, index, line.length, STRING)
        return mode | (quote << 8)
      }
      if (after < -1) {
        // Into a template's `${`.
        const at = -2 - after
        push(out, index, at, STRING)
        push(out, at, at + 2, OPERATOR)
        index = at + 2
        depth = 1
        mode = NORMAL
        value = false
        continue
      }
      push(out, index, after, STRING)
      index = after
      mode = NORMAL
      value = true
      if (template) {
        depth = outer?.pop() ?? 0
      }
      continue
    }

    const code = line.charCodeAt(index)
    if (isSpace(code)) {
      index++
      continue
    }

    // Comments.
    if (lang.blockOpen && code === lang.blockOpen.charCodeAt(0) && line.startsWith(lang.blockOpen, index)) {
      mode = BLOCK
      push(out, index, index + lang.blockOpen.length, COMMENT)
      index += lang.blockOpen.length
      continue
    }
    if (
      lang.line &&
      code === lang.line.charCodeAt(0) &&
      line.startsWith(lang.line, index) &&
      (!lang.hashWord || index === 0 || isSpace(line.charCodeAt(index - 1)))
    ) {
      push(out, index, line.length, COMMENT)
      break
    }

    // Strings.
    if (code === 34 || code === 39 || code === 96) {
      if (lang.triple && line.charCodeAt(index + 1) === code && line.charCodeAt(index + 2) === code) {
        mode = TRIPLE
        detail = code
        push(out, index, index + 3, STRING)
        index += 3
        continue
      }
      if (lang.lifetimes && code === 39) {
        // 'a' and '\n' are characters; 'a alone is a lifetime.
        const close = line.charCodeAt(index + 1) === 92 ? line.indexOf("'", index + 3) : line.charCodeAt(index + 2) === 39 ? index + 2 : -1
        if (close < 0) {
          let after = index + 1
          while (after < line.length && isWord(line.charCodeAt(after))) after++
          push(out, index, after, TYPE)
          index = after
          continue
        }
        push(out, index, close + 1, STRING)
        index = close + 1
        value = true
        continue
      }
      const multi = ((lang.chars[code] as number) & IS_MULTI) !== 0
      if (multi || ((lang.chars[code] as number) & IS_QUOTE) !== 0) {
        if (lang.template && code === 96) {
          if (outer === null) {
            outer = []
          }
          outer.push(depth)
          depth = 0
        }
        const start = index
        const after = stringEnd(lang, line, index + 1, code, lang.template && code === 96, false)
        if (after === -1) {
          push(out, start, line.length, STRING)
          if (multi) {
            return MULTI | (code << 8)
          }
          break
        }
        if (after < -1) {
          const at = -2 - after
          push(out, start, at, STRING)
          push(out, at, at + 2, OPERATOR)
          index = at + 2
          depth = 1
          value = false
          continue
        }
        if (lang.template && code === 96) {
          depth = outer?.pop() ?? 0
        }
        const key = lang.keys === ":" && isKey(line, start, after, lang.keys)
        push(out, start, after, key ? PROPERTY : STRING)
        index = after
        value = true
        continue
      }
    }

    // `[section]` in TOML and INI.
    if (code === 91 && lang.keys === "=" && prevCode(line, index) === -1) {
      const close = line.indexOf("]", index)
      if (close > index) {
        const after = line.charCodeAt(close + 1) === 93 ? close + 2 : close + 1
        push(out, index, after, TYPE)
        index = after
        continue
      }
    }

    // Numbers.
    if (isDigit(code) || (code === 46 && isDigit(line.charCodeAt(index + 1)) && !isWord(line.charCodeAt(index - 1)))) {
      const start = index
      const hex = code === 48 && (line.charCodeAt(index + 1) | 32) === 120
      index++
      while (index < line.length) {
        const next = line.charCodeAt(index)
        if (isWord(next) || (next === 46 && isDigit(line.charCodeAt(index + 1)))) {
          index++
        } else if ((next === 43 || next === 45) && !hex && (line.charCodeAt(index - 1) | 32) === 101) {
          index++
        } else {
          break
        }
      }
      push(out, start, index, NUMBER)
      value = true
      continue
    }

    // Words.
    if (
      isWordStart(code) ||
      (code === 36 && lang.word.includes("$")) ||
      (code === 45 && lang.word.includes("-") && (isWordStart(line.charCodeAt(index + 1)) || line.charCodeAt(index + 1) === 45))
    ) {
      const start = index
      index++
      while (index < line.length) {
        const next = line.charCodeAt(index)
        if (isWord(next) || (next < 0x80 && ((lang.chars[next] as number) & IS_WORD) !== 0)) {
          index++
        } else {
          break
        }
      }
      wordEnd = index
      if (out === null) {
        // Working out states needs no colors: only whether a `/` after this could start a regex.
        value = true
        continue
      }
      const quote = line.charCodeAt(index)
      if ((quote === 34 || quote === 39) && lang.prefixes.size > 0 && lang.prefixes.has(line.slice(start, index))) {
        // `f"..."`: the string, from its prefix, is lexed next and joins this piece.
        push(out, start, index, STRING)
        continue
      }
      let kind = wordKind(lang, line, start, index)
      if (declares && kind === 0) {
        kind = declares
      }
      declares = 0
      if (kind === KEYWORD) {
        const word = line.slice(start, index)
        declares = DECLARES_TYPE.has(word) ? TYPE : DECLARES_FUNCTION.has(word) ? FUNCTION : 0
      } else if (kind === FUNCTION && line.charCodeAt(start - 1) !== 46 && declaresType(line, start)) {
        kind = TYPE
      }
      push(out, start, index, kind)
      value = kind !== KEYWORD || line.startsWith("this", start) || line.startsWith("super", start)
      continue
    }

    // A sigil and its word: decorators, variables, preprocessor lines.
    const sigil = code < 0x80 ? lang.sigils[line[index] as string] : undefined
    if (lang.preprocessor && code === 35 && prevCode(line, index) === -1) {
      let after = index + 1
      while (after < line.length && (isWord(line.charCodeAt(after)) || isSpace(line.charCodeAt(after)))) after++
      push(out, index, after, KEYWORD)
      index = after
      // The file in `#include <file>`.
      if (line.charCodeAt(index) === 60) {
        const close = line.indexOf(">", index)
        if (close > 0) {
          push(out, index, close + 1, STRING)
          index = close + 1
        }
      }
      continue
    }
    if (sigil !== undefined && (isWordStart(line.charCodeAt(index + 1)) || (code === 36 && line.charCodeAt(index + 1) === 123))) {
      let after = index + 1
      if (line.charCodeAt(after) === 123) {
        // ${name}
        const close = line.indexOf("}", after)
        after = close > 0 ? close + 1 : line.length
      } else {
        while (after < line.length && (isWord(line.charCodeAt(after)) || (line.charCodeAt(after) === 45 && lang.word.includes("-")))) after++
      }
      push(out, index, after, sigil)
      index = after
      value = true
      continue
    }

    // Regular expressions.
    if (code === 47 && lang.regex && (!value || afterKeyword(lang, line, index, wordEnd))) {
      const after = regexEnd(line, index + 1)
      if (after > 0) {
        push(out, index, after, STRING)
        index = after
        value = true
        continue
      }
    }

    // Braces close a template's `${...}`.
    if (depth > 0) {
      if (code === 123) {
        depth++
      } else if (code === 125 && --depth === 0) {
        push(out, index, index + 1, OPERATOR)
        index++
        mode = MULTI
        detail = 96
        continue
      }
    }

    if (code < 0x80 && ((lang.chars[code] as number) & IS_OPERATOR) !== 0) {
      const start = index
      index++
      while (index < end && line.charCodeAt(index) < 0x80 && ((lang.chars[line.charCodeAt(index)] as number) & IS_OPERATOR) !== 0) {
        // `//` and `/*` start comments, not more operator.
        if (line.charCodeAt(index) === 47 && lang.line === "//") {
          const next = line.charCodeAt(index + 1)
          if (next === 47 || next === 42) {
            break
          }
        }
        index++
      }
      push(out, start, index, OPERATOR)
      value = false
      declares = 0
      continue
    }
    value = code === 41 || code === 93 || code === 125
    declares = 0
    index++
  }
  if (mode === BLOCK || mode === MULTI || mode === TRIPLE) {
    return mode | (detail << 8)
  }
  return depth > 0 ? EXPRESSION | (Math.min(depth, 0xffff) << 8) : NORMAL
}

/** Whether the word or string from `start` to `end` is a key: `:` or `=` follows it, and only a key could be where it is. */
function isKey(line: string, start: number, end: number, mark: string) {
  let after = end
  while (after < line.length && isSpace(line.charCodeAt(after))) after++
  if (line[after] !== mark) {
    return false
  }
  // In YAML and CSS, `a:b` is a value, not a key: a key's `:` has a space or the end after it.
  if (mark === ":" && after + 1 < line.length && !isSpace(line.charCodeAt(after + 1)) && line[start] !== '"' && line[start] !== "'") {
    return false
  }
  const before = prevCode(line, start)
  return before === -1 || before === 123 || before === 44 || before === 45 || before === 59
}

function wordKind(lang: Lang, line: string, start: number, end: number): number {
  const raw = line.slice(start, end)
  const word = lang.nocase ? raw.toLowerCase() : raw
  const before = prevCode(line, start)
  const member = before === 46 && line.charCodeAt(start - 2) !== 46
  const after = nextCode(line, end)
  if (lang.keys && isKey(line, start, end, lang.keys)) {
    return PROPERTY
  }
  if (!member) {
    if (lang.keywords.has(word)) {
      return KEYWORD
    }
    if (lang.soft.has(word) && softKeyword(after)) {
      return KEYWORD
    }
    if (lang.constants.has(word)) {
      return CONSTANT
    }
    if (lang.types.has(word)) {
      return TYPE
    }
  }
  if (after === 40 || (lang.macros && after === 33 && line.charCodeAt(end + 1) !== 61)) {
    return FUNCTION
  }
  if (lang.caps && !member) {
    const first = raw.charCodeAt(0)
    if (first >= 65 && first <= 90) {
      return isCapitals(raw) ? CONSTANT : TYPE
    }
  }
  return 0
}

/** Whether a keyword such as `return` is just before the `/` at `index`, so it starts a regex. */
function afterKeyword(lang: Lang, line: string, index: number, wordEnd: number) {
  let end = index
  while (end > 0 && isSpace(line.charCodeAt(end - 1))) end--
  if (end !== wordEnd) {
    return false
  }
  let start = end
  while (start > 0 && isWord(line.charCodeAt(start - 1))) start--
  const word = line.slice(start, end)
  return lang.keywords.has(word) && word !== "this" && word !== "super"
}

/** Whether the word at `start` follows `class` or the like, as in `class A(Base)`, so it is a type and not a call. */
function declaresType(line: string, start: number) {
  let end = start - 1
  while (end >= 0 && isSpace(line.charCodeAt(end))) end--
  let begin = end
  while (begin >= 0 && isWord(line.charCodeAt(begin))) begin--
  return begin < end && DECLARES_TYPE.has(line.slice(begin + 1, end + 1))
}

/** A contextual keyword is one when a name, string or block follows, not `(`, `=`, `,` or the end. */
function softKeyword(after: number) {
  return isWordStart(after) || after === 34 || after === 39 || after === 123 || after === 91 || after === 42 || after === 36
}

function isCapitals(word: string) {
  if (word.length < 2) {
    return false
  }
  for (let index = 0; index < word.length; index++) {
    const code = word.charCodeAt(index)
    if (!((code >= 65 && code <= 90) || isDigit(code) || code === 95)) {
      return false
    }
  }
  return true
}

/** A regex from just past its `/`: the index past its flags, or -1 when the line ends first. */
function regexEnd(line: string, index: number) {
  let inClass = false
  // `//` is a comment and `/ ` mostly division.
  if (index >= line.length || line.charCodeAt(index) === 47 || line.charCodeAt(index) === 42) {
    return -1
  }
  while (index < line.length) {
    const code = line.charCodeAt(index)
    if (code === 92) {
      index += 2
      continue
    }
    if (code === 91) {
      inClass = true
    } else if (code === 93) {
      inClass = false
    } else if (code === 47 && !inClass) {
      index++
      while (index < line.length && isWordStart(line.charCodeAt(index))) index++
      return index
    }
    index++
  }
  return -1
}

// ---------------------------------------------------------------------------------------------
// HTML, XML and the like: tags, attributes and their values, comments, entities.

function lexMarkup(line: string, state: number, out: Spans | null, stop: number): number {
  const end = Math.min(line.length, stop)
  let mode = state & 0xff
  let quote = state >>> 8
  let index = 0
  while (index < end) {
    if (mode === BLOCK) {
      const close = line.indexOf("-->", index)
      if (close < 0) {
        push(out, index, line.length, COMMENT)
        return BLOCK
      }
      push(out, index, close + 3, COMMENT)
      index = close + 3
      mode = NORMAL
      continue
    }
    if (mode === MULTI) {
      const close = line.indexOf(String.fromCharCode(quote), index)
      if (close < 0) {
        push(out, index, line.length, STRING)
        return MULTI | (quote << 8)
      }
      push(out, index, close + 1, STRING)
      index = close + 1
      mode = TAG
      continue
    }
    const code = line.charCodeAt(index)
    if (mode === TAG) {
      if (code === 62) {
        index++
        mode = NORMAL
      } else if (code === 34 || code === 39) {
        mode = MULTI
        quote = code
        push(out, index, index + 1, STRING)
        index++
      } else if (isWordStart(code)) {
        const start = index
        while (index < line.length && (isWord(line.charCodeAt(index)) || line.charCodeAt(index) === 45 || line.charCodeAt(index) === 58)) index++
        push(out, start, index, PROPERTY)
      } else {
        index++
      }
      continue
    }
    if (code === 60) {
      if (line.startsWith("<!--", index)) {
        push(out, index, index + 4, COMMENT)
        index += 4
        mode = BLOCK
        continue
      }
      let start = index + 1
      if (line.charCodeAt(start) === 47 || line.charCodeAt(start) === 33 || line.charCodeAt(start) === 63) {
        start++
      }
      if (isWordStart(line.charCodeAt(start))) {
        let after = start
        while (after < line.length && (isWord(line.charCodeAt(after)) || line.charCodeAt(after) === 45 || line.charCodeAt(after) === 58 || line.charCodeAt(after) === 46)) after++
        push(out, start, after, KEYWORD)
        index = after
        mode = TAG
        continue
      }
    }
    if (code === 38) {
      const semi = line.indexOf(";", index)
      if (semi > index && semi - index < 12) {
        push(out, index, semi + 1, CONSTANT)
        index = semi + 1
        continue
      }
    }
    index++
  }
  return mode === NORMAL ? NORMAL : mode | (quote << 8)
}

// ---------------------------------------------------------------------------------------------
// Markdown: headings, quotes, lists, code, links.

function lexMarkdown(line: string, state: number, out: Spans | null): number {
  let first = 0
  while (first < line.length && isSpace(line.charCodeAt(first))) first++
  const fence = line.startsWith("```", first) || line.startsWith("~~~", first)
  if ((state & 0xff) === FENCE) {
    push(out, 0, line.length, STRING)
    return fence ? NORMAL : FENCE
  }
  if (fence) {
    push(out, 0, line.length, STRING)
    return FENCE
  }
  if (out === null) {
    return NORMAL
  }
  const code = line.charCodeAt(first)
  if (code === 35) {
    push(out, first, line.length, KEYWORD)
    return NORMAL
  }
  if (code === 62) {
    push(out, first, line.length, COMMENT)
    return NORMAL
  }
  let index = first
  if ((code === 45 || code === 42 || code === 43) && isSpace(line.charCodeAt(first + 1))) {
    push(out, first, first + 1, OPERATOR)
    index = first + 2
  } else if (isDigit(code)) {
    let after = first
    while (isDigit(line.charCodeAt(after))) after++
    if ((line.charCodeAt(after) === 46 || line.charCodeAt(after) === 41) && isSpace(line.charCodeAt(after + 1))) {
      push(out, first, after + 1, OPERATOR)
      index = after + 2
    }
  }
  while (index < line.length) {
    const at = line.charCodeAt(index)
    if (at === 96) {
      const close = line.indexOf("`", index + 1)
      if (close > index) {
        push(out, index, close + 1, STRING)
        index = close + 1
        continue
      }
    } else if (at === 91) {
      const close = line.indexOf("]", index + 1)
      if (close > index && line.charCodeAt(close + 1) === 40) {
        const paren = line.indexOf(")", close + 2)
        if (paren > close) {
          push(out, index, close + 1, FUNCTION)
          push(out, close + 1, paren + 1, COMMENT)
          index = paren + 1
          continue
        }
      }
    } else if ((at === 42 || at === 95) && line.charCodeAt(index + 1) === at) {
      const close = line.indexOf(line.slice(index, index + 2), index + 2)
      if (close > index + 2) {
        push(out, index, close + 2, CONSTANT)
        index = close + 2
        continue
      }
    }
    index++
  }
  return NORMAL
}

function lexDiff(line: string, out: Spans | null): number {
  if (out === null) {
    return NORMAL
  }
  const code = line.charCodeAt(0)
  if (line.startsWith("@@")) {
    push(out, 0, line.length, KEYWORD)
  } else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) {
    push(out, 0, line.length, TYPE)
  } else if (code === 43) {
    push(out, 0, line.length, STRING)
  } else if (code === 45) {
    push(out, 0, line.length, OPERATOR)
  }
  return NORMAL
}

// ---------------------------------------------------------------------------------------------
// The states of a file's lines.

/** Where each line of a file starts: kept, so lexing a line on screen never means lexing the file. */
export interface Syntax {
  lang: Lang
  /** The state each line starts in. */
  states: number[]
  /** Lines `0..valid-1` start in the right state. */
  valid: number
  /**
   * Lines `valid..known-1` started in these states before the last edit. Once a line after the
   * edit comes out the same as before, so does every line up to `known`.
   */
  known: number
  /** The last line an edit left with no state: a match only counts after it. */
  gap: number
}

export function createSyntax(lang: Lang): Syntax {
  return { lang, states: [NORMAL], valid: 1, known: 1, gap: -1 }
}

/** Whether lexing reached `target`, so `states[target]` is right. */
export function ready(syntax: Syntax, target: number) {
  return target < syntax.valid
}

/**
 * Works out where lines start until `target`, or until `deadline` (a `Date.now()` time) passes.
 * Returns whether it got there.
 */
export function advance(syntax: Syntax, lines: readonly string[], target: number, deadline: number) {
  const last = Math.min(target, lines.length - 1)
  const states = syntax.states
  let count = 0
  while (syntax.valid <= last) {
    const at = syntax.valid - 1
    const next = at + 1
    const ended = lex(syntax.lang, lines[at] as string, states[at] as number, null)
    if (next < syntax.known && next > syntax.gap && states[next] === ended) {
      // The rest of the old states hold again.
      syntax.valid = syntax.known
      syntax.gap = -1
      continue
    }
    states[next] = ended
    syntax.valid = next + 1
    if (syntax.known < syntax.valid) {
      syntax.known = syntax.valid
    }
    // Reading the clock costs more than lexing a short line.
    if ((++count & 127) === 0 && Date.now() > deadline) {
      return syntax.valid > last
    }
  }
  return true
}

/** Lines `from..from+removed-1` became `from..from+added-1`. */
export function shiftStates(syntax: Syntax | null, from: number, removed: number, added: number) {
  if (!syntax) {
    return
  }
  const delta = added - removed
  const states = syntax.states
  if (states.length > from + 1) {
    const holes = added - 1
    const cut = Math.min(removed - 1, states.length - from - 1)
    if (holes < 64) {
      // Typing changes no line count, and Enter adds one: no copy of the whole list.
      if (cut > 0) {
        states.splice(from + 1, cut)
      }
      for (let hole = 0; hole < holes; hole++) {
        states.splice(from + 1, 0, -1)
      }
    } else {
      // A long paste: one copy, as splicing hole by hole would be one copy a hole.
      const next = states.slice(0, from + 1)
      for (let hole = 0; hole < holes; hole++) {
        next.push(-1)
      }
      for (let index = from + 1 + cut; index < states.length; index++) {
        next.push(states[index] as number)
      }
      syntax.states = next
    }
  }
  const known = syntax.known > from + removed ? syntax.known + delta : Math.min(syntax.known, from + 1)
  const gap = syntax.gap >= from + removed ? syntax.gap + delta : syntax.gap >= from ? from + added - 1 : syntax.gap
  syntax.valid = Math.min(syntax.valid, from + 1)
  syntax.known = Math.max(syntax.valid, known)
  syntax.gap = Math.max(gap, from + added - 1)
}
