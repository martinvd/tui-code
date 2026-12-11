import { definePrimitive, type Frame, type Rect, type StyleInput, text } from "tui"

/** How long two presses may be apart to count as a double-click. Terminals report only presses. */
const DOUBLE_CLICK = 400

export interface SplitterOptions {
  /** Tells splitters apart: each one's mouse handling is a component with this id. */
  id: string
  /**
   * Which way the border runs. "columns": a vertical border, dragged sideways, sizing the part to
   * its left. "rows": a horizontal border, dragged up and down, sizing the part above it.
   */
  axis: "columns" | "rows"
  /** The smallest and largest size a drag may make. */
  min: number
  max: number
  /** How much of the space the border and the part after it always keep. */
  keep: number
  /** The size when none is set, for a space this big. */
  auto: (space: number) => number
  /** The size that is set, or 0 when none is. */
  saved: () => number
  /** Called with the size a drag made when it's let go, or with 0 when a double-click resets it. */
  save: (size: number) => void
  /** How the border is drawn, while it's dragged or at rest. */
  style: (dragging: boolean) => StyleInput
}

export interface Splitter {
  /** The size of the first part in a space this big: the one being dragged, the set one, or `auto`. */
  size(space: number): number
  /** Draws the border at `border`, which divides `area`. Call it every frame the border shows. */
  draw(frame: Frame, area: Rect, border: Rect): void
  /**
   * Makes the border take the mouse: a press starts a drag, a double-click resets the size. While
   * dragging, all of `over` follows the pointer. Draw it after what's under it, so it's on top.
   */
  drawMouse(frame: Frame, over: Rect): void
}

/** A border between two parts that the mouse can drag, whose size the settings keep. */
export function createSplitter(options: SplitterOptions): Splitter {
  const sideways = options.axis === "columns"
  /** A drag under way: the size it has made so far, and whether it moved at all. */
  const drag = { on: false, size: 0, moved: false }
  let pressedAt = 0
  /** Where it was last drawn: the space it divides, and the border, or null when it wasn't. */
  let area: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  let border: Rect | null = null

  function spaceOf(rect: Rect) {
    return sideways ? rect.columns : rect.rows
  }

  /** The size the pointer at `x`, `y` makes, within the limits and the space. */
  function sizeAt(x: number, y: number) {
    const most = Math.min(options.max, spaceOf(area) - options.keep)
    return Math.max(options.min, Math.min(most, sideways ? x - area.x : y - area.y))
  }

  function size(space: number) {
    const wanted = drag.on ? drag.size : options.saved() || options.auto(space)
    return Math.max(0, Math.min(wanted, space - options.keep))
  }

  /** Ends a drag, and saves the size it made. */
  function release() {
    drag.on = false
    if (drag.moved && drag.size !== options.saved()) {
      options.save(drag.size)
    }
  }

  /** Goes back to the automatic size. */
  function reset() {
    drag.on = false
    if (options.saved() !== 0) {
      options.save(0)
    }
  }

  const Mouse = definePrimitive({
    name: "splitter",
    state: (): Record<string, never> => ({}),
    api: (): Record<string, never> => ({}),
    slots: (part, Root) => ({
      Root,
      // The border itself: a press on it starts a drag, and a double-click resets the size.
      Handle: part("handle", {
        mouse: (key, handle) => {
          if (key.mouse?.action !== "press" || key.mouse.button !== "left") {
            return false
          }
          const now = Date.now()
          // The first click of the two must not have dragged.
          if (now - pressedAt < DOUBLE_CLICK && !drag.moved) {
            pressedAt = 0
            reset()
            return true
          }
          pressedAt = now
          drag.on = true
          drag.moved = false
          drag.size = sideways ? handle.rect.x - area.x : handle.rect.y - area.y
          return true
        },
      }),
      // While dragging, drawn over everything else: the pointer can cross other parts without
      // them taking the drag.
      Grab: part("grab", {
        mouse: (key) => {
          const mouse = key.mouse
          if (!mouse || mouse.action.startsWith("scroll-")) {
            return true
          }
          if (mouse.action === "drag") {
            const next = sizeAt(mouse.x, mouse.y)
            drag.moved = drag.moved || next !== drag.size
            drag.size = next
            return true
          }
          // A release, or anything else: a terminal may miss the release outside its window.
          release()
          return true
        },
      }),
    }),
  })

  return {
    size,
    draw(frame, divides, at) {
      area = divides
      border = at
      const look = options.style(drag.on)
      if (sideways) {
        for (let y = at.y; y < at.y + at.rows; y++) {
          text(frame, at.x, y, "│", look)
        }
      } else {
        text(frame, at.x, at.y, "─".repeat(at.columns), look)
      }
    },
    drawMouse(frame, over) {
      const at = border
      border = null
      if (!at) {
        // Not drawn this frame: nothing to drag.
        drag.on = false
        return
      }
      Mouse.Root(frame, { id: options.id, agent: "hidden" }, (root) => {
        Mouse.Handle(root, at, () => {})
        if (drag.on) {
          Mouse.Grab(root, over, () => {})
        }
      })
    },
  }
}
