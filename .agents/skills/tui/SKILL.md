---
name: tui
description: Build terminal apps with tui in TypeScript. Use when writing, changing, or debugging an app that uses runApp and a view function, the built-in components, keys, paste, mouse, layout, prompts, the agent server, or a Node or scriptc build.
---

# tui

tui is a TypeScript library for terminal apps. An app is plain state plus a `view` function that draws the whole screen from that state. tui routes keys, paste, and mouse events to the parts that handle them, measures text in terminal columns, and writes only the cells that changed. The same file runs on Node.js 24 or later and builds to one native executable with scriptc.

## Set up a project

The `tui` command runs the examples and scaffolds projects. It does not run your app, and it does not change the library's exports.

```console
$ npx tui                 # choose an example to run
$ npx tui hello           # run one example
$ npx tui init my-app     # create a project
$ npx tui init my-app --example dashboard
$ npx tui --help
```

`npx tui init [dir]` writes `app.ts` and `package.json` with `tui` and `scriptc` as dependencies. With no directory it writes to the current one. `--example <name>` starts from one example. After `init`, install and run the project:

```console
$ cd my-app
$ npm install
$ npm run dev
```

To add tui to an existing project, install the packages:

```console
$ npm install tui
$ npm install -D scriptc
```

Add `"type": "module"` to `package.json`. Without it, Node and scriptc read the file as CommonJS and fail on its `import` statements. Node.js 24 or later runs a TypeScript file directly. Building a native executable needs clang and a linker. On Debian or Ubuntu:

```console
$ sudo apt-get install clang lld binutils libc6-dev
```

## The app model

`runApp` starts the terminal loop and returns immediately. It calls `view(frame)` for the first frame and again for every frame that changed. `view` draws the entire screen each time; do not keep a cursor or patch cells by hand.

```ts
import { type Frame, Input, Listbox, runApp, split, text } from "tui"

const fruits = ["Apple", "Banana", "Cherry"].map((value) => ({ value, label: value }))
let query = ""
let picked = ""

function view(frame: Frame) {
  const [search, results, status] = split(frame.rect, "rows", [1, -1, 1])
  Input.Root(
    frame,
    {
      id: "search",
      label: "Search",
      value: query,
      placeholder: "Filter fruit",
      onValueChange: (value) => {
        query = value
      },
    },
    (root) => Input.Field(root, search),
  )
  Listbox.Root(
    frame,
    {
      id: "fruits",
      label: "Fruit",
      items: fruits.filter((fruit) => fruit.label.toLowerCase().includes(query.toLowerCase())),
      onValueChange: (value) => {
        picked = value
      },
    },
    (root) => Listbox.Content(root, results),
  )
  text(frame, 0, status.y, `Picked: ${picked}`, frame.theme.muted)
}

runApp({ view })
```

- State is ordinary variables outside `view`. A change callback mutates them.
- `runApp` returns an app with `frame`, `stop()`, `exit(code?)`, `done()`, `redraw()`, `settle()`, `press(shortcut)`, `type(text)`, and `screen()`.
- Without `fps`, the app draws only when something changes. A timer, promise, or network callback that changes state calls `app.redraw()`. Inside a `view` callback that is not a change callback, such as `onSubmit`, call `frame.redraw()`.
- With `fps: number`, the app draws that many frames a second. `frame.time` and `frame.delta` are milliseconds since the app started and since the last frame. `frame.animate()` asks for one more frame a sixtieth of a second later.
- The first focusable part drawn takes the focus. Draw an `Input.Field` or `Textarea.Field` before a `ScrollArea.Root`, `Listbox.Root`, or `Table.Root` when the input should have it. Tab and Shift+Tab move the focus between focusable parts.
- A component keeps its state while it is drawn in every frame. A component left out of one frame starts over when it is drawn again. Use a stable `id`.

`createTestApp` runs the same app with no terminal, so a test can press keys, type, click, and read the screen. See [component and frame reference](references/components.md#createtestapp) and [recipes](references/patterns.md#filter-a-list-and-test-it).

## Components

A component is a `Root` plus its parts. Draw the root with the frame, its props, and a body that draws the parts:

```ts
import { type Frame, Listbox, runApp } from "tui"

const items = ["One", "Two"].map((value) => ({ value, label: value }))

runApp({
  view: (frame: Frame) => {
    Listbox.Root(frame, { id: "items", label: "Items", items }, (root) =>
      Listbox.Content(root, frame.rect),
    )
  },
})
```

| Component       | Parts                     | What it does                              |
| --------------- | ------------------------- | ----------------------------------------- |
| `Listbox`       | `Root`, `Content`, `Item` | Picks one item.                           |
| `CheckboxGroup` | `Root`, `Content`, `Item` | Checks any number of items.               |
| `Tabs`          | `Root`, `List`, `Item`    | Opens one tab at a time.                  |
| `Table`         | `Root`, `Content`, `Item` | Shows rows and columns and picks a row.   |
| `Input`         | `Root`, `Field`           | One line of text, edited like a shell.    |
| `Textarea`      | `Root`, `Field`           | Wrapped text with a cursor.               |
| `Dialog`        | `Root`, `Content`         | A box over everything else, traps keys.   |
| `ScrollArea`    | `Root`, `Viewport`        | Content taller than its view, with a bar. |

Every root takes `id` (tells instances apart and keeps state), `label` (what it is called for agents), and `agent` (`"secret"` redacts values for agents; `"hidden"` leaves it out). A part takes its parent, a rect, and an optional body and item. A part with a body draws that body instead of its own content.

Each piece of state follows one contract: a controlled prop, an uncontrolled default, and a change callback.

| State     | Props                                                              |
| --------- | ------------------------------------------------------------------ |
| Value     | `value`, `defaultValue`, `onValueChange(value, details)`           |
| Highlight | `highlighted`, `defaultHighlighted`, `onHighlight(value, details)` |
| Open      | `open`, `defaultOpen`, `onOpenChange(open, details)`               |
| Offset    | `offset`, `defaultOffset`, `onOffsetChange(offset, details)`       |
| Checked   | `value`, `defaultValue`, `onValueChange(value, details)`           |

`details` has `reason`, `source`, `key`, `cancel()`, and `canceled`. A controlled prop wins over the component's own state, so a `value` prop must be updated in the change callback or the component shows the old value again.

The full props, parts, and APIs are in [component and frame reference](references/components.md).

## Keys and paste

`runApp` sends a key to the focused part first, then to an open dialog's trap, then to the app's `keys` callback. The callback returns `true` when it handled the key.

```ts
import { matchesShortcut, runApp, text } from "tui"

let count = 0

runApp({
  view: (frame) => {
    text(frame, 0, 0, `Count: ${count}`)
    text(frame, 0, 1, "Press + or -, q to quit.", frame.theme.muted)
  },
  keys: (key) => {
    if (matchesShortcut(key, "q")) {
      process.exit(0)
    }
    if (key.name !== "char") {
      return false
    }
    if (key.text === "+") {
      count++
      return true
    }
    if (key.text === "-") {
      count--
      return true
    }
    return false
  },
})
```

A `Key` has:

- `name`: `"char"`, `"enter"`, `"up"`, `"backspace"`, `"f1"`, `"paste"`, `"mouse"`, and so on.
- `text`: the character typed, the pasted text, or the terminal's reply. For named keys it is empty.
- `base`: the key without its modifiers, so `a` and `A` are both `"a"`.
- `ctrl`, `alt`, `shift`, and `event` (`"press"`, `"repeat"`, or `"release"`).
- `alone`: true when the key was the only one in its read from the terminal. Use it for keys that act, such as a confirmation letter, so a letter inside a paste does nothing.
- `mouse`: the action, button, and cell for a `mouse` key.

A paste arrives as one `paste` key with all of its text, never as separate keys. `matchesShortcut(key, "ctrl+k")` compares a key with a shortcut. Ctrl+C stops the app when nothing handles it, and Ctrl+Z suspends it. The app still receives Ctrl+C in `keys`, so handle it first when the app needs to clean up.

## Mouse

`mouse` on `runApp` has three modes. `true` takes clicks, moves, drags and the wheel: a click focuses the part under it and presses the item under it, and the wheel moves the part under it. `{ motion: false }` takes clicks and the wheel, without moves and drags. `false`, the default, takes nothing: the terminal's native selection works on a plain drag, and the wheel arrives as Up/Down (and Left/Right) arrow keys, so the focused part scrolls or moves its highlight rather than the part under the pointer. xterm, Ghostty, iTerm2, kitty and WezTerm scroll this way; Terminal.app needs its profile's **Scroll alternate screen** setting. `frame.pointer` is the cell the mouse was last at, `-1` for both until it moves.

Events no part takes arrive in `keys` as `key.name === "mouse"` with `key.mouse`, for example a release or a click on a canvas:

```ts
import { createTestApp, type Frame, text } from "tui"

let clicked = ""

const app = createTestApp({
  columns: 20,
  rows: 2,
  mouse: true,
  view: (frame: Frame) => {
    text(frame, 0, 0, clicked || "Click a cell")
  },
  keys: (key) => {
    if (key.mouse?.action === "press") {
      clicked = `Clicked ${key.mouse.x},${key.mouse.y}`
      return true
    }
    return false
  },
})

app.click(5, 1)
console.log(app.screen().join("\n"))
```

The mouse is taken only on the alternate screen. An app drawn inline with `rows` never asks for it. While an app has the mouse (`true` or `{ motion: false }`), most terminals select text only with Shift held; iTerm2 and Terminal.app use Option.

## Layout and widths

Every drawing function takes a `Rect`: `x` and `y` from the top left, and `columns` and `rows`. The screen's rect is `frame.rect`.

- `split(rect, "rows" | "columns", sizes, gap?)` divides a rect. A positive size is that many cells. A negative size is a share of what is left, and the last share takes the rounding. `[1, -1, 1]` is one row, all of the rest, and one row.
- `inset(rect, padding)` shrinks a rect by a number of cells, or by `[vertical, horizontal]`.
- `center(rect, columns, rows)` returns a rect of a fixed size in the middle of another.
- `drawBox(cells, rect, options?)` draws a border and returns the rect inside it. The border can be `rounded`, `single`, `double`, or `heavy`, and the top edge can carry a title.
- `paint(frame, rect, style?)` fills a rect with spaces in a style. `text(frame, x, y, value, style?, clip?)` writes one line and returns the column after it.

```ts
import { center, createTestApp, drawBox, inset, paint, split, text, truncate, widthOf } from "tui"

const app = createTestApp({
  columns: 40,
  rows: 10,
  view: (frame) => {
    const box = drawBox(frame.cells, frame.rect, { title: "Panel" })
    const [header, body] = split(box, "rows", [1, -1])
    const [left, right] = split(body, "columns", [-1, -1], 1)
    paint(frame, inset(left, 1), frame.theme.muted)
    text(frame, left.x + 1, left.y + 1, "Left")
    text(frame, right.x, right.y, truncate("A line that is too long", right.columns))
    text(frame, header.x, header.y, `${widthOf("漢字")} columns`, frame.theme.heading)
    const dialog = center(frame.rect, 20, 3)
    text(frame, dialog.x, dialog.y, "Dialog")
  },
})

console.log(app.screen().join("\n"))
```

Use `widthOf`, `truncate`, and `wrap` from tui for display width. A wide character takes two columns, an emoji sequence can take two, and a combining mark takes none, so `string.length` is not a column count. `text` and `write` clip at the right edge and never split a wide character.

## Design

Paint the screen before anything else. Use three surfaces: `background` for `frame.rect`, `raised` for panels, and `overlay` for dialogs. Use one accent and semantic colors only for status.

- The `Theme` roles are `primary`, `success`, `destructive`, `muted`, `highlight`, `selected`, `code`, `link`, `heading`, `border`, and `match`. Fields, buttons and resting rows are drawn on the theme's `surface`, which in `defaultTheme` is `"auto"`: a tint of the terminal's background once the terminal reports it. In an app that paints its own background, set `surface` in the theme to a color that suits it, or pass `surfaces: false`.
- `defaultTheme.highlight` fills the row with palette color 6. With colors of your own, replace it with a background and a readable foreground. Replace `primary` and `code` when the terminal's palette 6 and 3 show as cyan and yellow.
- Give one pane most of the screen. Inset the page, put a gap between panes, and leave padding inside a box.
- Use `drawBox` for groups, `drawMeter` for one bounded value, `drawSparkline` for history, `Table` for aligned rows, and `createCanvas` for pixels.
- Run the app at 80 by 24 and at a wide size, and read a `createTestApp(...).screen()` snapshot. Change one thing at a time.

A text style replaces the background under it. On a painted surface, pass a merged style such as `mergeStyles(surface.raised, frame.theme.heading)` to `text`.

Keep stdout for data. Pass `output: process.stderr` to `runApp` and to prompts, spinners, and progress bars. When `process.stdin.isTTY !== true`, prompts read one answer per line, so a pipe works. For `--json`, skip the interface and write only JSON to stdout.

See [design reference](references/design.md) for the palette, a layout example, the built-in parts, and a check script.

## Prompts

`tui/prompt` asks questions and shows work below the cursor, as a command does:

```ts
import { confirm, multiselect, progress, select, spinner, text } from "tui/prompt"

const name = await text({ message: "Project name", placeholder: "my-app" })
if (name === null) {
  process.exit(130)
}

const template = await select({
  message: "Template",
  items: [
    { value: "app", label: "App" },
    { value: "api", label: "API" },
  ],
})
if (template === null) {
  process.exit(130)
}

const features = await multiselect({
  message: "Features",
  items: [
    { value: "test", label: "Tests" },
    { value: "lint", label: "Lint" },
  ],
  required: true,
})
if (features === null) {
  process.exit(130)
}

const install = await confirm({ message: "Install dependencies?" })
if (install === null) {
  process.exit(130)
}

const work = spinner({ message: "Installing" })
work.update("Linking")
work.stop("Installed")

const upload = progress({ message: "Uploading", max: 10 })
upload.update(4)
upload.update(10)
upload.stop("Uploaded")
```

- Every prompt resolves with its answer, or `null` when it is canceled with Ctrl+C or Escape. Check each answer before starting the next prompt, so a cancel stops the flow.
- `text` takes `validate`, `select` and `multiselect` take `visible` (7 by default), `multiselect` takes `required`, and `confirm` takes `defaultValue` (true by default).
- Prompts draw on `process.stdout` by default. Pass `output: process.stderr` to keep stdout clean for data another program reads. Pass `input` to read from another stream.
- `spinner` and `progress` return `update`, `stop`, and `fail`. A prompt that reads a stream which is not a terminal reads one answer per line.
- `runApp({ view, rows: 3 })` draws a custom app inline in three rows below the cursor instead of on the alternate screen.

## Agent server

`tui/agent` lets an agent read and act on a running app over MCP:

```ts
import { runApp, text } from "tui"
import { agentServer } from "tui/agent"

runApp({
  view: (frame) => {
    text(frame, 0, 0, "Files")
  },
  agent: agentServer({
    name: "files",
    allow: (step) => step.component !== "dialog",
  }),
})
```

- `name: "files"` makes `files mcp` the app's MCP server. Its `snapshot` tool lists every drawn component with its state, items, actions, and the screen as text. Its `act` tool runs steps such as `{ ref: "Search", action: "type", args: ["read"] }`.
- `allow(action)` decides each step before it runs. It receives `ref`, `component`, `label`, `action`, and `args`, and returns a boolean.
- `label` on a root is the name an agent uses. `agent: "secret"` shows values as `"[redacted]"`; `agent: "hidden"` leaves the component out.
- `createAgent(app, { allow })` and `agentTools` give the same `snapshot` and `act` to code of your own. An app that does not import `tui/agent` does not carry its code.

## Run and build

```console
$ node app.ts
$ npx scriptc build app.ts -o app
$ ./app
```

Node.js 24 runs the TypeScript file directly. `scriptc build` writes one executable that runs the same code with the same terminal behavior. Build only what runs on Node first: `scriptc coverage --fail-on dynamic` names lines that will not compile to native code. In a script that starts an app and then does work, await `app.done()` instead of leaving `runApp` to run in the background.

## Common mistakes

- Omitting `"type": "module"` in `package.json`. Node and scriptc then fail on `import`.
- Drawing a `ScrollArea.Root`, `Listbox.Root`, or `Table.Root` before an `Input.Field` or `Textarea.Field`, so the first focusable part takes the focus and typing never reaches the input.
- Passing `value` but not storing the new value in `onValueChange`. The controlled prop keeps the old value.
- Changing state from a timer, promise, or `onSubmit` without calling `app.redraw()` or `frame.redraw()`. The screen does not update until something else draws.
- Expecting `runApp` to block, or expecting the screen to redraw by itself. It returns immediately and draws only on changes, unless `fps` is set.
- Drawing a component conditionally to hide it. Leaving it out of one frame resets its state. Keep drawing it: a `Dialog` draws nothing while `open` is false, and a part of a custom component can use `present`.
- Treating a paste as keys, or reading `key.text` for Enter, arrows, and other named keys. A paste is one `paste` key, and `key.alone` distinguishes a real confirmation key from text inside a paste.
- Padding or truncating text with `string.length`. Use `widthOf`, `truncate`, and `wrap`.
- Setting `mouse: true` on an inline app started with `rows`. The mouse is taken only on the alternate screen.
- Building with scriptc before the app runs on Node, or without clang and a linker.

## References

- [Component and frame reference](references/components.md): every component's props and parts, `ChangeDetails`, `Frame`, `runApp` options, the theme, and the test app.
- [Design and terminal behavior](references/design.md): surfaces, accents, spacing, the built-in drawing parts, stderr output, and piped input.
- [Recipes](references/patterns.md): a filter list with a test, a chat, a prompt flow, an agent server, and an animated frame.
