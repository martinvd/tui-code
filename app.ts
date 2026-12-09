import { resolve } from "node:path"
import { runApp } from "tui"
import { loadSettings, useSettings } from "./src/settings.ts"
import { createViewer, theme } from "./src/viewer.ts"

const { settings, warnings } = loadSettings()
useSettings(settings)
const root = resolve(process.argv[2] ?? process.cwd())
const viewer = createViewer(root, () => app.exit(0), warnings)
const app = runApp({ view: viewer.view, theme, mouse: { motion: false } })
viewer.attach(app)
