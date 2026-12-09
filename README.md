# tui-code

A fast terminal repo viewer: a file explorer on the left, the open file on the right.

```console
$ npm run dev                 # view the current folder
$ node app.ts ../some/repo    # or another folder
$ npm test
```

## Keys

| Where    | Key                       | Does                                         |
| -------- | ------------------------- | -------------------------------------------- |
| Anywhere | `Ctrl+P`                  | Quick open: fuzzy-search every file          |
| Anywhere | `[` `]`                   | Previous / next file in the explorer         |
| Anywhere | `Tab`                     | Switch between explorer and file             |
| Anywhere | `q`                       | Quit                                         |
| Explorer | `↑` `↓`                   | Move; each file previews as you pass it      |
| Explorer | `→` `←`                   | Expand / collapse a folder                   |
| Explorer | `Enter`                   | Open a folder, or open a file and focus it   |
| Explorer | `Backspace`, or `Enter` on `..` | Go up: show the parent folder          |
| Explorer | `.`                       | Make the highlighted folder (or a file's folder) the root |
| File     | `↑` `↓` `PgUp` `PgDn` `Space` `Home` `End` | Scroll                      |
| File     | `Ctrl+D` `Ctrl+U`         | Half a page down / up                        |
| File     | `←` `→` (`Shift` for more) | Pan sideways                                |
| File     | `Esc`                     | Back to the explorer                         |

Going up keeps your place: the folder you came from stays open and highlighted, so `.` takes you
straight back, and the open file stays open. Quick open searches the folder shown.

The mouse works too: click a file or folder (or `..`), and scroll with the wheel. Hold Shift (Option in
iTerm2 and Terminal.app) to select text.

Folders are read when you open them, the most recent 32 files stay in memory, and only the
lines on screen are drawn, so large repos and files stay quick. Files over 16 MB and binary files
show a note instead of their contents.
