# Recipes

Each recipe is a complete module that type-checks against the current package.

## Filter a list and test it

The input is drawn before the list, so it takes the first focus. Tab moves the focus to the list, and Enter picks the highlighted item.

```ts
import assert from "node:assert/strict"
import { createTestApp, type Frame, Input, Listbox, split } from "tui"

const fruits = ["Apple", "Banana", "Cherry"]
const state = { query: "", picked: "" }

function view(frame: Frame) {
  const [search, results] = split(frame.rect, "rows", [1, -1])
  Input.Root(
    frame,
    {
      id: "search",
      label: "Filter",
      value: state.query,
      placeholder: "Filter",
      onValueChange: (value) => {
        state.query = value
      },
    },
    (root) => Input.Field(root, search),
  )
  const items = fruits
    .filter((fruit) => fruit.toLowerCase().includes(state.query.toLowerCase()))
    .map((fruit) => ({ value: fruit, label: fruit }))
  Listbox.Root(
    frame,
    {
      id: "fruits",
      label: "Fruit",
      items,
      onValueChange: (value) => {
        state.picked = value
      },
    },
    (root) => Listbox.Content(root, results),
  )
}

const app = createTestApp({ columns: 30, rows: 5, view })
app.type("ban")
app.press("tab")
app.press("enter")
assert.equal(state.picked, "Banana")
```

`createTestApp` draws each key before the next one is sent. `app.screen()` returns the lines as text, `app.find(text)` returns the cell where text starts, and `app.cell(x, y)` returns one cell's text and style.

## A chat with a scrolling log

The log stays at its newest line while it is scrolled to the end. `onSubmit` is not a change callback, so it calls `frame.redraw()` after it changes state.

```ts
import { type Frame, Input, runApp, ScrollArea, split } from "tui"

const messages: string[] = []
let draft = ""

function view(frame: Frame) {
  const [log, entry] = split(frame.rect, "rows", [-1, 1])
  Input.Root(
    frame,
    {
      id: "message",
      label: "Message",
      value: draft,
      placeholder: "Type a message",
      onValueChange: (value) => {
        draft = value
      },
      onSubmit: (value) => {
        if (value.trim()) {
          messages.push(value.trim())
        }
        draft = ""
        frame.redraw()
      },
    },
    (root) => Input.Field(root, entry),
  )
  ScrollArea.Root(frame, { id: "log", label: "Log", lines: messages, stickToEnd: true }, (area) =>
    ScrollArea.Viewport(area, log),
  )
}

runApp({ view })
```

`ScrollArea.Viewport` is focusable. Draw it after the input, or it takes the first focus and typing never reaches the input.

## A prompt flow

Every prompt resolves with its answer, or `null` when it is canceled. Pass `output: process.stderr` when standard output carries data.

```ts
import { confirm, select, spinner, text } from "tui/prompt"

const name = await text({
  message: "Project name",
  placeholder: "my-app",
  validate: (value) => (value.trim() ? null : "A name is required"),
})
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

const install = await confirm({ message: "Install dependencies?", defaultValue: true })
if (install === null) {
  process.exit(130)
}

if (install) {
  const work = spinner({ message: "Installing", output: process.stderr })
  work.update("Linking")
  work.stop("Installed")
}

console.log(`${name} (${template})`)
```

## Drive an app from code

`createAgent` takes what `runApp` or `createTestApp` returns and runs the same `snapshot` and `act` that the MCP server runs. `allow` decides each step before it runs.

```ts
import assert from "node:assert/strict"
import { createAgent } from "tui/agent"
import { createTestApp, type Frame, Input, Listbox, split } from "tui"

const files = [
  { value: "readme", label: "README.md" },
  { value: "license", label: "LICENSE" },
]
const state = { query: "", file: "" }

function view(frame: Frame) {
  const [search, results] = split(frame.rect, "rows", [1, -1])
  Input.Root(
    frame,
    {
      id: "search",
      label: "Search",
      value: state.query,
      onValueChange: (value) => {
        state.query = value
      },
    },
    (root) => Input.Field(root, search),
  )
  Listbox.Root(
    frame,
    {
      id: "files",
      label: "Files",
      items: files.filter((file) => file.label.toLowerCase().includes(state.query)),
      onValueChange: (value) => {
        state.file = value
      },
    },
    (root) => Listbox.Content(root, results),
  )
}

const app = createTestApp({ columns: 40, rows: 5, view })
const agent = createAgent(app, { allow: (step) => step.action !== "press" })
const result = agent.act({
  steps: [
    { ref: "Search", action: "type", args: ["l"] },
    { ref: "files", action: "select", args: ["license"] },
  ],
})

assert.equal(result.ok, true)
assert.equal(state.file, "license")
```

## An animated frame

With `fps`, the app draws that many frames a second. `frame.delta` is the time since the previous frame, so motion does not depend on the frame rate.

```ts
import { runApp, text } from "tui"

let at = 0

runApp({
  fps: 30,
  view: (frame) => {
    at = (at + frame.delta / 40) % Math.max(1, frame.rect.columns)
    text(frame, Math.floor(at), 0, "●", frame.theme.primary)
  },
})
```

Without `fps`, the app draws only when something changes. An animation that runs only sometimes calls `frame.animate()` in the frames that move.
