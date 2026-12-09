# tui-code

A terminal repo viewer. It shows a file explorer on the left and the open file on the right.

```console
$ npm run dev                 # view the current folder
$ node app.ts ../some/repo    # view another folder
$ npm test
```

## Keys

| Where    | Key                                        | Does                                                          |
| -------- | ------------------------------------------ | ------------------------------------------------------------- |
| Anywhere | `Ctrl+P`                                   | Fuzzy-search every file and open one                          |
| Anywhere | `[` `]`                                    | Open the previous or next file in the explorer                |
| Anywhere | `Tab`                                      | Switch between the explorer and the file                      |
| Anywhere | `q`                                        | Quit                                                          |
| Explorer | `↑` `↓`                                    | Move the highlight and preview each file you pass             |
| Explorer | `→` `←`                                    | Expand or collapse a folder                                   |
| Explorer | `Enter`                                    | Open a folder, or open a file and focus it                    |
| Explorer | `Backspace`, or `Enter` on `..`            | Show the parent folder                                        |
| Explorer | `.`                                        | Make the highlighted folder the root, or a file's folder      |
| File     | `↑` `↓` `PgUp` `PgDn` `Space` `Home` `End` | Scroll                                                        |
| File     | `Ctrl+D` `Ctrl+U`                          | Scroll half a page down or up                                 |
| File     | `←` `→`                                    | Pan sideways. Hold `Shift` to pan further                     |
| File     | `Esc`                                      | Go back to the explorer                                       |

When you go up a folder, the folder you came from stays open and highlighted, so `.` returns to
it. The open file stays open. Quick open searches the folder on screen.

Click a file, a folder or `..` to open it, and scroll with the wheel. To select text, hold Shift.
In iTerm2 and Terminal.app, hold Option instead.

The explorer reads a folder when you open it. The viewer keeps the 32 most recent files in memory
and draws only the lines on screen. Files over 16 MB and binary files show a note instead of their
contents.

Changes made outside the app show up as they happen: files and folders added or removed, and the
open file's contents. Only the root and the folders open in the explorer are watched, each on its
own, so a large repo costs no more than a small one. A closed folder is read again when you open it.
Where a folder can't be watched, such as on some network drives, the app checks it every 2 seconds.
