import { resolve } from "node:path"
import { runApp } from "tui"
import { createViewer, theme } from "./src/viewer.ts"

const root = resolve(process.argv[2] ?? process.cwd())
const viewer = createViewer(root, () => app.exit(0))
const app = runApp({ view: viewer.view, theme, mouse: { motion: false } })
viewer.attach(app)
