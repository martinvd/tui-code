# Design and terminal behavior

A tui app draws the whole screen from state on each frame. Surfaces, a small accent palette, and clear spacing make the screen easy to read. The same care applies to the streams: the interface goes to stderr, data goes to stdout, and a prompt reads one answer per line when stdin is a pipe.

## Surfaces

Use three surface levels:

- Background: the whole screen. It is the lowest contrast and fills `frame.rect` first.
- Raised: panels and toolbars that sit on the background. They hold the main content.
- Overlay: dialogs and menus that sit above the screen. They are the highest contrast.

A difference of a few RGB levels is hard to see on many terminals. Use a visible step, and put a gap or a border between two surfaces that touch.

```ts
import { type Frame, mergeStyles, paint, runApp, type StyleInput, text } from "tui"

const surface: Record<"background" | "raised" | "overlay", StyleInput> = {
  background: { bg: "#0d1117", fg: "#c9d1d9" },
  raised: { bg: "#161b22", fg: "#c9d1d9" },
  overlay: { bg: "#21262d", fg: "#f0f6fc" },
}

function view(frame: Frame) {
  paint(frame, frame.rect, surface.background)
  const panel = { x: 2, y: 1, columns: frame.rect.columns - 4, rows: 6 }
  paint(frame, panel, surface.raised)
  text(frame, panel.x + 1, panel.y + 1, "Builds", mergeStyles(surface.raised, frame.theme.heading))
  text(
    frame,
    panel.x + 1,
    panel.y + 2,
    "All checks passed",
    mergeStyles(surface.raised, { fg: "#3fb950" }),
  )
  const dialog = { x: 4, y: 3, columns: 24, rows: 3 }
  paint(frame, dialog, surface.overlay)
  text(frame, dialog.x + 1, dialog.y + 1, "Delete this build?", surface.overlay)
}

runApp({ view })
```

`paint` fills a rect with a style. `text` takes the same style inputs, so the screen and the text share one palette. A text style replaces the style already in the cell, background included, so give text on a surface a style with that surface's `bg`: `mergeStyles(surface.raised, frame.theme.heading)`. Keep one background, one raised tone, and one overlay tone for the whole app.

## Accents

Use color for meaning, not decoration. A short palette is enough:

- Success: a finished check, a healthy value.
- Warning: a value that needs attention but does not stop the app.
- Danger: a failure or a destructive action.
- Info: a neutral note about what happens next.

Apply an accent to the value or the label that carries the meaning. Do not color every heading, border, and label in its own color. One primary accent plus one status color on a screen is usually enough.

The `Theme` type has these roles: `primary`, `success`, `destructive`, `muted`, `highlight`, `selected`, `code`, `link`, `heading`, `border`, and `match`. It has no surface, warning, or info role, so define those as `StyleInput` values and pass them to `text`, `paint`, `drawBox`, `drawMeter`, and similar functions.

```ts
import { defaultTheme, runApp, type StyleInput, text, type Theme } from "tui"

const accent: Record<"warning" | "info", StyleInput> = {
  warning: { fg: "#d29922", bold: true },
  info: { fg: "#58a6ff" },
}

const theme: Theme = {
  ...defaultTheme,
  primary: { fg: "#58a6ff", bold: true },
  success: { fg: "#3fb950", bold: true },
  destructive: { fg: "#f85149", bold: true },
  muted: { fg: "#8b949e" },
  highlight: { bg: "#1f6feb", fg: "#ffffff" },
  selected: { fg: "#58a6ff", bold: true },
  border: { fg: "#30363d" },
}

runApp({
  theme,
  view: (frame) => {
    text(frame, 1, 1, "Build 412", frame.theme.heading)
    text(frame, 1, 2, "Passed", frame.theme.success)
    text(frame, 1, 3, "Slow on one test", accent.warning)
    text(frame, 1, 4, "Running again at 12:00", accent.info)
  },
})
```

Two defaults are worth replacing when the app has a designed palette:

- `defaultTheme.primary` is palette index 6 and `defaultTheme.code` is palette index 3. Many terminals show those as cyan and yellow. Set explicit hex colors instead.
- `defaultTheme.highlight` is `{ fg: 6, inverse: true }`, which fills the row with the terminal's cyan and draws the text in its background, so it reads on light and dark themes. An app with colors of its own sets both: `{ bg: "#1f6feb", fg: "#ffffff" }`.

Do not rely on the background of selected rows alone. Keep the row's text and structure, and add a marker such as `›`.

## Space and one focal area

Give one area most of the screen. A main pane at two thirds or three quarters of the width, with one narrower side pane, is easier to scan than equal columns. Make the side pane secondary with `muted` text and no more than one accent.

- Inset the page by at least one cell. Use `[1, 2]` on screens wider than 80 columns.
- Put one row or column of gap between panes. `split` takes a gap as its fourth argument.
- Put one cell of padding inside a bordered panel. A title and its content should not touch the border.
- Left-align labels and right-align numbers. `Table` columns take `align: "right"`.
- Draw one level of border. A box inside a box inside a box hides the content.

```ts
import { drawBox, inset, runApp, split, text } from "tui"

runApp({
  view: (frame) => {
    const page = inset(frame.rect, [1, 2])
    const [main, side] = split(page, "columns", [-3, -1], 2)
    const body = drawBox(frame.cells, main, {
      title: "Deploys",
      style: frame.styles.style(frame.theme.border),
      titleStyle: frame.styles.style(frame.theme.heading),
    })
    const [header, rows] = split(body, "rows", [1, -1])
    text(frame, header.x, header.y, "Status", frame.theme.muted)
    text(frame, rows.x, rows.y, "Ready", frame.theme.success)
    text(frame, side.x, side.y, "Details", frame.theme.heading)
    text(frame, side.x, side.y + 2, "No deploy selected", frame.theme.muted)
  },
})
```

`inset(rect, [vertical, horizontal])` shrinks the page. A negative size in `split` is a share of what is left, so `[-3, -1]` gives three quarters to the main pane.

## Draw with the built-in parts

Reach for these before drawing cells by hand:

- `drawBox` groups a region and returns the rect inside it.
- `drawMeter` shows one bounded value from 0 to 1: progress, a quota, memory. Put the number next to it.
- `drawSparkline` shows a value's recent history: latency, throughput, prices. Pass `min` and `max` when several screens or rows are compared.
- `Table` aligns rows and columns and handles the keyboard. Right-align numeric columns.
- `createCanvas` and `drawCanvas` draw pixels and braille dots for spatial data.
- `createChart` draws a line chart with an axis labeled at its top and bottom when a sparkline is too small.
- `drawShader` fills one rect with a computed image. Keep it to one region, and watch `frame.fps` while it runs.

```ts
import { drawMeter, drawSparkline, type Frame, runApp, split, Table } from "tui"

const history = [3, 5, 4, 8, 6, 9, 7]
const rows = [
  { value: "build", cells: ["build", "ready", "1.2 s"] },
  { value: "test", cells: ["test", "passed", "8.4 s"] },
]

function view(frame: Frame) {
  const [top, bottom] = split(frame.rect, "rows", [-1, 3])
  const [meter, trend] = split(top, "rows", [1, 1])
  drawMeter(frame, meter, 0.72, { style: frame.theme.success })
  drawSparkline(frame, trend, history, { min: 0, max: 10 })
  Table.Root(
    frame,
    {
      id: "runs",
      label: "Runs",
      columns: [{ label: "Step" }, { label: "Result" }, { label: "Time", align: "right" }],
      rows,
    },
    (root) => Table.Content(root, bottom),
  )
}

runApp({ view })
```

`drawMeter` fills every row of its rect, so give it one row. `drawSparkline` uses one value per column and the newest value at the right.

## Keep stdout clean

Put the whole-screen interface on stderr and keep stdout for the result. `runApp` takes `output`, and the app reads the size and terminal state from that stream.

```ts
import { type Frame, runApp, text } from "tui"

function view(frame: Frame) {
  text(frame, 1, 1, "Scanning", frame.theme.heading)
  text(frame, 1, 2, "One moment.", frame.theme.muted)
}

const app = runApp({ output: process.stderr, view })
const code = await app.done()
process.stdout.write(`${JSON.stringify({ ok: code === 0 })}\n`)
```

Prompts, spinners, and progress bars take the same `output` option:

```ts
import { spinner } from "tui/prompt"

const work = spinner({ message: "Scanning", output: process.stderr })
work.update("Writing the report")
work.stop("Done")
process.stdout.write('{"ok":true}\n')
```

With `--json`, skip the interface and write only JSON to stdout. A full-screen app that writes status lines to stdout will corrupt the data a pipe reads.

## Read piped input

Check `process.stdin.isTTY` before choosing an interactive path. When stdin is not a TTY, `tui/prompt` reads one answer per line instead of taking raw keys, so the same question works in a pipe.

```ts
import { type Frame, runApp, text as drawText } from "tui"
import { text } from "tui/prompt"

function view(frame: Frame) {
  drawText(frame, 1, 1, "Project", frame.theme.heading)
}

if (process.stdin.isTTY === true) {
  const app = runApp({ output: process.stderr, view })
  await app.done()
} else {
  const name = await text({ message: "Project name", output: process.stderr })
  if (name === null) {
    process.exit(130)
  }
  process.stdout.write(`${name}\n`)
}
```

The piped path reads one line for the name, and the answer is the only text on stdout:

```console
$ printf 'my-app\n' | node app.ts > name.txt
$ cat name.txt
my-app
```

Prompts print their question and answer to stderr when given `output: process.stderr`. The answer itself is the only thing on stdout.

## Check the result

Run the app and look at the screen before calling it done:

1. Run `node app.ts` in a terminal at 80 by 24 and at a wide size. Check that nothing is clipped, that columns line up, and that raised surfaces are visible in both sizes.
2. Take a text snapshot with `createTestApp` and print `screen()`. The snapshot shows layout and spacing but not color.
3. Take a screenshot from the terminal to check contrast and whether two surfaces are too close in color.
4. Change one thing at a time: padding, one accent, one alignment. Recheck the same two screen sizes.

```ts
import { createTestApp, type Frame, mergeStyles, paint, type StyleInput, text } from "tui"

const background: StyleInput = { bg: "#0d1117", fg: "#c9d1d9" }

function view(frame: Frame) {
  paint(frame, frame.rect, background)
  text(frame, 1, 1, "Ready", mergeStyles(background, frame.theme.success))
}

const app = createTestApp({ columns: 40, rows: 6, view })
console.log(app.screen().join("\n"))
```

A snapshot that reads well at 40 columns usually reads well at 80. If a label is truncated at 40 and the value is the point of the row, shorten the label rather than the value.

## Common design mistakes

- A selection bar that inverts the whole row (`theme.highlight` left at its default). Use a background and a readable foreground instead.
- Cyan and yellow from the default palette used as decoration. Set a deliberate palette and keep accents for status.
- Several panes competing for attention. Give one area most of the space and make the others secondary.
- Text against a border, or a panel with no padding. Inset the page and every panel.
- Color alone carrying a state. Add a word, a mark, or a number.
- Full-screen frames written to stdout while a pipe reads the result. Send the interface to stderr.
- A raw-key app started when stdin is a pipe. Check `process.stdin.isTTY` and use the prompts' line mode.
